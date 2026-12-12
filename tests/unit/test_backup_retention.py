from __future__ import annotations

import json
import os
import sqlite3
import subprocess
from contextlib import closing
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from application.dto.backup_retention import BackupRetentionPolicy
from domain.common.errors import DataContractError
from infrastructure.persistence import backup_retention as retention_module
from infrastructure.persistence.backup_retention import BackupRetention
from infrastructure.system.process_file_lock import ProcessFileLock
from interfaces.cli import backup_retention as cli
from interfaces.cli import maintenance

NOW = datetime(2031, 5, 15, 12, tzinfo=UTC)


def _service(tmp_path: Path) -> BackupRetention:
    root = tmp_path / "runtime"
    backups = tmp_path / "volume/backups"
    backups.mkdir(parents=True)
    return BackupRetention(
        backup_root=backups, runtime_root=root, source_root=root,
        database_path=root / "data/live.db", staging_root=backups.parent,
    )


def _age(path: Path, date: datetime) -> Path:
    os.utime(path, (date.timestamp(), date.timestamp()), follow_symlinks=False)
    return path


def _backup(service: BackupRetention, date: datetime, kind: str = "database") -> Path:
    stamp = date.strftime("%Y%m%dT%H%M%SZ")
    path = service.backup_root / (f"trading-partner-{stamp}.db" if kind == "database"
                                  else f"release-{stamp}")
    if kind == "database":
        path.write_text("synthetic fixture")
    else:
        path.mkdir()
    return _age(path, date)


@pytest.mark.parametrize("kind", ["database", "release"])
def test_recent_daily_weekly_monthly_selection_and_dry_run(tmp_path: Path, kind: str) -> None:
    service = _service(tmp_path)
    recent = [_backup(service, NOW - timedelta(hours=hours), kind) for hours in (2, 3, 4)]
    daily = [_backup(service, NOW - timedelta(days=days), kind) for days in (1, 6)]
    weekly = [_backup(service, NOW - timedelta(days=days), kind) for days in (14, 21)]
    monthly = [_backup(service, NOW - timedelta(days=50), kind)]
    expired = [_backup(service, NOW - timedelta(days=days, hours=5), kind)
               for days in (0, 1, 7, 28, 90)]

    preview = service.prune(now=NOW, dry_run=True, active_paths=())
    assert preview["eligible"] == len(expired)
    assert preview["deleted"] == 0
    assert all(path.exists() for path in expired)

    result = service.prune(now=NOW, dry_run=False, active_paths=())
    assert result["status"] == "OK" and result["deleted"] == len(expired)
    assert all(path.exists() for path in recent + daily + weekly + monthly)
    assert all(not path.exists() for path in expired)
    assert service.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 0


def test_pins_active_paths_nested_changes_and_unknown_files_are_protected(tmp_path: Path) -> None:
    service = _service(tmp_path)
    for hours in (2, 3, 4):
        _backup(service, NOW - timedelta(hours=hours), "release")
    old = NOW - timedelta(days=150)
    active = _backup(service, old, "release")
    pinned = _backup(service, old - timedelta(hours=1), "release")
    (pinned / ".keep").touch()
    changing = _backup(service, old - timedelta(hours=2), "release")
    child = changing / "editing.py"
    child.write_text("synthetic")
    _age(child, NOW - timedelta(minutes=5))
    _age(changing, old)
    retained = service.backup_root / "retained-current-20300101T000000Z"
    retained.mkdir()
    _age(retained, old)
    migration = service.backup_root / "before-0077-20300101.db"
    migration.touch()
    unknown = service.backup_root / "owner-records"
    unknown.mkdir()
    link = service.backup_root / "release-20300101T010101Z"
    link.symlink_to(unknown, target_is_directory=True)

    result = service.prune(now=NOW, dry_run=False, active_paths=(str(active / "source.py"),))
    assert result["deleted"] == 0
    assert all(path.exists() for path in (active, pinned, changing, retained, migration, unknown))
    assert link.is_symlink()


def test_database_sidecars_are_removed_together_but_keep_marker_pins(tmp_path: Path) -> None:
    service = _service(tmp_path)
    for hours in (2, 3, 4):
        _backup(service, NOW - timedelta(hours=hours))
    old = NOW - timedelta(days=150)
    expired = _backup(service, old)
    sidecars = []
    for suffix in ("-wal", "-shm", "-journal"):
        path = expired.with_name(expired.name + suffix)
        path.write_text("synthetic")
        sidecars.append(_age(path, old))
    pinned = _backup(service, old - timedelta(hours=1))
    pinned.with_name(pinned.name + ".keep").touch()
    result = service.prune(now=NOW, dry_run=False, active_paths=())
    assert result["deleted"] == 1 and not expired.exists()
    assert all(not path.exists() for path in sidecars)
    assert pinned.exists()


