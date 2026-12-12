from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from threading import Barrier

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text

from domain.common.errors import DataContractError
from infrastructure.persistence.database import create_engine_from_url
from infrastructure.persistence.operational_maintenance import SqliteOperationalMaintenance
from infrastructure.persistence.sqlite_backup import SQLiteBackupService

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _migrate(database_url: str) -> None:
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    config.attributes["database_url"] = database_url
    command.upgrade(config, "heads")


class _Clock:
    def now(self) -> datetime:
        return datetime(2026, 7, 30, 12, 0, tzinfo=UTC)


def test_status_backup_and_expired_cache_prune(
    tmp_path: Path,
) -> None:
    database = tmp_path / "source.db"
    url = f"sqlite:///{database}"
    _migrate(url)
    engine = create_engine_from_url(url)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO provider_cache "
                "(cache_key,category,market,instrument_id,vendor,payload_json,as_of,"
                "fetched_at,expires_at,freshness,created_at) VALUES "
                "('old','quote','US',NULL,'yahoo','{}','2026-01-01T00:00:00+00:00',"
                "'2026-01-01T00:00:00+00:00','2026-01-02T00:00:00+00:00','stale',"
                "'2026-01-01T00:00:00+00:00'),"
                "('new','quote','US',NULL,'yahoo','{}','2026-07-30T00:00:00+00:00',"
                "'2026-07-30T00:00:00+00:00','2026-08-01T00:00:00+00:00','fresh',"
                "'2026-07-30T00:00:00+00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO reddit_sample_cache "
                "(instrument_id,config_key,payload_json,fetched_at,expires_at,updated_at) "
                "VALUES ('equity:US:NVDA','old','{}','2026-01-01T00:00:00+00:00',"
                "'2026-01-02T00:00:00+00:00','2026-01-01T00:00:00+00:00')"
            )
        )
    service = SqliteOperationalMaintenance(
        engine=engine,
        database_url=url,
        backup_root=tmp_path / "backups",
        clock=_Clock(),
    )

    status = service.status()
    assert status.provider_cache_total == 2
    assert status.provider_cache_expired == 1
    assert status.sqlite_journal_mode == "wal"
    assert status.sqlite_synchronous == "NORMAL"
    assert status.sqlite_busy_timeout_ms == 30_000
    assert status.sqlite_wal_autocheckpoint_pages == 1_000
    assert status.sqlite_wal_busy == 0
    assert status.sqlite_wal_log_frames is not None
    assert status.sqlite_wal_checkpointed_frames is not None
    assert any(item.table == "provider_cache" and item.rows == 2 for item in status.table_counts)

    preview = service.prune_expired_cache(retention_days=30, dry_run=True)
    assert preview.provider_cache_rows == 1
    assert preview.reddit_cache_rows == 1
    assert service.status().provider_cache_total == 2

    applied = service.prune_expired_cache(retention_days=30, dry_run=False)
    assert applied.provider_cache_rows == 1
    assert service.status().provider_cache_total == 1

    backup = service.backup()
    assert backup.filename.endswith(".db")
    assert backup.bytes > 0
    backup_path = tmp_path / "backups" / backup.filename
    assert backup_path.stat().st_mode & 0o777 == 0o600
    recovery_path = backup_path.parent / "saved-release" / "before.sqlite3"
    SQLiteBackupService().restore(backup_path, recovery_path)
    (backup_path.parent / "alias.sqlite3").symlink_to(recovery_path)
    inventory = service.backup_inventory()
    assert inventory.backup_files == 2 and inventory.latest_backup_at is not None
    assert service.status().backup_files == inventory.backup_files
    assert service.status(include_backups=False).backup_files is None
    engine.dispose()


