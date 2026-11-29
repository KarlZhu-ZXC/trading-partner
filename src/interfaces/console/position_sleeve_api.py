"""Private body-scoped sleeve reads, previews and exact confirmation-gated saves."""

import asyncio
from datetime import date
from typing import Annotated, cast

from fastapi import APIRouter, HTTPException, Path, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime

from application.dto.position_sleeves import (
    SleevePreviewInput,
    SleeveSaveInput,
    SleeveSourceInput,
    SleeveSourceItemInput,
)
from bootstrap import ApplicationContainer
from domain.common.errors import TradingPartnerError
from interfaces.console._shared import preview_response

router = APIRouter()
ScopeHash = Annotated[str, Path(pattern=r"^[a-f0-9]{64}$")]
RequestId = Annotated[str, Path(pattern=r"^console-sleeve-[a-f0-9-]{36}$")]


@router.get("/api/portfolio/sleeves/context")
async def context(request: Request, through: date | None = None) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response("Saved sleeve choices are unavailable.", service.context, through)


@router.post("/api/portfolio/sleeves/read")
async def read(request: Request, body: SleeveSourceInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response("The saved position source is unavailable.", service.read, body)


@router.post("/api/portfolio/sleeves/preview")
async def preview(request: Request, body: SleevePreviewInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response(
        "Read the source again and check transfer dates and available shares.",
        service.preview, body,
    )


@router.post("/api/portfolio/sleeves/source-item")
async def source_item(request: Request, body: SleeveSourceItemInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response(
        "The exact item could not be verified against this sleeve source.",
        service.source_item, body,
    )


@router.get("/api/portfolio/sleeves/{scope_hash}/versions")
async def history(
    request: Request, scope_hash: ScopeHash, offset: int = Query(default=0, ge=0),
    as_of: AwareDatetime | None = None,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response("Saved sleeve history is unavailable.", service.history,
                                  scope_hash, offset, as_of)


@router.get("/api/portfolio/sleeves/receipts/{slot_hash}/{request_id}")
async def receipt(request: Request, slot_hash: ScopeHash, request_id: RequestId) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    return await preview_response("The sleeve receipt is unavailable.", service.receipt,
                                  "sleeve:" + slot_hash, request_id)


@router.post("/api/portfolio/sleeves/versions")
async def save(request: Request, body: SleeveSaveInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.position_sleeves
    try:
        result = await asyncio.to_thread(service.save, body)
    except TradingPartnerError:
        raise HTTPException(
            409, "Check the exact sleeve receipt and current source before retrying",
        ) from None
    return JSONResponse({"data": result}, headers={"Cache-Control": "no-store"})
