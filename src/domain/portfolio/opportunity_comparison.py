"""Independent uses of one allocation, on one shared saved-account valuation basis."""

from datetime import datetime
from decimal import ROUND_DOWN, Decimal, localcontext
from typing import Any

from domain.common.enums import Market
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.portfolio.budget_preview import budget_account
from domain.portfolio.budget_valuation import BudgetValuation as OpportunityCandidate
from domain.portfolio.budget_valuation import (
    budget_book_cash,
    budget_instrument_supported,
    require_positive_decimal,
    revalued_nav,
    snapshot_warnings,
)
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import position_preview_precision

ZERO = Decimal(0)
BASIS = "INDEPENDENT_ALTERNATIVES_COMMON_PRICE_VECTOR_NAV"


def calculate_opportunity_comparison(
    snapshot: AccountSnapshot,
    allocation: Decimal,
    candidates: tuple[OpportunityCandidate, ...],
    *,
    now: datetime,
) -> dict[str, Any]:
    require_aware_datetime(now, field_name="now")
    require_positive_decimal(allocation)
    if not isinstance(candidates, tuple) or not 2 <= len(candidates) <= 3:
        raise DataContractError("Choose two or three distinct local stock/ETF candidates")
    if len({c.instrument.instrument_id for c in candidates}) != len(candidates):
        raise DataContractError("Candidates must be distinct exact instruments")
    with localcontext() as context:
        context.prec = position_preview_precision(
            snapshot,
            candidates[0].instrument,
            allocation,
            budget_book_cash(snapshot),
            *(c.price for c in candidates),
            *(p.quantity for p in snapshot.positions),
            *(p.market_value for p in snapshot.positions),
        )
        return _calculate(snapshot, allocation, candidates, now=now)


