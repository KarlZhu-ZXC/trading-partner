"""Private, read-only note position preview; never part of public MCP."""

from datetime import date
from decimal import Decimal
from typing import cast

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from bootstrap import ApplicationContainer
from domain.portfolio.staged_position_preview import PositionStage
from interfaces.console._shared import preview_response

router = APIRouter()


class PositionPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=200)
    price: Decimal = Field(gt=0, max_digits=28, decimal_places=12)
    target_percent: Decimal = Field(ge=0, le=100, max_digits=16, decimal_places=12)
    stress_price: Decimal | None = Field(default=None, ge=0, max_digits=28, decimal_places=12)

    @field_validator("price", "target_percent", "stress_price", mode="before")
    @classmethod
    def exact_decimal_strings(cls, value: object) -> object:
        if value is not None and (not isinstance(value, str) or len(value) > 64):
            raise ValueError("Use a bounded decimal string")
        return value


class PositionStageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    price: Decimal = Field(gt=0, max_digits=28, decimal_places=12)
    target_percent: Decimal = Field(ge=0, le=100, max_digits=16, decimal_places=12)
    stress_price: Decimal | None = Field(default=None, ge=0, max_digits=28, decimal_places=12)
    condition: str = Field(default="", max_length=1000)

    @field_validator("price", "target_percent", "stress_price", mode="before")
    @classmethod
    def exact_decimal_strings(cls, value: object) -> object:
        return PositionPreviewRequest.exact_decimal_strings(value)


class StagedPositionPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=200)
    stages: list[PositionStageRequest] = Field(min_length=1, max_length=3)


@router.get("/api/note-desk/{revision_id}/position-context")
async def position_context(
    request: Request, revision_id: str, through: date | None = None,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Exact note/account context is unavailable.",
        container.services.note_position_preview.context,
        revision_id,
        through,
    )


@router.get("/api/note-desk/{revision_id}/conclusion-snapshot")
async def conclusion_snapshot(
    request: Request,
    revision_id: str,
    journal_id: str = Query(min_length=1, max_length=128),
    snapshot_id: str = Query(min_length=1, max_length=128),
    cutoff_decision_id: str | None = Query(default=None, min_length=1, max_length=128),
) -> JSONResponse:
    services = cast(ApplicationContainer, request.app.state.container).services

    def read() -> dict[str, object]:
        reference, saved_at, cutoff = services.note_desk.conclusion_position_source(
            revision_id, decision_id=cutoff_decision_id, journal_id=journal_id,
            snapshot_id=snapshot_id,
        )
        return {
            "note_revision_id": revision_id, "journal_id": journal_id,
            "cutoff_decision_id": cutoff_decision_id, "cutoff": cutoff,
            "instrument_id": reference.instrument_id,
            "account": services.note_position_preview.saved_source(
                revision_id, reference, saved_at=saved_at,
            ),
        }

    return await preview_response("The cited account snapshot is unavailable.", read)


@router.post("/api/note-desk/{revision_id}/position-preview")
async def position_preview(
    request: Request,
    revision_id: str,
    body: PositionPreviewRequest,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Preview inputs or source context are unavailable.",
        container.services.note_position_preview.preview,
        revision_id,
        **body.model_dump(),
    )


@router.post("/api/note-desk/{revision_id}/staged-position-preview")
async def staged_position_preview(
    request: Request,
    revision_id: str,
    body: StagedPositionPreviewRequest,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Staged preview inputs or source context are unavailable.",
        container.services.note_position_preview.staged_preview,
        revision_id,
        snapshot_id=body.snapshot_id,
        instrument_id=body.instrument_id,
        stages=tuple(PositionStage(**stage.model_dump()) for stage in body.stages),
    )
