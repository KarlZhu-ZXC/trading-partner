"""Focused historical-vintage tests for DecisionReplayService."""

from __future__ import annotations

from contextlib import nullcontext
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace as NS

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from application.services.decision_replay_service import DecisionReplayService
from domain.common.enums import (
    AssumptionStatus,
    ConfidenceBand,
    ConfirmationMode,
    DecisionType,
    InvalidationSeverity,
    InvalidationStatus,
    InvestmentRating,
    OpenQuestionStatus,
)
from domain.common.errors import DataContractError
from domain.research.evidence_impact import (
    EvidenceImpact,
    ResearchSourceRef,
    ResearchSourceSnapshot,
)
from domain.research.models import (
    Assumption,
    DecisionRecord,
    InvalidationCondition,
    OpenQuestion,
    ThesisRevision,
)
from domain.research.source_locator import ResearchSourceLocator
from domain.trade_plan.enums import (
    TradePlanComparator,
    TradePlanConditionMode,
    TradePlanConditionPhase,
    TradePlanFactType,
    TradePlanStatus,
)
from domain.trade_plan.models import TradePlan, TradePlanCondition
from interfaces.console.research_links_api import router

NOW = datetime(2026, 9, 23, 12, tzinfo=UTC)
CUTOFF = datetime(2026, 9, 10, 12, tzinfo=UTC)
SUBJECT_ID = "case_00000000-0000-7000-8000-000000000001"
OTHER_SUBJECT_ID = "case_00000000-0000-7000-8000-000000000002"
THESIS_ID = "thesis_00000000-0000-7000-8000-000000000001"
REVISION_ID = "rev_00000000-0000-7000-8000-000000000001"
LATE_REVISION_ID = "rev_00000000-0000-7000-8000-000000000002"
ASSUMPTION_ID = "assumption_00000000-0000-7000-8000-000000000001"
EVIDENCE_ID = "evidence_00000000-0000-7000-8000-000000000001"
EXTRA_EVIDENCE_ID = "evidence_00000000-0000-7000-8000-000000000002"
LATE_EVIDENCE_ID = "evidence_00000000-0000-7000-8000-000000000003"
NOTE_REVISION_ID = "external_note_revision_00000000-0000-7000-8000-000000000001"
MONITOR_RUN_ID = "monitor_run_00000000-0000-7000-8000-000000000001"
MONITOR_ID = "monitor_00000000-0000-7000-8000-000000000001"
IMPACT_ID = "impact_00000000-0000-7000-8000-000000000001"
CANDIDATE_ID = "run_00000000-0000-7000-8000-000000000001"
DECISION_ID = "decision_00000000-0000-7000-8000-000000000001"
PLAN_ID = "trade_plan_00000000-0000-7000-8000-000000000001"


class _Clock:
    def now(self) -> datetime:
        return NOW


def _decision(**updates: object) -> DecisionRecord:
    values: dict[str, object] = {
        "decision_id": DECISION_ID,
        "subject_id": SUBJECT_ID,
        "decision_type": DecisionType.NO_ACTION,
        "title": "Backdated review",
        "rationale": "Synthetic reviewed rationale",
        "decided_at": CUTOFF,
        "recorded_at": CUTOFF + timedelta(days=2),
        "decided_by": "user",
        "confirmation_mode": ConfirmationMode.NORMAL,
        "primary_instrument_id": None,
        "thesis_revision_ids": (REVISION_ID,),
        "evidence_ids": (EVIDENCE_ID,),
        "report_ids": (),
        "supersedes_decision_id": None,
        "position_context_snapshot_id": None,
        "schema_version": 1,
        "external_note_revision_id": None,
    }
    values.update(updates)
    return DecisionRecord(**values)  # type: ignore[arg-type]


def _revision(
    revision_id: str = REVISION_ID,
    *,
    subject_id: str = SUBJECT_ID,
    confirmed_at: datetime = CUTOFF - timedelta(days=1),
) -> ThesisRevision:
    return ThesisRevision(
        revision_id=revision_id,
        thesis_id=THESIS_ID,
        subject_id=subject_id,
        revision_no=1,
        supersedes_revision_no=None,
        statement="Demand remains durable",
        rationale="Long-term demand is intact",
        confidence_band=ConfidenceBand.MEDIUM,
        rating=InvestmentRating.BUY,
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        confirmed_by="user",
        proposed_at=confirmed_at - timedelta(hours=1),
        confirmed_at=confirmed_at,
        observation_window_start=None,
        observation_window_end=None,
        invalidation_check_note="Watch demand",
        schema_version=1,
    )