def _calculate(
    snapshot: AccountSnapshot,
    allocation: Decimal,
    candidates: tuple[OpportunityCandidate, ...],
    *,
    now: datetime,
) -> dict[str, Any]:
    warnings = list(snapshot.warning_codes) + [
        "HISTORICAL_SNAPSHOT_HYPOTHESIS",
        "INDEPENDENT_ALTERNATIVES_NOT_SIMULTANEOUS_BUYS",
        "COMMON_CANDIDATE_PRICE_VECTOR",
        "FEES_TAX_SLIPPAGE_NOT_INCLUDED",
        "BOOK_CASH_NOT_EXECUTABLE_BUYING_POWER",
        "SINGLE_ACCOUNT_SPOT_SCOPE",
        "RISK_POLICY_NOT_EVALUATED",
        "SETTLEMENT_AND_RESERVED_CASH_NOT_VERIFIED",
        "OTHER_ASSETS_HELD_AT_SNAPSHOT_VALUE",
    ]
    warnings.extend(snapshot_warnings(snapshot, now))
    account = budget_account(snapshot)
    cash = account["cash"]
    if cash is None:
        warnings.append("CASH_AND_FUNDING_UNKNOWN")
    result: dict[str, Any] = {
        "account": account,
        "inputs": {
            "allocation": allocation,
            "candidates": [
                {"instrument_id": c.instrument.instrument_id, "price": c.price} for c in candidates
            ],
        },
        "status": "UNAVAILABLE",
        "revalued_nav": None,
        "baseline_assets": [],
        "cash_alternative": {
            "allocated": ZERO,
            "unspent_allocation": allocation,
            "residual_cash": None,
            "status": "UNAVAILABLE",
        },
        "alternatives": [
            {
                "instrument_id": c.instrument.instrument_id,
                "symbol": c.instrument.symbol,
                "name": c.instrument.name,
                "market": c.instrument.market.value,
                "currency": c.instrument.currency,
                "metadata_version": c.instrument.metadata_version,
                "assumed_price": c.price,
                "status": "UNAVAILABLE",
                "funding_status": "UNKNOWN",
                "quantity_added": None,
                "theoretical_quantity": None,
                "allocated": None,
                "unspent_allocation": None,
                "residual_cash": None,
                "before": None,
                "after": None,
                "warning_codes": [],
            }
            for c in candidates
        ],
        "warning_codes": warnings,
        "execution_effect": False,
        "basis": BASIS,
    }
    selected = {candidate.instrument.instrument_id: candidate for candidate in candidates}
    nav, blockers = revalued_nav(snapshot, selected, now)
    warnings.extend(blockers)
    if snapshot.account_as_of > now or snapshot.fetched_at > now:
        return result
    baseline: dict[str, dict[str, Decimal]] = {}
    if nav is not None:
        holdings = {p.instrument_id: p for p in snapshot.positions}
        for key in dict.fromkeys([*selected, *holdings]):
            candidate, holding = selected.get(key), holdings.get(key)
            quantity = holding.quantity if holding else ZERO
            saved_value = holding.market_value if holding else ZERO
            assert saved_value is not None
            value = quantity * candidate.price if candidate else saved_value
            baseline[key] = {
                "quantity": quantity,
                "market_value": value,
                "weight_percent": (value / nav * 100).quantize(Decimal("0.000001")),
            }
            result["baseline_assets"].append({
                "instrument_id": key,
                "basis": "USER_ASSUMED_PRICE" if candidate else "SAVED_MARKET_VALUE",
                "saved_market_value": saved_value,
                **baseline[key],
            })
        result.update(status="CALCULATED", revalued_nav=nav)
    result["cash_alternative"].update(
        residual_cash=cash,
        status="UNKNOWN" if cash is None else "CALCULATED",
    )
    for candidate, item in zip(candidates, result["alternatives"], strict=True):
        if not budget_instrument_supported(candidate.instrument):
            item["warning_codes"].append("INSTRUMENT_OUT_OF_SCOPE")
            continue
        if candidate.instrument.currency.upper() != snapshot.base_currency.upper():
            item["warning_codes"].append("CURRENCY_MISMATCH_NO_FX")
            continue
        theoretical = candidate.instrument.market is Market.A_SHARE
        quantity_added = (
            None
            if theoretical
            else (allocation / candidate.price).to_integral_value(rounding=ROUND_DOWN)
        )
        allocated = allocation if quantity_added is None else quantity_added * candidate.price
        residual = None if cash is None else cash - allocated
        if theoretical:
            item["warning_codes"].append("ACTION_TRADE_UNIT_UNKNOWN")
        elif quantity_added == ZERO:
            item["warning_codes"].append("ALLOCATION_BELOW_ONE_WHOLE_SHARE")
        if residual is not None and residual < ZERO:
            item["warning_codes"].append("ALTERNATIVE_EXCEEDS_BOOK_CASH")
        theoretical_quantity = None
        if theoretical:
            estimate = allocation / candidate.price
            # Eight decimal places for ordinary estimates, at least eight significant
            # digits for tiny positive ones. Never display a positive allocation as zero.
            theoretical_quantity = estimate.quantize(
                Decimal(1).scaleb(min(-8, estimate.adjusted() - 7))
            )
        item.update(
            status="THEORETICAL_ONLY" if theoretical else "CALCULATED",
            funding_status="UNKNOWN"
            if residual is None
            else "EXCEEDS_BOOK_CASH"
            if residual < ZERO
            else "WITHIN_BOOK_CASH",
            quantity_added=quantity_added,
            theoretical_quantity=theoretical_quantity,
            allocated=allocated,
            unspent_allocation=allocation - allocated,
            residual_cash=residual,
        )
        if nav is not None:
            before = baseline[candidate.instrument.instrument_id]
            value = before["market_value"] + allocated
            item["before"] = before
            item["after"] = {
                "quantity": None if quantity_added is None else before["quantity"] + quantity_added,
                "market_value": value,
                "weight_percent": (value / nav * 100).quantize(Decimal("0.000001")),
            }
    return result
