"""US market quote/bars thin product service (Phase 1F F2c).

Routes quote and OHLCV through ``ProviderRouter`` with exact protocol
``isinstance`` narrowing, stable ``us.quote.v1`` / ``us.bars.v1`` operation
names, secret-free fingerprints, injected codecs, and strict result validators.

Context composition lives in ``USMarketContextService``.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime

from application.dto.provider_routing import (
    ProviderSuccess,
    RouterExecutionResult,
    ToolDataPolicy,
)
from application.dto.tool_envelope import WarningInfo
from application.ports.category_provider import CategoryProvider
from application.ports.clock import Clock
from application.ports.provider_cache_codec import ProviderCacheCodec
from application.ports.us_market_providers import USBarsProvider, USQuoteProvider
from application.services.provider_cache_support import build_market_request_fingerprint
from application.services.provider_router import ProviderRouter
from domain.common.enums import (
    AdjustmentMethod,
    AssetType,
    DataCategory,
    Market,
    TradingSession,
    VendorId,
)
from domain.common.errors import DataContractError, NoMarketData
from domain.common.time import require_aware_datetime, require_exact_date
from domain.instruments.models import Instrument
from domain.market.session import is_us_overnight_session
from domain.us_market.enums import USBarInterval
from domain.us_market.models import USBarSeries, USQuote

OP_QUOTE = "us.quote.v1"
OP_BARS = "us.bars.v1"

_QUOTE_ASSET_TYPES = frozenset(
    {AssetType.EQUITY, AssetType.ETF, AssetType.INDEX, AssetType.FUTURE}
)
_QUOTE_MARKETS = frozenset({Market.US, Market.KR, Market.CME})

# Alpha Vantage's equity/ETF/index endpoints cannot serve continuous futures.
# Metal futures use dedicated, asset-aware fallbacks: Sina supplies timestamped
# GC/SI/HG quotes; Eastmoney supplies daily-derived bars for the seeded metals.
# Legacy future:US:* continuous proxies only — never rewrite CME specifics.
_LEGACY_US_FUTURES_QUOTE_POLICY = ToolDataPolicy(
    tool_name="market_get_snapshot",
    required_categories=(DataCategory.MARKET_QUOTE,),
    optional_categories=(),
    category_chain_overrides={
        DataCategory.MARKET_QUOTE: (
            VendorId.YFINANCE,
            VendorId.SINA_FUTURES,
        )
    },
)
_LEGACY_US_FUTURES_BARS_POLICY = ToolDataPolicy(
    tool_name="market_get_bars",
    required_categories=(DataCategory.MARKET_OHLCV,),
    optional_categories=(),
    category_chain_overrides={
        DataCategory.MARKET_OHLCV: (
            VendorId.YFINANCE,
            VendorId.EASTMONEY_FUTURES,
        )
    },
)
# CME specific contracts: Yahoo active-contract symbols only (no GC=F rewrite,
# no Sina/Eastmoney continuous-proxy fallback).
_CME_SPECIFIC_QUOTE_POLICY = ToolDataPolicy(
    tool_name="market_get_snapshot",
    required_categories=(DataCategory.MARKET_QUOTE,),
    optional_categories=(),
    category_chain_overrides={
        DataCategory.MARKET_QUOTE: (VendorId.YFINANCE,)
    },
)
_CME_SPECIFIC_BARS_POLICY = ToolDataPolicy(
    tool_name="market_get_bars",
    required_categories=(DataCategory.MARKET_OHLCV,),
    optional_categories=(),
    category_chain_overrides={
        DataCategory.MARKET_OHLCV: (VendorId.YFINANCE,)
    },
)
_US_OVERNIGHT_QUOTE_POLICY = ToolDataPolicy(
    tool_name="market_get_snapshot",
    required_categories=(DataCategory.MARKET_QUOTE,),
    optional_categories=(),
    category_chain_overrides={
        DataCategory.MARKET_QUOTE: (
            VendorId.MOOMOO,
            VendorId.YFINANCE,
            VendorId.ALPHA_VANTAGE,
        )
    },
)


def build_us_fingerprint(
    operation: str,
    instrument_id: str,
    params: dict[str, str],
    as_of: datetime,
) -> str:
    return build_market_request_fingerprint(operation, instrument_id, params, as_of)


class USMarketDataService:
    """F2c thin service: quote and bars are Router-backed capabilities."""

    def __init__(
        self,
        router: ProviderRouter,
        clock: Clock,
        quote_codec: ProviderCacheCodec[USQuote],
        bars_codec: ProviderCacheCodec[USBarSeries],
        current_quote_window_seconds: int = 300,
    ) -> None:
        if router is None or clock is None:
            raise DataContractError(
                "router and clock are required",
                details={"field": "dependencies", "rule": "required"},
            )
        for name, codec in (
            ("quote_codec", quote_codec),
            ("bars_codec", bars_codec),
        ):
            if codec is None or not hasattr(codec, "codec_id"):
                raise DataContractError(
                    f"{name} must be a ProviderCacheCodec",
                    details={"field": name, "rule": "required"},
                )
        self._router = router
        self._clock = clock
        self._quote_codec = quote_codec
        self._bars_codec = bars_codec
        if (
            not isinstance(current_quote_window_seconds, int)
            or isinstance(current_quote_window_seconds, bool)
            or current_quote_window_seconds < 0
        ):
            raise DataContractError("current_quote_window_seconds must be nonnegative")
        self._current_quote_window_seconds = current_quote_window_seconds

    def _require_exchange_tradable(self, instrument: Instrument) -> None:
        if not isinstance(instrument, Instrument):
            raise DataContractError(
                "instrument must be Instrument",
                details={"field": "instrument", "rule": "type"},
            )
        if instrument.market not in _QUOTE_MARKETS:
            raise DataContractError(
                "instrument market must be US, KR, or CME",
                details={"field": "instrument", "rule": "market"},
            )
        if instrument.asset_type not in _QUOTE_ASSET_TYPES:
            raise DataContractError(
                "instrument asset_type must be equity, etf, index, or future",
                details={
                    "field": "instrument",
                    "rule": "asset_type",
                    "asset_type": instrument.asset_type.value,
                },
            )
        if instrument.market is Market.CME and instrument.asset_type is not AssetType.FUTURE:
            raise DataContractError(
                "CME instruments must be futures",
                details={"field": "instrument", "rule": "cme_future_only"},
            )
        if instrument.market is Market.KR and instrument.asset_type not in {
            AssetType.EQUITY,
            AssetType.ETF,
            AssetType.INDEX,
        }:
            raise DataContractError(
                "KR instruments must be equity, etf, or index",
                details={"field": "instrument", "rule": "kr_asset_type"},
            )

    def _quote_bars_policy(
        self, instrument: Instrument, *, bars: bool, as_of: datetime
    ) -> ToolDataPolicy | None:
        now = self._clock.now()
        current = 0 <= (now - as_of).total_seconds() <= self._current_quote_window_seconds
        if (
            not bars
            and current
            and instrument.market is Market.US
            and instrument.asset_type in {AssetType.EQUITY, AssetType.ETF}
            and is_us_overnight_session(as_of)
        ):
            return _US_OVERNIGHT_QUOTE_POLICY
        if instrument.asset_type is not AssetType.FUTURE:
            return None
        if instrument.market is Market.CME:
            return _CME_SPECIFIC_BARS_POLICY if bars else _CME_SPECIFIC_QUOTE_POLICY
        if instrument.market is Market.US:
            if bars and instrument.symbol == "CL=F":
                return _CME_SPECIFIC_BARS_POLICY
            return (
                _LEGACY_US_FUTURES_BARS_POLICY
                if bars
                else _LEGACY_US_FUTURES_QUOTE_POLICY
            )
        return None

    def _require_as_of_not_future(self, as_of: datetime, *, operation: str) -> None:
        require_aware_datetime(as_of, field_name="as_of")
        now = self._clock.now()
        require_aware_datetime(now, field_name="clock.now")
        if as_of > now:
            raise DataContractError(
                "as_of must not be in the future relative to clock",
                details={
                    "field": "as_of",
                    "rule": "not_future",
                    "operation": operation,
                },
            )

    def _validate_quote(
        self,
        success: ProviderSuccess[USQuote],
        *,
        instrument: Instrument,
        as_of: datetime,
    ) -> None:
        if not isinstance(success, ProviderSuccess):
            raise DataContractError(
                "provider call must return ProviderSuccess",
                details={"field": "result", "rule": "type"},
            )
        if success.meta.category is not DataCategory.MARKET_QUOTE:
            raise DataContractError(
                "quote meta.category must be MARKET_QUOTE",
                details={"field": "meta.category", "rule": "category"},
            )
        if not isinstance(success.value, USQuote):
            raise DataContractError(
                "success.value must be USQuote",
                details={
                    "field": "value",
                    "rule": "type",
                    "type": type(success.value).__name__,
                },
            )
        if success.value.instrument_id != instrument.instrument_id:
            raise DataContractError(
                "quote instrument_id must match request",
                details={"field": "instrument_id", "rule": "identity"},
            )
        if success.value.quote_at > as_of:
            raise DataContractError(
                "quote_at must be <= as_of",
                details={"field": "quote_at", "rule": "as_of_cutoff"},
            )
        if success.meta.as_of != as_of:
            raise DataContractError(
                "meta.as_of must match request as_of",
                details={"field": "meta.as_of", "rule": "as_of_identity"},
            )

    def _validate_bars(
        self,
        success: ProviderSuccess[USBarSeries],
        *,
        instrument: Instrument,
        start: date,
        end: date,
        interval: USBarInterval,
        adjustment: AdjustmentMethod,
        as_of: datetime,
    ) -> None:
        if not isinstance(success, ProviderSuccess):
            raise DataContractError(
                "provider call must return ProviderSuccess",
                details={"field": "result", "rule": "type"},
            )
        if success.meta.category is not DataCategory.MARKET_OHLCV:
            raise DataContractError(
                "bars meta.category must be MARKET_OHLCV",
                details={"field": "meta.category", "rule": "category"},
            )
        if success.meta.adjustment is not adjustment:
            raise DataContractError(
                "bars meta.adjustment must match request",
                details={"field": "meta.adjustment", "rule": "adjustment"},
            )
        if not isinstance(success.value, USBarSeries):
            raise DataContractError(
                "success.value must be USBarSeries",
                details={
                    "field": "value",
                    "rule": "type",
                    "type": type(success.value).__name__,
                },
            )
        series = success.value
        if series.instrument_id != instrument.instrument_id:
            raise DataContractError(
                "bars instrument_id must match request",
                details={"field": "instrument_id", "rule": "identity"},
            )
        if series.interval is not interval:
            raise DataContractError(
                "bars interval must match request",
                details={"field": "interval", "rule": "interval"},
            )
        if series.adjustment is not adjustment:
            raise DataContractError(
                "bars adjustment must match request",
                details={"field": "adjustment", "rule": "adjustment"},
            )
        if series.start != start:
            raise DataContractError(
                "bars start must match request",
                details={"field": "start", "rule": "range"},
            )
        if series.end != end:
            raise DataContractError(
                "bars end must match request",
                details={"field": "end", "rule": "range"},
            )
        if success.meta.as_of != as_of:
            raise DataContractError(
                "meta.as_of must match request as_of",
                details={"field": "meta.as_of", "rule": "as_of_identity"},
            )
        for idx, bar in enumerate(series.bars):
            if bar.timestamp > as_of:
                raise DataContractError(
                    "bar timestamp must be <= as_of",
                    details={
                        "field": "bars.timestamp",
                        "index": idx,
                        "rule": "as_of_cutoff",
                    },
                )

    async def get_quote(
        self, instrument: Instrument, as_of: datetime
    ) -> RouterExecutionResult[USQuote]:
        self._require_exchange_tradable(instrument)
        self._require_as_of_not_future(as_of, operation=OP_QUOTE)
        params = (
            {"daily_completion_policy": "metal_trade_date_or_prior_date.v1"}
            if instrument.asset_type is AssetType.FUTURE
            else {}
        )
        fingerprint = build_us_fingerprint(
            OP_QUOTE, instrument.instrument_id, params, as_of
        )

        async def _call(adapter: CategoryProvider) -> ProviderSuccess[USQuote]:
            if not isinstance(adapter, USQuoteProvider):
                raise DataContractError(
                    "adapter does not implement required US quote protocol",
                    details={
                        "category": DataCategory.MARKET_QUOTE.value,
                        "rule": "protocol",
                    },
                )
            return await adapter.get_quote(instrument, as_of)

        def _validator(success: ProviderSuccess[USQuote]) -> None:
            self._validate_quote(success, instrument=instrument, as_of=as_of)

        policy = self._quote_bars_policy(instrument, bars=False, as_of=as_of)
        result = await self._router.execute(
            market=instrument.market,
            category=DataCategory.MARKET_QUOTE,
            call=_call,
            operation_name=OP_QUOTE,
            request_fingerprint=fingerprint,
            instrument=instrument,
            as_of=as_of,
            tool_policy=policy,
            bypass_cache=False,
            cache_codec=self._quote_codec,
            result_validator=_validator,
        )
        if (
            policy is _US_OVERNIGHT_QUOTE_POLICY
            and result.ok
            and result.value is not None
            and result.value.session is not TradingSession.OVERNIGHT
            and not any(w.code == "OVERNIGHT_QUOTE_UNAVAILABLE" for w in result.warnings)
            and (result.meta is None or "OVERNIGHT_QUOTE_UNAVAILABLE" not in result.meta.warnings)
        ):
            # The final source may be a daily fallback or its cache entry. The
            # requested overnight observation remains unavailable in both cases.
            result = replace(
                result,
                warnings=(
                    *result.warnings,
                    WarningInfo(
                        code="OVERNIGHT_QUOTE_UNAVAILABLE",
                        message=(
                            "No verified overnight observation was available; the returned price "
                            "is the latest timestamped regular/pre/post-market value."
                        ),
                    ),
                ),
            )
        return result

    async def get_bars(
        self,
        instrument: Instrument,
        *,
        start: date,
        end: date,
        interval: USBarInterval,
        adjustment: AdjustmentMethod,
        as_of: datetime,
    ) -> RouterExecutionResult[USBarSeries]:
        self._require_exchange_tradable(instrument)
        self._require_as_of_not_future(as_of, operation=OP_BARS)
        start = require_exact_date(start, field="start")
        end = require_exact_date(end, field="end")
        if end < start:
            raise DataContractError(
                "end must be >= start",
                details={"field": "end", "rule": "range_order"},
            )
        if not isinstance(interval, USBarInterval):
            raise DataContractError(
                "interval must be USBarInterval",
                details={"field": "interval", "rule": "type"},
            )
        if not isinstance(adjustment, AdjustmentMethod):
            raise DataContractError(
                "adjustment must be AdjustmentMethod",
                details={"field": "adjustment", "rule": "type"},
            )
        if instrument.asset_type is AssetType.FUTURE and adjustment is not AdjustmentMethod.NONE:
            raise DataContractError(
                "futures bars require adjustment=none",
                details={
                    "field": "adjustment",
                    "rule": "futures_unadjusted_only",
                    "instrument_id": instrument.instrument_id,
                },
            )
        requires_as_traded = (
            adjustment is AdjustmentMethod.NONE
            and instrument.market is Market.US
            and instrument.asset_type in {AssetType.EQUITY, AssetType.ETF}
            and interval in {USBarInterval.ONE_DAY, USBarInterval.ONE_WEEK, USBarInterval.ONE_MONTH}
        )
        params = {
            "adjustment": adjustment.value,
            "end": end.isoformat(),
            "interval": interval.value,
            "start": start.isoformat(),
        }
        if instrument.asset_type is AssetType.FUTURE:
            params["daily_completion_policy"] = "metal_trade_date_or_prior_date.v1"
        if requires_as_traded:
            # Older cache entries could label Yahoo's split-adjusted close as raw.
            params["price_basis"] = "as_traded"
        fingerprint = build_us_fingerprint(
            OP_BARS, instrument.instrument_id, params, as_of
        )

        async def _call(adapter: CategoryProvider) -> ProviderSuccess[USBarSeries]:
            if requires_as_traded and adapter.vendor_id is VendorId.YFINANCE:
                raise NoMarketData(
                    "Yahoo does not provide verified as-traded daily US equity or ETF bars",
                    details={"vendor": VendorId.YFINANCE.value, "rule": "unverified_price_basis"},
                )
            if not isinstance(adapter, USBarsProvider):
                raise DataContractError(
                    "adapter does not implement required US bars protocol",
                    details={
                        "category": DataCategory.MARKET_OHLCV.value,
                        "rule": "protocol",
                    },
                )
            return await adapter.get_bars(
                instrument,
                start=start,
                end=end,
                interval=interval,
                adjustment=adjustment,
                as_of=as_of,
            )

        def _validator(success: ProviderSuccess[USBarSeries]) -> None:
            self._validate_bars(
                success,
                instrument=instrument,
                start=start,
                end=end,
                interval=interval,
                adjustment=adjustment,
                as_of=as_of,
            )

        return await self._router.execute(
            market=instrument.market,
            category=DataCategory.MARKET_OHLCV,
            call=_call,
            operation_name=OP_BARS,
            request_fingerprint=fingerprint,
            instrument=instrument,
            as_of=as_of,
            tool_policy=self._quote_bars_policy(instrument, bars=True, as_of=as_of),
            bypass_cache=False,
            cache_codec=self._bars_codec,
            result_validator=_validator,
        )
