"""Private journal feedback on a durable activity. All POSTs use Console session validation."""

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date
from time import monotonic
from typing import Any, Literal, cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from application.dto.activity_reason import ActivityReasonInput
from application.services.activity_review_service import ActivityReviewService
from bootstrap import ApplicationContainer
from domain.common.errors import DataContractError, TradingPartnerError
from interfaces.shared.activity_page import ActivityWindow, recent_windows
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


_View = Literal["review", "cash", "timeline", "candidates"]


@dataclass(frozen=True)
class _Window(ActivityWindow):
    active: list[dict[str, Any]]
    cash: list[dict[str, Any]]


_WINDOW_BYTES = 16_000_000


def _window(
    request: Request, service: ActivityReviewService, days: int,
    through: date | None, version: str | None,
) -> _Window:
    generation = service.continuation_generation()
    scope = service, days, through, generation
    state = request.app.state
    if version and generation:
        for cached in getattr(state, "activity_windows", ()):
            if cached.scope == scope and cached.version == version and cached.expires > monotonic():
                return cast(_Window, cached)

    report = service.read(days=days, through=through, detail=True)
    # A ticking clock alone must not invalidate a continuation. Include all facts,
    # including revised reasons, coverage, account scope and historical cutoff day.
    content = json.dumps(
        [days, through, {k: v for k, v in report.items() if k != "window_end"}],
        sort_keys=True, default=str, ensure_ascii=False, separators=(",", ":"),
    ).encode()
    digest = hashlib.sha256(content).hexdigest()
    if version and version != digest:
        raise HTTPException(409, "Activity changed. Reload the first page.")
    window = _Window(
        scope, monotonic() + 60, digest, report, len(content),
        [a for a in report["actions"] if not a["cash_management"]],
        [a for a in report["actions"] if a["cash_management"]],
    )
    # First pages always read fresh. Publish an immutable snapshot. Concurrent
    # misses can evict one another but never mutate a continuation in use.
    if (
        generation and window.size <= _WINDOW_BYTES
        and generation == service.continuation_generation()
    ):
        state.activity_windows = recent_windows(
            window, getattr(state, "activity_windows", ()), _WINDOW_BYTES,
        )
    return window


