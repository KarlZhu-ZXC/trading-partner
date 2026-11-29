"""Closed read-only account transaction contracts for Phase 1L."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from application.dto.market import DecimalWire
from domain.common.enums import VendorId
from domain.common.values import parse_instrument_id
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleQuality,
    TradeCycleStatus,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountTransaction,
    TradeCycle,
    TradeCycleProjection,
)


class _DTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)


class AccountGetTransactionsInput(_DTO):
    providers: tuple[VendorId, ...] = ()
    start: datetime | None = None
    end: datetime | None = None
    limit: int = Field(default=200, ge=1, le=1_000)

    @field_validator("providers")
    @classmethod
    def unique_providers(cls, value: tuple[VendorId, ...]) -> tuple[VendorId, ...]:
        if len(value) != len(set(value)):
            raise ValueError("providers must be unique")
        return value

    @field_validator("start", "end")
    @classmethod
    def aware(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("datetime must be timezone-aware")
        return value

    @model_validator(mode="after")
    def ordered_window(self) -> AccountGetTransactionsInput:
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError("start must be <= end")
        return self


class AccountGetActivityCoverageInput(_DTO):
    providers: tuple[VendorId, ...] = ()
    account_refs: tuple[str, ...] = ()
    limit: int = Field(default=50, ge=1, le=500)

    @field_validator("providers", "account_refs")
    @classmethod
    def unique_values(cls, value: tuple[object, ...]) -> tuple[object, ...]:
        if len(value) != len(set(value)):
            raise ValueError("coverage filters must be unique")
        return value


class AccountTransactionDTO(_DTO):
    provider_transaction_id: str
    account_ref: str
    provider: VendorId
    instrument_id: str | None
    kind: AccountTransactionKind
    side: AccountTransactionSide | None
    quantity: DecimalWire | None
    price: DecimalWire | None
    fees: DecimalWire | None
    currency: str
    occurred_at: datetime
    cash_amount: DecimalWire | None
    source_type: str
    mapping_version: str

    @classmethod
    def from_domain(cls, value: AccountTransaction) -> AccountTransactionDTO:
        return cls.model_validate(value)

    def to_domain(self) -> AccountTransaction:
        return AccountTransaction(**self.model_dump())


class AccountActivityCoverageReceiptDTO(_DTO):
    receipt_id: str
    provider: VendorId
    account_ref: str
    requested_start: datetime
    requested_end: datetime
    effective_start: datetime
    effective_end: datetime
    earliest_event_at: datetime | None
    latest_event_at: datetime | None
    event_count: int
    inserted_count: int
    duplicate_count: int
    snapshot_count: int
    earliest_snapshot_at: datetime | None
    latest_snapshot_at: datetime | None
    mapping_version: str
    supported_kinds: tuple[AccountTransactionKind, ...]
    unavailable_kinds: tuple[AccountTransactionKind, ...]
    status: AccountActivityCoverageStatus
    gap_codes: tuple[str, ...]
    fetched_at: datetime

    @classmethod
    def from_domain(
        cls, value: AccountActivityCoverageReceipt
    ) -> AccountActivityCoverageReceiptDTO:
        return cls.model_validate(value)


class AccountTransactionsDTO(_DTO):
    transactions: tuple[AccountTransactionDTO, ...]
    unavailable_providers: tuple[VendorId, ...] = ()
    coverage_receipts: tuple[AccountActivityCoverageReceiptDTO, ...] = ()


class AccountActivityCoverageDTO(_DTO):
    receipts: tuple[AccountActivityCoverageReceiptDTO, ...]
    overall_status: AccountActivityCoverageStatus


type AccountCoverageGapReason = Literal[
    "TIME_WINDOW", "ACTIVITY_TYPES", "SPLIT_ACTIVITY_TYPES", "RECEIPT_INCOMPLETE"
]


class AccountCoverageDiagnosisDTO(_DTO):
    reason: AccountCoverageGapReason
    receipt_warning_codes: tuple[str, ...] = ()
    activity_kinds_without_continuous_coverage: tuple[AccountTransactionKind, ...] = ()


class TradeCycleQueryInput(_DTO):
    providers: tuple[VendorId, ...] = ()
    account_refs: tuple[str, ...] = ()
    instrument_ids: tuple[str, ...] = ()
    start: datetime | None = None
    end: datetime | None = None
    limit: int = Field(default=200, ge=1, le=500)

    @field_validator("providers", "account_refs", "instrument_ids")
    @classmethod
    def unique_filters(cls, value: tuple[object, ...]) -> tuple[object, ...]:
        if len(value) != len(set(value)):
            raise ValueError("trade cycle filters must be unique")
        return value

    @field_validator("account_refs")
    @classmethod
    def valid_accounts(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        if any(not item.strip() for item in value):
            raise ValueError("account_refs entries must be non-blank")
        return value

    @field_validator("instrument_ids")
    @classmethod
    def valid_instruments(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        for item in value:
            parse_instrument_id(item)
        return value

    @field_validator("start", "end")
    @classmethod
    def aware_times(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("trade cycle datetime must be timezone-aware")
        return value

    @model_validator(mode="after")
    def ordered_window(self) -> TradeCycleQueryInput:
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError("start must be <= end")
        return self


class CycleExcursionQuery(_DTO):
    cycle_id: str = Field(min_length=1, max_length=160)
    provider: VendorId
    account_ref: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=200)
    closed_at: AwareDatetime
    activity_ids: tuple[str, ...] = Field(min_length=2, max_length=5000)
    allow_pre_fee: bool = False


class TradeCycleDTO(_DTO):
    cycle_id: str
    account_ref: str
    provider: VendorId
    instrument_id: str | None
    currency: str | None
    activity_ids: tuple[str, ...]
    opened_at: datetime | None
    closed_at: datetime | None
    status: TradeCycleStatus
    classification: TradeCycleClassification
    opening_count: int
    add_count: int
    reduce_count: int
    ending_quantity: DecimalWire | None
    gross_realized_pnl: DecimalWire | None
    net_realized_pnl: DecimalWire | None
    current_average_cost: DecimalWire | None = None
    maximum_deployed_capital: DecimalWire | None
    holding_duration_seconds: int | None
    reentry_of_cycle_id: str | None
    quality: TradeCycleQuality
    warning_codes: tuple[str, ...]
    algorithm_version: str

    @classmethod
    def from_domain(cls, value: TradeCycle) -> TradeCycleDTO:
        return cls.model_validate(value)


class TradeCycleProjectionDTO(_DTO):
    cycles: tuple[TradeCycleDTO, ...]
    algorithm_cycles: tuple[TradeCycleDTO, ...] = ()
    override_revisions: tuple[dict[str, object], ...] = ()
    override_impacts: tuple[dict[str, object], ...] = ()
    status: TradeCycleQuality
    coverage_status: AccountActivityCoverageStatus
    warning_codes: tuple[str, ...]
    algorithm_version: str

    @classmethod
    def from_domain(cls, value: TradeCycleProjection) -> TradeCycleProjectionDTO:
        return cls(
            cycles=tuple(TradeCycleDTO.from_domain(item) for item in value.cycles),
            status=value.status,
            coverage_status=value.coverage_status,
            warning_codes=value.warning_codes,
            algorithm_version=value.algorithm_version,
        )
