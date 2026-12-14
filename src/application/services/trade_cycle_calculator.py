"""Deterministic long-only Trade Cycle projection over durable account activities."""

from __future__ import annotations

import hashlib
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, getcontext

from domain.attribution.lot_matching import LongInventory, basis_events, checkpoint_lot
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleQuality,
    TradeCycleStatus,
)
from domain.portfolio.models import AccountTransaction, TradeCycle, TradeCycleProjection


@dataclass(slots=True)
class _Cycle:
    cycle_id: str
    account_ref: str
    provider: VendorId
    instrument_id: str
    currency: str
    opened_at: datetime | None
    reentry_of_cycle_id: str | None
    activity_ids: list[str] = field(default_factory=list)
    basis_checkpoint_ids: list[str] = field(default_factory=list)
    book: LongInventory = field(default_factory=LongInventory)
    opening_count: int = 0
    add_count: int = 0
    reduce_count: int = 0
    gross_realized: Decimal = Decimal(0)
    net_realized: Decimal = Decimal(0)
    total_fees: Decimal = Decimal(0)
    gross_complete: bool = True
    net_complete: bool = True
    maximum_deployed: Decimal = Decimal(0)
    unresolved: bool = False
    warnings: set[str] = field(default_factory=set)

    def rebase(self, checkpoint: PositionBasisCheckpoint) -> None:
        if not self.activity_ids:
            self.warnings.add("BASIS_CHECKPOINT_OPENING_DATE_UNAVAILABLE")
        lot = checkpoint_lot(checkpoint)
        self.book = LongInventory()
        self.book.buy(lot.quantity, lot.price, lot.fee_per_unit)
        self.warnings.add("CYCLE_COST_BASIS_REBASED")
        self.basis_checkpoint_ids.append(checkpoint.checkpoint_id)

    def record_trade(self, activity: AccountTransaction) -> None:
        assert activity.quantity is not None
        self.activity_ids.append(activity.provider_transaction_id)
        if activity.fees is None:
            self.net_complete = False
            self.warnings.add("TRANSACTION_FEES_UNAVAILABLE")
        else:
            self.total_fees += activity.fees
        if activity.price is None:
            self.gross_complete = False
            self.net_complete = False
            self.unresolved = True
            self.warnings.add("TRADE_PRICE_UNAVAILABLE")

        unit_fee = activity.fees / activity.quantity if activity.fees is not None else None
        if activity.side is AccountTransactionSide.BUY:
            if self.book.quantity:
                self.add_count += 1
            else:
                self.opened_at = activity.occurred_at
                self.opening_count = 1
            self.book.buy(activity.quantity, activity.price, unit_fee)
            if self.book.cost is not None:
                self.maximum_deployed = max(self.maximum_deployed, self.book.cost)
            return

        self.reduce_count += 1
        matches, remaining = self.book.sell(activity.quantity)
        if remaining:
            self.unresolved = True
            self.gross_complete = self.net_complete = False
            self.warnings.add("OVERSELL_SHORT_UNSUPPORTED" if matches else "SELL_WITHOUT_OPEN_LONG")
            return
        for match in matches:
            gross, net = match.pnl(activity.price, unit_fee)
            if gross is None:
                self.gross_complete = False
            else:
                self.gross_realized += gross
            if net is None:
                self.net_complete = False
            else:
                self.net_realized += net


type _BookKey = tuple[VendorId, str, str, str]
type _Event = AccountTransaction | PositionBasisCheckpoint


def _unchanged(before: _Event, after: _Event) -> bool:
    if before is after:
        return True
    if before != after:
        return False
    # Equality of aware datetimes and Decimals alone loses the source offset and scale.
    if isinstance(before, AccountTransaction) and isinstance(after, AccountTransaction):
        return (
            before.occurred_at.isoformat() == after.occurred_at.isoformat()
            and str(before.quantity) == str(after.quantity)
            and str(before.price) == str(after.price)
            and str(before.fees) == str(after.fees)
        )
    return False  # Checkpoints on a calculator are fixed and checked by identity.


@dataclass(frozen=True, slots=True)
class _CyclePrefix:
    events: tuple[_Event, ...]
    groups: dict[_BookKey, _Cycle]
    predecessors: dict[_BookKey, str]
    closed: tuple[TradeCycle, ...]
    arithmetic: tuple[int, str]
    source: tuple[AccountTransaction, ...] | None
    through: datetime

    def matches(self, events: tuple[_Event, ...], arithmetic: tuple[int, str]) -> bool:
        return (
            self.arithmetic == arithmetic and len(self.events) <= len(events)
            and (self.events is events or all(
                _unchanged(a, b) for a, b in zip(self.events, events, strict=False)
            ))
        )


