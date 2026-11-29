"""Console-only exact Catalyst outcome reviews; reads never run providers or models."""

from typing import cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from application.dto.catalyst_impact_review import CatalystImpactInput
from application.services.catalyst_impact_review_service import CatalystImpactNotSaved
from bootstrap import ApplicationContainer
from domain.common.errors import DuplicateIdempotencyKey, TradingPartnerError
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


def _response(data: object) -> JSONResponse:
    return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})


def _error(error: TradingPartnerError) -> HTTPException:
    message = "The exact event or saved valuation is unavailable. Your draft is preserved."
    if isinstance(error, DuplicateIdempotencyKey):
        message = "This save key belongs to different content. The existing note was preserved."
    return HTTPException(
        status_code=409,
        detail={"message": message, "save_state": "NOT_SAVED"}
        if isinstance(error, CatalystImpactNotSaved)
        else message,
    )


@router.get("/api/agenda/{agenda_item_id}/impact")
async def context(
    request: Request, agenda_item_id: str, version: int = Query(ge=1)
) -> JSONResponse:
    service = cast(
        ApplicationContainer, request.app.state.container
    ).services.catalyst_impact_reviews
    try:
        return _response(await run_sync_read(service.context, agenda_item_id, version))
    except TradingPartnerError as error:
        raise _error(error) from None


@router.post("/api/agenda/{agenda_item_id}/impact/receipt")
async def receipt(request: Request, agenda_item_id: str, body: CatalystImpactInput) -> JSONResponse:
    service = cast(
        ApplicationContainer, request.app.state.container
    ).services.catalyst_impact_reviews
    try:
        return _response(await run_sync_read(service.receipt, agenda_item_id, body))
    except TradingPartnerError as error:
        raise _error(error) from None


@router.post("/api/agenda/{agenda_item_id}/impact")
async def save(request: Request, agenda_item_id: str, body: CatalystImpactInput) -> JSONResponse:
    service = cast(
        ApplicationContainer, request.app.state.container
    ).services.catalyst_impact_reviews
    try:
        return _response(service.save(agenda_item_id, body))
    except TradingPartnerError as error:
        raise _error(error) from None