def _assumption(*, status: AssumptionStatus = AssumptionStatus.ACCEPTED) -> Assumption:
    retired_at = CUTOFF + timedelta(days=5) if status is AssumptionStatus.RETIRED else None
    return Assumption(
        assumption_id=ASSUMPTION_ID,
        thesis_id=THESIS_ID,
        subject_id=SUBJECT_ID,
        revision_no=1,
        statement="Capacity remains constrained",
        basis="Supplier commentary",
        falsifiability="Capacity expands materially",
        status=status,
        proposed_at=CUTOFF - timedelta(days=2),
        confirmed_at=CUTOFF - timedelta(days=1),
        proposed_by="codex",
        confirmed_by="user",
        retired_at=retired_at,
        retired_reason="Later evidence changed the view" if retired_at else None,
    )


def _source(
    ref: ResearchSourceRef,
    *,
    recorded_at: datetime,
    fact_at: datetime | None = None,
) -> ResearchSourceSnapshot:
    return ResearchSourceSnapshot(
        source=ref,
        title=f"Source {ref.source_id}",
        fact_at=fact_at or recorded_at,
        recorded_at=recorded_at,
        origin="SYNTHETIC",
    )


def _impact(version: int, *, state: str, confirmed_at: datetime) -> EvidenceImpact:
    return EvidenceImpact(
        impact_id=IMPACT_ID,
        version=version,
        subject_id=SUBJECT_ID,
        thesis_id=THESIS_ID,
        thesis_revision_id=REVISION_ID,
        assumption_id=ASSUMPTION_ID,
        source=ResearchSourceRef("EVIDENCE", EVIDENCE_ID),
        stance="supports",
        rationale="Source supports the assumption",
        state=state,
        confirmed_at=confirmed_at,
        confirmed_by="user",
        candidate_id=CANDIDATE_ID,
    )


def _service(
    *,
    decision: DecisionRecord | None = None,
    revisions: tuple[ThesisRevision, ...] = (),
    assumptions: tuple[Assumption, ...] = (),
    invalidations: tuple[InvalidationCondition, ...] = (),
    impacts: tuple[EvidenceImpact, ...] = (),
    sources: tuple[ResearchSourceSnapshot, ...] = (),
    questions: tuple[OpenQuestion, ...] = (),
    trade_plans: object | None = None,
) -> DecisionReplayService:
    selected_decision = decision or _decision()

    def target_history(subject_id, targets, *, through, after=None, active_at_cutoff=False, limit):
        matches = tuple(
            row for row in impacts
            if row.subject_id == subject_id
            and (row.thesis_revision_id, row.thesis_id, row.assumption_id) in targets
            and row.confirmed_at <= through and (after is None or row.confirmed_at > after)
        )
        if active_at_cutoff:
            newest = {row.impact_id: row for row in sorted(matches, key=lambda item: item.version)}
            matches = tuple(row for row in newest.values() if row.state == "ACTIVE")
        return matches[:limit]

    uow = NS(
        subjects=NS(get=lambda _: NS(subject_id=SUBJECT_ID)),
        decisions=NS(get=lambda _: selected_decision),
        revisions=NS(
            get=lambda revision_id: next(
                revision for revision in revisions if revision.revision_id == revision_id
            )
        ),
        assumptions=NS(list_by_revision=lambda *_: assumptions),
        invalidations=NS(list_by_revision=lambda *_: invalidations),
        evidence_impacts=NS(list_target_history=target_history),
        research_sources=NS(
            list_for_subject=lambda *_args, **_kwargs: sources,
            get=lambda _subject_id, ref, **_kwargs: next(
                (source for source in sources if source.source == ref), None
            ),
        ),
        questions=NS(list_by_subject=lambda _: questions),
        trade_plans=trade_plans,
    )
    return DecisionReplayService(
        lambda: nullcontext(uow),  # type: ignore[arg-type,return-value]
        _Clock(),
    )