def _event_book(event: _Event) -> _BookKey:
    assert event.instrument_id is not None
    return event.provider, event.account_ref, event.instrument_id, event.currency


def _unchanged_books(before: tuple[_Event, ...], after: tuple[_Event, ...]) -> set[_BookKey]:
    """Reuse a book only after matching its entire ordered event stream."""
    old: dict[_BookKey, list[_Event]] = {}
    for event in before:
        old.setdefault(_event_book(event), []).append(event)
    positions: dict[_BookKey, int] = {}
    for event in after:
        key = _event_book(event)
        part = old.get(key)
        if part is None:
            continue
        index = positions.get(key, 0)
        if index == len(part) or not _unchanged(part[index], event):
            old.pop(key)
        else:
            positions[key] = index + 1
    return {k for k, values in old.items() if positions.get(k) == len(values)}


class TradeCycleCalculator:
    """Reconstruct long-only cycles without Provider access or durable mutation."""

    algorithm_version = "trade_cycle_v1"

    def __init__(
        self, checkpoints: tuple[PositionBasisCheckpoint, ...] = ()
    ) -> None:
        self._checkpoints = checkpoints
        self._prefix: _CyclePrefix | None = None

    def calculate(
        self,
        *,
        transactions: tuple[AccountTransaction, ...],
        as_of: datetime,
        coverage_status: AccountActivityCoverageStatus,
        start: datetime | None = None,
        limit: int | None = 200,
        coverage_warning_codes: tuple[str, ...] = (),
        incremental: bool = False,
    ) -> TradeCycleProjection:
        prefix = self._prefix if incremental else None
        # Only the same immutable tuple can skip event ordering. A newly visible
        # checkpoint or a future transaction always takes the complete path.
        same = (prefix is not None and prefix.source is transactions
                and prefix.through <= as_of and not self._checkpoints)
        source: tuple[AccountTransaction, ...] | None
        if same and prefix:
            events = prefix.events
            source = transactions
        else:
            visible = tuple(row for row in transactions if row.occurred_at <= as_of)
            scopes = {
                (row.provider, row.account_ref, row.instrument_id, row.currency)
                for row in visible if row.instrument_id is not None
            } if self._checkpoints else set()
            checkpoints = tuple(
                c for c in self._checkpoints if c.effective_at <= as_of
                and (c.provider, c.account_ref, c.instrument_id, c.currency) in scopes
            )
            trades = (row for row in visible if row.kind is AccountTransactionKind.TRADE)
            events = tuple(basis_events(trades, checkpoints))
            source = transactions if (isinstance(transactions, tuple) and
                len(visible) == len(transactions) <= 200_000) else None
        arithmetic = (getcontext().prec, getcontext().rounding)
        groups: dict[_BookKey, _Cycle] = {}
        last_cycle_ids: dict[_BookKey, str] = {}
        completed: list[TradeCycle] = []
        consumed = 0
        if prefix and prefix.matches(events, arithmetic):
            # Copy open books only when advanced. Published prefixes are never mutated,
            # even by concurrent reads of different cutoffs.
            consumed = len(prefix.events)
            groups = prefix.groups.copy()
            last_cycle_ids = prefix.predecessors.copy()
            completed.extend(prefix.closed)
        reusable: set[_BookKey] = set()
        if prefix and not consumed and prefix.arithmetic == arithmetic and prefix.events:
            reusable = _unchanged_books(prefix.events, events)
            groups = {k: book for k, book in prefix.groups.items() if k in reusable}
            last_cycle_ids = {k: ref for k, ref in prefix.predecessors.items() if k in reusable}
            completed.extend(c for c in prefix.closed if (
                c.provider, c.account_ref, c.instrument_id, c.currency
            ) in reusable)
        for event in events[consumed:]:
            assert event.instrument_id is not None
            key = (event.provider, event.account_ref, event.instrument_id, event.currency)
            if key in reusable:
                continue
            current = groups.get(key)
            if current is None:
                opening = (
                    event.checkpoint_id if isinstance(event, PositionBasisCheckpoint)
                    else event.provider_transaction_id
                )
                current = _Cycle(
                    cycle_id=self._cycle_id(*key, opening),
                    account_ref=event.account_ref,
                    provider=event.provider,
                    instrument_id=event.instrument_id,
                    currency=event.currency,
                    opened_at=None,
                    reentry_of_cycle_id=last_cycle_ids.get(key),
                )
                groups[key] = current
            elif prefix and current is prefix.groups.get(key):
                current = groups[key] = deepcopy(current)
            if isinstance(event, PositionBasisCheckpoint):
                current.rebase(event)
                continue
            current.record_trade(event)
            if not current.book.quantity:
                value = self._finish(current, closed_at=event.occurred_at, as_of=as_of)
                completed.append(value)
                last_cycle_ids[key] = value.cycle_id
                del groups[key]

        if incremental:
            self._prefix = (
                _CyclePrefix(
                    events, groups, last_cycle_ids, tuple(completed), arithmetic, source, as_of,
                )
                if len(events) <= 200_000 else None
            )
        warning_codes = set(coverage_warning_codes)
        for current in groups.values():
            if current.activity_ids:
                completed.append(self._finish(current, closed_at=None, as_of=as_of))
            else:
                # A verified opening balance alone is not a trade.
                warning_codes.update(current.warnings)
        if start is not None:
            completed = [
                item
                for item in completed
                if item.closed_at is None or item.closed_at >= start
            ]
        completed.sort(
            key=lambda item: (
                item.opened_at or item.closed_at or as_of,
                item.cycle_id,
            ),
            reverse=True,
        )
        if not completed:
            warning_codes.add("TRADE_CYCLE_INPUTS_UNAVAILABLE")
        if limit is not None and len(completed) > limit:
            warning_codes.add("TRADE_CYCLE_RESULTS_TRUNCATED")
            completed = completed[:limit]
        warning_codes.update(code for item in completed for code in item.warning_codes)
        status = (
            TradeCycleQuality.INCOMPLETE
            if coverage_status is AccountActivityCoverageStatus.INCOMPLETE
            or warning_codes
            or any(item.quality is TradeCycleQuality.INCOMPLETE for item in completed)
            else TradeCycleQuality.COMPLETE
        )
        return TradeCycleProjection(
            cycles=tuple(completed),
            status=status,
            coverage_status=coverage_status,
            warning_codes=tuple(sorted(warning_codes)),
            algorithm_version=self.algorithm_version,
        )

    @staticmethod
    def _cycle_id(
        provider: VendorId,
        account_ref: str,
        instrument_id: str,
        currency: str,
        opening_activity_id: str,
    ) -> str:
        digest = hashlib.sha256(
            (
                f"{provider.value}|{account_ref}|{instrument_id}|{currency}|"
                f"{opening_activity_id}"
            ).encode()
        ).hexdigest()[:24]
        return f"trade_cycle_{digest}"

    def _finish(
        self,
        current: _Cycle,
        *,
        closed_at: datetime | None,
        as_of: datetime,
    ) -> TradeCycle:
        status = (
            TradeCycleStatus.UNRESOLVED
            if current.unresolved
            else TradeCycleStatus.CLOSED
            if closed_at is not None
            else TradeCycleStatus.OPEN
        )
        quality = (
            TradeCycleQuality.INCOMPLETE
            if current.unresolved
            or current.warnings
            or not current.gross_complete
            or not current.net_complete
            or current.book.cost is None
            else TradeCycleQuality.COMPLETE
        )
        duration = (
            round(((closed_at or as_of) - current.opened_at).total_seconds())
            if current.opened_at is not None
            else None
        )
        deployed = current.book.cost
        current_average_cost = (
            deployed / current.book.quantity
            if status is TradeCycleStatus.OPEN
            and current.book.quantity > 0
            and deployed is not None
            else None
        )
        original_basis = not current.basis_checkpoint_ids
        # Every fee is realized at close, including the remainder of any per-unit allocation.
        net_realized = (
            current.gross_realized - current.total_fees
            if status is TradeCycleStatus.CLOSED else current.net_realized
        )
        return TradeCycle(
            cycle_id=current.cycle_id,
            account_ref=current.account_ref,
            provider=current.provider,
            instrument_id=current.instrument_id,
            currency=current.currency,
            activity_ids=tuple(current.activity_ids),
            opened_at=current.opened_at,
            closed_at=closed_at,
            status=status,
            classification=(
                TradeCycleClassification.CASH_MANAGEMENT
                if current.instrument_id == "etf:US:SGOV"
                else TradeCycleClassification.UNCLASSIFIED
            ),
            opening_count=current.opening_count,
            add_count=current.add_count,
            reduce_count=current.reduce_count,
            ending_quantity=current.book.quantity,
            current_average_cost=current_average_cost,
            gross_realized_pnl=(
                current.gross_realized if original_basis and current.gross_complete else None
            ),
            net_realized_pnl=(
                net_realized if original_basis and current.net_complete else None
            ),
            maximum_deployed_capital=(
                current.maximum_deployed if original_basis and deployed is not None else None
            ),
            holding_duration_seconds=duration,
            reentry_of_cycle_id=current.reentry_of_cycle_id,
            quality=quality,
            warning_codes=tuple(sorted(current.warnings)),
            algorithm_version=self.algorithm_version,
            basis_checkpoint_ids=tuple(dict.fromkeys(current.basis_checkpoint_ids)),
        )


__all__ = ["TradeCycleCalculator"]
