"""Match a documented filing split to a market trading session and raw closes."""

from collections.abc import Awaitable, Callable
from datetime import date, datetime, time
from decimal import localcontext

from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSessionCalendar
from domain.common.enums import Market
from domain.common.errors import TradingPartnerError
from domain.instruments.models import Instrument
from domain.market.regular_minutes import valid_execution_ohlc
from domain.portfolio.cycle_excursion import NEW_YORK, DailyExecutionPrices
from domain.valuation.filing_basis import ReportedSplit

SplitPriceReader = Callable[
    [Instrument, tuple[datetime, ...], tuple[date, ...]], Awaitable[DailyExecutionPrices]
]


async def read_filing_trading_basis(
    instrument_id: str,
    split: ReportedSplit,
    cutoff: datetime,
    *,
    instruments: Callable[[], InstrumentUnitOfWork],
    calendar: MarketSessionCalendar,
    read_prices: SplitPriceReader,
) -> dict[str, object] | None:
    with instruments() as uow:
        instrument = uow.instruments.get_by_id(instrument_id)
    if (
        instrument is None
        or instrument.instrument_id != instrument_id
        or instrument.market is not Market.US
        or instrument.currency != "USD"
    ):
        return None
    first_day, last_day = split.first_possible_date, split.last_possible_date
    try:
        first = calendar.session_on_or_before(datetime.combine(first_day, time.min, NEW_YORK))
        last = calendar.session_on_or_before(datetime.combine(last_day, time.min, NEW_YORK))
        if first is None or last is None:
            return None
        opening = (
            calendar.previous_session(first.session_date)
            if first.session_date == first_day else first
        )
        closing = calendar.next_session(last.session_date)
        if opening is None or closing is None or closing.close_at > cutoff:
            return None
        sessions = [opening]
        while sessions[-1].session_date < closing.session_date:
            successor = calendar.next_session(sessions[-1].session_date)
            if successor is None or successor.session_date <= sessions[-1].session_date:
                return None
            sessions.append(successor)
        closes = tuple(session.close_at for session in sessions)
        path = await read_prices(instrument, closes, ())
    except (TradingPartnerError, ValueError):
        return None
    if (
        path.instrument_id != instrument_id
        or tuple(bar.timestamp for bar in path.bars) != closes
        or not all(valid_execution_ohlc(bar) for bar in path.bars)
    ):
        return None
    events = [
        event for event in path.reported_splits
        if first_day <= event.effective_date <= closing.session_date
    ]
    if len(events) != 1:
        return None
    event = events[0]
    if (
        event.effective_date not in path.corporate_action_dates
        or event.shares_after * split.old_shares != split.new_shares * event.shares_before
    ):
        return None
    for index, session in enumerate(sessions[1:], start=1):
        if session.session_date == event.effective_date:
            earlier, later = path.bars[index - 1], path.bars[index]
            with localcontext() as context:
                context.prec = 40
                comparable = earlier.close * split.old_shares / split.new_shares
            return {
                "last_pre_split_session": sessions[index - 1].session_date.isoformat(),
                "first_post_split_session": session.session_date.isoformat(),
                "pre_split_close_as_traded": str(earlier.close),
                "pre_split_close_on_new_basis": str(comparable),
                "post_split_close_as_traded": str(later.close),
                "source": path.source,
                "source_reports": path.source_reports,
                "retrieved_at": path.fetched_at.isoformat(),
            }
    return None
