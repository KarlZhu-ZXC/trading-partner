"""Local before/after budget thresholds, never a complete portfolio risk verdict."""

from __future__ import annotations

from datetime import datetime
from decimal import MAX_EMAX, MIN_EMIN, ROUND_HALF_EVEN, Decimal, localcontext
from typing import Any, Literal

from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.portfolio.budget_valuation import budget_book_cash
from domain.portfolio.models import AccountPosition, AccountSnapshot
from domain.risk.enums import RiskConfirmer
from domain.risk.models import RiskPolicy

_ZERO = Decimal(0)
_HUNDRED = Decimal(100)
_DISPLAY_UNIT = Decimal("0.000001")
_BOUNDARY_WARNINGS = (
    "FULL_PORTFOLIO_RISK_NOT_EVALUATED",
    "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON",
)


def _precision(values: list[Decimal]) -> int:
    """Keep all additions and threshold cross-products exact before display rounding.

    Both sides of a comparison multiply at most two values. Twice the widest
    whole/fractional span covers their coefficient alignment; count digits cover
    accumulation carry. This is local and does not change the caller's context.
    """
    if any(type(value) is not Decimal or not value.is_finite() for value in values):
        raise DataContractError("Budget comparison values must be finite decimals")
    width = max(
        (
            max(0, value.adjusted() + 1) + max(0, -int(value.as_tuple().exponent))
            for value in values
        ),
        default=1,
    )
    return max(96, width * 2 + len(str(len(values))) + 32)


def _stage(
    amount: Decimal | None,
    denominator: Decimal | None,
    limit: Decimal | None,
    direction: Literal["MAX", "MIN"],
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "value_percent": None,
        "denominator_value": denominator,
        "status": "NOT_EVALUATED",
    }
    if amount is None or denominator is None or denominator <= _ZERO:
        return result
    # Ratios are descriptive even when policy is unavailable. The threshold
    # decision uses exact cross-products, never the rounded ratio shown below.
    if limit is not None:
        actual, boundary = amount * _HUNDRED, denominator * limit
        breached = actual > boundary if direction == "MAX" else actual < boundary
        result["status"] = "BREACH" if breached else "WITHIN_THRESHOLD"
    result["value_percent"] = (amount * _HUNDRED / denominator).quantize(
        _DISPLAY_UNIT,
        rounding=ROUND_HALF_EVEN,
    )
    return result


def compare_selected_theme(
    snapshots: tuple[AccountSnapshot, ...],
    instrument_ids: tuple[str, ...],
    *,
    policy: RiskPolicy | None,
    now: datetime,
) -> dict[str, Any]:
    """Compare explicitly selected holdings against recorded gross value by currency."""
    require_aware_datetime(now, field_name="now")
    if any(max(s.account_as_of, s.fetched_at) > now for s in snapshots):
        raise DataContractError("Selected account snapshots must be available at read time")
    selected = set(instrument_ids)
    positions = [(snapshot, p) for snapshot in snapshots for p in snapshot.positions]
    if len(selected) != len(instrument_ids) or not selected <= {
        p.instrument_id for _, p in positions
    }:
        raise DataContractError("Select distinct Instruments held in these exact snapshots")
    if policy is not None and policy.created_at > now:
        policy = None
    limit = policy.theme_exposure_max_percent if policy is not None else None
    by_currency: dict[str, list[tuple[AccountSnapshot, AccountPosition]]] = {}
    for snapshot, position in positions:
        by_currency.setdefault(position.currency, []).append((snapshot, position))

    def gross(rows: list[tuple[AccountSnapshot, AccountPosition]]) -> Decimal | None:
        if any(p.market_value is None for _, p in rows):
            return None
        return sum(
            (p.market_value.copy_abs() for _, p in rows if p.market_value is not None), _ZERO,
        )

    groups = []
    with localcontext() as ctx:
        values = [p.market_value for _, p in positions if p.market_value is not None]
        if limit is not None:
            values.append(limit)
        ctx.prec = _precision(values)
        ctx.Emax, ctx.Emin = MAX_EMAX, MIN_EMIN
        for currency, rows in sorted(by_currency.items()):
            members = [(s, p) for s, p in rows if p.instrument_id in selected]
            value = gross(members)
            groups.append({
                "currency": currency,
                "selected_value": value,
                **_stage(value, gross(rows), limit, "MAX"),
                "members": [
                    {"snapshot_id": s.snapshot_id, "instrument_id": p.instrument_id,
                     "side": p.side.value, "market_value": p.market_value}
                    for s, p in members
                ],
                "missing_value_instrument_ids": sorted({
                    p.instrument_id for _, p in rows if p.market_value is None
                }),
            })
    return {
        "snapshot_ids": [s.snapshot_id for s in snapshots],
        "instrument_ids": instrument_ids,
        "as_of": now,
        "basis": "USER_SELECTED_HOLDINGS_GROSS_RECORDED_VALUE_BY_CURRENCY",
        "policy": None if policy is None else {
            "policy_id": policy.policy_id, "version": policy.version,
            "created_at": policy.created_at, "is_system_default": policy.is_system_default,
            "limit_percent": limit,
        },
        "groups": groups,
        "execution_effect": False,
    }


def compare_budget_policy(
    snapshot: AccountSnapshot,
    budget: dict[str, Any],
    *,
    instrument_ids: tuple[str, ...],
    policy: RiskPolicy | None,
    now: datetime,
) -> dict[str, Any]:
    """Apply current saved thresholds to one account, including its own cash."""
    return _compare_policy(
        budget,
        instrument_ids=instrument_ids,
        policy=policy,
        now=now,
        scope="SINGLE_ACCOUNT_BUDGET_THRESHOLDS",
        before_cash=budget_book_cash(snapshot),
        include_cash=True,
    )


