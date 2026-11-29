"""Exact relationship, source failure, privacy and bounded read acceptance."""

from contextlib import nullcontext
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, event, update

from application.dto.investment_process import (
    DecisionLessonScope,
    InvestmentProcessInput,
    ProcessActivityPlanInput,
    ProcessDecisionAnchor,
    ProcessPlanHistoryInput,
    ProcessPlanVersionDTO,
)
from application.services.investment_process_service import MAX_DECISIONS, InvestmentProcessService
from conftest import FixedClock
from domain.common.enums import ConfirmationMode, DecisionType, VendorId
from domain.common.errors import DataContractError, ProviderAuthenticationError
from domain.execution.models import BrokerExecutionTime, ExecutionQuoteRange
from domain.external_note.enums import NoteCoverage
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    ActivityAnnotationStatus,
)
from domain.portfolio.models import AccountTransaction, ActivityAnnotation
from domain.research.models import DecisionRecord
from domain.retro.enums import TradeRetroReviewStatus, TradeRetroStatus
from domain.retro.models import (
    TradeRetroPlanEntry,
    TradeRetroPlanSnapshot,
    TradeRetroReviewRevision,
    TradeRetroRun,
)
from domain.trade_plan.enums import TradePlanStatus
from domain.trade_plan.models import TradePlan
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.activity_annotation_repository import (
    SqlAlchemyActivityAnnotationRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.orm import DecisionRecordRow
from infrastructure.persistence.orm.trade_retro import TradeRetroPlanSnapshotRow
from infrastructure.persistence.repositories.decision_record import (
    SqlAlchemyDecisionRecordRepository,
    _to_row,
)
from infrastructure.persistence.trade_retro_repository import SqlAlchemyTradeRetroRepository
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.api import app

NOW = datetime(2026, 11, 6, 12, tzinfo=UTC)
THEN = NOW - timedelta(days=20)
ID = "00000000-0000-7000-8000-000000000001"
DECISION, SUBJECT, NOTE = f"decision_{ID}", f"case_{ID}", f"external_note_revision_{ID}"


def decision(**changes):
    value = DecisionRecord(
        decision_id=DECISION,
        subject_id=SUBJECT,
        decision_type=DecisionType.NO_ACTION,
        title="Original decision",
        rationale="Synthetic rationale",
        decided_at=THEN,
        recorded_at=THEN,
        decided_by="user",
        confirmation_mode=ConfirmationMode.NORMAL,
        primary_instrument_id="equity:US:AAPL",
        thesis_revision_ids=(),
        evidence_ids=(),
        report_ids=(),
        supersedes_decision_id=None,
        position_context_snapshot_id=None,
        schema_version=1,
        external_note_revision_id=NOTE,
    )
    return replace(value, **changes)


def activity(**changes):
    value = AccountTransaction(
        provider=VendorId.SCHWAB,
        account_ref="synthetic-a",
        provider_transaction_id="shared",
        instrument_id="equity:US:AAPL",
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("2"),
        price=Decimal("100.125"),
        fees=None,
        currency="USD",
        occurred_at=THEN + timedelta(days=1),
    )
    return replace(value, **changes)


def annotation(**changes):
    value = ActivityAnnotation(
        annotation_id=f"activity_annotation_{ID}",
        provider=VendorId.SCHWAB,
        account_ref="synthetic-a",
        provider_transaction_id="shared",
        version=1,
        status=ActivityAnnotationStatus.LINKED_DECISION_PLAN,
        actor="user",
        authorization_note="Synthetic reviewed link",
        idempotency_key="synthetic-key",
        created_at=NOW - timedelta(days=1),
        decision_id=DECISION,
        subject_id=SUBJECT,
        note="Synthetic execution explanation",
    )
    return replace(value, **changes)


def request(kind="note", **changes):
    anchor = (
        {"kind": "note", "note_revision_id": NOTE}
        if kind == "note"
        else {
            "kind": "activity",
            "provider": "schwab",
            "account_ref": "synthetic-a",
            "provider_transaction_id": "shared",
        }
    )
    return InvestmentProcessInput.model_validate({"anchor": {**anchor, **changes}})


def harness(*, retro_store=None):
    notes = Mock()
    notes.revision_metadata.return_value = NS(
        note_revision_id=NOTE,
        note_id="note",
        title="Original immutable title",
        version=1,
        observed_at=THEN,
        source_timestamp=None,
        coverage=NoteCoverage.FULL,
        full_body="Private text must stay behind its own read",
        blocks=(),
    )
    notes.get.return_value = NS(note_id="note", title="Later mutable title")
    decisions = Mock()
    decisions.list_for_note.return_value = (decision(),)
    decisions.get.return_value = decision()
    decisions.list_follow_ups.return_value = ()
    uow = NS(decisions=decisions, journal=Mock(), commit=Mock(), audit=Mock())
    uow.journal.latest_tagged_notes_by_scope.return_value = {}
    transactions, annotations, retro = Mock(), Mock(), Mock()
    transactions.get_many.return_value = (activity(),)
    annotations.get_latest.return_value = annotation()
    annotations.list_for_decisions.return_value = (annotation(),)
    retro.list_run_headers.return_value = ()
    retro.get_plan_snapshots.return_value = {}
    if retro_store is not None:
        retro = retro_store
    service = InvestmentProcessService(
        uow_factory=lambda: nullcontext(uow),
        notes=notes,
        transactions=transactions,
        annotations=annotations,
        retro=retro,
        clock=FixedClock(NOW),
        redactor=DefaultSecretRedactor(),
    )
    return NS(
        service=service,
        notes=notes,
        decisions=decisions,
        uow=uow,
        transactions=transactions,
        annotations=annotations,
        retro=retro,
    )


def test_independent_decision_anchor_never_reads_another_subject_or_private_note_body():
    h = harness()
    due = NOW + timedelta(days=1)
    h.decisions.get.return_value = decision(review_due_at=due)
    anchor = {"kind": "decision", "subject_id": SUBJECT, "decision_id": DECISION}
    payload = h.service.read(InvestmentProcessInput.model_validate({"anchor": anchor}))
    assert payload.decisions[0].primary_instrument_id == activity().instrument_id
    assert payload.decisions[0].review_due_at == due
    assert payload.note.note_revision_id == NOTE
    assert len(payload.activities) == 1
    wrong = h.service.read(
        InvestmentProcessInput.model_validate({"anchor": {**anchor, "subject_id": "foreign"}})
    )
    assert wrong.decisions == wrong.activities == () and wrong.note is None
    assert wrong.coverage["decisions"] == "UNAVAILABLE"
    h.notes.get.assert_not_called()


def test_decision_links_follow_only_explicit_saved_edges_in_both_directions():
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    h = harness()
    later = THEN + timedelta(days=2)
    follow_up = decision(
        decision_id=f"decision_{ID[:-1]}2",
        external_note_revision_id=f"external_note_revision_{ID[:-1]}2",
        decision_type=DecisionType.REDUCE_INTENT,
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        supersedes_decision_id=DECISION,
        decided_at=later,
        recorded_at=later,
    )
    with Session(engine) as session:
        for row in (
            decision(),
            follow_up,
            replace(follow_up, decision_id=f"decision_{ID[:-1]}3", supersedes_decision_id=None),
            replace(follow_up, decision_id=f"decision_{ID[:-1]}4", subject_id=f"case_{ID[:-1]}2"),
            replace(
                follow_up, decision_id=f"decision_{ID[:-1]}5", recorded_at=NOW + timedelta(days=1)
            ),
        ):
            session.add(
                _to_row(row, idempotency_key=row.decision_id, idempotency_payload_sha256="a" * 64)
            )
        session.commit()
        h.uow.decisions = SqlAlchemyDecisionRecordRepository(session)
        anchor = ProcessDecisionAnchor(kind="decision", subject_id=SUBJECT, decision_id=DECISION)
        forward = h.service.decision_links(anchor)
        assert forward.coverage == "COMPLETE"
        assert forward.predecessor is None
        assert forward.follow_ups[0].supersedes_decision_id == DECISION
        assert [(row.decision_id, row.external_note_revision_id) for row in forward.follow_ups] == [
            (follow_up.decision_id, follow_up.external_note_revision_id)
        ]
        reverse = h.service.decision_links(
            anchor.model_copy(update={"decision_id": follow_up.decision_id})
        )
        assert reverse.coverage == "COMPLETE"
        assert reverse.predecessor.decision_id == DECISION
        assert reverse.follow_ups == ()
        with pytest.raises(DataContractError):
            h.service.decision_links(anchor.model_copy(update={"subject_id": "case_other"}))
    h.notes.revision_metadata.assert_not_called()
    h.transactions.get_many.assert_not_called()
    h.uow.commit.assert_not_called()


def test_decision_links_page_keeps_the_original_cutoff_after_an_append():
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    h = harness()
    children = [
        decision(
            decision_id=f"decision_00000000-0000-7000-8000-{index:012d}",
            supersedes_decision_id=DECISION, recorded_at=THEN + timedelta(minutes=index // 2),
        )
        for index in range(2, 43)
    ]
    with Session(engine) as session:
        def append(rows):
            session.add_all([
                _to_row(row, idempotency_key=row.decision_id, idempotency_payload_sha256="a" * 64)
                for row in rows
            ])
            session.commit()

        append([decision(), *children])
        h.uow.decisions = SqlAlchemyDecisionRecordRepository(session)
        anchor = ProcessDecisionAnchor(kind="decision", subject_id=SUBJECT, decision_id=DECISION)
        first = h.service.decision_links(anchor)
        newer = replace(
            children[-1], decision_id="decision_00000000-0000-7000-8000-000000000099",
            recorded_at=NOW + timedelta(microseconds=1),
        )
        append([newer])
        h.service._clock = FixedClock(newer.recorded_at)
        second = h.service.decision_links(anchor, offset=20, as_of=first.as_of)
        third = h.service.decision_links(anchor, offset=40, as_of=first.as_of)
        assert [first.has_more, second.has_more, third.has_more] == [True, True, False]
        assert all(page.coverage == "COMPLETE" for page in (first, second, third))
        assert [row.decision_id for page in (first, second, third) for row in page.follow_ups] == [
            row.decision_id for row in reversed(children)
        ]
        assert h.service.decision_links(anchor).follow_ups[0].decision_id == newer.decision_id
        with pytest.raises(DataContractError):
            h.service.decision_links(anchor, offset=20)
    engine.dispose()


def test_plan_history_requires_original_binding_cutoff_contiguous_versions_and_exact_subject():
    h = harness()
    plan_id = f"trade_plan_{ID}"
    h.decisions.get.return_value = decision(trade_plan_id=plan_id, trade_plan_version=2)
    original = NS(
        plan_id=plan_id, subject_id=SUBJECT, version=2, created_at=THEN, reference_price_at=THEN
    )
    h.uow.trade_plans = Mock()
    h.uow.trade_plans.get_version.return_value = original
    request = ProcessPlanHistoryInput.model_validate(
        {
            "anchor": {"kind": "decision", "subject_id": SUBJECT, "decision_id": DECISION},
            "plan_id": plan_id,
            "bound_version": 2,
            "after_version": 2,
        }
    )
    version = ProcessPlanVersionDTO(
        plan_id=plan_id,
        subject_id=SUBJECT,
        version=3,
        status="PAUSED",
        instrument_id=activity().instrument_id,
        confirmed_by="user",
        created_at=NOW,
        notes="Paused after synthetic event",
    )
    h.uow.trade_plans.version_notes.return_value = (version,)
    result = h.service.plan_history(request)
    assert result.scope == request and result.versions == (version,) and not result.has_more
    h.uow.trade_plans.version_notes.assert_called_once_with(
        SUBJECT, plan_id, after_version=2, limit=11, as_of=NOW,
    )
    h.service._clock.set(NOW + timedelta(microseconds=1))
    pinned = h.service.plan_history(request.model_copy(update={"as_of": result.as_of}))
    assert pinned.as_of == result.as_of and pinned.versions == result.versions
    h.uow.trade_plans.version_notes.assert_called_with(
        SUBJECT, plan_id, after_version=2, limit=11, as_of=NOW,
    )
    with pytest.raises(DataContractError):
        h.service.plan_history(request.model_copy(update={"as_of": NOW + timedelta(seconds=1)}))
    h.service._clock.set(NOW)
    for changes in (
        {"version": 4},
        {"subject_id": "other"},
        {"created_at": NOW + timedelta(seconds=1)},
    ):
        h.uow.trade_plans.version_notes.return_value = (version.model_copy(update=changes),)
        with pytest.raises(DataContractError):
            h.service.plan_history(request)
    original.reference_price_at = NOW
    with pytest.raises(DataContractError):
        h.service.plan_history(request)


def test_activity_plan_reads_the_saved_version_without_using_the_latest_relationship():
    h = harness()
    plan = TradePlan(
        plan_id=f"trade_plan_{ID}", version=1, subject_id=SUBJECT, thesis_id=f"thesis_{ID}",
        instrument_id=activity().instrument_id, status=TradePlanStatus.DRAFT, valid_from=THEN,
        valid_until=None, currency="USD", reference_price=Decimal("100.125"),
        reference_price_at=THEN, target_position_percent=Decimal(1),
        max_position_percent=Decimal(2), risk_budget_percent=Decimal(1), stop_price=None,
        conditions=(), notes="Saved synthetic Plan", confirmed_by="user", created_at=THEN,
        idempotency_key="synthetic-plan",
    )
    saved = annotation(trade_plan_id=plan.plan_id, trade_plan_version=1, decision_id=None)
    h.annotations.get_version.return_value = saved
    h.uow.trade_plans = Mock()
    h.uow.trade_plans.get_version.return_value = plan
    scope = ProcessActivityPlanInput(
        anchor=request("activity").anchor, annotation_version=1, recorded_at=saved.created_at,
        subject_id=SUBJECT, plan_id=plan.plan_id, plan_version=1,
    )
    result = h.service.activity_plan(scope)
    assert result.scope == scope and result.plan.notes == plan.notes
    h.annotations.get_version.assert_called_once_with(activity().transaction_key, 1)
    h.annotations.get_latest.assert_not_called()
    h.uow.trade_plans.get_version.assert_called_once_with(plan.plan_id, 1)
    with pytest.raises(DataContractError):
        h.service.activity_plan(scope.model_copy(update={"plan_version": 2}))
    h.uow.trade_plans.get_version.return_value = replace(
        plan, created_at=saved.created_at + timedelta(microseconds=1)
    )
    with pytest.raises(DataContractError):
        h.service.activity_plan(scope)
    h.uow.commit.assert_not_called()


def test_note_uses_exact_revision_without_private_body_or_current_title():
    h = harness()
    result = h.service.read(request())
    assert result.note.title == "Original immutable title"
    assert result.decisions[0].decision_id == DECISION
    assert result.activities[0].transaction.price == Decimal("100.125")
    assert result.activities[0].transaction.fees is None
    assert "Private text" not in result.model_dump_json()
    assert "authorization_note" not in result.model_dump_json()
    assert "idempotency_key" not in result.model_dump_json()
    h.notes.revision_by_id.assert_not_called()
    h.decisions.list_for_note.assert_called_once_with(NOTE, as_of=NOW, limit=21)
    h.transactions.get_many.assert_called_once_with((activity().transaction_key,))
    h.uow.commit.assert_not_called()


def test_fill_without_a_decision_is_still_readable_and_is_not_inferred_unplanned():
    h = harness()
    h.annotations.get_latest.return_value = None
    result = h.service.read(request("activity"))
    assert result.decisions == () and result.note is None
    assert result.activities[0].transaction.quantity == Decimal("2")
    assert result.activities[0].annotation is None
    h.decisions.get.assert_not_called()
    h.annotations.list_for_decisions.assert_not_called()
    h.notes.revision_by_id.assert_not_called()


@pytest.mark.parametrize(
    "field,value",
    [
        ("account_ref", "synthetic-b"),
        ("provider", VendorId.MOOMOO),
        ("subject_id", f"case_{ID[:-1]}2"),
        ("created_at", NOW + timedelta(days=1)),
    ],
)
def test_wrong_identity_scope_or_future_annotation_never_selects_another_decision(field, value):
    h = harness()
    h.annotations.get_latest.return_value = annotation(**{field: value})
    result = h.service.read(request("activity"))
    assert result.decisions == ()
    assert result.coverage["decisions"] == "UNAVAILABLE"
    assert result.activities[0].transaction is not None


def test_missing_note_or_transaction_does_not_hide_confirmed_judgment():
    h = harness()
    h.notes.revision_metadata.return_value = None
    h.transactions.get_many.side_effect = RuntimeError("secret provider details")
    result = h.service.read(request())
    assert result.decisions[0].decision_id == DECISION
    assert result.note is None and result.activities[0].transaction is None
    assert result.coverage["note"] == result.coverage["activities"] == "UNAVAILABLE"
    assert "secret provider" not in result.model_dump_json()


def test_reclassified_fill_retains_only_its_own_facts_during_a_concurrent_read():
    h = harness()
    h.annotations.get_latest.side_effect = (
        annotation(),
        annotation(version=2, status=ActivityAnnotationStatus.UNPLANNED, decision_id=None),
    )
    h.annotations.list_for_decisions.return_value = (annotation(account_ref="synthetic-b"),)
    result = h.service.read(request("activity"))
    assert result.decisions == result.reviews == () and result.note is None
    assert (
        len(result.activities) == 1
        and result.activities[0].transaction.account_ref == "synthetic-a"
    )
    assert result.activities[0].annotation is None
    assert "ANCHOR_RELATIONSHIP_NEEDS_RELOAD" in result.warnings
    h.notes.revision_metadata.assert_not_called()
    h.retro.list_run_headers.assert_not_called()


@pytest.mark.parametrize("kind", ["note", "activity"])
def test_conflicting_legacy_instrument_never_connects_a_different_trade(kind):
    h = harness()
    h.transactions.get_many.return_value = (activity(instrument_id="equity:US:MSFT"),)
    result = h.service.read(request(kind))
    assert "ACTIVITY_INSTRUMENT_MISMATCH" in result.warnings
    if kind == "activity":
        assert result.note is None and result.decisions == ()
        assert result.activities[0].transaction.instrument_id == "equity:US:MSFT"
        assert result.activities[0].annotation is None
    else:
        assert result.note is not None and result.decisions[0].decision_id == DECISION
        assert result.activities == ()


@pytest.mark.parametrize("kind", ["note", "activity"])
@pytest.mark.parametrize("late_source", ["decision", "activity"])
def test_links_require_sources_visible_at_annotation_time(kind, late_source):
    h = harness()
    cutoff = annotation().created_at
    decision_at = cutoff + timedelta(microseconds=late_source == "decision")
    fill_at = cutoff + timedelta(microseconds=late_source == "activity")
    h.decisions.get.return_value = decision(recorded_at=decision_at)
    h.decisions.list_for_note.return_value = (h.decisions.get.return_value,)
    h.transactions.get_many.return_value = (activity(occurred_at=fill_at),)
    result = h.service.read(request(kind))
    assert f"{late_source.upper()}_NOT_VISIBLE_WHEN_LINKED" in result.warnings
    if kind == "activity":
        assert result.activities[0].transaction.occurred_at == fill_at
        assert result.activities[0].annotation is None
        assert result.decisions == () and result.note is None
    else:
        assert result.activities == ()
        assert result.decisions[0].decision_id == DECISION and result.note is not None


def test_note_without_any_formal_judgment_has_no_subject_prerequisite():
    h = harness()
    h.decisions.list_for_note.return_value = ()
    result = h.service.read(request())
    assert result.note is not None and result.decisions == result.activities == ()
    h.annotations.list_for_decisions.assert_not_called()
    h.transactions.get_many.assert_not_called()


def test_summary_only_note_and_unreadable_activity_link_report_separate_gaps():
    h = harness()
    h.notes.revision_metadata.return_value.coverage = NoteCoverage.SUMMARY_ONLY
    by_note = h.service.read(request())
    assert by_note.coverage["note"] == "PARTIAL"
    assert by_note.note.coverage == "SUMMARY_ONLY" and by_note.decisions
    h.annotations.get_latest.side_effect = RuntimeError("read failed")
    by_fill = h.service.read(request("activity"))
    assert by_fill.coverage["note"] == by_fill.coverage["annotations"] == "UNAVAILABLE"
    assert by_fill.activities[0].transaction is not None and by_fill.note is None


def test_source_failures_and_overflow_keep_downstream_coverage_honest():
    h = harness()
    h.decisions.list_for_note.side_effect = RuntimeError("unavailable")
    result = h.service.read(request())
    assert result.note is not None
    assert result.coverage["decisions"] == result.coverage["reviews"] == "UNAVAILABLE"
    assert result.coverage["activities"] == "UNAVAILABLE"
    h = harness()
    h.decisions.list_for_note.return_value = (decision(),) * 21
    result = h.service.read(request())
    assert len(result.decisions) == 20
    assert result.coverage["decisions"] == result.coverage["reviews"] == "PARTIAL"


def test_corrupt_saved_fill_does_not_hide_other_exact_links():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    valid = activity()
    damaged = activity(account_ref="synthetic-b")
    ledger.append_many((valid, damaged))
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "UPDATE account_transactions SET price = ? WHERE account_ref = ?",
            ("invalid decimal", damaged.account_ref),
        )

    h = harness()
    h.annotations.list_for_decisions.return_value = (
        annotation(), annotation(account_ref=damaged.account_ref),
    )
    h.transactions.get_many.side_effect = ledger.get_many
    result = h.service.read(request())
    assert result.note is not None and result.decisions[0].decision_id == DECISION
    assert result.coverage["activities"] == "PARTIAL"
    availability = [(row.identity.account_ref, row.transaction is not None)
                    for row in result.activities]
    assert availability == [(valid.account_ref, True), (damaged.account_ref, False)]
    engine.dispose()


def test_period_review_joins_exact_preperiod_decision_and_never_bare_trade_id():
    h = harness()
    run = NS(
        run_id="retro_one",
        plan_snapshot_id="retro_plan_one",
        generated_at=NOW,
        period_start=THEN + timedelta(days=2),
        period_end=NOW,
        status=NS(value="COMPLETE"),
        transaction_ids=("shared",),
    )
    h.retro.list_run_headers.return_value = (run,)
    snapshot = NS(
        snapshot_id="retro_plan_one",
        period_start=run.period_start,
        period_end=run.period_end,
        captured_at=THEN + timedelta(days=1),
        entries=(NS(subject_id=SUBJECT, decision_records=((DECISION, "NO_ACTION", "", None),)),),
    )
    h.retro.get_plan_snapshots.return_value = {"retro_plan_one": snapshot}
    review = NS(
        run_id="retro_one",
        review_id="retro_review_one",
        version=2,
        reviewed_by="user",
        created_at=NOW,
        status=NS(value="ACCEPTED"),
        note_markdown="Reviewed the process",
        action_items=("Recheck the original thesis",),
    )
    h.retro.list_reviews_for_runs.return_value = {run.run_id: (review,)}
    result = h.service.read(request())
    assert result.reviews[0].decision_ids == (DECISION,)
    assert result.reviews[0].action_items == ("Recheck the original thesis",)
    scope = DecisionLessonScope(subject_id=SUBJECT, instrument_id=activity().instrument_id)
    h.decisions.list_for_instrument.return_value = (decision(),)
    review.action_items = ("First", "Second", "Third", "Fourth")
    lessons = h.service.lessons(scope)
    assert [
        (row.review_id, row.review_version, row.action, row.source_decisions[0].decision_id)
        for row in lessons.lessons
    ] == [("retro_review_one", 2, action, DECISION) for action in ("First", "Second", "Third")]
    review.status = NS(value="DISPUTED")
    assert h.service.lessons(scope).lessons == ()
    review.status, review.reviewed_by = NS(value="ACCEPTED"), "external_agent"
    assert h.service.lessons(scope).lessons == ()
    review.reviewed_by = "user"
    different = scope.model_copy(update={"instrument_id": "equity:US:OTHER"})
    assert h.service.lessons(different).lessons == ()
    run.generated_at = snapshot.captured_at - timedelta(microseconds=1)
    h.retro.list_reviews_for_runs.reset_mock()
    premature = h.service.read(request())
    assert premature.reviews == () and premature.coverage["reviews"] == "PARTIAL"
    h.retro.list_reviews_for_runs.assert_not_called()
    run.generated_at = NOW
    snapshot.period_end -= timedelta(days=1)
    assert h.service.read(request()).reviews == ()
    snapshot.period_end = run.period_end
    snapshot.entries = (NS(subject_id="case_other", decision_records=((DECISION, "", "", None),)),)
    assert h.service.read(request()).reviews == ()
    snapshot.entries = ()
    assert h.service.read(request()).reviews == ()  # same bare transaction ID is insufficient
    h.retro.get_plan_snapshots.return_value = {}
    assert h.service.read(request()).coverage["reviews"] == "PARTIAL"


def test_exact_repositories_exclude_superseded_links_and_cross_account_collisions():
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    transactions = SqlAlchemyAccountTransactionRepository(engine)
    annotations = SqlAlchemyActivityAnnotationRepository(engine)
    transactions.append_many(
        (activity(), activity(account_ref="synthetic-b"), activity(provider=VendorId.MOOMOO))
    )
    annotations.append(annotation())
    annotations.append(
        annotation(
            annotation_id=f"activity_annotation_{ID[:-1]}2",
            version=2,
            idempotency_key="unlink",
            status=ActivityAnnotationStatus.UNPLANNED,
            decision_id=None,
            created_at=NOW,
        )
    )
    annotations.append(
        annotation(
            annotation_id=f"activity_annotation_{ID[:-1]}3",
            account_ref="synthetic-b",
            idempotency_key="another-account",
        )
    )
    with Session(engine) as session:
        # Synthetic rows exercise the read predicate, independently of mutation gates.
        session.add(_to_row(decision(), idempotency_key="one", idempotency_payload_sha256="a" * 64))
        session.add(
            _to_row(
                decision(decision_id=f"decision_{ID[:-1]}2", external_note_revision_id=None),
                idempotency_key="two",
                idempotency_payload_sha256="b" * 64,
            )
        )
        session.commit()
    writes = []
    event.listen(
        engine,
        "before_cursor_execute",
        lambda conn, cur, sql, params, ctx, many: (
            writes.append(sql)
            if sql.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
            else None
        ),
    )
    assert transactions.get_many((activity().transaction_key,)) == (activity(),)
    assert annotations.get_version(activity().transaction_key, 1) == annotation()
    assert annotations.get_version(activity().transaction_key, 2).status == (
        ActivityAnnotationStatus.UNPLANNED
    )
    assert annotations.get_version(activity(account_ref="synthetic-b").transaction_key, 2) is None
    assert annotations.list_for_activities(
        (activity().transaction_key,), as_of=NOW - timedelta(microseconds=1)
    ) == (annotation(),)
    latest, = annotations.list_for_activities((activity().transaction_key,), as_of=NOW)
    assert latest.version == 2 and latest.status is ActivityAnnotationStatus.UNPLANNED
    assert [row.account_ref for row in annotations.list_for_decisions(
        (DECISION,), as_of=NOW, limit=101,
    )] == ["synthetic-b"]
    assert (
        annotations.get_latest(
            provider=VendorId.SCHWAB, account_ref="synthetic-a", provider_transaction_id="shared"
        ).version
        == 2
    )
    with Session(engine) as session:
        repository = SqlAlchemyDecisionRecordRepository(session)
        rows = repository.list_for_instrument(SUBJECT, "equity:US:AAPL", as_of=NOW, limit=1)
        assert len(rows) == 1
        assert repository.list_for_instrument(SUBJECT, "equity:US:OTHER", as_of=NOW, limit=2) == ()
        assert tuple(row.decision_id for row in repository.list_for_note(
            NOTE, as_of=NOW, limit=21,
        )) == (
            DECISION,
        )
        assert session.query(DecisionRecordRow).count() == 2
    assert writes == []
    engine.dispose()


def test_note_process_selects_visible_decisions_before_limiting():
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    earlier = (NOW - timedelta(hours=1)).astimezone(timezone(timedelta(hours=8)))
    exact = NOW.astimezone(timezone(timedelta(hours=-4)))
    future = (NOW + timedelta(microseconds=1)).astimezone(timezone(timedelta(hours=8)))
    with Session(engine) as session:
        entries = [
            decision(decision_id=f"decision_{ID[:-2]}{index:02x}", recorded_at=future)
            for index in range(16, 36)
        ]
        entries.extend((
            decision(recorded_at=exact),
            decision(decision_id=f"decision_{ID[:-2]}ee", recorded_at=earlier),
        ))
        session.add_all(
            _to_row(item, idempotency_key=f"record-{index}", idempotency_payload_sha256="a" * 64)
            for index, item in enumerate(entries)
        )
        session.commit()
        h = harness()
        h.uow.decisions = SqlAlchemyDecisionRecordRepository(session)
        result = h.service.read(request())
        assert result.coverage["decisions"] == "COMPLETE"
        assert [row.decision_id for row in result.decisions] == [
            DECISION, entries[-1].decision_id,
        ]
    engine.dispose()


def test_note_and_fill_process_use_the_link_visible_at_their_cutoff():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    annotations = SqlAlchemyActivityAnnotationRepository(engine)
    linked = annotation()
    annotations.append(linked)
    for account, suffix, when in (
        ("synthetic-b", "3", NOW),
        ("synthetic-c", "5", NOW + timedelta(microseconds=1)),
    ):
        annotations.append(annotation(
            account_ref=account, annotation_id=f"activity_annotation_{ID[:-1]}{suffix}",
            idempotency_key=f"link-{account}", created_at=when,
        ))
    for account, suffix, when in (
        ("synthetic-a", "2", NOW + timedelta(microseconds=1)),
        ("synthetic-b", "4", NOW),
    ):
        annotations.append(annotation(
            account_ref=account, annotation_id=f"activity_annotation_{ID[:-1]}{suffix}",
            idempotency_key=f"unlink-{account}", version=2, decision_id=None,
            status=ActivityAnnotationStatus.UNPLANNED,
            created_at=when.astimezone(timezone(timedelta(hours=-4))),
        ))
    h = harness()
    h.service._annotations = annotations
    result = h.service.read(request())
    assert result.coverage["annotations"] == "COMPLETE"
    fill, = result.activities
    assert fill.transaction.account_ref == linked.account_ref
    assert fill.annotation is not None and fill.annotation.annotation_id == linked.annotation_id
    from_fill = h.service.read(request("activity"))
    assert from_fill.note == result.note and from_fill.decisions == result.decisions
    assert from_fill.activities == result.activities
    assert from_fill.coverage["annotations"] == "COMPLETE"
    h.service._clock.set(NOW + timedelta(microseconds=1))
    unlinked = h.service.read(request("activity"))
    assert unlinked.decisions == () and unlinked.note is None
    assert unlinked.activities[0].annotation.status == "UNPLANNED"
    engine.dispose()


@pytest.mark.asyncio
async def test_console_projection_is_no_store_and_accepts_only_closed_read_scope(monkeypatch):
    h = harness()
    monkeypatch.setattr(
        app.state, "container", NS(services=NS(investment_process=h.service)), raising=False
    )
    monkeypatch.setattr(app.state, "console_session_token", "synthetic-test-token", raising=False)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1") as client:
        body = request().model_dump(mode="json")
        links = f"/api/investment-process/decisions/{SUBJECT}/{DECISION}/links"
        assert (await client.post("/api/investment-process/read", json=body)).status_code == 403
        assert (
            await client.get(links, headers={"Origin": "https://example.invalid"})
        ).status_code == 403
        h.notes.revision_metadata.assert_not_called()
        client.headers["X-Trading-Partner-Console-Token"] = "synthetic-test-token"
        response = await client.get(links)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["follow_ups"] == []
        response = await client.post("/api/investment-process/read", json=body)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["anchor"]["note_revision_id"] == NOTE
        response = await client.post(
            "/api/investment-process/read",
            json={
                "anchor": {"kind": "activity", "provider": "schwab", "account_ref": "a"},
                "refresh_broker": True,
            },
        )
        assert response.status_code == 422
    h.uow.commit.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("side", [AccountTransactionSide.BUY, AccountTransactionSide.SELL])
async def test_broker_execution_read_requires_explicit_exact_fill(monkeypatch, side):
    h = harness()
    fill = activity(provider_order_id="123", side=side)
    h.transactions.get_many.return_value = (fill,)
    provider = AsyncMock(return_value=BrokerExecutionTime(
        fill.occurred_at + timedelta(milliseconds=15), 3,
    ))
    h.service._schwab_execution_time = provider
    stamp = provider.return_value
    quote_read = AsyncMock(return_value=ExecutionQuoteRange(
        stamp.executed_at - timedelta(milliseconds=1),
        stamp.executed_at + timedelta(milliseconds=1),
        "2026-10-18T12:00:00.013999999Z", 2, Decimal("100.10"), Decimal("100.15"),
    ))
    h.service._market_quote_read = quote_read
    monkeypatch.setattr(
        app.state, "container", NS(services=NS(investment_process=h.service)), raising=False,
    )
    monkeypatch.setattr(app.state, "console_session_token", "synthetic-test-token", raising=False)
    route = "/api/investment-process/broker-execution-time/read"
    anchor = {"kind": "activity", "provider": "schwab", "account_ref": fill.account_ref,
              "provider_transaction_id": fill.provider_transaction_id}
    body = {"anchor": anchor, "confirmation": "read_broker_execution"}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://127.0.0.1",
        headers={"X-Trading-Partner-Console-Token": "synthetic-test-token"},
    ) as client:
        assert (await client.post(route, json={"anchor": anchor})).status_code == 422
        assert (await client.post(route, json=body | {
            "anchor": anchor | {"account_ref": "another-account"},
        })).status_code == 409
        provider.assert_not_awaited()
        result = await client.post(route, json=body)
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        assert result.json()["data"] == {
            "anchor": anchor, "source": "schwab_order_detail",
            "executed_at": "2026-10-18T12:00:00.015000Z", "observed_at": "2026-11-06T12:00:00Z",
            "fractional_digits": 3, "matched_by": "SAME_SECOND", "execution_effect": False,
            "market_quote_range": None, "market_quote_unavailable": False,
        }
        quote_read.assert_not_awaited()
        result = await client.post(route, json=body | {
            "confirmation": "read_broker_execution_and_sip",
        })
        comparison = result.json()["data"]["market_quote_range"]
        assert comparison["high"] == "100.15"
        assert comparison["side"] == ("ask" if side is AccountTransactionSide.BUY else "bid")
        assert Decimal(comparison["adverse_price_difference_low"]) == Decimal("-0.025")
        assert Decimal(comparison["adverse_price_difference_high"]) == Decimal("0.025")
        bps = [Decimal(comparison[f"adverse_basis_points_{key}"]).quantize(Decimal("0.000001"))
               for key in ("low", "high")]
        assert bps == ([Decimal("-2.496256"), Decimal("2.497502")]
                       if side is AccountTransactionSide.BUY else
                       [Decimal("-2.497502"), Decimal("2.496256")])
        provider.side_effect = ProviderAuthenticationError("private upstream diagnostic")
        result = await client.post(route, json=body)
        assert result.status_code == 503 and result.headers["cache-control"] == "no-store"
        assert result.json() == {
            "detail": (
                "Schwab authorization could not be verified. Check Schwab sign-in in Operations."
            ),
        }
    assert provider.await_count == 3
    quote_read.assert_awaited_once_with("AAPL", stamp, fill.side)
    h.uow.commit.assert_not_called()


