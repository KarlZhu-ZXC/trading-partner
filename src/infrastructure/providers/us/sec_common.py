"""Shared SEC EDGAR infrastructure helpers (Phase 1G G2).

Infrastructure-only utilities for CIK padding, content-type
checks, and conservative filed-date visibility. Adapters may import these; they
must not be imported from domain/application.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Final

from domain.common.enums import VendorId
from domain.common.errors import (
    DataContractError,
    NoMarketData,
    ProviderRateLimitError,
    ProviderUnavailableError,
)

JSON_CONTENT_TYPES: Final[tuple[str, ...]] = (
    "application/json",
    "text/json",
    "text/plain",
    "*/*",
)

TICKERS_URL: Final[str] = "https://www.sec.gov/files/company_tickers.json"
COMPANYFACTS_PREFIX: Final[str] = "https://data.sec.gov/api/xbrl/companyfacts/"
SUBMISSIONS_PREFIX: Final[str] = "https://data.sec.gov/submissions/"
ARCHIVES_PREFIX: Final[str] = "https://www.sec.gov/Archives/edgar/data/"


def sec_contract(
    message: str,
    *,
    operation: str,
    rule: str,
    **extra: object,
) -> DataContractError:
    details: dict[str, object] = {
        "vendor": VendorId.SEC_EDGAR.value,
        "operation": operation,
        "rule": rule,
    }
    details.update(extra)
    return DataContractError(message, details=details)


def pad_cik(value: object) -> str | None:
    """Normalize a CIK to a zero-padded 10-digit string, or None if invalid."""
    if type(value) is int and not isinstance(value, bool) and value >= 0:
        raw = str(value)
    elif isinstance(value, str) and value.strip().isdigit():
        raw = value.strip()
    else:
        return None
    if len(raw) > 10:
        return None
    return raw.zfill(10)


def filed_visibility_utc(filed_date: date) -> datetime:
    """Conservative visibility when SEC provides only a filed calendar date.

    Company Facts lacks acceptance timestamps; treat facts as first visible at
    the next UTC midnight after the filed date.
    """
    return datetime(
        filed_date.year, filed_date.month, filed_date.day, tzinfo=UTC
    ) + timedelta(days=1)


def raise_for_sec_http_status(status_code: int, *, operation: str) -> None:
    if status_code == 429:
        raise ProviderRateLimitError(
            "SEC EDGAR rate limited",
            details={
                "vendor": VendorId.SEC_EDGAR.value,
                "operation": operation,
                "error_type": "rate_limit",
                "status_class": "4xx",
            },
        )
    if status_code in {401, 403}:
        raise ProviderUnavailableError(
            "SEC EDGAR access blocked",
            details={
                "vendor": VendorId.SEC_EDGAR.value,
                "operation": operation,
                "error_type": "blocked",
                "status_class": "4xx",
            },
        )
    if status_code == 404:
        raise NoMarketData(
            "SEC EDGAR resource not found",
            details={
                "vendor": VendorId.SEC_EDGAR.value,
                "operation": operation,
                "error_type": "not_found",
                "status_class": "4xx",
            },
        )
    if status_code < 200 or status_code >= 300:
        raise ProviderUnavailableError(
            "SEC EDGAR HTTP failure",
            details={
                "vendor": VendorId.SEC_EDGAR.value,
                "operation": operation,
                "error_type": "http_status",
                "status_class": f"{status_code // 100}xx",
            },
        )
