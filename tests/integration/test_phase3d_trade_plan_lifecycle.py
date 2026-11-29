"""Focused Phase 3D Trade Plan lifecycle acceptance."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from application.dto.investment_process import (
    DecisionLessonScope,
    InvestmentProcessInput,
    ProcessActivityAnchor,
    ProcessActivityPlanInput,
    ProcessDecisionAnchor,
)
from application.dto.monitoring import (
    MonitorArchiveInput,
    MonitorCreateInput,
    MonitorRuleInput,
)
from application.dto.research import (
    SubjectUpdateCandidatePayload,
    ThesisRevisionCandidatePayload,
    TradePlanCandidatePayload,
    TradePlanConditionPayload,
)
from application.dto.trade_retro import (
    RetroActionFollowUpInput,
    RetroActionReference,
    TradeRetroReviewInput,
)
from application.services.activity_annotation_service import ActivityAnnotationService
from application.services.decision_record_service import DecisionRecordService
from application.services.decision_replay_service import DecisionReplayService
from application.services.evidence_service import EvidenceService
from application.services.investment_process_service import InvestmentProcessService
from application.services.journal_service import JournalService
from application.services.monitor_service import MonitorService
from application.services.plan_workflow_query_service import PlanWorkflowQueryService
from application.services.research_subject_service import ResearchSubjectService
from application.services.thesis_revision_service import ThesisRevisionService
from application.services.trade_retro_service import TradeRetroService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import (
    ConfidenceBand,
    ConfirmationMode,
    DecisionType,
    EvidenceOrigin,
    EvidenceQuality,
    EvidenceType,
    InvestmentRating,
    ReliabilityLevel,
    ResearchSubjectStatus,
    ResearchSubjectType,
    ThesisRole,
    ThesisStatus,
    VendorId,
)
from domain.common.errors import ResearchStateConflict
from domain.monitoring.enums import MonitorRuleType
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    ActivityAnnotationStatus,
)
from domain.portfolio.models import AccountTransaction
from domain.trade_plan.enums import (
    TradePlanComparator,
    TradePlanConditionMode,
    TradePlanConditionPhase,
    TradePlanFactType,
    TradePlanStatus,
)
from infrastructure.artifacts.trade_retro import ObsidianTradeRetroExporter
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.activity_annotation_repository import (
    SqlAlchemyActivityAnnotationRepository,
)
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
from infrastructure.persistence.instrument_repository import SqlAlchemyInstrumentRepository
from infrastructure.persistence.monitor_repository import SqlAlchemyMonitorRepository
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.persistence.trade_retro_repository import SqlAlchemyTradeRetroRepository
from infrastructure.system.redactor import DefaultSecretRedactor

NOW = datetime(2026, 7, 26, 12, tzinfo=UTC)


def _enable_fk(engine: Engine) -> None:
    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: object, _record: object) -> None:
        cursor = dbapi_conn.cursor()  # type: ignore[attr-defined]
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


@pytest.fixture
def services(orm_sqlite_url: str):  # type: ignore[no-untyped-def]
    yield from _services(orm_sqlite_url)


def _services(database_url: str):  # type: ignore[no-untyped-def]
    engine = create_engine(database_url)
    _enable_fk(engine)
    clock = FixedClock(NOW)
    ids = SequentialIdGenerator()
    redactor = DefaultSecretRedactor()

    def factory() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    try:
        yield (
            ResearchSubjectService(factory, clock, ids, redactor),
            ThesisRevisionService(factory, clock, ids, redactor),
            factory,
            engine,
            clock,
            ids,
        )
    finally:
        engine.dispose()


@pytest.fixture
def migrated_services(migrated_sqlite_url: str):  # type: ignore[no-untyped-def]
    yield from _services(migrated_sqlite_url)


def _thesis_payload() -> ThesisRevisionCandidatePayload:
    return ThesisRevisionCandidatePayload(
        kind="thesis_revision",
        title="Primary",
        statement="Cash flow compounds while valuation remains acceptable.",
        rationale="Confirmed research basis for a controlled plan.",
        confidence_band=ConfidenceBand.MEDIUM,
        rating=InvestmentRating.BUY,
        invalidation_check_note="Revisit if the operating thesis breaks.",
        thesis_role=ThesisRole.PRIMARY,
    )


def _plan_payload(
    thesis_id: str,
    *,
    status: TradePlanStatus,
    plan_id: str | None = None,
    expected_version: int | None = None,
) -> TradePlanCandidatePayload:
    return TradePlanCandidatePayload(
        plan_id=plan_id,
        expected_version=expected_version,
        thesis_id=thesis_id,
        instrument_id="equity:US:NVDA",
        status=status,
        valid_from=NOW - timedelta(minutes=1),
        valid_until=NOW + timedelta(days=7),
        currency="USD",
        reference_price=Decimal("100"),
        reference_price_at=NOW,
        target_position_percent=Decimal("8"),
        max_position_percent=Decimal("12"),
        risk_budget_percent=Decimal("1"),
        stop_price=Decimal("90"),
        conditions=(
            TradePlanConditionPayload(
                condition_code="PRICE_ENTRY",
                phase=TradePlanConditionPhase.ENTRY,
                mode=TradePlanConditionMode.MONITORABLE,
                description="Price confirms the entry range.",
                severity="MEDIUM",
                fact_type=TradePlanFactType.PRICE,
                metric_key="last",
                comparator=TradePlanComparator.LTE,
                threshold=Decimal("100"),
                unit="USD",
                instrument_id="equity:US:NVDA",
                max_fact_age_seconds=7200,
            ),
            TradePlanConditionPayload(
                condition_code="MANUAL_REVIEW",
                phase=TradePlanConditionPhase.REVIEW,
                mode=TradePlanConditionMode.MANUAL,
                description="Review management guidance qualitatively.",
                severity="INFO",
            ),
        ),
        notes="Research plan only; no execution authority.",
    )


def _create_subject(subjects: ResearchSubjectService, key: str) -> str:
    created = subjects.create_subject(
        subject_type=ResearchSubjectType.COMPANY,
        title="NVDA",
        summary="Phase 3D invariant fixture",
        primary_instrument_id="equity:US:NVDA",
        topic_tags=(),
        linked_subject_ids=(),
        confirmed_by="user",
        idempotency_key=key,
    )
    assert created.ok and created.data is not None
    return created.data.subject_id


def _activate_case(
    revisions: ThesisRevisionService,
    subject_id: str,
    key: str,
) -> None:
    proposed = revisions.propose_state_update(
        subject_id=subject_id,
        payload=SubjectUpdateCandidatePayload(
            action="update",
            new_status=ResearchSubjectStatus.ACTIVE,
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Activate the Case for live judgment.",
        idempotency_key=key,
    )
    assert proposed.ok and proposed.data is not None
    confirmed = revisions.confirm_candidate(
        proposed.data.candidate_id,
        reviewed_by="user",
    )
    assert confirmed.ok


def _confirm_thesis(
    revisions: ThesisRevisionService,
    subject_id: str,
    *,
    key: str,
    status: ThesisStatus | None = None,
) -> str:
    payload = _thesis_payload()
    if status is not None:
        payload = payload.model_copy(update={"thesis_status": status})
    proposed = revisions.propose_revision(
        subject_id=subject_id,
        thesis_id=None,
        payload=payload,
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Create a test Thesis.",
        idempotency_key=key,
    )
    assert proposed.ok and proposed.data is not None
    confirmed = revisions.confirm_candidate(
        proposed.data.candidate_id,
        reviewed_by="user",
    )
    assert confirmed.ok and confirmed.data is not None
    state = confirmed.data.research_state
    assert state is not None
    return state.theses[0].thesis_id


@pytest.mark.asyncio
async def test_two_buys_and_reduction_keep_original_plan_and_review(
    migrated_services, tmp_path, us_instrument,
):
    subjects, revisions, factory, engine, clock, ids = migrated_services
    redactor = DefaultSecretRedactor()
    subject_id = _create_subject(subjects, "split-entry-subject")
    _activate_case(revisions, subject_id, "split-entry-activate")
    thesis_id = _confirm_thesis(revisions, subject_id, key="split-entry-thesis")
    instrument = us_instrument.instrument_id
    with Session(engine) as session, session.begin():
        SqlAlchemyInstrumentRepository(session, clock).upsert_instrument(us_instrument)

    def confirm_plan(payload, reason, key):
        proposed = revisions.propose_state_update(
            subject_id=subject_id,
            payload=payload,
            confirmation_mode=ConfirmationMode.STRICT_REVIEW,
            proposed_by="codex",
            proposed_by_rationale=reason,
            idempotency_key=key,
        )
        assert proposed.ok and proposed.data
        confirmed = revisions.confirm_candidate(proposed.data.candidate_id, reviewed_by="user")
        assert confirmed.ok and confirmed.data and confirmed.data.research_state
        plan = confirmed.data.research_state.current_trade_plan
        assert plan is not None
        return plan

    first_plan = confirm_plan(
        _plan_payload(thesis_id, status=TradePlanStatus.ACTIVE),
        "Open in two increments while guidance supports the view.",
        "split-entry-plan",
    )
    decisions = DecisionRecordService(factory, clock, ids, redactor)

    def record_decision(
        action, rationale, plan, *, prior=None, evidence=(), mode=ConfirmationMode.STRICT_REVIEW,
    ):
        result = decisions.append(
            subject_id=subject_id, decision_type=action, title=action.value,
            rationale=rationale, decided_at=clock.now(), decided_by="user",
            confirmation_mode=mode, primary_instrument_id=instrument,
            thesis_revision_ids=(), evidence_ids=evidence, report_ids=(),
            supersedes_decision_id=prior, position_context_snapshot_id=None,
            trade_plan_id=plan.plan_id, trade_plan_version=plan.version,
            idempotency_key=f"split-entry-{action.value}",
        )
        assert result.ok and result.data, result.errors
        return result.data

    evidence_service = EvidenceService(factory, clock, ids, redactor)

    def save_release(key, title, summary):
        result = evidence_service.record_evidence(
            evidence_type=EvidenceType.SEC_FILING, origin=EvidenceOrigin.EXTERNAL_FACT,
            title=title, summary=summary, content_text=None, structured_data_json=None,
            source_name="Synthetic release", source_vendor=None, source_record_id=key,
            source_url=None, published_at=clock.now(), effective_from=None, effective_to=None,
            instrument_ids=(instrument,), topic_tags=(), quality=EvidenceQuality.PRIMARY,
            reliability=ReliabilityLevel.HIGH, confidence=None, supersedes_evidence_id=None,
            recorded_by="user", subject_ids=(subject_id,), observed_at=clock.now(),
        )
        assert result.ok and result.data, result.errors
        return result.data.evidence_id

    guidance = save_release(
        "guidance-published", "Guidance published", "Company affirmed operating guidance.",
    )
    entry = record_decision(
        DecisionType.INITIATE_INTENT, "Scale in while guidance supports the Thesis.", first_plan,
        evidence=(guidance,),
    )
    transactions = SqlAlchemyAccountTransactionRepository(engine)
    annotations = SqlAlchemyActivityAnnotationRepository(engine)
    links = ActivityAnnotationService(transactions, annotations, factory, clock, ids)
    reviews = SqlAlchemyTradeRetroRepository(engine)
    retro = TradeRetroService(
        reviews, transactions, factory, ObsidianTradeRetroExporter(tmp_path), clock, ids,
        redactor, annotations=annotations, journal=JournalService(factory, clock, ids, redactor),
    )
    start, end = NOW + timedelta(hours=1), NOW + timedelta(days=5)
    prepared = retro.prepare(start=start, end=end, idempotency_key="split-entry-prepare")
    assert prepared.ok and prepared.data

    def save_fill(key, side, quantity, price, decision, note=None):
        fill = AccountTransaction(
            provider=VendorId.SCHWAB, account_ref="synthetic-split-entry",
            provider_transaction_id=key, instrument_id=instrument,
            kind=AccountTransactionKind.TRADE, side=side, quantity=Decimal(quantity),
            price=Decimal(price), fees=Decimal(0), currency="USD", occurred_at=clock.now(),
        )
        transactions.append_many((fill,))
        return links.append_revision(
            provider=fill.provider, account_ref=fill.account_ref, provider_transaction_id=key,
            status=ActivityAnnotationStatus.LINKED_DECISION_PLAN,
            decision_id=decision.decision_id, trade_plan_id=decision.trade_plan_id,
            trade_plan_version=decision.trade_plan_version, note=note, actor="user",
            authorization_note="Reviewed the exact synthetic fill.",
            idempotency_key=f"split-entry-{key}", expected_version=0,
        )

    clock.set(NOW + timedelta(days=1))
    save_fill("buy-one", AccountTransactionSide.BUY, "10", "99", entry)
    clock.set(NOW + timedelta(days=2))
    save_fill("buy-two", AccountTransactionSide.BUY, "5", "98", entry)
    clock.set(NOW + timedelta(days=3))
    withdrawal = save_release(
        "guidance-withdrawal", "Guidance withdrawn", "Company withdrew operating guidance.",
    )
    second_plan = confirm_plan(
        _plan_payload(
            thesis_id, status=TradePlanStatus.PAUSED, plan_id=first_plan.plan_id,
            expected_version=first_plan.version,
        ),
        "Pause additional entries after guidance was withdrawn.",
        "split-entry-pause",
    )
    reduction = record_decision(
        DecisionType.REDUCE_INTENT, "Reduce exposure after the company withdrew guidance.",
        second_plan, prior=entry.decision_id, evidence=(withdrawal,),
    )
    clock.advance(60)
    sale = save_fill("reduce", AccountTransactionSide.SELL, "6", "91", reduction,
                     "Reduced six shares after the guidance change.")

    clock.set(end)
    run = await retro.run(start=start, end=end, idempotency_key="split-entry-run", use_llm=False)
    assert run.ok and run.data, run.errors
    assert run.data.plan_snapshot_id == prepared.data.snapshot_id
    assert set(run.data.transaction_ids) == {"buy-one", "buy-two", "reduce"}
    review = retro.review(TradeRetroReviewInput(
        run_id=run.data.run_id, expected_version=0, status="ACCEPTED", confirmed_by="user",
        authorization_note="Reviewed the synthetic period and fills.",
        note_markdown="The entries matched the original plan. The reduction followed new evidence.",
        action_items=("Recheck company guidance before the next addition.",),
        idempotency_key="split-entry-review",
    ))
    assert review.ok and review.data, review.errors

    process = InvestmentProcessService(
        uow_factory=factory, notes=SqlAlchemyExternalNoteRepository(engine),
        transactions=transactions, annotations=annotations, retro=reviews, clock=clock,
        redactor=redactor,
    )
    original = ProcessDecisionAnchor(
        kind="decision", subject_id=subject_id, decision_id=entry.decision_id,
    )
    revised = ProcessDecisionAnchor(
        kind="decision", subject_id=subject_id, decision_id=reduction.decision_id,
    )
    entry_process = process.read(InvestmentProcessInput(anchor=original))
    assert [row.identity.provider_transaction_id for row in entry_process.activities] == [
        "buy-one", "buy-two",
    ]
    assert all(row.annotation and row.annotation.trade_plan_version == 1
               for row in entry_process.activities)
    assert process.decision_links(original).follow_ups[0].decision_id == reduction.decision_id
    assert process.decision_links(revised).predecessor == entry_process.decisions[0]
    sale_anchor = ProcessActivityAnchor(
        kind="activity", provider=sale.provider, account_ref=sale.account_ref,
        provider_transaction_id=sale.provider_transaction_id,
    )
    sale_process = process.read(InvestmentProcessInput(anchor=sale_anchor))
    sale_activity, = sale_process.activities
    assert sale_activity.annotation and sale_activity.annotation.note == sale.note
    assert sale_process.decisions[0].decision_id == reduction.decision_id
    assert process.activity_plan(ProcessActivityPlanInput(
        anchor=sale_anchor, annotation_version=sale.version, recorded_at=sale.created_at,
        subject_id=subject_id, plan_id=second_plan.plan_id, plan_version=2,
    )).plan.version == 2
    replay = DecisionReplayService(factory, clock)
    entry_replay = replay.get(subject_id, entry.decision_id)
    assert entry_replay.trade_plan and entry_replay.trade_plan.version == 1
    assert [source.title for source in entry_replay.sources] == ["Guidance published"]
    reduction_replay = replay.get(subject_id, reduction.decision_id)
    assert reduction_replay.rationale == reduction.rationale
    assert {source.title for source in reduction_replay.sources} == {
        "Guidance published", "Guidance withdrawn",
    }
    period_review, = entry_process.reviews
    assert (period_review.review_id, period_review.review_version) == (review.data.review_id, 1)
    metrics = retro.workflow(run.data.run_id)["metrics"]
    assert metrics["resolved_trade_count"] == 3
    assert metrics["compatible_preperiod_decision_count"] == 2
    assert metrics["currently_unlinked_trade_count"] == 0
    lesson, = process.lessons(DecisionLessonScope(
        subject_id=subject_id, instrument_id=instrument,
    )).lessons
    assert (lesson.review_id, lesson.review_version, lesson.action) == (
        review.data.review_id, 1, review.data.action_items[0],
    )
    source = RetroActionReference(
        run_id=lesson.run_id, review_id=lesson.review_id, version=lesson.review_version,
        action=lesson.action_index + 1,
    )

    def follow_up(status, note, index):
        clock.advance(60)
        return retro.save_action_follow_up(RetroActionFollowUpInput(
            source=source, confirmed=True, status=status, note=note,
            idempotency_key=f"console-retro-action-00000000-0000-4000-8000-{index:012d}",
        ))

    applied = follow_up("APPLIED", "Read the updated guidance before deciding.", 1)
    citation = (
        f"来源：{source.run_id} / {source.review_id} v{source.version} #{source.action}"
        f" · 原判断 {entry.decision_id}"
    )
    clock.advance(60)
    next_decision = record_decision(
        DecisionType.NO_ACTION,
        f"Wait for fresh guidance.\n复盘行动（适用于本次）：{lesson.action}\n{citation}",
        second_plan, prior=reduction.decision_id, mode=ConfirmationMode.NORMAL,
    )
    revised_action = follow_up("REVISED", "Require a dated company filing.", 2)
    resolved = follow_up("RESOLVED", "The dated filing was reviewed.", 3)
    later = retro.review(TradeRetroReviewInput(
        run_id=source.run_id, expected_version=1, status="RESOLVED", confirmed_by="user",
        authorization_note="Reviewed the updated synthetic period outcome.",
        note_markdown="The filing has now been checked.", idempotency_key="split-entry-review-v2",
    ))
    assert later.ok and later.data and later.data.version == 2
    saved = replay.get(subject_id, next_decision.decision_id)
    assert citation in saved.rationale.splitlines()
    original_review = retro.review_version(
        source.run_id, source.version, source.review_id, saved.recorded_at,
    )
    assert original_review.action_items[source.action - 1] == lesson.action
    assert retro.action_follow_ups(source, through=saved.recorded_at)["items"] == (applied,)
    assert retro.action_follow_ups(source)["items"] == (resolved, revised_action, applied)


def test_trade_plan_propose_confirm_version_pause_and_archive(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, engine, clock, ids = services
    created = subjects.create_subject(
        subject_type=ResearchSubjectType.COMPANY,
        title="NVDA",
        summary="Phase 3D lifecycle fixture",
        primary_instrument_id="equity:US:NVDA",
        topic_tags=(),
        linked_subject_ids=(),
        confirmed_by="user",
        idempotency_key="phase3d-case",
    )
    assert created.ok and created.data is not None
    subject_id = created.data.subject_id

    activate_case = revisions.propose_state_update(
        subject_id=subject_id,
        payload=SubjectUpdateCandidatePayload(
            action="update",
            new_status=ResearchSubjectStatus.ACTIVE,
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Activate the Case before confirming live judgment.",
        idempotency_key="phase3d-case-activate",
    )
    assert activate_case.ok and activate_case.data is not None
    activated = revisions.confirm_candidate(
        activate_case.data.candidate_id,
        reviewed_by="user",
    )
    assert activated.ok and activated.data is not None

    thesis_candidate = revisions.propose_revision(
        subject_id=subject_id,
        thesis_id=None,
        payload=_thesis_payload(),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Create the confirmed judgment anchor.",
        idempotency_key="phase3d-thesis",
    )
    assert thesis_candidate.ok and thesis_candidate.data is not None
    thesis_confirmed = revisions.confirm_candidate(
        thesis_candidate.data.candidate_id, reviewed_by="user"
    )
    assert thesis_confirmed.ok and thesis_confirmed.data is not None
    assert thesis_confirmed.data.research_state is not None
    thesis_id = thesis_confirmed.data.research_state.theses[0].thesis_id

    proposed = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(thesis_id, status=TradePlanStatus.ACTIVE),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Translate the judgment into reviewable controls.",
        idempotency_key="test",
    )
    assert proposed.ok and proposed.data is not None
    forbidden = revisions.confirm_candidate(proposed.data.candidate_id, reviewed_by="codex")
    assert not forbidden.ok
    assert forbidden.errors[0].code == "UNAUTHORIZED_REVIEWER"

    confirmed = revisions.confirm_candidate(proposed.data.candidate_id, reviewed_by="user")
    assert confirmed.ok and confirmed.data is not None
    assert confirmed.data.affected_entity_type == "trade_plan"
    assert confirmed.data.research_state is not None
    plan = confirmed.data.research_state.current_trade_plan
    assert plan is not None
    assert plan.version == 1
    assert plan.status is TradePlanStatus.ACTIVE
    assert plan.execution_effect is False

    monitor_repository = SqlAlchemyMonitorRepository(engine)
    monitor_service = MonitorService(monitor_repository, factory, clock, ids)
    monitor = monitor_service.create(
        MonitorCreateInput(
            name="NVDA plan controls",
            trade_plan_id=plan.plan_id,
            trade_plan_version=plan.version,
            compile_trade_plan_conditions=True,
            confirmed_by="user",
            idempotency_key="phase3d-monitor-v1",
        )
    )
    assert monitor.monitor.trade_plan_id == plan.plan_id
    assert monitor.monitor.trade_plan_version == 1
    assert monitor.monitor.valid_until == NOW + timedelta(days=7)
    assert [rule.rule_code for rule in monitor.monitor.rules] == ["PRICE_ENTRY"]

    for version, status in ((1, TradePlanStatus.PAUSED),):
        update = revisions.propose_state_update(
            subject_id=subject_id,
            payload=_plan_payload(
                thesis_id,
                status=status,
                plan_id=plan.plan_id,
                expected_version=version,
            ),
            confirmation_mode=ConfirmationMode.STRICT_REVIEW,
            proposed_by="codex",
            proposed_by_rationale=f"Move plan to {status.value} after review.",
            idempotency_key=f"phase3d-plan-v{version + 1}",
        )
        assert update.ok and update.data is not None
        landed = revisions.confirm_candidate(update.data.candidate_id, reviewed_by="external_agent")
        assert landed.ok and landed.data is not None
        assert landed.data.research_state is not None
        plan = landed.data.research_state.current_trade_plan
        assert plan is not None
        assert plan.version == version + 1
        assert plan.status is status

    archive_attempt = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(
            thesis_id,
            status=TradePlanStatus.ARCHIVED,
            plan_id=plan.plan_id,
            expected_version=2,
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Attempt retirement while a linked Monitor remains live.",
        idempotency_key="phase3d-plan-archive-blocked",
    )
    assert archive_attempt.ok and archive_attempt.data is not None
    blocked = revisions.confirm_candidate(
        archive_attempt.data.candidate_id, reviewed_by="external_agent"
    )
    assert not blocked.ok
    assert blocked.errors[0].code == "RESEARCH_STATE_CONFLICT"
    assert blocked.errors[0].details["live_monitor_ids"] == [monitor.monitor.monitor_id]

    monitor_service.archive(
        MonitorArchiveInput(
            monitor_id=monitor.monitor.monitor_id,
            expected_version=monitor.monitor.version,
            confirmed_by="user",
            idempotency_key="phase3d-monitor-archive",
        )
    )
    archive_retry = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(
            thesis_id,
            status=TradePlanStatus.ARCHIVED,
            plan_id=plan.plan_id,
            expected_version=2,
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Retire after the linked Monitor is archived.",
        idempotency_key="phase3d-plan-archive-after-monitor",
    )
    assert archive_retry.ok and archive_retry.data is not None
    archived = revisions.confirm_candidate(
        archive_retry.data.candidate_id, reviewed_by="external_agent"
    )
    assert archived.ok and archived.data is not None
    assert archived.data.research_state is not None
    plan = archived.data.research_state.current_trade_plan
    assert plan is not None and plan.status is TradePlanStatus.ARCHIVED

    with factory() as uow:
        versions = uow.trade_plans.list_versions(plan.plan_id)
        notes = uow.trade_plans.version_notes(
            plan.subject_id, plan.plan_id, after_version=1, limit=1
        )
        assert [(item.version, item.status, item.notes) for item in notes] == [
            (2, versions[1].status.value, versions[1].notes)
        ]
        assert (notes[0].proposed_by, notes[0].proposal_reason) == (
            "codex",
            "Move plan to PAUSED after review.",
        )
        assert uow.trade_plans.version_notes(
            plan.subject_id, plan.plan_id, after_version=1, limit=10,
            as_of=versions[1].created_at - timedelta(microseconds=1),
        ) == ()
        visible = uow.trade_plans.version_notes(
            plan.subject_id, plan.plan_id, after_version=1, limit=1,
            as_of=versions[1].created_at,
        )
        assert visible == notes
        assert (
            uow.trade_plans.version_notes(
                "different-subject", plan.plan_id, after_version=1, limit=10
            )
            == ()
        )
        assert [item.status for item in versions] == [
            TradePlanStatus.ACTIVE,
            TradePlanStatus.PAUSED,
            TradePlanStatus.ARCHIVED,
        ]
    workflow = PlanWorkflowQueryService(factory, monitor_repository, clock)
    assert workflow.version_reason(subject_id, plan.plan_id, 2) == {
        "subject_id": subject_id, "plan_id": plan.plan_id, "version": 2,
        "proposal_reason": "Move plan to PAUSED after review.",
    }
    with engine.begin() as connection:
        connection.execute(text(
            "UPDATE candidate_thesis_revisions SET reviewed_at = :reviewed_at "
            "WHERE idempotency_key = :key"
        ), {"reviewed_at": (versions[1].created_at + timedelta(microseconds=1)).isoformat(),
            "key": versions[1].idempotency_key})
    assert workflow.version_reason(subject_id, plan.plan_id, 2)["proposal_reason"] is None
    with factory() as uow:
        preserved, = uow.trade_plans.version_notes(
            subject_id, plan.plan_id, after_version=1, limit=1,
        )
        assert (preserved.notes, preserved.proposed_by) == (versions[1].notes, None)


def test_live_thesis_confirmation_rejected_until_case_is_active(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, *_ = services
    subject_id = _create_subject(subjects, "phase3d-draft-thesis-case")
    proposed = revisions.propose_revision(
        subject_id=subject_id,
        thesis_id=None,
        payload=_thesis_payload(),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Attempt a live Thesis in a Draft Case.",
        idempotency_key="phase3d-draft-thesis",
    )
    assert proposed.ok and proposed.data is not None

    confirmed = revisions.confirm_candidate(
        proposed.data.candidate_id,
        reviewed_by="user",
    )

    assert not confirmed.ok
    assert confirmed.errors[0].code == "RESEARCH_STATE_CONFLICT"
    assert confirmed.errors[0].details == {
        "subject_id": subject_id,
        "subject_status": "draft",
        "attempted_child_status": "active",
    }
    with factory() as uow:
        assert uow.theses.list_by_subject(subject_id) == ()


def test_monitor_requires_active_subject_and_blocks_subject_retirement(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, engine, clock, ids = services
    subject_id = _create_subject(subjects, "phase3d-monitor-subject")
    repository = SqlAlchemyMonitorRepository(engine)
    service = MonitorService(repository, factory, clock, ids)
    request = MonitorCreateInput(
        name="NVDA subject lifecycle",
        subject_id=subject_id,
        primary_instrument_id="equity:US:NVDA",
        rules=(
            MonitorRuleInput(
                rule_code="NVDA_FLOOR",
                description="NVDA falls below the reviewed floor.",
                rule_type=MonitorRuleType.PRICE_BELOW,
                instrument_id="equity:US:NVDA",
                price_threshold=Decimal("100"),
            ),
        ),
        confirmed_by="user",
        idempotency_key="phase3d-draft-monitor",
    )

    with pytest.raises(ResearchStateConflict):
        service.create(request)

    _activate_case(revisions, subject_id, "phase3d-monitor-subject-activate")
    monitor = service.create(request)
    archive = revisions.propose_state_update(
        subject_id=subject_id,
        payload=SubjectUpdateCandidatePayload(
            action="archive",
            new_status=ResearchSubjectStatus.ARCHIVED,
            archived_reason="Lifecycle test",
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Attempt retirement while Monitor is live.",
        idempotency_key="phase3d-monitor-subject-archive",
    )
    assert archive.ok and archive.data is not None
    blocked = revisions.confirm_candidate(archive.data.candidate_id, reviewed_by="user")
    assert not blocked.ok
    assert blocked.errors[0].code == "RESEARCH_STATE_CONFLICT"
    assert blocked.errors[0].details["live_monitor_ids"] == [monitor.monitor.monitor_id]


def test_active_trade_plan_requires_live_thesis(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, *_ = services
    subject_id = _create_subject(subjects, "phase3d-draft-plan-case")
    _activate_case(revisions, subject_id, "phase3d-draft-plan-case-activate")
    thesis_id = _confirm_thesis(
        revisions,
        subject_id,
        key="phase3d-draft-thesis-confirmed",
        status=ThesisStatus.DRAFT,
    )

    proposed = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(thesis_id, status=TradePlanStatus.ACTIVE),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Attempt an ACTIVE plan against a Draft Thesis.",
        idempotency_key="phase3d-active-plan-draft-thesis",
    )
    assert proposed.ok and proposed.data is not None
    confirmed = revisions.confirm_candidate(
        proposed.data.candidate_id,
        reviewed_by="user",
    )

    assert not confirmed.ok
    assert confirmed.errors[0].code == "RESEARCH_STATE_CONFLICT"
    assert confirmed.errors[0].details["thesis_id"] == thesis_id
    assert confirmed.errors[0].details["thesis_status"] == ThesisStatus.DRAFT.value
    with factory() as uow:
        assert uow.trade_plans.get_current_by_subject(subject_id) is None


def test_direct_archive_rejected_while_live_thesis_remains(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, *_ = services
    subject_id = _create_subject(subjects, "phase3d-archive-case")
    _activate_case(revisions, subject_id, "phase3d-archive-case-activate")
    _confirm_thesis(revisions, subject_id, key="phase3d-archive-live-thesis")

    archived = subjects.archive_subject(
        subject_id,
        archived_reason="close the case",
        reviewed_by="user",
        idempotency_key="phase3d-archive-live-case",
    )

    assert not archived.ok
    assert archived.errors[0].code == "RESEARCH_STATE_CONFLICT"
    with factory() as uow:
        assert uow.subjects.get(subject_id).status is ResearchSubjectStatus.ACTIVE


def test_live_plan_blocks_thesis_retirement_until_plan_archived(services) -> None:  # type: ignore[no-untyped-def]
    subjects, revisions, factory, *_ = services
    subject_id = _create_subject(subjects, "phase3d-retirement-case")
    _activate_case(revisions, subject_id, "phase3d-retirement-case-activate")
    thesis_id = _confirm_thesis(revisions, subject_id, key="phase3d-retirement-thesis")

    retirement_payload = _thesis_payload().model_copy(
        update={
            "replaces_revision_no": 1,
            "thesis_status": ThesisStatus.ARCHIVED,
        }
    )
    normal_retirement = revisions.propose_revision(
        subject_id=subject_id,
        thesis_id=thesis_id,
        payload=retirement_payload,
        confirmation_mode=ConfirmationMode.NORMAL,
        proposed_by="codex",
        proposed_by_rationale="Retire the Thesis after review.",
        idempotency_key="phase3d-retirement-normal",  # gitleaks:allow
    )
    assert normal_retirement.ok and normal_retirement.data is not None
    normal_landed = revisions.confirm_candidate(
        normal_retirement.data.candidate_id,
        reviewed_by="user",
    )
    assert not normal_landed.ok
    assert normal_landed.errors[0].code == "STRICT_REVIEW_REQUIRED"

    active_plan = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(thesis_id, status=TradePlanStatus.ACTIVE),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Create the live plan before retiring the Thesis.",
        idempotency_key="phase3d-retirement-plan",  # gitleaks:allow
    )
    assert active_plan.ok and active_plan.data is not None
    active_plan_landed = revisions.confirm_candidate(
        active_plan.data.candidate_id,
        reviewed_by="user",
    )
    assert active_plan_landed.ok and active_plan_landed.data is not None
    state = active_plan_landed.data.research_state
    assert state is not None and state.current_trade_plan is not None
    plan = state.current_trade_plan

    strict_retirement = revisions.propose_revision(
        subject_id=subject_id,
        thesis_id=thesis_id,
        payload=retirement_payload,
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Retire the Thesis after the live plan is closed.",
        idempotency_key="phase3d-retirement-strict",  # gitleaks:allow
    )
    assert strict_retirement.ok and strict_retirement.data is not None
    blocked = revisions.confirm_candidate(
        strict_retirement.data.candidate_id,
        reviewed_by="user",
    )
    assert not blocked.ok
    assert blocked.errors[0].code == "RESEARCH_STATE_CONFLICT"
    assert blocked.errors[0].details["live_trade_plan_id"] == plan.plan_id

    archive_plan = revisions.propose_state_update(
        subject_id=subject_id,
        payload=_plan_payload(
            thesis_id,
            status=TradePlanStatus.ARCHIVED,
            plan_id=plan.plan_id,
            expected_version=plan.version,
        ),
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        proposed_by="codex",
        proposed_by_rationale="Explicitly archive the live plan first.",
        idempotency_key="phase3d-retirement-plan-archive",
    )
    assert archive_plan.ok and archive_plan.data is not None
    archived_plan = revisions.confirm_candidate(
        archive_plan.data.candidate_id,
        reviewed_by="user",
    )
    assert archived_plan.ok

    retired = revisions.confirm_candidate(
        strict_retirement.data.candidate_id,
        reviewed_by="user",
    )
    assert retired.ok
    with factory() as uow:
        thesis = uow.theses.get(thesis_id)
        assert thesis.status is ThesisStatus.ARCHIVED
        assert thesis.archived_at is not None
        assert uow.trade_plans.get_current_by_subject(subject_id).status is TradePlanStatus.ARCHIVED  # type: ignore[union-attr]

    archived_case = subjects.archive_subject(
        subject_id,
        archived_reason="Thesis and plan explicitly retired",
        reviewed_by="user",
        idempotency_key="phase3d-retirement-case-archive",
    )
    assert archived_case.ok
    assert archived_case.data is not None
    assert archived_case.data.status in {ResearchSubjectStatus.ARCHIVED, "archived"}
