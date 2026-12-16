"""Closed cross-asset futures/spot DTOs.

Output DTOs mirror frozen domain models with ``extra=forbid`` and Decimal wire
serialization for the market-data capability.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Self

from pydantic import BaseModel, ConfigDict

from application.dto.market import DecimalWire, MarketBarDTO
from domain.common.enums import AdjustmentMethod, Market
from domain.cross_asset.enums import (
    ContractLifecycleStatus,
    OfferSide,
    PriceBasis,
    SettlementMethod,
    SettlementStatus,
    SpotVenueBasis,
    SpotVolumeBasis,
)
from domain.cross_asset.futures_models import (
    FuturesContractDefinition,
    FuturesContractStatistics,
    FuturesProductDefinition,
)
from domain.cross_asset.spot_models import CommoditySpotBarSeries, SpotObservation
from domain.us_market.enums import USBarInterval


class _FrozenForbid(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class FuturesProductDefinitionDTO(_FrozenForbid):
    product_id: str
    product_key: str
    root: str
    market: Market
    exchange: str
    commodity: str
    currency: str
    price_unit: str
    multiplier: DecimalWire
    tick_size: DecimalWire
    settlement_method: SettlementMethod
    session_calendar_id: str
    source: str
    valid_from: datetime
    definition_as_of: datetime
    version_id: str | None = None
    version: int = 1
    valid_to: datetime | None = None

    @classmethod
    def from_domain(cls, value: FuturesProductDefinition) -> Self:
        return cls(
            product_id=value.product_id,
            product_key=value.product_key,
            root=value.root,
            market=value.market,
            exchange=value.exchange,
            commodity=value.commodity,
            currency=value.currency,
            price_unit=value.price_unit,
            multiplier=value.multiplier,
            tick_size=value.tick_size,
            settlement_method=value.settlement_method,
            session_calendar_id=value.session_calendar_id,
            source=value.source,
            valid_from=value.valid_from,
            definition_as_of=value.definition_as_of,
            version_id=value.version_id,
            version=value.version,
            valid_to=value.valid_to,
        )


class FuturesContractDefinitionDTO(_FrozenForbid):
    instrument_id: str
    product_id: str
    contract_month: str
    status: ContractLifecycleStatus
    definition_as_of: datetime
    version_id: str | None = None
    version: int = 1
    listed_at: datetime | None = None
    first_trade_at: datetime | None = None
    last_trade_at: datetime | None = None
    expiration_at: datetime | None = None
    first_notice_at: datetime | None = None
    delivery_start: date | None = None
    delivery_end: date | None = None
    settlement_at: datetime | None = None
    source: str = "unknown"

    @classmethod
    def from_domain(cls, value: FuturesContractDefinition) -> Self:
        return cls(
            instrument_id=value.instrument_id,
            product_id=value.product_id,
            contract_month=value.contract_month,
            status=value.status,
            definition_as_of=value.definition_as_of,
            version_id=value.version_id,
            version=value.version,
            listed_at=value.listed_at,
            first_trade_at=value.first_trade_at,
            last_trade_at=value.last_trade_at,
            expiration_at=value.expiration_at,
            first_notice_at=value.first_notice_at,
            delivery_start=value.delivery_start,
            delivery_end=value.delivery_end,
            settlement_at=value.settlement_at,
            source=value.source,
        )


class FuturesContractStatisticsDTO(_FrozenForbid):
    instrument_id: str
    trade_date: date
    settlement: DecimalWire | None
    settlement_status: SettlementStatus
    session_volume: DecimalWire | None
    open_interest: DecimalWire | None
    published_at: datetime
    source: str

    @classmethod
    def from_domain(cls, value: FuturesContractStatistics) -> Self:
        return cls(
            instrument_id=value.instrument_id,
            trade_date=value.trade_date,
            settlement=value.settlement,
            settlement_status=value.settlement_status,
            session_volume=value.session_volume,
            open_interest=value.open_interest,
            published_at=value.published_at,
            source=value.source,
        )


class SpotObservationDTO(_FrozenForbid):
    instrument_id: str
    currency: str
    unit: str
    quote_at: datetime | None
    venue_basis: SpotVenueBasis
    source: str
    bid: DecimalWire | None = None
    ask: DecimalWire | None = None
    mid: DecimalWire | None = None
    last: DecimalWire | None = None
    display_price: DecimalWire | None = None
    price_basis: PriceBasis | None = None
    delivery_location: str | None = None

    @classmethod
    def from_domain(cls, value: SpotObservation) -> Self:
        display_price = value.mid if value.mid is not None else value.last
        price_basis = (
            PriceBasis.MID
            if value.mid is not None
            else PriceBasis.LAST
            if value.last is not None
            else None
        )
        return cls(
            instrument_id=value.instrument_id,
            currency=value.currency,
            unit=value.unit,
            quote_at=value.quote_at,
            venue_basis=value.venue_basis,
            source=value.source,
            bid=value.bid,
            ask=value.ask,
            mid=value.mid,
            last=value.last,
            display_price=display_price,
            price_basis=price_basis,
            delivery_location=value.delivery_location,
        )


class CommoditySpotBarSeriesDTO(_FrozenForbid):
    instrument_id: str
    interval: USBarInterval
    offer_side: OfferSide
    start: date
    end: date
    adjustment: AdjustmentMethod
    bars: tuple[MarketBarDTO, ...]
    volume_basis: SpotVolumeBasis

    @classmethod
    def from_domain(cls, value: CommoditySpotBarSeries) -> Self:
        return cls(
            instrument_id=value.instrument_id,
            interval=value.interval,
            offer_side=value.offer_side,
            start=value.start,
            end=value.end,
            adjustment=value.adjustment,
            bars=tuple(MarketBarDTO.from_domain(bar) for bar in value.bars),
            volume_basis=value.volume_basis,
        )
