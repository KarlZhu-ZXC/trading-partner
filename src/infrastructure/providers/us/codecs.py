"""US market provider cache codecs.

Deterministic JSON for ``USQuote`` and ``USBarSeries``. No float intermediates,
no body echo, no reflection.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

from domain.common.enums import (
    DataCategory,
)
from domain.common.errors import DataContractError
from domain.market.models import MarketBar
from domain.us_market.enums import USBarInterval
from domain.us_market.models import USBarSeries, USQuote
from infrastructure.providers.common.cache_codec import (
    _ADJUSTMENT_BY_VALUE,
    _SESSION_BY_VALUE,
    ProviderCacheCodec,
    _contract_error,
    _decode_date,
    _decode_datetime,
    _decode_decimal,
    _decode_enum,
    _decode_optional_decimal,
    _decode_str,
    _encode_date,
    _encode_datetime,
    _encode_decimal,
    _encode_enum,
    _encode_optional_decimal,
    _encode_str,
    _require_mapping,
)

_INTERVAL_BY_VALUE: Final[Mapping[str, USBarInterval]] = {
    m.value: m for m in USBarInterval
}

CODEC_US_QUOTE: Final[str] = "us_quote.v1"
CODEC_US_BARS: Final[str] = "us_bars.v1"

_QUOTE_KEYS: Final[frozenset[str]] = frozenset(
    {
        "instrument_id",
        "quote_at",
        "session",
        "last",
        "open",
        "high",
        "low",
        "previous_close",
        "volume",
        "average_volume",
        "market_cap",
        "beta",
        "week_52_low",
        "week_52_high",
    }
)
_SERIES_KEYS: Final[frozenset[str]] = frozenset(
    {
        "instrument_id",
        "interval",
        "adjustment",
        "start",
        "end",
        "bars",
    }
)
_BAR_KEYS: Final[frozenset[str]] = frozenset(
    {"timestamp", "open", "high", "low", "close", "volume"}
)


def _encode_quote(value: USQuote) -> dict[str, object]:
    if not isinstance(value, USQuote):
        raise _contract_error(
            "value must be USQuote",
            field="value",
            rule="type",
            type=type(value).__name__,
        )
    return {
        "instrument_id": _encode_str(value.instrument_id, field="value.instrument_id"),
        "quote_at": _encode_datetime(value.quote_at, field="value.quote_at"),
        "session": _encode_enum(value.session, field="value.session", table=_SESSION_BY_VALUE),
        "last": _encode_decimal(value.last, field="value.last"),
        "open": _encode_optional_decimal(value.open, field="value.open"),
        "high": _encode_optional_decimal(value.high, field="value.high"),
        "low": _encode_optional_decimal(value.low, field="value.low"),
        "previous_close": _encode_optional_decimal(
            value.previous_close, field="value.previous_close"
        ),
        "volume": _encode_optional_decimal(value.volume, field="value.volume"),
        "average_volume": _encode_optional_decimal(
            value.average_volume, field="value.average_volume"
        ),
        "market_cap": _encode_optional_decimal(value.market_cap, field="value.market_cap"),
        "beta": _encode_optional_decimal(value.beta, field="value.beta"),
        "week_52_low": _encode_optional_decimal(value.week_52_low, field="value.week_52_low"),
        "week_52_high": _encode_optional_decimal(value.week_52_high, field="value.week_52_high"),
    }


def _decode_quote(raw: object) -> USQuote:
    obj = _require_mapping(raw, field="value", required_keys=_QUOTE_KEYS)
    try:
        return USQuote(
            instrument_id=_decode_str(obj["instrument_id"], field="value.instrument_id"),
            quote_at=_decode_datetime(obj["quote_at"], field="value.quote_at"),
            session=_decode_enum(obj["session"], field="value.session", table=_SESSION_BY_VALUE),
            last=_decode_decimal(obj["last"], field="value.last"),
            open=_decode_optional_decimal(obj["open"], field="value.open"),
            high=_decode_optional_decimal(obj["high"], field="value.high"),
            low=_decode_optional_decimal(obj["low"], field="value.low"),
            previous_close=_decode_optional_decimal(
                obj["previous_close"], field="value.previous_close"
            ),
            volume=_decode_optional_decimal(obj["volume"], field="value.volume"),
            average_volume=_decode_optional_decimal(
                obj["average_volume"], field="value.average_volume"
            ),
            market_cap=_decode_optional_decimal(obj["market_cap"], field="value.market_cap"),
            beta=_decode_optional_decimal(obj["beta"], field="value.beta"),
            week_52_low=_decode_optional_decimal(obj["week_52_low"], field="value.week_52_low"),
            week_52_high=_decode_optional_decimal(
                obj["week_52_high"], field="value.week_52_high"
            ),
        )
    except DataContractError:
        raise
    except Exception:
        raise _contract_error(
            "value failed contract construction", field="value", rule="construct"
        ) from None


def _encode_bar(bar: MarketBar, *, prefix: str) -> dict[str, object]:
    return {
        "timestamp": _encode_datetime(bar.timestamp, field=f"{prefix}.timestamp"),
        "open": _encode_decimal(bar.open, field=f"{prefix}.open"),
        "high": _encode_decimal(bar.high, field=f"{prefix}.high"),
        "low": _encode_decimal(bar.low, field=f"{prefix}.low"),
        "close": _encode_decimal(bar.close, field=f"{prefix}.close"),
        "volume": _encode_decimal(bar.volume, field=f"{prefix}.volume"),
    }


def _decode_bar(raw: object, *, prefix: str) -> MarketBar:
    obj = _require_mapping(raw, field=prefix, required_keys=_BAR_KEYS)
    try:
        return MarketBar(
            timestamp=_decode_datetime(obj["timestamp"], field=f"{prefix}.timestamp"),
            open=_decode_decimal(obj["open"], field=f"{prefix}.open"),
            high=_decode_decimal(obj["high"], field=f"{prefix}.high"),
            low=_decode_decimal(obj["low"], field=f"{prefix}.low"),
            close=_decode_decimal(obj["close"], field=f"{prefix}.close"),
            volume=_decode_decimal(obj["volume"], field=f"{prefix}.volume"),
        )
    except DataContractError:
        raise
    except Exception:
        raise _contract_error(
            f"{prefix} failed contract construction", field=prefix, rule="construct"
        ) from None


def _encode_series(value: USBarSeries) -> dict[str, object]:
    if not isinstance(value, USBarSeries):
        raise _contract_error(
            "value must be USBarSeries",
            field="value",
            rule="type",
            type=type(value).__name__,
        )
    return {
        "instrument_id": _encode_str(value.instrument_id, field="value.instrument_id"),
        "interval": _encode_enum(
            value.interval, field="value.interval", table=_INTERVAL_BY_VALUE
        ),
        "adjustment": _encode_enum(
            value.adjustment, field="value.adjustment", table=_ADJUSTMENT_BY_VALUE
        ),
        "start": _encode_date(value.start, field="value.start"),
        "end": _encode_date(value.end, field="value.end"),
        "bars": [
            _encode_bar(bar, prefix=f"value.bars[{idx}]")
            for idx, bar in enumerate(value.bars)
        ],
    }


def _decode_series(raw: object) -> USBarSeries:
    obj = _require_mapping(raw, field="value", required_keys=_SERIES_KEYS)
    bars_raw = obj["bars"]
    if not isinstance(bars_raw, list):
        raise _contract_error(
            "value.bars must be an array",
            field="value.bars",
            rule="type",
            type=type(bars_raw).__name__,
        )
    try:
        return USBarSeries(
            instrument_id=_decode_str(obj["instrument_id"], field="value.instrument_id"),
            interval=_decode_enum(
                obj["interval"], field="value.interval", table=_INTERVAL_BY_VALUE
            ),
            adjustment=_decode_enum(
                obj["adjustment"], field="value.adjustment", table=_ADJUSTMENT_BY_VALUE
            ),
            start=_decode_date(obj["start"], field="value.start"),
            end=_decode_date(obj["end"], field="value.end"),
            bars=tuple(
                _decode_bar(item, prefix=f"value.bars[{idx}]")
                for idx, item in enumerate(bars_raw)
            ),
        )
    except DataContractError:
        raise
    except Exception:
        raise _contract_error(
            "value failed contract construction", field="value", rule="construct"
        ) from None


class USProviderCacheCodec[T](ProviderCacheCodec[T]):
    """Compatible US cache codec type; wire format is shared."""


def us_quote_codec() -> USProviderCacheCodec[USQuote]:
    return USProviderCacheCodec(
        CODEC_US_QUOTE,
        _encode_quote,
        _decode_quote,
        expected_category=DataCategory.MARKET_QUOTE,
    )


def us_bars_codec() -> USProviderCacheCodec[USBarSeries]:
    return USProviderCacheCodec(
        CODEC_US_BARS,
        _encode_series,
        _decode_series,
        expected_category=DataCategory.MARKET_OHLCV,
    )
