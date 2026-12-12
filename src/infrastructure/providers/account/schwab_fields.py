"""Shared decoding of Schwab fields and opaque account references."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import cast

from domain.common.enums import (
    AssetType,
    Market,
)
from domain.common.errors import (
    DataContractError,
)
from domain.common.time import require_aware_datetime
from domain.common.values import build_instrument_id


def _mapping(value: object, field: str) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        raise DataContractError(f"Schwab {field} must be an object")
    return cast(Mapping[str, object], value)


def _sequence(value: object, field: str) -> Sequence[object]:
    if not isinstance(value, list | tuple):
        raise DataContractError(f"Schwab {field} must be an array")
    return value


def _text(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _order_ref(value: object) -> str | None:
    ref = str(value).strip() if type(value) in (int, str) else ""
    valid = 0 < len(ref) <= 256 and ref.isascii() and ref.isdigit() and ref.lstrip("0")
    return ref if valid else None


def _decimal(value: object) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return parsed if parsed.is_finite() else None


def _aware_datetime(value: object, field: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise DataContractError(f"Schwab {field} is missing")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise DataContractError(f"Schwab {field} is invalid") from None
    require_aware_datetime(parsed, field_name=field)
    return parsed


def _stable_ref(namespace: str, raw: str, *, prefix: str = "") -> str:
    digest = hashlib.sha256(f"schwab:{namespace}:{raw}".encode()).hexdigest()[:32]
    return f"{prefix}{digest}"


def _instrument_id(instrument: Mapping[str, object]) -> str | None:
    symbol = _text(instrument.get("symbol"))
    asset_type = (_text(instrument.get("assetType")) or "").upper()
    instrument_type = (_text(instrument.get("type")) or "").upper()
    if symbol is None:
        return None
    if asset_type in {"EQUITY", "ETF"} or (
        asset_type == "COLLECTIVE_INVESTMENT" and instrument_type == "EXCHANGE_TRADED_FUND"
    ):
        kind = (
            AssetType.ETF
            if asset_type == "ETF" or instrument_type == "EXCHANGE_TRADED_FUND"
            else AssetType.EQUITY
        )
    elif asset_type == "OPTION":
        kind = AssetType.OPTION
    else:
        return None
    canonical_symbol = (
        symbol.replace(" ", "").upper()
        if kind is AssetType.OPTION
        else symbol.upper()
    )
    return build_instrument_id(kind, Market.US, canonical_symbol)


def _fees(transaction: Mapping[str, object]) -> Decimal:
    fees = Decimal(0)
    raw_fees = transaction.get("fees")
    if isinstance(raw_fees, Mapping):
        for value in raw_fees.values():
            parsed = _decimal(value)
            if parsed is not None:
                fees += abs(parsed)
    return fees
