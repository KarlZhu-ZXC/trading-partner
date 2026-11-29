"""Secret-safe ordered key selection for Alpha Vantage adapters."""

from __future__ import annotations

from collections.abc import Sequence
from threading import Lock

from domain.common.enums import VendorId
from domain.common.errors import (
    ProviderEntitlementError,
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderUnavailableError,
    TradingPartnerError,
)


class AlphaVantageKeyPool:
    """Keep one active key and expose each configured key at most once per request."""

    __slots__ = ("_active_index", "_keys", "_lock")

    def __init__(self, keys: Sequence[str] = ()) -> None:
        normalized: list[str] = []
        for raw in keys:
            key = raw.strip()
            if key and key not in normalized:
                normalized.append(key)
        self._keys = tuple(normalized)
        self._active_index = 0
        self._lock = Lock()

    @property
    def size(self) -> int:
        return len(self._keys)

    def is_configured(self) -> bool:
        return bool(self._keys)

    def ordered_candidates(self) -> tuple[tuple[int, str], ...]:
        """Return the active key first, followed by the remaining keys in order."""
        with self._lock:
            start = self._active_index
        return tuple(
            (index, self._keys[index]) for index in ((*range(start, self.size), *range(0, start)))
        )

    def mark_success(self, index: int) -> None:
        if index < 0 or index >= self.size:
            raise IndexError("Alpha Vantage key index is out of range")
        with self._lock:
            self._active_index = index

    def __repr__(self) -> str:
        return f"AlphaVantageKeyPool(size={self.size})"


def alpha_vantage_notice_error(notice: str, *, operation: str) -> TradingPartnerError:
    """Classify provider prose without returning or persisting the raw notice."""
    lowered = notice.casefold()
    details = {"vendor": VendorId.ALPHA_VANTAGE.value, "operation": operation}
    rate_limit_markers = ("rate limit", "requests per day", "call frequency")
    if any(marker in lowered for marker in rate_limit_markers):
        return ProviderRateLimitError(
            "Alpha Vantage rate limited", details={**details, "error_type": "rate_limit"}
        )
    if "premium endpoint" in lowered or "requires a premium subscription" in lowered:
        return ProviderEntitlementError(
            "Alpha Vantage requires access to this premium endpoint",
            details={**details, "error_type": "entitlement"},
        )
    if "api key" in lowered or "apikey" in lowered:
        return ProviderNotConfigured(
            "Alpha Vantage API key invalid or missing", details={**details, "error_type": "api_key"}
        )
    return ProviderUnavailableError(
        "Alpha Vantage returned an informational notice",
        details={**details, "error_type": "notice"},
    )
