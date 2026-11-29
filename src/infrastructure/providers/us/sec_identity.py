"""Infrastructure-only SEC ticker → CIK identity resolution (Phase 1G G2).

Fetches the official company_tickers.json allowlisted endpoint and caches a
stable ticker→CIK10 map. Shared by filings and companyfacts adapters.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime
from typing import Final

from application.ports.http_transport import HttpRequest, HttpTransport
from domain.common.enums import VendorId
from domain.common.errors import DataContractError, NoMarketData
from infrastructure.providers.common.response_values import (
    content_type_matches,
    loads_json_decimal,
)
from infrastructure.providers.us.sec_common import (
    JSON_CONTENT_TYPES,
    TICKERS_URL,
    pad_cik,
    raise_for_sec_http_status,
    sec_contract,
)

_OPERATION: Final[str] = "company_tickers"
# Verified by the FY2024 10-K and the merger closing 8-K, respectively.
# SEC accessions 0000915912-25-000005 and 0001104659-26-097833.
_AVB_FILING_WINDOW = (date(2025, 2, 27), date(2026, 8, 17))
_AVB_CIK = "0000915912"


class SECIdentityResolver:
    """Resolve US equity tickers to zero-padded 10-digit CIKs."""

    def __init__(
        self,
        transport: HttpTransport,
        *,
        user_agent: str,
        timeout_seconds: float = 15.0,
    ) -> None:
        if transport is None:
            raise DataContractError(
                "transport is required",
                details={"field": "transport", "rule": "required"},
            )
        if not isinstance(user_agent, str) or not user_agent.strip():
            raise DataContractError(
                "user_agent is required",
                details={"field": "user_agent", "rule": "required"},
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
        self._user_agent = user_agent.strip()
        self._timeout_seconds = float(timeout_seconds)
        self._ticker_map: dict[str, str] | None = None
        self._lock = asyncio.Lock()

    async def resolve_cik(self, symbol: str, *, statement_cutoff: datetime | None = None) -> str:
        mapping = await self._load_ticker_map()
        symbol = symbol.strip().upper()
        cik = mapping.get(symbol)
        if symbol == "AVB" and statement_cutoff is not None:
            first, last = _AVB_FILING_WINDOW
            if first <= statement_cutoff.astimezone(UTC).date() <= last:
                if cik is not None and cik != _AVB_CIK:
                    raise NoMarketData(
                        "SEC ticker directory conflicts with the reviewed historical CIK",
                        details={"vendor": VendorId.SEC_EDGAR.value, "operation": "resolve_cik",
                                 "rule": "historical_identity_conflict"},
                    )
                return _AVB_CIK
        if cik is None:
            raise NoMarketData(
                "SEC EDGAR has no CIK for symbol",
                details={
                    "vendor": VendorId.SEC_EDGAR.value,
                    "operation": "resolve_cik",
                    "rule": "unknown_symbol",
                },
            )
        return cik

    async def _load_ticker_map(self) -> dict[str, str]:
        if self._ticker_map is not None:
            return self._ticker_map
        async with self._lock:
            if self._ticker_map is not None:
                return self._ticker_map
            response = await self._transport.send(
                HttpRequest(
                    method="GET",
                    url=TICKERS_URL,
                    params={},
                    headers={
                        "Accept": "application/json,text/plain,*/*",
                        "User-Agent": self._user_agent,
                    },
                    body=None,
                    timeout_seconds=self._timeout_seconds,
                )
            )
            raise_for_sec_http_status(response.status_code, operation=_OPERATION)
            if not content_type_matches(response.headers, JSON_CONTENT_TYPES):
                raise sec_contract(
                    "SEC EDGAR response Content-Type is not acceptable",
                    operation=_OPERATION,
                    rule="content_type",
                )
            payload = loads_json_decimal(response.body)
            if not isinstance(payload, dict):
                raise sec_contract(
                    "company_tickers payload must be an object",
                    operation=_OPERATION,
                    rule="contract_drift",
                )
            items: list[tuple[int, object]] = []
            for key, value in payload.items():
                if isinstance(key, str) and key.isdigit():
                    items.append((int(key), value))
                else:
                    items.append((10**12, value))
            items.sort(key=lambda pair: pair[0])
            mapping: dict[str, str] = {}
            for _idx, value in items:
                if not isinstance(value, dict):
                    continue
                ticker = value.get("ticker")
                cik_raw = value.get("cik_str")
                if not isinstance(ticker, str) or not ticker.strip():
                    continue
                cik = pad_cik(cik_raw)
                if cik is None:
                    continue
                key = ticker.strip().upper()
                if key not in mapping:
                    mapping[key] = cik
            if not mapping:
                raise sec_contract(
                    "company_tickers mapping is empty",
                    operation=_OPERATION,
                    rule="contract_drift",
                )
            self._ticker_map = mapping
            return mapping