@pytest.mark.asyncio
async def test_replay_includes_invalidation_definitions_visible_at_decision_time() -> None:
    original = InvalidationCondition(
        invalidation_id="inv_original", thesis_id=THESIS_ID, subject_id=SUBJECT_ID,
        revision_no=1, description="Original condition", observable="Original observable",
        severity=InvalidationSeverity.HARD, status=InvalidationStatus.TRIGGERED,
        proposed_at=CUTOFF - timedelta(days=1), confirmed_at=CUTOFF,
        last_checked_at=NOW, triggered_at=NOW, triggered_reason="Later trigger",
        proposed_by="user", confirmed_by="user",
    )
    service = _service(
        revisions=(_revision(),), invalidations=(
            original,
            replace(original, invalidation_id="inv_later",
                    confirmed_at=CUTOFF + timedelta(microseconds=1)),
            replace(original, invalidation_id="inv_other", subject_id=OTHER_SUBJECT_ID),
        ),
    )
    app = FastAPI()
    app.include_router(router)
    app.state.container = NS(services=NS(decision_replay=service))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(f"/api/research/{SUBJECT_ID}/decisions/{DECISION_ID}/replay")
    assert response.status_code == 200
    replay = response.json()["data"]
    assert replay["coverage"]["invalidations"] == "PARTIAL"
    assert replay["revisions"][0]["invalidations"] == [{
        "invalidation_id": "inv_original", "description": "Original condition",
        "observable": "Original observable", "severity": "hard",
        "confirmed_at": "2026-09-10T12:00:00Z",
    }]


def test_replay_uses_decided_cutoff_and_restores_pre_retraction_impact() -> None:
    active = _impact(1, state="ACTIVE", confirmed_at=CUTOFF - timedelta(days=2))
    later_retraction = _impact(
        2,
        state="RETRACTED",
        confirmed_at=CUTOFF + timedelta(days=3),
    )
    late_revision = _revision(
        LATE_REVISION_ID,
        confirmed_at=CUTOFF + timedelta(hours=1),
    )
    service = _service(
        decision=_decision(
            thesis_revision_ids=(REVISION_ID, LATE_REVISION_ID),
            evidence_ids=(EVIDENCE_ID, LATE_EVIDENCE_ID),
        ),
        revisions=(_revision(), late_revision),
        assumptions=(_assumption(status=AssumptionStatus.RETIRED),),
        impacts=(later_retraction, active),
        sources=(
            _source(ResearchSourceRef("EVIDENCE", EVIDENCE_ID), recorded_at=CUTOFF),
            _source(
                ResearchSourceRef("EVIDENCE", LATE_EVIDENCE_ID),
                recorded_at=CUTOFF + timedelta(days=1),
            ),
        ),
        questions=(
            OpenQuestion(
                question_id="question_00000000-0000-7000-8000-000000000001",
                subject_id=SUBJECT_ID,
                text="Did demand hold?",
                status=OpenQuestionStatus.ANSWERED,
                asked_at=CUTOFF - timedelta(days=1),
                answered_at=CUTOFF + timedelta(days=4),
                answer_summary="Later answer",
                closed_without_answer_reason=None,
                proposed_by="codex",
            ),
        ),
    )

    replay = service.get(SUBJECT_ID, DECISION_ID)

    assert replay.cutoff == CUTOFF
    assert [item.revision_id for item in replay.revisions] == [REVISION_ID]
    assumption = replay.revisions[0].assumptions[0]
    assert assumption.status is None
    assert assumption.retired_at is None
    assert assumption.retired_reason is None
    assert [(item.impact_id, item.version) for item in replay.impacts] == [(IMPACT_ID, 1)]
    assert replay.questions[0].text == "Did demand hold?"
    assert not hasattr(replay.questions[0], "answer_summary")
    assert replay.coverage["questions"] == "PARTIAL"
    assert "QUESTION_STATE_HISTORY_UNAVAILABLE" in replay.warnings
    assert any(
        item.reference_id == LATE_REVISION_ID and item.reason == "REVISION_AFTER_CUTOFF"
        for item in replay.excluded_references
    )
    assert any(
        item.reference_id == LATE_EVIDENCE_ID and item.reason == "SOURCE_NOT_AVAILABLE_AT_CUTOFF"
        for item in replay.excluded_references
    )


