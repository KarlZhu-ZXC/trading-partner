"""Read the original-price extreme for one completed chart event session."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from operator import ge, gt, le, lt

from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSessionCalendar
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError, TradingPartnerError
from domain.instruments.models import Instrument
from domain.market.models import MarketBar
from domain.market.regular_minutes import complete_minute_grid, complete_regular_minutes
from domain.portfolio.cycle_excursion import NEW_YORK, DailyExecutionPrices


@dataclass(frozen=True, slots=True)
class AdjustedLiquidityBoundary:
    daily: MarketBar
    price: Decimal
    inclusive: bool


type ReadLiquiditySession = Callable[
    [str, datetime, bool, datetime, AdjustedLiquidityBoundary | None],
    Awaitable[dict[str, object]],
]
type ReadChartMinutes = Callable[
    [Instrument, date], Awaitable[tuple[datetime, tuple[MarketBar, ...]]]
]


def _eastern(value: datetime) -> str:
    return value.astimezone(NEW_YORK).isoformat()


def _minute_extreme(bar: MarketBar, side: str) -> dict[str, object]:
    return {
        "price": str(bar.high if side == "high" else bar.low),
        "minute_start_at": _eastern(bar.timestamp - timedelta(minutes=1)),
        "minute_end_at": _eastern(bar.timestamp),
    }


def _extended_extreme(
    minutes: tuple[MarketBar, ...], opened: datetime, closed: datetime, side: str,
) -> dict[str, object]:
    if not complete_minute_grid(minutes, opened, closed):
        return {"status": "unavailable"}
    traded = tuple(bar for bar in minutes if bar.volume > 0)
    if not traded:
        return {"status": "no_reported_trades", "minute_count": len(minutes)}
    extreme = (
        max(traded, key=lambda bar: bar.high) if side == "high"
        else min(traded, key=lambda bar: bar.low)
    )
    return {
        "status": "verified", **_minute_extreme(extreme, side),
        "session_open_at": _eastern(opened), "session_close_at": _eastern(closed),
        "minute_count": len(minutes), "traded_minute_count": len(traded),
    }


async def _overnight(
    read: ReadChartMinutes,
    instrument: Instrument,
    premarket_open: datetime,
    regular_close: datetime,
    overlap: tuple[MarketBar, ...],
    side: str,
) -> dict[str, object]:
    if not complete_minute_grid(overlap, premarket_open, regular_close):
        return {"status": "unavailable"}
    try:
        fetched_at, minutes = await read(instrument, premarket_open.date())
    except TradingPartnerError:
        return {"status": "unavailable"}
    if tuple(bar for bar in minutes if premarket_open < bar.timestamp <= regular_close) != overlap:
        return {"status": "unavailable"}
    opened = premarket_open.replace(hour=20) - timedelta(days=1)
    result = _extended_extreme(
        tuple(bar for bar in minutes if opened < bar.timestamp <= premarket_open),
        opened, premarket_open, side,
    )
    return {**result, "fetched_at": fetched_at.isoformat()}


async def _extended_hours(
    read: ReadChartMinutes,
    instrument: Instrument,
    regular: tuple[MarketBar, ...],
    opened: datetime,
    closed: datetime,
    cutoff: datetime,
    side: str,
    read_overnight: ReadChartMinutes | None,
) -> dict[str, object]:
    ny_open = opened.astimezone(NEW_YORK)
    ny_close = closed.astimezone(NEW_YORK)
    unavailable = {"status": "unavailable"}
    result: dict[str, object] = {"premarket": unavailable, "after_hours": unavailable}
    if read_overnight is not None:
        result["overnight"] = unavailable
    if ny_open.time() != time(9, 30) or ny_close.time() not in {time(13), time(16)}:
        return result
    day = ny_open.date()
    first = datetime.combine(day, time(4), NEW_YORK)
    last = datetime.combine(day, time(17 if ny_close.hour == 13 else 20), NEW_YORK)
    if cutoff < last:
        result["after_hours"] = {"status": "after_cutoff", "session_close_at": _eastern(last)}
    try:
        fetched_at, minutes = await read(instrument, day)
    except TradingPartnerError:
        return result
    if tuple(bar for bar in minutes if opened < bar.timestamp <= closed) != regular:
        return result
    result["fetched_at"] = fetched_at.isoformat()
    result["premarket"] = _extended_extreme(
        tuple(bar for bar in minutes if bar.timestamp <= opened), first, opened, side,
    )
    if cutoff >= last:
        result["after_hours"] = _extended_extreme(
            tuple(bar for bar in minutes if bar.timestamp > closed), closed, last, side,
        )
    if read_overnight is not None:
        result["overnight"] = await _overnight(
            read_overnight, instrument, first, closed,
            tuple(bar for bar in minutes if first < bar.timestamp <= closed), side,
        )
    return result


async def _adjusted_trigger(
    read: ReadChartMinutes,
    instrument: Instrument,
    day: date,
    opened: datetime,
    side: str,
    boundary: AdjustedLiquidityBoundary,
) -> dict[str, object]:
    try:
        fetched_at, minutes = await read(instrument, day)
    except TradingPartnerError:
        return {"status": "unavailable"}
    if not complete_regular_minutes(minutes, boundary.daily, opened):
        return {"status": "unreconciled"}
    operator = (ge if boundary.inclusive else gt) if side == "high" else (
        le if boundary.inclusive else lt
    )
    for bar in minutes:
        price = bar.high if side == "high" else bar.low
        if bar.volume > 0 and operator(price, boundary.price):
            return {
                "status": "verified", **_minute_extreme(bar, side),
                "boundary_price": str(boundary.price), "comparison": operator.__name__,
                "minute_count": len(minutes), "fetched_at": fetched_at.isoformat(),
            }
    return {"status": "no_reported_crossing"}


async def read_liquidity_session(
    instrument_id: str,
    event_at: datetime,
    high_side: bool,
    cutoff: datetime,
    boundary: AdjustedLiquidityBoundary | None = None,
    *,
    instruments: Callable[[], InstrumentUnitOfWork],
    calendar: MarketSessionCalendar,
    read_prices: Callable[
        [Instrument, tuple[datetime, ...], tuple[date, ...]], Awaitable[DailyExecutionPrices]
    ],
    read_extended: ReadChartMinutes | None = None,
    read_overnight: ReadChartMinutes | None = None,
    read_adjusted: ReadChartMinutes | None = None,
) -> dict[str, object]:
    with instruments() as uow:
        instrument = uow.instruments.get_by_id(instrument_id)
    if (
        instrument is None or instrument.instrument_id != instrument_id
        or instrument.market is not Market.US or instrument.currency != "USD"
        or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF}
    ):
        raise DataContractError("Regular-session detail requires a US stock or ETF.")
    session = calendar.session_at(event_at)
    if session is None or session.open_at is None or event_at != session.close_at:
        raise DataContractError("The chart event has no verified regular-session close.")

    evidence = await read_prices(instrument, (session.close_at,), (session.session_date,))
    if evidence.corporate_action_dates:
        raise DataContractError("OpenD reports a corporate action on this session.")
    if (
        evidence.instrument_id != instrument_id or evidence.source != VendorId.MOOMOO.value
        or len(evidence.bars) != 1 or evidence.bars[0].timestamp != session.close_at
        or not complete_regular_minutes(evidence.minute_bars, evidence.bars[0], session.open_at)
    ):
        raise DataContractError("Complete OpenD minutes could not be reconciled to the daily bar.")

    side = "high" if high_side else "low"
    first = (
        max(evidence.minute_bars, key=lambda bar: bar.high) if high_side
        else min(evidence.minute_bars, key=lambda bar: bar.low)
    )

    result = {
        "side": side,
        **_minute_extreme(first, side),
        "currency": "USD",
        "session_open_at": _eastern(session.open_at),
        "session_close_at": _eastern(session.close_at),
        "minute_count": len(evidence.minute_bars),
        "price_basis": "as_traded",
        "source": evidence.source,
        "source_reports": list(evidence.source_reports),
        "fetched_at": evidence.fetched_at.isoformat(),
    }
    if read_extended is not None:
        result["extended_hours"] = await _extended_hours(
            read_extended, instrument, evidence.minute_bars, session.open_at, session.close_at,
            cutoff, side, read_overnight,
        )
    if boundary is not None and read_adjusted is not None:
        result["adjusted_trigger"] = await _adjusted_trigger(
            read_adjusted, instrument, session.session_date, session.open_at, side, boundary,
        )
    return result
