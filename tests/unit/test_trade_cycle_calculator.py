from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from application.services.performance_calculator import PerformanceCalculator
from application.services.trade_cycle_calculator import TradeCycleCalculator
from domain.attribution.models import PositionBasisCheckpoint
from domain.behavior.calculator import BehaviorSummaryCalculator
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleQuality,
    TradeCycleStatus,
)
from domain.portfolio.models import AccountTransaction

T0 = datetime(2026, 8, 1, 14, tzinfo=UTC)


def _trade(
    identity: str,
    side: AccountTransactionSide,
    quantity: str,
    price: str | None,
    fees: str | None,
    *,
    day: int,
    account: str = "account_a",
    instrument: str = "equity:US:ABC",
    currency: str = "USD",
) -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=identity,
        account_ref=account,
        provider=VendorId.SCHWAB,
        instrument_id=instrument,
        kind=AccountTransactionKind.TRADE,
        side=side,
        quantity=Decimal(quantity),
        price=Decimal(price) if price is not None else None,
        fees=Decimal(fees) if fees is not None else None,
        currency=currency,
        occurred_at=T0 + timedelta(days=day),
    )


def _calculate(*items: AccountTransaction):
    return TradeCycleCalculator().calculate(
        transactions=tuple(items),
        as_of=T0 + timedelta(days=30),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )


def test_groups_scale_in_reduce_close_and_reentry_with_fifo_pnl() -> None:
    values = (
        _trade("sell-close", AccountTransactionSide.SELL, "7", "130", ".7", day=4),
        _trade("buy-open", AccountTransactionSide.BUY, "10", "100", "1", day=1),
        _trade("sell-reduce", AccountTransactionSide.SELL, "8", "120", ".8", day=3),
        _trade("buy-add", AccountTransactionSide.BUY, "5", "110", ".5", day=2),
        _trade("buy-reentry", AccountTransactionSide.BUY, "2", "140", ".2", day=5),
        _trade("sell-reentry", AccountTransactionSide.SELL, "2", "150", ".2", day=6),
    )

    result = _calculate(*values)

    assert len(result.cycles) == 2
    newest, first = result.cycles
    assert first.status is TradeCycleStatus.CLOSED
    assert first.classification is TradeCycleClassification.UNCLASSIFIED
    assert first.activity_ids == ("buy-open", "buy-add", "sell-reduce", "sell-close")
    assert first.opening_count == 1
    assert first.add_count == 1
    assert first.reduce_count == 2
    assert first.current_average_cost is None
    assert first.ending_quantity == 0
    assert first.gross_realized_pnl == Decimal("320")
    assert first.net_realized_pnl == Decimal("317.0")
    assert first.maximum_deployed_capital == Decimal("1550")
    assert newest.reentry_of_cycle_id == first.cycle_id
    assert newest.gross_realized_pnl == Decimal("20")
    assert newest.net_realized_pnl == Decimal("19.6")
    assert result.status is TradeCycleQuality.COMPLETE


def test_behavior_return_payoff_uses_peak_held_cost_after_partial_sale_and_rebuy() -> None:
    projection = _calculate(
        _trade("win-open", AccountTransactionSide.BUY, "10", "100", "1", day=1),
        _trade("win-reduce", AccountTransactionSide.SELL, "5", "120", "1", day=2),
        _trade("win-rebuy", AccountTransactionSide.BUY, "5", "100", "1", day=3),
        _trade("win-close", AccountTransactionSide.SELL, "10", "120", "1", day=4),
        _trade("loss-open", AccountTransactionSide.BUY, "10", "200", "1", day=5),
        _trade("loss-close", AccountTransactionSide.SELL, "10", "190", "1", day=6),
    )
    loss, win = projection.cycles
    assert win.maximum_deployed_capital == Decimal("1000")  # Total purchases were 1500.
    assert win.net_realized_pnl == Decimal("296")  # Includes all four trade fees.
    assert loss.maximum_deployed_capital == Decimal("2000")
    assert loss.net_realized_pnl == Decimal("-102")

    summary = BehaviorSummaryCalculator().calculate(projection.cycles, ())

    assert summary.avg_win_return.value == Decimal("0.296")
    assert summary.avg_loss_return.value == Decimal("-0.051")
    assert summary.return_payoff_ratio.value == Decimal("0.296") / Decimal("0.051")
    assert summary.payoff_ratio.value == Decimal("296") / Decimal("102")