def test_replay_keeps_all_scoped_evidence_but_exact_observation_only() -> None:
    observation = ResearchSourceRef("OBSERVATION", NOTE_REVISION_ID)
    unrelated_observation = ResearchSourceRef(
        "OBSERVATION",
        "external_note_revision_00000000-0000-7000-8000-000000000002",
    )
    service = _service(
        sources=(
            _source(ResearchSourceRef("EVIDENCE", EVIDENCE_ID), recorded_at=CUTOFF),
            _source(ResearchSourceRef("EVIDENCE", EXTRA_EVIDENCE_ID), recorded_at=CUTOFF),
            _source(observation, recorded_at=CUTOFF),
            _source(unrelated_observation, recorded_at=CUTOFF),
        ),
        decision=_decision(external_note_revision_id=NOTE_REVISION_ID),
    )

    replay = service.get(SUBJECT_ID, DECISION_ID)
    refs = {(item.source.kind, item.source.source_id) for item in replay.sources}

    assert ("EVIDENCE", EVIDENCE_ID) in refs
    assert ("EVIDENCE", EXTRA_EVIDENCE_ID) in refs
    assert ("OBSERVATION", NOTE_REVISION_ID) in refs
    assert replay.external_note_revision_id == NOTE_REVISION_ID
    assert ("OBSERVATION", unrelated_observation.source_id) not in refs
    assert replay.coverage["sources"] == "PARTIAL"
    assert "OBSERVATION_SCOPE_UNAVAILABLE" in replay.warnings


def test_replay_rejects_cross_scope_and_future_decisions() -> None:
    service = _service(decision=_decision(subject_id=OTHER_SUBJECT_ID))
    with pytest.raises(DataContractError, match="does not belong"):
        service.get(SUBJECT_ID, DECISION_ID)

    future = _decision(
        decided_at=NOW + timedelta(minutes=1),
        recorded_at=NOW + timedelta(minutes=1),
    )
    service = _service(decision=future)
    with pytest.raises(DataContractError, match="future"):
        service.get(SUBJECT_ID, DECISION_ID)


def test_replay_revision_coverage_includes_exclusions_beyond_the_display_limit() -> None:
    revised = _decision(thesis_revision_ids=(REVISION_ID, LATE_REVISION_ID), evidence_ids=())
    assumptions = tuple(
        replace(
            _assumption(), assumption_id=f"assumption_00000000-0000-7000-8000-{i + 10:012}",
            confirmed_at=CUTOFF + timedelta(days=1),
        )
        for i in range(200)
    )
    result = _service(decision=revised, revisions=(_revision(),), assumptions=assumptions).get(
        SUBJECT_ID, DECISION_ID,
    )
    assert result.coverage["revisions"] == "PARTIAL"
    assert "REVISION_UNAVAILABLE" in result.warnings
    assert "EXCLUDED_REFERENCES_TRUNCATED" in result.warnings
    assert len(result.excluded_references) == 200
    assert [item.revision_id for item in result.revisions] == [REVISION_ID]


@pytest.mark.parametrize("explicit_evidence", [False, True])
def test_replay_reserves_source_space_for_the_original_note(explicit_evidence: bool) -> None:
    original = ResearchSourceRef("OBSERVATION", NOTE_REVISION_ID)
    ambient = tuple(
        _source(
            ResearchSourceRef("EVIDENCE", f"evidence_00000000-0000-7000-8000-{i + 10:012}"),
            recorded_at=CUTOFF,
        )
        for i in range(200)
    )
    evidence_ids = tuple(item.source.source_id for item in ambient) if explicit_evidence else ()
    service = _service(
        decision=_decision(external_note_revision_id=NOTE_REVISION_ID, evidence_ids=evidence_ids),
        sources=(*ambient, _source(original, recorded_at=CUTOFF - timedelta(days=1))),
    )
    result = service.get(SUBJECT_ID, DECISION_ID)
    assert len(result.sources) == 200
    assert result.sources[-1].source.source_id == original.source_id
    assert result.coverage["sources"] == "PARTIAL"
    assert "SOURCE_OUTPUT_CAP_REACHED" in result.warnings
    if explicit_evidence:
        assert any(
            item.reference_id == evidence_ids[-1] and item.reason == "SOURCE_OUTPUT_CAP_REACHED"
            for item in result.excluded_references
        )


