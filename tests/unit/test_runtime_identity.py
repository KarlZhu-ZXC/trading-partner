"""Focused tests for safe Console source/build identity snapshots."""

from __future__ import annotations

from pathlib import Path

import pytest

from interfaces.console import runtime_identity
from interfaces.console.runtime_identity import build_runtime_identity, python_source_fingerprint


def test_runtime_identity_reports_schema_and_next_build_id(tmp_path: Path) -> None:
    console_root = tmp_path / "console"
    (console_root / ".next").mkdir(parents=True)
    (console_root / ".next" / "BUILD_ID").write_text("build-20260908_abc\n", encoding="utf-8")

    snapshot = build_runtime_identity(
        schema_actual_heads=("head-1",),
        schema_expected_head="head-1",
        source_root=tmp_path,
        console_root=console_root,
    )

    assert snapshot.schema_actual_heads == ("head-1",)
    assert snapshot.schema_expected_head == "head-1"
    assert snapshot.schema_compatible is True
    assert snapshot.next_build_id == "build-20260908_abc"
    assert snapshot.identity_basis == "on_disk"
    assert snapshot.application_version


def test_runtime_identity_marks_schema_mismatch_and_unknown_build(tmp_path: Path) -> None:
    console_root = tmp_path / "console"
    (console_root / ".next").mkdir(parents=True)
    (console_root / ".next" / "BUILD_ID").write_text("invalid build id\n", encoding="utf-8")

    snapshot = build_runtime_identity(
        schema_actual_heads=("old-head",),
        schema_expected_head="new-head",
        source_root=tmp_path,
        console_root=console_root,
    )

    assert snapshot.schema_compatible is False
    assert snapshot.next_build_id is None


def test_runtime_identity_uses_source_console_build_by_default(tmp_path: Path) -> None:
    console_root = tmp_path / "console"
    (console_root / ".next").mkdir(parents=True)
    (console_root / ".next" / "BUILD_ID").write_text("source-build", encoding="utf-8")

    snapshot = build_runtime_identity(
        schema_actual_heads=("head",),
        schema_expected_head="head",
        source_root=tmp_path,
    )

    assert snapshot.next_build_id == "source-build"


def test_runtime_identity_reports_loaded_checkout_from_another_checkout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    for checkout in ("loaded", "working"):
        root = tmp_path / checkout
        (root / "src").mkdir(parents=True)
        (root / "src/bootstrap.py").write_text(f"# {checkout}\n", encoding="utf-8")
        (root / "pyproject.toml").touch()
        (root / "console/.next").mkdir(parents=True)
        (root / "console/.next/BUILD_ID").write_text(checkout, encoding="utf-8")
    loaded = tmp_path / "loaded"
    monkeypatch.setattr(runtime_identity, "__file__", str(
        loaded / "src/interfaces/console/runtime_identity.py"
    ))
    monkeypatch.chdir(tmp_path / "working")
    assert python_source_fingerprint() == python_source_fingerprint(loaded)
    assert build_runtime_identity().next_build_id == "loaded"


def test_runtime_identity_detects_checkout_edit_without_exposing_runtime_files(tmp_path: Path):
    source = tmp_path / "src"
    source.mkdir()
    module = source / "bootstrap.py"
    module.write_text("VERSION = 'before'\n", encoding="utf-8")
    before = python_source_fingerprint(tmp_path)
    assert before is not None
    (tmp_path / ".env").write_text("SYNTHETIC_PRIVATE_VALUE=changed", encoding="utf-8")
    initial = build_runtime_identity(source_root=tmp_path, python_source_at_start=before)
    assert initial.python_source_changed_since_start is False
    module.write_text("VERSION = 'after'\n", encoding="utf-8")
    changed = build_runtime_identity(source_root=tmp_path, python_source_at_start=before)
    assert changed.python_source_changed_since_start is True
    assert changed.python_source_sha256_at_start == before
    assert changed.python_source_sha256_on_disk != before
