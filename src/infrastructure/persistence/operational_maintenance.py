"""SQLite-aware local maintenance without exposing credentials or payloads."""

from __future__ import annotations

import os
import re
import stat
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection, Engine, make_url

from application.dto.maintenance import (
    BackupInventoryDTO,
    CachePruneReceiptDTO,
    DatabaseBackupReceiptDTO,
    MaintenanceStatusDTO,
    RetentionRuleDTO,
    TableCountDTO,
)
from application.ports.clock import Clock
from domain.common.errors import DataContractError
from infrastructure.persistence.sqlite_backup import SQLiteBackupService

_SAFE_TABLE = re.compile(r"^[a-z][a-z0-9_]*$")
_RETENTION_RULES = (
    RetentionRuleDTO(area="provider_cache", policy="expired_then_prunable", days=30),
    RetentionRuleDTO(area="reddit_sample_cache", policy="expired_then_prunable", days=30),
    RetentionRuleDTO(area="monitor_runs", policy="keep_forever"),
    RetentionRuleDTO(area="monitor_events", policy="keep_forever"),
    RetentionRuleDTO(area="research_memory", policy="keep_forever"),
    RetentionRuleDTO(area="database_backups", policy="operator_managed_or_opt_in_scheduled_gfs"),
)


class SqliteOperationalMaintenance:
    def __init__(
        self,
        *,
        engine: Engine,
        database_url: str,
        backup_root: Path,
        clock: Clock,
    ) -> None:
        self._engine = engine
        self._database_url = database_url
        self._database_path = self._sqlite_path(database_url)
        self._backup_root = backup_root.resolve()
        self._clock = clock

    def status(self, *, include_backups: bool = True) -> MaintenanceStatusDTO:
        now = self._clock.now()
        tables = tuple(sorted(inspect(self._engine).get_table_names()))
        counts: list[TableCountDTO] = []
        with self._engine.connect() as connection:
            sqlite_journal_mode = str(
                connection.exec_driver_sql("PRAGMA journal_mode").scalar_one()
            ).lower()
            synchronous_code = int(
                connection.exec_driver_sql("PRAGMA synchronous").scalar_one()
            )
            sqlite_synchronous = {0: "OFF", 1: "NORMAL", 2: "FULL", 3: "EXTRA"}.get(
                synchronous_code,
                f"UNKNOWN_{synchronous_code}",
            )
            sqlite_busy_timeout_ms = int(
                connection.exec_driver_sql("PRAGMA busy_timeout").scalar_one()
            )
            sqlite_wal_autocheckpoint_pages = int(
                connection.exec_driver_sql("PRAGMA wal_autocheckpoint").scalar_one()
            )
            checkpoint = tuple(
                int(value)
                for value in connection.exec_driver_sql(
                    "PRAGMA wal_checkpoint(PASSIVE)"
                ).one()
            )
            for table in tables:
                if not _SAFE_TABLE.fullmatch(table):
                    continue
                value = connection.execute(text(f'SELECT COUNT(*) FROM "{table}"')).scalar_one()
                counts.append(TableCountDTO(table=table, rows=int(value)))
            cache_total = self._count_where(connection, "provider_cache", None)
            cache_expired = self._count_where(
                connection,
                "provider_cache",
                ("expires_at < :cutoff", {"cutoff": now.isoformat()}),
            )
        inventory = self.backup_inventory() if include_backups else None
        scheduler_plist = (
            Path.home() / "Library" / "LaunchAgents" / "com.trading-partner.monitor-hourly.plist"
        )
        scheduler_loaded, scheduler_last_exit = self._scheduler_status()
        return MaintenanceStatusDTO(
            generated_at=now,
            database_filename=self._database_path.name,
            database_bytes=(
                self._database_path.stat().st_size if self._database_path.exists() else 0
            ),
            table_counts=tuple(counts),
            provider_cache_total=cache_total,
            provider_cache_expired=cache_expired,
            backup_files=inventory.backup_files if inventory else None,
            latest_backup_at=inventory.latest_backup_at if inventory else None,
            retention_rules=_RETENTION_RULES,
            monitor_scheduler_plist_present=scheduler_plist.is_file(),
            monitor_scheduler_loaded=scheduler_loaded,
            monitor_scheduler_last_exit_code=scheduler_last_exit,
            sqlite_journal_mode=sqlite_journal_mode,
            sqlite_synchronous=sqlite_synchronous,
            sqlite_busy_timeout_ms=sqlite_busy_timeout_ms,
            sqlite_wal_autocheckpoint_pages=sqlite_wal_autocheckpoint_pages,
            sqlite_wal_busy=checkpoint[0],
            sqlite_wal_log_frames=checkpoint[1],
            sqlite_wal_checkpointed_frames=checkpoint[2],
        )

    def backup(self) -> DatabaseBackupReceiptDTO:
        now = self._clock.now().astimezone(UTC)
        self._backup_root.mkdir(parents=True, exist_ok=True)
        destination = self._backup_root / now.strftime("trading-partner-%Y%m%dT%H%M%S%fZ.db")
        receipt = SQLiteBackupService().backup(self._database_url, destination)
        return DatabaseBackupReceiptDTO(
            created_at=now,
            filename=destination.name,
            bytes=destination.stat().st_size,
            alembic_revision=receipt.alembic_revision,
            schema_versions=receipt.schema_versions,
        )

    def prune_expired_cache(self, *, retention_days: int, dry_run: bool) -> CachePruneReceiptDTO:
        if not 1 <= retention_days <= 3650:
            raise DataContractError("retention_days must be in [1,3650]")
        now = self._clock.now()
        cutoff = now - timedelta(days=retention_days)
        clause = ("expires_at < :cutoff", {"cutoff": cutoff.isoformat()})
        with self._engine.begin() as connection:
            provider_rows = self._count_where(connection, "provider_cache", clause)
            reddit_rows = self._count_where(connection, "reddit_sample_cache", clause)
            if not dry_run:
                connection.execute(
                    text("DELETE FROM provider_cache WHERE expires_at < :cutoff"),
                    clause[1],
                )
                connection.execute(
                    text("DELETE FROM reddit_sample_cache WHERE expires_at < :cutoff"),
                    clause[1],
                )
        return CachePruneReceiptDTO(
            checked_at=now,
            cutoff=cutoff,
            dry_run=dry_run,
            provider_cache_rows=provider_rows,
            reddit_cache_rows=reddit_rows,
        )

    @staticmethod
    def _count_where(
        connection: Connection,
        table: str,
        clause: tuple[str, dict[str, str]] | None,
    ) -> int:
        if not _SAFE_TABLE.fullmatch(table):
            raise DataContractError("maintenance table name is invalid")
        suffix = f" WHERE {clause[0]}" if clause else ""
        params = clause[1] if clause else {}
        return int(
            connection.execute(text(f'SELECT COUNT(*) FROM "{table}"{suffix}'), params).scalar_one()
        )

    @staticmethod
    def _sqlite_path(database_url: str) -> Path:
        url = make_url(database_url)
        if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
            raise DataContractError("maintenance requires a file-backed SQLite database")
        return Path(url.database).expanduser().resolve()

    def backup_inventory(self) -> BackupInventoryDTO:
        count = 0
        latest: float | None = None
        for path in self._backup_root.rglob("*"):
            if path.suffix not in {".db", ".sqlite3"}:
                continue
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            count += 1
            latest = info.st_mtime if latest is None else max(latest, info.st_mtime)
        return BackupInventoryDTO(
            backup_files=count,
            latest_backup_at=datetime.fromtimestamp(latest, tz=UTC) if latest is not None else None,
        )

    @staticmethod
    def _scheduler_status() -> tuple[bool | None, int | None]:
        """Inspect the fixed launchd label without mutating scheduler state."""

        try:
            result = subprocess.run(  # noqa: S603 - fixed local launchctl read
                [
                    "/bin/launchctl",
                    "print",
                    f"gui/{os.getuid()}/com.trading-partner.monitor-hourly",
                ],
                check=False,
                capture_output=True,
                text=True,
                timeout=2,
            )
        except (OSError, subprocess.SubprocessError):
            return None, None
        if result.returncode != 0:
            return False, None
        match = re.search(r"last exit code = (-?\d+)", result.stdout)
        return True, int(match.group(1)) if match else None