def _plan(**updates: object) -> TradePlan:
    plan = TradePlan(
        plan_id=PLAN_ID,
        version=1,
        subject_id=SUBJECT_ID,
        # A valid pinned Plan is independent of the Decision's revision selection.
        thesis_id="thesis_00000000-0000-7000-8000-000000000002",
        instrument_id="equity:US:NVDA",
        status=TradePlanStatus.ACTIVE,
        valid_from=CUTOFF + timedelta(days=1),
        valid_until=CUTOFF + timedelta(days=30),
        currency="USD",
        reference_price=Decimal("123.45678901234567890123456789"),
        reference_price_at=CUTOFF,
        target_position_percent=Decimal("5.000000000000000001"),
        max_position_percent=Decimal("10"),
        risk_budget_percent=Decimal("0.500000000000000001"),
        stop_price=Decimal("99.99999999999999999999"),
        conditions=(
            TradePlanCondition(
                condition_code="later-event",
                phase=TradePlanConditionPhase.REVIEW,
                mode=TradePlanConditionMode.MONITORABLE,
                description="Revisit the outcome after the planned event",
                severity="MEDIUM",
                fact_type=TradePlanFactType.COMPANY_EVENT,
                metric_key="earnings",
                comparator=TradePlanComparator.OCCURRED,
                instrument_id="equity:US:NVDA",
                max_fact_age_seconds=86400,
                event_after=CUTOFF + timedelta(days=3),
            ),
            TradePlanCondition(
                condition_code="price-check",
                phase=TradePlanConditionPhase.ENTRY,
                mode=TradePlanConditionMode.MONITORABLE,
                description="Review the exact stored threshold",
                severity="INFO",
                fact_type=TradePlanFactType.PRICE,
                metric_key="close",
                comparator=TradePlanComparator.GTE,
                threshold=Decimal("125.000000000000000001"),
                unit="USD",
                instrument_id="equity:US:NVDA",
                max_fact_age_seconds=86400,
            ),
        ),
        notes="Original reviewed plan intent",
        confirmed_by="user",
        created_at=CUTOFF,
        idempotency_key="synthetic-plan-write-recovery-key",
    )
    return replace(plan, **updates)


class _PlanVersions:
    def __init__(self, result: TradePlan | None | Exception) -> None:
        self.result = result
        self.calls: list[tuple[str, int]] = []

    def get_version(self, plan_id: str, version: int) -> TradePlan | None:
        self.calls.append((plan_id, version))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def test_replay_plan_preserves_exact_decimals_and_future_intent_without_write_key() -> None:
    plans = _PlanVersions(_plan())
    replay = _service(
        decision=_decision(trade_plan_id=PLAN_ID, trade_plan_version=1),
        revisions=(_revision(),),
        trade_plans=plans,
    ).get(SUBJECT_ID, DECISION_ID)

    assert plans.calls == [(PLAN_ID, 1)]
    assert replay.coverage["trade_plan"] == "COMPLETE"
    assert replay.trade_plan_id == PLAN_ID
    assert replay.trade_plan_version == 1
    assert replay.trade_plan is not None
    assert replay.trade_plan.thesis_id != replay.revisions[0].thesis_id
    assert replay.trade_plan.valid_from > CUTOFF
    assert replay.trade_plan.valid_until > CUTOFF
    assert replay.trade_plan.conditions[0].event_after > CUTOFF
    wire = replay.model_dump(mode="json")["trade_plan"]
    assert wire["reference_price"] == "123.45678901234567890123456789"
    assert wire["target_position_percent"] == "5.000000000000000001"
    assert wire["risk_budget_percent"] == "0.500000000000000001"
    assert wire["stop_price"] == "99.99999999999999999999"
    assert wire["conditions"][1]["threshold"] == "125.000000000000000001"
    assert wire["execution_effect"] is False
    assert "idempotency_key" not in wire
    assert "synthetic-plan-write-recovery-key" not in replay.model_dump_json()


