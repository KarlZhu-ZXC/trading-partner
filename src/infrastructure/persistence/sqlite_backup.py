"""Verified online SQLite backup and non-overwriting restore."""

from __future__ import annotations

import os
import sqlite3
from contextlib import closing
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory

from sqlalchemy.engine import make_url

from domain.common.errors import DataContractError


@dataclass(frozen=True, slots=True)
class SQLiteBackupReceipt:
    destination: Path
    alembic_revision: str
    schema_versions: tuple[str, ...]


class SQLiteBackupService:
    def backup(self, database_url: str, destination: Path) -> SQLiteBackupReceipt:
        source = self._database_path(database_url)
        if not source.is_file():
            raise DataContractError("SQLite source database does not exist")
        return self._copy(source, destination)

    def restore(self, backup: Path, destination: Path) -> SQLiteBackupReceipt:
        source = backup.expanduser().resolve()
        if not source.is_file():
            raise DataContractError("SQLite backup does not exist")
        return self._copy(source, destination, expected=self._receipt(source))

    def _copy(
        self, source: Path, destination: Path, *, expected: SQLiteBackupReceipt | None = None,
    ) -> SQLiteBackupReceipt:
        destination = destination.expanduser()
        target = destination.parent.resolve() / destination.name
        self._require_new_target(source, target)
        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(prefix=".sqlite-copy-", dir=target.parent) as directory:
            staged = Path(directory) / "copy"
            with closing(self._read_only(source)) as source_db, closing(
                sqlite3.connect(staged)
            ) as target_db:
                source_db.backup(target_db)
                # Publish one self-contained file, regardless of the source journal mode.
                if target_db.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                    raise DataContractError("SQLite copy could not be made self-contained")
            receipt = self._receipt(staged)
            if expected is not None and replace(expected, destination=staged) != receipt:
                raise DataContractError("Restored SQLite schema identity does not match backup")
            staged.chmod(0o600)
            self._require_new_target(source, target)
            try:
                os.link(staged, target)
            except FileExistsError:
                raise DataContractError(
                    "SQLite backup/restore destination already exists"
                ) from None
            except OSError:
                raise DataContractError("SQLite copy could not be published safely") from None
        return replace(receipt, destination=target)

    @staticmethod
    def _database_path(database_url: str) -> Path:
        try:
            url = make_url(database_url)
        except Exception:
            raise DataContractError("database_url is invalid") from None
        if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
            raise DataContractError("online backup requires a file-backed SQLite database")
        return Path(url.database).expanduser().resolve()

    @staticmethod
    def _require_new_target(source: Path, target: Path) -> None:
        if source == target:
            raise DataContractError("SQLite source and destination must differ")
        if target.exists() or target.is_symlink():
            raise DataContractError("SQLite backup/restore destination already exists")
        for suffix in ("-wal", "-shm", "-journal"):
            sidecar = target.with_name(target.name + suffix)
            if sidecar.exists() or sidecar.is_symlink():
                raise DataContractError("SQLite backup/restore destination has existing sidecars")

    @staticmethod
    def _read_only(path: Path) -> sqlite3.Connection:
        return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)

    @staticmethod
    def _receipt(path: Path) -> SQLiteBackupReceipt:
        with closing(SQLiteBackupService._read_only(path)) as database:
            database.execute("BEGIN")
            integrity = database.execute("PRAGMA integrity_check").fetchone()
            if integrity != ("ok",):
                raise DataContractError("SQLite integrity_check failed")
            if database.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise DataContractError("SQLite foreign_key_check failed")
            try:
                revisions = database.execute(
                    "SELECT version_num FROM alembic_version"
                ).fetchmany(2)
                versions = tuple(
                    row[0]
                    for row in database.execute(
                        "SELECT version FROM schema_versions ORDER BY version"
                    )
                )
            except sqlite3.DatabaseError:
                raise DataContractError("SQLite schema identity is unavailable") from None
        if len(revisions) != 1:
            raise DataContractError("SQLite schema identity requires exactly one Alembic head")
        revision = revisions[0][0]
        if (
            not isinstance(revision, str) or not revision.strip() or not versions
            or any(not isinstance(version, str) or not version.strip() for version in versions)
        ):
            raise DataContractError("SQLite schema identity is incomplete")
        return SQLiteBackupReceipt(path, revision, versions)
