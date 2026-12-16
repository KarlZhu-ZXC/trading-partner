"""A-share market-context and capital output DTOs."""

from __future__ import annotations

from datetime import date, datetime

from application.dto.a_share_common import _FrozenForbid
from application.dto.market import DecimalWire
from domain.a_share.enums import BarInterval
from domain.a_share.models import (
    BlockTradeRecord,
    DividendRecord,
    FundFlowPoint,
    IndustryPerformanceRow,
    MarginRecord,
    MarketBoardSnapshot,
    NorthboundFlowPoint,
    ShareholderCountRecord,
    UnlockRecord,
)
from domain.common.enums import ReliabilityLevel, VendorId


class IndustryPerformanceRowDTO(_FrozenForbid):
    industry_code: str
    industry_name: str
    trade_date: date
    change_percent: DecimalWire
    advancing_count: int
    declining_count: int
    unchanged_count: int
    leading_instrument_id: str | None
    leading_change_percent: DecimalWire | None
    turnover_amount_cny: DecimalWire | None

    @classmethod
    def from_domain(cls, row: IndustryPerformanceRow) -> IndustryPerformanceRowDTO:
        return cls.model_validate(row, from_attributes=True)


class MarketBoardSnapshotDTO(_FrozenForbid):
    trade_date: date
    advancing_count: int
    declining_count: int
    unchanged_count: int
    limit_up_count: int
    limit_down_count: int
    broken_limit_count: int
    total_turnover_cny: DecimalWire | None
    median_change_percent: DecimalWire | None
    industries: tuple[IndustryPerformanceRowDTO, ...]

    @classmethod
    def from_domain(cls, board: MarketBoardSnapshot) -> MarketBoardSnapshotDTO:
        return cls(
            trade_date=board.trade_date,
            advancing_count=board.advancing_count,
            declining_count=board.declining_count,
            unchanged_count=board.unchanged_count,
            limit_up_count=board.limit_up_count,
            limit_down_count=board.limit_down_count,
            broken_limit_count=board.broken_limit_count,
            total_turnover_cny=board.total_turnover_cny,
            median_change_percent=board.median_change_percent,
            industries=tuple(IndustryPerformanceRowDTO.from_domain(r) for r in board.industries),
        )


class FundFlowPointDTO(_FrozenForbid):
    occurred_at: datetime
    interval: BarInterval
    main_net_cny: DecimalWire | None
    super_large_net_cny: DecimalWire | None
    large_net_cny: DecimalWire | None
    medium_net_cny: DecimalWire | None
    small_net_cny: DecimalWire | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, point: FundFlowPoint) -> FundFlowPointDTO:
        return cls.model_validate(point, from_attributes=True)


class NorthboundFlowPointDTO(_FrozenForbid):
    trade_date: date
    channel: str
    net_buy_cny: DecimalWire | None
    buy_cny: DecimalWire | None
    sell_cny: DecimalWire | None
    disclosure_note: str | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, point: NorthboundFlowPoint) -> NorthboundFlowPointDTO:
        return cls.model_validate(point, from_attributes=True)


class MarginRecordDTO(_FrozenForbid):
    trade_date: date
    financing_balance_cny: DecimalWire
    financing_buy_cny: DecimalWire
    financing_repayment_cny: DecimalWire
    securities_lending_balance_cny: DecimalWire | None
    securities_lending_sell_shares: int | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, record: MarginRecord) -> MarginRecordDTO:
        return cls.model_validate(record, from_attributes=True)


class BlockTradeRecordDTO(_FrozenForbid):
    trade_date: date
    price: DecimalWire
    volume_shares: int
    amount_cny: DecimalWire
    premium_percent: DecimalWire | None
    buyer_branch: str | None
    seller_branch: str | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, record: BlockTradeRecord) -> BlockTradeRecordDTO:
        return cls.model_validate(record, from_attributes=True)


class ShareholderCountRecordDTO(_FrozenForbid):
    period_end: date
    published_at: datetime | None
    shareholder_count: int
    change_percent: DecimalWire | None
    average_holding_shares: DecimalWire | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, record: ShareholderCountRecord) -> ShareholderCountRecordDTO:
        return cls.model_validate(record, from_attributes=True)


class UnlockRecordDTO(_FrozenForbid):
    unlock_date: date
    published_at: datetime | None
    unlock_type: str | None
    unlock_shares: int | None
    tradable_shares: int | None
    market_value_cny: DecimalWire | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, record: UnlockRecord) -> UnlockRecordDTO:
        return cls.model_validate(record, from_attributes=True)


class DividendRecordDTO(_FrozenForbid):
    fiscal_year: int
    plan_status: str
    ex_date: date | None
    cash_per_share: DecimalWire | None
    bonus_shares_per_share: DecimalWire | None
    transfer_shares_per_share: DecimalWire | None
    published_at: datetime | None
    source_vendor: VendorId
    reliability: ReliabilityLevel
    is_authoritative: bool

    @classmethod
    def from_domain(cls, record: DividendRecord) -> DividendRecordDTO:
        return cls.model_validate(record, from_attributes=True)
