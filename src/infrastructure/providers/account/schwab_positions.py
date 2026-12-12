"""Schwab position and open-order snapshot normalization."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal

from domain.common.errors import (
    DataContractError,
)
from domain.portfolio.enums import (
    AccountOpenOrderSide,
    AccountOpenOrderStatus,
    AccountPositionSide,
)
from domain.portfolio.models import (
    AccountOpenOrder,
    AccountPosition,
)
from infrastructure.providers.account.schwab_fields import (
    _aware_datetime,
    _decimal,
    _instrument_id,
    _mapping,
    _sequence,
    _text,
)

_ACTIVE_ORDER_STATUSES = frozenset(
    {
        "ACCEPTED",
        "AWAITING_CONDITION",
        "AWAITING_MANUAL_REVIEW",
        "AWAITING_PARENT_ORDER",
        "AWAITING_STOP_CONDITION",
        "AWAITING_UR_OUT",
        "NEW",
        "PENDING_ACTIVATION",
        "PENDING_CANCEL",
        "PENDING_REPLACE",
        "QUEUED",
        "WORKING",
    }
)


def _open_orders(
    rows: Sequence[object],
    *,
    instrument_ids_by_symbol: Mapping[str, str],
    warnings: set[str],
) -> tuple[AccountOpenOrder, ...]:
    values: list[AccountOpenOrder] = []
    for raw in rows:
        row = _mapping(raw, "order")
        upstream_status = (_text(row.get("status")) or "").upper()
        if upstream_status not in _ACTIVE_ORDER_STATUSES:
            continue
        raw_order_id = row.get("orderId")
        provider_order_id = (
            str(raw_order_id)
            if isinstance(raw_order_id, int | str) and str(raw_order_id).strip()
            else None
        )
        if provider_order_id is None:
            warnings.add("SCHWAB_OPEN_ORDER_ID_UNAVAILABLE")
            continue
        legs = _sequence(row.get("orderLegCollection") or [], "order legs")
        if len(legs) != 1:
            warnings.add("SCHWAB_COMPLEX_OPEN_ORDER_NOT_INGESTED")
            continue
        leg = _mapping(legs[0], "order leg")
        instrument = _mapping(leg.get("instrument"), "order instrument")
        symbol = _text(instrument.get("symbol"))
        instrument_id = (
            instrument_ids_by_symbol.get(symbol.upper()) if symbol is not None else None
        ) or _instrument_id(instrument)
        if instrument_id is None:
            warnings.add("SCHWAB_UNSUPPORTED_OPEN_ORDER_ASSET_TYPE")
            continue
        instruction = (_text(leg.get("instruction")) or "").upper()
        if instruction.startswith("BUY"):
            side = AccountOpenOrderSide.BUY
        elif instruction.startswith("SELL"):
            side = AccountOpenOrderSide.SELL
        else:
            warnings.add("SCHWAB_UNSUPPORTED_OPEN_ORDER_INSTRUCTION")
            continue
        supplied = row.get("quantity")
        quantity = _decimal(leg.get("quantity") if supplied is None else supplied)
        reported_filled = _decimal(row.get("filledQuantity"))
        filled_quantity = reported_filled if reported_filled is not None else Decimal(0)
        if quantity is None or quantity <= 0 or not 0 <= filled_quantity <= quantity:
            warnings.add("SCHWAB_INVALID_OPEN_ORDER_QUANTITY")
            continue
        submitted_at = None
        entered_time = row.get("enteredTime")
        if entered_time is not None:
            try:
                submitted_at = _aware_datetime(entered_time, "order enteredTime")
            except DataContractError:
                warnings.add("SCHWAB_OPEN_ORDER_TIME_UNAVAILABLE")
        price = _decimal(row.get("price"))
        values.append(
            AccountOpenOrder(
                provider_order_id=provider_order_id,
                instrument_id=instrument_id,
                side=side,
                status=(
                    AccountOpenOrderStatus.PARTIAL
                    if filled_quantity > 0
                    else AccountOpenOrderStatus.PENDING
                ),
                quantity=quantity,
                filled_quantity=filled_quantity,
                limit_price=price,
                submitted_at=submitted_at,
                filled_quantity_reported=reported_filled is not None,
                single_limit_verified=(
                    row.get("orderType") == "LIMIT" and row.get("orderStrategyType") == "SINGLE"
                    and not row.get("childOrderStrategies") and instruction == "BUY"
                    and price is not None and price > 0
                ),
            )
        )
    return tuple(values)


def _position(
    row: Mapping[str, object], instrument_id: str, quantity: Decimal, short: bool
) -> AccountPosition:
    specific = row.get("averageShortPrice" if short else "averageLongPrice")
    average = _decimal(row.get("averagePrice") if specific is None else specific)
    market_value = _decimal(row.get("marketValue"))
    if short and market_value is not None and market_value > 0:
        market_value = -market_value
    return AccountPosition(
        instrument_id=instrument_id,
        side=AccountPositionSide.SHORT if short else AccountPositionSide.LONG,
        quantity=quantity,
        sellable_quantity=None,
        average_cost=average,
        diluted_cost=None,
        market_price=None,
        market_price_at=None,
        market_value=market_value,
        unrealized_pnl=_decimal(
            row.get("shortOpenProfitLoss" if short else "longOpenProfitLoss")
        ),
        realized_pnl=None,
        currency="USD",
    )
