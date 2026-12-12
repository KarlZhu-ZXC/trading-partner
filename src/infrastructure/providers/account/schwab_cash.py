"""Schwab cash journals, internal transfers and dividend identity."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal

from domain.common.enums import (
    VendorId,
)
from domain.common.errors import (
    DataContractError,
)
from domain.portfolio.enums import (
    AccountTransactionKind,
)
from domain.portfolio.models import (
    SCHWAB_BANK_SWEEP_MAPPING_VERSION,
    AccountTransaction,
)
from infrastructure.providers.account.schwab_fields import (
    _decimal,
    _fees,
    _mapping,
    _stable_ref,
    _text,
)

_DESCRIPTION_SYMBOL_TOKEN = re.compile(r"(?<![A-Z0-9.])[A-Z][A-Z0-9.]{1,9}(?![A-Z0-9.])")
_BANK_SWEEP_DIRECTIONS = {
    "BANK SWEEP FR BROKERAGE": 1,
    "BANK SWEEP TO BROKERAGE": -1,
    "BROKERAGE SWEEP FR BANK": 1,
    "BROKERAGE SWEEP TO BANK": -1,
}
_SUBACCOUNT_TRANSFER_DIRECTIONS = {
    ("CASH", "TRF FDS FRM TYPE 2"): 1,
    ("CASH", "TRF FDS TO TYPE 2"): -1,
    ("MARGIN", "TRF FDS FRM TYPE 1"): 1,
    ("MARGIN", "TRF FDS TO TYPE 1"): -1,
}


def _dividend_instrument_from_description(
    *,
    raw_kind: str,
    description: str,
    candidates: Mapping[str, set[str]],
    warnings: set[str],
) -> str | None:
    if raw_kind != "DIVIDEND_OR_INTEREST" or "DIVIDEND" not in description:
        return None
    matched = {
        instrument_id
        for symbol in _DESCRIPTION_SYMBOL_TOKEN.findall(description)
        for instrument_id in candidates.get(symbol, set())
    }
    if len(matched) == 1:
        return next(iter(matched))
    warnings.add(
        "SCHWAB_DIVIDEND_INSTRUMENT_AMBIGUOUS"
        if matched
        else "SCHWAB_DIVIDEND_INSTRUMENT_UNAVAILABLE"
    )
    return None



def _verified_cash_journal(
    transaction: Mapping[str, object], item: Mapping[str, object]
) -> bool:
    instrument = _mapping(item.get("instrument"), "transaction instrument")
    amount = _decimal(item.get("amount"))
    return (
        transaction.get("type") == "JOURNAL"
        and transaction.get("status") == "VALID"
        and transaction.get("transferItems") == [item]
        and instrument.get("assetType") == "CURRENCY"
        and instrument.get("symbol") == "CURRENCY_USD"
        and amount is not None
        and amount == _decimal(transaction.get("netAmount"))
    )


def _paired_subaccount_transfers(
    candidates: list[tuple[AccountTransaction, str]],
) -> set[str]:
    groups: dict[tuple[str, datetime, Decimal], list[tuple[str, str, Decimal]]] = (
        defaultdict(list)
    )
    for activity, subaccount in candidates:
        amount = activity.cash_amount
        assert amount is not None
        groups[activity.account_ref, activity.occurred_at, amount.copy_abs()].append(
            (activity.provider_transaction_id, subaccount, amount)
        )
    ids: set[str] = set()
    for entries in groups.values():
        if len(entries) != 2:
            continue
        left_id, left_subaccount, left_amount = entries[0]
        right_id, right_subaccount, right_amount = entries[1]
        if (
            left_subaccount != right_subaccount
            and left_id != right_id
            and left_amount == right_amount.copy_negate()
        ):
            ids.update((left_id, right_id))
    return ids


def _cash_transaction(
    account_hash: str,
    transaction: Mapping[str, object],
    item: Mapping[str, object],
    index: int,
    occurred_at: datetime,
    *,
    instrument_id: str | None = None,
) -> AccountTransaction | None:
    raw_id_value = transaction.get("activityId")
    raw_id = str(raw_id_value) if isinstance(raw_id_value, int) else _text(raw_id_value)
    if raw_id is None:
        raise DataContractError("Schwab transaction id is missing")
    raw_kind = (_text(transaction.get("type")) or "UNKNOWN").upper()
    # A trade's currency transfer item is a settlement leg of the same broker
    # activity, not an external cash flow. The security leg carries netAmount
    # when Schwab supplies it, so do not double-book the currency item.
    if raw_kind == "TRADE":
        return None
    description = (_text(transaction.get("description")) or "").upper()
    if raw_kind == "DIVIDEND_OR_INTEREST":
        kind = (
            AccountTransactionKind.DIVIDEND
            if "DIVIDEND" in description
            else AccountTransactionKind.INTEREST
        )
    elif raw_kind in {
        "ACH_RECEIPT",
        "ACH_DISBURSEMENT",
        "ELECTRONIC_FUND",
        "WIRE_IN",
        "WIRE_OUT",
        "JOURNAL",
    }:
        kind = AccountTransactionKind.TRANSFER
    elif "FEE" in raw_kind or "FEE" in description or "COMMISSION" in description:
        kind = AccountTransactionKind.FEE
    elif raw_kind in {"RECEIVE_AND_DELIVER", "CORPORATE_ACTION"}:
        kind = AccountTransactionKind.CORPORATE_ACTION
    else:
        kind = AccountTransactionKind.OTHER
    amount = _decimal(item.get("amount"))
    if amount is None:
        amount = _decimal(transaction.get("netAmount"))
    if amount is None:
        return None
    instrument = _mapping(item.get("instrument"), "transaction instrument")
    symbol = _text(instrument.get("symbol")) or ""
    currency = symbol.removeprefix("CURRENCY_").upper() or "USD"
    fees = _fees(transaction)
    mapping_version = (
        "schwab_activity_v2" if instrument_id is not None else "schwab_activity_v1"
    )
    direction = _BANK_SWEEP_DIRECTIONS.get(description, 0)
    if (
        direction and amount * direction > 0
        and transaction.get("subAccount") == "CASH"
        and _verified_cash_journal(transaction, item)
    ):
        kind = AccountTransactionKind.OTHER
        mapping_version = SCHWAB_BANK_SWEEP_MAPPING_VERSION
    return AccountTransaction(
        provider_transaction_id=_stable_ref(
            "transaction", f"{account_hash}:{raw_id}:{index}:cash:{currency}"
        ),
        account_ref=_stable_ref("account", account_hash, prefix="schwab_"),
        provider=VendorId.SCHWAB,
        instrument_id=instrument_id,
        kind=kind,
        side=None,
        quantity=None,
        price=None,
        fees=fees,
        currency=currency,
        occurred_at=occurred_at,
        cash_amount=amount,
        source_type=raw_kind,
        mapping_version=mapping_version,
    )
