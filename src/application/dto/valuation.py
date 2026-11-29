"""Closed valuation input contracts. No caller-supplied facts enter calculation."""

from datetime import date
from decimal import Decimal
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from application.dto.market import DecimalWire
from domain.common.errors import DataContractError
from domain.valuation.models import BANK_BOOK_METHOD, ValuationAssumptions, calculate_cash_flow_dcf


class ValuationSourceInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    period_end: date | None = None
    filings_through: date | None = None
    purpose: Literal["bank_book", "insurance_book", "reit_ffo"] | None = None

    @model_validator(mode="after")
    def _historical_selection(self) -> Self:
        if (self.period_end is None) != (self.filings_through is None):
            raise ValueError("Choose both the fiscal year end and the filing cutoff date")
        if self.period_end and self.filings_through and self.period_end > self.filings_through:
            raise ValueError("Fiscal year end must be on or before the filing cutoff date")
        return self


class ValuationFilingComparisonInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    period_end: date
    earlier_through: date
    later_through: date

    @model_validator(mode="after")
    def _ordered_cutoffs(self) -> Self:
        if not self.period_end <= self.earlier_through < self.later_through:
            raise ValueError("Choose two ordered filing cutoffs on or after the fiscal year end")
        return self


class ValuationPriceComparisonInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    start_session: date
    end_session: date

    @model_validator(mode="after")
    def _ordered_sessions(self) -> Self:
        if self.start_session >= self.end_session:
            raise ValueError("Choose two different sessions in chronological order")
        return self


class ValuationAssumptionsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    normalization_factor: DecimalWire = Field(gt=0, le=5)
    normalization_step: DecimalWire = Field(ge=0, le=5)
    pe_multiple: DecimalWire = Field(gt=0, le=100)
    pe_step: DecimalWire = Field(ge=0, le=100)
    business_model: Literal["operating_company", "bank", "insurance", "reit", "other"]
    rationale: str = Field(min_length=1, max_length=2000)

    def to_domain(self) -> ValuationAssumptions:
        return ValuationAssumptions(
            Decimal(self.normalization_factor),
            Decimal(self.normalization_step),
            Decimal(self.pe_multiple),
            Decimal(self.pe_step),
            self.business_model,
            self.rationale,
        )


class CashFlowAssumptionsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    method: Literal["operating_cash_less_capex_per_share_dcf_v1"]
    business_model: Literal["operating_company"]
    equity_cash_flow_assumptions_confirmed: Literal[True]
    growth_percent: DecimalWire = Field(ge=-50, le=50, decimal_places=4)
    discount_percent: DecimalWire = Field(gt=1, le=50, decimal_places=4)
    terminal_percent: DecimalWire = Field(ge=-5, le=5, decimal_places=4)
    rationale: str = Field(min_length=1, max_length=2000)

    def scenario(self, source: dict[str, str], shares: str) -> dict[str, object]:
        if not self.rationale.strip():
            raise DataContractError("Explain the equity cash-flow assumptions")
        return calculate_cash_flow_dcf(
            Decimal(source["operating_cash_flow"]),
            Decimal(source["capital_expenditure"]),
            Decimal(shares),
            growth_percent=self.growth_percent,
            discount_percent=self.discount_percent,
            terminal_percent=self.terminal_percent,
        )


class CommonBookAssumptionsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    method: Literal[
        "bank_common_book_price_to_book_v1",
        "insurance_common_book_price_to_book_v1",
        "insurance_common_book_excluding_aoci_price_to_book_v1",
    ] = BANK_BOOK_METHOD
    business_model: Literal["bank", "insurance"]
    common_share_basis_confirmed: Literal[True]
    pb_multiple: DecimalWire = Field(gt=0, le=20, decimal_places=4)
    pb_step: DecimalWire = Field(ge=0, le=20, decimal_places=4)
    rationale: str = Field(min_length=1, max_length=2000)

    @model_validator(mode="after")
    def _matching_business_model(self) -> Self:
        if (self.business_model == "bank") != (self.method == BANK_BOOK_METHOD):
            raise ValueError("Choose the common-book method for the stated business model")
        return self


class ReitFfoAssumptionsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    method: Literal["reit_reported_diluted_ffo_multiple_v1"]
    business_model: Literal["reit"]
    pffo_multiple: DecimalWire = Field(gt=0, le=100, decimal_places=4)
    pffo_step: DecimalWire = Field(ge=0, le=100, decimal_places=4)
    rationale: str = Field(min_length=1, max_length=2000)


class ValuationCalculateInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    source_token: str = Field(min_length=1, max_length=128)
    assumptions: (
        ValuationAssumptionsInput | CashFlowAssumptionsInput
        | CommonBookAssumptionsInput | ReitFfoAssumptionsInput
    )


class ValuationSaveInput(ValuationCalculateInput):
    supersedes_version_id: str | None = Field(default=None, max_length=128)
    idempotency_key: str = Field(min_length=1, max_length=128)
    authorization_note: str = Field(min_length=1, max_length=1000)
    confirmed: Literal[True]
