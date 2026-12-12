"""Bounded in-process reuse for exact, committed activity histories."""

from dataclasses import dataclass
from datetime import datetime

from application.ports.account_transaction_repository import AccountTransactionRepository
from domain.portfolio.activity_review import Operation, project_operations
from domain.portfolio.models import AccountTransaction, TradeCycle

_MAX_ROWS = 200_000
type Rows = tuple[AccountTransaction, ...]


@dataclass(frozen=True, slots=True)
class _Read:
    generation: tuple[object, ...]
    through: datetime
    rows: Rows


@dataclass(frozen=True, slots=True)
class _Path:
    rows: Rows
    cycles: tuple[TradeCycle, ...]
    invalidated: frozenset[str]
    operations: tuple[Operation, ...]


class ActivityHistory:
    """Reuse committed rows, never persisted prices, coverage judgments or annotations."""

    def __init__(self, ledger: AccountTransactionRepository):
        self._ledger = ledger
        self._read: _Read | None = None
        self._path: _Path | None = None

    def rows(self, through: datetime) -> Rows:
        previous = self._read
        generation = self._ledger.activity_generation()
        if previous and previous.generation == generation and through >= previous.through:
            if through == previous.through:
                return previous.rows
            # A clock tick can reveal a previously future-dated row even without a write.
            extra = self._ledger.list(
                providers=(), start=previous.through, end=through, limit=None,
            )
            if self._ledger.activity_generation() == generation:
                prefix = tuple(r for r in extra if r.occurred_at > previous.through)
                result = prefix + previous.rows if prefix else previous.rows
                self._read = (
                    _Read(previous.generation, through, result)
                    if len(result) <= _MAX_ROWS else None
                )
                return result
        # A write may be a backfill, fee correction or deletion. Never assume append order.
        rows = self._ledger.list(providers=(), start=None, end=through, limit=None)
        if (
            generation and len(rows) <= _MAX_ROWS
            and generation == self._ledger.activity_generation()
        ):
            self._read = _Read(generation, through, rows)
        else:
            self._read = None
        return rows

    def operations(
        self, rows: Rows, cycles: tuple[TradeCycle, ...], invalidated: set[str],
    ) -> list[Operation]:
        path = self._path
        if (
            path and path.rows is rows and path.cycles == cycles
            and path.invalidated == invalidated
        ):
            return list(path.operations)
        operations = project_operations(rows, cycles, invalidated=invalidated)
        self._path = (
            _Path(rows, cycles, frozenset(invalidated), tuple(operations))
            if len(rows) <= _MAX_ROWS else None
        )
        return operations
