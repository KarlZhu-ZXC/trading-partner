from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import create_engine

from application.dto.account_transactions import AccountGetTransactionsInput, TradeCycleQueryInput
from application.dto.behavior import BehaviorSummaryQueryInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from domain.common.enums import (
    ConfirmationMode,
    DecisionType,
    ResearchSubjectStatus,
    ResearchSubjectType,
    VendorId,
)
from domain.common.ids import EntityIdPrefix
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    ActivityAnnotationStatus,
    TradeCycleClassification,
)
from domain.portfolio.models import AccountTransaction, ActivityAnnotation
from domain.portfolio.trade_cycle_overrides import (
    TradeCycleOverrideOperation,
    TradeCycleOverrideRevision,
)
from domain.research.models import RESEARCH_SCHEMA_VERSION, DecisionRecord, ResearchSubject
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.activity_annotation_repository import (
    SqlAlchemyActivityAnnotationRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.persistence.trade_cycle_override_repository import (
    SqlAlchemyTradeCycleOverrideRepository,
)
from interfaces.console.journal_history import journal_history


def _activity(
    identity: str, account: str, when: datetime, side: AccountTransactionSide
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=identity,
        account_ref=account,
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:ABC",
        kind=AccountTransactionKind.TRADE,
        side=side,
        quantity=Decimal("1"),
        price=Decimal("100"),
        fees=Decimal("0"),
        currency="USD",
        occurred_at=when,
    )


@pytest.mark.asyncio
async def test_complete_journal_cohort_preserves_opening_lots_and_matches_behavior(
    tmp_path: Path,
    id_generator: Any,
    fixed_clock: Any,
    secret_redactor: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = create_engine(f"sqlite+pysqlite:///{tmp_path / 'journal.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    start = datetime(2024, 1, 1, tzinfo=UTC)
    end = datetime(2027, 1, 1, tzinfo=UTC)
    fixed_clock.set(end)
    rows = []
    for index in range(801):
        close = start + timedelta(days=index)
        rows.extend(
            (
                _activity(
                    f"buy-{index}", "ira", close - timedelta(hours=1), AccountTransactionSide.BUY
                ),
                _activity(f"sell-{index}", "ira", close, AccountTransactionSide.SELL),
            )
        )
    rows.extend(
        (
            _activity("other-buy", "brokerage", start, AccountTransactionSide.BUY),
            _activity(
                "other-sell", "brokerage", start + timedelta(hours=1), AccountTransactionSide.SELL
            ),
        )
    )
    repository.append_many(tuple(rows))
    service = AccountTransactionCoordinator(
        {},
        repository,
        SimpleNamespace(),
        fixed_clock,
        id_generator,
        secret_redactor,
    )
    # Public bounded reads are unchanged; the Console's owned read is complete.
    bounded = service.list_durable_transactions(AccountGetTransactionsInput(limit=500, end=end))
    assert bounded.data is not None and len(bounded.data.transactions) == 500
    bounded_cycles = service.get_trade_cycles(TradeCycleQueryInput(limit=500, end=end))
    assert bounded_cycles.data is not None and len(bounded_cycles.data.cycles) == 500
    with monkeypatch.context() as patch:
        reads = []
        original_list = repository.list

        def track_read(**filters):
            reads.append(filters)
            return original_list(**filters)

        patch.setattr(repository, "list", track_read)
        result = await journal_history(
            service, account_refs=["ira"], instrument_ids=["equity:US:ABC"], start=start, end=end
        )
        assert len(reads) == 1
    tx = result["transactions"]["data"]
    cycles = result["trade_cycles"]["data"]
    assert tx["history_complete"] is True
    assert len(tx["transactions"]) == 1601  # first opening fill predates the period
    assert len(tx["cycle_activities"]) == 1
    with monkeypatch.context() as patch:
        patch.setattr(
            service,
            "_trade_cycles_envelope",
            lambda *a, **kw: pytest.fail("unexpected Cycle reconstruction"),
        )
        execution = await journal_history(
            service,
            account_refs=["ira"],
            instrument_ids=["equity:US:ABC"],
            start=start,
            end=end,
            include_cycles=False,
        )
    assert execution["transactions"]["data"] == {
        key: value for key, value in tx.items() if key != "cycle_activities"
    }
    assert execution["filter_options"] == result["filter_options"]
    assert "trade_cycles" not in execution
    assert len(cycles["cycles"]) == 801
    assert {row["account_ref"] for row in cycles["cycles"]} == {"ira"}
    assert all(row["status"] == "CLOSED" for row in cycles["cycles"])
    assert "TRADE_CYCLE_RESULTS_TRUNCATED" not in cycles["warning_codes"]
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" in cycles["warning_codes"]
    assert result["filter_options"]["account_refs"] == ["brokerage", "ira"]
    with monkeypatch.context() as patch:
        def scoped_only(**filters):
            if not filters.get("account_refs"):
                raise ValueError("Unrelated account row could not be read")
            return original_list(**filters)

        patch.setattr(repository, "list", scoped_only)
        partial = await journal_history(
            service, account_refs=["ira"], instrument_ids=["equity:US:ABC"], start=start, end=end
        )
    assert partial["transactions"]["ok"] is True
    assert partial["transactions"]["data"] == tx
    assert partial["filter_options"] == result["filter_options"]
    assert partial["trade_cycles"]["data"] == cycles
    first = next(row for row in cycles["cycles"] if "buy-0" in row["activity_ids"])
    assert datetime.fromisoformat(first["opened_at"]) < start
    with monkeypatch.context() as patch:
        patch.setattr(repository, "list", scoped_only)
        behavior = service.get_behavior_summary(
            BehaviorSummaryQueryInput(
                account_refs=("ira",),
                instrument_ids=("equity:US:ABC",),
                start=start,
                end=end,
            )
        )
    assert behavior.ok and behavior.data is not None
    assert set(behavior.data.cohort_cycle_ids) == {row["cycle_id"] for row in cycles["cycles"]}
    later_start = start + timedelta(days=1)
    later_query = BehaviorSummaryQueryInput(
        account_refs=("ira",), instrument_ids=("equity:US:ABC",), start=later_start, end=end
    )
    later_behavior = service.get_behavior_summary(later_query)
    assert later_behavior.data is not None
    assert first["cycle_id"] in later_behavior.data.win_rate.excluded_cycles_by_reason[
        "COHORT_DATE_BEFORE_START"
    ]
    with monkeypatch.context() as patch:
        reads.clear()
        patch.setattr(repository, "list", track_read)
        later = await journal_history(
            service, account_refs=["ira"], instrument_ids=["equity:US:ABC"],
            start=later_start, end=end, historical_revisions=True, behavior=later_query,
        )
        assert len(reads) == 1
    assert later["behavior"]["data"] == later_behavior.data.model_dump(mode="json")
    assert first in later["trade_cycles"]["data"]["cycles"]
    assert {row["provider_transaction_id"] for row in later["transactions"]["data"][
        "cycle_activities"
    ]} == {"buy-0", "sell-0", "buy-1"}
    assert "sell-0" not in {
        row["provider_transaction_id"] for row in later["transactions"]["data"]["transactions"]
    }
    empty = await journal_history(
        service, account_refs=["missing"], instrument_ids=[], start=start, end=end
    )
    assert empty["transactions"]["data"]["transactions"] == []
    assert empty["trade_cycles"]["data"]["cycles"] == []
    engine.dispose()


@pytest.mark.asyncio
async def test_global_and_historical_behavior_reads_exact_saved_decisions_and_annotation_versions(
    migrated_sqlite_url, fixed_clock, id_generator, secret_redactor
):
    engine = create_engine(migrated_sqlite_url)
    now = datetime(2026, 10, 9, 14, tzinfo=UTC)
    cutoff = now - timedelta(days=1)
    local_offset = timezone(timedelta(hours=8))
    fixed_clock.set(now)
    instrument = "equity:US:NVDA"
    subject_ids = [id_generator.new(EntityIdPrefix.SUBJECT) for _ in range(3)]

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, fixed_clock, id_generator, secret_redactor)

    with factory() as uow:
        for subject_id in subject_ids:
            uow.subjects.add(
                ResearchSubject(
                    subject_id=subject_id,
                    subject_type=ResearchSubjectType.COMPANY,
                    title="Synthetic subject",
                    summary="Synthetic scope",
                    status=ResearchSubjectStatus.ACTIVE,
                    primary_instrument_id=instrument,
                    topic_tags=(),
                    created_at=cutoff - timedelta(days=2),
                    updated_at=cutoff,
                    created_by="user",
                    archived_at=None,
                    archived_reason=None,
                    linked_subject_ids=(),
                    evidence_ids=(),
                    report_ids=(),
                    event_ids=(),
                    decision_ids=(),
                    schema_version=RESEARCH_SCHEMA_VERSION,
                )
            )
        sources = []
        for subject, recorded in [
            (subject_ids[0], (cutoff - timedelta(hours=2)).astimezone(local_offset)),
            (subject_ids[1], cutoff + timedelta(microseconds=1)),
            (subject_ids[2], now),
        ]:
            decision = DecisionRecord(
                decision_id=id_generator.new(EntityIdPrefix.DECISION),
                subject_id=subject,
                decision_type=DecisionType.NO_ACTION,
                title="Synthetic waiting decision",
                rationale="Review later",
                decided_at=cutoff - timedelta(days=1),
                recorded_at=recorded,
                decided_by="user",
                confirmation_mode=ConfirmationMode.NORMAL,
                primary_instrument_id=instrument,
                thesis_revision_ids=(),
                evidence_ids=(),
                report_ids=(),
                supersedes_decision_id=None,
                position_context_snapshot_id=None,
                schema_version=1,
                review_due_at=cutoff if subject == subject_ids[0] else now + timedelta(days=1),
            )
            uow.decisions.add(
                decision, idempotency_key=decision.decision_id, idempotency_payload_sha256="a" * 64
            )
            sources.append(decision)
        uow.commit()
    repository = SqlAlchemyAccountTransactionRepository(engine)
    rows = tuple(
        replace(_activity(key, "synthetic", when, side), instrument_id=instrument)
        for key, when, side in [
            ("open", cutoff - timedelta(hours=1), AccountTransactionSide.BUY),
            ("close", cutoff, AccountTransactionSide.SELL),
        ]
    )
    repository.append_many(rows)
    annotations = SqlAlchemyActivityAnnotationRepository(engine)
    first = ActivityAnnotation(
        annotation_id=id_generator.new(EntityIdPrefix.ACTIVITY_ANNOTATION),
        version=1,
        provider=VendorId.SCHWAB,
        account_ref="synthetic",
        provider_transaction_id="open",
        status=ActivityAnnotationStatus.LINKED_DECISION_PLAN,
        actor="user",
        authorization_note="Synthetic link",
        idempotency_key="first",
        created_at=cutoff.astimezone(local_offset),
        decision_id=sources[0].decision_id,
        subject_id=subject_ids[0],
    )
    annotations.append(first)
    annotations.append(
        replace(
            first,
            annotation_id=id_generator.new(EntityIdPrefix.ACTIVITY_ANNOTATION),
            version=2,
            idempotency_key="corrected",
            created_at=cutoff + timedelta(microseconds=1),
            decision_id=sources[1].decision_id,
            subject_id=subject_ids[1],
            classification=TradeCycleClassification.LONG_TERM_INVESTMENT,
        ),
        expected_version=1,
    )
    overrides = SqlAlchemyTradeCycleOverrideRepository(engine)
    service = AccountTransactionCoordinator(
        {},
        repository,
        SimpleNamespace(),
        fixed_clock,
        id_generator,
        secret_redactor,
        factory,
        annotations,
        overrides,
    )
    historical = service.get_behavior_summary(BehaviorSummaryQueryInput(end=cutoff))
    assert historical.ok and historical.data.no_action_count.numerator == 1
    assert historical.data.decision_subject_ids == {sources[0].decision_id: subject_ids[0]}
    assert historical.data.recorded_pre_fill_decision_coverage.numerator == 1
    current = service.get_behavior_summary(BehaviorSummaryQueryInput())
    assert current.ok and current.data.no_action_count.numerator == 3
    assert current.data.pre_fill_decision_coverage.numerator == 1
    assert current.data.recorded_pre_fill_decision_coverage.numerator == 0
    assert current.data.decision_subject_ids == {d.decision_id: d.subject_id for d in sources}
    account = service.get_behavior_summary(BehaviorSummaryQueryInput(
        providers=(VendorId.SCHWAB,), account_refs=("synthetic",),
    ))
    assert account.ok and account.data.no_action_count.value is None
    assert account.data.cohort.account_refs == ("synthetic",)
    assert account.data.cohort.providers == (VendorId.SCHWAB,)
    assert account.data.no_action_count.unavailable_reason == "DECISION_EXECUTION_SCOPE_UNAVAILABLE"
    scoped = service.get_behavior_summary(BehaviorSummaryQueryInput(case_id=subject_ids[0]))
    assert (
        scoped.ok
        and scoped.data.no_action_count.numerator == 1
        and not scoped.data.cohort_cycle_ids
    )
    union = service.get_behavior_summary(
        BehaviorSummaryQueryInput(subject_ids=tuple(subject_ids[:2]))
    )
    assert union.data.cohort.subject_ids == tuple(subject_ids[:2])
    assert union.data.no_action_count.numerator == 2
    assert sources[2].decision_id not in union.data.decision_subject_ids
    assert union.data.cohort_cycle_ids == current.data.cohort_cycle_ids
    root, = service.get_trade_cycles(TradeCycleQueryInput(end=cutoff)).data.cycles
    overrides.append(TradeCycleOverrideRevision(
        override_id="trade_cycle_override_synthetic_cutoff",
        root_cycle_id=root.cycle_id,
        version=1,
        operation=TradeCycleOverrideOperation.SPLIT,
        cycle_ids=(root.cycle_id,),
        activity_ids=(),
        split_groups=(("open",), ("close",)),
        target_cycle_id=None,
        algorithm_version=root.algorithm_version,
        note=None,
        actor="user",
        authorization_note="Synthetic split after the read cutoff",
        idempotency_key="split-after-cutoff",
        created_at=cutoff + timedelta(microseconds=1),
    ))
    filters = dict(account_refs=[], instrument_ids=[instrument], start=None, end=cutoff)
    journal = await journal_history(service, **filters, historical_revisions=True)
    cycle, = journal["trade_cycles"]["data"]["cycles"]
    assert cycle["cycle_id"] == historical.data.cohort_cycle_ids[0]
    assert cycle["classification"] == TradeCycleClassification.UNCLASSIFIED.value
    latest = await journal_history(service, **filters)
    latest_cycles = latest["trade_cycles"]["data"]["cycles"]
    assert len(latest_cycles) == 2
    assert all(row["classification"] == TradeCycleClassification.LONG_TERM_INVESTMENT.value
               for row in latest_cycles)
    effective = await journal_history(service, **filters, include_cycle_diagnostics=False)
    assert latest["trade_cycles"]["data"]["algorithm_cycles"]
    assert latest["trade_cycles"]["data"]["override_impacts"]
    assert effective["trade_cycles"]["data"] == {
        key: value for key, value in latest["trade_cycles"]["data"].items()
        if key not in {"algorithm_cycles", "override_impacts"}
    }
    assert effective["transactions"]["data"] == latest["transactions"]["data"]

    successor = replace(
        sources[0], decision_id=id_generator.new(EntityIdPrefix.DECISION),
        primary_instrument_id=None, supersedes_decision_id=sources[0].decision_id,
        decided_at=sources[0].decided_at - timedelta(hours=1),
        recorded_at=cutoff.astimezone(local_offset), review_due_at=None,
    )
    with factory() as uow:
        uow.decisions.add(
            successor, idempotency_key=successor.decision_id, idempotency_payload_sha256="a" * 64,
        )
        uow.commit()
        assert sources[0].decision_id not in {
            row.decision_id for row in uow.decisions.list_review_due(now=now)
        }
    query = BehaviorSummaryQueryInput(instrument_ids=(instrument,), end=cutoff)
    scoped_review = service.get_behavior_summary(query).data
    assert scoped_review.no_action_count.numerator == scoped_review.no_action_count.denominator == 1
    assert scoped_review.no_action_review_completion.numerator == 1
    assert scoped_review.no_action_review_sources[sources[0].decision_id].follow_up_decision_id == (
        successor.decision_id
    )
    before = service.get_behavior_summary(query.model_copy(update={
        "end": cutoff - timedelta(microseconds=1),
    })).data
    assert before.no_action_review_completion.numerator == 0
    assert before.no_action_review_completion.denominator == 0
    assert before.no_action_review_completion.excluded_decisions_by_reason == {
        "REVIEW_NOT_YET_DUE": (sources[0].decision_id,),
    }
    future = service.get_behavior_summary(BehaviorSummaryQueryInput(end=now + timedelta(days=2)))
    assert future.data.cohort.end == now
    assert future.data.no_action_review_completion.denominator == 1
    assert set(future.data.no_action_review_completion.excluded_decisions_by_reason[
        "REVIEW_NOT_YET_DUE"
    ]) == {sources[1].decision_id, sources[2].decision_id}
    engine.dispose()
