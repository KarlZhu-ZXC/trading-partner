"""End-to-end synthetic Cycle reads with session OHLC, explicit fills and fees."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from portfolio_budget_fixtures import ONE

from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.market.models import MarketBar
from domain.portfolio.cycle_excursion import measure_excursions
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import AccountTransaction

D = Decimal
ENTRY = datetime(2026, 11, 2, 17, tzinfo=UTC)
NOW = ENTRY + timedelta(days=4)


def trade(day, side, quantity, price, fee="1"):
    return AccountTransaction(
        f"trade_{day}",
        "synthetic",
        VendorId.SCHWAB,
        ONE.instrument_id,
        AccountTransactionKind.TRADE,
        side,
        D(quantity),
        D(price),
        D(fee),
        "USD",
        ENTRY + timedelta(days=day),
    )


def bar(day, high, low, close):
    return MarketBar(
        ENTRY.replace(hour=21) + timedelta(days=day), D(close), D(high), D(low), D(close), D(100)
    )


def session_opens(bars):
    return tuple(row.timestamp - timedelta(hours=6, minutes=30) for row in bars)


def test_partial_fill_days_bound_extrema_while_full_sessions_establish_them():
    buy, sell = AccountTransactionSide.BUY, AccountTransactionSide.SELL
    fills = (trade(0, buy, "10", "100"), trade(2, sell, "10", "103"))
    bars = (bar(0, "110", "89", "101"), bar(1, "115", "95", "104"), bar(2, "120", "99", "102"))
    result = measure_excursions(fills, bars, D(28), session_opens=session_opens(bars))
    assert (result.adverse.observed, result.adverse.upper_bound) == (D(51), D(111))
    assert (result.favorable.observed, result.favorable.upper_bound) == (D(149), D(199))
    assert result.sessions_with_fills == 2 and result.full_holding_sessions == 1
    # Scale in/out, with the extrema on a day held throughout the regular session.
    fills = (
        trade(0, buy, "10", "100"),
        trade(1, buy, "5", "101"),
        trade(3, sell, "5", "103"),
        trade(4, sell, "10", "104"),
    )
    bars = tuple(
        bar(day, "170" if day == 2 else "106", "60" if day == 2 else "99", "103")
        for day in range(5)
    )
    result = measure_excursions(fills, bars, D(46), session_opens=session_opens(bars))
    assert result.adverse.exact and result.adverse.observed == D(607)
    assert result.favorable.exact and result.favorable.observed == D(1043)
    with pytest.raises(DataContractError):
        measure_excursions(fills, bars, D(47), session_opens=session_opens(bars))
    with pytest.raises(DataContractError, match="outside its session"):
        measure_excursions(
            (replace(fills[0], price=D(50)), *fills[1:]),
            bars, D(46), session_opens=session_opens(bars),
        )


def test_fill_day_extremes_bound_a_position_held_across_the_regular_session():
    fills = (
        trade(0, AccountTransactionSide.BUY, "10", "100"),
        trade(1, AccountTransactionSide.BUY, "5", "100"),
        trade(2, AccountTransactionSide.SELL, "15", "102"),
    )
    bars = (bar(0, "101", "99", "100"), bar(1, "150", "70", "100"), bar(2, "103", "99", "102"))
    result = measure_excursions(fills, bars, D(27), session_opens=session_opens(bars))
    assert (result.adverse.observed, result.adverse.upper_bound) == (D(301), D(452))
    assert (result.favorable.observed, result.favorable.upper_bound) == (D(499), D(748))


def test_extended_fills_use_execution_prices_around_an_early_close():
    opened = datetime(2026, 11, 27, 14, 30, tzinfo=UTC)
    closed = opened.replace(hour=18, minute=0)
    fills = (
        replace(
            trade(0, AccountTransactionSide.BUY, "10", "100"),
            occurred_at=opened - timedelta(minutes=15),
        ),
        replace(
            trade(1, AccountTransactionSide.SELL, "10", "105"),
            occurred_at=closed + timedelta(minutes=15),
        ),
    )
    bars = (MarketBar(closed, D(110), D(120), D(110), D(111), D(100)),)
    result = measure_excursions(fills, bars, D(48), session_opens=(opened,))
    assert result.favorable.exact and result.favorable.observed == D(199)
    assert result.adverse.exact and result.adverse.observed == D(1)


def test_verified_minute_path_excludes_extrema_that_occurred_before_entry():
    opened = ENTRY.replace(hour=14, minute=30)
    fills = (
        replace(
            trade(0, AccountTransactionSide.BUY, "10", "100"),
            occurred_at=opened + timedelta(seconds=90),
        ),
        replace(
            trade(1, AccountTransactionSide.SELL, "10", "105"),
            occurred_at=opened + timedelta(seconds=150),
        ),
    )
    minutes = tuple(
        MarketBar(opened + timedelta(minutes=index), *map(D, values), D(100))
        for index, values in enumerate((
            ("100", "120", "80", "100"),
            ("100", "101", "99", "100"),
            ("103", "106", "102", "105"),
        ), start=1)
    )
    daily = MarketBar(minutes[-1].timestamp, D(100), D(120), D(80), D(105), D(300))
    result = measure_excursions(
        fills, (daily,), D(48), session_opens=(opened,), minute_bars=minutes,
    )
    assert result.minute_sessions == (opened.date(),)
    assert (result.adverse.observed, result.adverse.upper_bound) == (D(1), D(11))
    assert (result.favorable.observed, result.favorable.upper_bound) == (D(49), D(59))
    coarse = measure_excursions(fills, (daily,), D(48), session_opens=(opened,))
    conflicting = replace(minutes[1], open=D(101), low=D("100.50"), close=D(101))
    for unverified, reason in (
        ((), "MINUTES_UNAVAILABLE"),
        (minutes[1:], "INCOMPLETE_MINUTE_GRID"),
        ((replace(minutes[0], high=D(119)), *minutes[1:]), "MINUTE_DAILY_OHLC_MISMATCH"),
        ((minutes[0], conflicting, minutes[2]), "FILL_OUTSIDE_MATCHING_MINUTE"),
    ):
        fallback = measure_excursions(
            fills, (daily,), D(48), session_opens=(opened,), minute_bars=unverified,
        )
        assert fallback.minute_fallbacks == ((opened.date(), reason),)
        assert replace(fallback, minute_fallbacks=coarse.minute_fallbacks) == coarse
