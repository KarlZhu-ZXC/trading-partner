"""One saved account and simultaneous hypothetical buys; never execution authority."""

from collections.abc import Collection
from dataclasses import asdict, dataclass
from datetime import datetime
from decimal import MAX_EMAX, MIN_EMIN, Decimal, localcontext
from typing import Any

from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.common.values import parse_instrument_id
from domain.instruments.models import Instrument
from domain.portfolio.budget_valuation import (
    UNVERIFIED_FUNDS_CURRENCY,
    BudgetValuation,
    budget_book_cash,
    require_positive_decimal,
    revalued_nav,
    snapshot_warnings,
)
from domain.portfolio.enums import AccountOpenOrderSide, AccountOpenOrderStatus
from domain.portfolio.models import AccountOpenOrder, AccountSnapshot, distinct_open_orders
from domain.portfolio.position_preview import position_preview_precision

ZERO = Decimal(0)
ORDER_DETAIL_LIMIT = 20


@dataclass(frozen=True, slots=True)
class BudgetBuy:
    instrument: Instrument
    price: Decimal
    quantity: Decimal

    def __post_init__(self) -> None:
        BudgetValuation(self.instrument, self.price)
        require_positive_decimal(self.quantity)
        if (
            self.instrument.market is Market.US
            and self.quantity != self.quantity.to_integral_value()
        ):
            raise DataContractError("US buy scenarios require ordinary whole shares")


def budget_valuations(buys: tuple[BudgetBuy, ...]) -> tuple[BudgetValuation, ...]:
    """Resolve one price and one identity per Instrument across actual buys."""
    resolved: dict[str, BudgetValuation] = {}
    for buy in buys:
        if not isinstance(buy, BudgetBuy):
            raise DataContractError("Budget buys must contain exact validated buy inputs")
        value = BudgetValuation(buy.instrument, buy.price)
        previous = resolved.get(buy.instrument.instrument_id)
        if previous is not None and previous != value:
            raise DataContractError("Each asset requires one consistent assumed price and identity")
        resolved[buy.instrument.instrument_id] = value
    return tuple(resolved.values())


def budget_account(snapshot: AccountSnapshot) -> dict[str, Any]:
    cash = budget_book_cash(snapshot)
    unverified = UNVERIFIED_FUNDS_CURRENCY in snapshot.warning_codes
    cash_basis = "REPORTED_ACCOUNT_CASH"
    if cash is None:
        cash_basis = "UNAVAILABLE"
    elif snapshot.provider is VendorId.MOOMOO:
        cash_basis = (
            "NATIVE_CURRENCY_CONFIRMED"
            if unverified or "MOOMOO_CASH_MATCHES_NATIVE_FIELD" in snapshot.warning_codes
            else "MOOMOO_DISPLAY_CASH"
        )
    return {
        "snapshot_id": snapshot.snapshot_id,
        "provider": snapshot.provider.value,
        "environment": snapshot.environment.value,
        "account_ref": snapshot.account_ref,
        "currency": snapshot.base_currency,
        "account_as_of": snapshot.account_as_of,
        "fetched_at": snapshot.fetched_at,
        "net_assets": None if unverified else snapshot.net_assets,
        "cash": cash,
        "cash_basis": cash_basis,
        "buying_power": None if unverified else snapshot.buying_power,
        "margin_used": None if unverified else snapshot.margin_used,
        "funds_details": (
            asdict(snapshot.funds_details) if snapshot.funds_details is not None else None
        ),
        "warning_codes": list(snapshot.warning_codes),
    }


def calculate_budget_preview(
    snapshot: AccountSnapshot,
    buys: tuple[BudgetBuy, ...],
    *,
    now: datetime,
) -> dict[str, Any]:
    """Original one-account entry point; one to three real hypothetical buys."""
    if not isinstance(buys, tuple) or not 1 <= len(buys) <= 3:
        raise DataContractError("Provide one to three simultaneous buys")
    return calculate_account_budget(snapshot, buys, valuations=budget_valuations(buys), now=now)


