"""Descriptive adjusted-close changes over a complete shared session window."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, localcontext
from typing import Any

from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime

ALGORITHM_VERSION = "adjusted_close_comparison_v1"


@dataclass(frozen=True, slots=True)
class RelativeClose:
    session_date: date
    close_at: datetime
    close: Decimal


def describe_adjusted_closes(
    rows: tuple[RelativeClose, ...] | None,
    sessions: tuple[tuple[date, datetime], ...],
) -> dict[str, Any]:
    expected = dict(sessions)
    result: dict[str, Any] = {
        "status": "UNAVAILABLE",
        "start_close": None,
        "end_close": None,
        "change_percent": None,
        "missing_dates": [],
        "warning_codes": [],
        "observations": 0,
    }
    if rows is None:
        result["warning_codes"] = ["DAILY_SOURCE_UNAVAILABLE"]
        return result
    seen: dict[date, RelativeClose] = {}
    prior: date | None = None
    for row in rows:
        if (
            not isinstance(row, RelativeClose)
            or type(row.session_date) is not date
            or row.session_date not in expected
            or row.session_date in seen
            or (prior is not None and row.session_date <= prior)
            or row.close_at != expected[row.session_date]
            or not isinstance(row.close, Decimal)
            or not row.close.is_finite()
            or row.close <= 0
            or abs(row.close.adjusted()) > 30
            or len(row.close.as_tuple().digits) > 64
        ):
            result["warning_codes"] = ["DAILY_SOURCE_INTEGRITY_INVALID"]
            return result
        seen[row.session_date] = row
        prior = row.session_date
    result["observations"] = len(seen)
    result["missing_dates"] = [day.isoformat() for day in expected if day not in seen]
    if result["missing_dates"]:
        result["warning_codes"] = ["COMPLETE_SESSION_WINDOW_REQUIRED"]
        return result
    first, last = seen[sessions[0][0]].close, seen[sessions[-1][0]].close
    with localcontext() as context:
        context.prec = 96
        try:
            change = ((last / first - 1) * 100).quantize(Decimal("0.000001"))
        except InvalidOperation:
            result["warning_codes"] = ["DAILY_SOURCE_INTEGRITY_INVALID"]
            return result
    result.update(status="AVAILABLE", start_close=first, end_close=last, change_percent=change)
    return result


def compare_adjusted_closes(
    subject: tuple[RelativeClose, ...] | None,
    benchmark: tuple[RelativeClose, ...] | None,
    *,
    sessions: tuple[tuple[date, datetime], ...],
    window: int,
    as_of: datetime,
) -> dict[str, Any]:
    """Require N+1 common closes for N intervals; never skip or fill a session."""
    require_aware_datetime(as_of, field_name="as_of")
    if type(window) is not int or window not in {20, 60} or len(sessions) != window + 1:
        raise DataContractError("A complete 20 or 60 interval session window is required")
    prior_day: date | None = None
    prior_close: datetime | None = None
    for day, close_at in sessions:
        require_aware_datetime(close_at, field_name="session.close_at")
        if (
            type(day) is not date
            or close_at > as_of
            or (prior_day is not None and day <= prior_day)
            or (prior_close is not None and close_at <= prior_close)
        ):
            raise DataContractError("Calendar session order/completion is unavailable")
        prior_day, prior_close = day, close_at
    a, b = (
        describe_adjusted_closes(subject, sessions),
        describe_adjusted_closes(benchmark, sessions),
    )
    available = a["status"] == b["status"] == "AVAILABLE"
    difference = None
    if available:
        with localcontext() as context:
            context.prec = 96
            difference = (
                (a["end_close"] / a["start_close"] - b["end_close"] / b["start_close"]) * 100
            ).quantize(Decimal("0.000001"))
    return {
        "status": "AVAILABLE" if available else "UNAVAILABLE",
        "window": window,
        "required_closes": window + 1,
        "start_date": sessions[0][0].isoformat(),
        "end_date": sessions[-1][0].isoformat(),
        "end_close_at": sessions[-1][1],
        "session_dates": [day.isoformat() for day, _ in sessions],
        "skipped_sessions": 0,
        "subject": a,
        "benchmark": b,
        "difference_percentage_points": difference,
        "algorithm_version": ALGORITHM_VERSION,
    }