def test_inspecting_old_backup_does_not_make_it_a_new_recovery_point(tmp_path: Path) -> None:
    service = _service(tmp_path)
    for hours in (2, 3, 4):
        _backup(service, NOW - timedelta(hours=hours))
    old = _backup(service, NOW - timedelta(days=150))
    _age(old, NOW - timedelta(minutes=90))
    assert service.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 1
    assert not old.exists()


def test_staging_expiry_and_web_previous_count_do_not_follow_links(tmp_path: Path) -> None:
    service = _service(tmp_path)
    staging = service.staging_root / "release.ABC123"
    staging.mkdir()
    target = tmp_path / "owner-file"
    target.write_text("synthetic")
    (staging / "link").symlink_to(target)
    _age(staging, NOW - timedelta(days=4))
    active = service.staging_root / "release.ABC124"
    active.mkdir()
    _age(active, NOW - timedelta(days=4))
    fresh = service.staging_root / "release.ABC125"
    fresh.mkdir()
    _age(fresh, NOW - timedelta(days=2))
    console = service.source_root / "console"
    console.mkdir(parents=True)
    web = []
    for index in range(3):
        path = console / f".next-release-{index}-previous"
        path.mkdir()
        web.append(_age(path, NOW - timedelta(days=index + 1)))
    live = console / ".next"
    live.mkdir()
    result = service.prune(now=NOW, dry_run=False, active_paths=(str(active),))
    assert result["deleted"] == 2
    assert not staging.exists() and target.exists()
    assert active.exists() and fresh.exists() and live.exists()
    assert web[0].exists() and web[1].exists() and not web[2].exists()


def test_unreadable_staging_subdirectory_is_not_eligible(tmp_path: Path, monkeypatch) -> None:
    service = _service(tmp_path)
    staging = service.staging_root / "release.ABC123"
    restricted = staging / "unreadable"
    restricted.mkdir(parents=True)
    _age(staging, NOW - timedelta(days=4))
    scan = os.scandir

    def scan_directory(path):
        if path == restricted or path == str(restricted):
            raise PermissionError("synthetic unreadable subtree")
        return scan(path)

    monkeypatch.setattr(os, "scandir", scan_directory)
    receipt = service.prune(now=NOW, dry_run=True, active_paths=())
    assert receipt["status"] == "PARTIAL"
    assert receipt["eligible"] == 0 and receipt["failed"] == 1
    assert restricted.is_dir()


def test_live_web_symlink_and_recent_nested_staging_are_protected(tmp_path: Path) -> None:
    service = _service(tmp_path)
    console = service.source_root / "console"
    console.mkdir(parents=True)
    old = console / ".next-release-old-previous"
    old.mkdir()
    _age(old, NOW - timedelta(days=10))
    (console / ".next").symlink_to(old, target_is_directory=True)
    for index in range(2):
        path = console / f".next-release-new{index}-previous"
        path.mkdir()
        _age(path, NOW - timedelta(days=index + 1))
    staging_root = service.staging_root / "build-staging"
    staging_root.mkdir()
    staging = staging_root / "build.ABC123"
    staging.mkdir()
    file = staging / "in-progress.txt"
    file.write_text("synthetic")
    _age(file, NOW - timedelta(hours=1))
    _age(staging, NOW - timedelta(days=5))
    # Recreate the runtime after .next changes, as each scheduled run does.
    current = BackupRetention(
        backup_root=service.backup_root, runtime_root=service.runtime_root,
        source_root=service.source_root, database_path=service.database_path,
        staging_root=service.staging_root,
    )
    assert current.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 0
    assert old.exists() and staging.exists()


def test_deploy_switch_to_expiring_build_during_retention_preserves_live_console(
    tmp_path: Path,
) -> None:
    service = _service(tmp_path)
    console = service.source_root / "console"
    console.mkdir(parents=True)
    builds = [
        console / f".next-release-{version}" for version in ("live", "newest", "previous", "old")
    ]
    for index, build in enumerate(builds):
        build.mkdir()
        _age(build, NOW - timedelta(days=index + 1))
    live = console / ".next"
    live.symlink_to(builds[0], target_is_directory=True)

    def switch_to_rollback_build() -> tuple[str, ...]:
        live.unlink()
        live.symlink_to(builds[-1], target_is_directory=True)
        return ()

    result = service.prune(
        now=NOW, dry_run=False, active_paths=(), refresh_active_paths=switch_to_rollback_build,
    )
    assert result["deleted"] == 0
    assert result["protected"] == 1
    assert live.samefile(builds[-1])


