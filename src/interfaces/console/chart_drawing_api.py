"""Local Console-only chart-version reads and explicitly confirmed appends."""

from typing import cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from application.dto.chart_drawings import (
    ChartLiquiditySessionInput,
    ChartPrepareInput,
    ChartSaveInput,
    ChartScope,
    DecisionChartQuery,
)
from bootstrap import ApplicationContainer
from domain.common.errors import (
    DuplicateIdempotencyKey,
    ProviderNotConfigured,
    ProviderUnavailableError,
    TradingPartnerError,
)
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


@router.post("/api/chart-drawings/decision-archive/read")
async def decision_chart_archive(request: Request, body: DecisionChartQuery) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        return _response(await run_sync_read(service.decision_archive, body))
    except TradingPartnerError as error:
        raise _failure(error) from None


def _response(data: object) -> JSONResponse:
    return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})


def _failure(error: TradingPartnerError) -> HTTPException:
    # Never expose arbitrary provider, repository or private scope messages.
    message = "Chart context is unavailable. Keep your draft and retry the same action."
    if isinstance(error, DuplicateIdempotencyKey):
        message = "This save key belongs to different content. The existing version was preserved."
    elif str(error).startswith("The prepared snapshot expired."):
        message = (
            "Snapshot preparation expired. Keep your draft, then reopen a saved version "
            "or retrieve a new chart."
        )
    elif str(error).startswith(("This version exceeds", "This source snapshot exceeds")):
        message = (
            "The complete version exceeds the storage limit. Nothing was truncated or saved. "
            "Reduce drawing content."
        )
    elif str(error) in {
        "Every anchor must belong to a visible source bar.",
        "Historical cutoff is unavailable or outside this snapshot.",
        "The Research Subject does not match this Instrument.",
        "OpenD regular-session detail is unavailable.",
        "OpenD forward-adjusted daily history is unavailable.",
        "Select a retained daily liquidity event.",
        "Regular-session detail requires a US stock or ETF.",
        "The chart event has no verified regular-session close.",
        "OpenD reports a corporate action on this session.",
        "Complete OpenD minutes could not be reconciled to the daily bar.",
    }:
        message = str(error)
    return HTTPException(status_code=409, detail=message)


@router.post("/api/chart-drawings/prepare")
async def prepare_chart(request: Request, body: ChartPrepareInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        return _response(await service.prepare(body))
    except TradingPartnerError as error:
        raise _failure(error) from None


@router.post("/api/chart-drawings/liquidity-session/read")
async def liquidity_session(request: Request, body: ChartLiquiditySessionInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        return _response(await service.liquidity_session(body))
    except (ProviderNotConfigured, ProviderUnavailableError):
        raise HTTPException(
            status_code=409, detail="OpenD could not return regular-session evidence."
        ) from None
    except TradingPartnerError as error:
        raise _failure(error) from None


@router.post("/api/chart-drawings/versions")
async def save_chart_version(request: Request, body: ChartSaveInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        # Mutations retain the existing synchronous Console write ordering.
        return _response(service.save(body))
    except TradingPartnerError as error:
        raise _failure(error) from None


@router.get("/api/chart-drawings/versions")
async def chart_version_history(
    request: Request,
    instrument_id: str = Query(min_length=1, max_length=160),
    subject_id: str | None = Query(default=None, min_length=1, max_length=128),
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = Query(default=0, ge=0, le=10000),
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        return _response(
            await run_sync_read(
                service.list_versions,
                ChartScope(instrument_id=instrument_id, subject_id=subject_id),
                limit=limit,
                offset=offset,
            )
        )
    except TradingPartnerError as error:
        raise _failure(error) from None


@router.get("/api/chart-drawings/versions/{journal_id}")
async def open_chart_version(
    request: Request,
    journal_id: str,
    instrument_id: str = Query(min_length=1, max_length=160),
    subject_id: str | None = Query(default=None, min_length=1, max_length=128),
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.chart_drawings
    try:
        return _response(
            await run_sync_read(
                service.get_version,
                journal_id,
                ChartScope(instrument_id=instrument_id, subject_id=subject_id),
            )
        )
    except TradingPartnerError as error:
        raise _failure(error) from None
