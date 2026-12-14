"""Describe observed execution sequences without assigning intent or reading providers."""

from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import date
from itertools import groupby
from zoneinfo import ZoneInfo

from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.common.time import elapsed_seconds
from domain.common.values import parse_instrument_id
from domain.market.session import market_local_date
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleStatus,
)
from domain.portfolio.models import AccountTransaction, TradeCycle


@dataclass(frozen=True, slots=True)
class ProductReference:
    product_type: str
    benchmark: str
    daily_multiple: int
    theme: str
    issuer: str
    source_url: str = ""
    catalog_version: str = "issuer_objectives_2026_12_12"
    valid_from: str = "2026-12-12"
    valid_through: str | None = None


# Public issuer objectives, checked 2026-12-12. These labels never rewrite ledger keys.
_PRODUCTS = {
    "TQQQ": ProductReference("ETF", "Nasdaq-100", 3, "Nasdaq-100", "ProShares"),
    "UPRO": ProductReference("ETF", "S&P 500", 3, "S&P 500", "ProShares"),
    "SPXU": ProductReference("ETF", "S&P 500", -3, "S&P 500", "ProShares"),
    "SQQQ": ProductReference("ETF", "Nasdaq-100", -3, "Nasdaq-100", "ProShares"),
    "SOXS": ProductReference("ETF", "NYSE Semiconductor", -3, "Semiconductors", "Direxion"),
    "SOXL": ProductReference("ETF", "NYSE Semiconductor", 3, "Semiconductors", "Direxion"),
    "NUGT": ProductReference(
        "ETF", "MarketVector Global Gold Miners", 2, "Gold miners", "Direxion"
    ),
    "DUST": ProductReference(
        "ETF", "MarketVector Global Gold Miners", -2, "Gold miners", "Direxion"
    ),
    "GDXU": ProductReference("ETN", "S-Network MicroSectors Gold Miners", 3, "Gold miners", "BMO"),
}


def product_reference(instrument: str | None) -> ProductReference | None:
    kind, _, market_code = (instrument or "").partition(":")
    if kind in ("equity", "etf") and market_code.startswith("US:"):
        symbol = market_code[3:]
        reference = _PRODUCTS.get(symbol)
        if reference:
            if reference.issuer == "ProShares":
                url = "https://www.proshares.com/our-etfs/leveraged-and-inverse/" + symbol.lower()
            elif reference.issuer == "Direxion":
                url = "https://www.direxion.com/product/" + (
                    "daily-semiconductor-bull-bear-3x-etfs"
                    if symbol in {"SOXS", "SOXL"}
                    else "daily-gold-miners-bull-bear-2x-etfs"
                )
            else:
                url = "https://www.bmoetns.com/ETN/GDXU.P/"
            return replace(reference, source_url=url)
    return None


def local_day(fill: AccountTransaction) -> date | None:
    try:
        _, market, _ = parse_instrument_id(fill.instrument_id or "")
        return market_local_date(market, fill.occurred_at)
    except DataContractError:
        return None


type OperationKey = tuple[VendorId, str, str]


@dataclass(frozen=True, slots=True)
class Operation:
    fills: tuple[AccountTransaction, ...]
    cycle: TradeCycle | None
    action: str
    last_exit_seconds: int | None = None
    ambiguity: str | None = None
    same_day: bool | None = None

    @property
    def key(self) -> OperationKey:
        """The first fill anchors feedback and comparisons, even after reloading."""
        return self.fills[0].transaction_key

    @property
    def cash_management(self) -> bool:
        return bool(
            self.fills[0].instrument_id == "etf:US:SGOV"
            or (
                self.cycle and self.cycle.classification is TradeCycleClassification.CASH_MANAGEMENT
            )
        )


def _order_group(fill: AccountTransaction) -> tuple[object, ...]:
    # A timestamp or matching price is never sufficient to infer an order.
    day = local_day(fill)
    return (
        fill.side,
        day,
        fill.occurred_at.astimezone(ZoneInfo("America/New_York")).date(),
        fill.provider_order_id,
        None if fill.provider_order_id and day else fill.provider_transaction_id,
    )