def _period_history_fixture(engine, *, runs=50, versions=4):
    """Real SQLite history with one confirmed Decision and deterministic synthetic revisions."""
    Base.metadata.create_all(engine)
    repo = SqlAlchemyTradeRetroRepository(engine)
    snap = TradeRetroPlanSnapshot(
        snapshot_id="retro_plan_fixture",
        period_start=THEN + timedelta(days=2),
        period_end=NOW,
        captured_at=THEN + timedelta(days=1),
        idempotency_key="snapshot",
        entries=(
            TradeRetroPlanEntry(
                subject_id=SUBJECT,
                subject_title="Synthetic subject",
                plan_id="trade_plan_fixture",
                plan_version=1,
                thesis_id="thesis_fixture",
                instrument_id="equity:US:SAMPLE",
                status="ACTIVE",
                stop_price=None,
                max_position_percent="10",
                condition_codes=(),
                decision_records=((DECISION, "NO_ACTION", THEN.isoformat(), "equity:US:SAMPLE"),),
            ),
        ),
    )
    repo.append_plan_snapshot(snap)
    for i in range(runs):
        run = TradeRetroRun(
            run_id=f"retro_fixture_{i}",
            period_start=snap.period_start,
            period_end=NOW - timedelta(hours=3),
            generated_at=NOW - timedelta(hours=2, seconds=i),
            status=TradeRetroStatus.COMPLETE,
            plan_snapshot_id=snap.snapshot_id,
            transaction_ids=(),
            findings=(),
            warning_codes=(),
            summary_markdown="Synthetic run",
            llm_provider=None,
            llm_model=None,
            idempotency_key=f"run-{i}",
        )
        repo.append_run(run)
        for version in range(1, versions + 1):
            repo.append_review(
                TradeRetroReviewRevision(
                    review_id=f"retro_review_{i}_{version}",
                    run_id=run.run_id,
                    version=version,
                    status=TradeRetroReviewStatus.ACCEPTED,
                    note_markdown=f"Original review v{version}",
                    action_items=(f"Action from {i} v{version}",),
                    finding_reviews=(),
                    reviewed_by="user",
                    authorization_note="Synthetic review",
                    created_at=NOW - timedelta(minutes=versions - version),
                    idempotency_key=f"review-{i}-{version}",
                )
            )
    return repo


