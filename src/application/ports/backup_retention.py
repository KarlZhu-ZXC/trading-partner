"""Local backup retention boundary, independent of the business application."""

from pathlib import Path
from typing import Protocol

from application.dto.backup_retention import BackupRetentionPolicy


class BackupRetentionRuntime(Protocol):
    runtime_root: Path
    source_root: Path
    backup_root: Path
    database_path: Path
    staging_root: Path | None
    policy: BackupRetentionPolicy

    def available(self) -> bool: ...

    def pin_web_build(self, name: str) -> None: ...

    def activate_web_build(self, name: str) -> None: ...

    def run(self, *, dry_run: bool) -> dict[str, object]: ...
