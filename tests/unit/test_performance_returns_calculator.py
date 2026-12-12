from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from application.dto.performance import (
    CyclePerformanceDTO,
    DailyEquityPointDTO,
    PerformanceSeriesDTO,
)
from application.services.performance_calculator import PerformanceCalculator
from application.services.performance_series_evidence import build_return_series
from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.performance.daily_equity import DailyEquitySnapshot
from domain.performance.enums import (
    DailyEquityCoverageStatus,
    PerformanceComputationStatus,
    PerformanceStatus,
)
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountEnvironment,
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleQuality,
    TradeCycleStatus,
)
from domain.portfolio.models import (
    SCHWAB_BANK_SWEEP_MAPPING_VERSION,
    AccountActivityCoverageReceipt,
    AccountSnapshot,
    AccountTransaction,
    TradeCycle,
)

ORIGIN = datetime(2025, 1, 1, tzinfo=UTC)


def _snapshot(
    snapshot_id: str,
    days: int,
    value: str | None,
    *,
    account_ref: str = "account_1",
    currency: str = "USD",
    degraded: bool = False,
    warning_codes: tuple[str, ...] = (),
) -> AccountSnapshot:
    timestamp = ORIGIN + timedelta(days=days)
    return AccountSnapshot(
        snapshot_id=snapshot_id,
        account_ref=account_ref,
        provider=VendorId.SCHWAB,
        environment=AccountEnvironment.REAL,
        base_currency=currency,
        account_as_of=timestamp,
        fetched_at=timestamp,
        cash=Decimal("1"),
        buying_power=None,
        net_assets=Decimal(value) if value is not None else None,
        margin_used=None,
        positions=(),
        open_orders=(),
        degraded=degraded,
        warning_codes=warning_codes,
    )


def _transfer(
    transaction_id: str,
    days: int,
    amount: str,
    *,
    account_ref: str = "account_1",
    currency: str = "USD",
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref=account_ref,
        provider=VendorId.SCHWAB,
        instrument_id=None,
        kind=AccountTransactionKind.TRANSFER,
        side=None,
        quantity=None,
        price=None,
        fees=None,
        currency=currency,
        occurred_at=ORIGIN + timedelta(days=days),
        cash_amount=Decimal(amount),
    )


def _cash_activity(
    transaction_id: str,
    days: int,
    kind: AccountTransactionKind,
    amount: str | None,
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id=None,
        kind=kind,
        side=None,
        quantity=None,
        price=None,
        fees=None,
        currency="USD",
        occurred_at=ORIGIN + timedelta(days=days),
        cash_amount=Decimal(amount) if amount is not None else None,
    )


def _trade(
    transaction_id: str,
    days: int,
    fees: str | None,
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("1"),
        price=Decimal("100"),
        fees=Decimal(fees) if fees is not None else None,
        currency="USD",
        occurred_at=ORIGIN + timedelta(days=days),
    )


def _cycle(
    cycle_id: str,
    *,
    status: TradeCycleStatus,
    quality: TradeCycleQuality = TradeCycleQuality.COMPLETE,
    net_realized_pnl: str | None = "30",
    maximum_deployed_capital: str | None = "100",
) -> TradeCycle:
    opened_at = ORIGIN
    closed_at = ORIGIN + timedelta(days=10) if status is TradeCycleStatus.CLOSED else None
    return TradeCycle(
        cycle_id=cycle_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        currency="USD",
        activity_ids=(f"{cycle_id}_buy", f"{cycle_id}_sell"),
        opened_at=opened_at,
        closed_at=closed_at,
        status=status,
        classification=TradeCycleClassification.UNCLASSIFIED,
        opening_count=1,
        add_count=0,
        reduce_count=1,
        ending_quantity=Decimal("0") if closed_at is not None else Decimal("1"),
        gross_realized_pnl=(Decimal("30") if net_realized_pnl is not None else None),
        net_realized_pnl=(Decimal(net_realized_pnl) if net_realized_pnl is not None else None),
        maximum_deployed_capital=(
            Decimal(maximum_deployed_capital) if maximum_deployed_capital is not None else None
        ),
        holding_duration_seconds=10 * 24 * 60 * 60,
        reentry_of_cycle_id=None,
        quality=quality,
        warning_codes=(),
    )


def test_no_flow_twr_xirr_and_drawdown_use_net_assets_only() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(
            _snapshot("s2", 2, "90"),
            _snapshot("s0", 0, "100"),
            _snapshot("s1", 1, "120"),
        )
    )

    assert result.twr == Decimal("-0.1")
    assert result.xirr is not None and result.xirr < Decimal("0")
    assert result.maximum_drawdown == Decimal("-0.25")
    assert result.twr_index == (Decimal("1"), Decimal("1.2"), Decimal("0.9"))
    assert result.input_snapshot_ids == ("s0", "s1", "s2")
    assert result.input_snapshot_times == tuple(item.valuation_at for item in result.points)
    assert result.status is PerformanceStatus.COMPLETE
    assert result.warning_codes == ()


