"""Build the filesystem-only maintenance runtime without constructing providers."""

from pathlib import Path

from sqlalchemy.engine import make_url

from application.dto.backup_retention import BackupRetentionPolicy
from application.ports.backup_retention import BackupRetentionRuntime
from infrastructure.config.settings import AppSettings
from infrastructure.persistence.backup_retention import BackupRetention


def build_backup_retention(
    *, runtime_root: Path | None, source_root: Path | None, backup_root: Path | None,
    database_path: Path | None, staging_root: Path | None, policy: BackupRetentionPolicy,
) -> BackupRetentionRuntime:
    if runtime_root is None or database_path is None:
        settings = AppSettings.load()
        runtime_root = runtime_root or settings.runtime_root
        if database_path is None:
            url = make_url(settings.database_url)
            if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
                raise ValueError("file-backed SQLite is required")
            database_path = Path(url.database)
    return BackupRetention(
        runtime_root=runtime_root, database_path=database_path,
        source_root=source_root or Path(__file__).resolve().parents[2],
        backup_root=backup_root or runtime_root / "data/backups", staging_root=staging_root,
        policy=policy,
    )
