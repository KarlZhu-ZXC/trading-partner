"""Native-currency and per-cycle return metrics."""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal

from domain.behavior.metric_values import (
    _reason_union,
    _scalar_metric,
    _unique_sorted,
    _with_cycle_reasons,
)
from domain.behavior.models import (
    BehaviorMetric,
)
from domain.portfolio.models import TradeCycle


def _money_average_metric(
    name: str,
    cycles: tuple[TradeCycle, ...],
    exclusions: dict[str, str],
    *,
    opposite_reason: str,
) -> BehaviorMetric:
    valid_cycles = tuple(item for item in cycles if item.currency is not None)
    ids = tuple(item.cycle_id for item in valid_cycles)
    currencies = _unique_sorted(
        item.currency for item in valid_cycles if item.currency is not None
    )
    exclusions.update({
        item.cycle_id: "NATIVE_CURRENCY_UNAVAILABLE"
        for item in cycles if item.currency is None
    })
    reasons = _unique_sorted((*exclusions.values(), opposite_reason))
    total: Decimal | None = None
    value: Decimal | None = None
    note: str | None = None
    denominator = len(valid_cycles)
    if len(currencies) == 1:
        values = [
            item.net_realized_pnl for item in valid_cycles if item.net_realized_pnl is not None
        ]
        total = sum(values, Decimal(0))
        denominator = len(values)
        value = total / Decimal(denominator) if denominator else None
    else:
        if currencies:
            reasons = _unique_sorted((*reasons, "MULTIPLE_NATIVE_CURRENCIES"))
        note = "Native-currency values are not converted or summed across currencies."
    metric = _scalar_metric(
        name,
        numerator=total,
        denominator=denominator,
        value=value,
        positive_cycle_ids=ids,
        eligible_cycle_ids=ids,
        excluded_cycle_ids=tuple(sorted(exclusions)),
        exclusion_reasons=reasons,
        native_currencies=currencies,
        note=note,
    )
    return _with_cycle_reasons(metric, exclusions)


def _verified_net(cycle: TradeCycle) -> Decimal:
    # Only cycles from the verified net cohort can enter a return or payoff.
    net = cycle.net_realized_pnl
    if net is None or not net.is_finite():
        raise ValueError("Expected verified net P/L")
    return net


def _cycle_return(cycle: TradeCycle) -> Decimal:
    assert cycle.maximum_deployed_capital is not None
    return _verified_net(cycle) / cycle.maximum_deployed_capital


def _return_eligible_cycles(
    cycles: tuple[TradeCycle, ...],
    base_exclusions: Mapping[str, str],
) -> tuple[tuple[TradeCycle, ...], dict[str, str]]:
    eligible: list[TradeCycle] = []
    excluded = dict(base_exclusions)
    for cycle in cycles:
        if cycle.net_realized_pnl is None or not cycle.net_realized_pnl.is_finite():
            excluded.setdefault(cycle.cycle_id, "NET_PNL_UNAVAILABLE")
            continue
        capital = cycle.maximum_deployed_capital
        if capital is None or not capital.is_finite() or capital <= 0:
            excluded[cycle.cycle_id] = "MAXIMUM_DEPLOYED_CAPITAL_UNAVAILABLE"
            continue
        if cycle.currency is None or not cycle.currency.strip():
            excluded[cycle.cycle_id] = "NATIVE_CURRENCY_UNAVAILABLE"
            continue
        try:
            value = _cycle_return(cycle)
        except (ArithmeticError, ValueError):
            excluded[cycle.cycle_id] = "CYCLE_RETURN_UNAVAILABLE"
            continue
        if not value.is_finite():
            excluded[cycle.cycle_id] = "CYCLE_RETURN_UNAVAILABLE"
            continue
        eligible.append(cycle)
    return tuple(eligible), excluded


def _return_average_metric(
    name: str,
    cycles: tuple[TradeCycle, ...],
    *,
    excluded_cycle_ids: tuple[str, ...],
    exclusion_reasons: tuple[str, ...],
) -> BehaviorMetric:
    values = tuple(_cycle_return(item) for item in cycles)
    total = sum(values, Decimal(0))
    denominator = len(values)
    value = (
        total / Decimal(denominator)
        if denominator
        else None
    )
    return _scalar_metric(
        name,
        numerator=total,
        denominator=denominator,
        value=value,
        positive_cycle_ids=tuple(item.cycle_id for item in cycles),
        eligible_cycle_ids=tuple(item.cycle_id for item in cycles),
        excluded_cycle_ids=excluded_cycle_ids,
        exclusion_reasons=exclusion_reasons,
        native_currencies=_unique_sorted(
            item.currency for item in cycles if item.currency is not None
        ),
        note=(
            "Equal-weight average of per-cycle net P/L divided by maximum "
            "deployed capital; value is a fraction (0.2 = 20%)."
        ),
    )


