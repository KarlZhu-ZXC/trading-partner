"""Primitive validators for market and research domain values."""

from datetime import date
from decimal import Decimal

from domain.common.errors import DataContractError


def reject_float(value: object, *, field: str) -> None:
    if isinstance(value, float):
        raise DataContractError(
            f"{field} must not be float; use Decimal",
            details={"field": field, "rule": "no_float"},
        )


def require_decimal(value: object, *, field: str) -> Decimal:
    reject_float(value, field=field)
    if type(value) is not Decimal:
        raise DataContractError(
            f"{field} must be Decimal",
            details={"field": field, "rule": "decimal_type", "type": type(value).__name__},
        )
    if not value.is_finite():
        raise DataContractError(
            f"{field} must be a finite Decimal",
            details={"field": field, "rule": "finite_decimal"},
        )
    return value


def require_optional_decimal(value: object, *, field: str) -> Decimal | None:
    if value is None:
        return None
    return require_decimal(value, field=field)


def require_int(value: object, *, field: str) -> int:
    reject_float(value, field=field)
    if type(value) is not int:
        raise DataContractError(
            f"{field} must be an int",
            details={"field": field, "rule": "int_type", "type": type(value).__name__},
        )
    return value


def require_nonnegative_int(value: object, *, field: str) -> int:
    number = require_int(value, field=field)
    if number < 0:
        raise DataContractError(
            f"{field} must be nonnegative",
            details={"field": field, "rule": "nonnegative"},
        )
    return number


def require_optional_nonnegative_int(value: object, *, field: str) -> int | None:
    if value is None:
        return None
    return require_nonnegative_int(value, field=field)


def require_bool(value: object, *, field: str) -> bool:
    if type(value) is not bool:
        raise DataContractError(
            f"{field} must be a bool",
            details={"field": field, "rule": "bool_type", "type": type(value).__name__},
        )
    return value


def require_date(value: object, *, field: str) -> date:
    if type(value) is not date:
        raise DataContractError(
            f"{field} must be a date",
            details={"field": field, "rule": "date_type", "type": type(value).__name__},
        )
    return value


def require_tuple(value: object, *, field: str) -> tuple[object, ...]:
    if not isinstance(value, tuple):
        raise DataContractError(
            f"{field} must be a tuple",
            details={"field": field, "rule": "tuple_type", "type": type(value).__name__},
        )
    return value


def require_enum[T](value: object, enum_type: type[T], *, field: str) -> T:
    if not isinstance(value, enum_type):
        raise DataContractError(
            f"{field} must be a {enum_type.__name__}",
            details={
                "field": field,
                "rule": "enum_type",
                "type": type(value).__name__,
                "expected": enum_type.__name__,
            },
        )
    return value