def test_transfer_is_excluded_from_twr_but_retained_on_point_and_mwr() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(
            _snapshot("s0", 0, "100"),
            _snapshot("s1", 10, "100"),
            _snapshot("s2", 20, "220"),
        ),
        transactions=(_transfer("deposit", 20, "100"),),
    )

    assert result.twr == Decimal("0.2")
    assert result.points[2].net_external_cash_flow_since_previous == Decimal("100")
    assert result.points[2].external_flow_ids == ("deposit",)
    assert result.xirr is not None and result.xirr > Decimal("1")
    assert result.input_activity_ids == ("deposit",)


def test_cash_flows_are_assigned_once_across_tied_valuations_and_interval_endpoints() -> None:
    snapshots = tuple(_snapshot(name, day, "100") for name, day in (
        ("closing", 4), ("tie_b", 2), ("opening", 0), ("tie_a", 2),
    ))
    flows = tuple(_transfer(name, day, "1") for name, day in (
        ("after_close", 5), ("close", 4), ("at_tie_b", 2), ("at_tie_a", 2),
        ("between", 1), ("at_open", 0), ("before_open", -1),
    ))
    series = PerformanceCalculator().calculate_series(snapshots=snapshots, transactions=flows)
    assert [(p.source_snapshot_id, p.external_flow_ids, p.net_external_cash_flow_since_previous)
            for p in series.points] == [
        ("opening", (), Decimal(0)),
        ("tie_a", ("between", "at_tie_a", "at_tie_b"), Decimal(3)),
        ("tie_b", (), Decimal(0)),
        ("closing", ("close",), Decimal(1)),
    ]
    assert "DUPLICATE_VALUATION_TIMESTAMP" in series.points[2].warning_codes


def test_missing_cash_flow_boundary_withholds_twr_without_losing_dated_cash_flow() -> None:
    snapshots = (_snapshot("s0", 0, "100"), _snapshot("s1", 10, "220"))
    deposit = _transfer("deposit", 5, "100")
    result = PerformanceCalculator().calculate_series(snapshots=snapshots, transactions=(deposit,))

    assert result.twr is None and result.maximum_drawdown is None
    assert result.twr_status is PerformanceComputationStatus.NOT_COMPUTABLE
    assert "TWR_CASH_FLOW_BOUNDARY_MISSING" in result.warning_codes
    assert result.xirr is not None and result.points[-1].external_flow_ids == ("deposit",)

    opening_flow = replace(deposit, occurred_at=snapshots[0].account_as_of)
    at_open = PerformanceCalculator().calculate_series(
        snapshots=snapshots, transactions=(opening_flow,)
    )
    assert at_open.twr is None and at_open.xirr is None

    in_kind = replace(
        deposit,
        occurred_at=snapshots[-1].account_as_of,
        instrument_id="equity:US:SYNTH",
        cash_amount=None,
    )
    foreign_cash = replace(deposit, currency="EUR", occurred_at=snapshots[-1].account_as_of)
    for unpriced, expected_ids, warning in (
        (in_kind, (), "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"),
        (foreign_cash, ("deposit",), "EXTERNAL_FLOW_VALUE_UNAVAILABLE"),
    ):
        unknown = PerformanceCalculator().calculate_series(
            snapshots=snapshots, transactions=(unpriced,), currency="USD"
        )
        assert unknown.twr is None and unknown.xirr is None
        point = PerformanceSeriesDTO.from_domain(unknown).points[-1]
        assert point.net_external_cash_flow_since_previous is None
        assert point.external_flow_ids == expected_ids
        assert warning in unknown.warning_codes


def test_missing_net_assets_is_not_reconstructed_from_cash_or_positions() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 1, None))
    )

    assert result.points[1].equity_value is None
    assert result.twr is None
    assert result.xirr is None
    assert "EQUITY_VALUE_UNAVAILABLE" in result.warning_codes
    assert result.status is PerformanceStatus.INCOMPLETE


@pytest.mark.parametrize("scale", [Decimal("1e-18"), Decimal(1), Decimal("1e25")])
def test_xirr_is_independent_of_cash_flow_scale(scale: Decimal) -> None:
    # -100 now, -10 in one year and +132 in two years has one root at 10%.
    result = PerformanceCalculator().calculate_series(
        snapshots=(
            _snapshot("opening", 0, str(100 * scale)),
            _snapshot("closing", 730, str(132 * scale)),
        ),
        transactions=(_transfer("deposit", 365, str(10 * scale)),),
    )
    assert result.xirr_status is PerformanceComputationStatus.COMPUTED
    assert result.xirr == Decimal("0.1")


def test_xirr_nets_same_instant_transfers_before_rounding() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("opening", 0, "100"), _snapshot("closing", 365, "110")),
        transactions=(
            _transfer("a", 365, "1e35"), _transfer("b", 365, "1"), _transfer("c", 365, "-1e35"),
        ),
    )
    assert result.xirr == Decimal("0.09")
    assert result.twr == result.xirr


@pytest.mark.parametrize(
    ("withdrawal", "deposit"),
    [("-230", "132"), ("-0.0000003", "0.0000000000000002")],
)
def test_xirr_multiple_roots_is_not_compressed_to_one_answer(withdrawal, deposit) -> None:
    # Gross annual factors are (1.1, 1.2) or (1e-9, 2e-9).
    result = PerformanceCalculator().calculate_series(
        snapshots=(
            _snapshot("s0", 0, "100"),
            _snapshot("s1", 365, "230"),
            _snapshot("s2", 730, "0"),
        ),
        transactions=(_transfer("withdraw", 365, withdrawal), _transfer("deposit", 730, deposit)),
    )

    assert result.xirr is None
    assert result.xirr_status is PerformanceComputationStatus.NOT_COMPUTABLE
    assert "XIRR_MULTIPLE_ROOTS" in result.warning_codes


def test_xirr_no_sign_change_is_not_computed() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 365, "0")),
        transactions=(_transfer("deposit", 100, "20"),),
    )

    assert result.xirr is None
    assert result.xirr_status is PerformanceComputationStatus.NOT_COMPUTABLE
    assert "XIRR_NO_SIGN_CHANGE" in result.warning_codes


def test_each_account_and_currency_has_its_own_series_in_stable_order() -> None:
    snapshots = (
        _snapshot("eur_late", 1, "210", account_ref="account_2", currency="EUR"),
        _snapshot("usd_late", 1, "110"),
        _snapshot("eur_early", 0, "200", account_ref="account_2", currency="EUR"),
        _snapshot("usd_early", 0, "100"),
    )
    values = PerformanceCalculator().calculate_all(snapshots=snapshots)

    assert tuple((item.account_ref, item.currency) for item in values) == (
        ("account_1", "USD"),
        ("account_2", "EUR"),
    )
    assert values[0].twr == Decimal("0.1")
    assert values[1].twr == Decimal("0.05")
    other_broker = tuple(
        replace(row, snapshot_id="other_" + row.snapshot_id, provider=VendorId.MOOMOO)
        for row in snapshots
        if row.base_currency == "USD"
    )
    split = PerformanceCalculator().calculate_all(
        snapshots=snapshots + other_broker, currency="USD"
    )
    assert {item.provider for item in split} == {VendorId.MOOMOO, VendorId.SCHWAB}
    assert all(item.twr == Decimal("0.1") and len(item.input_snapshot_ids) == 2 for item in split)


def test_non_transfer_activity_never_becomes_external_flow() -> None:
    dividend = AccountTransaction(
        provider_transaction_id="dividend",
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id=None,
        kind=AccountTransactionKind.DIVIDEND,
        side=None,
        quantity=None,
        price=None,
        fees=None,
        currency="USD",
        occurred_at=ORIGIN + timedelta(days=5),
        cash_amount=Decimal("25"),
    )
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "125")),
        transactions=(dividend,),
    )

    assert result.points[1].net_external_cash_flow_since_previous == Decimal("0")
    assert result.twr == Decimal("0.25")
    assert result.warning_codes == ()


def test_dto_round_trip_keeps_source_coverage_and_algorithm_version() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 1, "101"))
    )
    point = DailyEquityPointDTO.from_domain(result.points[0])
    wire = PerformanceSeriesDTO.from_domain(result)

    assert point.source_snapshot_id == "s0"
    assert wire.input_snapshot_ids == ("s0", "s1")
    assert wire.algorithm_version == "performance_returns_v4"


def test_income_return_and_fee_drag_use_native_opening_capital_base() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "107")),
        transactions=(
            _cash_activity("dividend", 2, AccountTransactionKind.DIVIDEND, "5"),
            _cash_activity("interest", 3, AccountTransactionKind.INTEREST, "2"),
            _cash_activity("fee", 4, AccountTransactionKind.FEE, "-3"),
        ),
    )

    assert result.capital_base == Decimal("100")
    assert result.dividends == Decimal("5")
    assert result.interest == Decimal("2")
    assert result.known_fees == Decimal("3")
    assert result.income_return == Decimal("0.07")
    assert result.fee_drag == Decimal("0.03")
    assert result.warning_codes == ()


def test_missing_trade_fee_keeps_fee_drag_unavailable_but_income_explicit() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "100")),
        transactions=(_trade("buy", 2, None),),
    )

    assert result.income_return == Decimal("0")
    assert result.known_fees is None
    assert result.fee_drag is None
    assert result.fee_drag_status is PerformanceComputationStatus.UNAVAILABLE
    assert "FEE_ACTIVITY_AMOUNT_UNAVAILABLE" in result.warning_codes


def test_missing_capital_base_does_not_infer_income_or_fee_ratios() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, None), _snapshot("s1", 10, "100")),
        transactions=(_cash_activity("dividend", 2, AccountTransactionKind.DIVIDEND, "5"),),
    )

    assert result.capital_base is None
    assert result.income_return is None
    assert result.fee_drag is None
    assert "INCOME_RETURN_CAPITAL_BASE_UNAVAILABLE" in result.warning_codes
    assert "FEE_DRAG_CAPITAL_BASE_UNAVAILABLE" in result.warning_codes


def test_incomplete_activity_coverage_withholds_income_and_fee_totals() -> None:
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "107")),
        transactions=(_cash_activity("dividend", 2, AccountTransactionKind.DIVIDEND, "5"),),
        coverage_status=PerformanceStatus.INCOMPLETE,
    )

    assert result.dividends is None
    assert result.known_fees is None
    assert result.income_return is None
    assert result.fee_drag is None
    assert result.twr is None
    assert result.xirr is None
    assert "INCOME_ACTIVITY_COVERAGE_INCOMPLETE" in result.warning_codes
    assert "FEE_ACTIVITY_COVERAGE_INCOMPLETE" in result.warning_codes


