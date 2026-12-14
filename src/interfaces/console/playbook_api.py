"""Local owner-reviewed rule library, using the existing Journal append path."""

import asyncio
from typing import cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime

from application.dto.playbook import PlaybookSaveInput
from bootstrap import ApplicationContainer
from domain.common.errors import TradingPartnerError
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


@router.get("/api/playbook/versions")
async def versions(
    request: Request, offset: int = Query(default=0, ge=0), cutoff: AwareDatetime | None = None,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.journal
    try:
        data = await run_sync_read(service.playbook_versions, offset=offset, cutoff=cutoff)
    except TradingPartnerError:
        raise HTTPException(409, "Playbook versions are unavailable at this cutoff") from None
    return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})


@router.get("/api/playbook/versions/{version_id}/uses")
async def uses(request: Request, version_id: str, cutoff: AwareDatetime) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.journal
    try:
        data = await run_sync_read(service.playbook_uses, version_id, cutoff)
    except TradingPartnerError:
        raise HTTPException(409, "Playbook version unavailable at this cutoff") from None
    return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})


@router.get("/api/playbook/receipts/{request_id}")
async def receipt(request: Request, request_id: str) -> JSONResponse:
    if not request_id.startswith("console-playbook-") or len(request_id) != 53:
        raise HTTPException(422, "Invalid Playbook recovery identifier")
    service = cast(ApplicationContainer, request.app.state.container).services.journal
    version = await run_sync_read(service.playbook_receipt, request_id)
    return JSONResponse(
        {"request_id": request_id, "data": version.model_dump(mode="json") if version else None},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/playbook/versions")
async def save(request: Request, body: PlaybookSaveInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.journal
    try:
        version = await asyncio.to_thread(service.save_playbook, body)
    except TradingPartnerError:
        raise HTTPException(
            409,
            "The exact Playbook request could not be saved. Check its receipt before retrying.",
        ) from None
    return JSONResponse(
        {"request_id": body.idempotency_key, "data": version.model_dump(mode="json")},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/playbook/versions/{version_id}")
async def exact_version(
    request: Request, version_id: str, cutoff: AwareDatetime | None = None,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.journal
    try:
        version = await run_sync_read(service.playbook_version, version_id, cutoff)
    except TradingPartnerError:
        raise HTTPException(
            409, "The exact Playbook version is unavailable at this cutoff",
        ) from None
    return JSONResponse(
        {"data": version.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )
