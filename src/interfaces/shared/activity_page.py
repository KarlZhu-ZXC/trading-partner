"""Reuse a single bounded, immutable read for continuations of the same SQLite generation."""

from copy import deepcopy
from dataclasses import dataclass
from datetime import date
from time import monotonic
from typing import Any

from application.services.activity_review_service import ActivityReviewService
from interfaces.shared.durable_page import durable_page, durable_slice, page_offset


@dataclass(frozen=True)
class _Archive:
    scope: tuple[object, ...]
    expires: float
    version: str
    result: dict[str, Any]


class ActivityPages:
    def __init__(self) -> None:
        self._archive: _Archive | None = None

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
        cached = self._archive
        if (
            cursor
            and cached
            and before
            and scope == cached.scope
            and monotonic() < cached.expires
            and cursor.split(".")[1] == cached.version
            and offset < len(cached.result["actions"])
        ):
            return deepcopy(durable_slice(cached.result, "actions", cached.version, offset, limit))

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
            self._archive = _Archive(scope, monotonic() + 60, page["page_version"], report)
            return deepcopy(page)
        return page
