"""Display selected native budgets in a reference currency without pooling cash."""

from datetime import datetime
from decimal import Decimal, localcontext
from typing import Any

from domain.portfolio.models import AccountSnapshot
from domain.portfolio.published_fx import (
    REFERENCE_CURRENCIES,
    PublishedFxCoverage,
    publication_day,
)

_AMOUNT_KEYS = ("revalued_nav", "total_allocated", "residual_cash")
_CENT = Decimal("0.01")


def _amount(values: list[Decimal | None]) -> Decimal | None:
    known = [value for value in values if value is not None]
    if len(known) != len(values):
        return None
    with localcontext() as ctx:
        ctx.prec = max(
            64,
            max((value.adjusted() + 1 for value in known), default=0)
            + max((max(0, -int(value.as_tuple().exponent)) for value in known), default=0) + 4,
        )
        return sum(known, Decimal(0)).quantize(_CENT)


def project_reference_budget(
    snapshots: tuple[AccountSnapshot, ...],
    native_budgets: list[dict[str, Any]],
    target: str,
    rates: PublishedFxCoverage,
    *,
    now: datetime,
) -> dict[str, Any]:
    rows = []
    all_amounts = []
    for snapshot, native in zip(snapshots, native_budgets, strict=True):
        currency = snapshot.base_currency.upper()
        day = publication_day(snapshot.account_as_of)
        notice = rates.visible(day) if currency != target else None
        if snapshot.account_as_of > now or snapshot.fetched_at > now:
            fx_status = "SOURCE_AMOUNT_UNAVAILABLE"
        elif currency == target:
            fx_status = "SAME_CURRENCY"
        elif currency not in REFERENCE_CURRENCIES:
            fx_status = "CURRENCY_UNSUPPORTED"
        elif notice is None:
            fx_status = rates.gaps.get(day, "PUBLICATION_UNAVAILABLE")
        else:
            fx_status = (
                "REFERENCE_RATE"
                if notice.convert(Decimal(1), currency, target) is not None
                else "CURRENCY_RATE_UNAVAILABLE"
            )
        converted: dict[str, Decimal | None] = dict.fromkeys(_AMOUNT_KEYS)
        for key in _AMOUNT_KEYS:
            amount = native[key]
            if key == "total_allocated" and amount == 0:
                converted[key] = amount
            elif amount is not None:
                if fx_status == "SAME_CURRENCY":
                    converted[key] = amount
                elif fx_status == "REFERENCE_RATE" and notice is not None:
                    converted[key] = notice.convert(amount, currency, target)
        all_amounts.append(converted)
        rows.append({
            "native": native,
            "reference": {key: _amount([value]) for key, value in converted.items()},
            "fx_status": fx_status,
            "rate": notice.source_receipt() if fx_status == "REFERENCE_RATE" and notice else None,
        })

    return {
        "basis": "SELECTED_BUDGET_PRIOR_PUBLICATION_DAY_V1",
        "target_currency": target,
        "as_of": now,
        "accounts": rows,
        "reference_revalued_nav": _amount([row["revalued_nav"] for row in all_amounts]),
        "reference_total_allocated": _amount([row["total_allocated"] for row in all_amounts]),
        "execution_effect": False,
    }
