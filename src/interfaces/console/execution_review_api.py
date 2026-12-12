"""Manual behavior reviews, cycle corrections and explicit activity annotations."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import Field, ValidationError

from application.dto.account_transactions import TradeCycleQueryInput
from application.dto.activity_annotations import ActivityAnnotationAppendInput
from application.dto.behavior_review import BehaviorReviewRunInput
from application.dto.trade_cycle_overrides import TradeCycleOverrideAppendInput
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


class ActivityAnnotationRequest(ConsoleRequestModel):
    provider: str = Field(min_length=1, max_length=64)
    account_ref: str = Field(min_length=1, max_length=128)
    provider_transaction_id: str = Field(min_length=1, max_length=256)
    status: str = Field(min_length=1, max_length=64)
    classification: str | None = Field(default=None, min_length=1, max_length=64)
    order_intent_id: str | None = Field(default=None, min_length=1, max_length=128)
    decision_id: str | None = Field(default=None, min_length=1, max_length=128)
    trade_plan_id: str | None = Field(default=None, min_length=1, max_length=128)
    trade_plan_version: int | None = Field(default=None, ge=1)
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)
    note: str | None = Field(default=None, min_length=1, max_length=2_000)
    expected_version: int | None = Field(default=None, ge=0)
    idempotency_key: str = Field(min_length=1, max_length=200)
    authorization_note: str = Field(min_length=1, max_length=4_000)


class TradeCycleOverrideRequest(ConsoleRequestModel):
    root_cycle_id: str = Field(min_length=1, max_length=160)
    operation: Literal["SPLIT", "MERGE", "RELINK"]
    cycle_ids: tuple[str, ...]
    activity_ids: tuple[str, ...] = ()
    split_groups: tuple[tuple[str, ...], ...] = ()
    target_cycle_id: str | None = Field(default=None, min_length=1, max_length=160)
    note: str | None = Field(default=None, min_length=1, max_length=2_000)
    expected_version: int | None = Field(default=None, ge=0)
    idempotency_key: str = Field(min_length=1, max_length=200)
    authorization_note: str = Field(min_length=1, max_length=4_000)


class BehaviorReviewRequest(ConsoleRequestModel):
    period_kind: Literal["WEEKLY", "MONTHLY", "QUARTERLY"]
    period_start: datetime
    period_end: datetime
    strategy_code: str | None = Field(default="strategy_v1", min_length=1, max_length=128)
    instrument_ids: tuple[str, ...] = ()
    cycle_ids: tuple[str, ...] = ()
    decision_ids: tuple[str, ...] = ()
    retro_run_ids: tuple[str, ...] = ()
    retro_review_ids: tuple[str, ...] = ()
    review_item_source_keys: tuple[str, ...] = ()
    subject_ids: tuple[str, ...] = ()
    action_items: tuple[dict[str, Any], ...] = ()
    source_read_complete: bool = True
    source_error_code: str | None = Field(default=None, min_length=1, max_length=160)
    idempotency_key: str = Field(min_length=1, max_length=200)


def _trade_cycle_override_input(
    payload: TradeCycleOverrideRequest,
) -> TradeCycleOverrideAppendInput:
    return TradeCycleOverrideAppendInput.model_validate(
        {**payload.model_dump(), "actor": "user", "algorithm_version": "trade_cycle_v1"}
    )


def _trade_cycle_override_projection(request: Request) -> Any:
    return _container(request).services.account_transactions.project_trade_cycles_for_override(
        TradeCycleQueryInput(limit=500)
    )


@router.get("/api/behavior-reviews/observations/{observation_id}/previous")
async def previous_behavior_observation(request: Request, observation_id: str) -> JSONResponse:
    value = await run_sync_read(
        _container(request).services.behavior_reviews.previous_observation, observation_id,
    )
    if value is None:
        raise HTTPException(
            status_code=404, detail="The saved previous observation is unavailable.",
        )
    return JSONResponse(
        {"data": value.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


@router.get("/api/behavior-reviews/observations/{observation_id}/review-item")
async def behavior_review_item_source(
    request: Request, observation_id: str, source_index: int = Query(ge=0),
) -> JSONResponse:
    value = await run_sync_read(
        _container(request).services.behavior_reviews.review_item_source,
        observation_id, source_index,
    )
    if value is None:
        raise HTTPException(status_code=404, detail="The saved Review Item source is unavailable.")
    observed_at, item, observed_status = value
    return JSONResponse(
        {"data": {
            "observation_id": observation_id,
            "source_index": source_index,
            "observed_at": observed_at.isoformat(),
            "observed_status": observed_status.value if observed_status is not None else None,
            "item": item.model_dump(mode="json"),
        }},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/behavior-reviews")
async def run_behavior_review(request: Request, payload: BehaviorReviewRequest) -> dict[str, Any]:
    try:
        value = _container(request).services.behavior_reviews.run(
            BehaviorReviewRunInput.model_validate(payload.model_dump())
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409 if "IDEMPOTENCY" in error.code else 422,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return value.model_dump(mode="json")


@router.post("/api/trade-cycle-overrides/preview")
async def preview_trade_cycle_override(
    request: Request, payload: TradeCycleOverrideRequest
) -> dict[str, Any]:
    try:
        value = _container(request).services.trade_cycle_overrides.preview_revision(
            _trade_cycle_override_input(payload),
            projection=_trade_cycle_override_projection(request),
        )
    except (ValidationError, ValueError, TradingPartnerError) as error:
        raise HTTPException(
            status_code=422,
            detail={"code": "INPUT_VALIDATION_ERROR", "message": str(error)},
        ) from None
    return value.model_dump(mode="json")


@router.post("/api/trade-cycle-overrides")
async def append_trade_cycle_override(
    request: Request, payload: TradeCycleOverrideRequest
) -> dict[str, Any]:
    try:
        value = _container(request).services.trade_cycle_overrides.append_revision(
            _trade_cycle_override_input(payload),
            projection=_trade_cycle_override_projection(request),
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=(409 if "VERSION" in error.code or "IDEMPOTENCY" in error.code else 422),
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return value.model_dump(mode="json")


@router.post("/api/activity-annotations")
async def append_activity_annotation(
    request: Request, payload: ActivityAnnotationRequest
) -> dict[str, Any]:
    """Append one explicit activity classification or exact Decision/Plan link."""

    try:
        result = _container(request).services.activity_annotations.append_revision(
            ActivityAnnotationAppendInput.model_validate(
                {
                    **payload.model_dump(),
                    "actor": "user",
                }
            )
        )
    except ValidationError:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "INPUT_VALIDATION_ERROR",
                "message": "Activity annotation input is invalid",
            },
        ) from None
    except TradingPartnerError as error:
        status_code = (
            409
            if error.code
            in {
                "ACTIVITY_ANNOTATION_VERSION_CONFLICT",
                "IDEMPOTENCY_CONFLICT",
                "DUPLICATE_IDEMPOTENCY_KEY",
            }
            else 422
        )
        raise HTTPException(
            status_code=status_code,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return result.model_dump(mode="json")
