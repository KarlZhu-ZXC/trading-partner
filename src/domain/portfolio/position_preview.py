"""One-account, long-only hypothetical adjustment; no plan or execution authority."""

from datetime import datetime, timedelta
from decimal import ROUND_DOWN, Decimal, localcontext
from typing import Any

from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.instruments.models import Instrument
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.models import AccountSnapshot

ZERO = Decimal(0)
HUNDRED = Decimal(100)


def position_preview_precision(
    snapshot: AccountSnapshot, instrument: Instrument | None, *inputs: Decimal | None
) -> int:
    """Allow exact book-value cancellation and products before rounding share lots.

    Count exponent span as well as coefficient digits: 1E+80 has one coefficient
    digit but must retain cents when combined with cash. The extra working digits
    cover bounded scenario prices/ratios and three dependent stages.
    """
    position = (
        next((p for p in snapshot.positions if p.instrument_id == instrument.instrument_id), None)
        if instrument is not None
        else None
    )
    values = (snapshot.native_net_assets, snapshot.native_book_cash, *inputs)
    if position is not None:
        values += (position.quantity, position.market_value, position.sellable_quantity)
    finite = [value for value in values if value is not None]
    if any(type(value) is not Decimal or not value.is_finite() for value in finite):
        raise DataContractError("Preview inputs must be finite decimals")
    width = max(
        (
            max(0, value.adjusted() + 1) + max(0, -int(value.as_tuple().exponent))
            for value in finite
        ),
        default=1,
    )
    return max(96, width * 2 + 64)


def positions_complete(snapshot: AccountSnapshot, instrument: Instrument | None = None) -> bool:
    """Only known complete broker adapters establish absence; CSV has no coverage receipt."""
    return snapshot.provider in {VendorId.SCHWAB, VendorId.MOOMOO} and reported_positions_complete(
        snapshot, instrument.instrument_id if instrument is not None else None,
    )


def reported_positions_complete(
    snapshot: AccountSnapshot, instrument_id: str | None = None,
) -> bool:
    """Check for gaps in the reported book, including a manually supplied risk-check scope."""
    if snapshot.degraded and not snapshot.warning_codes:
        return False
    # A broker that labels every asset equity cannot prove an ETF is absent:
    # its same-symbol holding may have an equity identity instead. Never alias it.
    if (
        instrument_id is not None
        and "ASSET_TYPE_ASSUMED_EQUITY" in snapshot.warning_codes
        and instrument_id.startswith("etf:")
        and not any(p.instrument_id == instrument_id for p in snapshot.positions)
    ):
        return False
    # Adapter warnings are an evolving contract: unknown degradation may hide a
    # position mapping/coverage failure. Only reviewed non-coverage caveats pass.
    harmless = {
        "ACCOUNT_AS_OF_FETCH_TIME",
        "BROKER_VALUATION_PRICE_DERIVED",
        "SCHWAB_CASH_BALANCE_UNAVAILABLE",
        "SCHWAB_OPEN_ORDERS_UNAVAILABLE",
        "SCHWAB_OPEN_ORDERS_NOT_INGESTED",
        "SCHWAB_OPEN_ORDER_ID_UNAVAILABLE",
        "SCHWAB_COMPLEX_OPEN_ORDER_NOT_INGESTED",
        "SCHWAB_UNSUPPORTED_OPEN_ORDER_ASSET_TYPE",
        "SCHWAB_UNSUPPORTED_OPEN_ORDER_INSTRUCTION",
        "SCHWAB_INVALID_OPEN_ORDER_QUANTITY",
        "SCHWAB_OPEN_ORDER_TIME_UNAVAILABLE",
        "ASSET_TYPE_ASSUMED_EQUITY",
        "MOOMOO_MARGIN_USAGE_UNAVAILABLE",
        "MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",
        "MOOMOO_CASH_MATCHES_NATIVE_FIELD",
        "MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE",
        "PRICE_TIME_IS_FETCH_TIME",
        "PRICE_TIME_UNAVAILABLE",
        "MOOMOO_OPEN_ORDERS_UNAVAILABLE",
        "MOOMOO_ZERO_QUANTITY_POSITION_OMITTED",
    }
    if snapshot.provider is VendorId.MANUAL_CSV:
        harmless.add("MANUAL_SOURCE")
    return set(snapshot.warning_codes) <= harmless


