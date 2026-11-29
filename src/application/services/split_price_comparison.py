"""Compare two historical closes in the same share units using verified split dates."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import date, datetime, time
from decimal import Decimal, localcontext
from fractions import Fraction
from math import prod

from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSession, MarketSessionCalendar
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError
from domain.instruments.models import Instrument
from domain.market.regular_minutes import valid_execution_ohlc
from domain.portfolio.cycle_excursion import NEW_YORK, DailyExecutionPrices


async def compare_split_prices(
    instrument_id: str,
    start: date,
    end: date,
    now: datetime,
    *,
    instruments: Callable[[], InstrumentUnitOfWork],
    calendar: MarketSessionCalendar,
    read_prices: Callable[
        [Instrument, tuple[datetime, datetime]], Awaitable[DailyExecutionPrices]
    ],
    read_factors: Callable[
        [Instrument, date, date], Awaitable[tuple[tuple[tuple[date, Decimal], ...], datetime]]
    ],
) -> dict[str, object]:
    with instruments() as uow:
        instrument = uow.instruments.get_by_id(instrument_id)
    if (
        instrument is None
        or instrument.instrument_id != instrument_id
        or instrument.asset_type is not AssetType.EQUITY
        or instrument.market is not Market.US
        or instrument.currency != "USD"
    ):
        raise DataContractError("A verified USD US equity is required")

    def session(day: date) -> MarketSession:
        try:
            result = calendar.session_at(datetime.combine(day, time.min, NEW_YORK))
        except ValueError:
            result = None
        if result is None or result.session_date != day or result.close_at > now:
            raise DataContractError("Choose two completed US market sessions")
        return result

    opening, closing = session(start), session(end)
    closes = (opening.close_at, closing.close_at)
    path, (factors, factors_at) = await asyncio.gather(
        read_prices(instrument, closes), read_factors(instrument, start, end)
    )
    bars = {bar.timestamp: bar for bar in path.bars}
    if (
        path.instrument_id != instrument_id
        or len(bars) != len(path.bars)
        or any(at not in closes or not valid_execution_ohlc(bar) for at, bar in bars.items())
    ):
        raise DataContractError("The original session prices could not be verified")
    splits = {event.effective_date: event for event in path.reported_splits}
    independent = dict(factors)
    if (
        len(splits) != len(path.reported_splits)
        or len(independent) != len(factors)
        or any(not start < day <= end for day in splits.keys() | independent.keys())
    ):
        raise DataContractError("Split evidence does not match the selected session range")
    events = []
    for day in sorted(set(splits) | set(independent)):
        split, factor = splits.get(day), independent.get(day)
        matches = (
            split is not None and factor is not None
            and Fraction(split.shares_after, split.shares_before) == Fraction(factor)
        )
        if matches:
            try:
                session(day)
            except DataContractError:
                matches = False
        events.append({
            "session": day.isoformat(),
            "shares_before": split.shares_before if split else None,
            "shares_after": split.shares_after if split else None,
            "independent_factor": str(factor) if factor is not None else None,
            "verified": matches,
        })
    verified = all(event["verified"] for event in events)
    cumulative_factor = prod(
        (Fraction(split.shares_after, split.shares_before) for split in splits.values()),
        start=Fraction(1),
    ) if verified else None
    old, new = (bars[at].close if at in bars else None for at in closes)
    normalized = None
    if cumulative_factor is not None and old is not None and new is not None:
        with localcontext() as context:
            context.prec = 40
            normalized = old * cumulative_factor.denominator / cumulative_factor.numerator
    status = "SOURCE_DISAGREEMENT" if not verified else (
        "COMPARABLE" if normalized is not None else "PRICE_UNAVAILABLE"
    )
    return {
        "instrument_id": instrument_id,
        "start_session": start.isoformat(),
        "end_session": end.isoformat(),
        "status": status,
        "currency": instrument.currency,
        "original_close": str(old) if old is not None else None,
        "comparison_close": str(new) if new is not None else None,
        "close_on_end_share_basis": str(normalized) if normalized is not None else None,
        "cumulative_new_shares": (
            str(cumulative_factor.numerator) if cumulative_factor is not None else None
        ),
        "cumulative_old_shares": (
            str(cumulative_factor.denominator) if cumulative_factor is not None else None
        ),
        "events": events,
        "price_source": path.source,
        "price_reports": path.source_reports,
        "price_retrieved_at": path.fetched_at.isoformat(),
        "independent_retrieved_at": factors_at.isoformat(),
    }