@pytest.mark.parametrize("count", [1, 50])
def test_process_period_reviews_return_exact_latest_revisions_with_bounded_sql(count):
    engine = create_engine("sqlite+pysqlite:///:memory:")
    repo = _period_history_fixture(engine, runs=count)
    h = harness(retro_store=repo)
    statements = []
    event.listen(
        engine,
        "before_cursor_execute",
        lambda c, cur, stmt, p, ctx, many: statements.append(stmt.upper()),
    )
    result = h.service.read(request())
    assert result.coverage["reviews"] == "COMPLETE" and len(result.reviews) == count
    for item in result.reviews:
        assert item.decision_ids == (DECISION,) and item.review_version == 4
        assert item.review_note == "Original review v4" and item.action_items == (
            f"Action from {item.run_id.rsplit('_', 1)[-1]} v4",
        )
    assert all(statement.split()[0] in {"SELECT", "WITH"} for statement in statements)
    run_query, = (stmt for stmt in statements if "FROM TRADE_RETRO_RUNS" in stmt)
    assert "SUMMARY_MARKDOWN" not in run_query and "FINDINGS_JSON" not in run_query
    assert len(statements) <= 4
    engine.dispose()


def test_unrelated_periods_do_not_displace_exact_decision_reviews_or_lessons():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    repo = _period_history_fixture(engine, runs=2)
    original = repo.get_run("retro_fixture_0")
    assert original is not None
    snapshot = repo.get_plan_snapshot(original.plan_snapshot_id)
    assert snapshot is not None
    entry, = snapshot.entries
    other = replace(
        snapshot, snapshot_id="retro_plan_unrelated", idempotency_key="unrelated",
        entries=(
            replace(entry, subject_id="case_other"),
            replace(entry, decision_records=(
                (f"{DECISION}-other", "NO_ACTION", THEN.isoformat(), None),
            )),
        ),
    )
    repo.append_plan_snapshot(other)
    for i in range(51):
        repo.append_run(replace(
            original, run_id=f"retro_other_{i}", idempotency_key=f"other-{i}",
            plan_snapshot_id=other.snapshot_id, period_end=NOW - timedelta(hours=2),
        ))
    h = harness(retro_store=repo)
    result = h.service.read(request())
    assert result.coverage["reviews"] == "COMPLETE"
    assert [row.run_id for row in result.reviews] == ["retro_fixture_0", "retro_fixture_1"]
    h.decisions.list_for_instrument.return_value = (decision(),)
    lessons = h.service.lessons(DecisionLessonScope(
        subject_id=SUBJECT, instrument_id=activity().instrument_id,
    ))
    assert {row.run_id for row in lessons.lessons} == {"retro_fixture_0", "retro_fixture_1"}
    lesson = lessons.lessons[0]
    scope = f"retro_action:{lesson.review_id}:{lesson.action_index + 1}"
    due_scope = f"{scope}:due"
    def record(tag, status, body):
        return NS(authored_by="user", confirmed_by="user", subject_id=None,
                  topic_tags=("retro_action_follow_up_v1", tag, status),
                  journal_id=f"journal_{status}", created_at=NOW, body_markdown=body)

    h.uow.journal.latest_tagged_notes_by_scope.return_value = {
        scope: record(scope, "resolved", "Verified outcome"),
        due_scope: record(due_scope, "deadline", "2026-10-04"),
    }
    latest = h.service.lessons(lessons.scope).lessons
    assert latest[0].latest_follow_up.status == "RESOLVED"
    assert latest[0].latest_follow_up.note == "Verified outcome"
    assert latest[0].latest_deadline.due_on.isoformat() == "2026-10-04"
    assert latest[1].latest_follow_up is None

    # A damaged saved snapshot should not erase the independently verifiable periods.
    with engine.begin() as connection:
        connection.execute(update(TradeRetroPlanSnapshotRow).where(
            TradeRetroPlanSnapshotRow.snapshot_id == other.snapshot_id,
        ).values(entries_json="invalid JSON"))
    result = h.service.read(request())
    assert result.coverage["reviews"] == "PARTIAL"
    assert [row.run_id for row in result.reviews] == ["retro_fixture_0", "retro_fixture_1"]
    engine.dispose()


