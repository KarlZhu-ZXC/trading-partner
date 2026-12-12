"""Read, compare and explicitly save valuation versions."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from application.dto.valuation import (
    ValuationCalculateInput,
    ValuationFilingComparisonInput,
    ValuationPriceComparisonInput,
    ValuationSaveInput,
    ValuationSourceInput,
)
from domain.common.errors import TradingPartnerError
from interfaces.console.request_context import (
    _container,
    _sanitized_error,
)

router = APIRouter()


@router.get("/api/research/{subject_id}/valuation")
async def valuation_history(request: Request, subject_id: str) -> JSONResponse:
    try:
        result = await asyncio.to_thread(_container(request).services.valuation.history, subject_id)
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/valuation/source")
async def valuation_source(
    request: Request, subject_id: str, body: ValuationSourceInput | None = None,
) -> JSONResponse:
    """Explicit financial read; no page-load Provider work or durable writes."""
    try:
        result = await _container(request).services.valuation.prepare(subject_id, body)
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/valuation/compare-filings")
async def valuation_compare_filings(
    request: Request, subject_id: str, body: ValuationFilingComparisonInput,
) -> JSONResponse:
    try:
        result = await _container(request).services.valuation.compare_filings(subject_id, body)
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/valuation/compare-prices")
async def valuation_compare_prices(
    request: Request, subject_id: str, body: ValuationPriceComparisonInput
) -> JSONResponse:
    try:
        result = await _container(request).services.valuation.compare_prices(subject_id, body)
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/valuation/calculate")
async def valuation_calculate(
    request: Request,
    subject_id: str,
    body: ValuationCalculateInput,
) -> JSONResponse:
    try:
        result = await asyncio.to_thread(
            _container(request).services.valuation.calculate,
            subject_id,
            body,
        )
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None


@router.post("/api/research/{subject_id}/valuation/versions")
async def valuation_save(
    request: Request,
    subject_id: str,
    body: ValuationSaveInput,
) -> JSONResponse:
    try:
        result = await asyncio.to_thread(
            _container(request).services.valuation.save,
            subject_id,
            body,
        )
        return JSONResponse(content={"data": result}, headers={"Cache-Control": "no-store"})
    except TradingPartnerError as error:
        raise HTTPException(status_code=422, detail=_sanitized_error(request, error)) from None
