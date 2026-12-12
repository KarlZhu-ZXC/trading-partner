from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

from portfolio_budget_fixtures import snapshot
from sqlalchemy import create_engine, event

from application.dto.account_transactions import TradeCycleQueryInput
from application.dto.performance import PerformanceSeriesQueryInput
from application.dto.performance_attribution import PerformanceAttributionInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from domain.attribution.enums import AttributionStatus, CostBasisMethod
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountEnvironment,
    AccountPositionSide,
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountPosition,
    AccountSnapshot,
    AccountTransaction,
)
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base

NOW = datetime(2026, 8, 1, 12, tzinfo=UTC)
START = NOW - timedelta(days=30)


def _trade(
    transaction_id: str,
    side: AccountTransactionSide,
    quantity: str,
    price: str,
    occurred_at: datetime,
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.TRADE,
        side=side,
        quantity=Decimal(quantity),
        price=Decimal(price),
        fees=Decimal("1"),
        currency="USD",
        occurred_at=occurred_at,
        source_type="TRADE",
        mapping_version="test_v1",
    )


def _dividend(transaction_id: str, amount: str, occurred_at: datetime) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.DIVIDEND,
        side=None,
        quantity=None,
        price=None,
        fees=Decimal(0),
        currency="USD",
        occurred_at=occurred_at,
        cash_amount=Decimal(amount),
        source_type="DIVIDEND_OR_INTEREST",
        mapping_version="test_v2",
    )


def test_durable_performance_summary_keeps_fifo_provenance_explicit(
    id_generator: object,
    secret_redactor: object,
) -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    activities = SqlAlchemyAccountTransactionRepository(engine)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    activities.append_many(
        (
            _trade(
                "buy_1",
                AccountTransactionSide.BUY,
                "10",
                "100",
                START - timedelta(days=10),
            ),
            _trade(
                "sell_1",
                AccountTransactionSide.SELL,
                "4",
                "120",
                START + timedelta(days=10),
            ),
            _dividend("dividend_1", "12.50", START + timedelta(days=15)),
            replace(
                _dividend("deposit", "100", START + timedelta(days=16)),
                instrument_id=None, kind=AccountTransactionKind.TRANSFER,
            ),
        )
    )
    midpoint = START + timedelta(days=15)
    activities.append_coverage(
        tuple(
            AccountActivityCoverageReceipt(
                receipt_id=f"activity_coverage_{index}",
                provider=VendorId.SCHWAB,
                account_ref="account_1",
                requested_start=lower,
                requested_end=upper,
                effective_start=lower,
                effective_end=upper,
                earliest_event_at=midpoint,
                latest_event_at=midpoint,
                event_count=1,
                inserted_count=1,
                duplicate_count=0,
                snapshot_count=1,
                earliest_snapshot_at=NOW,
                latest_snapshot_at=NOW,
                mapping_version="test_v1",
                supported_kinds=tuple(AccountTransactionKind),
                unavailable_kinds=(),
                status=AccountActivityCoverageStatus.COMPLETE,
                gap_codes=(),
                fetched_at=NOW,
            )
            for index, (lower, upper) in enumerate(((START, midpoint), (midpoint, NOW)))
        )
    )
    snapshots.append_account(
        AccountSnapshot(
            snapshot_id="snapshot_1",
            account_ref="account_1",
            provider=VendorId.SCHWAB,
            environment=AccountEnvironment.REAL,
            base_currency="USD",
            account_as_of=NOW,
            fetched_at=NOW,
            cash=Decimal("1000"),
            buying_power=None,
            net_assets=Decimal("10000"),
            margin_used=None,
            positions=(
                AccountPosition(
                    instrument_id="equity:US:NVDA",
                    side=AccountPositionSide.LONG,
                    quantity=Decimal("6"),
                    sellable_quantity=None,
                    average_cost=Decimal("100"),
                    diluted_cost=None,
                    market_price=Decimal("130"),
                    market_price_at=NOW,
                    market_value=Decimal("780"),
                    unrealized_pnl=Decimal("180"),
                    realized_pnl=None,
                    currency="USD",
                ),
            ),
            open_orders=(),
            degraded=False,
            warning_codes=(),
        )
    )
    coordinator = AccountTransactionCoordinator(
        {},
        activities,
        snapshots,
        SimpleNamespace(now=lambda: NOW),
        id_generator,  # type: ignore[arg-type]
        secret_redactor,  # type: ignore[arg-type]
    )

    envelope = coordinator.get_performance_attribution(
        PerformanceAttributionInput(
            start=START,
            end=NOW,
            cost_basis_method=CostBasisMethod.FIFO,
        )
    )

    assert envelope.ok and envelope.degraded and envelope.data is not None
    assert envelope.data.status is AttributionStatus.INCOMPLETE
    account = envelope.data.accounts[0]
    assert account.realized_pnl_before_fees == Decimal("80")
    assert account.unrealized_pnl_before_fees == Decimal("180")
    assert account.net_external_cash_flow == Decimal("100")
    instrument = account.instruments[0]
    assert instrument.activity_ids == ("sell_1", "dividend_1")
    assert instrument.dividend_income == Decimal("12.50")
    assert instrument.net_trading_pnl == Decimal("258.60")
    assert instrument.total_pnl == Decimal("271.10")
    assert "FIFO_OPENING_HISTORY_UNVERIFIED" in account.warning_codes
    activities.append_many((
        replace(
            _dividend("security-transfer", "0", START + timedelta(days=20)),
            kind=AccountTransactionKind.TRANSFER, quantity=Decimal(2), currency="HKD",
        ),
    ))
    request = PerformanceAttributionInput(start=START, end=NOW)
    result = coordinator.get_performance_attribution(request).data
    assert result is not None
    native = next(row for row in result.accounts if row.currency == "USD")
    assert native.net_external_cash_flow is None
    assert native.realized_pnl_before_fees == account.realized_pnl_before_fees
    assert "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED" in native.warning_codes
    for method in CostBasisMethod:
        gap = coordinator.get_performance_attribution(
            request.model_copy(update={
                "start": START - timedelta(days=1), "end": START, "cost_basis_method": method,
            })
        ).data
        assert gap is not None
        assert all(row.net_external_cash_flow is None for row in gap.accounts)
        assert "EXTERNAL_FLOW_COVERAGE_INCOMPLETE" in gap.warning_codes
    engine.dispose()


