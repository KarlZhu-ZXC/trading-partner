"""Closed inputs for independent allocation alternatives; no durable user judgment."""

from pydantic import BaseModel, ConfigDict, Field

from application.dto.portfolio_budget import BudgetAmount, PortfolioBudgetAccountInput


class PortfolioOpportunityCandidateInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    instrument_id: str = Field(min_length=1, max_length=200)
    price: BudgetAmount


class PortfolioOpportunityPreviewInput(PortfolioBudgetAccountInput):
    allocation: BudgetAmount
    candidates: tuple[PortfolioOpportunityCandidateInput, ...] = Field(min_length=2, max_length=3)