def test_closed_cycle_return_is_proven_but_r_multiple_and_open_unrealized_are_not() -> None:
    closed = _cycle("closed", status=TradeCycleStatus.CLOSED)
    opened = _cycle(
        "open",
        status=TradeCycleStatus.OPEN,
        net_realized_pnl=None,
        maximum_deployed_capital="100",
    )
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "107")),
        cycles=(opened, closed),
    )

    assert result.input_cycle_ids == ("closed", "open")
    closed_result, open_result = result.cycle_performance
    assert closed_result.cycle_return == Decimal("0.3")
    assert closed_result.r_multiple is None
    assert "CYCLE_PLANNED_RISK_UNAVAILABLE" in closed_result.warning_codes
    assert open_result.cycle_return is None
    assert open_result.remaining_unrealized_pnl is None
    assert "CYCLE_UNREALIZED_PNL_UNAVAILABLE" in open_result.warning_codes


def test_cycle_with_incomplete_pnl_does_not_return_a_partial_cycle_return() -> None:
    cycle = _cycle(
        "incomplete",
        status=TradeCycleStatus.CLOSED,
        quality=TradeCycleQuality.INCOMPLETE,
        net_realized_pnl=None,
    )
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "100")),
        cycles=(cycle,),
    )

    item = result.cycle_performance[0]
    assert item.cycle_return is None
    assert "CYCLE_COVERAGE_INCOMPLETE" in item.warning_codes
    assert result.status is PerformanceStatus.INCOMPLETE


def test_cycle_dto_preserves_unavailable_r_multiple_and_source_ids() -> None:
    cycle = _cycle("closed", status=TradeCycleStatus.CLOSED)
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("s0", 0, "100"), _snapshot("s1", 10, "107")),
        cycles=(cycle,),
    )
    dto = PerformanceSeriesDTO.from_domain(result)
    cycle_dto = CyclePerformanceDTO.from_domain(result.cycle_performance[0])

    assert dto.input_cycle_ids == ("closed",)
    assert dto.cycle_performance[0].cycle_return == Decimal("0.3")
    assert cycle_dto.r_multiple is None


def _receipt(name, first, last):
    return AccountActivityCoverageReceipt(
        receipt_id=name,
        provider=first.provider,
        account_ref=first.account_ref,
        requested_start=first.account_as_of,
        requested_end=last.account_as_of,
        effective_start=first.account_as_of,
        effective_end=last.account_as_of,
        earliest_event_at=None,
        latest_event_at=None,
        event_count=0,
        inserted_count=0,
        duplicate_count=0,
        snapshot_count=2,
        earliest_snapshot_at=first.account_as_of,
        latest_snapshot_at=last.account_as_of,
        mapping_version="synthetic",
        supported_kinds=(AccountTransactionKind.TRANSFER, AccountTransactionKind.OTHER),
        unavailable_kinds=(),
        status=AccountActivityCoverageStatus.COMPLETE,
        gap_codes=(),
        fetched_at=last.fetched_at,
    )


def _daily(s):
    return DailyEquitySnapshot(
        daily_equity_snapshot_id="daily_" + s.snapshot_id,
        account_ref=s.account_ref,
        currency=s.base_currency,
        valuation_at=s.account_as_of,
        market_session_date=s.account_as_of.date(),
        equity_value=s.net_assets,
        source_snapshot_id=s.snapshot_id,
        source_snapshot_as_of=s.account_as_of,
        source_fetched_at=s.fetched_at,
        valuation_basis="BROKER_NET_ASSETS",
        coverage_status=DailyEquityCoverageStatus.PARTIAL,
        quality_status=DailyEquityCoverageStatus.PARTIAL,
        materialized_at=s.fetched_at,
        warning_codes=("RETROSPECTIVE_ENTRY", "PRICE_TIME_IS_FETCH_TIME"),
        journal_activation_at=None,
        net_external_cash_flow_since_previous=Decimal("999"),
    )


def _evidence(snapshots, receipts, *, start, end, daily=None, activities=()):
    return build_return_series(
        PerformanceCalculator(),
        snapshots=snapshots,
        receipts=receipts,
        activities=activities,
        daily=tuple(_daily(s) for s in snapshots) if daily is None else daily,
        cycles=(),
        start=start,
        end=end,
        now=end + timedelta(days=3),
    )


