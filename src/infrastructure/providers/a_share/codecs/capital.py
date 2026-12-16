"""Capital and ownership cache codecs."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Final

# E4a capital codecs (§18.3)
# ---------------------------------------------------------------------------
from domain.a_share.models import (  # noqa: E402
    BlockTradeRecord,
    FundFlowPoint,
    MarginRecord,
    NorthboundFlowPoint,
    ShareholderCountRecord,
)
from domain.common.enums import (
    DataCategory,
)
from infrastructure.providers.a_share.codecs.base import (
    _BAR_INTERVAL_BY_VALUE,
    _RELIABILITY_BY_VALUE,
    _VENDOR_BY_VALUE,
    AShareProviderCacheCodec,
    _contract_error,
    _decode_bool,
    _decode_date,
    _decode_datetime,
    _decode_decimal,
    _decode_enum,
    _decode_int,
    _decode_optional_datetime,
    _decode_optional_decimal,
    _decode_optional_int,
    _decode_optional_str,
    _decode_str,
    _encode_bool,
    _encode_date,
    _encode_datetime,
    _encode_decimal,
    _encode_enum,
    _encode_int,
    _encode_optional_datetime,
    _encode_optional_decimal,
    _encode_optional_int,
    _encode_optional_str,
    _encode_str,
    _require_mapping,
)

CODEC_DAILY_FLOW: Final[str] = "a_share_daily_flow.v1"
CODEC_NORTHBOUND: Final[str] = "a_share_northbound.v1"
CODEC_MARGIN: Final[str] = "a_share_margin.v1"
CODEC_BLOCK_TRADES: Final[str] = "a_share_block_trades.v1"
CODEC_SHAREHOLDER_COUNTS: Final[str] = "a_share_shareholder_counts.v1"

E4A_CODEC_IDS: Final[frozenset[str]] = frozenset(
    {
        CODEC_DAILY_FLOW,
        CODEC_NORTHBOUND,
        CODEC_MARGIN,
        CODEC_BLOCK_TRADES,
        CODEC_SHAREHOLDER_COUNTS,
    }
)

_FUND_FLOW_KEYS: Final[frozenset[str]] = frozenset(
    {
        "occurred_at",
        "interval",
        "main_net_cny",
        "super_large_net_cny",
        "large_net_cny",
        "medium_net_cny",
        "small_net_cny",
        "source_vendor",
        "reliability",
        "is_authoritative",
    }
)
_NORTHBOUND_KEYS: Final[frozenset[str]] = frozenset(
    {
        "trade_date",
        "channel",
        "net_buy_cny",
        "buy_cny",
        "sell_cny",
        "disclosure_note",
        "source_vendor",
        "reliability",
        "is_authoritative",
    }
)
_MARGIN_KEYS: Final[frozenset[str]] = frozenset(
    {
        "trade_date",
        "financing_balance_cny",
        "financing_buy_cny",
        "financing_repayment_cny",
        "securities_lending_balance_cny",
        "securities_lending_sell_shares",
        "source_vendor",
        "reliability",
        "is_authoritative",
    }
)
_BLOCK_KEYS: Final[frozenset[str]] = frozenset(
    {
        "trade_date",
        "price",
        "volume_shares",
        "amount_cny",
        "premium_percent",
        "buyer_branch",
        "seller_branch",
        "source_vendor",
        "reliability",
        "is_authoritative",
    }
)
_HOLDER_KEYS: Final[frozenset[str]] = frozenset(
    {
        "period_end",
        "published_at",
        "shareholder_count",
        "change_percent",
        "average_holding_shares",
        "source_vendor",
        "reliability",
        "is_authoritative",
    }
)


def _encode_fund_flow_point(point: FundFlowPoint) -> dict[str, object]:
    if not isinstance(point, FundFlowPoint):
        raise _contract_error(
            "value element must be FundFlowPoint",
            field="value",
            rule="type",
            type=type(point).__name__,
        )
    return {
        "occurred_at": _encode_datetime(point.occurred_at, field="occurred_at"),
        "interval": _encode_enum(point.interval, field="interval", table=_BAR_INTERVAL_BY_VALUE),
        "main_net_cny": _encode_optional_decimal(point.main_net_cny, field="main_net_cny"),
        "super_large_net_cny": _encode_optional_decimal(
            point.super_large_net_cny, field="super_large_net_cny"
        ),
        "large_net_cny": _encode_optional_decimal(point.large_net_cny, field="large_net_cny"),
        "medium_net_cny": _encode_optional_decimal(point.medium_net_cny, field="medium_net_cny"),
        "small_net_cny": _encode_optional_decimal(point.small_net_cny, field="small_net_cny"),
        "source_vendor": _encode_enum(
            point.source_vendor, field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        "reliability": _encode_enum(
            point.reliability, field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        "is_authoritative": _encode_bool(point.is_authoritative, field="is_authoritative"),
    }


def _decode_fund_flow_point(raw: object) -> FundFlowPoint:
    obj = _require_mapping(raw, field="value[]", required_keys=_FUND_FLOW_KEYS)
    return FundFlowPoint(
        occurred_at=_decode_datetime(obj["occurred_at"], field="occurred_at"),
        interval=_decode_enum(obj["interval"], field="interval", table=_BAR_INTERVAL_BY_VALUE),
        main_net_cny=_decode_optional_decimal(obj["main_net_cny"], field="main_net_cny"),
        super_large_net_cny=_decode_optional_decimal(
            obj["super_large_net_cny"], field="super_large_net_cny"
        ),
        large_net_cny=_decode_optional_decimal(obj["large_net_cny"], field="large_net_cny"),
        medium_net_cny=_decode_optional_decimal(obj["medium_net_cny"], field="medium_net_cny"),
        small_net_cny=_decode_optional_decimal(obj["small_net_cny"], field="small_net_cny"),
        source_vendor=_decode_enum(
            obj["source_vendor"], field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        reliability=_decode_enum(
            obj["reliability"], field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        is_authoritative=_decode_bool(obj["is_authoritative"], field="is_authoritative"),
    )


def _encode_fund_flow(value: tuple[FundFlowPoint, ...]) -> list[object]:
    if not isinstance(value, tuple):
        raise _contract_error("value must be a tuple", field="value", rule="type")
    return [_encode_fund_flow_point(p) for p in value]


def _decode_fund_flow(raw: object) -> tuple[FundFlowPoint, ...]:
    if not isinstance(raw, list):
        raise _contract_error("value must be an array", field="value", rule="type")
    return tuple(_decode_fund_flow_point(item) for item in raw)


def _encode_northbound_point(point: NorthboundFlowPoint) -> dict[str, object]:
    if not isinstance(point, NorthboundFlowPoint):
        raise _contract_error(
            "value element must be NorthboundFlowPoint",
            field="value",
            rule="type",
            type=type(point).__name__,
        )
    return {
        "trade_date": _encode_date(point.trade_date, field="trade_date"),
        "channel": _encode_str(point.channel, field="channel"),
        "net_buy_cny": _encode_optional_decimal(point.net_buy_cny, field="net_buy_cny"),
        "buy_cny": _encode_optional_decimal(point.buy_cny, field="buy_cny"),
        "sell_cny": _encode_optional_decimal(point.sell_cny, field="sell_cny"),
        "disclosure_note": _encode_optional_str(point.disclosure_note, field="disclosure_note"),
        "source_vendor": _encode_enum(
            point.source_vendor, field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        "reliability": _encode_enum(
            point.reliability, field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        "is_authoritative": _encode_bool(point.is_authoritative, field="is_authoritative"),
    }


def _decode_northbound_point(raw: object) -> NorthboundFlowPoint:
    obj = _require_mapping(raw, field="value[]", required_keys=_NORTHBOUND_KEYS)
    return NorthboundFlowPoint(
        trade_date=_decode_date(obj["trade_date"], field="trade_date"),
        channel=_decode_str(obj["channel"], field="channel"),
        net_buy_cny=_decode_optional_decimal(obj["net_buy_cny"], field="net_buy_cny"),
        buy_cny=_decode_optional_decimal(obj["buy_cny"], field="buy_cny"),
        sell_cny=_decode_optional_decimal(obj["sell_cny"], field="sell_cny"),
        disclosure_note=_decode_optional_str(obj["disclosure_note"], field="disclosure_note"),
        source_vendor=_decode_enum(
            obj["source_vendor"], field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        reliability=_decode_enum(
            obj["reliability"], field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        is_authoritative=_decode_bool(obj["is_authoritative"], field="is_authoritative"),
    )


def _encode_northbound(value: tuple[NorthboundFlowPoint, ...]) -> list[object]:
    if not isinstance(value, tuple):
        raise _contract_error("value must be a tuple", field="value", rule="type")
    return [_encode_northbound_point(p) for p in value]


def _decode_northbound(raw: object) -> tuple[NorthboundFlowPoint, ...]:
    if not isinstance(raw, list):
        raise _contract_error("value must be an array", field="value", rule="type")
    return tuple(_decode_northbound_point(item) for item in raw)


def _encode_margin(record: MarginRecord) -> dict[str, object]:
    if not isinstance(record, MarginRecord):
        raise _contract_error(
            "value element must be MarginRecord",
            field="value",
            rule="type",
            type=type(record).__name__,
        )
    return {
        "trade_date": _encode_date(record.trade_date, field="trade_date"),
        "financing_balance_cny": _encode_decimal(
            record.financing_balance_cny, field="financing_balance_cny"
        ),
        "financing_buy_cny": _encode_decimal(record.financing_buy_cny, field="financing_buy_cny"),
        "financing_repayment_cny": _encode_decimal(
            record.financing_repayment_cny, field="financing_repayment_cny"
        ),
        "securities_lending_balance_cny": _encode_optional_decimal(
            record.securities_lending_balance_cny,
            field="securities_lending_balance_cny",
        ),
        "securities_lending_sell_shares": _encode_optional_int(
            record.securities_lending_sell_shares,
            field="securities_lending_sell_shares",
        ),
        "source_vendor": _encode_enum(
            record.source_vendor, field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        "reliability": _encode_enum(
            record.reliability, field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        "is_authoritative": _encode_bool(record.is_authoritative, field="is_authoritative"),
    }


def _decode_margin(raw: object) -> MarginRecord:
    obj = _require_mapping(raw, field="value[]", required_keys=_MARGIN_KEYS)
    return MarginRecord(
        trade_date=_decode_date(obj["trade_date"], field="trade_date"),
        financing_balance_cny=_decode_decimal(
            obj["financing_balance_cny"], field="financing_balance_cny"
        ),
        financing_buy_cny=_decode_decimal(obj["financing_buy_cny"], field="financing_buy_cny"),
        financing_repayment_cny=_decode_decimal(
            obj["financing_repayment_cny"], field="financing_repayment_cny"
        ),
        securities_lending_balance_cny=_decode_optional_decimal(
            obj["securities_lending_balance_cny"],
            field="securities_lending_balance_cny",
        ),
        securities_lending_sell_shares=_decode_optional_int(
            obj["securities_lending_sell_shares"],
            field="securities_lending_sell_shares",
        ),
        source_vendor=_decode_enum(
            obj["source_vendor"], field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        reliability=_decode_enum(
            obj["reliability"], field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        is_authoritative=_decode_bool(obj["is_authoritative"], field="is_authoritative"),
    )


def _encode_margins(value: tuple[MarginRecord, ...]) -> list[object]:
    if not isinstance(value, tuple):
        raise _contract_error("value must be a tuple", field="value", rule="type")
    return [_encode_margin(r) for r in value]


def _decode_margins(raw: object) -> tuple[MarginRecord, ...]:
    if not isinstance(raw, list):
        raise _contract_error("value must be an array", field="value", rule="type")
    return tuple(_decode_margin(item) for item in raw)


def _encode_block(record: BlockTradeRecord) -> dict[str, object]:
    if not isinstance(record, BlockTradeRecord):
        raise _contract_error(
            "value element must be BlockTradeRecord",
            field="value",
            rule="type",
            type=type(record).__name__,
        )
    return {
        "trade_date": _encode_date(record.trade_date, field="trade_date"),
        "price": _encode_decimal(record.price, field="price"),
        "volume_shares": _encode_int(record.volume_shares, field="volume_shares"),
        "amount_cny": _encode_decimal(record.amount_cny, field="amount_cny"),
        "premium_percent": _encode_optional_decimal(
            record.premium_percent, field="premium_percent"
        ),
        "buyer_branch": _encode_optional_str(record.buyer_branch, field="buyer_branch"),
        "seller_branch": _encode_optional_str(record.seller_branch, field="seller_branch"),
        "source_vendor": _encode_enum(
            record.source_vendor, field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        "reliability": _encode_enum(
            record.reliability, field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        "is_authoritative": _encode_bool(record.is_authoritative, field="is_authoritative"),
    }


def _decode_block(raw: object) -> BlockTradeRecord:
    obj = _require_mapping(raw, field="value[]", required_keys=_BLOCK_KEYS)
    return BlockTradeRecord(
        trade_date=_decode_date(obj["trade_date"], field="trade_date"),
        price=_decode_decimal(obj["price"], field="price"),
        volume_shares=_decode_int(obj["volume_shares"], field="volume_shares"),
        amount_cny=_decode_decimal(obj["amount_cny"], field="amount_cny"),
        premium_percent=_decode_optional_decimal(obj["premium_percent"], field="premium_percent"),
        buyer_branch=_decode_optional_str(obj["buyer_branch"], field="buyer_branch"),
        seller_branch=_decode_optional_str(obj["seller_branch"], field="seller_branch"),
        source_vendor=_decode_enum(
            obj["source_vendor"], field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        reliability=_decode_enum(
            obj["reliability"], field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        is_authoritative=_decode_bool(obj["is_authoritative"], field="is_authoritative"),
    )


def _encode_blocks(value: tuple[BlockTradeRecord, ...]) -> list[object]:
    if not isinstance(value, tuple):
        raise _contract_error("value must be a tuple", field="value", rule="type")
    return [_encode_block(r) for r in value]


def _decode_blocks(raw: object) -> tuple[BlockTradeRecord, ...]:
    if not isinstance(raw, list):
        raise _contract_error("value must be an array", field="value", rule="type")
    return tuple(_decode_block(item) for item in raw)


def _encode_holder(record: ShareholderCountRecord) -> dict[str, object]:
    if not isinstance(record, ShareholderCountRecord):
        raise _contract_error(
            "value element must be ShareholderCountRecord",
            field="value",
            rule="type",
            type=type(record).__name__,
        )
    return {
        "period_end": _encode_date(record.period_end, field="period_end"),
        "published_at": _encode_optional_datetime(record.published_at, field="published_at"),
        "shareholder_count": _encode_int(record.shareholder_count, field="shareholder_count"),
        "change_percent": _encode_optional_decimal(record.change_percent, field="change_percent"),
        "average_holding_shares": _encode_optional_decimal(
            record.average_holding_shares, field="average_holding_shares"
        ),
        "source_vendor": _encode_enum(
            record.source_vendor, field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        "reliability": _encode_enum(
            record.reliability, field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        "is_authoritative": _encode_bool(record.is_authoritative, field="is_authoritative"),
    }


def _decode_holder(raw: object) -> ShareholderCountRecord:
    obj = _require_mapping(raw, field="value[]", required_keys=_HOLDER_KEYS)
    return ShareholderCountRecord(
        period_end=_decode_date(obj["period_end"], field="period_end"),
        published_at=_decode_optional_datetime(obj["published_at"], field="published_at"),
        shareholder_count=_decode_int(obj["shareholder_count"], field="shareholder_count"),
        change_percent=_decode_optional_decimal(obj["change_percent"], field="change_percent"),
        average_holding_shares=_decode_optional_decimal(
            obj["average_holding_shares"], field="average_holding_shares"
        ),
        source_vendor=_decode_enum(
            obj["source_vendor"], field="source_vendor", table=_VENDOR_BY_VALUE
        ),
        reliability=_decode_enum(
            obj["reliability"], field="reliability", table=_RELIABILITY_BY_VALUE
        ),
        is_authoritative=_decode_bool(obj["is_authoritative"], field="is_authoritative"),
    )


def _encode_holders(value: tuple[ShareholderCountRecord, ...]) -> list[object]:
    if not isinstance(value, tuple):
        raise _contract_error("value must be a tuple", field="value", rule="type")
    return [_encode_holder(r) for r in value]


def _decode_holders(raw: object) -> tuple[ShareholderCountRecord, ...]:
    if not isinstance(raw, list):
        raise _contract_error("value must be an array", field="value", rule="type")
    return tuple(_decode_holder(item) for item in raw)


def daily_flow_codec() -> AShareProviderCacheCodec[tuple[FundFlowPoint, ...]]:
    return AShareProviderCacheCodec(
        CODEC_DAILY_FLOW,
        _encode_fund_flow,
        _decode_fund_flow,
        expected_category=DataCategory.CAPITAL,
    )


def northbound_codec() -> AShareProviderCacheCodec[tuple[NorthboundFlowPoint, ...]]:
    return AShareProviderCacheCodec(
        CODEC_NORTHBOUND,
        _encode_northbound,
        _decode_northbound,
        expected_category=DataCategory.CAPITAL,
    )


def margin_codec() -> AShareProviderCacheCodec[tuple[MarginRecord, ...]]:
    return AShareProviderCacheCodec(
        CODEC_MARGIN,
        _encode_margins,
        _decode_margins,
        expected_category=DataCategory.CAPITAL,
    )


def block_trades_codec() -> AShareProviderCacheCodec[tuple[BlockTradeRecord, ...]]:
    return AShareProviderCacheCodec(
        CODEC_BLOCK_TRADES,
        _encode_blocks,
        _decode_blocks,
        expected_category=DataCategory.CAPITAL,
    )


def shareholder_counts_codec() -> AShareProviderCacheCodec[tuple[ShareholderCountRecord, ...]]:
    return AShareProviderCacheCodec(
        CODEC_SHAREHOLDER_COUNTS,
        _encode_holders,
        _decode_holders,
        expected_category=DataCategory.CAPITAL,
    )


E4A_CODECS: Final[
    Mapping[
        str,
        Callable[[], AShareProviderCacheCodec[object]],
    ]
] = {
    CODEC_DAILY_FLOW: daily_flow_codec,  # type: ignore[dict-item]
    CODEC_NORTHBOUND: northbound_codec,  # type: ignore[dict-item]
    CODEC_MARGIN: margin_codec,  # type: ignore[dict-item]
    CODEC_BLOCK_TRADES: block_trades_codec,  # type: ignore[dict-item]
    CODEC_SHAREHOLDER_COUNTS: shareholder_counts_codec,  # type: ignore[dict-item]
}


# ---------------------------------------------------------------------------

__all__ = [
    "CODEC_BLOCK_TRADES",
    "CODEC_DAILY_FLOW",
    "CODEC_MARGIN",
    "CODEC_NORTHBOUND",
    "CODEC_SHAREHOLDER_COUNTS",
    "E4A_CODEC_IDS",
    "E4A_CODECS",
    "block_trades_codec",
    "daily_flow_codec",
    "margin_codec",
    "northbound_codec",
    "shareholder_counts_codec",
]