def test_durable_trade_cycle_projection_reuses_transactions_and_coverage(
    id_generator: object,
    fixed_clock: object,
    secret_redactor: object,
) -> None:
    fixed_clock.set(NOW)  # type: ignore[attr-defined]
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    activities = SqlAlchemyAccountTransactionRepository(engine)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    activities.append_many(
        (
            _trade("buy_cycle", AccountTransactionSide.BUY, "2", "100", START),
            _trade("sell_cycle", AccountTransactionSide.SELL, "2", "110", NOW),
        )
    )
    activities.append_coverage(
        (
            AccountActivityCoverageReceipt(
                receipt_id="activity_coverage_cycle",
                provider=VendorId.SCHWAB,
                account_ref="account_1",
                requested_start=START,
                requested_end=NOW,
                effective_start=START,
                effective_end=NOW,
                earliest_event_at=START,
                latest_event_at=NOW,
                event_count=2,
                inserted_count=2,
                duplicate_count=0,
                snapshot_count=0,
                earliest_snapshot_at=None,
                latest_snapshot_at=None,
                mapping_version="test_v1",
                supported_kinds=tuple(AccountTransactionKind),
                unavailable_kinds=(),
                status=AccountActivityCoverageStatus.COMPLETE,
                gap_codes=(),
                fetched_at=NOW,
            ),
        )
    )
    coordinator = AccountTransactionCoordinator(
        {},
        activities,
        snapshots,
        fixed_clock,  # type: ignore[arg-type]
        id_generator,  # type: ignore[arg-type]
        secret_redactor,  # type: ignore[arg-type]
    )

    envelope = coordinator.get_trade_cycles(
        TradeCycleQueryInput(
            account_refs=("account_1",),
            instrument_ids=("equity:US:NVDA",),
            start=START,
            end=NOW,
        )
    )

    assert envelope.ok and not envelope.degraded and envelope.data is not None
    assert envelope.data.coverage_status is AccountActivityCoverageStatus.COMPLETE
    assert len(envelope.data.cycles) == 1
    cycle = envelope.data.cycles[0]
    assert cycle.activity_ids == ("buy_cycle", "sell_cycle")
    assert cycle.gross_realized_pnl == Decimal("20")
    assert cycle.net_realized_pnl == Decimal("18")
    engine.dispose()