def calculate_account_budget(
    snapshot: AccountSnapshot,
    buys: tuple[BudgetBuy, ...],
    *,
    valuations: tuple[BudgetValuation, ...],
    now: datetime,
    independent_funding: bool = False,
) -> dict[str, Any]:
    """Revalue an account at shared prices while charging only its own buys."""
    require_aware_datetime(now, field_name="now")
    if (
        not isinstance(snapshot, AccountSnapshot)
        or not isinstance(buys, tuple)
        or len(buys) > 3
        or not isinstance(valuations, tuple)
        or len(valuations) > 3
        or any(not isinstance(value, BudgetValuation) for value in valuations)
    ):
        raise DataContractError("Provide one account and bounded shared valuations")
    prices = {value.instrument.instrument_id: value for value in valuations}
    if len(prices) != len(valuations) or any(
        prices.get(value.instrument.instrument_id) != value for value in budget_valuations(buys)
    ):
        raise DataContractError("Account buys must use the exact shared valuations")
    # Multiplication and aggregation stay exact for bounded input values. Ratio
    # presentation is rounded separately and cannot affect allocations or NAV.
    with localcontext() as context:
        context.prec = position_preview_precision(
            snapshot,
            valuations[0].instrument if valuations else None,
            budget_book_cash(snapshot),
            *(p.market_value for p in snapshot.positions),
            *(p.quantity for p in snapshot.positions),
            *(value.price for value in valuations),
            *(buy.quantity for buy in buys),
            *(n for order in snapshot.open_orders
              for n in (order.quantity, order.filled_quantity, order.limit_price)),
        )
        context.Emax, context.Emin = MAX_EMAX, MIN_EMIN
        return _calculate(
            snapshot, buys, valuations=prices, now=now, independent_funding=independent_funding,
        )


def funding_source_readable(
    snapshot: AccountSnapshot, buys: tuple[BudgetBuy, ...], now: datetime,
) -> bool:
    return (
        max(snapshot.account_as_of, snapshot.fetched_at) <= now
        and all(buy.instrument.currency.upper() == snapshot.base_currency.upper() for buy in buys)
    )


def _observed_buys(
    snapshot: AccountSnapshot, matching_ids: Collection[str], now: datetime, warnings: list[str]
) -> list[AccountOpenOrder]:
    if snapshot.fetched_at > now:
        return []
    # One provider order can appear twice. Conflicting copies cannot establish
    # its instrument, side, or remaining quantity, even if just one copy matches.
    orders, conflicts = distinct_open_orders(snapshot.open_orders)
    if any(
        o.provider_order_id in conflicts and o.instrument_id in matching_ids
        for o in snapshot.open_orders
    ):
        warnings.append("MATCHING_OPEN_ORDER_RECORDS_CONFLICT")
    return [
        order
        for order in orders
        if order.side is AccountOpenOrderSide.BUY
        and order.status in {AccountOpenOrderStatus.PENDING, AccountOpenOrderStatus.PARTIAL}
        and order.quantity > order.filled_quantity
        and (order.submitted_at is None or order.submitted_at <= snapshot.fetched_at)
    ]


def _remaining_limit_notional(order: AccountOpenOrder) -> Decimal | None:
    filled = order.observed_filled_quantity
    if not order.single_limit_verified or filled is None or order.limit_price is None:
        return None
    return (order.quantity - filled) * order.limit_price


def _order_instrument_verified(snapshot: AccountSnapshot, order: AccountOpenOrder) -> bool:
    return "ASSET_TYPE_ASSUMED_EQUITY" not in snapshot.warning_codes or (
        snapshot.provider is VendorId.MOOMOO and order.single_limit_verified
    )


def _order_detail(snapshot_id: str, order: AccountOpenOrder, currency: str) -> dict[str, Any]:
    filled = order.observed_filled_quantity
    remaining = order.quantity - filled if filled is not None else None
    price = order.limit_price
    if price is not None and price <= ZERO:
        price = None
    return {
        "snapshot_id": snapshot_id,
        "provider_order_id": order.provider_order_id,
        "instrument_id": order.instrument_id,
        "status": order.status.value,
        "quantity": order.quantity,
        "filled_quantity": filled,
        "remaining_quantity": remaining,
        "limit_price": price,
        "remaining_limit_notional": _remaining_limit_notional(order),
        "price_currency": currency,
        "submitted_at": order.submitted_at,
    }