def test_pin_web_build_serializes_rollback_with_retention(tmp_path, monkeypatch, capsys):
    service = _service(tmp_path)
    console = service.source_root / "console"
    console.mkdir(parents=True)
    builds = []
    for days in range(4):
        build = console / f".next-release-{days}"
        build.mkdir()
        builds.append(_age(build, NOW - timedelta(days=days + 1)))
    pinned, expired = builds[2:]
    monkeypatch.setattr(cli, "_retention", lambda args: service)
    for _ in range(2):
        maintenance.main(["backup-retention", "pin-web-build", pinned.name])
        assert json.loads(capsys.readouterr().out)["status"] == "WEB_BUILD_PINNED"
    assert (pinned / ".keep").stat().st_mode & 0o777 == 0o600

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    def before_removal():
        with pytest.raises(SystemExit, match="BACKUP_RETENTION_BUSY"):
            cli.main(["pin-web-build", expired.name])
        return ()

    monkeypatch.setattr(retention_module, "datetime", Clock)
    monkeypatch.setattr(service, "ensure_daily_backup", lambda now: False)
    monkeypatch.setattr(retention_module, "active_filesystem_paths", before_removal)
    assert service.run(dry_run=False)["deleted"] == 1
    assert pinned.is_dir() and not expired.exists()
    with pytest.raises(SystemExit, match="WEB_BUILD_PIN_FAILED"):
        cli.main(["pin-web-build", expired.name])
    assert not expired.exists()

    outside = tmp_path / "other"
    outside.mkdir()
    expired.symlink_to(outside, target_is_directory=True)
    for name in (expired.name, str(outside), "../other", ".next"):
        with pytest.raises(SystemExit, match="WEB_BUILD_PIN_FAILED"):
            cli.main(["pin-web-build", name])
    assert not (outside / ".keep").exists()


def test_new_pin_during_prune_prevents_removal(tmp_path: Path, monkeypatch) -> None:
    service = _service(tmp_path)
    for hours in (2, 3, 4):
        _backup(service, NOW - timedelta(hours=hours), "release")
    candidate = _backup(service, NOW - timedelta(days=150), "release")
    original = service._tree_state
    calls = 0

    def changed(item, cutoff):
        nonlocal calls
        calls += 1
        if calls == 2:
            (candidate / ".keep").touch()
        return original(item, cutoff)

    monkeypatch.setattr(service, "_tree_state", changed)
    assert service.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 0
    assert candidate.exists()


def test_unavailable_mount_and_overlapping_lock_never_start_backup(tmp_path: Path, monkeypatch):
    service = _service(tmp_path)
    monkeypatch.setattr(service, "ensure_daily_backup", lambda *a: pytest.fail("must not back up"))
    with ProcessFileLock(service.runtime_root / "data/locks/backup-retention.lock"):
        assert service.run(dry_run=False)["status"] == "ALREADY_RUNNING"
    service.backup_root.rmdir()
    assert service.run(dry_run=False)["status"] == "BACKUP_ROOT_UNAVAILABLE"
    assert not service.backup_root.exists()


def test_existing_external_backup_directory_requires_a_mounted_volume(tmp_path: Path, monkeypatch):
    service = _service(tmp_path)
    monkeypatch.setattr(retention_module, "_VOLUMES_ROOT", tmp_path)
    monkeypatch.setattr(service, "ensure_daily_backup", lambda *a: pytest.fail("must not back up"))
    assert service.backup_root.is_dir()
    assert service.run(dry_run=False)["status"] == "BACKUP_ROOT_UNAVAILABLE"


def test_unmounted_staging_is_skipped_when_backups_are_local(tmp_path: Path, monkeypatch):
    service = _service(tmp_path)
    volumes = tmp_path / "Volumes"
    staging_root = volumes / "external" / "stage"
    staged = staging_root / "build-staging" / "release.ABC123"
    staged.mkdir(parents=True)
    _age(staged, NOW - timedelta(days=4))
    monkeypatch.setattr(retention_module, "_VOLUMES_ROOT", volumes)
    service.staging_root = staging_root

    assert service.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 0
    assert staged.exists()


