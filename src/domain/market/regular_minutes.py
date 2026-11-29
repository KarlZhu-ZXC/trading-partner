"""Validate an as-traded minute grid against its regular-session daily bar."""

from collections.abc import Sequence
from datetime import datetime, timedelta

from domain.market.models import MarketBar


def valid_execution_ohlc(bar: MarketBar) -> bool:
    return all(value.is_finite() for value in (bar.open, bar.high, bar.low, bar.close)) and (
        0 < bar.low <= min(bar.open, bar.close) <= max(bar.open, bar.close) <= bar.high
    )


def complete_minute_grid(
    minutes: Sequence[MarketBar], opened: datetime, closed: datetime,
) -> bool:
    step = timedelta(minutes=1)
    return bool(minutes) and (
        minutes[-1].timestamp == closed
        and all(
            bar.timestamp == opened + index * step and valid_execution_ohlc(bar)
            for index, bar in enumerate(minutes, start=1)
        )
    )


def complete_regular_minutes(
    minutes: Sequence[MarketBar], daily: MarketBar, opened: datetime,
) -> bool:
    return regular_minute_gap(minutes, daily, opened) is None


def regular_minute_gap(
    minutes: Sequence[MarketBar], daily: MarketBar, opened: datetime,
) -> str | None:
    if not minutes:
        return "MINUTES_UNAVAILABLE"
    if not complete_minute_grid(minutes, opened, daily.timestamp):
        return "INCOMPLETE_MINUTE_GRID"
    if (
        (minutes[0].open, max(bar.high for bar in minutes),
         min(bar.low for bar in minutes), minutes[-1].close)
        != (daily.open, daily.high, daily.low, daily.close)
    ):
        return "MINUTE_DAILY_OHLC_MISMATCH"
    return None
