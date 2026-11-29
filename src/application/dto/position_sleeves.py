"""Closed position-sleeve previews and explicitly confirmed Journal snapshots."""

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field

from application.dto.portfolio_budget import _decimal_string
from domain.portfolio.sleeves import Sleeve, SleeveTransfer

Quantity = Annotated[
    Decimal, Field(gt=0, max_digits=28, allow_inf_nan=False), BeforeValidator(_decimal_string),
]


class SleeveSourceInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    snapshot_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=128)


class SleeveSourceItemInput(SleeveSourceInput):
    scope_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    source_id: str = Field(min_length=1, max_length=256)
    role: Literal["buy", "sell", "checkpoint"]


class SleeveTransferInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    from_sleeve: Sleeve
    to_sleeve: Sleeve
    quantity: Quantity
    effective_at: AwareDatetime

    def to_domain(self) -> SleeveTransfer:
        return SleeveTransfer(self.from_sleeve, self.to_sleeve, self.quantity, self.effective_at)


class SleevePreviewInput(SleeveSourceInput):
    transfers: tuple[SleeveTransferInput, ...] = Field(default=(), max_length=500)
    opening_position_zero: bool = False
    source_fingerprint: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    expected_version_id: str | None = Field(default=None, max_length=128)


class SleeveSaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)
    preview_token: str = Field(min_length=1, max_length=128)
    slot_key: str = Field(pattern=r"^sleeve:[a-f0-9]{64}$")
    request_id: str = Field(pattern=r"^console-sleeve-[a-f0-9-]{36}$")
    confirmed: Literal[True]
    authorization_note: str = Field(min_length=1, max_length=1000)


class SleeveDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    format: Literal["sleeve_ledger_v1"] = "sleeve_ledger_v1"
    policy: Literal["recorded_lifo_sleeves_v1"] = "recorded_lifo_sleeves_v1"
    scope_hash: str
    source: dict[str, Any]
    transfers: tuple[SleeveTransferInput, ...]
    opening_position_zero: bool
    projection: dict[str, Any]
    expected_version_id: str | None
    request_id: str
    save_digest: str
    authorization_note: str