def test_staging_is_cleaned_when_it_shares_the_backup_root(tmp_path: Path):
    service = _service(tmp_path)
    shared = BackupRetention(
        backup_root=service.backup_root, runtime_root=service.runtime_root,
        database_path=service.database_path, source_root=service.source_root,
        staging_root=service.backup_root,
    )
    staging = shared.staging_root / "build-staging"
    staging.mkdir()
    expired = [shared.staging_root / "release.ABC123", staging / "release.ABC124"]
    for path in expired:
        path.mkdir()
        _age(path, NOW - timedelta(days=4))
    recent = _backup(shared, NOW - timedelta(hours=2))

    assert shared.prune(now=NOW, dry_run=False, active_paths=())["deleted"] == 2
    assert all(not path.exists() for path in expired)
    assert recent.exists()


def test_daily_backup_is_verified_and_reused(tmp_path: Path) -> None:
    service = _service(tmp_path)
    service.database_path.parent.mkdir(parents=True)
    with closing(sqlite3.connect(service.database_path)) as database:
        database.executescript("CREATE TABLE alembic_version(version_num TEXT);"
                               "INSERT INTO alembic_version VALUES ('test_head');"
                               "CREATE TABLE schema_versions(version TEXT);"
                               "INSERT INTO schema_versions VALUES ('test_version');")
    now = datetime.now(UTC)
    assert service.ensure_daily_backup(now) is True
    assert service.ensure_daily_backup(now) is False
    backups = list(service.backup_root.glob("*.db"))
    assert len(backups) == 1 and backups[0].stat().st_mode & 0o777 == 0o600


def test_backup_failure_prevents_pruning(tmp_path: Path, monkeypatch):
    service = _service(tmp_path)
    monkeypatch.setattr(retention_module, "active_filesystem_paths", lambda: ())
    monkeypatch.setattr(service, "_prune_locked", lambda **kwargs: pytest.fail("must not prune"))
    # No live database exists; the online backup must fail before pruning starts.
    with pytest.raises(DataContractError, match="source database does not exist"):
        service.run(dry_run=False)


@pytest.mark.parametrize("probe_fails", [False, True])
def test_pruning_rechecks_paths_opened_after_backup_starts(
    tmp_path: Path, monkeypatch, probe_fails: bool,
) -> None:
    service = _service(tmp_path)
    old = NOW - timedelta(days=150)
    newly_opened = _backup(service, old, "release")
    unused = _backup(service, old - timedelta(days=1), "release")
    for hours in (2, 3, 4):
        _backup(service, NOW - timedelta(hours=hours), "release")

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    backup_started = False

    def back_up(_now):
        nonlocal backup_started
        backup_started = True
        return True

    def scan():
        if not backup_started:
            return ()
        if probe_fails:
            raise subprocess.CalledProcessError(1, ["synthetic-probe"])
        return (str(newly_opened / "saved.txt"),)

    monkeypatch.setattr(retention_module, "datetime", Clock)
    monkeypatch.setattr(retention_module, "active_filesystem_paths", scan)
    monkeypatch.setattr(service, "ensure_daily_backup", back_up)
    if probe_fails:
        with pytest.raises(subprocess.CalledProcessError):
            service.run(dry_run=False)
        assert unused.exists()
    else:
        assert service.run(dry_run=False)["deleted"] == 1
        assert not unused.exists()
    assert newly_opened.exists()


def test_probe_failure_is_redacted_and_never_runs_backup_or_prune(
    tmp_path: Path, monkeypatch, capsys,
):
    service = _service(tmp_path)
    monkeypatch.setattr(cli, "_retention", lambda args: service)

    def fail():
        raise subprocess.CalledProcessError(1, ["fake-secret"], output="private-content")

    monkeypatch.setattr(retention_module, "active_filesystem_paths", fail)
    monkeypatch.setattr(service, "ensure_daily_backup", lambda *a: pytest.fail("must not back up"))
    with pytest.raises(SystemExit):
        cli.main(["run"])
    output = capsys.readouterr().out
    assert "private-content" not in output and "fake-secret" not in output
    receipt = service.runtime_root / "data/state/backup-retention/last-run.json"
    assert json.loads(receipt.read_text())["status"] == "BACKUP_RETENTION_FAILED"
    assert receipt.stat().st_mode & 0o777 == 0o600


