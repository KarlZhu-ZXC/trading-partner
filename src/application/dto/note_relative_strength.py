"""Explicit Console request; no private note text is part of market comparison."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from application.dto.portfolio_budget import PortfolioSelectedAccountsInput


class NoteRelativeStrengthInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    instrument_id: str = Field(min_length=1, max_length=200)
    benchmark_id: str = Field(min_length=1, max_length=200)
    window: Literal[20, 60] = 20


class HeldPairRiskInput(NoteRelativeStrengthInput):
    snapshot_id: str = Field(min_length=1, max_length=128)


class HeldPortfolioRiskInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    snapshot_id: str = Field(min_length=1, max_length=128)
    market: Literal["US", "A_SHARE"]
    window: Literal[20, 60] = 20


class HeldCombinedPortfolioRiskInput(PortfolioSelectedAccountsInput):
    market: Literal["US", "A_SHARE"]
    window: Literal[20, 60] = 20


class HeldLiquidityInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    snapshot_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=200)


class HeldOrderBookInput(HeldLiquidityInput):
    sell_quantity: str | None = Field(default=None, pattern=r"^[0-9]{1,16}(\.[0-9]{1,12})?$")
