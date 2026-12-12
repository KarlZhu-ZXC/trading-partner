"""Private portfolio scenarios and exact owner-confirmed Theme membership writes."""

import asyncio
from datetime import date
from decimal import Decimal
from typing import Literal, cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from application.dto.market import decimal_to_wire_string
from application.dto.note_relative_strength import (
    HeldCombinedPortfolioRiskInput,
    HeldLiquidityInput,
    HeldOrderBookInput,
    HeldPairRiskInput,
    HeldPortfolioRiskInput,
)
from application.dto.performance import ReturnReferenceRequest, ReturnWindowRequest
from application.dto.portfolio_budget import (
    CombinedCashEvidenceInput,
    CombinedReturnInput,
    PortfolioBudgetPreviewInput,
    PortfolioCombinedBudgetInput,
    PortfolioReferenceBudgetInput,
    PortfolioSelectedAccountsInput,
    PortfolioThemeExposureInput,
)
from application.dto.portfolio_diagnostics import PortfolioDiagnosticsInput
from application.dto.theme_membership import ThemeMembershipReceiptInput, ThemeMembershipSaveInput
from bootstrap import ApplicationContainer
from domain.common.enums import Market
from domain.common.errors import TradingPartnerError
from interfaces.console._shared import preview_response
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


@router.get("/api/portfolio/risk/themes")
async def theme_choices(request: Request, offset: int = Query(0, ge=0)) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.theme_memberships
    return await preview_response("Saved Themes are unavailable", service.themes, offset)


