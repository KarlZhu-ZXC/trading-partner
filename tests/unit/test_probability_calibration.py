from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace as NS

import httpx
import pytest
from fastapi import FastAPI

from application.services.question_research_service import QuestionResearchService
from domain.common.enums import OpenQuestionStatus
from domain.research.evidence_impact import ResearchSourceRef, ResearchSourceSnapshot
from domain.research.probability_calibration import parse_forecast, probability_bins
from interfaces.console.research_links_api import router

NOW = datetime(2026, 11, 10, tzinfo=UTC)
ASKED = datetime(2026, 11, 1, tzinfo=UTC)
REF = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000001")
END_REF = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000002")
DEADLINE = datetime(2026, 11, 9, tzinfo=UTC)


def question(identity="forecast1", probability="20", **changes):
    return NS(**({
        "question_id": identity, "subject_id": "subject1", "version": 2,
        "text": f"Event: Synthetic release\nPrior probability: {probability}%\n"
                "Observation deadline (UTC): 2026-11-08 end of day\n"
                "Resolution rule: Check the official release timestamp.",
        "status": OpenQuestionStatus.ANSWERED, "asked_at": ASKED,
        "answered_at": NOW, "source_refs": (REF,),
        "decision_ids": (),
        "answer_summary": "Forecast outcome v1: OCCURRED\n"
                          "Observed at (UTC): 2026-11-05T10:00:00Z\n\n"
                          "The saved source meets the original rule.",
        # A mutable follow-up date cannot replace the original forecast deadline.
        "due_at": NOW + timedelta(days=30),
    } | changes))


def service(questions, source=None):
    source = source or ResearchSourceSnapshot(
        REF, "Synthetic release", datetime(2026, 11, 5, 10, tzinfo=UTC),
        datetime(2026, 11, 5, 11, tzinfo=UTC), "Synthetic fixture",
    )
    reads = []

    def get(subject_id, ref, *, as_of):
        reads.append((subject_id, ref, as_of))
        return source(ref) if callable(source) else source

    uow = NS(
        subjects=NS(get=lambda identity: NS(subject_id=identity)),
        questions=NS(list_by_subject=lambda identity: questions),
        research_sources=NS(get=get),
    )
    return QuestionResearchService(lambda: nullcontext(uow), NS(now=lambda: NOW)), reads, uow


def test_reviewed_outcomes_retain_exact_denominators_and_original_window():
    negative = question(
        "negative", "80", source_refs=(END_REF,),
        answer_summary="Forecast outcome v1: DID_NOT_OCCUR\n"
                       "Observed at (UTC): 2026-11-09T00:00:00Z\n\n"
                       "The full original window was checked.",
    )
    def source(ref):
        fact = DEADLINE if ref == END_REF else datetime(2026, 11, 5, 10, tzinfo=UTC)
        return ResearchSourceSnapshot(ref, "Synthetic source", fact, fact, "Fixture")

    actual, reads, _ = service((question(), negative, question("certain", "100")), source)
    report = actual.probability_calibration("subject1")
    assert sum(report["eligible_horizons"].values()) == 3
    assert report["brier_score"] == "0.4267"
    assert report["eligible_count"] == 3 and report["excluded_count"] == 0
    assert report["bins"][1]["observed_frequency_percent"] == "100.00"
    assert report["bins"][4] == {
        "lower_percent": 80, "upper_percent": 100, "upper_inclusive": True,
        "count": 2, "occurred_count": 1,
        "mean_probability_percent": "90.00", "observed_frequency_percent": "50.00",
    }
    assert report["forecasts"][0]["deadline_exclusive"] == "2026-11-09T00:00:00+00:00"
    assert sorted(ref.source_id for _, ref, _ in reads) == [
        REF.source_id, REF.source_id, END_REF.source_id,
    ]
    assert all(subject == "subject1" and as_of == NOW for subject, _, as_of in reads)