def test_native_returns_keep_one_covered_interval_separate_from_ytd_and_other_accounts():
    first = _snapshot("a1", 1, "100", degraded=True, warning_codes=("PRICE_TIME_IS_FETCH_TIME",))
    middle = _snapshot("a2", 11, "110")
    last = _snapshot("a3", 21, "105")
    other = replace(first, snapshot_id="b1", provider=VendorId.MOOMOO)
    other_last = replace(last, snapshot_id="b2", provider=VendorId.MOOMOO)
    sources = (first, middle, last, other, other_last)
    receipts = (_receipt("r1", first, middle), _receipt("r2", middle, last))
    series = _evidence(sources, receipts, start=ORIGIN, end=ORIGIN + timedelta(days=30))
    scoped = {r.provider: r for r in series}
    a, b = scoped[VendorId.SCHWAB], scoped[VendorId.MOOMOO]
    assert a.twr is a.xirr is b.covered_window is None
    assert a.points[0].net_external_cash_flow_since_previous is None
    assert b.points[-1].net_external_cash_flow_since_previous is None
    proof = a.covered_window
    assert proof and proof.twr == Decimal(".05") and proof.xirr is not None
    assert (proof.opening_snapshot_id, proof.closing_snapshot_id, proof.valuation_count) == (
        "a1",
        "a3",
        3,
    )
    assert proof.coverage_receipt_ids == ("r1", "r2")
    assert proof.recorded_flow_difference_count == 2
    assert all(
        d.recorded == Decimal("999") and d.verified == 0 for d in proof.recorded_flow_differences
    )
    assert {"RETROSPECTIVE_ENTRY", "PARTIAL_DAILY_EQUITY_NAV_VERIFIED"} <= set(proof.warning_codes)
    exact = _evidence(sources, receipts, start=first.account_as_of, end=last.account_as_of)
    complete = next(r for r in exact if r.provider is VendorId.SCHWAB)
    assert complete.twr == proof.twr and complete.known_fees is None and complete.dividends is None
    assert complete.points[-1].net_external_cash_flow_since_previous == Decimal(0)


@pytest.mark.parametrize(
    "failure",
    [
        "currency",
        "net_assets",
        "source_time",
        "cutoff",
        "incomplete",
        "warning",
        "missing",
        "duplicate",
        "uncertain_snapshot",
        "account",
        "environment",
        "coverage_gap",
    ],
)
def test_observed_period_does_not_bridge_unverified_valuations_or_receipts(failure):
    first, last = _snapshot("s1", 0, "100"), _snapshot("s2", 10, "105")
    sources = (first, last)
    a, b = _daily(first), _daily(last)
    receipt = _receipt("r1", first, last)
    if failure == "currency":
        b = replace(b, currency="EUR")
    if failure == "net_assets":
        b = replace(b, equity_value=Decimal("106"))
    if failure == "source_time":
        b = replace(b, source_fetched_at=b.source_fetched_at + timedelta(microseconds=1))
    if failure == "cutoff":
        b = replace(b, materialized_at=b.materialized_at + timedelta(days=10))
    if failure == "incomplete":
        b = replace(b, quality_status=DailyEquityCoverageStatus.INCOMPLETE)
    if failure == "warning":
        b = replace(b, warning_codes=("UNKNOWN_NAV_BASIS",))
    if failure == "account":
        b = replace(b, account_ref="another")
    if failure == "environment":
        sources = (first, replace(last, environment=AccountEnvironment.MANUAL))
    if failure == "uncertain_snapshot":
        sources = (first, replace(last, degraded=True, warning_codes=()))
    if failure == "duplicate":
        sources = (*sources, replace(last, snapshot_id="second_revision"))
    if failure == "coverage_gap":
        receipt = replace(receipt, effective_end=last.account_as_of - timedelta(microseconds=1))
    rows = (a,) if failure == "missing" else (a, b)
    (series,) = _evidence(
        sources, (receipt,), daily=rows, start=first.account_as_of, end=last.account_as_of
    )
    assert series.covered_window is None and series.twr is series.xirr is None


@pytest.mark.parametrize("warning", ["SCHWAB_OPEN_ORDERS_NOT_INGESTED",
                                    "SCHWAB_UNSUPPORTED_ASSET_TYPE"])
def test_schwab_order_and_position_gaps_do_not_invalidate_observed_nav(warning):
    notes = ("ACCOUNT_AS_OF_FETCH_TIME", warning)
    first, last = _snapshot("s1", 0, "100"), _snapshot("s2", 10, "105")
    last = replace(last, degraded=True, warning_codes=notes)
    projection = replace(_daily(last), warning_codes=notes)
    (series,) = _evidence(
        (first, last), (_receipt("r1", first, last),), daily=(_daily(first), projection),
        start=first.account_as_of, end=last.account_as_of,
    )
    assert series.covered_window is not None
    assert series.covered_window.twr == Decimal(".05")
    assert warning in series.covered_window.warning_codes


def test_latest_contiguous_coverage_is_selected_by_time_and_missing_transfer_value_stays_unknown():
    a, b, c, d = (
        _snapshot(i, day, nav)
        for i, day, nav in (("a", 1, "100"), ("b", 11, "195"), ("c", 16, "200"), ("d", 21, "201"))
    )
    receipts = (_receipt("early", a, b), _receipt("recent", c, d))
    flow = replace(_transfer("foreign", 18, "5"), currency="EUR")
    values = _evidence(
        (a, b, c, d), receipts, start=ORIGIN, end=d.account_as_of, activities=(flow,)
    )
    result = next(v for v in values if v.currency == "USD")
    measured = result.covered_window
    assert measured and (measured.opening_snapshot_id, measured.closing_snapshot_id) == ("c", "d")
    assert measured.coverage_receipt_ids == ("recent",)
    assert measured.external_flow_ids == ("foreign",)
    assert [(f.provider_transaction_id, f.currency, f.cash_amount) for f in measured.transfers] == [
        ("foreign", "EUR", Decimal(5))
    ]
    assert measured.twr is measured.xirr is None
    assert "EXTERNAL_FLOW_VALUE_UNAVAILABLE" in measured.warning_codes


def test_simultaneous_fetch_time_and_transfer_cannot_prove_booking_order():
    first = _snapshot("a", 0, "100")
    last = _snapshot("b", 365, "210", warning_codes=("ACCOUNT_AS_OF_FETCH_TIME",))
    values = PerformanceCalculator().calculate_series(
        snapshots=(first, last), transactions=(_transfer("cash", 365, "100"),)
    )
    assert values.twr is values.xirr is None
    assert {"TWR_TRANSFER_ORDER_UNVERIFIED", "XIRR_TRANSFER_ORDER_UNVERIFIED"} <= set(
        values.warning_codes
    )


def test_reports_latest_transfer_free_subperiod_without_bridging_ambiguous_cash():
    points = tuple(
        _snapshot(f"s{day}", day, equity)
        for day, equity in (
            (0, "100"),
            (3, "103"),
            (6, "160"),
            (10, "200"),
            (13, "210"),
            (16, "260"),
            (19, "261"),
            (22, "270"),
            (25, "320"),
        )
    )
    activities = (
        _transfer("before-valuation", 5, "50"),
        _transfer("at-valuation", 6, "7"),
        _cash_activity("unclassified-cash", 16, AccountTransactionKind.OTHER, "50"),
        _transfer("other-account", 12, "20", account_ref="another"),
        _transfer("recent-deposit", 24, "50"),
    )
    receipts = (
        _receipt("early", points[0], points[3]),
        _receipt("middle", points[3], points[6]),
        _receipt("late", points[-2], points[-1]),
    )
    transfer_only = _evidence(
        points,
        tuple(replace(r, supported_kinds=(AccountTransactionKind.TRANSFER,)) for r in receipts),
        start=points[0].account_as_of, end=points[-1].account_as_of,
        activities=activities,
    )
    original = next(r for r in transfer_only if r.account_ref == "account_1")
    assert original.covered_window is None and original.xirr is None
    assert original.points[-1].net_external_cash_flow_since_previous is None
    assert original.points[-1].external_flow_ids == ("recent-deposit",)
    values = _evidence(
        points,
        tuple(replace(r, supported_kinds=tuple(AccountTransactionKind)) for r in receipts),
        start=points[0].account_as_of,
        end=points[-1].account_as_of,
        activities=activities,
    )
    result = next(r for r in values if r.account_ref == "account_1")
    covered = result.covered_window
    assert covered and result.twr is covered.twr is None
    assert covered.opening_snapshot_id == "s22"
    assert covered.xirr is not None
    subperiod = covered.transfer_free_return
    assert subperiod and subperiod.twr == Decimal(".05")
    assert (subperiod.opening_snapshot_id, subperiod.closing_snapshot_id) == ("s10", "s13")
    assert subperiod.valuation_count == 2
    assert subperiod.coverage_receipt_ids == ("middle",)


def test_covered_window_retains_all_transfer_references_and_bounds_display_details():
    first, last = _snapshot("one", 0, "1000"), _snapshot("two", 30, "1100")
    flows = tuple(_transfer(f"receipt-{i:02}", 15, "1") for i in reversed(range(22)))
    (result,) = _evidence(
        (first, last),
        (_receipt("history", first, last),),
        start=first.account_as_of,
        end=last.account_as_of,
        activities=flows,
    )
    assert result.covered_window
    assert result.covered_window.transfer_free_return is None
    assert len(result.covered_window.external_flow_ids) == 22
    assert (
        tuple(f.provider_transaction_id for f in result.covered_window.transfers)
        == result.covered_window.external_flow_ids[:20]
    )