@pytest.mark.parametrize("late_field", ["created_at", "reference_price_at"])
def test_replay_plan_uses_decided_cutoff_not_later_recorded_time(late_field: str) -> None:
    plans = _PlanVersions(_plan(**{late_field: CUTOFF + timedelta(seconds=1)}))
    replay = _service(
        decision=_decision(trade_plan_id=PLAN_ID, trade_plan_version=1),
        revisions=(_revision(),),
        trade_plans=plans,
    ).get(SUBJECT_ID, DECISION_ID)

    assert replay.trade_plan is None
    assert replay.coverage["trade_plan"] == "UNAVAILABLE"
    assert "TRADE_PLAN_AFTER_CUTOFF" in replay.warnings
    assert replay.recorded_at > plans.result.created_at  # type: ignore[union-attr]
    assert len(replay.revisions) == 1


@pytest.mark.parametrize(
    ("result", "reason"),
    [
        (None, "TRADE_PLAN_UNAVAILABLE"),
        (RuntimeError("private repository diagnostic"), "TRADE_PLAN_UNAVAILABLE"),
        (_plan(subject_id=OTHER_SUBJECT_ID), "TRADE_PLAN_SCOPE_INVALID"),
        (_plan(version=2), "TRADE_PLAN_REFERENCE_MISMATCH"),
        (
            _plan(plan_id="trade_plan_00000000-0000-7000-8000-000000000002"),
            "TRADE_PLAN_REFERENCE_MISMATCH",
        ),
    ],
)
def test_unavailable_plan_keeps_other_replay_sections(
    result: TradePlan | None | Exception, reason: str
) -> None:
    plans = _PlanVersions(result)
    replay = _service(
        decision=_decision(trade_plan_id=PLAN_ID, trade_plan_version=1),
        revisions=(_revision(),),
        trade_plans=plans,
    ).get(SUBJECT_ID, DECISION_ID)

    assert plans.calls == [(PLAN_ID, 1)]
    assert replay.trade_plan is None
    assert replay.trade_plan_id == PLAN_ID
    assert replay.trade_plan_version == 1
    assert replay.coverage["trade_plan"] == "UNAVAILABLE"
    assert reason in replay.warnings
    assert any(item.reason == reason for item in replay.excluded_references)
    assert len(replay.revisions) == 1
    assert "private repository diagnostic" not in replay.model_dump_json()


@pytest.mark.parametrize("field", ["created_at", "reference_price_at"])
def test_replay_withholds_plan_with_naive_fact_or_recorded_time(field: str) -> None:
    plan = _plan()
    object.__setattr__(plan, field, CUTOFF.replace(tzinfo=None))
    replay = _service(
        decision=_decision(trade_plan_id=PLAN_ID, trade_plan_version=1),
        trade_plans=_PlanVersions(plan),
    ).get(SUBJECT_ID, DECISION_ID)
    assert replay.trade_plan is None
    assert replay.coverage["trade_plan"] == "UNAVAILABLE"
    assert "TRADE_PLAN_UNAVAILABLE" in replay.warnings


@pytest.mark.parametrize("missing_field", ["trade_plan_id", "trade_plan_version"])
def test_replay_partial_plan_binding_is_unavailable_without_repository_read(
    missing_field: str,
) -> None:
    decision = _decision(trade_plan_id=PLAN_ID, trade_plan_version=1)
    object.__setattr__(decision, missing_field, None)
    plans = _PlanVersions(_plan())
    replay = _service(decision=decision, trade_plans=plans).get(SUBJECT_ID, DECISION_ID)
    assert replay.trade_plan is None
    assert replay.coverage["trade_plan"] == "UNAVAILABLE"
    assert "TRADE_PLAN_REFERENCE_INVALID" in replay.warnings
    assert not plans.calls


def test_legacy_decision_has_no_plan_binding_and_never_reads_plans() -> None:
    plans = _PlanVersions(_plan())
    replay = _service(trade_plans=plans).get(SUBJECT_ID, DECISION_ID)
    assert replay.trade_plan is None
    assert replay.trade_plan_id is None
    assert replay.trade_plan_version is None
    assert replay.coverage["trade_plan"] == "NOT_APPLICABLE"
    assert not plans.calls