def test_future_decisions_do_not_displace_visible_review_actions():
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite+pysqlite:///:memory:")
    retro = _period_history_fixture(engine, runs=1)
    h = harness(retro_store=retro)
    cutoff = NOW.astimezone(timezone(timedelta(hours=-4)))
    with Session(engine) as session:
        decisions = [decision()]
        decisions.extend(
            decision(
                decision_id=f"decision_{ID[:-3]}{index + 2:03}",
                recorded_at=cutoff + timedelta(microseconds=index),
            )
            for index in range(MAX_DECISIONS + 1)
        )
        for index, item in enumerate(decisions):
            session.add(_to_row(
                item, idempotency_key=f"lesson-{index}", idempotency_payload_sha256="a" * 64,
            ))
        session.commit()
        repository = SqlAlchemyDecisionRecordRepository(session)
        h.uow.decisions = repository
        scope = DecisionLessonScope(subject_id=SUBJECT, instrument_id=activity().instrument_id)
        latest, = repository.list_for_instrument(SUBJECT, scope.instrument_id, as_of=NOW, limit=1)
        assert latest.decision_id == decisions[1].decision_id
        result = h.service.lessons(scope)
    lesson, = result.lessons
    assert lesson.review_version == 4
    assert lesson.action == "Action from 0 v4"
    assert lesson.source_decisions[0].decision_id == DECISION
    assert result.coverage == "COMPLETE"
    engine.dispose()


