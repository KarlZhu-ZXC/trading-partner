"""Request validation, read responses and transport primitives shared by Console routers."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from domain.common.errors import TradingPartnerError
from interfaces.shared.durable_reads import run_sync_read


class ConsoleRequestModel(BaseModel):
    """Strict request body: unknown keys are rejected at the boundary."""

    model_config = ConfigDict(extra="forbid")


def failure_payload(code: str, message: str) -> dict[str, Any]:
    """One failed console capability without hiding sibling aggregates."""

    return {
        "ok": False,
        "data": None,
        "warnings": [],
        "errors": [{"code": code, "message": message}],
        "degraded": True,
    }


def canonical_subject_transport(value: Any) -> Any:
    """Translate public compatibility ``case_*`` fields for the internal Console BFF."""

    if isinstance(value, dict):
        aliases = {
            "case_id": "subject_id",
            "case_type": "subject_type",
            "linked_case_ids": "linked_subject_ids",
        }
        return {
            aliases.get(key, key): canonical_subject_transport(item) for key, item in value.items()
        }
    if isinstance(value, list):
        return [canonical_subject_transport(item) for item in value]
    return value


async def run_backup_inventory_read[T](request: Request, read: Callable[[], T]) -> T:
    """Keep backup inventory from occupying every durable-read slot."""
    state = request.app.state
    lock = getattr(state, "maintenance_read_lock", None)
    if lock is None:
        state.maintenance_read_lock = lock = asyncio.Lock()
    async with lock:
        return await run_sync_read(read)


async def preview_response[**P](
    conflict: str, read: Callable[P, object], /, *args: P.args, **kwargs: P.kwargs
) -> JSONResponse:
    """Serve a local preview with exact decimal strings and a safe conflict message."""
    try:
        data = await run_sync_read(read, *args, **kwargs)
    except TradingPartnerError:
        raise HTTPException(status_code=409, detail=conflict) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: str})},
        headers={"Cache-Control": "no-store"},
    )