def test_exact_schwab_sweep_replay_corrects_return_evidence_and_preserves_facts(tmp_path):
    from infrastructure.persistence.account_transaction_repository import (
        SqlAlchemyAccountTransactionRepository,
    )
    from infrastructure.persistence.database import create_engine_from_url
    from infrastructure.persistence.metadata import Base

    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'sweep.db'}")
    try:
        Base.metadata.create_all(engine)
        ledger = SqlAlchemyAccountTransactionRepository(engine)
        legacy = replace(
            _transfer("sweep", 8, "30"),
            source_type="JOURNAL",
            mapping_version="schwab_activity_v1",
        )
        sweep = replace(
            legacy,
            kind=AccountTransactionKind.OTHER,
            mapping_version=SCHWAB_BANK_SWEEP_MAPPING_VERSION,
        )
        external = _transfer("deposit", 3, "10")
        points = (
            _snapshot("open", 0, "100"),
            _snapshot("middle", 5, "110"),
            _snapshot("close", 10, "121"),
        )
        receipt = replace(
            _receipt("covered", points[0], points[-1]),
            supported_kinds=tuple(AccountTransactionKind),
        )

        def read():
            activities = ledger.list(providers=(), start=None, end=None, limit=None)
            (series,) = _evidence(
                points,
                (receipt,),
                start=ORIGIN,
                end=points[-1].account_as_of,
                activities=activities,
            )
            return series.covered_window

        ledger.append_many((legacy, external))
        before = read()
        assert before and before.transfer_free_return is None
        with pytest.raises(DataContractError, match="Conflicting facts"):
            ledger.append_many((replace(sweep, cash_amount=Decimal("31")),))
        assert ledger.get_many((legacy.transaction_key,)) == (legacy,)
        unseen = replace(sweep, provider_transaction_id="unseen")
        assert ledger.reclassify_saved_internal_cash((sweep, unseen), apply=False) == 1
        assert ledger.get_many((legacy.transaction_key, unseen.transaction_key)) == (legacy,)
        with pytest.raises(DataContractError, match="Conflicting facts"):
            ledger.reclassify_saved_internal_cash(
                (sweep, replace(sweep, cash_amount=Decimal("31"))), apply=True,
            )
        assert ledger.get_many((legacy.transaction_key, unseen.transaction_key)) == (legacy,)
        assert ledger.reclassify_saved_internal_cash((sweep, unseen), apply=True) == 1
        assert ledger.reclassify_saved_internal_cash((sweep, unseen), apply=True) == 0
        assert ledger.append_many((legacy, sweep)) == ()
        assert ledger.get_many((legacy.transaction_key,)) == (sweep,)
        after = read()
        assert after and after.twr is None and after.window_id != before.window_id
        assert after.external_flow_ids == ("deposit",)
        assert after.transfer_free_return and after.transfer_free_return.twr == Decimal(".1")
    finally:
        engine.dispose()


def test_daily_history_reconciles_legacy_subtotal_and_separate_native_valuations(tmp_path):
    from types import SimpleNamespace

    from application.services.daily_equity_materialization_service import (
        DailyEquityMaterializationService,
    )
    from infrastructure.persistence.account_snapshot_repository import (
        SqlAlchemyAccountSnapshotRepository,
    )
    from infrastructure.persistence.account_transaction_repository import (
        SqlAlchemyAccountTransactionRepository,
    )
    from infrastructure.persistence.daily_equity_repository import SqlAlchemyDailyEquityRepository
    from infrastructure.persistence.database import create_engine_from_url
    from infrastructure.persistence.metadata import Base

    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'daily.db'}")
    Base.metadata.create_all(engine)
    accounts = SqlAlchemyAccountSnapshotRepository(engine)
    daily = SqlAlchemyDailyEquityRepository(engine)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    clock = SimpleNamespace(now=lambda: ORIGIN + timedelta(days=40))
    service = DailyEquityMaterializationService(daily, activity_repository=ledger, clock=clock)
    first, middle, last = (
        _snapshot("older", 0, "1000"),
        _snapshot("middle", 12, "1000"),
        _snapshot("last", 30, "1210"),
    )
    for s in (first, middle, last):
        accounts.append_account(s)
        daily.append(_daily(s))
    ledger.append_many(
        (
            _transfer("deposited", 15, "100"),
            replace(_transfer("other-broker", 15, "999"), provider=VendorId.MOOMOO),
        )
    )

    def last_day():
        (row,) = service.history(
            account_refs=(last.account_ref,),
            start=last.account_as_of,
            end=last.account_as_of,
            limit=1,
        )
        return row

    unproven = last_day()
    assert unproven.recorded_external_cash_flow_since_previous == Decimal("999")
    assert unproven.net_external_cash_flow_since_previous is None
    assert unproven.cash_flow_basis == "TRANSFER_COVERAGE_INCOMPLETE"
    cash_receipt = _receipt("cash-coverage", first, last)
    ledger.append_coverage((replace(
        cash_receipt, receipt_id="transfer-only",
        supported_kinds=(AccountTransactionKind.TRANSFER,),
    ),))
    assert last_day().cash_flow_basis == "TRANSFER_COVERAGE_INCOMPLETE"
    assert last_day().net_external_cash_flow_since_previous is None
    ledger.append_coverage((cash_receipt,))
    opening, zero, deposit = service.history()
    assert opening.net_external_cash_flow_since_previous is None
    assert opening.cash_flow_basis == "PRIOR_VALUATION_UNAVAILABLE"
    assert zero.net_external_cash_flow_since_previous == Decimal(0) and zero.external_flow_ids == ()
    assert deposit == last_day()
    assert deposit.previous_source_snapshot_id == middle.snapshot_id
    assert deposit.net_external_cash_flow_since_previous == Decimal(100)
    assert deposit.cash_flow_basis == "VERIFIED_TRANSFER_LEDGER"
    assert deposit.transfer_coverage_receipt_ids == ("cash-coverage",)
    assert deposit.external_flow_ids == ("deposited",)
    assert "RECORDED_EXTERNAL_FLOW_DIFFERS_FROM_LEDGER" in deposit.warning_codes
    assert daily.get("daily_last") == _daily(last)

    written = service.materialize(snapshots=(last,), mode="PERSIST")
    assert written.algorithm_version == "daily_equity_v2" and written.inserted_count == 1
    assert service.materialize(snapshots=(last,), mode="PERSIST").duplicate_count == 1
    assert len(daily.list()) == 3
    assert (
        daily.get_by_source_snapshot(source_snapshot_id="last").algorithm_version
        == "daily_equity_v2"
    )
    assert daily.get_by_source_snapshot(
        source_snapshot_id="last", algorithm_version="daily_equity_v1"
    ) == _daily(last)
    current = last_day()
    assert current.net_external_cash_flow_since_previous == Decimal(100)
    assert current.recorded_external_cash_flow_since_previous is None
    ledger.append_many((_transfer("foreign-cash", 20, "17", currency="EUR"),))
    incomplete = last_day()
    assert incomplete.cash_flow_basis == "NATIVE_TRANSFER_VALUE_UNAVAILABLE"
    assert incomplete.net_external_cash_flow_since_previous is None
    assert incomplete.external_flow_ids == ("deposited", "foreign-cash")
    ledger.append_many((replace(_transfer("in-kind", 25, "0"), quantity=Decimal(2)),))
    in_kind = last_day()
    assert in_kind.net_external_cash_flow_since_previous is None
    assert in_kind.cash_flow_basis == "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"
    assert in_kind.external_flow_ids == ("deposited", "foreign-cash")
    ledger.append_many((_cash_activity("unknown-cash", 25, AccountTransactionKind.OTHER, "17"),))
    ambiguous = last_day()
    assert ambiguous.net_external_cash_flow_since_previous is None
    assert ambiguous.cash_flow_basis == "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"
    from unittest.mock import patch

    with patch.object(
        ledger, "list_coverage", side_effect=RuntimeError("synthetic offline ledger")
    ):
        recovered = last_day()
    assert (
        recovered.equity_value == Decimal("1210")
        and recovered.net_external_cash_flow_since_previous is None
    )
    assert recovered.cash_flow_basis == "RECONCILIATION_UNAVAILABLE"

    ledger.append_many((
        _transfer("z-at-middle", 12, "3"), _transfer("a-at-middle", 12, "-1"),
        _transfer("at-opening", 0, "99"), _transfer("at-closing", 30, "9"),
    ))
    _, middle_day, closing_day = service.history()
    assert middle_day.external_flow_ids == ("a-at-middle", "z-at-middle")
    assert middle_day.net_external_cash_flow_since_previous == Decimal("2")
    assert closing_day.external_flow_ids == ("deposited", "foreign-cash", "at-closing")
    assert closing_day.net_external_cash_flow_since_previous is None

    engine.dispose()

