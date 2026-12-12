"""Scenario arithmetic only. Supplied fund lists and FX rates never become market facts."""

from collections import defaultdict
from decimal import Decimal, localcontext
from typing import Any

from application.dto.portfolio_diagnostics import PortfolioDiagnosticsInput
from domain.common.enums import AssetType
from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import positions_complete

_ZERO = Decimal(0)


def _ratio(value: Decimal, nav: Decimal | None) -> Decimal | None:
    return value * 100 / nav if nav is not None and nav > 0 else None


def scenario(snapshot: AccountSnapshot, body: PortfolioDiagnosticsInput) -> dict[str, Any]:
    """Apply quote, owner-defined sector and FX changes in succession to the same units."""
    with localcontext(prec=96):
        return _scenario(snapshot, body)


def _scenario(snapshot: AccountSnapshot, body: PortfolioDiagnosticsInput) -> dict[str, Any]:
    holdings = {p.instrument_id for p in snapshot.positions}
    currencies = {p.currency for p in snapshot.positions}
    funds = {f.fund_id: f for f in body.funds}
    fx = {f.currency: f for f in body.fx}
    if not funds.keys() <= holdings or not fx.keys() <= currencies or snapshot.base_currency in fx:
        raise DataContractError("Unmatched fund or currency")
    if any(f.observed_at > snapshot.account_as_of for f in body.funds):
        raise DataContractError("A later disclosure cannot describe this saved book")
    components = {c.instrument_id for f in body.funds for c in f.components}
    sector = set(body.sector)
    if not sector <= holdings | components:
        raise DataContractError("Industry assumptions require observed instruments")
    nav = snapshot.native_net_assets
    totals: dict[str, dict[str, Decimal]] = defaultdict(dict)
    gaps: list[dict[str, Any]] = []
    exposures: list[dict[str, Any]] = []
    verified_types = "ASSET_TYPE_ASSUMED_EQUITY" not in snapshot.warning_codes
    market_change = sector_change = fx_change = _ZERO
    for position in snapshot.positions:
        ref = position.instrument_id
        asset = parse_instrument_id(ref)[0]
        reported = position.reported_value_at(snapshot.account_as_of)
        rate = fx.get(position.currency)
        if (
            not verified_types or reported is None or asset not in {AssetType.EQUITY, AssetType.ETF}
            or (not rate and position.currency != snapshot.base_currency)
        ):
            gaps.append({"instrument_id": ref, "reason": "VALUATION_OR_SCOPE"})
            continue
        value = reported.copy_abs() * (rate.base_per_unit if rate else 1)
        if position.side.value == "short":
            value = -value
        weights = {ref: Decimal(100)} if asset is AssetType.EQUITY else {
            c.instrument_id: c.weight_pct for c in funds[ref].components
        } if ref in funds else {}
        covered = sum(weights.values(), _ZERO)
        if covered < 100:
            gaps.append({
                "instrument_id": ref, "reason": "FUND_DISCLOSURE_PARTIAL" if weights
                else "FUND_DISCLOSURE_MISSING", "unknown_pct": 100 - covered,
            })
        targeted = _ZERO
        for component, weight in weights.items():
            totals[component][ref] = value * weight / 100
            if component in sector:
                targeted += weight
        market = value * body.market_pct / 100
        group = (value + market) * targeted * body.sector_pct / 10000
        currency = (value + market + group) * rate.shock_pct / 100 if rate else _ZERO
        market_change += market
        sector_change += group
        fx_change += currency
        exposures.append({
            "instrument_id": ref, "base_value": value, "market": market,
            "sector": group if covered == 100 or not body.sector_pct else None,
            "fx": currency if covered == 100 or not body.sector_pct or not rate else None,
            "weight_pct": _ratio(abs(value), nav),
        })
    overlaps = []
    for ref, legs in totals.items():
        if len(legs) < 2:
            continue
        gross = sum((abs(v) for v in legs.values()), _ZERO)
        overlaps.append({
            "instrument_id": ref, "legs": legs, "gross": gross,
            "net": sum(legs.values(), _ZERO), "gross_nav_pct": _ratio(gross, nav),
        })
    complete_book = positions_complete(snapshot) and len(exposures) == len(snapshot.positions)
    sector_complete = not body.sector_pct or not gaps
    total = (
        market_change + sector_change + fx_change
        if complete_book and sector_complete else None
    )
    return {
        "components_complete": complete_book and not gaps,
        "component_sources": [
            f.model_dump(mode="json", exclude={"components"}) for f in funds.values()
        ],
        "overlaps": sorted(overlaps, key=lambda row: (-row["gross"], row["instrument_id"])),
        "gaps": gaps, "positions": exposures, "market_pct": body.market_pct,
        "sector": body.sector, "sector_pct": body.sector_pct,
        "fx": [r.model_dump(mode="json") for r in body.fx],
        "market_change": market_change if complete_book else None,
        "sector_change": sector_change if complete_book and sector_complete else None,
        "fx_change": fx_change if complete_book and sector_complete else None,
        "change": total, "nav_change_pct": _ratio(total, nav) if total is not None else None,
        "adjustment_cost": (
            body.turnover * body.cost_bps / 10000
            if body.turnover is not None and body.cost_bps is not None else None
        ),
    }
