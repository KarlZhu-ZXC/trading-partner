from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from application.dto.performance_attribution import AccountPerformanceDTO
from application.services.performance_attribution_calculator import (
    PerformanceAttributionCalculator,
)
from domain.attribution.enums import AttributionStatus, CostBasisMethod
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountPositionSide,
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import AccountPosition, AccountSnapshot, AccountTransaction

NOW = datetime(2026, 8, 1, 20, tzinfo=UTC)
START = NOW - timedelta(days=10)


def _trade(
    event_id: str,
    *,
    side: AccountTransactionSide,
    quantity: str,
    price: str,
    fees: str | None,
    occurred_at: datetime,
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=event_id,
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.TRADE,
        side=side,
        quantity=Decimal(quantity),
        price=Decimal(price),
        fees=Decimal(fees) if fees is not None else None,
        currency="USD",
        occurred_at=occurred_at,
        source_type="TRADE",
        mapping_version="test_v1",
    )


def _snapshot(
    *,
    side: AccountPositionSide,
    quantity: str,
    market_price: str | None,
    market_value: str | None = None,
) -> AccountSnapshot:
    return AccountSnapshot(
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
                side=side,
                quantity=Decimal(quantity),
                sellable_quantity=None,
                average_cost=Decimal("100"),
                diluted_cost=None,
                market_price=Decimal(market_price) if market_price is not None else None,
                market_price_at=NOW if market_price is not None else None,
                market_value=Decimal(market_value) if market_value is not None else None,
                unrealized_pnl=Decimal("123"),
                realized_pnl=None,
                currency="USD",
            ),
        ),
        open_orders=(),
        degraded=False,
        warning_codes=(),
    )


def test_fifo_long_realized_net_and_unrealized_are_auditable() -> None:
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        currency="USD",
        transactions=(
            _trade(
                "buy_1",
                side=AccountTransactionSide.BUY,
                quantity="10",
                price="100",
                fees="10",
                occurred_at=START - timedelta(days=1),
            ),
            _trade(
                "sell_1",
                side=AccountTransactionSide.SELL,
                quantity="4",
                price="120",
                fees="4",
                occurred_at=START + timedelta(days=1),
            ),
        ),
        snapshot=_snapshot(side=AccountPositionSide.LONG, quantity="6", market_price="130"),
        start=START,
        end=NOW,
        method=CostBasisMethod.FIFO,
        opening_history_verified=True,
    )

    instrument = result.instruments[0]
    assert result.status is AttributionStatus.COMPLETE
    assert instrument.realized_pnl_before_fees == Decimal("80")
    assert instrument.realized_pnl_after_fees == Decimal("72")
    assert instrument.unrealized_pnl_before_fees == Decimal("180")
    assert instrument.open_cost_basis == Decimal("600")
    assert instrument.activity_ids == ("sell_1",)


def test_fifo_short_cover_and_missing_fees_remain_explicit() -> None:
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        currency="USD",
        transactions=(
            _trade(
                "short_1",
                side=AccountTransactionSide.SELL,
                quantity="5",
                price="100",
                fees="5",
                occurred_at=START - timedelta(days=1),
            ),
            _trade(
                "cover_1",
                side=AccountTransactionSide.BUY,
                quantity="2",
                price="80",
                fees=None,
                occurred_at=START + timedelta(days=1),
            ),
        ),
        snapshot=_snapshot(side=AccountPositionSide.SHORT, quantity="3", market_price="90"),
        start=START,
        end=NOW,
        method=CostBasisMethod.FIFO,
        opening_history_verified=True,
    )

    instrument = result.instruments[0]
    assert result.status is AttributionStatus.INCOMPLETE
    assert instrument.ending_quantity == Decimal("-3")
    assert instrument.realized_pnl_before_fees == Decimal("40")
    assert instrument.realized_pnl_after_fees is None
    assert instrument.unrealized_pnl_before_fees == Decimal("30")
    assert "TRANSACTION_FEES_UNAVAILABLE" in instrument.warning_codes


def test_broker_reported_basis_never_relabels_position_pnl_as_period_realized() -> None:
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        currency="USD",
        transactions=(),
        snapshot=_snapshot(side=AccountPositionSide.LONG, quantity="6", market_price="130"),
        start=START,
        end=NOW,
        method=CostBasisMethod.BROKER_REPORTED,
        opening_history_verified=False,
    )

    instrument = result.instruments[0]
    assert instrument.realized_pnl_before_fees is None
    assert instrument.broker_reported_unrealized_pnl == Decimal("123")
    assert "BROKER_REPORTED_REALIZED_PERIOD_UNVERIFIED" in instrument.warning_codes


