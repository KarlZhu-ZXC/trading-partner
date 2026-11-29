"""Selected saved holdings expressed using reference rates visible at each snapshot."""

from collections import defaultdict
from datetime import datetime
from decimal import Decimal, localcontext
from typing import Any

from domain.portfolio.budget_preview import calculate_account_budget
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.published_fx import (
    REFERENCE_CURRENCIES,
    PublishedFxCoverage,
    publication_day,
)


def _display_money(amount: Decimal) -> Decimal:
    with localcontext() as context:
        context.prec = max(34, amount.adjusted() + 4)
        return amount.quantize(Decimal("0.01"))


def project_reference_holdings(
    snapshots: tuple[AccountSnapshot, ...],
    target: str,
    rates: PublishedFxCoverage,
    *,
    now: datetime,
) -> dict[str, Any]:
    accounts = []
    positions: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
    for snapshot in snapshots:
        native = calculate_account_budget(snapshot, (), valuations=(), now=now)
        currency = snapshot.base_currency.upper()
        day = publication_day(snapshot.account_as_of)
        notice = rates.visible(day) if currency != target else None
        native_nav = native["account"]["net_assets"]
        if (
            native_nav is not None
            and native_nav <= 0
            or snapshot.account_as_of > now
            or snapshot.fetched_at > now
        ):
            native_nav = None
        if native_nav is None:
            status, reference_nav = "NATIVE_VALUATION_UNAVAILABLE", None
        elif currency == target:
            status, reference_nav = "SAME_CURRENCY", native_nav
        elif currency not in REFERENCE_CURRENCIES:
            status, reference_nav = "CURRENCY_UNSUPPORTED", None
        elif notice is None:
            status, reference_nav = rates.gaps.get(day, "PUBLICATION_UNAVAILABLE"), None
        else:
            reference_nav = notice.convert(native_nav, currency, target)
            status = "REFERENCE_RATE" if reference_nav is not None else "CURRENCY_RATE_UNAVAILABLE"
        assets = [
            {
                "instrument_id": asset["instrument_id"],
                "market_value": asset["before"]["market_value"],
            }
            for asset in native["assets"]
        ]
        if reference_nav is not None:
            for asset in assets:
                amount = asset["market_value"]
                reference_value = notice.convert(amount, currency, target) if notice else amount
                assert reference_value is not None  # the same rates converted this account's NAV
                positions[asset["instrument_id"]].append((snapshot.snapshot_id, reference_value))
        accounts.append(
            {
                "account": native["account"],
                "native_assets": assets,
                "reference_nav": reference_nav,
                "status": status,
                "warning_codes": native["warning_codes"],
                "holdings_status": "UNAVAILABLE" if native["revalued_nav"] is None else "AVAILABLE",
                "rate": notice.source_receipt()
                if status == "REFERENCE_RATE" and notice is not None
                else None,
            }
        )

    nav = gross = None
    assets = []
    nav_complete = all(row["reference_nav"] is not None for row in accounts)
    holdings_complete = nav_complete and all(
        row["holdings_status"] == "AVAILABLE" for row in accounts
    )
    if nav_complete:
        amounts = [row["reference_nav"] for row in accounts]
        amounts.extend(value for parts in positions.values() for _, value in parts)
        with localcontext() as context:
            context.prec = max(
                96,
                2
                * max(
                    max(0, value.adjusted() + 1) + max(0, -int(value.as_tuple().exponent))
                    for value in amounts
                )
                + 32,
            )
            nav = sum((row["reference_nav"] for row in accounts), Decimal(0))
            if holdings_complete:
                totals = {
                    key: sum((value for _, value in parts), Decimal(0))
                    for key, parts in positions.items()
                }
                gross = sum(totals.values(), Decimal(0))
                assets = [
                    {
                        "instrument_id": key,
                        "reference_market_value": _display_money(value),
                        "nav_weight_percent": (value / nav * 100).quantize(Decimal("0.000001")),
                        "security_concentration_percent": (
                            (value / gross * 100).quantize(Decimal("0.000001")) if gross else None
                        ),
                        "snapshot_ids": [snapshot_id for snapshot_id, _ in positions[key]],
                    }
                    for key, value in sorted(totals.items(), key=lambda item: (-item[1], item[0]))
                ]
    for row in accounts:
        if row["reference_nav"] is not None:
            row["reference_nav"] = _display_money(row["reference_nav"])
    return {
        "basis": "SELECTED_HOLDINGS_PRIOR_PUBLICATION_DAY_V1",
        "target_currency": target,
        "as_of": now,
        "accounts": accounts,
        "reference_nav": _display_money(nav) if nav is not None else None,
        "reference_gross_security_value": _display_money(gross) if gross is not None else None,
        "assets": assets,
        "status": "AVAILABLE"
        if holdings_complete
        else "PARTIAL"
        if nav_complete
        else "UNAVAILABLE",
        "execution_effect": False,
    }