def test_backup_restore_round_trip_isolated_destination(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source-isolated.db"
    source_url = f"sqlite:///{source}"
    _migrate(source_url)
    backup = tmp_path / "backup.db"
    restored = tmp_path / "restored.db"

    # Restore a committed WAL row and verify the exact quantities through the reader.
    from datetime import timedelta
    from decimal import Decimal

    from domain.common.enums import VendorId
    from domain.portfolio.enums import AccountTransactionKind, AccountTransactionSide
    from domain.portfolio.models import AccountTransaction
    from infrastructure.persistence.account_transaction_repository import (
        SqlAlchemyAccountTransactionRepository,
    )

    engine = create_engine_from_url(source_url)
    row = AccountTransaction(
        provider_transaction_id="restore-fixture", account_ref="synthetic",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:ABC", kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY, quantity=Decimal("0.125"), price=None, fees=None,
        currency="USD", occurred_at=_Clock().now() - timedelta(microseconds=1),
    )
    try:
        with engine.connect() as conn:
            assert conn.exec_driver_sql("PRAGMA journal_mode=WAL").scalar_one() == "wal"
        SqlAlchemyAccountTransactionRepository(engine).append_many((row,))
        backup_receipt = SQLiteBackupService().backup(source_url, backup)
    finally:
        engine.dispose()
    restored_receipt = SQLiteBackupService().restore(backup, restored)

    assert backup != restored
    assert backup_receipt.alembic_revision == restored_receipt.alembic_revision
    assert backup_receipt.schema_versions == restored_receipt.schema_versions
    assert backup_receipt.alembic_revision == "0078_monitor_event_counts"
    assert restored.is_file()
    assert backup.stat().st_mode & 0o777 == restored.stat().st_mode & 0o777 == 0o600

    restored_engine = create_engine_from_url(f"sqlite:///{restored}")
    try:
        ledger = SqlAlchemyAccountTransactionRepository(restored_engine)
        assert ledger.get_many((row.transaction_key,)) == (row,)
    finally:
        restored_engine.dispose()


def test_concurrent_restore_publishes_once_and_rejects_broken_targets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = tmp_path / "source.db"
    url = f"sqlite:///{source}"
    _migrate(url)
    service = SQLiteBackupService()
    backup = tmp_path / "backup #1?.db"
    service.backup(url, backup)
    target = tmp_path / "restore #1?.db"
    publish = Barrier(2, timeout=5)
    from infrastructure.persistence import sqlite_backup

    link_file = sqlite_backup.os.link

    def simultaneous_link(staged: Path, destination: Path) -> None:
        assert not destination.exists()
        assert staged.stat().st_mode & 0o777 == 0o600
        publish.wait()
        link_file(staged, destination)

    monkeypatch.setattr(sqlite_backup.os, "link", simultaneous_link)
    with ThreadPoolExecutor(max_workers=2) as pool:
        copies = [pool.submit(service.restore, backup, target) for _ in range(2)]
        assert sum(copy.exception() is None for copy in copies) == 1
        assert isinstance(next(copy.exception() for copy in copies if copy.exception()),
                          DataContractError)
    with closing(sqlite3.connect(target.as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    link = tmp_path / "unresolved.db"
    missing = tmp_path / "missing.db"
    link.symlink_to(missing)
    with pytest.raises(DataContractError, match="already exists"):
        service.restore(backup, link)
    assert link.is_symlink() and not missing.exists()
    assert not tuple(tmp_path.glob(".sqlite-copy-*"))


def test_backup_and_restore_reject_orphaned_records(migrated_sqlite_url: str, tmp_path: Path):
    source = Path(migrated_sqlite_url.removeprefix("sqlite:///"))
    with closing(sqlite3.connect(source)) as database, database:
        database.execute("PRAGMA foreign_keys=OFF")
        database.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")
        database.execute("CREATE TABLE child (id INTEGER REFERENCES parent(id))")
        database.execute("INSERT INTO child VALUES (1)")
        assert database.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    service = SQLiteBackupService()
    for action in (lambda dest: service.backup(migrated_sqlite_url, dest),
                   lambda dest: service.restore(source, dest)):
        target = tmp_path / "unverified.db"
        with pytest.raises(DataContractError, match="foreign_key_check failed"):
            action(target)
        assert not target.exists()


def test_backup_and_restore_reject_stale_wal_at_an_empty_target(
    migrated_sqlite_url: str, tmp_path: Path,
) -> None:
    service = SQLiteBackupService()
    backup = tmp_path / "backup.db"
    service.backup(migrated_sqlite_url, backup)
    target = tmp_path / "target.db"
    service.restore(backup, target)
    wal = target.with_name(target.name + "-wal")
    with closing(sqlite3.connect(target)) as connection:
        assert connection.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        with connection:
            connection.execute("UPDATE alembic_version SET version_num = 'stale_wal'")
        target.rename(tmp_path / "previous.db")
        for copy in (lambda: service.backup(migrated_sqlite_url, target),
                     lambda: service.restore(backup, target)):
            with pytest.raises(DataContractError, match="existing sidecars"):
                copy()
            assert not target.exists() and wal.is_file()

    # A sidecar appearing during copy verification also blocks publication.
    target = tmp_path / "late-target.db"
    sidecar = target.with_name(target.name + "-journal")
    original_receipt = service._receipt

    def receipt(path):
        result = original_receipt(path)
        sidecar.touch()
        return result

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(service, "_receipt", receipt)
        with pytest.raises(DataContractError, match="existing sidecars"):
            service.backup(migrated_sqlite_url, target)
    assert not target.exists() and sidecar.is_file()


def test_backup_and_restore_reject_ambiguous_migration_identity(
    migrated_sqlite_url: str, tmp_path: Path,
) -> None:
    target = tmp_path / "unverified-schema.db"
    fixture = tmp_path / "invalid.db"
    service = SQLiteBackupService()
    for statements, message in (
        ("INSERT INTO alembic_version VALUES ('extra_head')", "exactly one Alembic head"),
        ("UPDATE alembic_version SET version_num = ' '", "identity is incomplete"),
        ("DELETE FROM alembic_version", "exactly one Alembic head"),
        ("UPDATE schema_versions SET version = ' ' WHERE version = "
         "(SELECT min(version) FROM schema_versions)", "identity is incomplete"),
    ):
        service.backup(migrated_sqlite_url, fixture)
        with closing(sqlite3.connect(fixture)) as database, database:
            database.execute(statements)
            assert database.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        url = f"sqlite:///{fixture}"
        with pytest.raises(DataContractError, match=message):
            service.backup(url, target)
        with pytest.raises(DataContractError, match=message):
            service.restore(fixture, target)
        assert not target.exists()
        fixture.unlink()