def test_scheduler_pins_policy_and_interpreter_without_bootstrapping(tmp_path: Path, monkeypatch):
    service = _service(tmp_path)
    executable = tmp_path / ".venv/bin/python"
    payload = cli._launchd_payload(service, executable)
    assert payload["ProgramArguments"][:4] == [
        str(executable), "-m", "interfaces.cli.backup_retention", "run",
    ]
    assert payload["StartInterval"] == 3600 and payload["RunAtLoad"] is True
    parsed = cli._parser().parse_args(payload["ProgramArguments"][3:])
    assert asdict(cli._retention(parsed).policy) == asdict(service.policy)
    monkeypatch.setattr(maintenance, "build_default_application",
                        lambda: pytest.fail("must not build providers"))
    calls = []
    monkeypatch.setattr(cli, "main", lambda args: calls.append(args))
    maintenance.main(["backup-retention", "preview"])
    assert calls == [["preview"]]


def test_install_and_uninstall_persist_only_explicit_policy(tmp_path: Path, monkeypatch, capsys):
    import plistlib

    service = _service(tmp_path)
    monkeypatch.setattr(cli, "_retention", lambda args: service)
    plist = tmp_path / "LaunchAgents/retention.plist"
    monkeypatch.setattr(cli, "PLIST_PATH", plist)
    commands = []

    def launch(*args):
        commands.append(args)
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(cli, "_launchctl", launch)
    cli.main(["install"])
    assert json.loads(capsys.readouterr().out)["status"] == "INSTALLED"
    payload = plistlib.loads(plist.read_bytes())
    assert payload["Label"] == cli.LABEL and plist.stat().st_mode & 0o777 == 0o600
    assert "EnvironmentVariables" not in payload
    cli.main(["uninstall"])
    assert not plist.exists() and commands[-1][0] == "bootout"


@pytest.mark.parametrize("value", [0, -1, 4000, True])
def test_invalid_retention_values_are_rejected(value):
    with pytest.raises(DataContractError, match="retention values"):
        BackupRetentionPolicy(recent=value)


def test_activation_is_atomic_across_processes_and_recovers_an_interrupted_switch(tmp_path):
    import multiprocessing
    from unittest.mock import patch

    service = _service(tmp_path)
    console = service.source_root / "console"
    for name in ("old", "new"):
        build = console / f".next-release-{name}"
        assets = build / "static" / name
        assets.mkdir(parents=True)
        (build / "BUILD_ID").write_text(name)
        (assets / "_buildManifest.js").write_text(name)
    service.activate_web_build(".next-release-old")
    context = multiprocessing.get_context("fork")
    ready = context.Event()
    def pause(*args):
        ready.set()
        context.Event().wait(20)
    def interrupted():
        with patch.object(os, "replace", pause):
            service.activate_web_build(".next-release-new")
    process = context.Process(target=interrupted)
    process.start()
    try:
        assert ready.wait(5)
        assert service.run(dry_run=False)["status"] == "ALREADY_RUNNING"
        assert (console / ".next/static/old/_buildManifest.js").read_text() == "old"
    finally:
        process.terminate()
        process.join(5)
    assert not process.is_alive()
    service.activate_web_build(".next-release-new")
    assert (console / ".next/static/new/_buildManifest.js").read_text() == "new"
    assert not (console / ".next-activation-pending").is_symlink()


def test_activation_cannot_publish_expiring_target_after_prunes_last_check(tmp_path):
    import multiprocessing
    import shutil
    from unittest.mock import patch

    service = _service(tmp_path)
    console = service.source_root / "console"
    names = [f".next-release-{i}" for i in range(4)]
    for i, name in enumerate(names):
        root = console / name
        assets = root / "static" / name[1:]
        assets.mkdir(parents=True)
        (assets / "_buildManifest.js").write_text(name)
        (root / "BUILD_ID").write_text(name[1:])
        for item in [*root.rglob("*"), root]:
            _age(item, NOW - timedelta(days=i + 2))
    service.activate_web_build(names[0])
    ctx = multiprocessing.get_context("fork")
    ready, resume = ctx.Event(), ctx.Event()
    def prune():
        original = shutil.rmtree
        def remove(path):
            if path == console / names[-1]:
                ready.set()
                assert resume.wait(10)
            original(path)
        remove.avoids_symlink_attacks = original.avoids_symlink_attacks
        with patch.object(shutil, "rmtree", remove):
            service.prune(now=NOW, dry_run=False, active_paths=())
    worker = ctx.Process(target=prune)
    worker.start()
    try:
        assert ready.wait(5)
        with pytest.raises(BlockingIOError):
            service.activate_web_build(names[-1])
    finally:
        resume.set()
        worker.join(5)
        if worker.is_alive():
            worker.terminate()
            worker.join(5)
    assert worker.exitcode == 0 and not (console / names[-1]).exists()
    assert (console / ".next/static" / names[0][1:] / "_buildManifest.js").read_text() == names[0]