def test_review_batch_limits_each_run_and_a_damaged_row_preserves_other_periods(monkeypatch):
    engine = create_engine("sqlite+pysqlite:///:memory:")
    repo = _period_history_fixture(engine, runs=3)
    ids = ("retro_fixture_1", "retro_fixture_0", "retro_fixture_1")
    assert {
        key: tuple(row.version for row in rows)
        for key, rows in repo.list_reviews_for_runs(ids, limit_per_run=2).items()
    } == {
        "retro_fixture_0": (4, 3),
        "retro_fixture_1": (4, 3),
    }
    assert not repo.list_reviews_for_runs(("retro_missing",), limit_per_run=1)

    read_batch = repo.list_reviews_for_runs
    def damaged_batch(run_ids, **kwargs):
        if "retro_fixture_0" in run_ids:
            raise DataContractError("Synthetic damaged revision")
        return read_batch(run_ids, **kwargs)

    monkeypatch.setattr(repo, "list_reviews_for_runs", damaged_batch)
    result = harness(retro_store=repo).service.read(request())
    assert result.coverage["reviews"] == "PARTIAL"
    assert {row.run_id: row.review_version for row in result.reviews} == {
        "retro_fixture_0": None,
        "retro_fixture_1": 4,
        "retro_fixture_2": 4,
    }
    engine.dispose()


