"""Metric construction, denominator checks and explicit exclusions."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import replace
from decimal import Decimal

from domain.behavior.enums import BehaviorMetricAvailability
from domain.behavior.models import (
    BehaviorMetric,
    BehaviorScalar,
)
from domain.portfolio.models import TradeCycle


def _unique_sorted(values: Iterable[str]) -> tuple[str, ...]:
    return tuple(sorted(set(values)))


def _with_cycle_reasons(metric: BehaviorMetric, reasons: Mapping[str, str]) -> BehaviorMetric:
    return replace(metric, excluded_cycle_reasons=tuple(
        (cycle_id, reasons[cycle_id]) for cycle_id in metric.excluded_cycle_ids
    ))


def _with_decision_exclusions(
    metric: BehaviorMetric, reasons: Mapping[str, str],
) -> BehaviorMetric:
    return replace(
        metric,
        excluded_count=len(reasons),
        exclusion_reasons=_unique_sorted(reasons.values()),
        excluded_decision_ids=tuple(sorted(reasons)),
        excluded_decision_reasons=tuple(sorted(reasons.items())),
    )


def _safe_ratio(numerator: int | Decimal, denominator: int) -> Decimal | None:
    if denominator == 0:
        return None
    value = Decimal(numerator) / Decimal(denominator)
    return value if value.is_finite() else None


def _median(values: list[int]) -> Decimal | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return Decimal(ordered[middle])
    return (Decimal(ordered[middle - 1]) + Decimal(ordered[middle])) / Decimal(2)


def _reason_union(*values: Iterable[str]) -> tuple[str, ...]:
    return _unique_sorted(code for group in values for code in group)


def _count_metric(
    name: str,
    *,
    numerator: int,
    denominator: int,
    positive_cycle_ids: tuple[str, ...],
    eligible_cycle_ids: tuple[str, ...],
    excluded_cycle_ids: tuple[str, ...],
    exclusion_reasons: tuple[str, ...],
) -> BehaviorMetric:
    return BehaviorMetric(
        name=name,
        numerator=numerator,
        denominator=denominator,
        value=numerator,
        excluded_count=len(excluded_cycle_ids),
        exclusion_reasons=exclusion_reasons,
        cycle_ids=_unique_sorted(positive_cycle_ids),
        eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
        excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
    )


def _rate_metric(
    name: str,
    *,
    numerator: int,
    denominator: int,
    positive_cycle_ids: tuple[str, ...],
    eligible_cycle_ids: tuple[str, ...],
    excluded_cycle_ids: tuple[str, ...],
    exclusion_reasons: tuple[str, ...],
) -> BehaviorMetric:
    return BehaviorMetric(
        name=name,
        numerator=numerator,
        denominator=denominator,
        value=_safe_ratio(numerator, denominator),
        excluded_count=len(excluded_cycle_ids),
        exclusion_reasons=exclusion_reasons,
        cycle_ids=_unique_sorted(positive_cycle_ids),
        eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
        excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
    )


def _scalar_metric(
    name: str,
    *,
    numerator: BehaviorScalar,
    denominator: int,
    value: BehaviorScalar,
    positive_cycle_ids: tuple[str, ...],
    eligible_cycle_ids: tuple[str, ...],
    excluded_cycle_ids: tuple[str, ...],
    exclusion_reasons: tuple[str, ...],
    native_currencies: tuple[str, ...] = (),
    note: str | None = None,
) -> BehaviorMetric:
    return BehaviorMetric(
        name=name,
        numerator=numerator,
        denominator=denominator,
        value=value,
        excluded_count=len(excluded_cycle_ids),
        exclusion_reasons=exclusion_reasons,
        cycle_ids=_unique_sorted(positive_cycle_ids),
        eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
        excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
        native_currencies=native_currencies,
        note=note,
    )


def _entry_attempt_metric(
    cycles: tuple[TradeCycle, ...],
) -> BehaviorMetric:
    attempts = sum(
        (item.opening_count + item.add_count for item in cycles),
        0,
    )
    denominator = len(cycles)
    value = (
        Decimal(attempts) / Decimal(denominator)
        if denominator
        else None
    )
    return _scalar_metric(
        "entry_attempt_count",
        numerator=attempts,
        denominator=denominator,
        value=value,
        positive_cycle_ids=tuple(item.cycle_id for item in cycles),
        eligible_cycle_ids=tuple(item.cycle_id for item in cycles),
        excluded_cycle_ids=(),
        exclusion_reasons=(),
        note=(
            "Observed opening_count + add_count; no same-entry-logic identity "
            "is inferred."
        ),
    )


def _unsupported_metrics(
    cycles: tuple[TradeCycle, ...],
    *,
    base_exclusions: Mapping[str, str],
    native_currencies: tuple[str, ...],
) -> dict[str, BehaviorMetric]:
    specs = {
        "turnover": (
            "TURNOVER_NOT_SUPPORTED_NO_TRADE_NOTIONAL_FACT",
            "TradeCycle retains activity IDs and counts, not traded notional; "
            "turnover is unavailable.",
        ),
        "invalidation_adherence": (
            "INVALIDATION_ADHERENCE_NOT_SUPPORTED_NO_EXIT_REASON_FACT",
            "Existing facts do not identify whether an exit was caused by an "
            "invalidation condition.",
        ),
        "same_entry_logic_attempt_count": (
            "ENTRY_LOGIC_NOT_SUPPORTED_NO_LOGIC_ID",
            "TradeCycle add counts are observable, but no exact entry-logic "
            "identity is stored.",
        ),
        "add_confirmation_risk_control": (
            "ADD_RISK_CONTROL_NOT_SUPPORTED_NO_COMBINED_RISK_FACT",
            "Decision and Cycle facts do not prove a new ADD confirmation or "
            "unchanged combined risk.",
        ),
        "planned_holding_period_mismatch": (
            "PLAN_HORIZON_NOT_SUPPORTED_NO_PLAN_HORIZON_FACT",
            "Current exact inputs do not include a versioned planned holding "
            "horizon to compare.",
        ),
    }
    return {
        name: _unavailable_metric(
            name,
            cycles,
            base_exclusions=base_exclusions,
            reason=reason,
            native_currencies=native_currencies,
            note=note,
        )
        for name, (reason, note) in specs.items()
    }


def _unavailable_metric(
    name: str,
    cycles: tuple[TradeCycle, ...],
    *,
    base_exclusions: Mapping[str, str],
    reason: str,
    native_currencies: tuple[str, ...] = (),
    note: str,
    availability: BehaviorMetricAvailability = BehaviorMetricAvailability.NOT_SUPPORTED,
) -> BehaviorMetric:
    exclusions = dict(base_exclusions) | dict.fromkeys(
        (item.cycle_id for item in cycles), reason,
    )
    metric = BehaviorMetric(
        name=name,
        numerator=None,
        denominator=None,
        value=None,
        excluded_count=len(exclusions),
        exclusion_reasons=(reason,),
        excluded_cycle_ids=tuple(sorted(exclusions)),
        native_currencies=native_currencies,
        note=note,
        availability=availability,
        unavailable_reason=reason,
    )
    return _with_cycle_reasons(metric, exclusions)