def test_keeps_open_cycles_separate_by_account_and_currency() -> None:
    result = _calculate(
        _trade("usd-a", AccountTransactionSide.BUY, "3", "10", "0", day=1),
        _trade(
            "usd-b",
            AccountTransactionSide.BUY,
            "4",
            "11",
            "0",
            day=2,
            account="account_b",
        ),
        _trade(
            "cad-a",
            AccountTransactionSide.BUY,
            "5",
            "12",
            "0",
            day=3,
            currency="CAD",
        ),
    )

    assert len(result.cycles) == 3
    assert all(item.status is TradeCycleStatus.OPEN for item in result.cycles)
    assert {(item.account_ref, item.currency) for item in result.cycles} == {
        ("account_a", "USD"),
        ("account_b", "USD"),
        ("account_a", "CAD"),
    }


def test_missing_fee_preserves_gross_but_hides_net() -> None:
    result = _calculate(
        _trade("buy", AccountTransactionSide.BUY, "2", "100", None, day=1),
        _trade("sell", AccountTransactionSide.SELL, "2", "110", "0", day=2),
    )

    cycle = result.cycles[0]
    assert cycle.status is TradeCycleStatus.CLOSED
    assert cycle.gross_realized_pnl == Decimal("20")
    assert cycle.net_realized_pnl is None
    assert cycle.quality is TradeCycleQuality.INCOMPLETE
    assert "TRANSACTION_FEES_UNAVAILABLE" in cycle.warning_codes


def test_closed_cycle_deducts_whole_fees_after_partial_sales() -> None:
    projection = _calculate(
        _trade("open", AccountTransactionSide.BUY, "3", "10", "0.04", day=1),
        _trade("reduce", AccountTransactionSide.SELL, "1", "10.02", "0.02", day=2),
        _trade("close", AccountTransactionSide.SELL, "2", "10.02", "0", day=3),
    )

    (cycle,) = projection.cycles
    assert cycle.gross_realized_pnl == Decimal("0.06")
    assert cycle.net_realized_pnl == 0
    summary = BehaviorSummaryCalculator().calculate(projection.cycles, ())
    assert summary.flat.numerator == 1
    assert summary.win_rate.numerator == 0


def test_same_account_reference_keeps_provider_lots_and_reentry_separate() -> None:
    schwab = (
        _trade("open", AccountTransactionSide.BUY, "2", "100", "0", day=1),
        _trade("close", AccountTransactionSide.SELL, "2", "110", "0", day=3),
        _trade("reentry", AccountTransactionSide.BUY, "1", "120", "0", day=5),
    )
    moomoo = tuple(replace(item, provider=VendorId.MOOMOO) for item in (
        _trade("open", AccountTransactionSide.BUY, "3", "50", "0", day=2),
        _trade("close", AccountTransactionSide.SELL, "3", "70", "0", day=4),
    ))
    combined = _calculate(*schwab, *moomoo)
    separate = (*_calculate(*schwab).cycles, *_calculate(*moomoo).cycles)

    assert {cycle.cycle_id: cycle for cycle in combined.cycles} == {
        cycle.cycle_id: cycle for cycle in separate
    }
    assert len(combined.cycles) == 3