@pytest.mark.parametrize(("amounts", "count"), [
    (("-1", "1.0000000000000000000000001e25", "-1e25"), 2),  # roots near 0 and 1e25
    (("-100", "201.001", "-101.003"), 2),  # close roots within one legacy scan interval
    (("-1", "1", "-1"), 0),
    (("-1", "1", "-1", "1"), 1),  # (1 - x)(1 + x²) has one real root
    (("-1", "2", "-1"), None),  # tangency: no numerically proven crossing
])
def test_xirr_monotone_intervals_and_unresolved_extrema(amounts, count):
    roots = PerformanceCalculator._find_xirr_roots(tuple(
        (float(i), Decimal(value)) for i, value in enumerate(amounts)
    ))
    assert (None if roots is None else len(roots)) == count

def test_transfer_comparison_preserves_ambiguous_single_sided_and_fee_differences():
    from application.services.performance_series_evidence import _transfer_comparisons

    rows = [_transfer("out", 1, "-100"), _transfer("fee-net", 1, "-99"),
            _transfer("unpaired", 1, "14"),
            _transfer("in1", 2, "100", account_ref="other"),
            _transfer("in2", 2, "100", account_ref="other"),
            _transfer("late", 9, "100", account_ref="other")]
    hints = _transfer_comparisons(rows, {(VendorId.SCHWAB, "account_1"): "first",
                                         (VendorId.SCHWAB, "other"): "second"})
    assert hints["first", "out"]["candidate_count"] == 2
    assert [r["provider_transaction_id"] for r in hints["first", "out"]["candidates"]] == [
        "in1", "in2",
    ]
    for key in (("first", "unpaired"), ("first", "fee-net"), ("second", "late")):
        assert hints[key] == {"candidate_count": 0, "candidates": []}

def test_reconcile_native_window_against_an_independent_two_year_equation():
    result = PerformanceCalculator().calculate_series(
        snapshots=(_snapshot("open", 0, "100"), _snapshot("mid", 365, "120"),
                   _snapshot("close", 730, "130")),
        transactions=(_transfer("a", 365, "10"), _transfer("b", 365, "5"),
                      _transfer("closing", 730, "4")),
    )
    assert [p.external_flow_ids for p in result.points[1:]] == [("a", "b"), ("closing",)]
    assert [p.net_external_cash_flow_since_previous for p in result.points[1:]] == [15, 4]
    assert result.twr == (Decimal(120 - 15) / 100) * (Decimal(130 - 4) / 120) - 1
    # Set terminal value minus closing deposit equal to the compounded investor inputs.
    expected = ((Decimal(15**2 + 4 * 100 * 126).sqrt() - 15) / 200) - 1
    assert result.xirr is not None and abs(result.xirr - expected) < Decimal("1e-11")
