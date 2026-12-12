"""Time contracts: all persisted and envelope timestamps must be timezone-aware."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from domain.common.errors import DataContractError


def require_exact_date(value: object, *, field: str) -> date:
    """Require a date for a calendar-day input."""
    if type(value) is not date:
        raise DataContractError(
            f"{field} must be a date (not datetime)",
            details={"field": field, "rule": "exact_date_type"},
        )
    return value


def require_aware_datetime(value: datetime, *, field_name: str = "datetime") -> datetime:
    """Reject naive datetimes; return the same aware datetime."""
    if not isinstance(value, datetime):
        raise DataContractError(
            f"{field_name} must be a datetime",
            details={"field": field_name, "type": type(value).__name__},
        )
    if value.tzinfo is None or value.utcoffset() is None:
        raise DataContractError(
            f"{field_name} must be timezone-aware ISO 8601 datetime",
            details={"field": field_name},
        )
    return value


def ensure_utc(value: datetime) -> datetime:
    """Normalize an aware datetime to UTC."""
    aware = require_aware_datetime(value)
    return aware.astimezone(UTC)


def elapsed_seconds(start: datetime, end: datetime) -> int | Decimal:
    """Elapsed time between instants, retaining the exact fraction at policy boundaries."""
    elapsed = ensure_utc(end) - ensure_utc(start)
    seconds = elapsed // timedelta(seconds=1)
    if not elapsed.microseconds:
        return seconds
    microseconds = seconds * 1_000_000 + elapsed.microseconds
    return Decimal(f"{microseconds}e-6")
