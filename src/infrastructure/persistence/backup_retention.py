"""Opt-in filesystem backup retention; never prunes live business records."""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import sqlite3
import stat
import subprocess
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from application.dto.backup_retention import BackupRetentionPolicy
from domain.common.errors import DataContractError, TradingPartnerError
from infrastructure.persistence.sqlite_backup import SQLiteBackupService
from infrastructure.system.process_file_lock import ProcessFileLock

_DATABASE = re.compile(r"trading-partner-(\d{8}T\d{6}(?:\d{6})?)Z\.db\Z")
_RELEASE = re.compile(r".+-(\d{8}T\d{6})Z\Z")
_STAGING = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]*\.[a-zA-Z0-9]{6}\Z")
_WEB = re.compile(r"\.next-(?:release-[a-zA-Z0-9_-]+|design-preview)\Z")
_VOLUMES_ROOT = Path("/Volumes")


@dataclass(frozen=True)
class BackupCandidate:
    path: Path
    category: str
    modified: datetime
    identity: tuple[int, int, int, int]


def _identity(path: Path) -> tuple[int, int, int, int]:
    info = path.lstat()
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns


def _directory_available(path: Path) -> bool:
    if path.is_relative_to(_VOLUMES_ROOT):
        parts = path.relative_to(_VOLUMES_ROOT).parts
        if not parts or not (_VOLUMES_ROOT / parts[0]).is_mount():
            return False
    return path.is_dir()


def active_filesystem_paths() -> tuple[str, ...]:
    """Fail closed when process inventory is unavailable; do not expose argv."""
    processes = subprocess.run(
        ["/bin/ps", "-axo", "args="], capture_output=True, text=True, timeout=15, check=True,
    )
    opened = subprocess.run(
        ["/usr/sbin/lsof", "-nP", "-Fpn"],
        capture_output=True, text=True, timeout=30, check=True,
    )
    return tuple(processes.stdout.splitlines()) + tuple(
        line[1:] for line in opened.stdout.splitlines() if line.startswith("n")
    )