def _return_payoff_metric(
    wins: tuple[TradeCycle, ...],
    losses: tuple[TradeCycle, ...],
    *,
    excluded_cycle_ids: tuple[str, ...],
    exclusion_reasons: tuple[str, ...],
) -> BehaviorMetric:
    win_values = tuple(_cycle_return(item) for item in wins)
    loss_values = tuple(_cycle_return(item) for item in losses)
    win_total = sum(win_values, Decimal(0))
    loss_total = sum((abs(item) for item in loss_values), Decimal(0))
    win_count = len(win_values)
    loss_count = len(loss_values)
    average_win = win_total / Decimal(win_count) if win_count else Decimal(0)
    average_loss = loss_total / Decimal(loss_count) if loss_count else Decimal(0)
    value = average_win / average_loss if win_count and loss_count and average_loss else None
    return _scalar_metric(
        "return_payoff_ratio",
        numerator=win_total,
        denominator=loss_count,
        value=value,
        positive_cycle_ids=tuple(item.cycle_id for item in wins),
        eligible_cycle_ids=tuple(item.cycle_id for item in (*wins, *losses)),
        excluded_cycle_ids=excluded_cycle_ids,
        exclusion_reasons=exclusion_reasons,
        native_currencies=_unique_sorted(
            item.currency
            for item in (*wins, *losses)
            if item.currency is not None
        ),
        note=(
            "Dimensionless ratio of equal-weight average winning-cycle return "
            "to absolute average losing-cycle return."
        ),
    )


def _payoff_metric(
    wins: tuple[TradeCycle, ...],
    losses: tuple[TradeCycle, ...],
    pnl_exclusions: dict[str, str],
) -> BehaviorMetric:
    all_cycles = (*wins, *losses)
    valid_cycles = tuple(item for item in all_cycles if item.currency is not None)
    missing_currency = tuple(item.cycle_id for item in all_cycles if item.currency is None)
    currencies = _unique_sorted(
        item.currency for item in valid_cycles if item.currency is not None
    )
    ids = tuple(item.cycle_id for item in valid_cycles)
    pnl_reasons = _unique_sorted(pnl_exclusions.values())
    reasons = _reason_union(pnl_reasons, ("FLAT_OR_NON_PAYOFF",))
    valid_wins = tuple(item for item in wins if item.currency is not None)
    valid_losses = tuple(item for item in losses if item.currency is not None)
    has_both_sides = bool(valid_wins) and bool(valid_losses)
    if len(currencies) != 1 or missing_currency:
        exclusions = pnl_exclusions | dict.fromkeys(
            missing_currency, "NATIVE_CURRENCY_UNAVAILABLE",
        )
        metric = _scalar_metric(
            "payoff_ratio",
            numerator=None,
            denominator=len(valid_losses),
            value=None,
            positive_cycle_ids=tuple(item.cycle_id for item in valid_wins),
            eligible_cycle_ids=ids,
            excluded_cycle_ids=tuple(sorted(exclusions)),
            exclusion_reasons=_reason_union(
                reasons,
                ("NATIVE_CURRENCY_UNAVAILABLE",) if missing_currency else (),
                ("MULTIPLE_NATIVE_CURRENCIES",) if len(currencies) > 1 else (),
            ),
            native_currencies=currencies,
            note="Payoff ratio is undefined without a single native currency and both sides.",
        )
        return _with_cycle_reasons(metric, exclusions)
    gross_wins = sum(
        (_verified_net(item) for item in valid_wins),
        Decimal(0),
    )
    gross_losses = sum(
        (abs(_verified_net(item)) for item in valid_losses),
        Decimal(0),
    )
    average_win = gross_wins / Decimal(len(valid_wins)) if valid_wins else Decimal(0)
    average_loss = gross_losses / Decimal(len(valid_losses)) if valid_losses else Decimal(0)
    value = average_win / average_loss if has_both_sides and average_loss != 0 else None
    metric = _scalar_metric(
        "payoff_ratio",
        numerator=gross_wins,
        denominator=len(valid_losses),
        value=value,
        positive_cycle_ids=tuple(item.cycle_id for item in wins),
        eligible_cycle_ids=ids,
        excluded_cycle_ids=tuple(sorted(pnl_exclusions)),
        exclusion_reasons=pnl_reasons,
        native_currencies=currencies,
        note=(
            "Payoff ratio is average winning-cycle P/L divided by absolute "
            "average losing-cycle P/L."
        ),
    )
    return _with_cycle_reasons(metric, pnl_exclusions)