def account_projection(snapshot: AccountSnapshot, instrument: Instrument) -> dict[str, Any]:
    position = next(
        (p for p in snapshot.positions if p.instrument_id == instrument.instrument_id), None
    )
    complete = positions_complete(snapshot, instrument)
    return {
        "snapshot_id": snapshot.snapshot_id,
        "account_ref": snapshot.account_ref,
        "provider": snapshot.provider.value,
        "environment": snapshot.environment.value,
        "currency": snapshot.base_currency,
        "account_as_of": snapshot.account_as_of,
        "fetched_at": snapshot.fetched_at,
        "net_assets": snapshot.native_net_assets,
        "cash": snapshot.native_book_cash,
        "quantity": position.quantity if position else ZERO if complete else None,
        "market_value": position.market_value if position else ZERO if complete else None,
        "market_price": position.market_price if position else None,
        "market_price_at": position.market_price_at if position else None,
        "sellable_quantity": position.sellable_quantity if position else None,
        "position_side": position.side.value if position else None,
        "positions_coverage": "COMPLETE" if complete else "UNKNOWN",
        "warning_codes": list(snapshot.warning_codes),
    }


def calculate_position_preview(
    snapshot: AccountSnapshot,
    instrument: Instrument,
    *,
    price: Decimal,
    target_percent: Decimal,
    stress_price: Decimal | None,
    now: datetime,
) -> dict[str, Any]:
    with localcontext() as context:
        context.prec = position_preview_precision(
            snapshot, instrument, price, target_percent, stress_price
        )
        return _calculate_position_preview(
            snapshot,
            instrument,
            price=price,
            target_percent=target_percent,
            stress_price=stress_price,
            now=now,
        )


def validate_position_preview_inputs(
    price: Decimal, target_percent: Decimal, stress_price: Decimal | None,
) -> None:
    for value in (price, target_percent, stress_price):
        if value is not None and (type(value) is not Decimal or not value.is_finite()):
            raise DataContractError("Preview inputs must be finite decimals")
    if price <= ZERO or not ZERO <= target_percent <= HUNDRED:
        raise DataContractError("Price or target percentage is outside its range")
    if stress_price is not None and not ZERO <= stress_price <= price:
        raise DataContractError("Stress price must be between zero and assumed price")


