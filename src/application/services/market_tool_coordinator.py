"""Cross-asset market MCP coordinator (Phase 3A).

Owns ``market_get_snapshot``, ``market_get_bars``, and ``market_get_context``
routing across US equity/index/legacy continuous futures, CME specific
contracts and OTC commodity spot/CFD.

US-only composite and technical surfaces stay on :class:`USToolCoordinator`.
Never imports infrastructure or MCP layers.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime
from typing import Any

from application.dto.error_mapper import to_error_info, to_error_info_from_exception
from application.dto.market_batch import MarketBatchQuoteItemDTO, MarketBatchQuotesDTO
from application.dto.tool_envelope import (
    ErrorInfo,
    ToolEnvelope,
    WarningInfo,
)
from application.dto.us_market import (
    MarketGetBarsInput,
    MarketGetBatchQuotesInput,
    MarketGetContextInput,
    MarketGetSnapshotInput,
)
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.market_session_calendar import MarketSessionCalendar
from application.ports.secret_redactor import SecretRedactor
from application.services._router_envelope_support import FRESHNESS_ORDER, provider_sources
from application.services.commodity_spot_service import CommoditySpotService
from application.services.instrument_access_service import InstrumentAccessService
from application.services.us_market_data_service import USMarketDataService
from application.services.us_tool_coordinator import USToolCoordinator
from application.services.wti_daily_bars import WtiDailyBars
from domain.common.enums import (
    AdjustmentMethod,
    AssetType,
    Freshness,
    Market,
)
from domain.common.errors import (
    DataContractError,
    NoMarketData,
    TradingPartnerError,
)
from domain.common.ids import EntityIdPrefix
from domain.cross_asset.cme_identity import WTI_MAIN_INSTRUMENT_ID
from domain.cross_asset.enums import OfferSide
from domain.instruments.models import Instrument
from domain.us_market.enums import USBarInterval

_DCE_QUOTE_BARS_UNAVAILABLE = NoMarketData(
    "DCE specific contracts have no quote/OHLCV path.",
    details={"code": "DCE_QUOTE_BARS_UNAVAILABLE", "market": Market.DCE.value},
)


def _parse_offer_side(raw: str | None) -> OfferSide:
    if raw is None:
        return OfferSide.BID
    normalized = raw.strip().upper()
    if normalized in {"B", "BID"}:
        return OfferSide.BID
    if normalized in {"A", "ASK"}:
        return OfferSide.ASK
    raise DataContractError(
        "offer_side must be B/A (or bid/ask)",
        details={"field": "offer_side", "value": raw},
    )


def _is_otc_spot_or_cfd(instrument: Instrument) -> bool:
    return instrument.market is Market.OTC and instrument.asset_type in {
        AssetType.COMMODITY_SPOT,
        AssetType.CFD,
    }


class MarketToolCoordinator:
    """Routes generalized market tools across US, CME and OTC markets."""

    def __init__(
        self,
        *,
        instrument_access: InstrumentAccessService,
        clock: Clock,
        id_generator: IdGenerator,
        secret_redactor: SecretRedactor,
        us_tool_coordinator: USToolCoordinator,
        data_service: USMarketDataService,
        commodity_spot_service: CommoditySpotService | None = None,
        wti_daily_bars: WtiDailyBars | None = None,
        us_calendar: MarketSessionCalendar | None = None,
    ) -> None:
        self._instrument_access = instrument_access
        self._clock = clock
        self._id_generator = id_generator
        self._secret_redactor = secret_redactor
        self._us = us_tool_coordinator
        self._data_service = data_service
        self._commodity_spot = commodity_spot_service
        self._wti_daily_bars = wti_daily_bars
        self._us_calendar = us_calendar
        self._reads: dict[tuple[object, ...], asyncio.Task[ToolEnvelope[Any]]] = {}

    async def _shared_read(
        self, request: MarketGetBarsInput | MarketGetSnapshotInput,
    ) -> ToolEnvelope[Any]:
        # Equal immutable inputs include interval, adjustment, offer side and as_of.
        key = (asyncio.get_running_loop(), type(request), request)
        task = self._reads.get(key)
        if task is not None and not task.done():
            result = await asyncio.shield(task)
            return result.model_copy(
                update={"request_id": self._id_generator.new(EntityIdPrefix.REQ)}
            )
        task = asyncio.create_task(
            self._bars(request) if isinstance(request, MarketGetBarsInput) else self._quote(request)
        )
        self._reads[key] = task

        def done(finished: asyncio.Task[ToolEnvelope[Any]]) -> None:
            if self._reads.get(key) is finished:
                self._reads.pop(key)
            if not finished.cancelled():
                finished.exception()

        task.add_done_callback(done)
        return await asyncio.shield(task)

    async def get_market_snapshot(self, request: MarketGetSnapshotInput) -> ToolEnvelope[Any]:
        return await self._shared_read(request)

    async def _quote(self, request: MarketGetSnapshotInput) -> ToolEnvelope[Any]:
        request_id, effective_as_of = self._begin(request.as_of)
        try:
            instrument = await self._instrument_access.get(
                request.instrument_id, as_of=effective_as_of
            )
            if instrument.market is Market.DCE:
                raise _DCE_QUOTE_BARS_UNAVAILABLE
            if _is_otc_spot_or_cfd(instrument):
                return await self._otc_quote(request_id, effective_as_of, instrument)
            # US equity/ETF/index/legacy future + CME specific contracts.
            return await self._us.get_market_snapshot(
                request.model_copy(update={"as_of": effective_as_of})
            )
        except Exception as exc:  # noqa: BLE001 — envelope boundary
            return self._exception_failure(request_id, effective_as_of, exc)

    async def get_market_snapshots(
        self, request: MarketGetBatchQuotesInput
    ) -> ToolEnvelope[MarketBatchQuotesDTO]:
        """Fetch a bounded quote set with per-instrument typed results."""
        request_id, effective_as_of = self._begin(request.as_of)
        semaphore = asyncio.Semaphore(8)

        async def fetch(instrument_id: str) -> ToolEnvelope[Any]:
            async with semaphore:
                return await self.get_market_snapshot(
                    MarketGetSnapshotInput(
                        instrument_id=instrument_id,
                        as_of=effective_as_of,
                    )
                )

        results = await asyncio.gather(*(fetch(item) for item in request.instrument_ids))
        items = tuple(
            MarketBatchQuoteItemDTO(instrument_id=instrument_id, result=result)
            for instrument_id, result in zip(request.instrument_ids, results, strict=True)
        )
        failed_ids = tuple(item.instrument_id for item in items if not item.result.ok)
        warning_items: list[WarningInfo] = []
        if failed_ids:
            warning_items.append(
                WarningInfo(
                    code="BATCH_QUOTE_ITEMS_FAILED",
                    message="One or more requested quotes failed; inspect each item result.",
                    details={"instrument_ids": failed_ids},
                )
            )
        degraded_ids = tuple(
            item.instrument_id
            for item in items
            if item.result.ok and item.result.degraded
        )
        if degraded_ids:
            warning_items.append(
                WarningInfo(
                    code="BATCH_QUOTE_ITEMS_DEGRADED",
                    message="One or more requested quotes are degraded; inspect each item result.",
                    details={"instrument_ids": degraded_ids},
                )
            )
        warnings = tuple(warning_items)
        sources = tuple(dict.fromkeys(source for result in results for source in result.sources))
        return ToolEnvelope.success(
            request_id=request_id,
            market=None,
            as_of=effective_as_of,
            fetched_at=max(result.fetched_at for result in results),
            freshness=max(
                (result.freshness for result in results),
                key=lambda value: FRESHNESS_ORDER[value],
            ),
            sources=sources,
            data=MarketBatchQuotesDTO(
                items=items,
                total_requested=len(items),
                succeeded=len(items) - len(failed_ids),
                failed=len(failed_ids),
            ),
            degraded=bool(failed_ids) or any(result.degraded for result in results),
            warnings=warnings,
        )

    async def get_market_bars(self, request: MarketGetBarsInput) -> ToolEnvelope[Any]:
        return await self._shared_read(request)

    async def _bars(self, request: MarketGetBarsInput) -> ToolEnvelope[Any]:
        request_id, effective_as_of = self._begin(request.as_of)
        try:
            if request.instrument_id == WTI_MAIN_INSTRUMENT_ID and self._wti_daily_bars is not None:
                return await self._wti_daily_bars.get(request, request_id, effective_as_of)
            instrument = await self._instrument_access.get(
                request.instrument_id, as_of=effective_as_of
            )
            if instrument.market is Market.DCE:
                raise _DCE_QUOTE_BARS_UNAVAILABLE
            if _is_otc_spot_or_cfd(instrument):
                adjustment = request.adjustment
                if adjustment is None:
                    adjustment = AdjustmentMethod.NONE
                return await self._otc_bars(
                    request_id,
                    effective_as_of,
                    instrument,
                    start=request.start,
                    end=request.end,
                    interval=request.interval,
                    adjustment=adjustment,
                    offer_side=_parse_offer_side(request.offer_side),
                )
            result = await self._us.get_market_bars(
                request.model_copy(update={"as_of": effective_as_of})
            )
            if result.ok:
                return result
            # Preserve the source failure. Only a verified exchange calendar can
            # establish that the requested date range contains no session.
            codes = {error.code for error in result.errors}
            reason = "SOURCE_FAILURE"
            if "DATA_CONTRACT_ERROR" in codes:
                reason = "DATA_CONTRACT"
            elif "NO_MARKET_DATA" in codes:
                reason = "COVERAGE_UNAVAILABLE"
                if (
                    self._us_calendar
                    and instrument.market is Market.US
                    and instrument.asset_type in {AssetType.EQUITY, AssetType.ETF}
                ):
                    try:
                        end = datetime.combine(request.end, datetime.max.time(), tzinfo=UTC)
                        session = self._us_calendar.session_on_or_before(end)
                        if session and session.session_date < request.start:
                            reason = "NO_SESSION"
                    except Exception:
                        pass  # Calendar bounds or optional dependency unavailable.
            return result.model_copy(
                update={
                    "errors": tuple(
                        e.model_copy(update={"details": {**e.details, "bars_reason": reason}})
                        for e in result.errors
                    )
                }
            )
        except Exception as exc:  # noqa: BLE001 — envelope boundary
            return self._exception_failure(request_id, effective_as_of, exc)

    async def get_market_context(self, request: MarketGetContextInput) -> ToolEnvelope[Any]:
        request_id, effective_as_of = self._begin(request.as_of)
        try:
            if request.operation == "us_market":
                return await self._us.get_market_context(
                    request.model_copy(update={"as_of": effective_as_of})
                )
            raise DataContractError(
                "unsupported market_get_context operation",
                details={"operation": request.operation},
            )
        except Exception as exc:  # noqa: BLE001 — envelope boundary
            return self._exception_failure(request_id, effective_as_of, exc)

    def _begin(self, as_of: datetime | None) -> tuple[str, datetime]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        effective_as_of = self._clock.now() if as_of is None else as_of
        return request_id, effective_as_of

    async def _otc_quote(
        self,
        request_id: str,
        effective_as_of: datetime,
        instrument: Instrument,
    ) -> ToolEnvelope[Any]:
        if self._commodity_spot is None:
            raise NoMarketData(
                "commodity spot service is not configured",
                details={"code": "PROVIDER_NOT_CONFIGURED"},
            )
        result = await self._commodity_spot.get_quote(instrument, as_of=effective_as_of)
        if not result.ok or result.data is None:
            return self._service_failure(
                request_id,
                effective_as_of,
                result.error
                or NoMarketData(
                    "commodity spot quote unavailable",
                    details={"code": "NO_MARKET_DATA"},
                ),
                warnings=result.warnings,
                market=instrument.market,
            )
        return ToolEnvelope.success(
            request_id=request_id,
            market=instrument.market,
            as_of=effective_as_of,
            fetched_at=result.meta.fetched_at if result.meta else self._clock.now(),
            freshness=result.meta.freshness if result.meta else Freshness.UNKNOWN,
            sources=provider_sources(result.meta),
            data=result.data,
            degraded=(
                result.meta is None
                or result.meta.freshness is not Freshness.FRESH
                or bool(result.warnings)
            ),
            warnings=result.warnings,
        )

    async def _otc_bars(
        self,
        request_id: str,
        effective_as_of: datetime,
        instrument: Instrument,
        *,
        start: date,
        end: date,
        interval: USBarInterval,
        adjustment: AdjustmentMethod,
        offer_side: OfferSide,
    ) -> ToolEnvelope[Any]:
        if self._commodity_spot is None:
            raise NoMarketData(
                "commodity spot service is not configured",
                details={"code": "PROVIDER_NOT_CONFIGURED"},
            )
        if adjustment is not AdjustmentMethod.NONE:
            raise DataContractError(
                "OTC spot/CFD bars require adjustment=none",
                details={"field": "adjustment", "rule": "none_only"},
            )
        result = await self._commodity_spot.get_bars(
            instrument,
            start=start,
            end=end,
            interval=interval,
            as_of=effective_as_of,
            offer_side=offer_side,
            adjustment=AdjustmentMethod.NONE,
        )
        if not result.ok or result.data is None:
            return self._service_failure(
                request_id,
                effective_as_of,
                result.error
                or NoMarketData(
                    "commodity spot bars unavailable",
                    details={"code": "NO_MARKET_DATA"},
                ),
                warnings=result.warnings,
                market=instrument.market,
            )
        return ToolEnvelope.success(
            request_id=request_id,
            market=instrument.market,
            as_of=effective_as_of,
            fetched_at=result.meta.fetched_at if result.meta else self._clock.now(),
            freshness=result.meta.freshness if result.meta else Freshness.UNKNOWN,
            sources=provider_sources(result.meta),
            data=result.data,
            degraded=(
                result.meta is None
                or result.meta.freshness is not Freshness.FRESH
                or bool(result.warnings)
            ),
            warnings=result.warnings,
        )


    def _service_failure(
        self,
        request_id: str,
        effective_as_of: datetime,
        error: TradingPartnerError,
        *,
        warnings: tuple[WarningInfo, ...] = (),
        market: Market | None = Market.US,
    ) -> ToolEnvelope[Any]:
        return ToolEnvelope.failure(
            request_id=request_id,
            market=market,
            as_of=effective_as_of,
            fetched_at=self._clock.now(),
            freshness=Freshness.UNKNOWN,
            sources=(),
            errors=[to_error_info(error, self._secret_redactor)],
            degraded=True,
            warnings=warnings,
            data=None,
        )

    def _exception_failure(
        self,
        request_id: str,
        effective_as_of: datetime,
        exc: BaseException,
        *,
        market: Market | None = Market.US,
    ) -> ToolEnvelope[Any]:
        error: ErrorInfo
        if isinstance(exc, TradingPartnerError):
            error = to_error_info(exc, self._secret_redactor)
        else:
            error = to_error_info_from_exception(exc, self._secret_redactor)
        return ToolEnvelope.failure(
            request_id=request_id,
            market=market,
            as_of=effective_as_of,
            fetched_at=self._clock.now(),
            freshness=Freshness.UNKNOWN,
            sources=(),
            errors=[error],
            degraded=True,
            warnings=(),
            data=None,
        )


__all__ = ["MarketToolCoordinator"]