def _timeline(row: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {key: row[key] for key in (
        "review_key", "provider", "account_ref", "instrument_id", "action", "currency",
        "quantity", "occurred_at", "feedback_history", "outcome", "linked_decisions",
    ) if key in row}
    if reason := row.get("reason"):
        result["reason"] = {"label": reason["label"], "adherence": reason.get("adherence")}
    if comparison := row.get("comparison"):
        result["comparison"] = {
            side: {"quantity": comparison[side]["quantity"]} for side in ("before", "after")
        }
    return result


def _project(window: _Window, view: _View, offset: int, size: int) -> dict[str, Any]:
    report = window.report
    if view == "timeline":
        return {
            "actions": [_timeline(row) for row in window.active],
            "judgments": report.get("judgments", []),
            "playbook_candidates": report["playbook_candidates"],
            "page_version": window.version,
        }

    rows = window.cash if view == "cash" else window.active
    if offset and offset >= len(rows):
        raise HTTPException(409, "Activity page unavailable. Reload the first page.")
    page = {
        "page_version": window.version, "offset": offset,
        "actions": rows[offset:offset + size],
    }
    if view == "review" and offset == 0:
        page.update({k: v for k, v in report.items() if k not in {
            "actions", "outcomes", "judgments", "playbook_candidates",
        }})
        page["active_count"] = len(rows)
        page["cash_count"] = len(window.cash)
        keys = {key for week in report["studies"]["weeks"] for key in week["sample_keys"]}
        page["samples"] = [
            {k: row[k] for k in ("review_key", "instrument_id", "action", "quantity")}
            for row in rows if row["review_key"] in keys
        ]
    return page


def _response(
    request: Request, days: int, through: date | None, view: _View,
    size: int | None, offset: int, version: str | None,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.activity_review
    if view == "candidates" or (view == "review" and size is None):
        data = service.read(days=days, through=through, detail=True)
        if view == "candidates":
            data = {"playbook_candidates": data["playbook_candidates"]}
    else:
        window = _window(request, service, days, through, version)
        data = _project(window, view, offset, size or 12)
    return JSONResponse(jsonable_encoder(data), headers={"Cache-Control": "no-store"})


@router.get("/api/activity-review")
async def activity_review(
    request: Request, days: int = Query(7, ge=1, le=92), through: date | None = None,
    view: _View = "review", page_size: int | None = Query(None, ge=1, le=50),
    offset: int = Query(0, ge=0),
    page_version: str | None = Query(None, pattern="^[a-f0-9]{64}$"),
) -> JSONResponse:
    if (offset or view in {"cash", "timeline"}) and not page_version:
        raise HTTPException(422, "Continuation requires the original page version.")
    if (view == "review" and page_version and not page_size) or (
        view in {"timeline", "candidates"} and (offset or page_size)
    ) or (view == "candidates" and page_version):
        raise HTTPException(422, "Unexpected activity page parameters.")
    try:
        return await run_sync_read(
            _response, request, days, through, view, page_size, offset, page_version,
        )
    except HTTPException:
        raise
    except DataContractError:
        raise HTTPException(422, "Choose an observed date in New York.") from None
    except Exception:
        raise HTTPException(503, "Saved activity is unavailable. Retry this window.") from None


def _locate(
    request: Request, key: str, days: int, through: date | None, version: str,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.activity_review
    rows = _window(request, service, days, through, version).active
    index = next((i for i, row in enumerate(rows) if row["review_key"] == key), None)
    return JSONResponse(
        {"page_version": version, "review_key": key, "index": index},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/activity-review/position/{key}")
async def activity_position(
    request: Request, key: str, days: int = Query(7, ge=1, le=92),
    through: date | None = None, page_version: str = Query(pattern="^[a-f0-9]{64}$"),
) -> JSONResponse:
    if not re.fullmatch("[a-f0-9]{64}", key):
        raise HTTPException(422, "Invalid review key.")
    try:
        return await run_sync_read(_locate, request, key, days, through, page_version)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(503, "Unable to locate this activity.") from None


@router.post("/api/activity-review/reasons")
async def confirm_reason(request: Request, body: ActivityReasonInput) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    reasons = container.services.activity_review.reasons
    if reasons is None:
        raise HTTPException(503, "Activity reasons are unavailable.")
    try:
        result = await asyncio.to_thread(reasons.save, body)
    except TradingPartnerError:
        raise HTTPException(409, "Reload the saved reason before submitting a change.") from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.get("/api/activity-review/reasons/{version_id}")
async def reason_detail(request: Request, version_id: str) -> JSONResponse:
    reasons = cast(
        ApplicationContainer, request.app.state.container
    ).services.activity_review.reasons
    if not reasons or not version_id.startswith("journal_") or len(version_id) > 128:
        raise HTTPException(404, "Reason unavailable.")
    try:
        data = await run_sync_read(reasons.detail, version_id)
    except TradingPartnerError:
        raise HTTPException(404, "Reason unavailable.") from None
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@router.get("/api/activity-review/receipts/{digest}")
async def activity_receipt(request: Request, digest: str) -> JSONResponse:
    reasons = cast(
        ApplicationContainer, request.app.state.container
    ).services.activity_review.reasons
    if not reasons or not re.fullmatch("[a-f0-9]{64}", digest):
        raise HTTPException(404, "Receipt unavailable.")
    try:
        data = await run_sync_read(reasons.receipt, digest)
    except TradingPartnerError:
        raise HTTPException(404, "Receipt unavailable.") from None
    except Exception:
        raise HTTPException(503, "Receipt lookup unavailable.") from None
    return JSONResponse(data, headers={"Cache-Control": "no-store"})
