"""Offline checks only. Never operate launchd or the installed database."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock

import pytest


@pytest.fixture
def modules(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    import release_readiness
    import release_switch

    return release_readiness, release_switch


def test_failed_console_activation_restores_previous_services(modules):
    _, switch = modules
    jobs, activate, restore = Mock(), Mock(side_effect=ValueError("drift")), Mock()
    with pytest.raises(ValueError, match="drift"):
        switch.transition(jobs, activate, restore, lambda previous: previous)
    restore.assert_called_once()
    jobs.start.assert_called_once()
    jobs.reset_mock()
    restore.reset_mock()
    switch.transition(jobs, Mock(), restore, lambda previous: not previous)
    jobs.start.assert_called_once()
    restore.assert_not_called()


def test_pinned_review_receipts_are_versioned_and_never_read_summary_content(
    tmp_path, monkeypatch, modules,
):
    import sys

    from interfaces.cli.review_receipt import ReviewReceipt

    readiness, _ = modules
    start = datetime.now(UTC) - timedelta(minutes=1)
    monkeypatch.setenv("RUNTIME_ROOT", str(tmp_path.resolve()))
    monkeypatch.setenv("TP_PINNED_DATABASE", "synthetic")
    monkeypatch.setattr(sys, "argv", ["test", "activity", "--days", "30", "--summary"])
    digest = "c" * 64
    for role, code in (("monthly", 0), ("monthly", 1), ("weekly", 0)):
        monkeypatch.setenv("TP_REVIEW_LAUNCH", role + ":" + digest)
        receipt = ReviewReceipt()
        receipt.warnings = True
        receipt.finish(code)
    now = datetime.now(UTC)
    report = readiness.review_launches(tmp_path.resolve(), start, now, now)
    assert report["counts_by_digest"]["monthly"] == {digest: {"WARNINGS": 1, "FAILED": 1}}
    assert not report["counts_by_digest"]["weekly"]
    assert not report["invalid"]
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in tmp_path.rglob("*.json"))


def test_audit_keeps_operational_exit_and_delivery_distinct(tmp_path, modules):
    from sqlalchemy import create_engine

    from infrastructure.persistence.orm import Base

    readiness, _ = modules
    path = tmp_path / "synthetic.db"
    engine = create_engine("sqlite:///" + str(path))
    Base.metadata.create_all(engine)
    engine.dispose()
    before = datetime(2026, 1, 1, tzinfo=UTC)
    after = before + timedelta(hours=1)
    assert readiness.audit(path, before, after, after)["state"] == "NO_RECEIPT"
    assert readiness.audit(path, after, after + timedelta(days=1), before)["state"] == "NOT_DUE"
    with closing(sqlite3.connect(path)) as db:
        db.execute(
            "INSERT INTO operational_job_runs VALUES "
            "('job','monitor.due','private','FAILED',1,'owner',?,?,?,?,?,NULL,'ERR',1)",
            [before.isoformat()] * 5,
        )
        db.commit()
    data = readiness.audit(path, before, after, after)
    assert data["runs"][0]["status"] == "FAILED"
    assert data["window_totals"]["delivery"] == {}
    assert "private" not in str(data)


def test_probe_checks_static_bytes_and_strict_identity(tmp_path, monkeypatch, modules):
    import hashlib
    import io
    import json
    from urllib.error import URLError

    readiness, _ = modules
    source = tmp_path / "src"
    source.mkdir()
    (source / "app.py").write_bytes(b"synthetic")
    digest = hashlib.sha256(b"app.py\0" + hashlib.sha256(b"synthetic").digest()).hexdigest()
    (tmp_path / "release.json").write_text(json.dumps({"build_id": "example", "head": "head"}))
    directory = tmp_path / "console/.next/static/example"
    directory.mkdir(parents=True)
    (directory / "_buildManifest.js").write_bytes(b"expected")
    state = dict(
        next_build_id="example", schema_compatible=True, schema_actual_heads=["head"],
        python_source_sha256_at_start=digest, python_source_sha256_on_disk=digest,
    )

    class Response(io.BytesIO):
        status = 200
        headers = {"X-Trading-Partner-Web-Build": "example"}

    def identity():
        return Response(json.dumps({"runtime_identity": state}).encode())

    opener = Mock()
    monkeypatch.setattr(readiness, "build_opener", lambda *_: opener)
    opener.open.side_effect = [identity(), Response(b"expected")]
    assert readiness.ready(tmp_path)
    for wrong in (b"expected-extra", b"ex", b"<html>Fallback</html>"):
        opener.open.side_effect = [identity(), Response(wrong)]
        assert readiness.probe_failure(tmp_path) == "STATIC_MISMATCH"
    state["schema_compatible"] = "false"
    opener.open.side_effect = [identity(), URLError("private diagnostic")]
    assert readiness.probe_failure(tmp_path) == "SCHEMA_MISMATCH"
    assert readiness.probe_failure(tmp_path) == "TEMPORARY_UNAVAILABLE"


def test_switch_only_rechecks_transient_probe_before_stopping_jobs(tmp_path, modules, monkeypatch):
    _, switch = modules
    probe = Mock(side_effect=["TEMPORARY_UNAVAILABLE", None, "BUILD_MISMATCH"])
    monkeypatch.setattr(switch, "probe_failure", probe)
    monkeypatch.setattr(switch.time, "sleep", lambda _: None)
    switch.check_current(tmp_path)
    assert probe.call_count == 2
    with pytest.raises(ValueError, match="BUILD_MISMATCH"):
        switch.check_current(tmp_path)
    assert probe.call_count == 3


def test_daily_backup_and_retirement_are_scoped(tmp_path, modules, monkeypatch):
    import release_daily as daily

    active, previous, retired = [
        {"name": "v1.0.0-" + letter * 8, "digest": letter * 64} for letter in "abc"
    ]
    store = tmp_path / "store"
    store.mkdir()
    for item in (active, previous, retired):
        (store / item["name"]).mkdir()
    db = tmp_path / "db"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("CREATE TABLE alembic_version(version_num TEXT)")
        conn.execute("INSERT INTO alembic_version VALUES ('test')")
    monkeypatch.setattr(daily.pinned, "verify", lambda *_: {"head": "test"})
    state = {"active": active, "previous": previous, "database": str(db)}
    daily.pinned._write(store / "selection.json", state)
    daily.backup(store, state, tmp_path / "backup")
    daily.pinned._check_schema(tmp_path / "backup/runtime.db", "test")
    root = store / retired["name"]
    monkeypatch.setattr(daily, "referenced", lambda _: True)
    daily.prune(store, retired)
    (root / ".keep").touch()
    monkeypatch.setattr(daily, "referenced", lambda _: False)
    for item in (active, previous, retired):
        daily.prune(store, item)
        assert (store / item["name"]).exists()
    (root / ".keep").unlink()
    daily.prune(store, retired)
    assert not root.exists()