def open_buy_gaps(snapshot: AccountSnapshot) -> dict[str, Any]:
    """Explain the boundary of the priced subset without exposing broker order IDs."""
    orders, conflicts = distinct_open_orders(snapshot.open_orders)
    issues: list[dict[str, Any]] = []
    for order in orders:
        if order.side is not AccountOpenOrderSide.BUY:
            continue
        asset, market, _ = parse_instrument_id(order.instrument_id)
        reasons = []
        if order.status is AccountOpenOrderStatus.UNKNOWN:
            reasons.append("STATUS")
        if order.submitted_at and order.submitted_at > snapshot.fetched_at:
            reasons.append("AFTER_FETCH")
        if order.observed_filled_quantity is None or order.filled_quantity >= order.quantity:
            reasons.append("REMAINING")
        if not order.single_limit_verified or order.limit_price is None:
            reasons.append("LIMIT")
        if (
            snapshot.provider not in {VendorId.SCHWAB, VendorId.MOOMOO}
            or snapshot.base_currency != "USD" or market is not Market.US
            or asset not in {AssetType.EQUITY, AssetType.ETF}
            or not _order_instrument_verified(snapshot, order)
        ):
            reasons.append("BASIS")
        if reasons:
            issues.append({"instrument_id": order.instrument_id, "reasons": reasons})
    conflicting_buys = {
        order.provider_order_id for order in snapshot.open_orders
        if order.provider_order_id in conflicts and order.side is AccountOpenOrderSide.BUY
    }
    return {"count": len(issues), "items": issues[:ORDER_DETAIL_LIMIT],
            "conflicts": len(conflicting_buys)}


def _account_open_buy_summary(
    snapshot: AccountSnapshot, observed: list[AccountOpenOrder],
) -> dict[str, Any] | None:
    if not observed:
        return None
    priced = []
    if (
        snapshot.provider in {VendorId.SCHWAB, VendorId.MOOMOO} and snapshot.base_currency == "USD"
    ):
        for order in observed:
            asset, market, _ = parse_instrument_id(order.instrument_id)
            if (
                market is Market.US and asset in {AssetType.EQUITY, AssetType.ETF}
                and _order_instrument_verified(snapshot, order)
                and (amount := _remaining_limit_notional(order)) is not None
            ):
                priced.append(amount)
    return {
        "observed_count": len(observed),
        "priced_count": len(priced),
        "priced_limit_notional": sum(priced, ZERO) if priced else None,
    }


