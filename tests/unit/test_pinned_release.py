"""A release cannot silently move owner state or switch the active selection on failure."""

import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import pytest


@pytest.fixture
def release(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    import pinned_release

    return pinned_release


def test_release_selection_preserves_previous_when_validation_fails(tmp_path, monkeypatch, release):
    store = tmp_path / "store"
    store.mkdir()
    for name in ("a", "b", "broken"):
        (store / name).mkdir()
    db = tmp_path / "test.db"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("CREATE TABLE alembic_version (version_num TEXT)")
        conn.execute("INSERT INTO alembic_version VALUES ('supported')")
    monkeypatch.setattr(release, "_check_runtime", lambda *args: None)
    monkeypatch.setattr(
        release,
        "verify",
        lambda _, target: {"head": "future" if target["name"] == "broken" else "supported"},
    )

    def activate(name, expected):
        return release.select_release(
            store, expected, name=name, digest=name * 64, database=db, runtime=tmp_path
        )

    first = activate("a", "empty")
    with pytest.raises(ValueError, match="changed"):
        activate("b", "stale")
    with pytest.raises(ValueError, match="Incompatible"):
        activate("broken", first["digest"])
    assert json.loads((store / "selection.json").read_text())["active"] == first
    second = activate("b", first["digest"])
    for job in (
        "web",
        "monitor",
        "post-market",
        "daily",
        "weekly",
        "monthly",
        "api",
        "mcp",
        "activity",
        "post-market-sync",
        "weekly-export",
    ):
        cwd, argv, env = release.command(store, job)
        assert cwd.is_relative_to(store / "b")
        assert Path(argv[0]).is_relative_to(store / "b")
        assert "uv" not in argv
        assert ("TP_PINNED_DATABASE" in env) == (job != "web")
    assert release.select_release(store, second["digest"]) == first
    assert release.command(store, "api")[0] == store / "a"


def test_inventory_detects_dependency_drift_and_owner_state(tmp_path, release):
    root = tmp_path / "candidate"
    for name in (
        "src/bootstrap.py",
        "pyproject.toml",
        "uv.lock",
        ".venv/pyvenv.cfg",
        "bin/node",
        "migrations/env.py",
        "config/vendor_chains.default.yaml",
        "console/package-lock.json",
        "console/node_modules/next/dist/bin/next",
        "console/.next/BUILD_ID",
        "console/.next/static/build/_buildManifest.js",
        "src/application/ports/database.py",
    ):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            "build"
            if not name.endswith("database.py")
            else 'CURRENT_MIGRATION_HEAD: str = "sample"'
        )
    (root / "bin/node").chmod(0o700)
    python = root / ".venv/bin/python"
    python.parent.mkdir()
    python.symlink_to(sys.executable)
    manifest = root / "release.json"
    manifest.write_text(json.dumps(release._inventory(root)))
    identity = {"name": "candidate", "digest": release._sha(manifest)}
    assert release.verify(tmp_path, identity)["head"] == "sample"
    (root / "console/node_modules/next/dist/bin/next").write_text("changed")
    with pytest.raises(ValueError, match="changed"):
        release.verify(tmp_path, identity)
    (root / "runtime.env").touch()
    with pytest.raises(ValueError, match="Owner state"):
        release.verify(tmp_path, identity)
    with pytest.raises(ValueError, match="Invalid"):
        release._slot(tmp_path, "../other")


def test_pinned_configuration_rejects_environment_drift_and_unprotected_files(
    tmp_path, monkeypatch
):
    from domain.common.errors import ConfigurationError
    from infrastructure.config.settings import AppSettings
    from interfaces.cli.initialize import _write_new_env

    file = tmp_path / "runtime.env"
    database = tmp_path / "synthetic.db"
    _write_new_env(file, database_path=database)
    monkeypatch.setenv("RUNTIME_ROOT", str(tmp_path))
    monkeypatch.setenv("TP_PINNED_DATABASE", str(database))
    monkeypatch.setenv("DATABASE_URL", "sqlite:///ignored.db")
    assert AppSettings.load().database_url == "sqlite:///" + str(database)
    monkeypatch.setenv("TP_PINNED_DATABASE", str(tmp_path / "different.db"))
    with pytest.raises(ConfigurationError, match="identity"):
        AppSettings.load()
    file.chmod(0o644)
    with pytest.raises(ConfigurationError, match="owner-only"):
        AppSettings.load()


@pytest.mark.parametrize("days", [28, 29, 30, 31])
def test_read_only_activity_accepts_each_calendar_month_length(
    release,
    tmp_path,
    monkeypatch,
    days,
):
    def select(store, role):
        assert role == "activity"
        return store, ["python", *release._ROLES[role]], {}

    calls = []
    monkeypatch.setattr(release, "command", select)
    monkeypatch.setattr(release.os, "chdir", lambda cwd: None)
    monkeypatch.setattr(release.os, "execve", lambda cmd, argv, env: calls.append(argv))
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "release",
            str(tmp_path),
            "run",
            "activity",
            "--through",
            "2026-10-31",
            "--days",
            str(days),
        ],
    )
    release.main()
    assert calls == [
        [
            "python",
            "interfaces.cli.trade_retro",
            "activity",
            "--summary",
            "--through",
            "2026-10-31",
            "--days",
            str(days),
        ]
    ]


def test_release_inputs_reject_missing_or_branching_migrations(tmp_path, release):
    from check_release_inputs import migration_head

    marker = tmp_path / "src/application/ports/database.py"
    marker.parent.mkdir(parents=True)
    marker.write_text('CURRENT_MIGRATION_HEAD: str = "two"')
    versions = tmp_path / "migrations/versions"
    versions.mkdir(parents=True)
    (versions / "two.py").write_text('revision = "two"\ndown_revision = "one"')
    with pytest.raises(ValueError, match="Missing"):
        migration_head(tmp_path)
    (versions / "one.py").write_text('revision = "one"\ndown_revision = None')
    assert migration_head(tmp_path) == "two"
    (versions / "side.py").write_text('revision = "extra"\ndown_revision = "one"')
    with pytest.raises(ValueError, match="cover"):
        migration_head(tmp_path)
    (versions / "side.py").write_text('revision = 42\ndown_revision = "one"')
    with pytest.raises(ValueError, match="identifier"):
        migration_head(tmp_path)
