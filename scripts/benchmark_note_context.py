#!/usr/bin/env python3
"""Compare note-ledger access paths on disposable all-related and mixed ledgers.

No owner configuration, providers, models or private account data are loaded.
Complete repository tuples and first/continuation context responses must match
before timing. The legacy streaming reference isolates the Instrument index/range
change; the materialized reference retains the earlier allocation comparison.
"""

from __future__ import annotations

import argparse
import json
import statistics
import tempfile
import time
import tracemalloc
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from heapq import nlargest
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, event, false, insert, or_, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from application.services.note_portfolio_context import NotePortfolioContext
from domain.portfolio.models import AccountTransaction
from domain.portfolio.note_instruments import option_symbol_context
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.orm import (
    AccountActivityCoverageReceiptRow,
    AccountTransactionRow,
)

INSTRUMENT = "equity:US:SYNM"
AS_OF = datetime(2026, 10, 1, tzinfo=UTC)
LIMIT = 1001


def _legacy_statement(instrument_id: str, related_ids=(), excluded_ids=(), symbol_options=True):
    statement = select(AccountTransactionRow.__table__).where(or_(
        AccountTransactionRow.instrument_id == instrument_id,
        AccountTransactionRow.instrument_id.in_(related_ids),
        AccountTransactionRow.instrument_id.startswith(
            f"option:US:{instrument_id.split(':', 2)[-1]}", autoescape=True
        ) if symbol_options else false(),
    ))
    if excluded_ids:
        statement = statement.where(AccountTransactionRow.instrument_id.not_in(excluded_ids))
    return statement


class StreamingReference(SqlAlchemyAccountTransactionRepository):
    """The previous Core streaming read with its case-insensitive LIKE candidate scan."""

    def list_for_note(
        self, instrument_id: str, *, end: datetime, limit: int,
        related_instrument_ids: tuple[str, ...] = (),
        excluded_instrument_ids: tuple[str, ...] = (), include_symbol_options: bool = True,
    ) -> tuple[AccountTransaction, ...]:
        statement = _legacy_statement(
            instrument_id, related_instrument_ids, excluded_instrument_ids, include_symbol_options
        )
        related_ids = frozenset(related_instrument_ids)

        @lru_cache(maxsize=256)
        def related(identity: str) -> bool:
            return (
                identity == instrument_id or identity in related_ids
                or (include_symbol_options
                    and option_symbol_context(identity, instrument_id) is not None)
            )

        with Session(self._engine) as session:
            rows = session.execute(statement.execution_options(yield_per=128)).mappings()
            values = (
                self._hydrate(row) for row in rows
                if related(row["instrument_id"] or "")
            )
            return tuple(nlargest(
                limit, (row for row in values if row.occurred_at <= end),
                key=lambda row: (
                    row.occurred_at, row.provider.value,
                    row.account_ref, row.provider_transaction_id,
                ),
            ))


class EmptySnapshots:
    def latest_accounts(self):
        return ()


def reference(repository: SqlAlchemyAccountTransactionRepository, engine: Engine, limit: int):
    statement = select(AccountTransactionRow).where(_legacy_statement(INSTRUMENT).whereclause)
    with Session(engine) as session:
        values = [repository._hydrate(row) for row in session.scalars(statement)]
    values = [
        row for row in values
        if row.occurred_at <= AS_OF and (
            row.instrument_id == INSTRUMENT
            or option_symbol_context(row.instrument_id or "", INSTRUMENT)
        )
    ]
    values.sort(key=lambda row: (
        row.occurred_at, row.provider.value, row.account_ref, row.provider_transaction_id
    ), reverse=True)
    return tuple(values[:limit])


def measure(read: Callable[[], Any], repeats: int) -> dict:
    read()  # Warm SQLite/mapper; timings are not cold-start measurements.
    samples = []
    for _ in range(repeats):
        start = time.perf_counter()
        read()
        samples.append(time.perf_counter() - start)
    tracemalloc.start()
    read()
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return {
        "seconds": samples,
        "median_seconds": statistics.median(samples),
        "python_peak_bytes": peak,
    }


def _query_evidence(engine: Engine, read: Callable[[], Any]) -> dict:
    captured = []

    def capture(connection, cursor, statement, parameters, context, many):
        captured.append((statement, parameters))

    event.listen(engine, "before_cursor_execute", capture)
    try:
        read()
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    statement, parameters = captured[0]
    with engine.connect() as connection:
        plan = [row[3] for row in connection.exec_driver_sql(
            "EXPLAIN QUERY PLAN " + statement, parameters
        )]
        count = connection.exec_driver_sql(
            "SELECT count(*) FROM (" + statement + ")", parameters
        ).scalar_one()
    return {"sql_candidate_rows": count, "query_plan": plan}


