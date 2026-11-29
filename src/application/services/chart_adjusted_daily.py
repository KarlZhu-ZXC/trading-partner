"""An explicit OpenD forward-adjusted daily history for the Charts workspace."""

from collections.abc import Awaitable, Callable
from datetime import datetime

from application.dto.provider_routing import ProviderResultMeta, RouterExecutionResult
from application.dto.tool_envelope import WarningInfo
from application.ports.market_session_calendar import MarketSessionCalendar
from application.services.technical_tool_coordinator import TechnicalDailyBars
from domain.common.enums import (
    AdjustmentMethod,
    AssetType,
    CacheDisposition,
    DataCategory,
    DataCriticality,
    Freshness,
    Market,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import DataContractError
from domain.instruments.models import Instrument
from domain.market.models import MarketBar

OPEND_FORWARD_ADJUSTED = "opend_forward_adjusted_daily_close"


async def load_adjusted_chart_daily(
    instrument: Instrument,
    as_of: datetime,
    lookback: int,
    *,
    calendar: MarketSessionCalendar,
    read_daily: Callable[
        [Instrument, tuple[datetime, ...]], Awaitable[tuple[datetime, tuple[MarketBar, ...]]]
    ],
) -> TechnicalDailyBars:
    if (
        instrument.market is not Market.US or instrument.currency != "USD"
        or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF}
    ):
        raise DataContractError("OpenD forward-adjusted charts require a US stock or ETF.")

    session = calendar.session_on_or_before(as_of)
    if session and session.close_at > as_of:
        session = calendar.previous_session(session.session_date)
    closes: list[datetime] = []
    while session and len(closes) < lookback:
        closes.append(session.close_at)
        if len(closes) < lookback:
            session = calendar.previous_session(session.session_date)
    if not closes:
        raise DataContractError("No completed exchange session is available.")
    expected = tuple(reversed(closes))
    fetched_at, bars = await read_daily(instrument, expected)
    if not bars or tuple(bar.timestamp for bar in bars) != expected[-len(bars):]:
        raise DataContractError("OpenD does not cover consecutive completed chart sessions.")
    warnings: tuple[WarningInfo, ...] = ()
    if len(bars) < lookback:
        warnings = (WarningInfo(
            code="OPEND_ADJUSTED_HISTORY_SHORT",
            message="OpenD returned a shorter consecutive daily history than requested.",
            details={"requested": lookback, "received": len(bars)},
        ),)
    meta = ProviderResultMeta(
        vendor=VendorId.MOOMOO, category=DataCategory.MARKET_OHLCV, role=SourceRole.PRIMARY,
        as_of=as_of, fetched_at=fetched_at, freshness=Freshness.UNKNOWN,
        session=TradingSession.REGULAR, latency_ms=None, cache_disposition=CacheDisposition.BYPASS,
        adjustment=AdjustmentMethod.FORWARD_ADJUSTED, data_delay_seconds=None, warnings=(),
    )
    result: RouterExecutionResult[object] = RouterExecutionResult(
        value=bars, ok=True, criticality=DataCriticality.CORE, meta=meta,
        attempts=(), warnings=warnings, error=None,
    )
    return result, bars, OPEND_FORWARD_ADJUSTED
