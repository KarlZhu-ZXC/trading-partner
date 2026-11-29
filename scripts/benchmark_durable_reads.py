"""Compare durable read paths using disposable synthetic SQLite databases only.

Never loads owner settings/data, refreshes providers, or invokes a model.
Run: uv run python scripts/benchmark_durable_reads.py --output /tmp/durable-reads.json
"""

from __future__ import annotations

import argparse
import asyncio
import json
import platform
import tempfile
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from benchmark_review_queries import measure, seed
from sqlalchemy import create_engine, insert, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from application.services.research_state_query_service import ResearchStateQueryService
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.orm import AccountTransactionRow
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.clock import SystemClock
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.shared.durable_reads import run_sync_read

AT = datetime(2026, 10, 1, tzinfo=UTC)


def ledger(engine: Engine, repeats: int) -> dict[str, Any]:
    count, limit = 20_000, 10
    AccountTransactionRow.__table__.create(engine)
    with engine.begin() as connection:
        for first in range(0, count, 500):
            connection.execute(insert(AccountTransactionRow), [{
                "provider": "schwab", "account_ref": f"synthetic_{index % 3}",
                "provider_transaction_id": f"synthetic_{index:08d}",
                "instrument_id": "equity:US:SYNM", "kind": "trade", "side": "buy",
                "quantity": "1", "price": "100", "fees": "0", "currency": "USD",
                "occurred_at": (AT - timedelta(microseconds=index % 1000)).isoformat(),
                "source_type": "SYNTHETIC", "mapping_version": "synthetic_v1",
            } for index in range(first, first + 500)])
    repository = SqlAlchemyAccountTransactionRepository(engine)

    def baseline() -> object:
        with Session(engine) as session:
            values = [
                repository._hydrate(row) for row in session.scalars(select(AccountTransactionRow))
            ]
        values = [item for item in values if item.occurred_at <= AT]
        values.sort(key=lambda item: item.provider_transaction_id)
        values.sort(key=lambda item: item.occurred_at, reverse=True)
        return tuple(values[:limit])

    def current() -> object:
        return repository.list(providers=(), start=None, end=AT, limit=limit)

    assert baseline() == current(), "Ledger facts/order must match before timing"
    return {
        "rows": count, "limit": limit, "results_equal": True,
        "baseline": measure(engine, baseline, repeats),
        "current": measure(engine, current, repeats),
    }


def research(engine: Engine, repeats: int) -> dict[str, Any]:
    count = 100
    seed(engine, count)
    clock, ids, redactor = SystemClock(), Uuid7IdGenerator(), DefaultSecretRedactor()

    def uow() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    service = ResearchStateQueryService(uow, clock, ids, redactor)

    def state(subject_id: str) -> dict[str, Any]:
        result = service.get_state(subject_id, include_archived_theses=True, include_watchlist=True)
        assert result.ok and result.data is not None
        return result.data.model_dump(mode="json")

    def baseline() -> dict[str, Any]:
        with uow() as transaction:
            subjects = transaction.subjects.list(include_archived=True, limit=200)
        return {row.subject_id: state(row.subject_id) for row in subjects}

    def current() -> dict[str, Any]:
        result = service.browse_library()
        assert result.ok and result.data is not None
        return {
            "library": result.data.model_dump(mode="json"),
            "selected": state(result.data.subjects[0].subject.subject_id),
        }

    old, new = baseline(), current()
    assert set(old) == {row["subject"]["subject_id"] for row in new["library"]["subjects"]}
    selected_id = new["library"]["subjects"][0]["subject"]["subject_id"]
    assert old[selected_id] == new["selected"], "Selected actionable state must stay complete"
    return {
        "subjects": count, "full_states_before": count, "full_states_after": 1,
        "subject_inventory_equal": True, "selected_state_equal": True,
        "baseline": measure(engine, baseline, repeats),
        "current": measure(engine, current, repeats),
        "baseline_json_bytes": len(json.dumps(old).encode()),
        "current_json_bytes": len(json.dumps(new).encode()),
    }


async def loop_probe(background: bool, repeats: int) -> list[float]:
    samples = []
    for _ in range(repeats):
        async def read() -> None:
            if background:
                await run_sync_read(time.sleep, 0.08)
            else:
                time.sleep(0.08)

        task = asyncio.create_task(read())
        started = time.perf_counter()
        await asyncio.sleep(0.01)
        samples.append((time.perf_counter() - started) * 1000)
        await task
    return samples


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    if not 3 <= args.repeats <= 30:
        parser.error("repeats must be 3..30")
    with tempfile.TemporaryDirectory(prefix="tp-durable-benchmark-") as directory:
        engines = [
            create_engine(f"sqlite:///{directory}/{name}.db") for name in ("ledger", "research")
        ]
        try:
            result = {
                "schema": "durable-read-benchmark-v1",
                "environment": {
                    "python": platform.python_version(), "platform": platform.platform(),
                },
                "boundary": "warm synthetic SQLite; Python allocations, not RSS or browser latency",
                "ledger": ledger(engines[0], args.repeats),
                "research_first_load": research(engines[1], args.repeats),
                "ten_ms_timer_during_eighty_ms_read": {
                    "baseline_ms": asyncio.run(loop_probe(False, args.repeats)),
                    "current_ms": asyncio.run(loop_probe(True, args.repeats)),
                },
            }
        finally:
            for engine in engines:
                engine.dispose()
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