def test_process_read_keeps_latest_revision_visible_at_its_exact_cutoff():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    repo = _period_history_fixture(engine, runs=2)
    run_id = "retro_fixture_0"
    latest = repo.latest_review(run_id)
    assert latest is not None and latest.created_at == NOW
    later = replace(
        latest, review_id="retro_review_after_cutoff", version=5, idempotency_key="after-cutoff",
        created_at=(NOW + timedelta(microseconds=1)).astimezone(timezone(timedelta(hours=-4))),
    )
    repo.append_review(later)
    h = harness(retro_store=repo)
    result = h.service.read(request())
    assert result.coverage["reviews"] == "COMPLETE"
    assert {item.run_id: item.review_version for item in result.reviews} == {
        "retro_fixture_0": 4, "retro_fixture_1": 4,
    }
    assert repo.list_reviews_for_runs(
        (run_id,), limit_per_run=1, as_of=later.created_at,
    ) == {run_id: (later,)}
    run = repo.get_run(run_id)
    assert run is not None
    repo.append_run(replace(
        run, run_id="retro_run_after_cutoff", idempotency_key="future-run",
        generated_at=later.created_at, period_end=NOW,
    ))
    first, = repo.list_run_headers(1, decisions=((SUBJECT, DECISION),), as_of=NOW)
    assert first.run_id == run_id
    engine.dispose()