def _calculate(
    snapshot: AccountSnapshot,
    buys: tuple[BudgetBuy, ...],
    *,
    valuations: dict[str, BudgetValuation],
    now: datetime,
    independent_funding: bool,
) -> dict[str, Any]:
    quantities: dict[str, Decimal] = {}
    for buy in buys:
        key = buy.instrument.instrument_id
        quantities[key] = quantities[key] + buy.quantity if key in quantities else buy.quantity
    warnings = list(snapshot.warning_codes) + [
        "HISTORICAL_SNAPSHOT_HYPOTHESIS" if valuations else "SAVED_HOLDINGS_AT_SNAPSHOT_VALUES",
        "FEES_TAX_SLIPPAGE_NOT_INCLUDED",
        "BOOK_CASH_NOT_EXECUTABLE_BUYING_POWER",
        "SINGLE_ACCOUNT_SPOT_SCOPE",
        "FULL_PORTFOLIO_RISK_NOT_EVALUATED",
        "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON",
        "SETTLEMENT_AND_RESERVED_CASH_NOT_VERIFIED",
        "OTHER_ASSETS_HELD_AT_SNAPSHOT_VALUE",
    ]
    warnings.extend(snapshot_warnings(snapshot, now))
    # Report only positive overlap in this saved account. Some broker order windows
    # are bounded; an empty match cannot establish that there are no open orders.
    overlap = {
        order.instrument_id for order in snapshot.open_orders
        if order.instrument_id in quantities and _order_instrument_verified(snapshot, order)
    }
    account_buys = _observed_buys(snapshot, overlap, now, warnings)
    open_buys = [order for order in account_buys if order.instrument_id in overlap]
    result: dict[str, Any] = {
        "account": budget_account(snapshot),
        "account_open_buy_summary": _account_open_buy_summary(snapshot, account_buys),
        "observed_open_buy_instruments": sorted({order.instrument_id for order in open_buys}),
        "observed_open_buy_count": len(open_buys),
        "observed_open_buy_orders": [
            _order_detail(
                snapshot.snapshot_id, order, valuations[order.instrument_id].instrument.currency
            )
            for order in open_buys[:ORDER_DETAIL_LIMIT]
        ],
        "inputs": [
            {"instrument_id": b.instrument.instrument_id, "price": b.price, "quantity": b.quantity}
            for b in buys
        ],
        "status": "UNAVAILABLE",
        "funding_status": "UNKNOWN",
        "revalued_nav": None,
        "total_allocated": None,
        "residual_cash": None,
        "assets": [],
        "warning_codes": warnings,
        "execution_effect": False,
        "basis": "SINGLE_ACCOUNT_SIMULTANEOUS_BUYS_REVALUED_NAV"
        if valuations else "SINGLE_ACCOUNT_SAVED_HOLDINGS",
    }
    nav, blockers = revalued_nav(snapshot, valuations, now)
    if nav is None:
        warnings.extend(blockers)
        if not (
            independent_funding or UNVERIFIED_FUNDS_CURRENCY in snapshot.warning_codes
        ) or not funding_source_readable(snapshot, buys, now):
            return result
    total = sum((valuations[key].price * quantity for key, quantity in quantities.items()), ZERO)
    cash = result["account"]["cash"]
    residual = cash - total if cash is not None else None
    theoretical = nav is not None and any(b.instrument.market is Market.A_SHARE for b in buys)
    if theoretical:
        warnings.append("ACTION_TRADE_UNIT_UNKNOWN")
    if cash is None:
        warnings.append("CASH_AND_FUNDING_UNKNOWN")
    elif residual is not None and residual < ZERO:
        warnings.append("COMBINED_BUYS_EXCEED_BOOK_CASH")
    result.update(
        funding_status="UNKNOWN"
        if residual is None
        else "EXCEEDS_BOOK_CASH"
        if residual < ZERO
        else "WITHIN_BOOK_CASH",
        total_allocated=total,
        residual_cash=residual,
    )
    if nav is None:
        return result
    result.update(
        status="UNKNOWN" if cash is None else "THEORETICAL_ONLY" if theoretical else "CALCULATED",
        revalued_nav=nav,
    )
    holdings = {p.instrument_id: p for p in snapshot.positions}
    for key in dict.fromkeys([*valuations, *holdings]):
        position = holdings.get(key)
        valuation = valuations.get(key)
        selected = key in quantities
        before_quantity = position.quantity if position else ZERO
        if valuation is None:
            assert position is not None
            before_value = position.market_value
        else:
            before_value = before_quantity * valuation.price
        assert before_value is not None
        delta_quantity = quantities.get(key, ZERO)
        allocated = valuation.price * delta_quantity if valuation and selected else ZERO
        after_value = before_value + allocated
        result["assets"].append(
            {
                "instrument_id": key,
                "selected": selected,
                "assumed_price": valuation.price if valuation else None,
                "valuation_basis": "ASSUMED_PRICE" if valuation else "SNAPSHOT_VALUE",
                "allocated": allocated,
                "quantity_added": delta_quantity,
                "trade_unit_basis": "A_SHARE_ACTION_UNIT_UNKNOWN"
                if selected and valuation and valuation.instrument.market is Market.A_SHARE
                else "US_STANDARD_WHOLE_SHARE_SIMULATION"
                if selected
                else "UNCHANGED",
                "before": {
                    "quantity": before_quantity,
                    "market_value": before_value,
                    "weight_percent": (before_value / nav * 100).quantize(Decimal("0.000001")),
                },
                "after": {
                    "quantity": before_quantity + delta_quantity,
                    "market_value": after_value,
                    "weight_percent": (after_value / nav * 100).quantize(Decimal("0.000001")),
                },
            }
        )
    return result