def test_cycle_coverage_requires_each_provider_for_the_same_account_reference(
    id_generator: object,
    fixed_clock: object,
    secret_redactor: object,
) -> None:
    fixed_clock.set(NOW)  # type: ignore[attr-defined]
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    activities = SqlAlchemyAccountTransactionRepository(engine)
    trades = (
        _trade("buy", AccountTransactionSide.BUY, "2", "100", START),
        _trade("sell", AccountTransactionSide.SELL, "2", "110", NOW),
    )
    activities.append_many((*trades, *(
        replace(item, provider=VendorId.MOOMOO) for item in trades
    )))
    receipt = AccountActivityCoverageReceipt(
        receipt_id="synthetic_schwab_coverage", provider=VendorId.SCHWAB,
        account_ref="account_1", requested_start=START, requested_end=NOW,
        effective_start=START, effective_end=NOW,
        earliest_event_at=START, latest_event_at=NOW,
        event_count=2, inserted_count=2, duplicate_count=0, snapshot_count=0,
        earliest_snapshot_at=None, latest_snapshot_at=None, mapping_version="test_v1",
        supported_kinds=tuple(AccountTransactionKind), unavailable_kinds=(),
        status=AccountActivityCoverageStatus.COMPLETE, gap_codes=(), fetched_at=NOW,
    )
    activities.append_coverage((receipt,))
    coordinator = AccountTransactionCoordinator(
        {}, activities, SqlAlchemyAccountSnapshotRepository(engine),
        fixed_clock, id_generator, secret_redactor,  # type: ignore[arg-type]
    )
    request = TradeCycleQueryInput(account_refs=("account_1",), start=START, end=NOW)
    partial = coordinator.get_trade_cycles(request)
    assert partial.ok and partial.data is not None
    assert len(partial.data.cycles) == 2
    assert partial.data.coverage_status is AccountActivityCoverageStatus.INCOMPLETE
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" in partial.data.warning_codes

    moomoo = replace(receipt, provider=VendorId.MOOMOO)
    midpoint = START + (NOW - START) / 2
    after_gap = midpoint + timedelta(microseconds=1)
    activities.append_coverage((
        replace(moomoo, receipt_id="wrong_account", account_ref="elsewhere"),
        replace(moomoo, receipt_id="dividends_only",
                supported_kinds=(AccountTransactionKind.DIVIDEND,)),
        replace(moomoo, receipt_id="unknown_unclassified",
                supported_kinds=(AccountTransactionKind.TRADE,),
                unavailable_kinds=(AccountTransactionKind.OTHER,)),
        replace(moomoo, receipt_id="incomplete", status=AccountActivityCoverageStatus.INCOMPLETE,
                gap_codes=("SYNTHETIC_GAP",)),
        replace(moomoo, receipt_id="future_receipt", fetched_at=NOW + timedelta(seconds=1)),
        replace(moomoo, receipt_id="retrieved_at_midpoint", fetched_at=midpoint),
        replace(moomoo, receipt_id="later_segment", effective_start=after_gap),
    ))
    gap = coordinator.get_trade_cycles(request)
    assert gap.ok and gap.data is not None
    assert gap.data.coverage_status is AccountActivityCoverageStatus.INCOMPLETE

    activities.append_coverage((replace(
        moomoo, receipt_id="bridge", effective_start=midpoint, effective_end=after_gap,
    ),))
    complete = coordinator.get_trade_cycles(request)
    assert complete.ok and complete.data is not None
    assert complete.data.coverage_status is AccountActivityCoverageStatus.COMPLETE
    assert {row.provider for row in complete.data.cycles} == {VendorId.SCHWAB, VendorId.MOOMOO}
    engine.dispose()