def compare_combined_budget_policy(
    budget: dict[str, Any],
    *,
    instrument_ids: tuple[str, ...],
    policy: RiskPolicy | None,
    now: datetime,
) -> dict[str, Any]:
    """Selected-account security exposure; cash thresholds remain per-account."""
    return _compare_policy(
        budget,
        instrument_ids=instrument_ids,
        policy=policy,
        now=now,
        scope="SELECTED_ACCOUNTS_BUDGET_THRESHOLDS",
        before_cash=None,
        include_cash=False,
    )


def _compare_policy(
    budget: dict[str, Any],
    *,
    instrument_ids: tuple[str, ...],
    policy: RiskPolicy | None,
    now: datetime,
    scope: Literal["SINGLE_ACCOUNT_BUDGET_THRESHOLDS", "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS"],
    before_cash: Decimal | None,
    include_cash: bool,
) -> dict[str, Any]:
    """Shared policy metadata and exact threshold math, without synthetic snapshots."""
    require_aware_datetime(now, field_name="now")
    warning_codes = list(_BOUNDARY_WARNINGS)
    if not include_cash:
        warning_codes.append("BOOK_CASH_POLICY_NOT_APPLIED_TO_COMBINED_BALANCE")
    if not isinstance(policy, RiskPolicy) or (
        policy.is_system_default != (policy.confirmed_by is RiskConfirmer.SYSTEM_DEFAULT)
    ):
        policy = None
        warning_codes.append("RISK_POLICY_UNAVAILABLE")
    elif policy.created_at > now:
        policy = None
        warning_codes.append("RISK_POLICY_IN_FUTURE")
    elif policy.is_system_default:
        warning_codes.append("RISK_POLICY_DEFAULT_UNCONFIRMED")
    metadata = (
        None
        if policy is None
        else {
            "policy_id": policy.policy_id,
            "version": policy.version,
            "created_at": policy.created_at,
            "is_system_default": policy.is_system_default,
            "confirmed_by": policy.confirmed_by.value,
        }
    )
    limits = (
        (
            policy.single_position_max_percent,
            policy.gross_exposure_max_percent,
            policy.minimum_cash_percent,
        )
        if policy is not None
        else (None, None, None)
    )
    rows = {row["instrument_id"]: row for row in budget["assets"]}
    # The budget owns currency, complete holdings, long-only and future-fact
    # gates. A blocked budget cannot become a partially invented policy check.
    usable = budget["status"] != "UNAVAILABLE" and budget["revalued_nav"] is not None
    nav = budget["revalued_nav"] if usable else None
    before_cash = before_cash if usable and include_cash else None
    after_cash = budget["residual_cash"] if usable and include_cash else None
    values = [
        value
        for value in (
            nav,
            before_cash,
            after_cash,
            *limits,
            *(row[stage]["market_value"] for row in rows.values() for stage in ("before", "after")),
        )
        if value is not None
    ]
    with localcontext() as context:
        context.prec = _precision(values)
        context.Emax, context.Emin = MAX_EMAX, MIN_EMIN
        before_gross = (
            sum((row["before"]["market_value"] for row in rows.values()), _ZERO) if usable else None
        )
        after_gross = (
            sum((row["after"]["market_value"] for row in rows.values()), _ZERO) if usable else None
        )
        checks: list[dict[str, Any]] = []
        for instrument_id in dict.fromkeys(instrument_ids):
            row = rows.get(instrument_id) if usable else None
            checks.append(
                {
                    "rule_code": "POSITION_CONCENTRATION",
                    "instrument_id": instrument_id,
                    "direction": "MAX",
                    "basis": "GROSS_SECURITY_VALUE",
                    "limit_percent": limits[0],
                    "before": _stage(
                        row["before"]["market_value"] if row else None,
                        before_gross,
                        limits[0],
                        "MAX",
                    ),
                    "after": _stage(
                        row["after"]["market_value"] if row else None,
                        after_gross,
                        limits[0],
                        "MAX",
                    ),
                }
            )
        checks.append(
            {
                "rule_code": "GROSS_SECURITY_EXPOSURE",
                "instrument_id": None,
                "direction": "MAX",
                "basis": "REVALUED_NAV",
                "limit_percent": limits[1],
                "before": _stage(before_gross, nav, limits[1], "MAX"),
                "after": _stage(after_gross, nav, limits[1], "MAX"),
            }
        )
        if include_cash:
            checks.append(
                {
                    "rule_code": "BOOK_CASH_RATIO",
                    "instrument_id": None,
                    "direction": "MIN",
                    "basis": "REVALUED_NAV",
                    "limit_percent": limits[2],
                    "before": _stage(before_cash, nav, limits[2], "MIN"),
                    "after": _stage(after_cash, nav, limits[2], "MIN"),
                }
            )
    stages = [row[stage]["status"] for row in checks for stage in ("before", "after")]
    evaluated = sum(status != "NOT_EVALUATED" for status in stages)
    status = (
        "UNAVAILABLE" if not evaluated else "COMPARED" if evaluated == len(stages) else "PARTIAL"
    )
    return {
        "scope": scope,
        "status": status,
        "as_of": now,
        "policy": metadata,
        "checks": checks,
        "warning_codes": warning_codes,
        "execution_effect": False,
    }
