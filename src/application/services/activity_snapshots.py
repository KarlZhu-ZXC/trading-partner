"""Adjacent saved valuations. A change between two samples is never a fill attribution."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from functools import lru_cache
from typing import Any

from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.services.account_cash_flow_coverage import sum_ledger_amounts
from domain.common.enums import VendorId
from domain.portfolio.activity_review import Operation
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import positions_complete, reported_positions_complete

_WINDOW = timedelta(hours=24)


def _number(number: Decimal | None) -> str | None:
    return str(number) if number is not None else None


class _Valuation:
    """One indexed book per selected snapshot for the lifetime of a single review."""

    def __init__(self, snapshot: AccountSnapshot) -> None:
        self.snapshot = snapshot
        self.positions = {p.instrument_id: p for p in snapshot.positions}
        self.values: dict[str, Decimal] = {}
        self.complete = positions_complete(snapshot)
        for position in snapshot.positions:
            reported = position.reported_value_at(snapshot.account_as_of)
            if reported is None or position.currency != snapshot.base_currency:
                continue
            amount = reported.copy_abs()
            if position.side is AccountPositionSide.SHORT:
                amount = amount.copy_negate()
            self.values[position.instrument_id] = amount
        self.gross = sum_ledger_amounts([v.copy_abs() for v in self.values.values()])
        self.net = sum_ledger_amounts(list(self.values.values()))

    def covers(self, instrument: str) -> bool:
        return self.complete and (
            instrument in self.positions or reported_positions_complete(self.snapshot, instrument)
        )


def _sample(book: _Valuation, instrument: str, currency: str) -> dict[str, Any]:
    snapshot = book.snapshot
    nav = snapshot.native_net_assets
    position = book.positions.get(instrument)
    quantity = value = None
    if position and position.currency == currency:
        quantity = position.quantity
        if position.side is AccountPositionSide.SHORT:
            quantity = quantity.copy_negate()
        value = book.values.get(instrument)
    elif position is None and book.covers(instrument):
        quantity = value = Decimal(0)
    return {
        "snapshot_id": snapshot.snapshot_id,
        "at": snapshot.account_as_of.isoformat(),
        "fetched_at": snapshot.fetched_at.isoformat(),
        "currency": snapshot.base_currency,
        "cash": _number(snapshot.native_book_cash),
        "quantity": _number(quantity),
        "weight_pct": _number(value * 100 / nav) if nav and nav > 0 and value is not None else None,
        "warnings": snapshot.warning_codes,
        "fetch_time_basis": snapshot.valuation_uses_fetch_time,
    }


def _portfolio(books: tuple[_Valuation, ...], instrument: str) -> dict[str, Any] | None:
    samples = [book.snapshot for book in books]
    if not samples or len({(s.base_currency, s.environment) for s in samples}) != 1:
        return None
    assets = []
    for book in books:
        balance = book.snapshot.native_net_assets
        if (
            not book.covers(instrument) or len(book.values) != len(book.positions)
            or balance is None or balance <= 0
        ):
            return None
        assets.append(balance)
    nav = sum_ledger_amounts(assets)
    concentration = sum_ledger_amounts([
        b.values[instrument].copy_abs() for b in books if instrument in b.values
    ])
    gross = sum_ledger_amounts([b.gross for b in books])
    net = sum_ledger_amounts([b.net for b in books])
    return {
        "count": len(samples),
        "base": samples[0].base_currency,
        "oldest": min(s.account_as_of for s in samples).isoformat(),
        "latest": max(s.account_as_of for s in samples).isoformat(),
        "weight_pct": str(concentration * 100 / nav),
        "gross_pct": str(gross * 100 / nav),
        "net_pct": str(net * 100 / nav),
        "snapshot_ids": [s.snapshot_id for s in samples],
    }


def _pair(
    samples: list[AccountSnapshot],
    first: datetime,
    last: datetime,
) -> tuple[AccountSnapshot, AccountSnapshot] | None:
    left = bisect_left(samples, first, key=lambda s: s.account_as_of)
    right = bisect_right(samples, last, key=lambda s: s.account_as_of)
    if not left or right >= len(samples):
        return None
    before, after = samples[left - 1], samples[right]
    if (
        before.fetched_at >= first
        or before.environment != after.environment
        or first - before.account_as_of > _WINDOW
        or after.account_as_of - last > _WINDOW
        or before.base_currency != after.base_currency
        or (left > 1 and samples[left - 2].account_as_of == before.account_as_of)
        or (right + 1 < len(samples) and samples[right + 1].account_as_of == after.account_as_of)
    ):
        return None
    return before, after


def compare_snapshots(
    repository: AccountSnapshotRepository,
    operations: list[Operation],
    actions: list[dict[str, Any]],
    start: datetime,
    end: datetime,
    keys: set[tuple[VendorId, str]],
    *, include_portfolio: bool = True,
) -> None:
    if not keys or not operations:
        return
    accounts = tuple(sorted(keys))
    snapshots = repository.list_account_histories(
        account_keys=accounts,
        start=start - _WINDOW,
        end=end,
    )
    by_account = defaultdict(list)
    for sample in snapshots:
        if sample.fetched_at <= end and sample.account_as_of <= end:
            by_account[sample.provider, sample.account_ref].append(sample)
    for samples in by_account.values():
        samples.sort(key=lambda s: (s.account_as_of, s.fetched_at, s.snapshot_id))

    books: dict[str, _Valuation] = {}
    # Never carry account data across reviews. Cache missing results as well as known ones.
    portfolio = lru_cache(maxsize=512)(_portfolio)

    def book(sample: AccountSnapshot) -> _Valuation:
        if sample.snapshot_id not in books:
            books[sample.snapshot_id] = _Valuation(sample)
        return books[sample.snapshot_id]

    for op, action in zip(operations, actions, strict=True):
        first, last = op.fills[0], op.fills[-1]
        owner = first.provider, first.account_ref
        if not first.instrument_id or owner not in keys:
            continue
        own = _pair(by_account[owner], first.occurred_at, last.occurred_at)
        if not own:
            continue
        before, after = own
        action["comparison"] = {
            "before": _sample(book(before), first.instrument_id, first.currency),
            "after": _sample(book(after), first.instrument_id, first.currency),
        }
        if not include_portfolio:
            continue
        pairs = [
            own if key == owner else _pair(by_account[key], first.occurred_at, last.occurred_at)
            for key in accounts
        ]
        if all(pairs):
            earlier = portfolio(tuple(book(p[0]) for p in pairs if p), first.instrument_id)
            later = portfolio(tuple(book(p[1]) for p in pairs if p), first.instrument_id)
            if earlier and later:
                action["portfolio_change"] = {"before": earlier, "after": later}