def test_durable_performance_series_uses_net_assets_and_external_flows(
    id_generator: object,
    fixed_clock: object,
    secret_redactor: object,
) -> None:
    fixed_clock.set(NOW + timedelta(days=3))  # type: ignore[attr-defined]
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    activities = SqlAlchemyAccountTransactionRepository(engine)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    for snapshot_id, at, net_assets in (
        ("series_start", START, "100"),
        ("series_end", NOW, "220"),
    ):
        snapshots.append_account(
            AccountSnapshot(
                snapshot_id=snapshot_id,
                account_ref="account_1",
                provider=VendorId.SCHWAB,
                environment=AccountEnvironment.REAL,
                base_currency="USD",
                account_as_of=at,
                fetched_at=at,
                cash=Decimal("1"),
                buying_power=None,
                net_assets=Decimal(net_assets),
                margin_used=None,
                positions=(),
                open_orders=(),
                degraded=False,
                warning_codes=(),
            )
        )
    activities.append_many(
        (
            AccountTransaction(
                provider_transaction_id="deposit_1",
                account_ref="account_1",
                provider=VendorId.SCHWAB,
                instrument_id=None,
                kind=AccountTransactionKind.TRANSFER,
                side=None,
                quantity=None,
                price=None,
                fees=None,
                currency="USD",
                occurred_at=START + timedelta(days=15),
                cash_amount=Decimal("100"),
            ),
            _trade("before_period_buy", AccountTransactionSide.BUY, "2", "10",
                   START - timedelta(days=1)),
            _trade("in_period_sell", AccountTransactionSide.SELL, "2", "20",
                   START + timedelta(days=1)),
            replace(
                _trade("other_buy", AccountTransactionSide.BUY, "1", "10",
                       START + timedelta(days=1)),
                account_ref="unselected_account",
            ),
        )
    )
    activities.append_coverage(
        (
            AccountActivityCoverageReceipt(
                receipt_id="activity_coverage_series",
                provider=VendorId.SCHWAB,
                account_ref="account_1",
                requested_start=START,
                requested_end=NOW,
                effective_start=START,
                effective_end=NOW,
                earliest_event_at=START + timedelta(days=15),
                latest_event_at=START + timedelta(days=15),
                event_count=1,
                inserted_count=1,
                duplicate_count=0,
                snapshot_count=2,
                earliest_snapshot_at=START,
                latest_snapshot_at=NOW,
                mapping_version="test_v1",
                supported_kinds=tuple(AccountTransactionKind),
                unavailable_kinds=(),
                status=AccountActivityCoverageStatus.COMPLETE,
                gap_codes=(),
                fetched_at=NOW,
            ),
        )
    )
    # Recent, unrelated receipts must not hide coverage of an older selection.
    (historical_receipt,) = activities.list_coverage(
        providers=(), account_refs=("account_1",), limit=1
    )
    after = NOW + timedelta(days=1)
    activities.append_coverage(
        tuple(
            replace(
                historical_receipt,
                receipt_id=f"later_{i}",
                requested_start=after,
                effective_start=after,
                requested_end=after + timedelta(days=1),
                effective_end=after + timedelta(days=1),
                earliest_event_at=None,
                latest_event_at=None,
                earliest_snapshot_at=None,
                latest_snapshot_at=None,
                event_count=0,
                inserted_count=0,
                snapshot_count=0,
                fetched_at=after + timedelta(days=1),
            )
            for i in range(501)
        )
    )
    coordinator = AccountTransactionCoordinator(
        {},
        activities,
        snapshots,
        fixed_clock,  # type: ignore[arg-type]
        id_generator,  # type: ignore[arg-type]
        secret_redactor,  # type: ignore[arg-type]
    )

    with patch.object(activities, "list", wraps=activities.list) as ledger_read:
        envelope = coordinator.get_performance_series(
            PerformanceSeriesQueryInput(
                start=START,
                end=NOW,
                account_refs=("account_1",),
            )
        )
    ledger_read.assert_called_once_with(
        providers=(), account_refs=("account_1",), start=None, end=NOW, limit=None,
    )

    assert envelope.ok and envelope.data is not None
    assert len(envelope.data.series) == 1
    series = envelope.data.series[0]
    assert series.twr is None and series.xirr is not None
    assert "TWR_CASH_FLOW_BOUNDARY_MISSING" in series.warning_codes
    assert series.input_snapshot_ids == ("series_start", "series_end")
    assert series.input_activity_ids == ("in_period_sell", "deposit_1")
    (cycle,) = series.cycle_performance
    assert cycle.activity_ids == ("before_period_buy", "in_period_sell")
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" in {w.code for w in envelope.warnings}

    activities.append_coverage((replace(
        historical_receipt, receipt_id="pre_period", requested_start=START - timedelta(days=1),
        effective_start=START - timedelta(days=1), effective_end=START,
    ),))
    complete = coordinator.get_performance_series(
        PerformanceSeriesQueryInput(start=START, end=NOW, account_refs=("account_1",))
    )
    assert complete.ok and complete.data is not None
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" not in {w.code for w in complete.warnings}
    cycles = coordinator.get_trade_cycles(
        TradeCycleQueryInput(account_refs=("account_1",), start=START, end=NOW)
    )
    assert cycles.ok and cycles.data is not None
    assert cycles.data.coverage_status is AccountActivityCoverageStatus.COMPLETE
    all_accounts = PerformanceSeriesQueryInput(start=START, end=NOW)
    with_ledger_only_account = coordinator.get_performance_series(all_accounts)
    assert with_ledger_only_account.ok
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" in {w.code for w in with_ledger_only_account.warnings}
    activities.append_coverage((replace(
        historical_receipt, receipt_id="ledger_only_coverage", account_ref="unselected_account",
    ),))
    all_covered = coordinator.get_performance_series(all_accounts)
    assert all_covered.ok
    assert "TRADE_CYCLE_COVERAGE_INCOMPLETE" not in {w.code for w in all_covered.warnings}
    engine.dispose()


