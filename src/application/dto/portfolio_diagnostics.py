"""Explicit assumptions for one read-only, native-currency scenario."""

from decimal import Decimal
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from application.dto.portfolio_budget import PortfolioBudgetAccountInput
from domain.common.enums import AssetType
from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id


def _plain(value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 48:
        raise ValueError("Use a bounded decimal string")
    return value


_Shock = Annotated[
    Decimal, Field(ge=-100, le=100, max_digits=14, decimal_places=10), BeforeValidator(_plain)
]
_Amount = Annotated[
    Decimal, Field(ge=0, max_digits=28, decimal_places=12), BeforeValidator(_plain)
]
_Ref = Annotated[str, Field(min_length=1, max_length=128)]


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


def _require(ref: str, asset: AssetType) -> None:
    try:
        actual = parse_instrument_id(ref)[0]
    except DataContractError:
        raise ValueError("Invalid instrument identity") from None
    if actual is not asset:
        raise ValueError("Unexpected instrument type")


class FundComponent(_Input):
    instrument_id: _Ref
    weight_pct: Annotated[_Shock, Field(gt=0)]


class FundDisclosure(_Input):
    fund_id: _Ref
    source_url: str = Field(min_length=12, max_length=512)
    basis: Literal["ISSUER_PHYSICAL_EQUITY"]
    effective_at: AwareDatetime
    published_at: AwareDatetime
    observed_at: AwareDatetime
    components: tuple[FundComponent, ...] = Field(min_length=1, max_length=5000)

    @field_validator("source_url")
    @classmethod
    def public_source(cls, value: str) -> str:
        url = urlsplit(value)
        if (
            url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.query or url.fragment
            or any(c.isspace() for c in value)
        ):
            raise ValueError("Use a public issuer URL without credentials or query parameters")
        return value

    @model_validator(mode="after")
    def coherent(self) -> Self:
        _require(self.fund_id, AssetType.ETF)
        if not self.effective_at <= self.published_at <= self.observed_at:
            raise ValueError("Invalid disclosure chronology")
        names = set()
        total = Decimal(0)
        for part in self.components:
            _require(part.instrument_id, AssetType.EQUITY)
            if part.instrument_id in names:
                raise ValueError("Duplicate constituent")
            names.add(part.instrument_id)
            total += part.weight_pct
        if total > 100:
            raise ValueError("Component weights exceed the fund")
        return self


class CurrencyAssumption(_Input):
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    base_per_unit: Annotated[_Amount, Field(gt=0)]
    shock_pct: _Shock


class PortfolioDiagnosticsInput(_Input):
    account: PortfolioBudgetAccountInput
    market_pct: _Shock = Decimal(0)
    sector_pct: _Shock = Decimal(0)
    sector: tuple[_Ref, ...] = Field(default=(), max_length=500)
    fx: tuple[CurrencyAssumption, ...] = Field(default=(), max_length=20)
    funds: tuple[FundDisclosure, ...] = Field(default=(), max_length=20)
    turnover: _Amount | None = None
    cost_bps: Annotated[_Amount, Field(le=10000)] | None = None

    @model_validator(mode="after")
    def coherent(self) -> Self:
        if len({f.fund_id for f in self.funds}) != len(self.funds) or sum(
            len(f.components) for f in self.funds
        ) > 10000:
            raise ValueError("Duplicate fund or too many constituents")
        if len({f.currency for f in self.fx}) != len(self.fx):
            raise ValueError("Duplicate currency")
        if len(set(self.sector)) != len(self.sector) or (self.sector_pct and not self.sector):
            raise ValueError("Choose the exact members of the sector")
        for ref in self.sector:
            _require(ref, AssetType.EQUITY)
        if (self.turnover is None) != (self.cost_bps is None):
            raise ValueError("Provide both turnover and adjustment cost assumptions")
        return self
