"""Measure synthetic archive and monitor reads, including result serialization."""

import argparse
import hashlib
import json
import math
import sqlite3
import statistics
import tempfile
import time
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.encoders import jsonable_encoder
from sqlalchemy import create_engine, insert

from application.dto.monitoring import MonitorDashboardInput, MonitorRuleInput
from application.services.monitor_service import MonitorService
from application.services.note_desk_service import NoteDeskService
from domain.monitoring.enums import MonitorCadence, MonitorStatus
from domain.monitoring.models import MonitorDefinition
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.monitor_repository import SqlAlchemyMonitorRepository
from infrastructure.persistence.orm import (
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
    MonitorRunRow,
)
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.persistence.workspace_search import SqlAlchemyWorkspaceSearch
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor

NOW = datetime(2026, 1, 1, tzinfo=UTC)


class Clock:
    def now(self) -> datetime:
        return NOW


def measure(size: int, repeats: int, directory: Path) -> dict:
    stats = dict(selects=0, returned_rows=0, vm_thousands=0)

    class Cursor(sqlite3.Cursor):
        def execute(self, statement, parameters=()):
            if statement.lstrip().upper().startswith("SELECT"):
                stats["selects"] += 1
            return super().execute(statement, parameters)

        def fetchall(self):
            result = super().fetchall()
            stats["returned_rows"] += len(result)
            return result

        def fetchmany(self, size=1):
            result = super().fetchmany(size)
            stats["returned_rows"] += len(result)
            return result

        def fetchone(self):
            result = super().fetchone()
            stats["returned_rows"] += int(result is not None)
            return result

    class Connection(sqlite3.Connection):
        def cursor(self, factory=Cursor):
            return super().cursor(factory)

    def connect():
        connection = sqlite3.connect(directory / f"scale-{size}.db", factory=Connection)

        def tick():
            stats["vm_thousands"] += 1
            return 0

        connection.set_progress_handler(tick, 1000)
        return connection

    engine = create_engine("sqlite://", creator=connect)
    clock, ids, redactor = Clock(), Uuid7IdGenerator(), DefaultSecretRedactor()

    def uow():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    repo = SqlAlchemyExternalNoteRepository(engine)
    monitor = SqlAlchemyMonitorRepository(engine)
    try:
        Base.metadata.create_all(engine)
        rule = MonitorRuleInput(
            rule_code="floor",
            description="Synthetic floor",
            rule_type="PRICE_BELOW",
            instrument_id="equity:US:SYNM",
            price_threshold=10,
        ).to_domain()
        template = MonitorDefinition(
            monitor_id="monitor-0",
            version=1,
            name="Synthetic",
            subject_id=None,
            primary_instrument_id="equity:US:SYNM",
            cadence=MonitorCadence.ON_DEMAND,
            status=MonitorStatus.ACTIVE,
            rules=(rule,),
            confirmed_by="user",
            idempotency_key="key-0",
            created_at=NOW - timedelta(days=2000),
        )
        for i in range(12):
            monitor.create(replace(template, monitor_id=f"monitor-{i}", idempotency_key=f"key-{i}"))
        with engine.begin() as conn:
            for start in range(0, size, 1000):
                identities, revisions, runs = [], [], []
                for i in range(start, min(size, start + 1000)):
                    at = (NOW - timedelta(hours=i)).isoformat()
                    key, title = f"note-{i}", f"Synthetic {i:05d} 合成笔记"
                    identities.append(
                        dict(
                            note_id=key,
                            source="MOOMOO_NOTE",
                            external_id=key,
                            primary_instrument_id="equity:US:SYNM" if i % 10 == 0 else None,
                            title=title,
                            created_at=at,
                            last_seen_at=at,
                        )
                    )
                    revisions.append(
                        dict(
                            note_id=key,
                            version=1,
                            note_revision_id=f"rev-{i}",
                            content_sha256="a" * 64,
                            source_revision_key="1",
                            title=title,
                            summary="Synthetic",
                            coverage="SUMMARY_ONLY",
                            observed_at=at,
                            visibility="PRIVATE",
                            related_stock_ids_json=(),
                            related_codes_json=("US.SYNM",) if i % 10 == 0 else (),
                            blocks_json="[]",
                        )
                    )
                    stamp = (NOW - timedelta(hours=i)).isoformat()
                    selected = (f"monitor-{i % 12}",)
                    runs.append(
                        dict(
                            run_id=f"r-{i}",
                            requested_monitor_ids=selected,
                            selected_monitor_ids=selected,
                            as_of=stamp,
                            started_at=stamp,
                            completed_at=stamp,
                            status="SUCCEEDED",
                            monitors_evaluated=1,
                            rules_evaluated=0,
                            events_created=0,
                            warning_codes=(),
                            error_codes=(),
                            observation_history_complete=False,
                        )
                    )
                conn.execute(insert(ExternalNoteIdentityRow), identities)
                conn.execute(insert(ExternalNoteRevisionRow), revisions)
                conn.execute(insert(MonitorRunRow), runs)
        desk = NoteDeskService(repo, uow, clock, redactor)
        service = MonitorService(monitor, uow, clock, ids)
        workspace = SqlAlchemyWorkspaceSearch(engine)

        def search(term: str, take: int):
            return workspace.find("note", term, None, NOW, take)

        cases = {
            "global_chinese": lambda: search("合成笔记", 9),
            "global_rare": lambda: search(f"Synthetic {size - 2:05d}", 9),
            "global_symbol": lambda: search("SYNM", 9),
            "global_frequent": lambda: search("Synthetic", 9),
            "global_deep": lambda: search("Synthetic", 409),
            "first": lambda: desk.browse(),
            "deep": lambda: desk.browse(offset=size - 30),
            "search": lambda: desk.browse(query=f"Synthetic {size - 2:05d}"),
            "history": lambda: desk.history("rev-0"),
            "dashboard": lambda: service.dashboard(MonitorDashboardInput()),
        }
        report = {}
        for name, call in cases.items():
            timings = []
            baseline = None
            for _ in range(repeats + 1):
                stats.update(selects=0, returned_rows=0, vm_thousands=0)
                start_ns = time.perf_counter_ns()
                result = json.dumps(jsonable_encoder(call()), sort_keys=True).encode()
                timings.append((time.perf_counter_ns() - start_ns) / 1e6)
                if name == "history" and len(json.loads(result)["items"]) != 20:
                    raise ValueError("Expected a full page from the multi-year instrument timeline")
                digest = hashlib.sha256(result).hexdigest()
                if baseline is not None and digest != baseline:
                    raise ValueError(f"Unstable result for {name}")
                baseline = digest
            ordered = sorted(timings[1:])
            report[name] = dict(
                **stats,
                bytes=len(result),
                sha256=digest,
                first_sample_ms=round(timings[0], 2),
                p50_ms=round(statistics.median(ordered), 2),
                p95_ms=round(ordered[math.ceil(0.95 * repeats) - 1], 2),
            )
        return report
    finally:
        engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=20, choices=range(3, 101))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="archive-scale-") as staging:
        report = {size: measure(size, args.repeats, Path(staging)) for size in (500, 5000, 50000)}
    args.output.write_text(json.dumps(report, indent=2) + "\n")
