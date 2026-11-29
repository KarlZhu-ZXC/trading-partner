"""Closed Console-only inputs for a local, read-only funding scenario."""

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from domain.common.enums import VendorId
from domain.portfolio.combined_budget import COMBINED_BUDGET_ACCOUNT_LIMIT
from domain.portfolio.enums import AccountEnvironment


def _decimal_string(value: object) -> str:
    if not isinstance(value, str) or len(value) > 64:
        raise ValueError("Use a bounded decimal string")
    return value


BudgetAmount = Annotated[
    Decimal, Field(gt=0, max_digits=28, decimal_places=12), BeforeValidator(_decimal_string)
]


class PortfolioBudgetBuyInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    instrument_id: str = Field(min_length=1, max_length=200)
    price: BudgetAmount
    quantity: BudgetAmount


class PortfolioBudgetAccountInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    snapshot_id: str = Field(min_length=1, max_length=128)
    provider: VendorId
    environment: AccountEnvironment
    account_ref: str = Field(min_length=1, max_length=128)


class PortfolioBudgetPreviewInput(PortfolioBudgetAccountInput):
    items: tuple[PortfolioBudgetBuyInput, ...] = Field(min_length=1, max_length=3)
    policy_at_snapshot: bool = False


class PortfolioCombinedBudgetBuyInput(PortfolioBudgetBuyInput):
    snapshot_id: str = Field(min_length=1, max_length=128)


class PortfolioSelectedAccountsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    accounts: tuple[PortfolioBudgetAccountInput, ...] = Field(
        min_length=2, max_length=COMBINED_BUDGET_ACCOUNT_LIMIT,
    )


class PortfolioCombinedBudgetInput(PortfolioSelectedAccountsInput):
    items: tuple[PortfolioCombinedBudgetBuyInput, ...] = Field(max_length=3)


class CombinedReturnInput(PortfolioSelectedAccountsInput):
    reference_currency: Literal["USD", "EUR", "CNY", "HKD"] | None = None


class CombinedCashEvidenceInput(CombinedReturnInput):
    evidence_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    offset: int = Field(ge=0, strict=True)
    internal_movements: bool = False


class PortfolioReferenceBudgetInput(PortfolioSelectedAccountsInput):
    items: tuple[PortfolioCombinedBudgetBuyInput, ...] = Field(min_length=1, max_length=3)


class PortfolioThemeExposureInput(PortfolioSelectedAccountsInput):
    accounts: tuple[PortfolioBudgetAccountInput, ...] = Field(
        min_length=1, max_length=COMBINED_BUDGET_ACCOUNT_LIMIT,
    )
    instrument_ids: tuple[Annotated[str, Field(min_length=1, max_length=200)], ...] = ()
    theme_version_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def membership_scope(self) -> Self:
        if bool(self.instrument_ids) == (self.theme_version_id is not None):
            raise ValueError("Choose explicit held Instruments or one exact saved Theme version")
        return self