def _describe(
    fills: tuple[AccountTransaction, ...],
    cycle: TradeCycle | None,
    parent: TradeCycle | None,
    issue: str | None,
) -> Operation:
    first, last = fills[0], fills[-1]
    if issue or not cycle or cycle.status is TradeCycleStatus.UNRESOLVED:
        side = "BUY" if first.side is AccountTransactionSide.BUY else "SELL"
        return Operation(fills, cycle, side, ambiguity=issue or "CYCLE_UNRESOLVED")
    if first.side is AccountTransactionSide.SELL:
        closed = cycle.closed_at == last.occurred_at and cycle.status is TradeCycleStatus.CLOSED
        return Operation(fills, cycle, "CLOSE" if closed else "REDUCE")
    if cycle.activity_ids[0] != first.provider_transaction_id:
        return Operation(fills, cycle, "ADD")
    if (
        parent
        and parent.status is TradeCycleStatus.CLOSED
        and parent.closed_at
        and parent.closed_at < first.occurred_at
        and first.instrument_id
        and (parent.provider, parent.account_ref, parent.instrument_id, parent.currency)
        == (first.provider, first.account_ref, first.instrument_id, first.currency)
    ):
        _, market, _ = parse_instrument_id(first.instrument_id)
        day = local_day(first)
        if day and not parent.basis_checkpoint_ids:
            elapsed = int(elapsed_seconds(parent.closed_at, first.occurred_at))
            return Operation(
                fills,
                cycle,
                "REENTER",
                elapsed,
                same_day=day == market_local_date(market, parent.closed_at),
            )
    return Operation(fills, cycle, "OPEN")


def _owned_operation(
    block: tuple[AccountTransaction, ...],
    cycle: TradeCycle | None,
    by_id: dict[str, TradeCycle],
    invalidated: set[str],
    ambiguous: bool,
) -> Operation:
    first = block[0]
    issue = None
    if (
        not cycle or cycle.cycle_id in invalidated
        or cycle.instrument_id != first.instrument_id or cycle.currency != first.currency
        or cycle.basis_checkpoint_ids
    ):
        issue = "CYCLE_PATH_UNVERIFIED"
    elif ambiguous:
        issue = "SAME_TIME_ORDER_UNKNOWN"
    parent = by_id.get(cycle.reentry_of_cycle_id or "") if cycle else None
    if parent and parent.cycle_id in invalidated:
        parent = None
    return _describe(block, cycle, parent, issue)


def project_operations(
    transactions: tuple[AccountTransaction, ...],
    cycles: tuple[TradeCycle, ...],
    *,
    invalidated: set[str],
) -> list[Operation]:
    """Reconstruct against the entire prior path, including lots before the report window."""
    by_id = {cycle.cycle_id: cycle for cycle in cycles}
    trades = [row for row in transactions if row.kind is AccountTransactionKind.TRADE]
    # A ledger with strictly descending times and no order references is
    # already in final display order. A duplicate owner is still ambiguous.
    if all(not r.provider_order_id and (not i or trades[i - 1].occurred_at > r.occurred_at)
           for i, r in enumerate(trades)):
        unique: dict[OperationKey, TradeCycle | None] = {}
        for owner in cycles:
            for ref in owner.activity_ids:
                key = (owner.provider, owner.account_ref, ref)
                unique[key] = None if key in unique else owner
        return [
            _owned_operation((r,), unique.get(r.transaction_key), by_id, invalidated, False)
            for r in trades
        ]
    membership = defaultdict(list)
    for owner in cycles:
        for ref in owner.activity_ids:
            membership[owner.provider, owner.account_ref, ref].append(owner)
    grouped = defaultdict(list)
    for fill in sorted(trades, key=lambda row: (row.occurred_at, row.provider_transaction_id)):
        scope = (fill.provider, fill.account_ref, fill.instrument_id, fill.currency)
        grouped[scope].append(fill)

    result = []
    for rows in grouped.values():
        moments = defaultdict(set)
        ordered = []
        for row in rows:
            order = _order_group(row)
            moments[row.occurred_at].add(order)
            owners = membership[row.transaction_key]
            ordered.append(((order, tuple(c.cycle_id for c in owners)), row))

        for _, group in groupby(ordered, key=lambda pair: pair[0]):
            block = tuple(row for _, row in group)
            first = block[0]
            owners = membership[first.transaction_key]
            result.append(_owned_operation(
                block, owners[0] if len(owners) == 1 else None, by_id, invalidated,
                any(len(moments[f.occurred_at]) > 1 for f in block),
            ))
    return sorted(
        result,
        key=lambda item: (item.fills[-1].occurred_at, item.key),
        reverse=True,
    )
