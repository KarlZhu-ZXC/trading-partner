"""Review digests, historical changes and explicit follow-up transitions."""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import Field, model_validator

from application.dto.quick_review import QuickReviewInput
from application.dto.review_item import ReviewItemTransitionInput
from domain.common.errors import TradingPartnerError
from interfaces.console._shared import (
    ConsoleRequestModel,
)
from interfaces.console.request_context import (
    _container,
    _sanitized_error,
)
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


class ConsoleReviewItemTransitionRequest(ConsoleRequestModel):
    status: Literal["ACKNOWLEDGED", "RESOLVED"]
    expected_version: int = Field(ge=1)
    resolution_note: str | None = Field(default=None, min_length=1, max_length=2_000)
    resolution_ref: str | None = Field(default=None, min_length=1, max_length=256)
    due_at: datetime | None = None
    idempotency_key: str = Field(min_length=1, max_length=200)
    authorization_note: str = Field(min_length=1, max_length=4_000)
    confirmation: Literal["review_item_update"]

    @model_validator(mode="after")
    def require_resolution_note(self) -> ConsoleReviewItemTransitionRequest:
        if self.status == "RESOLVED" and self.resolution_note is None:
            raise ValueError("RESOLVED ReviewItem requires resolution_note")
        return self


@router.get("/api/weekly-review")
async def weekly_review(request: Request) -> JSONResponse:
    result = await asyncio.to_thread(_container(request).services.weekly_review.get)
    return JSONResponse(content={"data": result.model_dump(mode="json")},
                        headers={"Cache-Control": "no-store"})


@router.get("/api/review-digest")
async def review_digest(request: Request) -> JSONResponse:
    result = await asyncio.to_thread(_container(request).services.today_review.get)
    return JSONResponse(content={"data": result.model_dump(mode="json")},
                        headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/quick-review")
async def quick_review(request: Request, subject_id: str) -> JSONResponse:
    try:
        result = await asyncio.to_thread(_container(request).services.quick_review.get, subject_id)
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.get("/api/research/{subject_id}/thesis-proposal-receipt")
async def thesis_proposal_receipt(
    request: Request,
    subject_id: str,
    key: Annotated[
        str, Query(pattern=r"^console-thesis-propose-(?:[0-9a-f]{32}|[0-9]{13}-[a-z0-9]{8})$")
    ],
) -> JSONResponse:
    receipt = await run_sync_read(
        _container(request).services.research_state.thesis_proposal_receipt, subject_id, key,
    )
    return JSONResponse(
        {"subject_id": subject_id, "key": key, "receipt": receipt},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/research/subject-creation-receipt")
async def subject_creation_receipt(
    request: Request,
    key: Annotated[str, Query(pattern=r"^console-subject-create-[0-9a-f]{32}$")],
) -> JSONResponse:
    receipt = await run_sync_read(
        _container(request).services.research_state.subject_creation_receipt, key,
    )
    return JSONResponse({"key": key, "receipt": receipt}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/quick-review/submissions/{idempotency_key}")
async def quick_review_submission_status(
    request: Request, subject_id: str, idempotency_key: str,
) -> JSONResponse:
    try:
        result = await asyncio.to_thread(
            _container(request).services.quick_review.submission_status,
            subject_id, idempotency_key,
        )
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/quick-review")
async def quick_review_submit(
    request: Request, subject_id: str, body: QuickReviewInput,
) -> JSONResponse:
    try:
        result = await asyncio.to_thread(
            _container(request).services.quick_review.submit, subject_id, body,
        )
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.get("/api/research/{subject_id}/calibration")
async def judgment_calibration(
    request: Request,
    subject_id: str,
    decision_id: str | None = None,
) -> JSONResponse:
    try:
        result = await asyncio.to_thread(
            _container(request).services.judgment_calibration.get,
            subject_id,
            decision_id=decision_id,
        )
        return JSONResponse(
            content={"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
        )
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.get("/api/research/{subject_id}/changes")
async def research_changes(
    request: Request,
    subject_id: str,
    baseline_decision_id: str | None = None,
    change_id: str | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=25, ge=1, le=100),
) -> JSONResponse:
    """Read a deterministic change projection; never refresh or confirm anything."""
    try:
        result = await asyncio.to_thread(
            _container(request).services.research_changes.get,
            subject_id,
            baseline_decision_id=baseline_decision_id,
            offset=offset,
            limit=limit,
            change_id=change_id,
        )
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None
    return JSONResponse(
        content={"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.get("/api/review-items")
def review_items(
    request: Request,
    subject_id: str | None = Query(default=None, min_length=1, max_length=128),
    limit: int = Query(default=100, ge=1, le=500),
    include_resolved: bool = False,
) -> dict[str, Any]:
    """Read materialized items without changing their source or human state."""
    service = _container(request).services.review_items
    items = (
        service.list_recent(subject_id=subject_id, limit=limit)
        if include_resolved
        else service.list_open(subject_id=subject_id, limit=limit)
    )
    metrics = service.metrics(subject_id=subject_id)
    return {
        "items": [item.model_dump(mode="json") for item in items],
        "total": (
            metrics.total_items
            if include_resolved
            else metrics.open_count + metrics.acknowledged_count
        ),
        "page_count": len(items),
        "metrics": metrics.model_dump(mode="json"),
        "generated_at": _container(request).context.clock.now(),
        "materialized_at": service.latest_observed_at(),
        "complete": (metrics.total_items if include_resolved else
                     metrics.open_count + metrics.acknowledged_count) <= len(items),
    }


@router.post("/api/review-items/{review_item_id}/transition")
def transition_review_item(
    review_item_id: str,
    payload: ConsoleReviewItemTransitionRequest,
    request: Request,
) -> dict[str, Any]:
    """Apply one explicit, versioned human acknowledgement or resolution."""

    try:
        item = _container(request).services.review_items.transition(
            ReviewItemTransitionInput(
                review_item_id=review_item_id,
                status=payload.status,
                expected_version=payload.expected_version,
                actor="user",
                authorization_note=payload.authorization_note,
                resolution_note=payload.resolution_note,
                resolution_ref=payload.resolution_ref,
                due_at=payload.due_at,
                idempotency_key=payload.idempotency_key,
            )
        )
    except TradingPartnerError as error:
        status_code = 404 if error.code == "REVIEW_ITEM_NOT_FOUND" else 409
        raise HTTPException(
            status_code=status_code,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"item": item.model_dump(mode="json")}