def test_negative_result_requires_dated_evidence_reaching_the_original_deadline():
    negative = question(answer_summary="Forecast outcome v1: DID_NOT_OCCUR\n"
        "Observed at (UTC): 2026-11-09T00:00:00Z\n\nThe full original window was checked.")
    fact = DEADLINE - timedelta(microseconds=1)
    early = ResearchSourceSnapshot(REF, "Earlier", fact, NOW, "Fixture")
    actual, _, _ = service((negative,), early)
    report = actual.probability_calibration("subject1")
    assert report["eligible_count"] == 0
    row = report["forecasts"][0]
    assert row["outcome"] == "DID_NOT_OCCUR" and row["exclusion"] == "WINDOW_END_EVIDENCE_REQUIRED"
    assert row["answer_explanation"] == "The full original window was checked."
    assert row["source_refs"][0]["fact_at"] == fact.isoformat()
    assert row["source_refs"][0]["recorded_at"] == NOW.isoformat()
    assert row["source_refs"][0]["available_at_answer"] is True


@pytest.mark.parametrize(("changes", "reason"), [
    ({"asked_at": NOW}, "RECORDED_AFTER_DEADLINE"),
    ({"text": question().text.replace("2026-11-08", "2026-11-30")}, "NOT_DUE"),
    ({"status": OpenQuestionStatus.OPEN, "answered_at": None}, "UNRESOLVED"),
    ({"answer_summary": "The investment was profitable."}, "UNCLASSIFIED_OUTCOME"),
    ({"source_refs": ()}, "SOURCE_REQUIRED"),
    ({"answer_summary": "Forecast outcome v1: OCCURRED\n"
                       "Observed at (UTC): 2026-10-31T00:00:00Z\n\n"
                       "Retrospectively entered."}, "OBSERVATION_OUTSIDE_REVIEW_WINDOW"),
    ({"answer_summary": "Forecast outcome v1: DID_NOT_OCCUR\n"
                       "Observed at (UTC): 2026-11-05T00:00:00Z\n\n"
                       "The window is incomplete."}, "OBSERVATION_OUTSIDE_ORIGINAL_WINDOW"),
])
def test_unresolved_retrospective_and_unsupported_answers_remain_outside_bins(changes, reason):
    actual, _, _ = service((question(**changes),))
    report = actual.probability_calibration("subject1")
    assert report["eligible_count"] == 0 and report["excluded_count"] == 1
    assert report["forecasts"][0]["exclusion"] == reason
    assert all(row["observed_frequency_percent"] is None for row in report["bins"])


def test_missing_or_pre_forecast_source_times_do_not_establish_outcomes():
    for fact_at in (None, ASKED - timedelta(days=1)):
        source = ResearchSourceSnapshot(REF, "Synthetic", fact_at, ASKED, "Fixture")
        actual, _, _ = service((question(),), source)
        report = actual.probability_calibration("subject1")
        assert report["forecasts"][0]["exclusion"] == "DATED_POST_FORECAST_EVIDENCE_REQUIRED"
    actual, _, uow = service((question(), question("unaffected", source_refs=())))
    uow.research_sources.get = lambda *args, **kwargs: None
    report = actual.probability_calibration("subject1")
    assert [row["exclusion"] for row in report["forecasts"]] == [
        "SOURCE_REQUIRED", "SOURCE_UNAVAILABLE",
    ]


def test_positive_result_requires_evidence_at_or_after_the_reported_event():
    event_at = datetime(2026, 11, 5, 10, tzinfo=UTC)
    earlier = ResearchSourceSnapshot(
        REF, "Earlier", event_at - timedelta(microseconds=1), NOW, "Fixture",
    )
    exact = ResearchSourceSnapshot(END_REF, "At event", event_at, NOW, "Fixture")
    actual, _, _ = service(
        (question("early"), question("exact", source_refs=(REF, END_REF))),
        lambda ref: earlier if ref == REF else exact,
    )
    report = actual.probability_calibration("subject1")
    assert report["eligible_count"] == report["bins"][1]["count"] == 1
    assert {row["question_id"]: row["exclusion"] for row in report["forecasts"]} == {
        "early": "EVENT_TIME_EVIDENCE_REQUIRED", "exact": None,
    }


def test_source_cannot_be_visible_at_answer_if_its_fact_or_record_is_later():
    on_time = ResearchSourceSnapshot(REF, "On time", NOW, NOW, "Fixture")
    late = NOW + timedelta(microseconds=1)
    for fact_at, recorded_at in ((late, NOW), (NOW, late)):
        future = ResearchSourceSnapshot(END_REF, "Future", fact_at, recorded_at, "Fixture")
        actual, _, _ = service(
            (question("exact"), question("mixed", source_refs=(REF, END_REF))),
            {REF: on_time, END_REF: future}.get,
        )
        report = actual.probability_calibration("subject1")
        assert report["eligible_count"] == report["bins"][1]["count"] == 1
        mixed = next(row for row in report["forecasts"] if row["question_id"] == "mixed")
        assert mixed["exclusion"] == "SOURCE_UNAVAILABLE"
        assert mixed["source_refs"][1]["available_at_answer"] is False
        assert "fact_at" not in mixed["source_refs"][1]


