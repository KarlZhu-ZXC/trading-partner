"""A-share enum tables and compatible imports for shared provider cache codecs."""

from collections.abc import Mapping
from typing import Final

from domain.a_share.enums import BarInterval, FinancialStatementType, TickDirection
from infrastructure.providers.common.cache_codec import (
    _ADJUSTMENT_BY_VALUE,
    _CACHE_DISP_BY_VALUE,
    _CANONICAL_DECIMAL_RE,
    _CATEGORY_BY_VALUE,
    _FRESHNESS_BY_VALUE,
    _META_KEYS,
    _RELIABILITY_BY_VALUE,
    _ROLE_BY_VALUE,
    _SCHEMA_VERSION,
    _SESSION_BY_VALUE,
    _TOP_LEVEL_KEYS,
    _VENDOR_BY_VALUE,
    ProviderCacheCodec,
    _contract_error,
    _decode_bool,
    _decode_date,
    _decode_datetime,
    _decode_decimal,
    _decode_enum,
    _decode_int,
    _decode_meta,
    _decode_optional_datetime,
    _decode_optional_decimal,
    _decode_optional_enum,
    _decode_optional_int,
    _decode_optional_str,
    _decode_str,
    _encode_bool,
    _encode_date,
    _encode_datetime,
    _encode_decimal,
    _encode_enum,
    _encode_int,
    _encode_meta,
    _encode_optional_datetime,
    _encode_optional_decimal,
    _encode_optional_enum,
    _encode_optional_int,
    _encode_optional_str,
    _encode_str,
    _encode_warning_codes,
    _loads_cache_json,
    _reject_duplicate_object_pairs,
    _reject_nonfinite_constant,
    _require_mapping,
)

_BAR_INTERVAL_BY_VALUE: Final[Mapping[str, BarInterval]] = {m.value: m for m in BarInterval}

_TICK_DIR_BY_VALUE: Final[Mapping[str, TickDirection]] = {m.value: m for m in TickDirection}

_FIN_STMT_BY_VALUE: Final[Mapping[str, FinancialStatementType]] = {
    m.value: m for m in FinancialStatementType
}


class AShareProviderCacheCodec[T](ProviderCacheCodec[T]):
    """Compatible A-share cache codec type; wire format is shared."""


__all__ = [
    "AShareProviderCacheCodec",
    "_ADJUSTMENT_BY_VALUE",
    "_BAR_INTERVAL_BY_VALUE",
    "_CACHE_DISP_BY_VALUE",
    "_CANONICAL_DECIMAL_RE",
    "_CATEGORY_BY_VALUE",
    "_FIN_STMT_BY_VALUE",
    "_FRESHNESS_BY_VALUE",
    "_META_KEYS",
    "_RELIABILITY_BY_VALUE",
    "_ROLE_BY_VALUE",
    "_SCHEMA_VERSION",
    "_SESSION_BY_VALUE",
    "_TICK_DIR_BY_VALUE",
    "_TOP_LEVEL_KEYS",
    "_VENDOR_BY_VALUE",
    "_contract_error",
    "_decode_bool",
    "_decode_date",
    "_decode_datetime",
    "_decode_decimal",
    "_decode_enum",
    "_decode_int",
    "_decode_meta",
    "_decode_optional_datetime",
    "_decode_optional_decimal",
    "_decode_optional_enum",
    "_decode_optional_int",
    "_decode_optional_str",
    "_decode_str",
    "_encode_bool",
    "_encode_date",
    "_encode_datetime",
    "_encode_decimal",
    "_encode_enum",
    "_encode_int",
    "_encode_meta",
    "_encode_optional_datetime",
    "_encode_optional_decimal",
    "_encode_optional_enum",
    "_encode_optional_int",
    "_encode_optional_str",
    "_encode_str",
    "_encode_warning_codes",
    "_loads_cache_json",
    "_reject_duplicate_object_pairs",
    "_reject_nonfinite_constant",
    "_require_mapping",
]
