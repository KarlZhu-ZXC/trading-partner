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

    from infrastructure.persistence.metadata import Base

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