def test_empty_and_nonforecast_questions_keep_unknown_frequencies():
    actual, reads, _ = service((question(text="An ordinary research question."),))
    report = actual.probability_calibration("subject1")
    assert report["brier_score"] is None
    assert report["question_count"] == 1 and report["forecast_count"] == 0
    assert not reads
    assert all(row["count"] == 0 and row["observed_frequency_percent"] is None
               for row in report["bins"])
    assert parse_forecast(question().text).probability_percent == Decimal(20)
    assert probability_bins([(Decimal(0), False)])[0]["count"] == 1


def test_pending_forecasts_are_distinct_from_closed_or_unusable_records():
    future = question().text.replace("2026-11-08", "2026-11-30")
    actual, _, _ = service((
        question("eligible"),
        question("early-answer", text=future),
        question("due", status=OpenQuestionStatus.OPEN, answered_at=None),
        question("closed", status=OpenQuestionStatus.CLOSED_WITHOUT_ANSWER, answered_at=None),
        question("unusable", source_refs=()),
    ))
    report = actual.probability_calibration("subject1")
    assert report["eligible_count"] == 1
    assert report["pending_count"] == 2 and report["excluded_count"] == 4
    assert {
        row["question_id"]: row["exclusion"]
        for row in report["forecasts"] if row["pending"]
    } == {"early-answer": "NOT_DUE", "due": "UNRESOLVED"}
    assert all(row["answer_explanation"] is None for row in report["forecasts"] if row["pending"])


@pytest.mark.parametrize("before_deadline", [False, True])
def test_future_confirmed_answer_does_not_expose_its_fields_or_enter_the_bins(before_deadline):
    future = NOW + timedelta(microseconds=1)
    later_answer = question(answered_at=future, source_refs=(END_REF,))
    if before_deadline:
        later_answer.text = later_answer.text.replace("2026-11-08", "2026-11-30")
    actual, reads, _ = service((later_answer,))
    report = actual.probability_calibration("subject1")
    row, = report["forecasts"]
    assert row["question_version"] is None
    assert row["answered_at"] is None and row["source_refs"] == []
    assert row["outcome"] is None and row["answer_explanation"] is None
    assert row["exclusion"] == ("NOT_DUE" if before_deadline else "ANSWER_NOT_VISIBLE")
    assert row["pending"]
    assert report["eligible_count"] == 0 and report["pending_count"] == 1
    assert not reads


def test_later_ordinary_questions_do_not_displace_an_eligible_forecast():
    ordinary = tuple(
        question(f"ordinary-{index}", asked_at=ASKED + timedelta(days=1), text="Ordinary question")
        for index in range(501)
    )
    actual, _, _ = service((question(), *ordinary))
    report = actual.probability_calibration("subject1")
    assert report["question_count"] == 502
    assert report["coverage"] == "COMPLETE"
    assert report["omitted_forecast_count"] == 0
    assert report["forecasts"][0]["question_id"] == "forecast1"
    assert report["bins"][1]["count"] == 1


def test_partial_coverage_counts_omitted_forecasts_and_bounds_source_reads():
    forecasts = tuple(
        question(f"forecast-{index:03}", asked_at=ASKED + timedelta(seconds=index))
        for index in range(501)
    )
    actual, reads, _ = service(forecasts)
    report = actual.probability_calibration("subject1")
    assert report["coverage"] == "PARTIAL"
    assert report["omitted_forecast_count"] == 1
    assert report["forecasts"][-1]["question_id"] == "forecast-001"
    assert report["eligible_count"] == report["bins"][1]["count"] == len(reads) == 500


@pytest.mark.asyncio
async def test_console_reads_the_existing_question_service_without_business_writes():
    actual, _, _ = service((question(),))
    app = FastAPI()
    app.state.container = NS(services=NS(question_research=actual))
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test",
    ) as client:
        response = await client.get("/api/research/subject1/probability-calibration")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["data"]["eligible_count"] == 1