def _seed(engine: Engine, rows: int, scenario: str) -> int:
    related_count = 0
    with engine.begin() as connection:
        for first in range(0, rows, 500):
            batch = []
            for index in range(first, min(first + 500, rows)):
                identity = INSTRUMENT if index % 3 else "option:US:SYNM261218C00120000"
                if scenario == "mixed" and index % 100:
                    identity = (
                        "option:US:SYNMORE261218C00120000" if index % 97 == 0
                        else None if index % 7 == 0 else f"equity:US:OTHER{index % 31}"
                    )
                if identity == INSTRUMENT or option_symbol_context(identity or "", INSTRUMENT):
                    related_count += 1
                instant = AS_OF - timedelta(seconds=index % 1000)
                batch.append({
                    "provider": "schwab", "account_ref": f"synthetic_{index % 3}",
                    "provider_transaction_id": f"synthetic_{index:08d}",
                    "instrument_id": identity, "kind": "trade", "side": "buy",
                    "quantity": "1", "price": "100", "fees": None, "currency": "USD",
                    "occurred_at": instant.isoformat(), "cash_amount": None,
                    "source_type": "SYNTHETIC", "mapping_version": "synthetic_v1",
                })
            connection.execute(insert(AccountTransactionRow), batch)
    return related_count


def _scenario(directory: str, rows: int, repeats: int, scenario: str) -> dict:
    engine = create_engine(f"sqlite:///{directory}/{scenario}.sqlite3")
    try:
        AccountTransactionRow.__table__.create(engine)
        AccountActivityCoverageReceiptRow.__table__.create(engine)
        related_count = _seed(engine, rows, scenario)
        baseline = StreamingReference(engine)
        current = SqlAlchemyAccountTransactionRepository(engine)

        def old_read():
            return reference(baseline, engine, LIMIT)

        def baseline_read():
            return baseline.list_for_note(INSTRUMENT, end=AS_OF, limit=LIMIT)

        def current_read():
            return current.list_for_note(INSTRUMENT, end=AS_OF, limit=LIMIT)

        expected = old_read()
        assert expected == baseline_read() == current_read(), "Complete repository tuple changed"
        baseline_context = NotePortfolioContext(EmptySnapshots(), baseline)
        current_context = NotePortfolioContext(EmptySnapshots(), current)

        def baseline_first():
            return baseline_context.get(INSTRUMENT, now=AS_OF)

        def current_first():
            return current_context.get(INSTRUMENT, now=AS_OF)

        first = baseline_first()
        assert first == current_first(), "Complete first-page response changed"
        pages = {"first": {
            "response_equal": True, "returned_count": first["returned_count"],
            "streaming_reference": measure(baseline_first, repeats),
            "current": measure(current_first, repeats),
        }}
        cursor = first["next_cursor"]
        if cursor:
            def baseline_next():
                return baseline_context.get(INSTRUMENT, now=AS_OF, cursor=cursor)

            def current_next():
                return current_context.get(INSTRUMENT, now=AS_OF, cursor=cursor)

            following = baseline_next()
            assert following == current_next(), "Complete continuation response/cursor changed"
            pages["next"] = {
                "response_equal": True, "returned_count": following["returned_count"],
                "streaming_reference": measure(baseline_next, repeats),
                "current": measure(current_next, repeats),
            }
        else:
            pages["next"] = {"available": False, "reason": "fixture_has_one_page"}
        return {
            "total_rows": rows, "related_rows": related_count, "limit": LIMIT,
            "returned_rows": len(expected), "complete_tuple_equal": True,
            "materialized_reference": measure(old_read, repeats),
            "streaming_reference": {
                **measure(baseline_read, repeats), **_query_evidence(engine, baseline_read),
            },
            "current": {**measure(current_read, repeats), **_query_evidence(engine, current_read)},
            "context_pages": pages,
        }
    finally:
        engine.dispose()


def run(rows: int, repeats: int) -> dict:
    with tempfile.TemporaryDirectory(prefix="tp-note-benchmark-") as directory:
        return {
            "schema": "note-ledger-benchmark-v2",
            "scenarios": {
                scenario: _scenario(directory, rows, repeats, scenario)
                for scenario in ("all_related", "mixed")
            },
            "boundary": (
                "warm isolated SQLite repository/context reads; Python allocation peak, not RSS; "
                "synthetic mixed ledger has 1% related facts plus similar-root SQL candidates; "
                "all related candidates are validated on every page, including continuation"
            ),
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=int, default=20000)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.rows <= 100000 or not 1 <= args.repeats <= 10:
        parser.error("rows must be 1..100000 and repeats 1..10")
    result = run(args.rows, args.repeats)
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))