def test_basis_checkpoint_replacement_is_scoped_to_provider_and_account() -> None:
    checkpoint = PositionBasisCheckpoint(
        checkpoint_id="basis_scoped",
        provider=VendorId.SCHWAB,
        account_ref="account_a",
        instrument_id="equity:US:ABC",
        currency="USD",
        effective_at=T0 + timedelta(days=2),
        quantity=Decimal("10"),
        total_cost_basis=Decimal("900"),
        source_type="BROKER_POSITION_IMPORT",
        source_ref="synthetic_import",
        replaces_activity_id="import",
    )
    imported = _trade("import", AccountTransactionSide.BUY, "10", "50", "0", day=2)
    others = (
        replace(imported, provider=VendorId.MOOMOO),
        replace(imported, account_ref="account_b"),
    )
    calculator = TradeCycleCalculator((checkpoint,))
    result = calculator.calculate(
        transactions=(
            _trade("open", AccountTransactionSide.BUY, "1", "100", "0", day=1),
            imported, *others,
        ),
        as_of=T0 + timedelta(days=30),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    by_account = {(cycle.provider, cycle.account_ref): cycle for cycle in result.cycles}
    assert len(by_account) == 3
    assert by_account[VendorId.SCHWAB, "account_a"].current_average_cost == Decimal("90")
    for item in others:
        cycle = by_account[item.provider, item.account_ref]
        assert cycle.activity_ids == ("import",)
        assert cycle.current_average_cost == Decimal("50")


def test_checkpoint_without_a_fill_preserves_other_cycles_until_first_real_trade() -> None:
    imported = _trade("import", AccountTransactionSide.BUY, "10", "50", "0", day=1)
    checkpoint = PositionBasisCheckpoint(
        checkpoint_id="basis_import",
        provider=imported.provider,
        account_ref=imported.account_ref,
        instrument_id="equity:US:ABC",
        currency=imported.currency,
        effective_at=imported.occurred_at,
        quantity=Decimal("10"),
        total_cost_basis=Decimal("900"),
        source_type="BROKER_POSITION_IMPORT",
        source_ref="synthetic_import",
        replaces_activity_id=imported.provider_transaction_id,
    )
    calculator = TradeCycleCalculator((checkpoint,))
    other = _trade(
        "other", AccountTransactionSide.BUY, "1", "50", "0", day=1, instrument="equity:US:XYZ",
    )
    initial = calculator.calculate(
        transactions=(imported, other),
        as_of=imported.occurred_at,
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    assert [cycle.activity_ids for cycle in initial.cycles] == [("other",)]
    assert "BASIS_CHECKPOINT_OPENING_DATE_UNAVAILABLE" in initial.warning_codes

    reduce = _trade("reduce", AccountTransactionSide.SELL, "2", "100", "0", day=2)
    later = calculator.calculate(
        transactions=(imported, reduce),
        as_of=reduce.occurred_at,
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    (cycle,) = later.cycles
    assert cycle.activity_ids == ("reduce",)
    assert cycle.basis_checkpoint_ids == ("basis_import",)
    assert cycle.ending_quantity == 8
    assert cycle.current_average_cost == 90
    assert cycle.net_realized_pnl is None


def test_missing_price_and_oversell_fail_closed_without_short_cycle() -> None:
    missing = _calculate(
        _trade("buy-no-price", AccountTransactionSide.BUY, "2", None, "0", day=1),
        _trade("sell", AccountTransactionSide.SELL, "2", "110", "0", day=2),
    ).cycles[0]
    assert missing.status is TradeCycleStatus.UNRESOLVED
    assert missing.gross_realized_pnl is None
    assert "TRADE_PRICE_UNAVAILABLE" in missing.warning_codes

    oversold = _calculate(
        _trade("buy", AccountTransactionSide.BUY, "2", "100", "0", day=1),
        _trade("sell-too-much", AccountTransactionSide.SELL, "3", "110", "0", day=2),
    ).cycles[0]
    assert oversold.status is TradeCycleStatus.UNRESOLVED
    assert oversold.ending_quantity == 0
    assert oversold.gross_realized_pnl is None
    assert oversold.net_realized_pnl is None
    assert "OVERSELL_SHORT_UNSUPPORTED" in oversold.warning_codes


def test_sell_without_open_and_non_trade_activity_are_not_fabricated() -> None:
    dividend = AccountTransaction(
        provider_transaction_id="dividend",
        account_ref="account_a",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:ABC",
        kind=AccountTransactionKind.DIVIDEND,
        side=None,
        quantity=None,
        price=None,
        fees=None,
        currency="USD",
        occurred_at=T0,
        cash_amount=Decimal("5"),
    )
    result = _calculate(
        dividend,
        _trade("orphan-sell", AccountTransactionSide.SELL, "1", "100", "0", day=1),
    )

    assert len(result.cycles) == 1
    assert result.cycles[0].activity_ids == ("orphan-sell",)
    assert result.cycles[0].status is TradeCycleStatus.UNRESOLVED
    assert result.cycles[0].gross_realized_pnl is None
    assert "SELL_WITHOUT_OPEN_LONG" in result.cycles[0].warning_codes


def test_start_filter_limit_and_cycle_ids_are_deterministic() -> None:
    values = (
        _trade("buy-1", AccountTransactionSide.BUY, "1", "10", "0", day=1),
        _trade("sell-1", AccountTransactionSide.SELL, "1", "11", "0", day=2),
        _trade("buy-2", AccountTransactionSide.BUY, "1", "12", "0", day=3),
        _trade("sell-2", AccountTransactionSide.SELL, "1", "13", "0", day=4),
    )
    calculator = TradeCycleCalculator()
    first = calculator.calculate(
        transactions=values,
        as_of=T0 + timedelta(days=10),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
        start=T0 + timedelta(days=3),
        limit=1,
    )
    second = calculator.calculate(
        transactions=tuple(reversed(values)),
        as_of=T0 + timedelta(days=10),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
        start=T0 + timedelta(days=3),
        limit=1,
    )

    assert tuple(item.cycle_id for item in first.cycles) == tuple(
        item.cycle_id for item in second.cycles
    )
    assert "TRADE_CYCLE_RESULTS_TRUNCATED" not in first.warning_codes
    assert len(first.cycles) == 1

    truncated = calculator.calculate(
        transactions=values,
        as_of=T0 + timedelta(days=10),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
        limit=1,
    )
    assert len(truncated.cycles) == 1
    assert "TRADE_CYCLE_RESULTS_TRUNCATED" in truncated.warning_codes


def test_sgov_cycle_is_cash_management_not_active_trade() -> None:
    result = _calculate(
        _trade(
            "sgov-buy",
            AccountTransactionSide.BUY,
            "10",
            "100",
            "0",
            day=1,
            instrument="etf:US:SGOV",
        )
    )

    assert result.cycles[0].classification is TradeCycleClassification.CASH_MANAGEMENT


def test_basis_checkpoint_rebases_open_cycle_without_counting_import_as_trade() -> None:
    checkpoint = PositionBasisCheckpoint(
        checkpoint_id="basis_1",
        provider=VendorId.SCHWAB,
        account_ref="account_a",
        instrument_id="equity:US:ABC",
        currency="USD",
        effective_at=T0 + timedelta(days=2),
        quantity=Decimal("10"),
        total_cost_basis=Decimal("900"),
        source_type="BROKER_POSITION_IMPORT",
        source_ref="test_import",
        replaces_activity_id="import",
    )
    result = TradeCycleCalculator((checkpoint,)).calculate(
        transactions=(
            _trade("open", AccountTransactionSide.BUY, "3", "100", "0", day=1),
            _trade("import", AccountTransactionSide.BUY, "10", "50", "0", day=2),
            _trade("sell", AccountTransactionSide.SELL, "4", "120", "4", day=3),
        ),
        as_of=T0 + timedelta(days=30),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )

    cycle = result.cycles[0]
    assert cycle.activity_ids == ("open", "sell")
    assert cycle.add_count == 0
    assert cycle.ending_quantity == Decimal("6")
    assert cycle.gross_realized_pnl is None
    assert cycle.net_realized_pnl is None
    assert cycle.maximum_deployed_capital is None
    assert cycle.current_average_cost == Decimal("90")

    # A later fill cannot be replaced by the opening checkpoint, even if
    # its identity was entered as the import reference.
    result = TradeCycleCalculator((replace(checkpoint, replaces_activity_id="sell"),)).calculate(
        transactions=(
            _trade("open", AccountTransactionSide.BUY, "3", "100", "0", day=1),
            _trade("sell", AccountTransactionSide.SELL, "4", "120", "4", day=3),
        ),
        as_of=T0 + timedelta(days=30),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    assert result.cycles[0].activity_ids == ("open", "sell")
    assert result.cycles[0].ending_quantity == Decimal("6")

    closed = TradeCycleCalculator((checkpoint,)).calculate(
        transactions=(
            _trade("open", AccountTransactionSide.BUY, "3", "100", "0", day=1),
            _trade("import", AccountTransactionSide.BUY, "10", "50", "0", day=2),
            _trade("close", AccountTransactionSide.SELL, "10", "120", "4", day=3),
            _trade("reopen", AccountTransactionSide.BUY, "1", "100", "0", day=4),
            _trade("reclose", AccountTransactionSide.SELL, "1", "90", "0", day=5),
        ),
        as_of=T0 + timedelta(days=30),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    ordinary, rebased = closed.cycles
    assert rebased.status is TradeCycleStatus.CLOSED
    assert rebased.basis_checkpoint_ids == ("basis_1",)
    assert rebased.activity_ids == ("open", "close")
    performance = PerformanceCalculator.cycle_performance([rebased])[0]
    assert performance.gross_realized_pnl is None
    assert performance.net_realized_pnl is None
    assert performance.maximum_deployed_capital is None
    assert performance.cycle_return is None

    summary = BehaviorSummaryCalculator().calculate(closed.cycles, ())
    assert summary.closed_active_trade_cycles.numerator == 2
    assert summary.win_rate.numerator == 0
    assert summary.win_rate.denominator == 1
    assert summary.win_rate.eligible_cycle_ids == (ordinary.cycle_id,)
    reason = ((rebased.cycle_id, "CYCLE_COST_BASIS_REBASED"),)
    assert summary.win_rate.excluded_cycle_reasons == reason
    assert summary.avg_loss_return.excluded_cycle_reasons == reason


def test_current_average_cost_tracks_remaining_fifo_lots_without_fees() -> None:
    from application.dto.account_transactions import TradeCycleDTO

    buys = (
        _trade("open", AccountTransactionSide.BUY, "10", "100", None, day=1),
        _trade("add", AccountTransactionSide.BUY, "10", "120", "20", day=2),
    )
    assert _calculate(*buys).cycles[0].current_average_cost == Decimal("110")
    reduced = _calculate(
        *buys,
        _trade("reduce", AccountTransactionSide.SELL, "15", "130", "10", day=3),
    ).cycles[0]
    assert reduced.current_average_cost == Decimal("120")
    assert reduced.ending_quantity == Decimal("5")
    payload = TradeCycleDTO.from_domain(reduced).model_dump(mode="json")
    assert payload["current_average_cost"] == "120"
    readded = _calculate(
        *buys,
        _trade("reduce", AccountTransactionSide.SELL, "15", "130", "10", day=3),
        _trade("readd", AccountTransactionSide.BUY, "5", "140", "10", day=4),
    ).cycles[0]
    assert readded.current_average_cost == Decimal("130")


def test_current_average_cost_is_unavailable_for_unresolved_cost() -> None:
    cycle = _calculate(
        _trade("unknown", AccountTransactionSide.BUY, "10", None, "0", day=1),
    ).cycles[0]
    assert cycle.current_average_cost is None


def test_cutoff_excludes_later_fills_even_when_full_history_was_supplied() -> None:
    buy = _trade("buy", AccountTransactionSide.BUY, "1", "100", "0", day=0)
    sell = _trade("sell", AccountTransactionSide.SELL, "1", "110", "0", day=1)
    result = TradeCycleCalculator().calculate(
        transactions=(sell, buy), as_of=sell.occurred_at - timedelta(microseconds=1),
        coverage_status=AccountActivityCoverageStatus.COMPLETE,
    )
    assert len(result.cycles) == 1
    assert result.cycles[0].activity_ids == ("buy",)
    assert result.cycles[0].status is TradeCycleStatus.OPEN


def test_fifo_retains_small_lot_after_high_value_sale_and_partial_repurchase() -> None:
    result = _calculate(
        _trade("open", AccountTransactionSide.BUY, "1", "1E+40", "0", day=1),
        _trade("tiny", AccountTransactionSide.BUY, "0.25", "0.04", "0", day=2),
        _trade("reduce", AccountTransactionSide.SELL, "1.125", "1", "0", day=3),
        _trade("rebuy", AccountTransactionSide.BUY, "0.125", "0.06", "0", day=4),
    )
    cycle = result.cycles[0]
    assert cycle.current_average_cost == Decimal("0.05")
    assert cycle.maximum_deployed_capital == Decimal("10000000000000000000000000000000000000000.01")


def test_incremental_cycle_projection_matches_fresh_replay_after_edits_and_partial_exits():
    from datetime import timezone

    buy = _trade("a", AccountTransactionSide.BUY, "4", "100", "0.09", day=0)
    reduce = _trade("b", AccountTransactionSide.SELL, "2", "120", "0", day=1)
    close = replace(reduce, provider_transaction_id="c", occurred_at=T0 + timedelta(days=2))
    again = replace(buy, provider_transaction_id="d", occurred_at=T0 + timedelta(days=3))
    corrected = replace(buy, price=Decimal("101"), fees=Decimal("0.12"))
    offset = replace(corrected, occurred_at=corrected.occurred_at.astimezone(
        timezone(timedelta(hours=8)),
    ))
    calculator = TradeCycleCalculator()
    other = replace(buy, account_ref="other", provider_transaction_id="other-1")
    other_end = replace(close, account_ref="other", provider_transaction_id="other-2")
    for rows in (
        (buy, reduce, close, other, other_end),
        (corrected, reduce, close, other, other_end),
        (other, other_end), (buy, other, other_end),
        (buy,), (buy, reduce), (buy, reduce, close), (buy, reduce, close, again),
        (corrected, reduce, close), (offset, reduce, close), (offset, reduce),
        (offset, replace(reduce, price=None)), (buy, reduce, close), (),
    ):
        options = dict(
            transactions=rows, as_of=T0 + timedelta(days=10), limit=None,
            coverage_status=AccountActivityCoverageStatus.COMPLETE,
        )
        actual = calculator.calculate(**options, incremental=True)
        expected = TradeCycleCalculator().calculate(**options)
        assert actual == expected
        assert [str(c.opened_at) for c in actual.cycles] == [
            str(c.opened_at) for c in expected.cycles
        ]
