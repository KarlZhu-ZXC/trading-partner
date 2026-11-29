"""Durable source and evidence-impact storage regressions."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text, update
from sqlalchemy.orm import Session

from domain.common.enums import OpenQuestionStatus
from domain.common.errors import DataContractError, ImmutableResearchRecord
from domain.research.evidence_impact import EvidenceImpact, ResearchSourceRef
from domain.research.subject_models import OpenQuestion
from infrastructure.persistence.orm import (
    AssumptionRow,
    CandidateThesisRevisionRow,
    EvidenceImpactRow,
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
    MonitorIdentityRow,
    MonitorRunObservationRow,
    MonitorRunRow,
    MonitorVersionRow,
    ResearchEvidenceRow,
    ResearchSubjectRow,
    SubjectEvidenceLinkRow,
    ThesisRevisionRow,
    ThesisRow,
)
from infrastructure.persistence.repositories.open_question import (
    SqlAlchemyOpenQuestionRepository,
)
from infrastructure.persistence.repositories.research_links import (
    SqlAlchemyEvidenceImpactRepository,
    SqlAlchemyResearchSourceRepository,
)

NOW = datetime(2026, 9, 20, 12, tzinfo=UTC)
PAST = datetime(2026, 9, 20, 15, tzinfo=timezone(timedelta(hours=8)))
FUTURE = datetime(2026, 9, 20, 7, tzinfo=timezone(timedelta(hours=-7)))

SUBJECT = "case_00000000-0000-7000-8000-000000000001"
OTHER_SUBJECT = "case_00000000-0000-7000-8000-000000000002"
THESIS = "thesis_00000000-0000-7000-8000-000000000001"
REVISION = "rev_00000000-0000-7000-8000-000000000001"
ASSUMPTION = "rev_00000000-0000-7000-8000-000000000011"
MONITOR = "monitor_00000000-0000-7000-8000-000000000001"
NOTE = "external_note_00000000-0000-7000-8000-000000000001"
INSTRUMENT = "equity:US:NVDA"


def _subject(subject_id: str, *, primary_instrument_id: str | None = None) -> ResearchSubjectRow:
    timestamp = NOW.isoformat()
    return ResearchSubjectRow(
        subject_id=subject_id,
        subject_type="theme",
        title=subject_id,
        summary="storage fixture",
        status="active",
        primary_instrument_id=primary_instrument_id,
        topic_tags_json=(),
        created_at=timestamp,
        updated_at=timestamp,
        created_by="user",
        archived_at=None,
        archived_reason=None,
        linked_subject_ids_json=(),
        evidence_ids_json=(),
        report_ids_json=(),
        event_ids_json=(),
        decision_ids_json=(),
        schema_version=1,
    )


def _evidence_row(evidence_id: str, when: datetime, *, title: str) -> ResearchEvidenceRow:
    return ResearchEvidenceRow(
        evidence_id=evidence_id,
        evidence_type="fundamental_snapshot",
        origin="external_fact",
        title=title,
        summary="must never be returned by source snapshots",
        content_text="private body must never be returned by source snapshots",
        structured_data_json=None,
        source_name="fixture",
        source_vendor=None,
        source_record_id=evidence_id,
        source_url="https://example.test/filing",
        published_at=when.isoformat(),
        observed_at=when.isoformat(),
        effective_from=None,
        effective_to=None,
        instrument_ids_json=(),
        topic_tags_json=(),
        quality="primary",
        reliability="high",
        confidence_decimal="1",
        content_sha256=(evidence_id[-1] * 64),
        supersedes_evidence_id=None,
        recorded_by="user",
        schema_version=1,
    )


def _observation_rows(
    note_id: str,
    revision_id: str,
    when: datetime,
    *,
    coverage: str,
) -> tuple[ExternalNoteIdentityRow, ExternalNoteRevisionRow]:
    identity = ExternalNoteIdentityRow(
        note_id=note_id,
        source="FIXTURE",
        external_id=note_id,
        title="fixture note",
        primary_instrument_id=INSTRUMENT,
        created_at=when.isoformat(),
        last_seen_at=when.isoformat(),
    )
    revision = ExternalNoteRevisionRow(
        note_revision_id=revision_id,
        note_id=note_id,
        version=1,
        content_sha256=revision_id[-1] * 64,
        source_revision_key=revision_id,
        title="Historical Observation",
        summary="private summary",
        full_body="private body",
        coverage=coverage,
        source_timestamp=when.isoformat(),
        observed_at=when.isoformat(),
        visibility="owner",
        related_stock_ids=(),
        related_codes=(),
        blocks_json="[]",
    )
    return identity, revision


def _monitor_rows(
    run_id: str,
    when: datetime,
    *,
    rule_code: str,
    state: str = "TRIGGERED",
    monitor_version: int = 1,
) -> tuple[MonitorRunRow, MonitorRunObservationRow]:
    return (
        MonitorRunRow(
            run_id=run_id,
            requested_monitor_ids=(MONITOR,),
            selected_monitor_ids=(MONITOR,),
            cadence="ON_DEMAND",
            as_of=when.isoformat(),
            started_at=when.isoformat(),
            completed_at=when.isoformat(),
            status="SUCCEEDED",
            monitors_evaluated=1,
            rules_evaluated=1,
            events_created=1 if state == "TRIGGERED" else 0,
            warning_codes=(),
            error_codes=(),
            observation_history_complete=True,
        ),
        MonitorRunObservationRow(
            run_id=run_id,
            monitor_id=MONITOR,
            rule_code=rule_code,
            monitor_version=monitor_version,
            instrument_id=INSTRUMENT,
            severity="INFO",
            state=state,
            observed_value="1",
            threshold_value=None,
            distance_value=None,
            distance_percent=None,
            fact_as_of=when.isoformat(),
            fact_age_seconds=0,
            warning_codes=("FIXTURE_WARNING",),
            error_codes=(),
            message="fixture",
            diagnostics_json="[]",
        ),
    )


def test_sources_are_point_in_time_scoped_and_metadata_only(migrated_sqlite_url: str) -> None:
    engine = create_engine(migrated_sqlite_url)
    with Session(engine) as session:
        session.add_all(
            (
                _subject(SUBJECT, primary_instrument_id=INSTRUMENT),
                _subject(OTHER_SUBJECT),
                _evidence_row(
                    "evidence_00000000-0000-7000-8000-000000000001",
                    PAST,
                    title="Past evidence",
                ),
                _evidence_row(
                    "evidence_00000000-0000-7000-8000-000000000002",
                    FUTURE,
                    title="Future evidence",
                ),
                _evidence_row(
                    "evidence_00000000-0000-7000-8000-000000000003",
                    PAST,
                    title="Other subject evidence",
                ),
                SubjectEvidenceLinkRow(
                    link_id="rev_00000000-0000-7000-8000-000000000101",
                    subject_id=SUBJECT,
                    evidence_id="evidence_00000000-0000-7000-8000-000000000001",
                    linked_at=PAST.isoformat(),
                    linked_by="user",
                    schema_version=1,
                ),
                SubjectEvidenceLinkRow(
                    link_id="rev_00000000-0000-7000-8000-000000000102",
                    subject_id=SUBJECT,
                    evidence_id="evidence_00000000-0000-7000-8000-000000000002",
                    linked_at=FUTURE.isoformat(),
                    linked_by="user",
                    schema_version=1,
                ),
                SubjectEvidenceLinkRow(
                    link_id="rev_00000000-0000-7000-8000-000000000103",
                    subject_id=OTHER_SUBJECT,
                    evidence_id="evidence_00000000-0000-7000-8000-000000000003",
                    linked_at=PAST.isoformat(),
                    linked_by="user",
                    schema_version=1,
                ),
            )
        )
        full_identity, full_revision = _observation_rows(
            NOTE,
            "external_note_revision_00000000-0000-7000-8000-000000000001",
            PAST,
            coverage="FULL",
        )
        summary_identity, summary_revision = _observation_rows(
            "external_note_00000000-0000-7000-8000-000000000002",
            "external_note_revision_00000000-0000-7000-8000-000000000002",
            PAST,
            coverage="SUMMARY_ONLY",
        )
        future_identity, future_revision = _observation_rows(
            "external_note_00000000-0000-7000-8000-000000000003",
            "external_note_revision_00000000-0000-7000-8000-000000000003",
            FUTURE,
            coverage="FULL",
        )
        session.add_all(
            (
                full_identity,
                full_revision,
                summary_identity,
                summary_revision,
                future_identity,
                future_revision,
                MonitorIdentityRow(monitor_id=MONITOR, created_at=PAST.isoformat()),
                MonitorVersionRow(
                    monitor_id=MONITOR,
                    version=1,
                    name="Historical monitor definition",
                    subject_id=SUBJECT,
                    primary_instrument_id=INSTRUMENT,
                    trade_plan_id=None,
                    trade_plan_version=None,
                    cadence="ON_DEMAND",
                    interval_minutes=None,
                    status="ACTIVE",
                    rules_json="[]",
                    judgment_policy_json=None,
                    valid_until=None,
                    confirmed_by="user",
                    idempotency_key="monitor-version-1",
                    created_at=PAST.isoformat(),
                    schema_version=1,
                ),
                # This is deliberately the wrong current scope.  A source
                # read must use the observation's historical monitor_version.
                MonitorVersionRow(
                    monitor_id=MONITOR,
                    version=2,
                    name="Wrong current definition",
                    subject_id=OTHER_SUBJECT,
                    primary_instrument_id=None,
                    trade_plan_id=None,
                    trade_plan_version=None,
                    cadence="ON_DEMAND",
                    interval_minutes=None,
                    status="ACTIVE",
                    rules_json="[]",
                    judgment_policy_json=None,
                    valid_until=None,
                    confirmed_by="user",
                    idempotency_key="monitor-version-2",
                    created_at=PAST.isoformat(),
                    schema_version=1,
                ),
                MonitorVersionRow(
                    monitor_id=MONITOR,
                    version=3,
                    name="Future recorded definition",
                    subject_id=SUBJECT,
                    primary_instrument_id=INSTRUMENT,
                    trade_plan_id=None,
                    trade_plan_version=None,
                    cadence="ON_DEMAND",
                    interval_minutes=None,
                    status="ACTIVE",
                    rules_json="[]",
                    judgment_policy_json=None,
                    valid_until=None,
                    confirmed_by="user",
                    idempotency_key="monitor-version-3",
                    created_at=FUTURE.isoformat(),
                    schema_version=1,
                ),
                *_monitor_rows(
                    "monitor_run_00000000-0000-7000-8000-000000000001",
                    PAST,
                    rule_code="margin",
                ),
                *_monitor_rows(
                    "monitor_run_00000000-0000-7000-8000-000000000002",
                    FUTURE,
                    rule_code="future",
                ),
                *_monitor_rows(
                    "monitor_run_00000000-0000-7000-8000-000000000003",
                    PAST,
                    rule_code="not-evaluated",
                    state="NOT_EVALUATED",
                ),
                *_monitor_rows(
                    "monitor_run_00000000-0000-7000-8000-000000000004",
                    PAST,
                    rule_code="future-definition",
                    monitor_version=3,
                ),
            )
        )
        empty_evidence = _evidence_row(
            "evidence_00000000-0000-7000-8000-000000000004",
            PAST,
            title="Metadata only",
        )
        empty_evidence.content_text = None
        empty_evidence.published_at = None
        session.add_all(
            (
                empty_evidence,
                SubjectEvidenceLinkRow(
                    link_id="rev_00000000-0000-7000-8000-000000000104",
                    subject_id=SUBJECT,
                    evidence_id=empty_evidence.evidence_id,
                    linked_at=PAST.isoformat(),
                    linked_by="user",
                    schema_version=1,
                ),
            )
        )
        session.commit()

        repository = SqlAlchemyResearchSourceRepository(session)
        past_evidence = ResearchSourceRef(
            "EVIDENCE", "evidence_00000000-0000-7000-8000-000000000001"
        )
        future_evidence = ResearchSourceRef(
            "EVIDENCE", "evidence_00000000-0000-7000-8000-000000000002"
        )
        full_observation = ResearchSourceRef(
            "OBSERVATION", "external_note_revision_00000000-0000-7000-8000-000000000001"
        )
        summary_observation = ResearchSourceRef(
            "OBSERVATION", "external_note_revision_00000000-0000-7000-8000-000000000002"
        )
        future_observation = ResearchSourceRef(
            "OBSERVATION", "external_note_revision_00000000-0000-7000-8000-000000000003"
        )
        past_monitor = ResearchSourceRef(
            "MONITOR",
            "monitor_run_00000000-0000-7000-8000-000000000001",
            MONITOR,
            "margin",
        )
        future_monitor = ResearchSourceRef(
            "MONITOR",
            "monitor_run_00000000-0000-7000-8000-000000000002",
            MONITOR,
            "future",
        )
        not_evaluated_monitor = ResearchSourceRef(
            "MONITOR",
            "monitor_run_00000000-0000-7000-8000-000000000003",
            MONITOR,
            "not-evaluated",
        )

        evidence = repository.get(SUBJECT, past_evidence, as_of=NOW)
        assert evidence is not None and evidence.title == "Past evidence"
        undated_ref = ResearchSourceRef("EVIDENCE", empty_evidence.evidence_id)
        undated = repository.get(SUBJECT, undated_ref, as_of=NOW)
        assert undated is not None and undated.fact_at is None and undated.recorded_at == PAST
        assert undated in repository.list_for_subject(SUBJECT, as_of=NOW)
        assert evidence.source_name == "fixture"
        assert evidence.source_url == "https://example.test/filing"
        assert not hasattr(evidence, "summary") and not hasattr(evidence, "content_text")
        assert repository.get(SUBJECT, future_evidence, as_of=NOW) is None
        observation = repository.get(SUBJECT, full_observation, as_of=NOW)
        assert observation is not None
        assert observation.origin == "EXTERNAL_OBSERVATION"
        assert observation.warning_codes == ("SOURCE_ATTRIBUTION_REQUIRES_REVIEW",)
        assert not hasattr(observation, "summary") and not hasattr(observation, "full_body")
        assert repository.get(SUBJECT, summary_observation, as_of=NOW) is None
        assert repository.get(SUBJECT, future_observation, as_of=NOW) is None
        monitor = repository.get(SUBJECT, past_monitor, as_of=NOW)
        assert monitor is not None and monitor.title == "Historical monitor definition · margin"
        assert monitor.origin == "SYSTEM_DERIVED"
        assert monitor.warning_codes == ("FIXTURE_WARNING",)
        assert repository.get(SUBJECT, future_monitor, as_of=NOW) is None
        assert repository.get(SUBJECT, not_evaluated_monitor, as_of=NOW) is None

        # Explicit reading has the same scope/cutoff gates as metadata. It never
        # substitutes Evidence.summary or a Monitor's newer definition.
        stored = repository.read_content(SUBJECT, past_evidence, as_of=NOW)
        assert stored is not None and stored.author is None and stored.recorded_by == "user"
        assert stored.sections == (
            (
                "Stored source text",
                "private body must never be returned by source snapshots",
            ),
        )
        facts = repository.read_content(SUBJECT, past_monitor, as_of=NOW)
        assert facts is not None and facts.author == "SYSTEM"
        assert '"monitor_version": 1' in facts.sections[0][1]
        assert '"observed_value": "1"' in facts.sections[0][1]
        for ref in (future_evidence, future_monitor, not_evaluated_monitor):
            assert repository.read_content(SUBJECT, ref, as_of=NOW) is None
        future_definition = ResearchSourceRef(
            "MONITOR",
            "monitor_run_00000000-0000-7000-8000-000000000004",
            MONITOR,
            "future-definition",
        )
        assert repository.read_content(SUBJECT, future_definition, as_of=NOW) is None
        assert all(
            item.source != future_definition
            for item in repository.list_for_subject(SUBJECT, as_of=NOW)
        )
        for ref in (past_evidence, past_monitor):
            assert repository.read_content(OTHER_SUBJECT, ref, as_of=NOW) is None
        assert repository.read_content(SUBJECT, summary_observation, as_of=NOW) is None
        assert (
            repository.read_content(
                SUBJECT,
                ResearchSourceRef("EVIDENCE", empty_evidence.evidence_id),
                as_of=NOW,
            )
            is None
        )

        bounded = repository.list_for_subject(SUBJECT, as_of=NOW, limit=1)
        assert len(bounded) == 2
        assert {item.source.kind for item in bounded} <= {"EVIDENCE", "OBSERVATION", "MONITOR"}
        assert all(item.source.source_id != future_evidence.source_id for item in bounded)
        assert all(item.source.source_id != future_observation.source_id for item in bounded)
        assert all(item.source.source_id != future_monitor.source_id for item in bounded)
        assert all(
            item.source.source_id != "evidence_00000000-0000-7000-8000-000000000003"
            for item in bounded
        )
        for index in range(3):
            session.add_all(_observation_rows(
                f"external_note_00000000-0000-7000-8000-{index + 10:012}",
                f"external_note_revision_00000000-0000-7000-8000-{index + 10:012}",
                NOW, coverage="FULL",
            ))
        session.flush()
        current_sources = repository.list_for_subject(SUBJECT, as_of=NOW, limit=1)
        assert [row.source.kind for row in current_sources] == ["OBSERVATION", "OBSERVATION"]
        replay_sources = repository.list_for_subject(
            SUBJECT, as_of=NOW, limit=1, include_observations=False,
        )
        assert len(replay_sources) == 2
        assert all(row.source.kind != "OBSERVATION" for row in replay_sources)
    engine.dispose()


def test_source_list_applies_exact_cutoff_and_order_before_limit(migrated_sqlite_url: str) -> None:
    engine = create_engine(migrated_sqlite_url)
    with Session(engine) as session:
        session.add(_subject(SUBJECT, primary_instrument_id=INSTRUMENT))
        offsets = (-2, -1, 0, 1, 2, 3)
        for index, offset in enumerate(offsets):
            at = (NOW + timedelta(microseconds=offset)).astimezone(PAST.tzinfo)
            evidence_id = f"evidence_00000000-0000-7000-8000-{index:012}"
            session.add(_evidence_row(evidence_id, at, title=f"Evidence {index}"))
            session.add(SubjectEvidenceLinkRow(
                link_id=f"rev_00000000-0000-7000-8000-{index:012}",
                subject_id=SUBJECT, evidence_id=evidence_id, linked_at=at.isoformat(),
                linked_by="user", schema_version=1,
            ))
            session.add_all(_observation_rows(
                f"external_note_00000000-0000-7000-8000-{index:012}",
                f"external_note_revision_00000000-0000-7000-8000-{index:012}",
                at, coverage="FULL",
            ))
        session.flush()
        repo = SqlAlchemyResearchSourceRepository(session)
        scoped = repo.list_for_subject(SUBJECT, as_of=NOW, limit=1, include_observations=False)
        assert [row.recorded_at for row in scoped] == [NOW, NOW - timedelta(microseconds=1)]
        merged = repo.list_for_subject(SUBJECT, as_of=NOW, limit=1)
        assert [(row.source.kind, row.recorded_at) for row in merged] == [
            ("OBSERVATION", NOW), ("EVIDENCE", NOW),
        ]
    engine.dispose()


def test_open_question_due_precision_and_version_cas(migrated_sqlite_url: str) -> None:
    engine = create_engine(migrated_sqlite_url)
    question_id = "rev_00000000-0000-7000-8000-000000000201"
    with Session(engine) as session:
        session.add(_subject(SUBJECT))
        repository = SqlAlchemyOpenQuestionRepository(session)
        repository.add(
            OpenQuestion(
                question_id=question_id,
                subject_id=SUBJECT,
                text="What evidence remains missing?",
                status=OpenQuestionStatus.OPEN,
                asked_at=datetime(2026, 1, 1, tzinfo=UTC),
                answered_at=None,
                answer_summary=None,
                closed_without_answer_reason=None,
                proposed_by="user",
                due_at=PAST,
            )
        )
        repository.add(
            OpenQuestion(
                question_id="rev_00000000-0000-7000-8000-000000000202",
                subject_id=SUBJECT,
                text="Future question",
                status=OpenQuestionStatus.OPEN,
                asked_at=datetime(2026, 1, 1, tzinfo=UTC),
                answered_at=None,
                answer_summary=None,
                closed_without_answer_reason=None,
                proposed_by="user",
                due_at=FUTURE,
            )
        )
        session.commit()
        due = repository.list_due(now=NOW)
        assert [item.question_id for item in due] == [question_id]
        earlier_id = "rev_00000000-0000-7000-8000-000000000203"
        repository.add(replace(
            due[0], question_id=earlier_id, due_at=PAST - timedelta(microseconds=1),
        ))
        repository.add(replace(
            due[0], question_id="rev_00000000-0000-7000-8000-000000000200",
            due_at=NOW + timedelta(microseconds=1),
        ))
        at_cutoff_id = "rev_00000000-0000-7000-8000-000000000204"
        repository.add(replace(due[0], question_id=at_cutoff_id, due_at=NOW))
        assert [
            repository.list_due(now=NOW, limit=1, offset=index)[0].question_id
            for index in (0, 1, 2)
        ] == [earlier_id, question_id, at_cutoff_id]
        assert repository.list_due(now=NOW, limit=1, offset=3) == ()
        repository.update_research(
            question_id,
            expected_version=1,
            evidence_requirements=("latest report",),
            due_at=PAST,
            progress_note="one update",
            source_refs=(),
        )
        session.commit()

    with Session(engine) as session:
        repository = SqlAlchemyOpenQuestionRepository(session)
        with pytest.raises(DataContractError, match="expected_version"):
            repository.update_research(
                question_id,
                expected_version=1,
                evidence_requirements=("stale update",),
                due_at=PAST,
                progress_note="must fail",
                source_refs=(),
            )
        current = repository.get(question_id)
        assert current.version == 2
        assert current.progress_note == "one update"
    engine.dispose()


def _seed_impact_fixture(session: Session) -> None:
    timestamp = PAST.isoformat()
    session.add_all(
        (
            _subject(SUBJECT),
            ThesisRow(
                thesis_id=THESIS,
                subject_id=SUBJECT,
                title="Thesis",
                role="primary",
                status="active",
                current_revision_no=1,
                latest_revision_id=REVISION,
                parent_thesis_id=None,
                rival_thesis_ids_json=(),
                created_at=timestamp,
                updated_at=timestamp,
                archived_at=None,
            ),
            ThesisRevisionRow(
                revision_id=REVISION,
                thesis_id=THESIS,
                subject_id=SUBJECT,
                revision_no=1,
                supersedes_revision_no=None,
                statement="statement",
                rationale="rationale",
                confidence_band="medium",
                rating="watch",
                confirmation_mode="normal",
                proposed_by="user",
                confirmed_by="user",
                proposed_at=timestamp,
                confirmed_at=timestamp,
                observation_window_start=None,
                observation_window_end=None,
                invalidation_check_note="note",
                schema_version=1,
            ),
            AssumptionRow(
                assumption_id=ASSUMPTION,
                thesis_id=THESIS,
                subject_id=SUBJECT,
                revision_no=1,
                statement="assumption",
                basis="basis",
                falsifiability="falsifier",
                status="accepted",
                proposed_at=timestamp,
                confirmed_at=timestamp,
                proposed_by="user",
                confirmed_by="user",
                retired_at=None,
                retired_reason=None,
            ),
            _evidence_row(
                "evidence_00000000-0000-7000-8000-000000000021",
                PAST,
                title="Impact source",
            ),
            SubjectEvidenceLinkRow(
                link_id="rev_00000000-0000-7000-8000-000000000221",
                subject_id=SUBJECT,
                evidence_id="evidence_00000000-0000-7000-8000-000000000021",
                linked_at=timestamp,
                linked_by="user",
                schema_version=1,
            ),
        )
    )


def _candidate(candidate_id: str, *, idempotency_key: str) -> CandidateThesisRevisionRow:
    return CandidateThesisRevisionRow(
        candidate_id=candidate_id,
        subject_id=SUBJECT,
        thesis_id=THESIS,
        target_revision_no=1,
        payload_json="{}",
        kind="evidence_impact",
        confirmation_mode="normal",
        status="proposed",
        proposed_at=PAST.isoformat(),
        expires_at=(NOW + timedelta(days=1)).isoformat(),
        proposed_by="codex",
        proposed_by_rationale="fixture",
        reviewed_at=None,
        reviewed_by=None,
        review_note=None,
        rejection_reason=None,
        idempotency_key=idempotency_key,
    )


def _confirm_candidate(session: Session, candidate_id: str) -> None:
    candidate = session.get(CandidateThesisRevisionRow, candidate_id)
    assert candidate is not None
    candidate.status = "confirmed"
    candidate.reviewed_at = NOW.isoformat()
    candidate.reviewed_by = "user"
    candidate.review_note = "fixture confirmed"


def test_impact_pair_uniqueness_version_cas_and_append_only_guard(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    source = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    candidate_one = "run_00000000-0000-7000-8000-000000000201"
    candidate_two = "run_00000000-0000-7000-8000-000000000202"
    candidate_three = "run_00000000-0000-7000-8000-000000000203"
    impact_one = "impact_00000000-0000-7000-8000-000000000201"
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.add_all(
            (
                _candidate(candidate_one, idempotency_key="impact-candidate-1"),
                _candidate(candidate_two, idempotency_key="impact-candidate-2"),
                _candidate(candidate_three, idempotency_key="impact-candidate-3"),
            )
        )
        session.commit()
        repository = SqlAlchemyEvidenceImpactRepository(session)
        repository.append(
            EvidenceImpact(
                impact_id=impact_one,
                version=1,
                subject_id=SUBJECT,
                thesis_id=THESIS,
                thesis_revision_id=REVISION,
                assumption_id=ASSUMPTION,
                source=source,
                stance="supports",
                rationale="first",
                state="ACTIVE",
                confirmed_at=NOW,
                confirmed_by="user",
                candidate_id=candidate_one,
            ),
            expected_version=None,
        )
        _confirm_candidate(session, candidate_one)
        session.commit()

    # A second Session observes the committed active pair and cannot create a
    # second impact identity for the same exact source and assumption.
    with Session(engine) as session:
        repository = SqlAlchemyEvidenceImpactRepository(session)
        with pytest.raises(DataContractError, match="active EvidenceImpact"):
            repository.append(
                EvidenceImpact(
                    impact_id="impact_00000000-0000-7000-8000-000000000202",
                    version=1,
                    subject_id=SUBJECT,
                    thesis_id=THESIS,
                    thesis_revision_id=REVISION,
                    assumption_id=ASSUMPTION,
                    source=source,
                    stance="supports",
                    rationale="duplicate",
                    state="ACTIVE",
                    confirmed_at=NOW,
                    confirmed_by="user",
                    candidate_id=candidate_two,
                ),
                expected_version=None,
            )

        revised = EvidenceImpact(
            impact_id=impact_one,
            version=2,
            subject_id=SUBJECT,
            thesis_id=THESIS,
            thesis_revision_id=REVISION,
            assumption_id=ASSUMPTION,
            source=source,
            stance="supports",
            rationale="valid revision",
            state="ACTIVE",
            confirmed_at=NOW,
            confirmed_by="user",
            candidate_id=candidate_two,
        )
        repository.append(revised, expected_version=1)
        _confirm_candidate(session, candidate_two)
        session.commit()
        latest = repository.get(impact_one)
        assert latest is not None and latest.version == 2

        with pytest.raises(DataContractError, match="expected_version"):
            repository.append(
                EvidenceImpact(
                    impact_id=impact_one,
                    version=3,
                    subject_id=SUBJECT,
                    thesis_id=THESIS,
                    thesis_revision_id=REVISION,
                    assumption_id=ASSUMPTION,
                    source=source,
                    stance="supports",
                    rationale="stale",
                    state="ACTIVE",
                    confirmed_at=NOW,
                    confirmed_by="user",
                    candidate_id=candidate_three,
                ),
                expected_version=1,
            )
    engine.dispose()


@pytest.mark.parametrize("method", ["update", "delete"])
def test_impact_rows_are_immutable_after_insert(
    migrated_sqlite_url: str,
    method: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    with Session(engine) as session:
        _seed_impact_fixture(session)
        candidate_id = "run_00000000-0000-7000-8000-000000000211"
        session.add(_candidate(candidate_id, idempotency_key="impact-candidate-immutable"))
        session.commit()
        repository = SqlAlchemyEvidenceImpactRepository(session)
        repository.append(
            EvidenceImpact(
                impact_id="impact_00000000-0000-7000-8000-000000000211",
                version=1,
                subject_id=SUBJECT,
                thesis_id=THESIS,
                thesis_revision_id=REVISION,
                assumption_id=ASSUMPTION,
                source=ResearchSourceRef(
                    "EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021"
                ),
                stance="supports",
                rationale="immutable",
                state="ACTIVE",
                confirmed_at=NOW,
                confirmed_by="user",
                candidate_id=candidate_id,
            ),
            expected_version=None,
        )
        _confirm_candidate(session, candidate_id)
        session.commit()
        row = session.get(
            EvidenceImpactRow,
            ("impact_00000000-0000-7000-8000-000000000211", 1),
        )
        assert row is not None
        if method == "update":
            row.rationale = "mutation"
        else:
            session.delete(row)
        with pytest.raises(ImmutableResearchRecord):
            session.commit()
        session.rollback()
    engine.dispose()


def test_source_locations_preserve_exact_leaf_types_scope_fingerprint_and_paging(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    source = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.flush()
        session.execute(
            update(ResearchEvidenceRow)
            .where(
                ResearchEvidenceRow.evidence_id == source.source_id,
            )
            .values(
                structured_data_json=(
                    '{"amount":0.12345678901234567890123456789,"list":[0,null,"null",true],'
                    '"nested":{"leaf":"synthetic"},"":"unsupported"}'
                )
            )
        )
        session.commit()
        repo = SqlAlchemyResearchSourceRepository(session)
        first = repo.list_locations(SUBJECT, source, as_of=NOW, limit=2)
        assert len(first) == 3  # Sentinel: the service returns two and has_more.
        assert first[0].locator.kind == "EVIDENCE_TEXT"
        all_items = repo.list_locations(SUBJECT, source, as_of=NOW)
        fields = {item.locator.path: item for item in all_items if item.locator.path}
        assert fields[("amount",)].text == "0.12345678901234567890123456789"
        assert fields[("list", 0)].text == "0"
        assert fields[("list", 1)].text == "null"
        assert fields[("list", 2)].text == '"null"'
        assert fields[("list", 3)].text == "true"
        assert ("",) not in fields
        assert all("SOURCE_LOCATION_CATALOG_BOUNDED" in item.warning_codes for item in all_items)
        assert all(item.author is None and item.recorded_by == "user" for item in all_items)
        exact = fields[("nested", "leaf")]
        assert repo.read_location(SUBJECT, source, exact.locator, as_of=NOW) == exact
        assert repo.read_location(OTHER_SUBJECT, source, exact.locator, as_of=NOW) is None
        assert (
            repo.read_location(SUBJECT, source, exact.locator, as_of=PAST - timedelta(seconds=1))
            is None
        )
        assert (
            repo.read_location(
                SUBJECT, source, replace(exact.locator, fingerprint="0" * 64), as_of=NOW
            )
            is None
        )
        assert repo.list_locations(SUBJECT, source, as_of=NOW, offset=2, limit=2) == all_items[2:5]
        session.execute(
            update(ResearchEvidenceRow)
            .where(
                ResearchEvidenceRow.evidence_id == source.source_id,
            )
            .values(recorded_by="external_agent")
        )
        session.expire_all()
        assert repo.read_location(SUBJECT, source, exact.locator, as_of=NOW) is None
    engine.dispose()


def test_observation_locations_use_unique_original_ordinals_and_attribution(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    ref = ResearchSourceRef(
        "OBSERVATION", "external_note_revision_00000000-0000-7000-8000-000000000091"
    )
    blocks = [
        {
            "ordinal": 7,
            "speaker_kind": "NAMED_PERSON",
            "speaker_label": "Synthetic author",
            "body": "Same words",
            "section_date": "2026-09-19",
        },
        {
            "ordinal": 2,
            "speaker_kind": "USER",
            "speaker_label": "USER",
            "body": "Owner words",
            "section_date": None,
        },
        {"ordinal": 9, "speaker_kind": "USER", "speaker_label": "USER", "body": "duplicate one"},
        {"ordinal": 9, "speaker_kind": "USER", "speaker_label": "USER", "body": "duplicate two"},
    ]
    with Session(engine) as session:
        identity, revision = _observation_rows(NOTE, ref.source_id, PAST, coverage="FULL")
        revision.blocks_json = json.dumps(blocks)
        session.add_all((_subject(SUBJECT, primary_instrument_id=INSTRUMENT), identity, revision))
        session.commit()
        repo = SqlAlchemyResearchSourceRepository(session)
        items = repo.list_locations(SUBJECT, ref, as_of=NOW)
        assert [item.locator.block_ordinal for item in items] == [7, 2]
        exact = items[0]
        assert exact.author == "NAMED_PERSON · Synthetic author"
        assert exact.recorded_by is None and exact.text == "Same words"
        assert repo.read_location(SUBJECT, ref, exact.locator, as_of=NOW) == exact
        blocks[0]["speaker_kind"] = "USER"
        session.execute(
            update(ExternalNoteRevisionRow)
            .where(
                ExternalNoteRevisionRow.note_revision_id == ref.source_id,
            )
            .values(blocks_json=json.dumps(blocks))
        )
        session.expire_all()
        assert repo.read_location(SUBJECT, ref, exact.locator, as_of=NOW) is None
        session.execute(
            update(ExternalNoteRevisionRow)
            .where(
                ExternalNoteRevisionRow.note_revision_id == ref.source_id,
            )
            .values(coverage="SUMMARY_ONLY")
        )
        session.expire_all()
        assert repo.list_locations(SUBJECT, ref, as_of=NOW) == ()
    engine.dispose()


def test_monitor_locations_select_only_saved_whitelisted_rule_fields(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    run_id = "monitor_run_00000000-0000-7000-8000-000000000091"
    ref = ResearchSourceRef("MONITOR", run_id, MONITOR, "threshold")
    with Session(engine) as session:
        session.add_all(
            (
                _subject(SUBJECT),
                MonitorIdentityRow(monitor_id=MONITOR, created_at=PAST.isoformat()),
                MonitorVersionRow(
                    monitor_id=MONITOR,
                    version=1,
                    name="Synthetic saved rule",
                    subject_id=SUBJECT,
                    primary_instrument_id=INSTRUMENT,
                    trade_plan_id=None,
                    trade_plan_version=None,
                    cadence="ON_DEMAND",
                    interval_minutes=None,
                    status="ACTIVE",
                    rules_json="[]",
                    judgment_policy_json=None,
                    valid_until=None,
                    confirmed_by="user",
                    idempotency_key="source-location-monitor",
                    created_at=PAST.isoformat(),
                    schema_version=1,
                ),
                *_monitor_rows(run_id, PAST, rule_code="threshold"),
            )
        )
        session.commit()
        repo = SqlAlchemyResearchSourceRepository(session)
        items = repo.list_locations(SUBJECT, ref, as_of=NOW)
        assert {item.locator.field for item in items} == {
            "state",
            "observed_value",
            "threshold_value",
            "distance_value",
            "distance_percent",
        }
        assert all(item.author == "SYSTEM" for item in items)
        threshold = next(item for item in items if item.locator.field == "threshold_value")
        assert threshold.text == "null"
        assert repo.read_location(SUBJECT, ref, threshold.locator, as_of=NOW) == threshold
        wrong = ResearchSourceRef("MONITOR", run_id, MONITOR, "other")
        assert repo.read_location(SUBJECT, wrong, threshold.locator, as_of=NOW) is None
        session.execute(
            update(MonitorRunObservationRow)
            .where(
                MonitorRunObservationRow.run_id == run_id,
            )
            .values(fact_as_of=FUTURE.isoformat())
        )
        session.expire_all()
        assert repo.list_locations(SUBJECT, ref, as_of=NOW) == ()
    engine.dispose()


def test_locations_bound_large_catalogs_and_do_not_offer_deep_or_empty_key_anchors(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    ref = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    deep: object = "hidden"
    for _ in range(13):
        deep = {"nested": deep}
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.flush()
        session.execute(
            update(ResearchEvidenceRow)
            .where(
                ResearchEvidenceRow.evidence_id == ref.source_id,
            )
            .values(
                content_text=None,
                structured_data_json=json.dumps(
                    {
                        "deep": deep,
                        "": "not selectable",
                        "many": list(range(1000)),
                    }
                ),
            )
        )
        session.commit()
        repo = SqlAlchemyResearchSourceRepository(session)
        first = repo.list_locations(SUBJECT, ref, as_of=NOW)
        assert len(first) == 21 and all(item.locator.path[0] == "many" for item in first)
        last = repo.list_locations(SUBJECT, ref, as_of=NOW, offset=500)
        assert len(last) == 12
        assert all("SOURCE_LOCATION_CATALOG_BOUNDED" in item.warning_codes for item in last)
        assert repo.list_locations(SUBJECT, ref, as_of=NOW, offset=512) == ()
    engine.dispose()


def test_impact_locations_round_trip_and_retraction_preserves_source_when_unavailable(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    source = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    impact_id = "impact_00000000-0000-7000-8000-000000000291"
    first_id = "run_00000000-0000-7000-8000-000000000291"
    second_id = "run_00000000-0000-7000-8000-000000000292"
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.add_all(
            (
                _candidate(first_id, idempotency_key="location-one"),
                _candidate(second_id, idempotency_key="location-two"),
            )
        )
        session.commit()
        locator = (
            SqlAlchemyResearchSourceRepository(session)
            .list_locations(SUBJECT, source, as_of=NOW)[0]
            .locator
        )
        value = EvidenceImpact(
            impact_id,
            1,
            SUBJECT,
            THESIS,
            REVISION,
            ASSUMPTION,
            source,
            "supports",
            "Synthetic rationale",
            "ACTIVE",
            NOW,
            "user",
            first_id,
            source_locator=locator,
            source_reviewed_as_of=NOW,
        )
        repository = SqlAlchemyEvidenceImpactRepository(session)
        repository.append(value, expected_version=None)
        _confirm_candidate(session, first_id)
        session.commit()
    with Session(engine) as session:
        repository = SqlAlchemyEvidenceImpactRepository(session)
        restored = repository.get(impact_id)
        assert restored == value
        retracted = replace(
            value,
            version=2,
            state="RETRACTED",
            candidate_id=second_id,
            rationale="Withdrawing exact selected field",
        )
        with pytest.raises(DataContractError, match="retain the prior"):
            repository.append(
                replace(retracted, source_locator=None, source_reviewed_as_of=None),
                expected_version=1,
            )
        session.execute(
            update(ResearchEvidenceRow)
            .where(
                ResearchEvidenceRow.evidence_id == source.source_id,
            )
            .values(observed_at=FUTURE.isoformat())
        )
        session.expire_all()
        repository.append(retracted, expected_version=1)
        _confirm_candidate(session, second_id)
        session.commit()
        history = repository.list_by_subject(SUBJECT, include_history=True)
        assert len(history) == 2 and all(item.source_locator == locator for item in history)
        assert all(item.source_reviewed_as_of == NOW for item in history)
        stored = session.get(EvidenceImpactRow, (impact_id, 2))
        assert stored is not None and stored.source_locator_json is not None
        decoded = json.loads(stored.source_locator_json)
        decoded["extra_private_key"] = "must not silently accept"
        session.execute(
            update(EvidenceImpactRow)
            .where(
                EvidenceImpactRow.impact_id == impact_id,
                EvidenceImpactRow.version == 2,
            )
            .values(source_locator_json=json.dumps(decoded))
        )
        session.expire_all()
        with pytest.raises(DataContractError, match="closed structure"):
            repository.get(impact_id)
    engine.dispose()


def test_secret_or_url_path_keys_cannot_be_catalogued_or_resolved(migrated_sqlite_url: str) -> None:
    engine = create_engine(migrated_sqlite_url)
    ref = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.flush()
        session.execute(
            update(ResearchEvidenceRow)
            .where(
                ResearchEvidenceRow.evidence_id == ref.source_id,
            )
            .values(
                content_text=None,
                structured_data_json=json.dumps(
                    {
                        "public_value": 0,
                        "access_token": "SYNTHETIC_VALUE_REDACTED_BY_DISPLAY",
                        "https://synthetic.test/private/key": "never offered",
                        "safe": {"password=SYNTHETIC_KEY_SECRET": "never offered"},
                    }
                ),
            )
        )
        session.commit()
        repository = SqlAlchemyResearchSourceRepository(session)
        locations = repository.list_locations(SUBJECT, ref, as_of=NOW)
        assert [item.locator.path for item in locations] == [("public_value",), ("access_token",)]
        # Even direct Candidate resolution cannot bypass catalog eligibility.
        fabricated = replace(locations[0].locator, path=("https://synthetic.test/private/key",))
        assert repository.read_location(SUBJECT, ref, fabricated, as_of=NOW) is None
    engine.dispose()


def _migration_config(database_url: str) -> Config:
    root = Path(__file__).resolve().parents[2]
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "migrations"))
    config.attributes["database_url"] = database_url
    return config


def _assert_locator_schema_unchanged(engine) -> None:
    columns = {item["name"] for item in inspect(engine).get_columns("evidence_impacts")}
    assert {"source_locator_json", "source_reviewed_as_of"} <= columns
    with engine.connect() as connection:
        assert (
            connection.scalar(text("SELECT version_num FROM alembic_version"))
            == "0075_research_source_locators"
        )


def test_locator_migration_preserves_legacy_rows_and_safe_downgrade_round_trip(
    migrated_sqlite_url: str,
) -> None:
    config = _migration_config(migrated_sqlite_url)
    command.downgrade(config, "0074_account_transaction_instrument_index")
    engine = create_engine(migrated_sqlite_url)
    candidate_id = "run_00000000-0000-7000-8000-000000000381"
    impact_id = "impact_00000000-0000-7000-8000-000000000381"
    with Session(engine) as session:
        _seed_impact_fixture(session)
        candidate = _candidate(candidate_id, idempotency_key="legacy-locator-migration")
        # Explicit nulls in old proposals are safe to carry through downgrade.
        candidate.payload_json = '{"source_locator":null,"source_reviewed_as_of":null}'
        session.add(candidate)
        session.flush()
        session.execute(
            text("""INSERT INTO evidence_impacts (
            impact_id, version, case_id, thesis_id, thesis_revision_id, assumption_id,
            source_kind, source_id, source_monitor_id, source_rule_code, stance,
            rationale, state, confirmed_at, confirmed_by, candidate_id
        ) VALUES (:id, 1, :subject, :thesis, :revision, :assumption, 'EVIDENCE',
            :source, NULL, NULL, 'supports', 'Legacy synthetic rationale', 'ACTIVE',
            :confirmed_at, 'user', :candidate)
        """),
            {
                "id": impact_id,
                "subject": SUBJECT,
                "thesis": THESIS,
                "revision": REVISION,
                "assumption": ASSUMPTION,
                "source": "evidence_00000000-0000-7000-8000-000000000021",
                "confirmed_at": NOW.isoformat(),
                "candidate": candidate_id,
            },
        )
        _confirm_candidate(session, candidate_id)
        session.commit()
    command.upgrade(config, "0075_research_source_locators")
    with Session(engine) as session:
        restored = SqlAlchemyEvidenceImpactRepository(session).get(impact_id)
        assert restored.source_locator is None and restored.source_reviewed_as_of is None
        assert restored.rationale == "Legacy synthetic rationale" and restored.version == 1
    command.downgrade(config, "0074_account_transaction_instrument_index")
    assert "source_locator_json" not in {
        item["name"] for item in inspect(engine).get_columns("evidence_impacts")
    }
    command.upgrade(config, "0075_research_source_locators")
    _assert_locator_schema_unchanged(engine)
    with Session(engine) as session:
        assert SqlAlchemyEvidenceImpactRepository(session).get(impact_id) == restored
    # Fresh ORM and upgraded SQLite agree on nullable columns and constraints.
    fresh = create_engine("sqlite:///:memory:")
    EvidenceImpactRow.__table__.create(fresh)

    def shape(target):
        inspector = inspect(target)
        return (
            [
                (item["name"], str(item["type"]), item["nullable"], item["primary_key"])
                for item in inspector.get_columns("evidence_impacts")
            ],
            {item["name"] for item in inspector.get_check_constraints("evidence_impacts")},
            inspector.get_unique_constraints("evidence_impacts"),
        )

    migrated_shape, fresh_shape = shape(engine), shape(fresh)
    assert sorted(migrated_shape[0]) == sorted(fresh_shape[0])
    assert migrated_shape[1:] == fresh_shape[1:]
    engine.dispose()
    fresh.dispose()


@pytest.mark.parametrize("status", ["proposed", "rejected", "withdrawn", "confirmed"])
def test_locator_migration_refuses_candidate_history_downgrade_before_ddl(
    migrated_sqlite_url: str,
    status: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    with Session(engine) as session:
        _seed_impact_fixture(session)
        candidate = _candidate(
            "run_00000000-0000-7000-8000-000000000391", idempotency_key="located-candidate"
        )
        candidate.status = status
        candidate.payload_json = json.dumps(
            {"source_locator": {"kind": "EVIDENCE_TEXT", "fingerprint": "a" * 64}}
        )
        if status != "proposed":
            candidate.reviewed_by = "user"
            candidate.reviewed_at = NOW.isoformat()
            candidate.review_note = "Synthetic terminal history"
        if status == "rejected":
            candidate.rejection_reason = "Synthetic rejected proposal"
        session.add(candidate)
        session.commit()
    with pytest.raises(RuntimeError, match="source-location candidates"):
        command.downgrade(
            _migration_config(migrated_sqlite_url), "0074_account_transaction_instrument_index"
        )
    _assert_locator_schema_unchanged(engine)
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT status FROM candidate_thesis_revisions")) == status
    engine.dispose()


def test_locator_migration_refuses_confirmed_location_downgrade_before_ddl(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    source = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    candidate_id = "run_00000000-0000-7000-8000-000000000392"
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.add(_candidate(candidate_id, idempotency_key="located-impact"))
        session.commit()
        locator = (
            SqlAlchemyResearchSourceRepository(session)
            .list_locations(SUBJECT, source, as_of=NOW)[0]
            .locator
        )
        SqlAlchemyEvidenceImpactRepository(session).append(
            EvidenceImpact(
                "impact_00000000-0000-7000-8000-000000000392",
                1,
                SUBJECT,
                THESIS,
                REVISION,
                ASSUMPTION,
                source,
                "supports",
                "Synthetic rationale",
                "ACTIVE",
                NOW,
                "user",
                candidate_id,
                source_locator=locator,
                source_reviewed_as_of=NOW,
            ),
            expected_version=None,
        )
        _confirm_candidate(session, candidate_id)
        session.commit()
    with pytest.raises(RuntimeError, match="reviewed source locations"):
        command.downgrade(
            _migration_config(migrated_sqlite_url), "0074_account_transaction_instrument_index"
        )
    _assert_locator_schema_unchanged(engine)
    engine.dispose()


def test_exact_active_pair_read_uses_latest_versions_and_detects_ambiguity(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    source = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000021")
    impact_id = "impact_00000000-0000-7000-8000-000000000331"
    candidates = [f"run_00000000-0000-7000-8000-00000000033{i}" for i in range(1, 6)]
    with Session(engine) as session:
        _seed_impact_fixture(session)
        session.add_all(_candidate(value, idempotency_key=value) for value in candidates)
        session.commit()
        repository = SqlAlchemyEvidenceImpactRepository(session)
        original = EvidenceImpact(
            impact_id=impact_id, version=1, subject_id=SUBJECT, thesis_id=THESIS,
            thesis_revision_id=REVISION, assumption_id=ASSUMPTION, source=source,
            stance="supports", rationale="Synthetic current pair", state="ACTIVE",
            confirmed_at=NOW, confirmed_by="user", candidate_id=candidates[0],
        )
        assert repository.get_active_for_pair(SUBJECT, source, ASSUMPTION) is None
        repository.append(original, expected_version=None)
        _confirm_candidate(session, candidates[0])
        session.commit()
        assert repository.get_active_for_pair(SUBJECT, source, ASSUMPTION) == original
        assert repository.get_active_for_pair(OTHER_SUBJECT, source, ASSUMPTION) is None
        assert repository.get_active_for_pair(SUBJECT, source, "other_assumption") is None
        other_source = ResearchSourceRef(
            "EVIDENCE", "evidence_00000000-0000-7000-8000-000000000099",
        )
        assert repository.get_active_for_pair(SUBJECT, other_source, ASSUMPTION) is None
        revised = replace(original, version=2, candidate_id=candidates[1], stance="uncertain")
        repository.append(revised, expected_version=1)
        _confirm_candidate(session, candidates[1])
        session.commit()
        assert repository.get_active_for_pair(SUBJECT, source, ASSUMPTION) == revised
        repository.append(
            replace(revised, version=3, candidate_id=candidates[2], state="RETRACTED"),
            expected_version=2,
        )
        _confirm_candidate(session, candidates[2])
        session.commit()
        assert repository.get_active_for_pair(SUBJECT, source, ASSUMPTION) is None
        replacement = replace(
            original, impact_id="impact_00000000-0000-7000-8000-000000000334",
            candidate_id=candidates[3],
        )
        repository.append(replacement, expected_version=None)
        _confirm_candidate(session, candidates[3])
        session.commit()
        assert repository.get_active_for_pair(SUBJECT, source, ASSUMPTION) == replacement
        # Simulate externally corrupted legacy storage: a read must not select
        # an arbitrary active association when the exact pair is ambiguous.
        session.add(EvidenceImpactRow(
            impact_id="impact_00000000-0000-7000-8000-000000000335", version=1,
            subject_id=SUBJECT, thesis_id=THESIS, thesis_revision_id=REVISION,
            assumption_id=ASSUMPTION, source_kind=source.kind, source_id=source.source_id,
            source_monitor_id=None, source_rule_code=None, source_locator_json=None,
            source_reviewed_as_of=None, stance="supports", rationale="Synthetic corruption",
            state="ACTIVE", confirmed_at=NOW.isoformat(), confirmed_by="user",
            candidate_id=candidates[4],
        ))
        session.commit()
        with pytest.raises(DataContractError, match="ambiguous"):
            repository.get_active_for_pair(SUBJECT, source, ASSUMPTION)
    engine.dispose()


def test_impact_history_limits_only_exact_targets_and_confirmation_times(
    migrated_sqlite_url: str,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    target = {(REVISION, THESIS, ASSUMPTION)}
    with Session(engine) as session:
        rows = [
            (REVISION, ASSUMPTION, NOW.astimezone(timezone(timedelta(hours=8)))),
            (REVISION, ASSUMPTION, NOW - timedelta(seconds=1)),
            (REVISION, ASSUMPTION, NOW + timedelta(microseconds=1)),
            *((REVISION, "other_assumption", NOW) for _ in range(501)),
        ]
        session.add_all(
            EvidenceImpactRow(
                impact_id=f"impact_00000000-0000-7000-8000-{index:012d}", version=1,
                subject_id=SUBJECT, thesis_id=THESIS, thesis_revision_id=revision,
                assumption_id=assumption, source_kind="EVIDENCE",
                source_id="evidence_00000000-0000-7000-8000-000000000021",
                stance="supports", rationale="Synthetic confirmation", state="ACTIVE",
                confirmed_at=at.isoformat(), confirmed_by="user",
                candidate_id=f"run_00000000-0000-7000-8000-{index:012d}",
            )
            for index, (revision, assumption, at) in enumerate(rows)
        )
        session.commit()
        repo = SqlAlchemyEvidenceImpactRepository(session)
        broad = repo.list_by_subject(SUBJECT, include_history=True, limit=501)
        assert all(row.assumption_id != ASSUMPTION for row in broad)
        (at_cutoff,) = repo.list_target_history(SUBJECT, target, through=NOW, limit=1)
        assert at_cutoff.confirmed_at == NOW
        (after_cutoff,) = repo.list_target_history(
            SUBJECT, target, through=NOW + timedelta(seconds=1), after=NOW, limit=2,
        )
        assert after_cutoff.confirmed_at == NOW + timedelta(microseconds=1)
        # A heavily revised link and a visible withdrawal cannot exhaust the
        # capacity for distinct links in an original Decision replay.
        session.add_all(
            EvidenceImpactRow(
                impact_id=at_cutoff.impact_id, version=version,
                subject_id=SUBJECT, thesis_id=THESIS, thesis_revision_id=REVISION,
                assumption_id=ASSUMPTION, source_kind="EVIDENCE",
                source_id=at_cutoff.source.source_id, stance="supports",
                rationale="Synthetic confirmation",
                state="RETRACTED" if version == 502 else "ACTIVE",
                confirmed_at=(NOW + timedelta(microseconds=version - 501)).isoformat(),
                confirmed_by="user",
                candidate_id=f"run_00000000-0000-7000-8000-{1000 + version:012d}",
            )
            for version in range(2, 503)
        )
        session.commit()
        raw = repo.list_target_history(SUBJECT, target, through=NOW, limit=500)
        assert len({item.impact_id for item in raw}) == 1
        visible = repo.list_target_history(
            SUBJECT, target, through=NOW, active_at_cutoff=True, limit=2,
        )
        assert [(row.impact_id, row.version) for row in visible] == [
            (at_cutoff.impact_id, 501), ("impact_00000000-0000-7000-8000-000000000001", 1),
        ]
        after = repo.list_target_history(
            SUBJECT, target, through=NOW + timedelta(microseconds=1),
            active_at_cutoff=True, limit=3,
        )
        assert at_cutoff.impact_id not in {row.impact_id for row in after}
    engine.dispose()