def test_fifo_uses_timestamped_snapshot_market_value_when_unit_price_is_absent() -> None:
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        currency="USD",
        transactions=(
            _trade(
                "buy_1",
                side=AccountTransactionSide.BUY,
                quantity="10",
                price="100",
                fees="0",
                occurred_at=START - timedelta(days=1),
            ),
        ),
        snapshot=_snapshot(
            side=AccountPositionSide.LONG,
            quantity="10",
            market_price=None,
            market_value="1300",
        ),
        start=START,
        end=NOW,
        method=CostBasisMethod.FIFO,
        opening_history_verified=True,
    )

    instrument = result.instruments[0]
    assert instrument.unrealized_pnl_before_fees == Decimal("300")
    assert instrument.net_trading_pnl == Decimal("300")
    assert "TIMESTAMPED_VALUATION_UNAVAILABLE" not in instrument.warning_codes


@pytest.mark.parametrize("replacement_id", ["import_1", "sell_1"])
def test_fifo_checkpoint_preserves_later_sales_and_covers_older_corporate_action(
    replacement_id: str,
) -> None:
    checkpoint_at = START - timedelta(days=1)
    corporate_action = AccountTransaction(
        provider_transaction_id="transfer_1",
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.CORPORATE_ACTION,
        side=None,
        quantity=Decimal("10"),
        price=Decimal(0),
        fees=Decimal(0),
        cash_amount=Decimal(0),
        currency="USD",
        occurred_at=START - timedelta(days=2),
        source_type="RECEIVE_AND_DELIVER",
        mapping_version="test_v1",
    )
    imported_position = _trade(
        "import_1",
        side=AccountTransactionSide.BUY,
        quantity="10",
        price="50",
        fees="0",
        occurred_at=checkpoint_at,
    )
    checkpoint = PositionBasisCheckpoint(
        checkpoint_id="basis_1",
        provider=VendorId.SCHWAB,
        account_ref="account_1",
        instrument_id="equity:US:NVDA",
        currency="USD",
        effective_at=checkpoint_at,
        quantity=Decimal("10"),
        total_cost_basis=Decimal("900"),
        source_type="BROKER_POSITION_IMPORT",
        source_ref="test_import",
        replaces_activity_id=replacement_id,
    )

    result = PerformanceAttributionCalculator((checkpoint,)).calculate_account(
        account_ref="account_1",
        provider=VendorId.SCHWAB,
        currency="USD",
        transactions=(
            corporate_action,
            replace(imported_position, occurred_at=checkpoint_at - timedelta(seconds=1))
            if replacement_id == "sell_1" else imported_position,
            _trade(
                "sell_1",
                side=AccountTransactionSide.SELL,
                quantity="4",
                price="120",
                fees="4",
                occurred_at=START + timedelta(days=1),
            ),
        ),
        snapshot=_snapshot(side=AccountPositionSide.LONG, quantity="6", market_price="130"),
        start=START,
        end=NOW,
        method=CostBasisMethod.FIFO,
        opening_history_verified=True,
    )

    instrument = result.instruments[0]
    assert instrument.ending_quantity == Decimal("6")
    assert instrument.open_cost_basis == Decimal("540")
    assert instrument.realized_pnl_before_fees == Decimal("120")
    assert instrument.realized_pnl_after_fees == Decimal("116")
    assert instrument.unrealized_pnl_before_fees == Decimal("240")
    assert instrument.basis_checkpoint_ids == ("basis_1",)
    assert instrument.activity_ids == ("sell_1",)
    assert "ENDING_POSITION_MISMATCH" not in instrument.warning_codes
    assert "CORPORATE_ACTION_LOT_EFFECT_UNSUPPORTED" not in result.warning_codes