@router.get("/api/portfolio/risk/themes/{theme_id}/membership")
async def theme_membership(
    request: Request, theme_id: str, offset: int = Query(0, ge=0),
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.theme_memberships
    return await preview_response("Saved Theme membership is unavailable", service.read,
                                  theme_id, offset)


@router.post("/api/portfolio/risk/themes/membership-receipt")
async def theme_membership_receipt(
    request: Request, body: ThemeMembershipReceiptInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.theme_memberships
    return await preview_response("The exact Theme receipt is unavailable", service.receipt, body)


@router.post("/api/portfolio/risk/themes/membership")
async def save_theme_membership(request: Request, body: ThemeMembershipSaveInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.theme_memberships
    try:
        result = await asyncio.to_thread(service.save, body)
    except TradingPartnerError:
        raise HTTPException(
            409, "Check the exact Theme receipt and current version before retrying",
        ) from None
    return JSONResponse({"data": jsonable_encoder(result)}, headers={"Cache-Control": "no-store"})


@router.post("/api/portfolio/risk/theme-exposure")
async def theme_exposure(request: Request, body: PortfolioThemeExposureInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.portfolio_budget
    return await preview_response(
        "Choose exact saved accounts and held Instruments", service.theme_exposure, body,
    )


@router.post("/api/portfolio/risk/held-pair")
async def held_pair_risk(request: Request, body: HeldPairRiskInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.held_position_risk
    try:
        scope = await run_sync_read(service.prepare, body)
        data = await service.compare(scope)
    except TradingPartnerError:
        raise HTTPException(
            409, "Choose two saved long positions in one market and currency",
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/risk/held-liquidity")
async def held_liquidity(request: Request, body: HeldLiquidityInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.held_position_risk
    try:
        scope = await run_sync_read(service.prepare_liquidity, body)
        data = await service.liquidity(scope)
    except TradingPartnerError:
        raise HTTPException(409, "Choose an exact saved USD long stock or ETF position") from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/risk/held-order-book")
async def held_order_book(request: Request, body: HeldOrderBookInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.held_position_risk
    try:
        scope = await run_sync_read(service.prepare_liquidity, body)
        data = await service.order_book(scope)
    except TradingPartnerError:
        raise HTTPException(
            409, "Choose a saved USD long holding and shares within its saved size"
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/risk/held-portfolio")
async def held_portfolio_risk(
    request: Request, body: HeldPortfolioRiskInput | HeldCombinedPortfolioRiskInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.held_position_risk
    try:
        scope = await run_sync_read(service.prepare_portfolio, body)
        data = await service.compare_portfolio(scope)
    except TradingPartnerError:
        raise HTTPException(
            409, "Choose distinct saved accounts with 2 to 16 holdings in one market",
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/portfolio/budget/context")
async def budget_context(
    request: Request, through: date | None = None, include_holdings: bool = False,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Saved account context is unavailable.",
        container.services.portfolio_budget.context,
        through,
        include_holdings,
    )


@router.get("/api/portfolio/budget/instruments")
async def budget_instruments(
    request: Request,
    query: str = Query(min_length=1, max_length=80),
    market: Literal["US", "A_SHARE"] = "US",
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Local instrument lookup is unavailable.",
        container.services.portfolio_budget.instruments,
        query,
        Market(market),
    )


@router.post("/api/portfolio/budget/preview")
async def budget_preview(request: Request, body: PortfolioBudgetPreviewInput) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Check account identity, whole US shares and one price per asset.",
        container.services.portfolio_budget.preview,
        body,
    )


@router.post("/api/portfolio/budget/combined-preview")
async def combined_budget_preview(
    request: Request, body: PortfolioCombinedBudgetInput
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Select distinct real accounts in one currency and verify exact snapshot identities. "
        "If adding buys, check assigned accounts, whole US shares and one price per asset.",
        container.services.portfolio_budget.combined_preview,
        body,
    )


@router.post("/api/portfolio/budget/reference-currency/{currency}")
async def reference_currency(
    request: Request,
    currency: Literal["USD", "EUR", "CNY", "HKD"],
    body: PortfolioBudgetPreviewInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.portfolio_budget
    try:
        native = await run_sync_read(service.preview, body)
        data = await service.reference_amounts(native, currency)
    except TradingPartnerError:
        raise HTTPException(409, "Saved budget or ECB reference rates unavailable") from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: str})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/budget/reference-budget/{currency}")
async def reference_budget(
    request: Request,
    currency: Literal["USD", "EUR", "CNY", "HKD"],
    body: PortfolioReferenceBudgetInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.portfolio_budget
    try:
        prepared = await run_sync_read(service.prepare_reference_budget, body)
        data = await service.reference_budget(prepared, currency)
    except TradingPartnerError:
        raise HTTPException(
            409, "Check exact saved accounts and each buy's native currency",
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/budget/reference-holdings/{currency}")
async def reference_holdings(
    request: Request,
    currency: Literal["USD", "EUR", "CNY", "HKD"],
    body: PortfolioSelectedAccountsInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.portfolio_budget
    try:
        snapshots = await run_sync_read(service.selected_accounts, body)
        data = await service.reference_holdings(snapshots, currency)
    except TradingPartnerError:
        raise HTTPException(409, "The selected account snapshots are unavailable") from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/performance/reference-currency/{currency}")
async def reference_returns(
    request: Request, currency: Literal["USD", "EUR", "CNY", "HKD"], body: ReturnReferenceRequest
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.reference_returns
    try:
        basis = await run_sync_read(service.prepare, body)
        data = await service.project(basis, currency)
    except TradingPartnerError:
        raise HTTPException(409, "The saved return window could not be verified") from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/performance/transfer-evidence")
async def return_transfer_evidence(
    request: Request, body: ReturnWindowRequest, offset: int = Query(0, ge=0),
    include_cash_context: bool = False,
    transfer_free: bool = False,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.reference_returns
    return await preview_response(
        "The saved transfer window could not be verified.", service.transfer_page,
        body, offset, include_cash_context, transfer_free,
    )


@router.post("/api/portfolio/performance/combined-transfer-free")
async def combined_transfer_free_returns(
    request: Request, body: CombinedReturnInput,
) -> JSONResponse:
    services = cast(ApplicationContainer, request.app.state.container).services
    try:
        basis = await run_sync_read(
            services.account_transactions.prepare_combined_transfer_free_return, body,
        )
        data = await services.reference_returns.combined(basis)
    except TradingPartnerError:
        raise HTTPException(409, "Check the saved accounts and return currency") from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: str})},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/portfolio/performance/combined-cash-evidence")
async def combined_cash_evidence(request: Request, body: CombinedCashEvidenceInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.account_transactions
    try:
        basis = await run_sync_read(
            service.prepare_combined_transfer_free_return, body, cash_offset=body.offset,
        )
        result = basis.result
    except TradingPartnerError:
        raise HTTPException(409, "Recheck the combined return before paging") from None
    if result["blocking_cash_id"] != body.evidence_id:
        raise HTTPException(409, "Cash evidence has changed. Recheck the combined return.")
    field = "internal_cash" if body.internal_movements else "blocking_cash"
    return JSONResponse({"data": {
        "accounts": result["accounts"],
        "evidence_id": body.evidence_id,
        "offset": body.offset,
        "total": result.get(f"{field}_total", 0),
        "items": result.get(field, []),
    }}, headers={"Cache-Control": "no-store"})


@router.post("/api/portfolio/diagnostics")
async def portfolio_diagnostics(request: Request, body: PortfolioDiagnosticsInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.portfolio_diagnostics
    return await preview_response(
        "Check account identity and dated assumptions.", service.read, body,
    )
