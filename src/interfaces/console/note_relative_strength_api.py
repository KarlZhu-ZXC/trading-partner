"""Console-only explicit market comparison for an exact FULL note revision."""

from decimal import Decimal
from typing import cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from application.dto.note_relative_strength import NoteRelativeStrengthInput
from bootstrap import ApplicationContainer
from domain.common.errors import TradingPartnerError
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


def _response(data: object) -> JSONResponse:
    return JSONResponse(
        {
            "data": jsonable_encoder(
                data, custom_encoder={Decimal: lambda value: format(value, "f")}
            )
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/note-desk/{revision_id}/relative-strength-instruments")
async def instruments(
    request: Request,
    revision_id: str,
    query: str = Query(min_length=1, max_length=80),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.note_relative_strength.instruments, revision_id, query
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409, detail="Exact note/instrument context is unavailable."
        ) from None
    return _response(data)


@router.post("/api/note-desk/{revision_id}/relative-strength")
async def relative_strength(
    request: Request,
    revision_id: str,
    body: NoteRelativeStrengthInput,
    at_note_observation: bool = False,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await container.services.note_relative_strength.compare(
            revision_id, body, at_note_observation=at_note_observation,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409, detail="Comparison pair or exact note context is unavailable."
        ) from None
    return _response(data)
