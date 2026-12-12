"""Schwab security movements, order linkage and exact trade fee reconciliation."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from decimal import Decimal
from fractions import Fraction

from domain.common.enums import (
    VendorId,
)
from domain.common.errors import (
    DataContractError,
)
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import (
    SCHWAB_TRADE_FEE_MAPPING_VERSION,
    AccountTransaction,
)
from infrastructure.providers.account.schwab_fields import (
    _decimal,
    _fees,
    _mapping,
    _order_ref,
    _sequence,
    _stable_ref,
    _text,
)


def _transaction_windows(
    start: datetime, end: datetime
) -> tuple[tuple[datetime, datetime], ...]:
    windows: list[tuple[datetime, datetime]] = []
    cursor = start
    while cursor <= end:
        window_end = min(cursor + timedelta(days=60), end)
        windows.append((cursor, window_end))
        if window_end == end:
            break
        cursor = window_end + timedelta(microseconds=1)
    return tuple(windows)



def _transaction(
    account_hash: str,
    transaction: Mapping[str, object],
    item: Mapping[str, object],
    index: int,
    instrument_id: str,
    occurred_at: datetime,
) -> tuple[AccountTransaction | None, bool]:
    raw_id_value = transaction.get("activityId")
    raw_id = str(raw_id_value) if isinstance(raw_id_value, int) else _text(raw_id_value)
    if raw_id is None:
        raise DataContractError("Schwab transaction id is missing")
    raw_kind = (_text(transaction.get("type")) or "").upper()
    amount = _decimal(item.get("amount")) or Decimal(0)
    if raw_kind == "TRADE":
        if amount == 0:
            return None, False
        kind = AccountTransactionKind.TRADE
        instruction = (_text(item.get("instruction")) or "").upper()
        if instruction in {
            "BUY",
            "BUY_TO_COVER",
            "BUY_TO_OPEN",
            "BUY_TO_CLOSE",
        }:
            side = AccountTransactionSide.BUY
            side_inferred = False
        elif instruction in {
            "SELL",
            "SELL_SHORT",
            "SELL_TO_OPEN",
            "SELL_TO_CLOSE",
        }:
            side = AccountTransactionSide.SELL
            side_inferred = False
        elif not instruction:
            # Transaction history can omit instruction while keeping the
            # transferred security quantity signed. Positive moves the
            # security into the account; negative moves it out.
            side = AccountTransactionSide.BUY if amount > 0 else AccountTransactionSide.SELL
            side_inferred = True
        else:
            return None, False
    elif raw_kind == "DIVIDEND_OR_INTEREST":
        description = (_text(transaction.get("description")) or "").upper()
        kind = (
            AccountTransactionKind.DIVIDEND
            if "DIVIDEND" in description
            else AccountTransactionKind.INTEREST
        )
        side = None
        side_inferred = False
    elif raw_kind in {
        "ACH_RECEIPT",
        "ACH_DISBURSEMENT",
        "ELECTRONIC_FUND",
        "WIRE_IN",
        "WIRE_OUT",
    }:
        kind, side = AccountTransactionKind.TRANSFER, None
        side_inferred = False
    elif raw_kind in {"RECEIVE_AND_DELIVER", "CORPORATE_ACTION"}:
        kind, side = AccountTransactionKind.CORPORATE_ACTION, None
        side_inferred = False
    elif "FEE" in raw_kind or "FEE" in (_text(transaction.get("description")) or "").upper():
        kind, side = AccountTransactionKind.FEE, None
        side_inferred = False
    else:
        kind, side = AccountTransactionKind.OTHER, None
        side_inferred = False
    price = _decimal(item.get("price"))
    if kind is AccountTransactionKind.TRADE:
        fees = _trade_fees(transaction, item, instrument_id, side)
        mapping_version = SCHWAB_TRADE_FEE_MAPPING_VERSION
    else:
        fees = _fees(transaction) if index == 0 else Decimal(0)
        mapping_version = "schwab_activity_v1"
    raw_order = transaction.get("orderId")
    order_id = _order_ref(raw_order)
    return (
        AccountTransaction(
            provider_transaction_id=_stable_ref(
                "transaction", f"{account_hash}:{raw_id}:{index}:{instrument_id}"
            ),
            account_ref=_stable_ref("account", account_hash, prefix="schwab_"),
            provider=VendorId.SCHWAB,
            instrument_id=instrument_id,
            kind=kind,
            side=side,
            quantity=abs(amount),
            price=price,
            fees=fees,
            currency="USD",
            occurred_at=occurred_at,
            cash_amount=_decimal(transaction.get("netAmount")) if index == 0 else None,
            source_type=raw_kind or "UNKNOWN",
            mapping_version=mapping_version,
            provider_order_id=order_id if kind is AccountTransactionKind.TRADE else None,
        ),
        side_inferred,
    )


def _trade_fees(
    transaction: Mapping[str, object], item: Mapping[str, object], instrument_id: str,
    side: AccountTransactionSide | None,
) -> Decimal | None:
    if side is None or not instrument_id.startswith(("equity:US:", "etf:US:")):
        return None
    items = _sequence(transaction.get("transferItems"), "transfer items")
    if sum(raw == item for raw in items) != 1:
        return None
    stated = transaction.get("fees")
    stated_total = None
    if stated is not None:
        if not isinstance(stated, Mapping) or not stated:
            return None
        components = [_decimal(value) for value in stated.values()]
        if any(value is None for value in components):
            return None
        stated_total = sum(
            (value.copy_abs() for value in components if value is not None), Decimal(0),
        )
    cash_components = []
    for raw in items:
        if raw == item:
            continue
        leg = _mapping(raw, "transfer item")
        instrument = _mapping(leg.get("instrument"), "transaction instrument")
        if (
            instrument.get("assetType") != "CURRENCY"
            or instrument.get("symbol") != "CURRENCY_USD"
            or leg.get("feeType") not in {"COMMISSION", "SEC_FEE", "TAF_FEE"}
        ):
            return None
        amount, cost = _decimal(leg.get("amount")), _decimal(leg.get("cost"))
        if (leg.get("amount") is not None and amount is None) or (
            leg.get("cost") is not None and cost is None
        ):
            return None
        debit = cost if cost is not None else amount
        if debit is None or debit > 0 or amount not in (None, Decimal(0), debit):
            return None
        cash_components.append(debit.copy_negate())
    total = sum(cash_components, Decimal(0)) if cash_components else stated_total
    if total is None or (stated_total is not None and stated_total != total):
        return None
    net = _decimal(transaction.get("netAmount"))
    if net is None:
        return total if transaction.get("netAmount") is None and not cash_components else None
    price, quantity = _decimal(item.get("price")), _decimal(item.get("amount"))
    if price is None or price <= 0 or quantity is None or not quantity:
        return None
    gross = Fraction(quantity.copy_abs()) * Fraction(price)
    signed = -gross if side is AccountTransactionSide.BUY else gross
    return total if signed - Fraction(total) == Fraction(net) else None
