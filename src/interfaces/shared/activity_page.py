"""Reuse bounded reads for continuations of the same SQLite generation."""

from copy import deepcopy
from dataclasses import dataclass
from datetime import date
from time import monotonic
from typing import Any

from application.services.activity_review_service import ActivityReviewService
from interfaces.shared.durable_page import durable_page, durable_slice, page_offset


@dataclass(frozen=True)
class ActivityWindow:
    scope: tuple[object, ...]
    expires: float
    version: str
    report: dict[str, Any]
    size: int


def recent_windows[T: ActivityWindow](
    window: T, previous: tuple[T, ...], budget: int
) -> tuple[T, ...]:
    """Publish up to three snapshots, sharing the original transport budget."""
    keep = [window]
    remaining = budget - window.size
    for old in previous:
        if (
            old.scope[:-1] != window.scope[:-1]
            and old.expires > monotonic()
            and old.size <= remaining
        ):
            keep.append(old)
            remaining -= old.size
            if len(keep) == 3:
                break
    return tuple(keep)


class ActivityPages:
    def __init__(self) -> None:
        self._windows: tuple[ActivityWindow, ...] = ()

    def read(
        self,
        service: ActivityReviewService,
        *,
        through: date | None,
        days: int,
        cursor: str | None,
        limit: int,
    ) -> dict[str, Any]:
        offset = page_offset(cursor)
        before = service.continuation_generation()
        scope = service, through, days, before
        if cursor and before:
            for cached in self._windows:
                if (
                    scope == cached.scope
                    and monotonic() < cached.expires
                    and cursor.split(".")[1] == cached.version
                    and offset < len(cached.report["actions"])
                ):
                    return deepcopy(
                        durable_slice(
                            cached.report,
                            "actions",
                            cached.version,
                            offset,
                            limit,
                        )
                    )

        report = service.read(through=through, days=days)
        page = durable_page(
            report,
            "actions",
            cursor,
            limit,
            scope=(
                "activity_review",
                days,
                through,
                {k: v for k, v in report.items() if k not in {"actions", "window_end"}},
            ),
        )
        # The transport can shorten even a one-page report to meet its byte budget.
        if (
            before
            and 1 < len(report["actions"]) <= 12000
            and before == service.continuation_generation()
        ):
            window = ActivityWindow(
                scope,
                monotonic() + 60,
                page["page_version"],
                report,
                len(report["actions"]),
            )
            self._windows = recent_windows(window, self._windows, 12000)
            return deepcopy(page)
        return page
