"""Explicit selected-account budgets with common prices and account-local funding."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import MAX_EMAX, MIN_EMIN, Decimal, localcontext
from typing import Any

from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.portfolio.budget_preview import (
    BudgetBuy,
    budget_valuations,
    calculate_account_budget,
    funding_source_readable,
)
from domain.portfolio.budget_valuation import BudgetValuation, budget_book_cash
from domain.portfolio.enums import AccountEnvironment
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import position_preview_precision

_ZERO = Decimal(0)
_DISPLAY_UNIT = Decimal("0.000001")
COMBINED_BUDGET_ACCOUNT_LIMIT = 10


@dataclass(frozen=True, slots=True)
class CombinedBudgetBuy:
    snapshot_id: str
    buy: BudgetBuy

    def __post_init__(self) -> None:
        if (
            not isinstance(self.snapshot_id, str)
            or not self.snapshot_id.strip()
            or len(self.snapshot_id) > 128
            or not isinstance(self.buy, BudgetBuy)
        ):
            raise DataContractError("Each combined buy requires one exact saved account")


def selected_account_budget(
    snapshot: AccountSnapshot,
    buys: tuple[BudgetBuy, ...],
    valuations: tuple[BudgetValuation, ...],
    now: datetime,
) -> dict[str, Any]:
    return calculate_account_budget(
        snapshot, buys, valuations=valuations, now=now, independent_funding=True,
    )


def _complete_sum(values: list[Decimal | None]) -> Decimal | None:
    return (
        None
        if any(value is None for value in values)
        else sum(
            (value for value in values if value is not None),
            _ZERO,
        )
    )


def _assets(accounts: list[dict[str, Any]], nav: Decimal) -> list[dict[str, Any]]:
    grouped: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for account in accounts:
        for asset in account["assets"]:
            grouped.setdefault(asset["instrument_id"], []).append(
                (account["account"]["snapshot_id"], asset),
            )
    result = []
    for instrument_id, contributions in grouped.items():
        rows = [value for _, value in contributions]
        selected = next((row for row in rows if row["selected"]), None)
        stages = {}
        for stage in ("before", "after"):
            value = sum((row[stage]["market_value"] for row in rows), _ZERO)
            stages[stage] = {
                "quantity": sum((row[stage]["quantity"] for row in rows), _ZERO),
                "market_value": value,
                "weight_percent": (value / nav * 100).quantize(_DISPLAY_UNIT),
            }
        result.append(
            {
                "instrument_id": instrument_id,
                "selected": selected is not None,
                "assumed_price": rows[0]["assumed_price"],
                "valuation_basis": rows[0]["valuation_basis"],
                "allocated": sum((row["allocated"] for row in rows), _ZERO),
                "quantity_added": sum((row["quantity_added"] for row in rows), _ZERO),
                "trade_unit_basis": selected["trade_unit_basis"] if selected else "UNCHANGED",
                "snapshot_ids": [snapshot_id for snapshot_id, _ in contributions],
                **stages,
            }
        )
    return result


def require_distinct_real_accounts(snapshots: tuple[AccountSnapshot, ...]) -> None:
    if (
        not isinstance(snapshots, tuple)
        or not 2 <= len(snapshots) <= COMBINED_BUDGET_ACCOUNT_LIMIT
        or any(not isinstance(snapshot, AccountSnapshot) for snapshot in snapshots)
    ):
        raise DataContractError(
            f"Select two to {COMBINED_BUDGET_ACCOUNT_LIMIT} saved accounts"
        )
    snapshot_ids = {snapshot.snapshot_id for snapshot in snapshots}
    identities = {(s.provider, s.environment, s.account_ref) for s in snapshots}
    if len(snapshot_ids) != len(snapshots) or len(identities) != len(snapshots):
        raise DataContractError("Each exact account may appear only once in a combined budget")
    if any(snapshot.environment is not AccountEnvironment.REAL for snapshot in snapshots):
        raise DataContractError("Combined budgets require explicitly selected real accounts")


def calculate_combined_budget(
    snapshots: tuple[AccountSnapshot, ...],
    buys: tuple[CombinedBudgetBuy, ...],
    *,
    now: datetime,
) -> dict[str, Any]:
    require_aware_datetime(now, field_name="now")
    require_distinct_real_accounts(snapshots)
    if (
        not isinstance(buys, tuple)
        or len(buys) > 3
        or any(not isinstance(buy, CombinedBudgetBuy) for buy in buys)
    ):
        raise DataContractError("Select up to three validated buys")
    currencies = {snapshot.base_currency.upper() for snapshot in snapshots}
    if len(currencies) != 1:
        raise DataContractError("Combined budgets require one common native currency")
    if {buy.snapshot_id for buy in buys} - {snapshot.snapshot_id for snapshot in snapshots}:
        raise DataContractError("Every buy must name an explicitly selected saved account")
    valuations = budget_valuations(tuple(buy.buy for buy in buys))
    local_buys = {
        snapshot.snapshot_id: tuple(
            item.buy for item in buys if item.snapshot_id == snapshot.snapshot_id
        )
        for snapshot in snapshots
    }
    with localcontext() as context:
        context.prec = max(
            position_preview_precision(
                snapshot,
                valuations[0].instrument if valuations else None,
                budget_book_cash(snapshot),
                *(p.market_value for p in snapshot.positions),
                *(p.quantity for p in snapshot.positions),
                *(value for item in buys for value in (item.buy.price, item.buy.quantity)),
            )
            for snapshot in snapshots
        )
        context.Emax, context.Emin = MAX_EMAX, MIN_EMIN
        accounts = [
            selected_account_budget(snapshot, local_buys[snapshot.snapshot_id], valuations, now)
            for snapshot in snapshots
        ]
        unavailable = any(account["status"] == "UNAVAILABLE" for account in accounts)
        nav = (
            None
            if unavailable
            else _complete_sum([account["revalued_nav"] for account in accounts])
        )
        allocated = _complete_sum([account["total_allocated"] for account in accounts])
        cash = _complete_sum(
            [
                account["account"]["cash"]
                if funding_source_readable(snapshot, local_buys[snapshot.snapshot_id], now)
                else None
                for snapshot, account in zip(snapshots, accounts, strict=True)
            ]
        )
        residual = _complete_sum([account["residual_cash"] for account in accounts])
        funding = (
            "ACCOUNT_DEFICIT"
            if any(account["funding_status"] == "EXCEEDS_BOOK_CASH" for account in accounts)
            else "WITHIN_EACH_ACCOUNT_BOOK_CASH"
            if all(account["funding_status"] == "WITHIN_BOOK_CASH" for account in accounts)
            else "UNKNOWN"
        )
        status = (
            "UNAVAILABLE"
            if unavailable
            else "UNKNOWN"
            if any(account["status"] == "UNKNOWN" for account in accounts)
            else "THEORETICAL_ONLY"
            if any(account["status"] == "THEORETICAL_ONLY" for account in accounts)
            else "CALCULATED"
        )
        assets = _assets(accounts, nav) if nav is not None else []
    warning_codes = [
        "SELECTED_REAL_SAME_CURRENCY_ACCOUNTS_ONLY",
        "CASH_NOT_TRANSFERRED_BETWEEN_ACCOUNTS",
        *(["SELECTED_ASSETS_REVALUED_AT_COMMON_ASSUMED_PRICES"] if buys else []),
        *(
            code
            for account in accounts
            for code in account["warning_codes"]
            if code != "SINGLE_ACCOUNT_SPOT_SCOPE"
        ),
    ]
    account_times = [snapshot.account_as_of for snapshot in snapshots]
    fetched_times = [snapshot.fetched_at for snapshot in snapshots]
    if len(set(account_times)) > 1 or len(set(fetched_times)) > 1:
        warning_codes.append("ACCOUNT_SNAPSHOT_TIMES_DIFFER")
    return {
        "basis": "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS"
        if buys else "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS",
        "accounts": accounts,
        "inputs": [
            {
                "snapshot_id": item.snapshot_id,
                "instrument_id": item.buy.instrument.instrument_id,
                "price": item.buy.price,
                "quantity": item.buy.quantity,
            }
            for item in buys
        ],
        "currency": snapshots[0].base_currency.upper(),
        "environment": AccountEnvironment.REAL.value,
        "as_of": now,
        "account_as_of_min": min(account_times),
        "account_as_of_max": max(account_times),
        "fetched_at_min": min(fetched_times),
        "fetched_at_max": max(fetched_times),
        "status": status,
        "funding_status": funding,
        "revalued_nav": nav,
        "total_allocated": allocated,
        "original_cash": cash,
        "residual_cash": residual,
        "assets": assets,
        "warning_codes": list(dict.fromkeys(warning_codes)),
        "execution_effect": False,
    }