def test_replay_link_uses_review_cutoff_even_when_source_is_visible_at_decision():
    locator = ResearchSourceLocator(kind="EVIDENCE_FIELD", fingerprint="a" * 64, path=("text",))
    reviewed_at = CUTOFF - timedelta(days=1)
    impact = replace(
        _impact(1, state="ACTIVE", confirmed_at=CUTOFF),
        source_locator=locator, source_reviewed_as_of=reviewed_at,
    )
    source = _source(impact.source, recorded_at=reviewed_at)
    args = dict(revisions=(_revision(),), assumptions=(_assumption(),), impacts=(impact,))
    visible = _service(**args, sources=(source,)).get(SUBJECT_ID, DECISION_ID)
    assert visible.impacts[0].source_available
    assert visible.impacts[0].source_snapshot.recorded_at == reviewed_at
    late = replace(source, recorded_at=reviewed_at + timedelta(microseconds=1))
    replay = _service(**args, sources=(late,)).get(SUBJECT_ID, DECISION_ID)
    assert replay.sources[0].recorded_at == late.recorded_at
    link, = replay.impacts
    assert not link.source_available and link.source_snapshot is None
    assert link.source_locator.fingerprint == locator.fingerprint
    assert replay.coverage["impacts"] == "PARTIAL"
    assert "IMPACT_SOURCE_UNAVAILABLE_AT_REVIEW" in replay.warnings


def test_legacy_replay_link_cannot_use_a_source_recorded_after_confirmation():
    confirmed_at = CUTOFF - timedelta(hours=1)
    impact = _impact(1, state="ACTIVE", confirmed_at=confirmed_at)
    source = _source(impact.source, recorded_at=CUTOFF)
    args = dict(revisions=(_revision(),), assumptions=(_assumption(),), impacts=(impact,))

    replay = _service(**args, sources=(source,)).get(SUBJECT_ID, DECISION_ID)
    assert replay.sources[0].recorded_at == CUTOFF
    assert not replay.impacts[0].source_available
    assert replay.coverage["impacts"] == "PARTIAL"

    original = replace(source, recorded_at=confirmed_at, fact_at=confirmed_at)
    replay = _service(**args, sources=(original,)).get(SUBJECT_ID, DECISION_ID)
    assert replay.impacts[0].source_available
    assert replay.impacts[0].source_snapshot == replay.sources[0]


def test_followup_uses_original_targets_and_confirmation_vintage():
    after = CUTOFF + timedelta(days=3)
    old = _impact(1, state="ACTIVE", confirmed_at=CUTOFF)
    locator = ResearchSourceLocator(kind="EVIDENCE_FIELD", fingerprint="a" * 64, path=("text",))
    retracted = replace(
        _impact(2, state="RETRACTED", confirmed_at=after),
        source_locator=locator, source_reviewed_as_of=CUTOFF,
    )
    other = replace(retracted, thesis_revision_id=LATE_REVISION_ID)
    future = replace(retracted, confirmed_at=NOW + timedelta(microseconds=1))
    source = _source(retracted.source, recorded_at=CUTOFF)
    args = dict(revisions=(_revision(),), assumptions=(_assumption(),))
    service = _service(**args, impacts=(future, other, old, retracted), sources=(source,))
    followup = service.followup(SUBJECT_ID, DECISION_ID)
    assert [(r.version, r.state) for r in followup.changes] == [(2, "RETRACTED")]
    assert followup.changes[0].source_snapshot.recorded_at == CUTOFF
    assert followup.changes[0].source_locator.fingerprint == locator.fingerprint
    assert followup.changes[0].source_reviewed_as_of == CUTOFF
    assert followup.coverage == "COMPLETE" and followup.cutoff == CUTOFF
    original = service.get(SUBJECT_ID, DECISION_ID)
    assert [(impact.version, impact.state) for impact in original.impacts] == [(1, "ACTIVE")]
    late_source = _service(
        **args,
        impacts=(retracted,),
        sources=(replace(source, fact_at=after + timedelta(microseconds=1)),),
    )
    incomplete = late_source.followup(SUBJECT_ID, DECISION_ID)
    assert incomplete.coverage == "PARTIAL" and incomplete.changes[0].source_snapshot is None
    no_target = _service(decision=_decision(thesis_revision_ids=()), impacts=(retracted,))
    assert no_target.followup(SUBJECT_ID, DECISION_ID).coverage == "NOT_APPLICABLE"
    with pytest.raises(DataContractError):
        service.followup(SUBJECT_ID, "other-decision")
