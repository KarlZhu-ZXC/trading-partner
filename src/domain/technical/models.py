"""Market-neutral technical-analysis facts for A-share and US instruments."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal

from domain.common.enums import Market
from domain.common.time import require_aware_datetime
from domain.market.models import MarketBar


@dataclass(frozen=True, slots=True)
class TechnicalMetric:
    name: str
    value: Decimal | None
    unit: str
    basis: str


@dataclass(frozen=True, slots=True)
class TechnicalLevel:
    kind: str
    price: Decimal
    touches: int
    basis: str


@dataclass(frozen=True, slots=True)
class TechnicalPattern:
    name: str
    direction: str
    strength: int
    basis: str


@dataclass(frozen=True, slots=True)
class SmartMoneySwing:
    scope: str
    kind: str
    label: str
    price: Decimal
    occurred_at: datetime
    confirmed_at: datetime

    def __post_init__(self) -> None:
        require_aware_datetime(self.occurred_at, field_name="occurred_at")
        require_aware_datetime(self.confirmed_at, field_name="confirmed_at")


@dataclass(frozen=True, slots=True)
class SmartMoneyStructureEvent:
    scope: str
    event: str
    direction: str
    price: Decimal
    occurred_at: datetime
    broken_swing_at: datetime
    basis: str

    def __post_init__(self) -> None:
        require_aware_datetime(self.occurred_at, field_name="occurred_at")
        require_aware_datetime(self.broken_swing_at, field_name="broken_swing_at")


@dataclass(frozen=True, slots=True)
class SmartMoneyZone:
    kind: str
    scope: str
    direction: str | None
    low: Decimal
    high: Decimal
    created_at: datetime
    confirmed_at: datetime
    status: str
    basis: str

    def __post_init__(self) -> None:
        require_aware_datetime(self.created_at, field_name="created_at")
        require_aware_datetime(self.confirmed_at, field_name="confirmed_at")
        if self.low > self.high:
            raise ValueError("smart-money zone low must not exceed high")


@dataclass(frozen=True, slots=True)
class SmartMoneyLiquidityEvent:
    kind: str
    bar_at: datetime
    open_price: Decimal
    extreme_price: Decimal
    close_price: Decimal
    breakout_at: datetime | None = None

    def __post_init__(self) -> None:
        require_aware_datetime(self.bar_at, field_name="bar_at")
        if self.breakout_at is not None:
            require_aware_datetime(self.breakout_at, field_name="breakout_at")
            if self.breakout_at >= self.bar_at:
                raise ValueError("Liquidity follow-up requires an earlier breakout bar")


@dataclass(frozen=True, slots=True)
class SmartMoneyLiquidity:
    kind: str
    scope: str
    price: Decimal
    first_swing_at: datetime
    second_swing_at: datetime
    confirmed_at: datetime
    status: str
    tolerance: Decimal
    events: tuple[SmartMoneyLiquidityEvent, ...] = ()

    def __post_init__(self) -> None:
        require_aware_datetime(self.first_swing_at, field_name="first_swing_at")
        require_aware_datetime(self.second_swing_at, field_name="second_swing_at")
        require_aware_datetime(self.confirmed_at, field_name="confirmed_at")

    def with_breach_history(
        self, first: MarketBar, later: Sequence[MarketBar],
    ) -> SmartMoneyLiquidity:
        """Record the first breach and first subsequent close-break outcome."""
        high_side = self.kind == "equal_high"
        side = Decimal(1) if high_side else Decimal(-1)

        def observe(
            kind: str, bar: MarketBar, extreme: Decimal, breakout_at: datetime | None = None,
        ) -> SmartMoneyLiquidityEvent:
            return SmartMoneyLiquidityEvent(
                kind, bar.timestamp, bar.open, extreme, bar.close, breakout_at,
            )

        distance = (first.close - self.price) * side
        kind = "close_in_band"
        if distance <= 0:
            kind = "wick_reclaim" if (first.open - self.price) * side <= 0 else "body_reclaim"
        elif distance > self.tolerance:
            kind = "close_break"
        events = [observe(kind, first, first.high if high_side else first.low)]
        breakout_at = first.timestamp if kind == "close_break" else None
        for bar in later:
            distance = (bar.close - self.price) * side
            if breakout_at is None:
                if distance > self.tolerance:
                    breakout_at = bar.timestamp
                    events.append(observe("close_break", bar, bar.high if high_side else bar.low))
                continue
            opposite_extreme = bar.low if high_side else bar.high
            if distance <= 0:
                events.append(observe("break_failed", bar, opposite_extreme, breakout_at))
                break
            if (
                distance > self.tolerance and (bar.open - self.price) * side > 0
                and (opposite_extreme - self.price) * side < 0
            ):
                events.append(observe("break_retest", bar, opposite_extreme, breakout_at))
                break
        return replace(self, status="swept", events=tuple(events))


@dataclass(frozen=True, slots=True)
class SmartMoneyAnalysis:
    trend: str
    atr_200_ready: bool
    limitations: tuple[str, ...]
    swings: tuple[SmartMoneySwing, ...]
    structure_events: tuple[SmartMoneyStructureEvent, ...]
    order_blocks: tuple[SmartMoneyZone, ...]
    fair_value_gaps: tuple[SmartMoneyZone, ...]
    liquidity_levels: tuple[SmartMoneyLiquidity, ...]
    value_zones: tuple[SmartMoneyZone, ...]
    breaker_blocks: tuple[SmartMoneyZone, ...] = ()
    algorithm_version: str = "tp_smc_v3"
    reference: str = (
        "LuxAlgo SMC defaults; tp_breaker_close_v1 and tp_liquidity_history_v1; "
        "independent Python implementation"
    )
    historically_validated: bool = False


@dataclass(frozen=True, slots=True)
class TechnicalTimeframe:
    interval: str
    bar_as_of: datetime
    bar_count: int
    trend_state: str
    momentum_state: str
    volatility_state: str
    volume_state: str
    metrics: tuple[TechnicalMetric, ...]
    levels: tuple[TechnicalLevel, ...]
    patterns: tuple[TechnicalPattern, ...]
    smart_money: SmartMoneyAnalysis | None = None

    def __post_init__(self) -> None:
        require_aware_datetime(self.bar_as_of, field_name="bar_as_of")


@dataclass(frozen=True, slots=True)
class TechnicalAnalysis:
    instrument_id: str
    market: Market
    as_of: datetime
    timeframes: tuple[TechnicalTimeframe, ...]
    price_basis: str
    algorithm_version: str = "tp_technical_v6"
    indicator_backend: str = "TA-Lib"
    structure_method: str = "swing_cluster_atr_v1"
    historically_validated: bool = False

    def __post_init__(self) -> None:
        require_aware_datetime(self.as_of, field_name="as_of")