def test_attribution_batches_scoped_valuations_and_keeps_two_cutoffs(
    id_generator, secret_redactor,
) -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    reader = AccountTransactionCoordinator(
        {}, ledger, snapshots, SimpleNamespace(now=lambda: NOW), id_generator, secret_redactor,
    )
    end = NOW - timedelta(days=1)
    tick = timedelta(microseconds=1)
    east = timezone(timedelta(hours=8))
    try:
        for index in range(6):
            seed = snapshot(
                snapshot_id=f"old-{index}", account_ref=f"acct-{index}", positions=(),
                account_as_of=(end - tick).astimezone(east), fetched_at=end,
            )
            snapshots.append_account(seed)
            for name, at, fetched in (
                ("corrected", end, NOW),
                ("future-fact", end + tick, NOW),
                ("future-observation", end, NOW + tick),
            ):
                snapshots.append_account(replace(
                    seed, snapshot_id=f"{name}-{index}", account_as_of=at, fetched_at=fetched,
                    cash=Decimal(len(name)),
                ))
        snapshots.append_account(replace(seed, snapshot_id="other", provider=VendorId.MOOMOO))
        selects = []
        event.listen(
            engine, "before_cursor_execute",
            lambda conn, cursor, sql, params, ctx, many: selects.append(1)
            if sql.lstrip().upper().startswith("SELECT") else None,
        )
        query = PerformanceAttributionInput(start=START, end=end, providers=(VendorId.SCHWAB,))
        single = reader.get_performance_attribution(
            query.model_copy(update={"account_refs": ("acct-0",)})
        ).data
        assert single is not None and len(single.accounts) == 1
        count = len(selects)
        selects.clear()
        all_accounts = reader.get_performance_attribution(query).data
        assert all_accounts is not None and len(all_accounts.accounts) == 6
        assert len(selects) == count
        assert [a.snapshot_id for a in all_accounts.accounts] == [
            f"corrected-{i}" for i in range(6)
        ]
        assert single.accounts[0] == all_accounts.accounts[0]

        # A reused account reference cannot join a manual book to real transactions.
        snapshots.append_account(replace(
            seed, snapshot_id="manual", environment=AccountEnvironment.MANUAL,
        ))
        trade = _trade("sale", AccountTransactionSide.BUY, "1", "10", START)
        ledger.append_many((replace(trade, account_ref=seed.account_ref),))
        ambiguous = reader.get_performance_attribution(query).data
        assert ambiguous is not None
        assert ambiguous.accounts[-1].snapshot_id is None
        assert ambiguous.accounts[-1].instruments[0].activity_ids == ("sale",)
        assert "ATTRIBUTION_ACCOUNT_ENVIRONMENT_AMBIGUOUS" in ambiguous.warning_codes
    finally:
        engine.dispose()
