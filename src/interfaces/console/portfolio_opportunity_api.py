"""Private local allocation comparisons; calculations have no execution authority."""

from typing import cast

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from application.dto.portfolio_opportunities import PortfolioOpportunityPreviewInput
from bootstrap import ApplicationContainer
from interfaces.console._shared import preview_response

router = APIRouter()


@router.post("/api/portfolio/opportunities/preview")
async def opportunity_preview(
    request: Request, body: PortfolioOpportunityPreviewInput
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    return await preview_response(
        "Check the exact saved account, distinct local candidates and decimal inputs.",
        container.services.portfolio_opportunities.preview,
        body,
    )