class BackupRetention:
    def __init__(
        self, *, backup_root: Path, runtime_root: Path, database_path: Path,
        source_root: Path, staging_root: Path | None = None,
        policy: BackupRetentionPolicy | None = None,
    ) -> None:
        self.backup_root = backup_root.expanduser().resolve()
        self.runtime_root = runtime_root.expanduser().resolve()
        self.database_path = database_path.expanduser().resolve()
        self.source_root = source_root.expanduser().resolve()
        self.staging_root = staging_root.expanduser().resolve() if staging_root else None
        self.policy = policy or BackupRetentionPolicy()
        self._live_web = self.source_root / "console/.next"
        self._lock_path = self.runtime_root / "data/locks/backup-retention.lock"

    def pin_web_build(self, name: str) -> None:
        """Reserve an existing release for reuse, serialized with scheduled deletion."""
        if not _WEB.fullmatch(name):
            raise DataContractError("Expected a retained Console build directory name")
        lock = ProcessFileLock(self._lock_path)
        if not lock.acquire():
            raise BlockingIOError("Backup retention is busy")
        try:
            console = self._live_web.parent
            if console.is_symlink():
                raise DataContractError("Expected a local Console directory")
            directory = os.open(console / name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                try:
                    marker = os.open(
                        ".keep", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=directory,
                    )
                except FileExistsError:
                    # The retention policy already honors any existing marker.
                    return
                os.close(marker)
            finally:
                os.close(directory)
        finally:
            lock.release()

    def activate_web_build(self, name: str) -> None:
        """Publish a verified build link under the scheduler's deletion lock."""
        if not _WEB.fullmatch(name):
            raise DataContractError("Expected a retained Console build directory name")
        lock = ProcessFileLock(self._lock_path)
        if not lock.acquire():
            raise BlockingIOError("Backup retention is busy")
        try:
            console = self._live_web.parent
            build = console / name
            if console.is_symlink() or build.is_symlink() or not build.is_dir():
                raise DataContractError("Expected a local Console build directory")
            build_id = (build / "BUILD_ID").read_text().strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", build_id) or not (
                build / "static" / build_id / "_buildManifest.js"
            ).is_file():
                raise DataContractError("Console build has no matching static manifest")
            if self._live_web.exists() and not self._live_web.is_symlink():
                raise DataContractError("Existing build directory requires a planned cutover")
            pending = console / ".next-activation-pending"
            if pending.is_symlink() and _WEB.fullmatch(os.readlink(pending)):
                pending.unlink()  # A previous activation stopped before the atomic rename.
            pending.symlink_to(name, target_is_directory=True)
            try:
                os.replace(pending, self._live_web)
            finally:
                pending.unlink(missing_ok=True)
        finally:
            lock.release()

    def available(self) -> bool:
        # Never recreate a missing external mount or redirect backups onto the system disk.
        return _directory_available(self.backup_root)

    def ensure_daily_backup(self, now: datetime) -> bool:
        timezone = ZoneInfo(self.policy.timezone)
        today = now.astimezone(timezone).date()
        service = SQLiteBackupService()
        for candidate in sorted(self.inventory(), key=lambda item: item.modified, reverse=True):
            if (candidate.category == "database"
                    and candidate.modified.astimezone(timezone).date() == today):
                try:
                    service._receipt(candidate.path)
                except (TradingPartnerError, sqlite3.Error):
                    continue
                return False
        destination = self.backup_root / now.astimezone(UTC).strftime(
            "trading-partner-%Y%m%dT%H%M%S%fZ.db"
        )
        if not self.available():
            raise DataContractError("backup root became unavailable")
        service.backup("sqlite:///" + str(self.database_path), destination)
        return True

    def run(self, *, dry_run: bool) -> dict[str, object]:
        now = datetime.now(UTC)
        if not self.available():
            return {"status": "BACKUP_ROOT_UNAVAILABLE", "dry_run": dry_run,
                    "checked_at": now.isoformat(), "deleted": 0}
        lock = ProcessFileLock(self._lock_path)
        if not lock.acquire():
            return {"status": "ALREADY_RUNNING", "dry_run": dry_run, "deleted": 0}
        try:
            active = active_filesystem_paths()
            created = self.ensure_daily_backup(now) if not dry_run else False
            receipt = self._prune_locked(
                now=now, dry_run=dry_run, active_paths=active,
                refresh_active_paths=active_filesystem_paths,
            )
            receipt["daily_backup_created"] = created
            return receipt
        finally:
            lock.release()

    def inventory(self) -> tuple[BackupCandidate, ...]:
        if not self.available():
            return ()
        candidates = []
        roots = [(self.backup_root, "backup")]
        if self.staging_root:
            if self.staging_root != self.backup_root:
                roots.append((self.staging_root, "staging"))
            roots.append((self.staging_root / "build-staging", "staging"))
        roots.extend([
            (self.source_root / "console", "web"),
            (self.runtime_root / "data/state/console-deploy-rollback", "rollback"),
        ])
        protected_paths = (
            self.runtime_root, self.source_root, self.database_path, self.backup_root,
            self._live_web.resolve(),
        )
        for root, category in roots:
            if not _directory_available(root) or root.is_symlink():
                continue
            for path in sorted(root.iterdir()):
                info = path.lstat()
                regular, directory = stat.S_ISREG(info.st_mode), stat.S_ISDIR(info.st_mode)
                if not (regular or directory) or any(
                    p.is_relative_to(path) for p in protected_paths
                ):
                    continue
                kind = None
                modified = datetime.fromtimestamp(info.st_mtime, UTC)
                timestamp = None
                if category == "backup":
                    if regular and (match := _DATABASE.fullmatch(path.name)):
                        kind = "database"
                        timestamp = match.group(1)
                    elif directory and (match := _RELEASE.fullmatch(path.name)):
                        kind = "release"
                        timestamp = match.group(1)
                elif category == "web" and directory and _WEB.fullmatch(path.name):
                    kind = "web"
                elif category == "rollback" and directory and path.name.startswith("before-"):
                    kind = "release"
                if (kind is None and directory and _STAGING.fullmatch(path.name)
                        and (category == "staging" or root == self.staging_root)):
                    kind = "staging"
                if kind:
                    if timestamp:
                        try:
                            modified = datetime.strptime(timestamp[:15], "%Y%m%dT%H%M%S").replace(
                                tzinfo=UTC, microsecond=int(timestamp[15:] or "0"),
                            )
                        except ValueError:
                            continue
                    candidates.append(BackupCandidate(
                        path, kind, modified, _identity(path),
                    ))
        return tuple(candidates)

    @staticmethod
    def _pinned(path: Path) -> bool:
        # Existing explicit pre-migration and manually retained recovery checkpoints.
        return path.name.startswith(("before-00", "retained-")) or os.path.lexists(
            path / ".keep" if path.is_dir() else path.with_name(path.name + ".keep")
        )

    def _retained(
        self, candidates: tuple[BackupCandidate, ...], now: datetime,
    ) -> set[Path]:
        groups: dict[str, list[BackupCandidate]] = defaultdict(list)
        keep = set()
        local_today = now.astimezone(ZoneInfo(self.policy.timezone)).date()
        monday = local_today - timedelta(days=local_today.weekday())
        for candidate in candidates:
            if self._pinned(candidate.path):
                keep.add(candidate.path)
            else:
                groups[candidate.category].append(candidate)
        for category, items in groups.items():
            ordered = sorted(items, key=lambda item: (item.modified, item.path.name), reverse=True)
            if category == "staging":
                continue
            count = self.policy.web_recent if category == "web" else self.policy.recent
            keep.update(item.path for item in ordered[:count])
            if category == "web":
                continue
            buckets = set()
            for item in ordered:
                day = item.modified.astimezone(ZoneInfo(self.policy.timezone)).date()
                age_days = (local_today - day).days
                week = day - timedelta(days=day.weekday())
                age_weeks = (monday - week).days // 7
                age_months = (local_today.year - day.year) * 12 + local_today.month - day.month
                periods: list[tuple[str, date | tuple[int, int]]] = []
                if 0 <= age_days < self.policy.daily:
                    periods.append(("day", day))
                if 0 <= age_weeks < self.policy.weekly:
                    periods.append(("week", week))
                if 0 <= age_months < self.policy.monthly:
                    periods.append(("month", (day.year, day.month)))
                for bucket in periods:
                    if bucket not in buckets:
                        keep.add(item.path)
                        buckets.add(bucket)
        return keep

    def _tree_state(self, candidate: BackupCandidate, cutoff: float) -> str | None:
        """Check nested changes, pins and filesystem boundaries without following links."""
        path = candidate.path
        if self._pinned(path) or _identity(path) != candidate.identity:
            return None

        def incomplete_scan(error: OSError) -> None:
            raise error

        def entries() -> Iterator[Path]:
            yield path
            if path.is_dir():
                for current, dirs, files in path.walk(on_error=incomplete_scan):
                    yield from (current / name for name in dirs + files)
            else:
                for suffix in ("-wal", "-shm", "-journal"):
                    sidecar = path.with_name(path.name + suffix)
                    if os.path.lexists(sidecar):
                        yield sidecar

        digest = hashlib.sha256()
        for entry in entries():
            info = entry.lstat()
            if (entry.name == ".keep" or info.st_dev != candidate.identity[0]
                    or max(info.st_mtime, info.st_ctime) > cutoff):
                return None
            digest.update(str(entry).encode())
            digest.update(str((info.st_ino, info.st_size, info.st_mtime_ns,
                               info.st_ctime_ns, info.st_mode)).encode())
        return digest.hexdigest()

    def prune(
        self, *, now: datetime, dry_run: bool, active_paths: tuple[str, ...],
        refresh_active_paths: Callable[[], tuple[str, ...]] | None = None,
    ) -> dict[str, object]:
        if now.tzinfo is None:
            raise DataContractError("backup retention requires an aware datetime")
        if not self.available():
            return {"status": "BACKUP_ROOT_UNAVAILABLE", "checked_at": now.isoformat(),
                    "dry_run": dry_run, "candidates": 0, "kept": 0, "protected": 0,
                    "eligible": 0, "deleted": 0, "failed": 0}
        lock = ProcessFileLock(self._lock_path)
        if not lock.acquire():
            return {"status": "ALREADY_RUNNING", "dry_run": dry_run, "deleted": 0}
        try:
            return self._prune_locked(now=now, dry_run=dry_run, active_paths=active_paths,
                                      refresh_active_paths=refresh_active_paths)
        finally:
            lock.release()

    def _prune_locked(
        self, *, now: datetime, dry_run: bool, active_paths: tuple[str, ...],
        refresh_active_paths: Callable[[], tuple[str, ...]] | None = None,
    ) -> dict[str, object]:
        if now.tzinfo is None:
            raise DataContractError("backup retention requires an aware datetime")
        receipt: dict[str, object] = {
            "checked_at": now.isoformat(), "dry_run": dry_run, "status": "OK",
            "candidates": 0, "kept": 0, "protected": 0, "eligible": 0,
            "deleted": 0, "failed": 0,
        }
        if not self.available():
            return {**receipt, "status": "BACKUP_ROOT_UNAVAILABLE"}
        if not shutil.rmtree.avoids_symlink_attacks:
            raise DataContractError("backup retention requires safe directory removal")
        candidates = self.inventory()
        keep = self._retained(candidates, now)
        receipt["candidates"], receipt["kept"] = len(candidates), len(keep)
        protected = eligible = deleted = failed = 0
        pending_removals = []
        for candidate in candidates:
            path = candidate.path
            if path in keep:
                continue
            age = timedelta(days=self.policy.staging_days) if candidate.category == "staging" \
                else timedelta(hours=self.policy.grace_hours)
            if candidate.modified > now - age:
                protected += 1
                continue
            references = [str(path)]
            for root in (self.source_root, self.runtime_root):
                if path.is_relative_to(root):
                    references.append(str(path.relative_to(root)))
            if any(reference in active for active in active_paths for reference in references):
                protected += 1
                continue
            cutoff = (now - age).timestamp()
            try:
                tree = self._tree_state(candidate, cutoff)
                if tree is None:
                    protected += 1
                    continue
                eligible += 1
                if not dry_run:
                    pending_removals.append((candidate, cutoff, tree, references))
            except OSError:
                failed += 1
        # Staging files may have been opened during the backup or tree checks.
        # A failed recheck leaves the entire pending batch in place.
        latest_paths = refresh_active_paths() if pending_removals and refresh_active_paths else ()
        for candidate, cutoff, tree, references in pending_removals:
            path = candidate.path
            if any(reference in active for active in latest_paths for reference in references):
                protected += 1
                continue
            try:
                # A deployment can switch .next while a backup or tree scan is in progress.
                if (self._tree_state(candidate, cutoff) != tree
                        or self._live_web.resolve().is_relative_to(path)):
                    protected += 1
                    continue
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    for suffix in ("-wal", "-shm", "-journal"):
                        path.with_name(path.name + suffix).unlink(missing_ok=True)
                    path.unlink()
                deleted += 1
            except OSError:
                failed += 1
        receipt.update(protected=protected, eligible=eligible, deleted=deleted, failed=failed)
        if failed:
            receipt["status"] = "PARTIAL"
        return receipt
