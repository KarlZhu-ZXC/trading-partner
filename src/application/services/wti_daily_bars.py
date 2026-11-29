"""Read Moomoo WTI daily bars with an identified Yahoo outright fallback."""

from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from application.dto.provider_routing import RouterExecutionResult
from application.dto.tool_envelope import SourceReference, ToolEnvelope, WarningInfo
from application.dto.us_market import MarketGetBarsInput, USBarSeriesDTO
from application.ports.clock import Clock
from application.services.us_market_data_service import USMarketDataService
from domain.common.enums import AdjustmentMethod, AssetType, Freshness, Market, SourceRole
from domain.common.errors import (
    DataContractError,
    NoMarketData,
    ProviderNotConfigured,
    ProviderUnavailableError,
)
from domain.cross_asset.cme_identity import WTI_MAIN_INSTRUMENT_ID, contract_code_from_parts
from domain.instruments.identity import build_canonical_instrument
from domain.instruments.models import Instrument
from domain.market.models import MarketBar
from domain.us_market.enums import USBarInterval
from domain.us_market.models import USBarSeries

_NY = ZoneInfo("America/New_York")
_PRICE_TICK = Decimal("0.01")

type MoomooWtiDailyReader = Callable[
    [date, date], Awaitable[tuple[datetime, tuple[MarketBar, ...]]]
]


def _daily_prices(bars: tuple[MarketBar, ...]) -> tuple[tuple[date, tuple[Decimal, ...]], ...]:
    return tuple(
        (bar.timestamp.astimezone(_NY).date(), tuple(
            value.quantize(_PRICE_TICK) for value in (bar.open, bar.high, bar.low, bar.close)
        ))
        for bar in bars
    )


def _yahoo_instrument(symbol: str, market: Market) -> Instrument:
    return build_canonical_instrument(
        asset_type=AssetType.FUTURE, market=market, canonical_symbol=symbol,
        name=f"WTI Crude Oil {symbol}", exchange="NYMEX", currency="USD",
        timezone=_NY.key, country="US", tick_size=_PRICE_TICK,
    )


class WtiDailyBars:
    def __init__(
        self, data: USMarketDataService, clock: Clock, moomoo: MoomooWtiDailyReader | None,
    ) -> None:
        self._data = data
        self._clock = clock
        self._moomoo = moomoo

    async def get(
        self, request: MarketGetBarsInput, request_id: str, as_of: datetime,
    ) -> ToolEnvelope[USBarSeriesDTO]:
        if request.interval is not USBarInterval.ONE_DAY or request.adjustment not in {
            None, AdjustmentMethod.NONE,
        }:
            raise DataContractError("CLmain supports unadjusted daily bars")
        if request.end < request.start or as_of > self._clock.now():
            raise DataContractError("Invalid CLmain date range or future as_of")
        # Only use previous NY trade-date labels until a completion time is verified.
        end = min(request.end, as_of.astimezone(_NY).date() - timedelta(days=1))
        if end < request.start:
            raise NoMarketData("No completed CLmain trade-date labels in the requested range")
        primary_failure = "PROVIDER_NOT_CONFIGURED"
        if self._moomoo is not None:
            try:
                fetched_at, bars = await self._moomoo(request.start, end)
                primary_failure = "NO_MARKET_DATA"
            except (ProviderNotConfigured, ProviderUnavailableError, NoMarketData) as exc:
                primary_failure = exc.code
                bars = ()
            if bars:
                series = USBarSeries(
                    WTI_MAIN_INSTRUMENT_ID, request.interval, AdjustmentMethod.NONE,
                    request.start, request.end, bars,
                )
                return ToolEnvelope.success(
                    request_id=request_id, market=Market.US, as_of=as_of, fetched_at=fetched_at,
                    freshness=Freshness.UNKNOWN, data=USBarSeriesDTO.from_domain(series),
                    degraded=True,
                    sources=(SourceReference(
                        name="moomoo", role=SourceRole.PRIMARY, retrieved_at=fetched_at,
                    ),),
                    warnings=(WarningInfo(
                        code="FUTURES_DAILY_DATE_ONLY_COMPLETION_UNKNOWN",
                        message="Moomoo daily timestamps label the trade date.",
                    ),),
                )

        async def yahoo(symbol: str, market: Market) -> RouterExecutionResult[USBarSeries]:
            return await self._data.get_bars(
                _yahoo_instrument(symbol, market), start=request.start, end=end,
                interval=request.interval, adjustment=AdjustmentMethod.NONE, as_of=as_of,
            )

        reference = await yahoo("CL=F", Market.US)
        if not reference.ok or reference.value is None:
            raise reference.error or NoMarketData("Yahoo WTI reference dates are unavailable")
        reference_prices = _daily_prices(reference.value.bars)
        first_day = reference_prices[0][0]
        month_index = first_day.year * 12 + first_day.month - 1
        matches = []
        # A delivery month's CL contract expires in the preceding month (NYMEX 200102.F).
        for index in (month_index + 1, month_index + 2):
            year, month = divmod(index, 12)
            symbol = contract_code_from_parts("CL", f"{year:04d}-{month + 1:02d}")
            contract = await yahoo(symbol, Market.CME)
            if (
                contract.ok and contract.value and contract.meta
                and _daily_prices(contract.value.bars) == reference_prices
            ):
                matches.append((symbol, contract))
        if len(matches) != 1:
            raise NoMarketData(
                "Yahoo WTI reference does not identify one monthly contract for this date range",
                details={"code": "WTI_MONTHLY_CONTRACT_UNVERIFIED"},
            )
        symbol, contract = matches[0]
        matched_series, meta = contract.value, contract.meta
        assert matched_series is not None and meta is not None
        detail = WarningInfo(
            code="WTI_MONTHLY_CONTRACT_FALLBACK",
            message=("Moomoo CLmain daily bars were unavailable. The Yahoo NYMEX monthly "
                     "contract matched Yahoo CL=F on all returned daily OHLC values. "
                     "Moomoo roll dates and daily close basis remain unverified."),
            details={"requested_instrument_id": WTI_MAIN_INSTRUMENT_ID, "contract": symbol,
                     "primary_failure": primary_failure,
                     "provider_symbol": f"{symbol}.NYM", "reference_symbol": "CL=F",
                     "currency": "USD", "price_unit": "USD/barrel",
                     "close_basis": "YAHOO_DAILY_CLOSE"},
        )
        return ToolEnvelope.success(
            request_id=request_id, market=Market.CME, as_of=as_of, fetched_at=meta.fetched_at,
            freshness=meta.freshness, data=USBarSeriesDTO.from_domain(
                replace(matched_series, end=request.end)
            ),
            sources=(SourceReference(
                name=meta.vendor.value, role=SourceRole.FALLBACK,
                url=f"https://finance.yahoo.com/quote/{symbol}.NYM/history/",
                retrieved_at=meta.fetched_at,
            ),),
            degraded=True, warnings=(detail, WarningInfo(
                code="FUTURES_DAILY_DATE_ONLY_COMPLETION_UNKNOWN",
                message="Yahoo daily timestamps label the New York trade date.",
            ), *contract.warnings),
        )
