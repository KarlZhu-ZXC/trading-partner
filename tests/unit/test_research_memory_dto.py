"""Phase 1C C1b research-memory DTO / search query / page / timeline contracts."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError
from research_memory_fixtures import (
    A_SHARE_INSTRUMENT,
    CASE_ID,
    DECISION_ID,
    EARLIER,
    EVENT_ID,
    EVIDENCE_ID,
    EVIDENCE_ID_2,
    JOURNAL_ID,
    LATER,
    NOW,
    REPORT_ID,
    REV_ID,
    RUN_ID,
    SNAPSHOT_ID,
    THESIS_ID,
    US_INSTRUMENT,
    _assessment,
    _decision,
    _event,
    _evidence,
    _journal,
    _link,
    _report,
)

from application.dto.research_memory import (
    DecisionRecordDTO,
    EvidenceAssessmentDTO,
    EvidenceDTO,
    JournalEntryDTO,
    JournalSearchPageDTO,
    ResearchEventDTO,
    ResearchReportDTO,
    ResearchSearchHitDTO,
    ResearchSearchPageDTO,
    ResearchSearchQuery,
    ResearchTimelineDTO,
    ResearchTimelineItemDTO,
    SubjectEvidenceLinkDTO,
)
from domain.common.enums import (
    EvidenceStance,
    EvidenceType,
    JournalEntryType,
    ResearchEventType,
    ResearchSearchEntityType,
    ResearchTimelineEntityType,
)
from domain.research.models import (
    RESEARCH_SCHEMA_VERSION,
)

NAIVE = datetime(2026, 7, 16, 12, 0, 0)


def _evidence_hit(**overrides: Any) -> ResearchSearchHitDTO:
    base: dict[str, Any] = {
        "entity_type": ResearchSearchEntityType.EVIDENCE,
        "entity_id": EVIDENCE_ID,
        "subject_id": CASE_ID,
        "title": "Moutai quote",
        "snippet": "Close snapshot",
        "visible_at": NOW,
        "occurred_at": EARLIER,
        "instrument_ids": (A_SHARE_INSTRUMENT,),
        "topic_tags": ("a-share",),
        "matched_stances": (EvidenceStance.SUPPORTS,),
        "matched_assessment_ids": (REV_ID,),
        "score": Decimal("1.25"),
        "source_name": "mock_a_share",
    }
    base.update(overrides)
    return ResearchSearchHitDTO(**base)


def _timeline_item(**overrides: Any) -> ResearchTimelineItemDTO:
    base: dict[str, Any] = {
        "entity_type": ResearchTimelineEntityType.EVIDENCE,
        "entity_id": EVIDENCE_ID,
        "subject_id": CASE_ID,
        "title": "Moutai quote",
        "summary": "Close snapshot",
        "occurred_at": NOW,
        "visible_at": NOW,
        "instrument_ids": (A_SHARE_INSTRUMENT,),
        "source_name": "mock_a_share",
    }
    base.update(overrides)
    return ResearchTimelineItemDTO(**base)


def _rebuild(dto: Any, **updates: Any) -> Any:
    """Re-validate a DTO after field updates (model_copy skips validation)."""
    data = dto.model_dump()
    data.update(updates)
    return type(dto).model_validate(data)


# --- Enum wire values ---


def test_research_search_entity_type_wire_values() -> None:
    assert [m.value for m in ResearchSearchEntityType] == [
        "evidence",
        "report",
        "event",
        "decision",
        "journal",
    ]


def test_research_timeline_entity_type_wire_values() -> None:
    assert [m.value for m in ResearchTimelineEntityType] == [
        "evidence",
        "report",
        "event",
        "decision",
        "journal",
        "thesis_revision",
        "candidate_resolution",
    ]


# --- EvidenceDTO ---


def test_evidence_dto_happy_path_and_from_domain() -> None:
    domain = _evidence(
        instrument_ids=(US_INSTRUMENT, A_SHARE_INSTRUMENT),
        topic_tags=("z-tag", "a-tag"),
    )
    dto = EvidenceDTO.from_domain(domain)
    assert dto.evidence_id == EVIDENCE_ID
    assert dto.instrument_ids == (US_INSTRUMENT, A_SHARE_INSTRUMENT)
    assert dto.topic_tags == ("z-tag", "a-tag")
    assert dto.title == domain.title
    assert dto.content_sha256 == domain.content_sha256
    assert dto.confidence == Decimal("0.9")
    assert dto.model_dump(mode="json")["evidence_type"] == "market_snapshot"
    assert dto.model_dump(mode="json")["origin"] == "external_fact"


def test_evidence_dto_extra_and_frozen() -> None:
    dto = EvidenceDTO.from_domain(_evidence())
    with pytest.raises(ValidationError):
        EvidenceDTO.model_validate({**dto.model_dump(), "extra_field": 1})
    with pytest.raises(ValidationError):
        dto.title = "mutated"  # type: ignore[misc]


# --- SubjectEvidenceLinkDTO ---


def test_case_evidence_link_dto_happy_and_from_domain() -> None:
    dto = SubjectEvidenceLinkDTO.from_domain(_link())
    assert dto.link_id == REV_ID
    assert dto.subject_id == CASE_ID
    assert dto.model_dump(mode="json")["linked_at"].startswith("2026-07-16")


# --- EvidenceAssessmentDTO ---


def test_evidence_assessment_dto_happy_and_from_domain() -> None:
    dto = EvidenceAssessmentDTO.from_domain(_assessment())
    assert dto.stance == EvidenceStance.SUPPORTS.value
    assert dto.materiality == Decimal("0.75")
    assert dto.model_dump(mode="json")["stance"] == "supports"


def test_evidence_assessment_dto_rejects_float_materiality() -> None:
    dto = EvidenceAssessmentDTO.from_domain(_assessment())
    with pytest.raises(ValidationError, match="materiality"):
        _rebuild(dto, materiality=0.5)


# --- ResearchReportDTO ---


def test_research_report_dto_happy_and_from_domain() -> None:
    domain = _report(research_run_id=RUN_ID)
    dto = ResearchReportDTO.from_domain(domain)
    assert dto.report_id == REPORT_ID
    assert dto.research_run_id == RUN_ID
    assert dto.model_dump(mode="json")["report_type"] == "deep_dive"


# --- ResearchEventDTO ---


def test_research_event_dto_happy_and_from_domain() -> None:
    dto = ResearchEventDTO.from_domain(_event())
    assert dto.event_type == ResearchEventType.EARNINGS.value
    assert dto.instrument_ids == (US_INSTRUMENT,)
    assert dto.model_dump(mode="json")["event_type"] == "earnings"


# --- DecisionRecordDTO ---


def test_decision_record_dto_happy_from_domain_and_execution_effect() -> None:
    dto = DecisionRecordDTO.from_domain(_decision())
    assert dto.execution_effect is False
    assert dto.model_dump()["execution_effect"] is False
    assert dto.model_dump(mode="json")["decision_type"] == "watch"
    assert dto.model_dump(mode="json")["confirmation_mode"] == "normal"
    with pytest.raises(ValidationError):
        _rebuild(dto, execution_effect=True)


def test_decision_record_dto_accepts_a_share_and_us_instruments() -> None:
    a = DecisionRecordDTO.from_domain(_decision(primary_instrument_id=A_SHARE_INSTRUMENT))
    u = DecisionRecordDTO.from_domain(_decision(primary_instrument_id=US_INSTRUMENT))
    assert a.primary_instrument_id == A_SHARE_INSTRUMENT
    assert u.primary_instrument_id == US_INSTRUMENT


# --- JournalEntryDTO ---


def test_journal_entry_dto_happy_and_from_domain() -> None:
    dto = JournalEntryDTO.from_domain(_journal())
    assert dto.entry_type == JournalEntryType.NOTE.value
    assert dto.model_dump(mode="json")["entry_type"] == "note"


def test_journal_entry_dto_optional_subject_id() -> None:
    dto = JournalEntryDTO.from_domain(_journal(subject_id=None))
    assert dto.subject_id is None


def test_all_seven_entity_dtos_reject_prefixes_time_duplicate_and_schema_version() -> None:
    evidence = EvidenceDTO.from_domain(_evidence())
    link = SubjectEvidenceLinkDTO.from_domain(_link())
    assessment = EvidenceAssessmentDTO.from_domain(_assessment())
    report = ResearchReportDTO.from_domain(_report())
    event = ResearchEventDTO.from_domain(_event())
    decision = DecisionRecordDTO.from_domain(_decision(position_context_snapshot_id=SNAPSHOT_ID))
    journal = JournalEntryDTO.from_domain(_journal())

    assert decision.position_context_snapshot_id == SNAPSHOT_ID

    prefix_checks: list[tuple[Any, str, str]] = [
        (evidence, "evidence_id", "ev_00000000-0000-7000-8000-000000000001"),
        (link, "link_id", JOURNAL_ID),
        (assessment, "assessment_id", "assessment_00000000-0000-7000-8000-000000000001"),
        (report, "report_id", CASE_ID),
        (event, "event_id", DECISION_ID),
        (decision, "decision_id", REPORT_ID),
        (decision, "position_context_snapshot_id", "snap_00000000-0000-7000-8000-000000000001"),
        (journal, "journal_id", RUN_ID),
    ]
    for dto, field, value in prefix_checks:
        with pytest.raises(ValidationError, match=field):
            _rebuild(dto, **{field: value})

    aware_time_checks = [
        (evidence, "observed_at"),
        (link, "linked_at"),
        (assessment, "assessed_at"),
        (report, "created_at"),
        (event, "occurred_at"),
        (decision, "recorded_at"),
        (journal, "created_at"),
    ]
    for dto, field in aware_time_checks:
        with pytest.raises(ValidationError):
            _rebuild(dto, **{field: NAIVE})

    duplicate_checks = [
        (evidence, {"instrument_ids": (A_SHARE_INSTRUMENT, A_SHARE_INSTRUMENT)}),
        (report, {"evidence_ids": (EVIDENCE_ID, EVIDENCE_ID)}),
    ]
    for dto, updates in duplicate_checks:
        with pytest.raises(ValidationError, match="duplicate"):
            _rebuild(dto, **updates)

    for dto in (evidence, link, assessment, report, event, decision, journal):
        for invalid_version in (True, False, 0, 2, 99):
            with pytest.raises(ValidationError, match="schema_version"):
                _rebuild(dto, schema_version=invalid_version)
        ok = _rebuild(dto, schema_version=RESEARCH_SCHEMA_VERSION)
        assert ok.schema_version == RESEARCH_SCHEMA_VERSION


# --- ResearchSearchQuery ---


def test_search_query_happy_paths() -> None:
    q = ResearchSearchQuery(text="margin", limit=10, offset=0)
    assert q.text == "margin"
    assert q.limit == 10
    assert q.entity_types == ()

    by_case = ResearchSearchQuery(subject_id=CASE_ID)
    assert by_case.subject_id == CASE_ID

    by_instrument = ResearchSearchQuery(instrument_id=A_SHARE_INSTRUMENT)
    assert by_instrument.instrument_id == A_SHARE_INSTRUMENT

    by_us = ResearchSearchQuery(instrument_id=US_INSTRUMENT)
    assert by_us.instrument_id == US_INSTRUMENT


def test_search_query_blank_text_normalizes_to_none_and_needs_other_filter() -> None:
    with pytest.raises(ValidationError, match="at least one"):
        ResearchSearchQuery(text="   ")
    with pytest.raises(ValidationError, match="at least one"):
        ResearchSearchQuery(text="")
    q = ResearchSearchQuery(text="  ", subject_id=CASE_ID)
    assert q.text is None
    q2 = ResearchSearchQuery(text="keep spaces  ", subject_id=CASE_ID)
    assert q2.text == "keep spaces  "


def test_search_query_thesis_only_leaves_entity_types_empty() -> None:
    """Thesis-only default entity types remain a service concern (C1b)."""
    q = ResearchSearchQuery(thesis_id=THESIS_ID)
    assert q.thesis_id == THESIS_ID
    assert q.entity_types == ()


def test_search_query_stances_require_case_or_thesis() -> None:
    with pytest.raises(ValidationError, match="stances"):
        ResearchSearchQuery(stances=(EvidenceStance.CONTRADICTS,), text="x")
    ok_case = ResearchSearchQuery(subject_id=CASE_ID, stances=(EvidenceStance.CONTRADICTS,))
    assert ok_case.stances == (EvidenceStance.CONTRADICTS.value,)
    ok_thesis = ResearchSearchQuery(thesis_id=THESIS_ID, stances=(EvidenceStance.SUPPORTS,))
    assert ok_thesis.stances == (EvidenceStance.SUPPORTS.value,)


def test_search_query_stances_reject_non_evidence_entity_types() -> None:
    with pytest.raises(ValidationError, match="entity_types"):
        ResearchSearchQuery(
            subject_id=CASE_ID,
            stances=(EvidenceStance.SUPPORTS,),
            entity_types=(ResearchSearchEntityType.REPORT,),
        )
    with pytest.raises(ValidationError, match="entity_types"):
        ResearchSearchQuery(
            subject_id=CASE_ID,
            stances=(EvidenceStance.SUPPORTS,),
            entity_types=(
                ResearchSearchEntityType.EVIDENCE,
                ResearchSearchEntityType.REPORT,
            ),
        )
    ok = ResearchSearchQuery(
        subject_id=CASE_ID,
        stances=(EvidenceStance.SUPPORTS,),
        entity_types=(ResearchSearchEntityType.EVIDENCE,),
    )
    assert ok.entity_types == (ResearchSearchEntityType.EVIDENCE.value,)
    ok_empty = ResearchSearchQuery(subject_id=CASE_ID, stances=(EvidenceStance.NEUTRAL,))
    assert ok_empty.entity_types == ()


def test_search_query_journal_entry_types_happy_and_standalone_filter() -> None:
    q = ResearchSearchQuery(
        journal_entry_types=(JournalEntryType.NOTE, JournalEntryType.POSTMORTEM)
    )
    assert q.journal_entry_types == (
        JournalEntryType.NOTE.value,
        JournalEntryType.POSTMORTEM.value,
    )
    assert q.entity_types == ()
    with_journal_entity = ResearchSearchQuery(
        journal_entry_types=(JournalEntryType.REFLECTION,),
        entity_types=(ResearchSearchEntityType.JOURNAL,),
    )
    assert with_journal_entity.entity_types == (ResearchSearchEntityType.JOURNAL.value,)


def test_search_query_journal_entry_types_reject_invalid_filter_combinations() -> None:
    invalid_cases = [
        {
            "journal_entry_types": (JournalEntryType.NOTE,),
            "entity_types": (ResearchSearchEntityType.REPORT,),
        },
        {
            "journal_entry_types": (JournalEntryType.NOTE,),
            "entity_types": (
                ResearchSearchEntityType.JOURNAL,
                ResearchSearchEntityType.EVIDENCE,
            ),
        },
        {
            "journal_entry_types": (JournalEntryType.NOTE,),
            "evidence_types": (EvidenceType.SEC_FILING,),
        },
        {
            "journal_entry_types": (JournalEntryType.NOTE,),
            "subject_id": CASE_ID,
            "stances": (EvidenceStance.SUPPORTS,),
        },
        {
            "journal_entry_types": (JournalEntryType.NOTE,),
            "thesis_id": THESIS_ID,
        },
    ]
    for payload in invalid_cases:
        with pytest.raises(ValidationError, match="journal_entry_types"):
            ResearchSearchQuery(**payload)


def test_search_query_rejects_duplicate_filter_tuples() -> None:
    with pytest.raises(ValidationError, match="duplicate"):
        ResearchSearchQuery(
            subject_id=CASE_ID,
            entity_types=(
                ResearchSearchEntityType.EVIDENCE,
                ResearchSearchEntityType.EVIDENCE,
            ),
        )
    with pytest.raises(ValidationError, match="duplicate"):
        ResearchSearchQuery(topic_tags=("a", "a"), subject_id=CASE_ID)
    with pytest.raises(ValidationError, match="duplicate"):
        ResearchSearchQuery(
            subject_id=CASE_ID,
            stances=(EvidenceStance.SUPPORTS, EvidenceStance.SUPPORTS),
        )
    with pytest.raises(ValidationError, match="duplicate"):
        ResearchSearchQuery(
            journal_entry_types=(JournalEntryType.NOTE, JournalEntryType.NOTE),
        )


def test_search_query_visible_range_and_aware_times() -> None:
    with pytest.raises(ValidationError, match="visible_to"):
        ResearchSearchQuery(visible_from=LATER, visible_to=EARLIER)
    ok = ResearchSearchQuery(visible_from=EARLIER, visible_to=LATER)
    assert ok.visible_from == EARLIER
    with pytest.raises(ValidationError):
        ResearchSearchQuery(as_of=NAIVE)
    with pytest.raises(ValidationError):
        ResearchSearchQuery(visible_from=NAIVE)


def test_search_query_limit_offset_and_id_prefixes() -> None:
    with pytest.raises(ValidationError):
        ResearchSearchQuery(subject_id=CASE_ID, limit=0)
    with pytest.raises(ValidationError):
        ResearchSearchQuery(subject_id=CASE_ID, limit=101)
    with pytest.raises(ValidationError):
        ResearchSearchQuery(subject_id=CASE_ID, offset=-1)
    with pytest.raises(ValidationError, match="subject_id"):
        ResearchSearchQuery(subject_id="bad_case")
    with pytest.raises(ValidationError, match="thesis_id"):
        ResearchSearchQuery(thesis_id="thesis_not-uuid7")


def test_search_query_extra_and_frozen() -> None:
    q = ResearchSearchQuery(subject_id=CASE_ID)
    with pytest.raises(ValidationError):
        ResearchSearchQuery.model_validate({**q.model_dump(), "extra": True})
    with pytest.raises(ValidationError):
        q.limit = 5  # type: ignore[misc]


def test_search_query_json_enum_wire_output() -> None:
    q = ResearchSearchQuery(
        subject_id=CASE_ID,
        entity_types=(ResearchSearchEntityType.DECISION, ResearchSearchEntityType.EVENT),
        evidence_types=(EvidenceType.SEC_FILING,),
        journal_entry_types=(),
        stances=(),
    )
    dumped = q.model_dump(mode="json")
    assert dumped["entity_types"] == ["decision", "event"]
    assert dumped["evidence_types"] == ["sec_filing"]
    assert dumped["journal_entry_types"] == []
    q_journal = ResearchSearchQuery(
        journal_entry_types=(JournalEntryType.OBSERVATION, JournalEntryType.QUESTION)
    )
    dumped_j = q_journal.model_dump(mode="json")
    assert dumped_j["journal_entry_types"] == ["observation", "question"]


# --- ResearchSearchHitDTO ---


def test_search_hit_happy_evidence_and_non_evidence() -> None:
    hit = _evidence_hit()
    assert hit.score == Decimal("1.25")
    assert hit.matched_stances == (EvidenceStance.SUPPORTS.value,)
    report_hit = _evidence_hit(
        entity_type=ResearchSearchEntityType.REPORT,
        entity_id=REPORT_ID,
        matched_stances=(),
        matched_assessment_ids=(),
        score=None,
    )
    assert report_hit.entity_type == ResearchSearchEntityType.REPORT.value
    assert report_hit.model_dump(mode="json")["entity_type"] == "report"


def test_search_hit_rejects_non_evidence_stances() -> None:
    with pytest.raises(ValidationError, match="non-Evidence"):
        _evidence_hit(
            entity_type=ResearchSearchEntityType.REPORT,
            entity_id=REPORT_ID,
            matched_stances=(EvidenceStance.SUPPORTS,),
            matched_assessment_ids=(),
        )
    with pytest.raises(ValidationError, match="non-Evidence"):
        _evidence_hit(
            entity_type=ResearchSearchEntityType.JOURNAL,
            entity_id=JOURNAL_ID,
            matched_stances=(),
            matched_assessment_ids=(REV_ID,),
        )


def test_search_hit_stance_and_assessment_cardinality_and_duplicates() -> None:
    hit = _evidence_hit(
        matched_stances=(EvidenceStance.SUPPORTS, EvidenceStance.CONTRADICTS),
        matched_assessment_ids=(REV_ID,),
    )
    assert len(hit.matched_stances) == 2
    assert len(hit.matched_assessment_ids) == 1
    with pytest.raises(ValidationError, match="duplicate"):
        _evidence_hit(matched_stances=(EvidenceStance.SUPPORTS, EvidenceStance.SUPPORTS))
    with pytest.raises(ValidationError, match="duplicate"):
        _evidence_hit(matched_assessment_ids=(REV_ID, REV_ID))


def test_search_hit_score_must_be_finite_decimal() -> None:
    with pytest.raises(ValidationError, match="score"):
        _evidence_hit(score=1.25)
    with pytest.raises(ValidationError, match="score"):
        _evidence_hit(score=Decimal("NaN"))
    with pytest.raises(ValidationError, match="score"):
        _evidence_hit(score=Decimal("Infinity"))
    ok = _evidence_hit(score=Decimal("0"))
    assert ok.score == Decimal("0")


def test_search_hit_rejects_naive_times_and_bad_entity_id() -> None:
    with pytest.raises(ValidationError):
        _evidence_hit(visible_at=NAIVE)
    with pytest.raises(ValidationError):
        _evidence_hit(occurred_at=NAIVE)
    with pytest.raises(ValidationError, match="entity_id"):
        _evidence_hit(entity_id="report_00000000-0000-7000-8000-000000000001")


def test_search_hit_a_share_and_us_instruments_unique() -> None:
    hit = _evidence_hit(instrument_ids=(A_SHARE_INSTRUMENT, US_INSTRUMENT))
    assert hit.instrument_ids == (A_SHARE_INSTRUMENT, US_INSTRUMENT)
    with pytest.raises(ValidationError, match="duplicate"):
        _evidence_hit(instrument_ids=(US_INSTRUMENT, US_INSTRUMENT))


# --- ResearchSearchPageDTO ---


def test_search_page_pagination_invariants_matrix() -> None:
    items = (_evidence_hit(),)
    item_variation = _evidence_hit(entity_id=EVIDENCE_ID_2)

    valid_cases = [
        {"items": items, "total": 5, "limit": 1, "offset": 0, "has_more": True},
        {"items": items, "total": 1, "limit": 20, "offset": 0, "has_more": False},
        {"items": items, "total": 10, "limit": 1, "offset": 3, "has_more": True},
        {"items": items, "total": 4, "limit": 1, "offset": 3, "has_more": False},
        {"items": (), "total": 0, "limit": 20, "offset": 100, "has_more": False},
        {"items": (), "total": 50, "limit": 20, "offset": 100, "has_more": False},
    ]
    for params in valid_cases:
        page = ResearchSearchPageDTO(**params)
        assert page.has_more == (page.offset + len(page.items) < page.total)
        if params["offset"] > params["total"]:
            assert page.has_more is False

    invalid_cases = [
        {"items": items, "total": 5, "limit": 1, "offset": 0, "has_more": False},
        {"items": items, "total": 1, "limit": 20, "offset": 0, "has_more": True},
        {
            "items": (items[0], item_variation),
            "total": 10,
            "limit": 1,
            "offset": 0,
            "has_more": True,
            "match": "len\\(items\\)",
        },
        {
            "items": items,
            "total": 0,
            "limit": 20,
            "offset": 0,
            "has_more": False,
            "match": "offset \\+ len\\(items\\)",
        },
        {
            "items": items,
            "total": 5,
            "limit": 20,
            "offset": 5,
            "has_more": False,
            "match": "offset \\+ len\\(items\\)",
        },
        {
            "items": items,
            "total": 2,
            "limit": 1,
            "offset": 2,
            "has_more": True,
            "match": "offset \\+ len\\(items\\)",
        },
        {
            "items": (),
            "total": 50,
            "limit": 20,
            "offset": 100,
            "has_more": True,
            "match": "has_more",
        },
    ]
    for params in invalid_cases:
        match = params.get("match", "has_more")
        kwargs = {k: v for k, v in params.items() if k != "match"}
        with pytest.raises(ValidationError, match=match):
            ResearchSearchPageDTO(**kwargs)


def test_search_page_extra_and_frozen() -> None:
    page = ResearchSearchPageDTO(items=(), total=0, limit=20, offset=0, has_more=False)
    with pytest.raises(ValidationError):
        ResearchSearchPageDTO.model_validate({**page.model_dump(), "extra": 1})
    with pytest.raises(ValidationError):
        page.total = 1  # type: ignore[misc]


def test_search_page_lower_bound_requires_more_even_when_candidates_are_exhausted() -> None:
    page = ResearchSearchPageDTO(
        items=(_evidence_hit(),),
        total=1,
        limit=20,
        offset=0,
        has_more=True,
        search_mode="hybrid",
        semantic_model="local-test-model",
        total_is_lower_bound=True,
    )
    assert page.has_more is True
    with pytest.raises(ValidationError, match="has_more"):
        ResearchSearchPageDTO(
            items=page.items,
            total=page.total,
            limit=page.limit,
            offset=page.offset,
            has_more=False,
            search_mode=page.search_mode,
            semantic_model=page.semantic_model,
            total_is_lower_bound=True,
        )


# --- JournalSearchPageDTO ---


def test_journal_search_page_pagination_invariants() -> None:
    entry = JournalEntryDTO.from_domain(_journal())
    page = JournalSearchPageDTO(items=(entry,), total=3, limit=1, offset=0, has_more=True)
    assert page.items == (entry,)
    with pytest.raises(ValidationError, match="has_more"):
        _rebuild(page, has_more=False)


# --- ResearchTimelineItemDTO / ResearchTimelineDTO ---


def test_timeline_item_happy_and_json_enum() -> None:
    item = _timeline_item(
        entity_type=ResearchTimelineEntityType.THESIS_REVISION,
        entity_id=REV_ID,
    )
    assert item.entity_type == ResearchTimelineEntityType.THESIS_REVISION.value
    assert item.model_dump(mode="json")["entity_type"] == "thesis_revision"
    cand = _timeline_item(
        entity_type=ResearchTimelineEntityType.CANDIDATE_RESOLUTION,
        entity_id=RUN_ID,
        instrument_ids=(),
        source_name=None,
    )
    assert cand.entity_id == RUN_ID


def test_timeline_item_rejects_wrong_id_prefix_and_naive() -> None:
    with pytest.raises(ValidationError, match="entity_id"):
        _timeline_item(
            entity_type=ResearchTimelineEntityType.CANDIDATE_RESOLUTION,
            entity_id=REV_ID,
        )
    with pytest.raises(ValidationError):
        _timeline_item(occurred_at=NAIVE)
    with pytest.raises(ValidationError):
        _timeline_item(visible_at=NAIVE)


def test_timeline_dto_happy_order_and_rejects_misorder() -> None:
    a = _timeline_item(
        entity_id=EVIDENCE_ID,
        occurred_at=LATER,
        visible_at=LATER,
    )
    b = _timeline_item(
        entity_type=ResearchTimelineEntityType.REPORT,
        entity_id=REPORT_ID,
        occurred_at=NOW,
        visible_at=NOW,
        instrument_ids=(),
        source_name=None,
    )
    c = _timeline_item(
        entity_type=ResearchTimelineEntityType.EVENT,
        entity_id=EVENT_ID,
        occurred_at=NOW,
        visible_at=EARLIER,
        instrument_ids=(US_INSTRUMENT,),
        source_name="sec",
    )
    # same occurred/visible → entity_id ASC
    d1 = _timeline_item(
        entity_type=ResearchTimelineEntityType.DECISION,
        entity_id=DECISION_ID,
        occurred_at=EARLIER,
        visible_at=EARLIER,
        instrument_ids=(),
        source_name=None,
    )
    d2_id = "decision_00000000-0000-7000-8000-000000000002"
    d2 = _timeline_item(
        entity_type=ResearchTimelineEntityType.DECISION,
        entity_id=d2_id,
        occurred_at=EARLIER,
        visible_at=EARLIER,
        instrument_ids=(),
        source_name=None,
    )
    ok = ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(a, b, c, d1, d2), total=5)
    assert ok.total == 5
    assert [i.entity_id for i in ok.items] == [
        EVIDENCE_ID,
        REPORT_ID,
        EVENT_ID,
        DECISION_ID,
        d2_id,
    ]

    with pytest.raises(ValidationError, match="ordered"):
        ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(b, a), total=2)
    with pytest.raises(ValidationError, match="ordered"):
        ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(c, b), total=2)
    with pytest.raises(ValidationError, match="ordered"):
        ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(d2, d1), total=2)


def test_timeline_dto_rejects_naive_as_of_and_extra() -> None:
    with pytest.raises(ValidationError):
        ResearchTimelineDTO(subject_id=CASE_ID, as_of=NAIVE, items=(), total=0)
    dto = ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(), total=0)
    with pytest.raises(ValidationError):
        ResearchTimelineDTO.model_validate({**dto.model_dump(), "extra": 1})
    with pytest.raises(ValidationError):
        dto.total = 1  # type: ignore[misc]


def test_timeline_dto_total_must_be_gte_len_items() -> None:
    """§17.1 C1b item 12: ResearchTimelineDTO.total >= len(items)."""
    item = _timeline_item()
    ok = ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(item,), total=1)
    assert ok.total == 1
    ok_more = ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(item,), total=5)
    assert ok_more.total == 5
    with pytest.raises(ValidationError, match="total must be >= len\\(items\\)"):
        ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(item,), total=0)
    empty = ResearchTimelineDTO(subject_id=CASE_ID, as_of=NOW, items=(), total=0)
    assert empty.total == 0