@pytest.mark.parametrize("method", list(CostBasisMethod))
def test_unpriced_dividend_withholds_total_without_erasing_verified_trading_pnl(method):
    buy = _trade(
        "buy", side=AccountTransactionSide.BUY, quantity="1", price="100", fees="0",
        occurred_at=START,
    )
    dividend = replace(
        buy, provider_transaction_id="div", kind=AccountTransactionKind.DIVIDEND,
        side=None, quantity=None, price=None, occurred_at=NOW, cash_amount=None,
    )
    saved = _snapshot(side=AccountPositionSide.LONG, quantity="1", market_price="115")
    saved = replace(saved, positions=(replace(saved.positions[0], realized_pnl=Decimal(0)),))
    account = PerformanceAttributionCalculator().calculate_account(
        account_ref=buy.account_ref, provider=buy.provider, currency="USD",
        transactions=(buy, dividend), snapshot=saved, start=START, end=NOW,
        method=method, opening_history_verified=True,
    )
    item = account.instruments[0]
    assert item.net_trading_pnl is not None
    assert item.dividend_income is None and item.total_pnl is None
    assert "DIVIDEND_ACTIVITY_AMOUNT_UNAVAILABLE" in account.warning_codes
    wire = AccountPerformanceDTO.from_domain(account).model_dump(mode="json")
    assert wire["dividends"] is None and wire["interest"] == "0"


def test_future_price_cannot_be_recovered_from_the_same_snapshots_market_value():
    buy = _trade(
        "buy", side=AccountTransactionSide.BUY, quantity="1", price="100", fees="0",
        occurred_at=START,
    )
    saved = _snapshot(
        side=AccountPositionSide.LONG, quantity="1", market_price="115", market_value="115",
    )
    future = replace(saved.positions[0], market_price_at=NOW + timedelta(microseconds=1))
    account = PerformanceAttributionCalculator().calculate_account(
        account_ref=buy.account_ref, provider=buy.provider, currency="USD",
        transactions=(buy,), snapshot=replace(saved, positions=(future,)), start=START, end=NOW,
        method=CostBasisMethod.FIFO, opening_history_verified=True,
    )
    assert account.unrealized_pnl_before_fees is None
    assert "TIMESTAMPED_VALUATION_UNAVAILABLE" in account.warning_codes


@pytest.mark.parametrize("method", list(CostBasisMethod))
def test_cash_charges_count_once_and_unknown_interest_remains_unknown(method):
    fee = replace(
        _trade("fee", side=AccountTransactionSide.BUY, quantity="1", price="1",
               fees="2", occurred_at=START),
        kind=AccountTransactionKind.FEE, side=None, quantity=None, price=None,
        cash_amount=Decimal("-2"),
    )
    interest = replace(
        fee, provider_transaction_id="interest", kind=AccountTransactionKind.INTEREST,
        cash_amount=None, fees=None,
    )
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref=fee.account_ref, provider=fee.provider, currency="USD",
        transactions=(fee, interest), snapshot=None, start=START, end=NOW,
        method=method, opening_history_verified=True,
    )
    assert result.known_fees == 2 and result.fees_complete
    assert result.interest is None and result.dividends == 0
    assert "INTEREST_ACTIVITY_AMOUNT_UNAVAILABLE" in result.warning_codes


def test_unpriced_lot_keeps_units_and_only_suppresses_dependent_metrics():
    buy = replace(_trade(
        "unpriced", side=AccountTransactionSide.BUY, quantity="2", price="1", fees="0",
        occurred_at=START,
    ), price=None)
    sale = replace(buy, provider_transaction_id="reduce", side=AccountTransactionSide.SELL,
                   quantity=Decimal(1), price=Decimal("112"), occurred_at=START + timedelta(days=1))
    next_buy = replace(buy, provider_transaction_id="known", quantity=Decimal(1),
                       price=Decimal("90"), occurred_at=START + timedelta(days=2))

    def inspect(*records):
        report = PerformanceAttributionCalculator().calculate_account(
            account_ref=buy.account_ref, provider=buy.provider, currency=buy.currency,
            transactions=records, snapshot=None, start=START, end=NOW,
            method=CostBasisMethod.FIFO, opening_history_verified=True,
        )
        return AccountPerformanceDTO.from_domain(report).instruments[0]

    opened = inspect(buy)
    assert opened.ending_quantity == 2 and opened.open_cost_basis is None
    assert opened.net_trading_pnl is None
    partial = inspect(buy, sale)
    assert partial.ending_quantity == partial.matched_quantity == 1
    assert partial.realized_pnl_before_fees is partial.realized_pnl_after_fees is None
    assert partial.fees_complete and "TRANSACTION_FEES_UNAVAILABLE" not in partial.warning_codes
    closed = inspect(buy, replace(sale, quantity=Decimal(2)))
    assert closed.ending_quantity == closed.open_cost_basis == 0
    assert closed.total_pnl is None
    reopened = inspect(buy, replace(sale, quantity=Decimal(2)), next_buy)
    assert reopened.ending_quantity == 1 and reopened.open_cost_basis == 90
    assert reopened.realized_pnl_before_fees is None
    unpriced_exit = inspect(replace(buy, price=Decimal(50)), replace(sale, price=None))
    assert unpriced_exit.ending_quantity == 1 and unpriced_exit.open_cost_basis == 50
    assert unpriced_exit.realized_pnl_before_fees is None