def _calculate_position_preview(
    snapshot: AccountSnapshot,
    instrument: Instrument,
    *,
    price: Decimal,
    target_percent: Decimal,
    stress_price: Decimal | None,
    now: datetime,
) -> dict[str, Any]:
    validate_position_preview_inputs(price, target_percent, stress_price)
    warnings = list(snapshot.warning_codes)
    warnings += [
        "HISTORICAL_SNAPSHOT_HYPOTHESIS",
        "FEES_TAX_SLIPPAGE_NOT_INCLUDED",
        "BOOK_CASH_NOT_EXECUTABLE_BUYING_POWER",
        "SINGLE_ACCOUNT_SPOT_SCOPE",
        "RISK_POLICY_NOT_EVALUATED",
    ]
    if now - snapshot.account_as_of > timedelta(days=1):
        warnings.append("ACCOUNT_SNAPSHOT_OLDER_THAN_24H")
    if snapshot.open_orders:
        warnings.append("OPEN_ORDERS_NOT_ASSUMED_FILLED")
    if snapshot.provider not in {VendorId.SCHWAB, VendorId.MOOMOO} or any(
        "OPEN_ORDER" in code for code in snapshot.warning_codes
    ):
        warnings.append("OPEN_ORDER_COVERAGE_UNKNOWN")
    if any(p.instrument_id.startswith("option:") for p in snapshot.positions):
        warnings.append("OPTIONS_EXCLUDED_FROM_SPOT_SCENARIO")
    account = account_projection(snapshot, instrument)
    empty = {
        key: None
        for key in (
            "quantity",
            "weight_percent",
            "market_value",
            "cash",
            "stress_loss",
            "stress_percent",
        )
    }
    result: dict[str, Any] = {
        "account": account,
        "snapshot_id": snapshot.snapshot_id,
        "instrument_id": instrument.instrument_id,
        "inputs": {"price": price, "target_percent": target_percent, "stress_price": stress_price},
        "status": "UNAVAILABLE",
        "before": dict(empty),
        "after": dict(empty),
        "revalued_nav": None,
        "theoretical_target_quantity": None,
        "theoretical_delta_quantity": None,
        "theoretical_delta_value": None,
        "delta_quantity": None,
        "delta_value": None,
        "stress_loss_delta": None,
        "trade_unit": None,
        "trade_unit_basis": "UNKNOWN",
        "warning_codes": warnings,
        "execution_effect": False,
        "basis": "ONE_ACCOUNT_REVALUED_NAV_USER_ASSUMED_PRICE",
    }
    position = next(
        (p for p in snapshot.positions if p.instrument_id == instrument.instrument_id), None
    )
    blockers: list[str] = []
    if instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF} or instrument.market not in {
        Market.US,
        Market.A_SHARE,
    }:
        blockers.append("INSTRUMENT_OUT_OF_SCOPE")
    if instrument.currency.upper() != snapshot.base_currency.upper() or (
        position is not None and position.currency.upper() != instrument.currency.upper()
    ):
        blockers.append("CURRENCY_MISMATCH_NO_FX")
    if position is not None and position.side is not AccountPositionSide.LONG:
        blockers.append("SHORT_POSITION_OUT_OF_SCOPE")
    if not positions_complete(snapshot, instrument):
        blockers.append("POSITION_COVERAGE_UNKNOWN")
    net_assets = snapshot.native_net_assets
    if net_assets is None:
        blockers.append("NET_ASSETS_UNAVAILABLE")
    if account["market_value"] is None:
        blockers.append("POSITION_MARKET_VALUE_UNAVAILABLE")
    if snapshot.account_as_of > now or snapshot.fetched_at > now:
        blockers.append("ACCOUNT_SNAPSHOT_IN_FUTURE")
    if blockers:
        warnings.extend(blockers)
        return result
    q0: Decimal = account["quantity"]
    v0: Decimal = account["market_value"]
    assert net_assets is not None
    nav = net_assets - v0 + q0 * price
    if nav <= ZERO or v0 < ZERO:
        warnings.append("REVALUED_NAV_OR_MARKET_VALUE_INVALID")
        return result
    result["revalued_nav"] = nav
    target = nav * target_percent / HUNDRED / price
    delta = target - q0
    result.update(
        theoretical_target_quantity=target,
        theoretical_delta_quantity=delta,
        theoretical_delta_value=delta * price,
    )

    def column(quantity: Decimal, cash: Decimal | None) -> dict[str, Any]:
        loss = quantity * (price - stress_price) if stress_price is not None else None
        return {
            "quantity": quantity,
            "weight_percent": quantity * price / nav * HUNDRED,
            "market_value": quantity * price,
            "cash": cash,
            "stress_loss": loss,
            "stress_percent": loss / nav * HUNDRED if loss is not None else None,
        }

    book_cash = snapshot.native_book_cash
    result["before"] = column(q0, book_cash)
    # An explicit conventional whole-share US simulation. Instrument lot_size alone
    # does not establish action-specific A-share odd-lot / board eligibility.
    unit = Decimal(1) if instrument.market is Market.US else None
    if unit is None and delta != ZERO:
        warnings.append("ACTION_TRADE_UNIT_UNKNOWN")
        result["status"] = "THEORETICAL_ONLY"
        return result
    rounded = (delta / unit).to_integral_value(rounding=ROUND_DOWN) * unit if unit else ZERO
    after_quantity = q0 + rounded
    result.update(
        trade_unit=unit,
        trade_unit_basis="US_STANDARD_WHOLE_SHARE_SIMULATION" if unit else "NO_CHANGE",
        delta_quantity=rounded,
        delta_value=rounded * price,
        status="CALCULATED",
    )
    cash = book_cash - rounded * price if book_cash is not None else None
    result["after"] = column(after_quantity, cash)
    if stress_price is not None:
        result["stress_loss_delta"] = rounded * (price - stress_price)
    if book_cash is None:
        warnings.append("CASH_AND_FUNDING_UNKNOWN")
    elif cash is not None and cash < ZERO:
        warnings.append("EXCEEDS_BOOK_CASH_NO_FINANCING")
    if rounded < ZERO:
        if position is None or position.sellable_quantity is None:
            warnings.append("SELLABLE_QUANTITY_UNKNOWN")
        elif -rounded > position.sellable_quantity:
            warnings.append("EXCEEDS_SELLABLE_QUANTITY")
    if target_percent == ZERO and after_quantity > ZERO:
        warnings.append("RESIDUAL_SHARES_NOT_LIQUIDATED")
    return result
