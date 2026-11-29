"""Shared HTTP, identity and metadata behavior for SEC research adapters."""

from __future__ import annotations

from datetime import datetime

from application.dto.provider_routing import ProviderResultMeta
from application.ports.clock import Clock
from application.ports.http_transport import HttpRequest, HttpResponse, HttpTransport
from domain.common.enums import (
    AssetType,
    CacheDisposition,
    DataCategory,
    Freshness,
    Market,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import DataContractError, ProviderNotConfigured
from domain.instruments.models import Instrument
from domain.market.session import infer_session_basic
from infrastructure.providers.common.adapter_guards import require_as_of
from infrastructure.providers.us.sec_common import raise_for_sec_http_status
from infrastructure.providers.us.sec_identity import SECIdentityResolver
from infrastructure.system.clock import SystemClock


class SECAdapter:
    _adapter_name: str

    def __init__(
        self,
        transport: HttpTransport,
        *,
        clock: Clock | None = None,
        enabled: bool = True,
        sec_user_agent: str | None = None,
        timeout_seconds: float = 15.0,
    ) -> None:
        if transport is None:
            raise DataContractError(
                "transport is required",
                details={"field": "transport", "rule": "required"},
            )
        if (
            not isinstance(timeout_seconds, (int, float))
            or isinstance(timeout_seconds, bool)
            or timeout_seconds <= 0
        ):
            raise DataContractError(
                "timeout_seconds must be a positive number",
                details={"field": "timeout_seconds", "rule": "positive"},
            )
        self._transport = transport
        self._clock = clock if clock is not None else SystemClock()
        self._enabled = bool(enabled)
        ua = sec_user_agent.strip() if isinstance(sec_user_agent, str) else ""
        self._sec_user_agent = ua or None
        self._timeout_seconds = float(timeout_seconds)
        self._identity: SECIdentityResolver | None = (
            SECIdentityResolver(
                transport,
                user_agent=self._sec_user_agent,
                timeout_seconds=self._timeout_seconds,
            )
            if self._sec_user_agent is not None
            else None
        )

    @property
    def vendor_id(self) -> VendorId:
        return VendorId.SEC_EDGAR

    @property
    def provider_name(self) -> str:
        return VendorId.SEC_EDGAR.value

    def is_configured(self) -> bool:
        return self._enabled and self._sec_user_agent is not None

    def _require_configured(self) -> None:
        if not self.is_configured():
            raise ProviderNotConfigured(
                f"{self._adapter_name} adapter is not configured",
                details={"vendor": self.vendor_id.value},
            )

    def _require_as_of(self, as_of: datetime) -> datetime:
        return require_as_of(as_of=as_of, clock_now=self._clock.now())

    def _require_us_equity(self, instrument: Instrument) -> str:
        if not isinstance(instrument, Instrument):
            raise DataContractError(
                "instrument must be Instrument",
                details={"field": "instrument", "rule": "type"},
            )
        if instrument.market is not Market.US:
            raise DataContractError(
                "instrument market must be US",
                details={"field": "instrument", "rule": "market"},
            )
        if instrument.asset_type is not AssetType.EQUITY:
            raise DataContractError(
                f"{self._adapter_name} supports US equity only",
                details={
                    "field": "instrument",
                    "rule": "asset_type",
                    "asset_type": instrument.asset_type.value,
                },
            )
        symbol = instrument.symbol.strip().upper()
        if not symbol:
            raise DataContractError(
                "instrument symbol must be non-blank",
                details={"field": "symbol", "rule": "non_blank"},
            )
        return symbol

    def _meta(
        self,
        *,
        category: DataCategory,
        as_of: datetime,
        fetched_at: datetime,
        warnings: tuple[str, ...] = (),
    ) -> ProviderResultMeta:
        try:
            session = infer_session_basic(
                Market.US, as_of, timezone="America/New_York"
            )
        except DataContractError:
            session = TradingSession.UNKNOWN
        if not isinstance(session, TradingSession):
            session = TradingSession.UNKNOWN
        return ProviderResultMeta(
            vendor=self.vendor_id,
            category=category,
            role=SourceRole.PRIMARY,
            as_of=as_of,
            fetched_at=fetched_at,
            freshness=Freshness.FRESH,
            session=session,
            latency_ms=None,
            cache_disposition=CacheDisposition.MISS,
            adjustment=None,
            data_delay_seconds=None,
            warnings=warnings,
        )

    async def _request(self, url: str, *, operation: str, accept: str) -> HttpResponse:
        assert self._sec_user_agent is not None
        response = await self._transport.send(
            HttpRequest(
                method="GET",
                url=url,
                params={},
                headers={"Accept": accept, "User-Agent": self._sec_user_agent},
                body=None,
                timeout_seconds=self._timeout_seconds,
            )
        )
        raise_for_sec_http_status(response.status_code, operation=operation)
        return response

    async def _resolve_cik(self, symbol: str, *, statement_cutoff: datetime | None = None) -> str:
        if self._identity is None:
            raise ProviderNotConfigured(
                f"{self._adapter_name} adapter is not configured",
                details={"vendor": self.vendor_id.value},
            )
        return await self._identity.resolve_cik(symbol, statement_cutoff=statement_cutoff)
