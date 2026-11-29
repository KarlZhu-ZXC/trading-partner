"""Shared lossless numeric parsing for HTTP market responses."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from decimal import Decimal, InvalidOperation
from typing import Any

from domain.common.errors import DataContractError


def content_type_matches(headers: Mapping[str, str], allowed: Sequence[str]) -> bool:
    raw = headers.get("content-type") or headers.get("Content-Type")
    if not isinstance(raw, str) or not raw.strip():
        return False
    lowered = raw.split(";", 1)[0].strip().casefold()
    return any(token in lowered for token in allowed)


def _reject_duplicate_object_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    out: dict[str, object] = {}
    for key, value in pairs:
        if key in out:
            raise DataContractError(
                "JSON object contains duplicate keys",
                details={"field": "json", "rule": "duplicate_key"},
            )
        out[key] = value
    return out


def _reject_nonfinite_constant(name: str) -> None:
    raise DataContractError(
        "JSON non-finite constant is not allowed",
        details={"field": "json", "rule": "no_nan_infinity", "constant": name},
    )


def parse_json_decimal(text: str) -> Any:
    return json.loads(
        text,
        parse_float=Decimal,
        parse_int=int,
        parse_constant=_reject_nonfinite_constant,
        object_pairs_hook=_reject_duplicate_object_pairs,
    )


def loads_json_decimal(body: bytes) -> Any:
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        raise DataContractError(
            "response body is not valid UTF-8",
            details={"field": "body", "rule": "encoding"},
        ) from None
    try:
        return parse_json_decimal(text)
    except (TypeError, ValueError):
        raise DataContractError(
            "response body is not valid JSON",
            details={"field": "body", "rule": "json"},
        ) from None


def as_decimal(value: object, *, field: str) -> Decimal:
    if type(value) is Decimal:
        if not value.is_finite():
            raise DataContractError(
                f"{field} must be a finite Decimal",
                details={"field": field, "rule": "finite_decimal"},
            )
        return value
    if type(value) is int and not isinstance(value, bool):
        return Decimal(value)
    if isinstance(value, str) and value.strip():
        try:
            parsed = Decimal(value.strip())
        except Exception:
            raise DataContractError(
                f"{field} is not a valid decimal",
                details={"field": field, "rule": "decimal_parse"},
            ) from None
        if not parsed.is_finite():
            raise DataContractError(
                f"{field} must be a finite Decimal",
                details={"field": field, "rule": "finite_decimal"},
            )
        return parsed
    raise DataContractError(
        f"{field} must be a decimal number",
        details={"field": field, "rule": "decimal_type", "type": type(value).__name__},
    )


_EXCHANGE_DECIMAL_BLANKS = frozenset({"-", "--", "N/A", "n/a"})


def optional_exchange_decimal(
    value: object, *, field: str, operation: str, vendor: str,
    extra_blanks: frozenset[str] = frozenset(), strip_suffix: bool = False,
) -> Decimal | None:
    """Decode optional nonnegative exchange prices or counts with vendor provenance."""
    def error(message: str, rule: str, **extra: object) -> DataContractError:
        return DataContractError(
            f"{field} {message}",
            details={
                "vendor": vendor, "operation": operation, "rule": rule, "field": field, **extra,
            },
        )

    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        if not text or text in _EXCHANGE_DECIMAL_BLANKS or text in extra_blanks:
            return None
        compact = text.replace(",", "").replace("'", "")
        if not compact or compact in _EXCHANGE_DECIMAL_BLANKS or compact in extra_blanks:
            raise error("is blank", "blank_decimal")
        if strip_suffix:
            compact = re.sub(r"[A-Za-z]+$", "", compact)
        try:
            number = Decimal(compact)
        except (InvalidOperation, ValueError) as exc:
            raise error("is not a valid decimal", "decimal_parse") from exc
    elif type(value) is Decimal:
        number = value
    elif type(value) is int:
        number = Decimal(value)
    else:
        raise error("has unsupported type", "decimal_type", type=type(value).__name__)
    if not number.is_finite():
        raise error("must be finite", "finite_decimal")
    if number < 0:
        raise error("must be nonnegative", "nonnegative")
    return number