@pytest.mark.parametrize("average", [None, Decimal(0), Decimal("2.50")])
def test_reported_basis_distinguishes_unknown_from_zero(average):
    book = _snapshot(side=AccountPositionSide.LONG, quantity="3", market_price="5")
    position = replace(book.positions[0], average_cost=average)
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref=book.account_ref, provider=book.provider, currency="USD", transactions=(),
        snapshot=replace(book, positions=(position,)), start=START, end=NOW,
        method=CostBasisMethod.BROKER_REPORTED, opening_history_verified=False,
    )
    item = AccountPerformanceDTO.from_domain(result).instruments[0]
    assert item.open_cost_basis == (average * 3 if average is not None else None)
    assert ("OPEN_COST_BASIS_UNAVAILABLE" in item.warning_codes) == (average is None)


def test_complete_fifo_exit_charges_the_same_whole_fee_as_the_cycle():
    from application.services.trade_cycle_calculator import TradeCycleCalculator
    from domain.portfolio.enums import AccountActivityCoverageStatus

    buy = _trade("open", side=AccountTransactionSide.BUY, quantity="3", price="100",
                 fees="0.04", occurred_at=START)
    trades = (buy, *(
        replace(buy, provider_transaction_id=f"sale-{i}", quantity=Decimal(1),
                side=AccountTransactionSide.SELL, fees=Decimal(0),
                occurred_at=START + timedelta(minutes=i + 1))
        for i in range(3)
    ))
    cycle, = TradeCycleCalculator().calculate(
        transactions=trades, as_of=NOW, coverage_status=AccountActivityCoverageStatus.COMPLETE,
    ).cycles
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref=buy.account_ref, provider=buy.provider, currency="USD", transactions=trades,
        snapshot=None, start=START, end=NOW, method=CostBasisMethod.FIFO,
        opening_history_verified=True,
    )
    assert result.realized_pnl_after_fees == cycle.net_realized_pnl == Decimal("-0.04")


def test_historical_projection_ignores_late_observations_and_unrelated_accounts():
    saved = _snapshot(side=AccountPositionSide.LONG, quantity="1", market_price="5")
    future = NOW + timedelta(microseconds=1)
    calc = PerformanceAttributionCalculator()
    result = calc.calculate(
        transactions=(), snapshots=(saved, replace(saved, fetched_at=future)), coverage=(),
        start=START, end=NOW, observed_by=NOW, method=CostBasisMethod.BROKER_REPORTED,
    )
    assert result.accounts[0].snapshot_id == saved.snapshot_id
    for other in (replace(saved, account_ref="another"), replace(saved, account_as_of=future,
                                                                 fetched_at=future)):
        account = calc.calculate_account(
            account_ref=saved.account_ref, provider=saved.provider, currency="USD",
            transactions=(), snapshot=other, start=START, end=NOW,
            method=CostBasisMethod.BROKER_REPORTED, opening_history_verified=False,
        )
        assert account.snapshot_id is None and not account.instruments


@pytest.mark.parametrize("side", [AccountPositionSide.LONG, AccountPositionSide.SHORT])
def test_fifo_preserves_small_price_difference_before_extending_by_quantity(side):
    long = side is AccountPositionSide.LONG
    price = "1234567890.123456789012345678"
    mark = "1234567890.123456789012345679"
    qty = "112"
    trade = _trade(
        "precision", side=AccountTransactionSide.BUY if long else AccountTransactionSide.SELL,
        quantity=qty, price=price, fees="0", occurred_at=START,
    )
    result = PerformanceAttributionCalculator().calculate_account(
        account_ref=trade.account_ref, provider=trade.provider, currency="USD",
        transactions=(trade,), snapshot=_snapshot(side=side, quantity=qty, market_price=mark),
        start=START, end=NOW, method=CostBasisMethod.FIFO, opening_history_verified=True,
    )
    assert result.unrealized_pnl_before_fees == Decimal("112e-18") * (1 if long else -1)
