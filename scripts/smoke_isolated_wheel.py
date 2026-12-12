#!/usr/bin/env python3
"""Isolated wheel smoke for the installed application and public MCP surface.

Build a wheel, install it into a temp venv *outside* the repo, set required
process environment keys, call ``AppSettings.load()`` (installed
layout — no implicit cwd ``.env``), assert packaged resource resolution,
``build_application``, health diagnostics, and the exact public tool inventory.

Import-only or constructor-only checks are insufficient — the real console/MCP
startup path uses ``AppSettings.load()`` under an installed layout.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import venv
from contextlib import closing
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

from interfaces.cli.initialize import migration_script_location

PROJECT_ROOT = Path(__file__).resolve().parents[1]

PROBE_SCRIPT = r"""
from __future__ import annotations

import asyncio
import os
import socket
from importlib.util import find_spec
from pathlib import Path

def forbid_network(*args, **kwargs):
    raise AssertionError("isolated wheel probe must not contact the network")
socket.socket.connect = forbid_network
socket.socket.connect_ex = forbid_network

from bootstrap import build_application
from domain.common.enums import AppEnvironment, LogLevel
import infrastructure.config.settings as settings_module
from infrastructure.config.settings import (
    PACKAGED_A_SHARE_TRADING_CALENDAR_PATH,
    PACKAGED_CNINFO_ORG_MAP_PATH,
    PACKAGED_VENDOR_CHAIN_PATH,
    AppSettings,
)
from infrastructure.providers.a_share.cninfo_org_map import load_cninfo_org_map
from interfaces.mcp.server import PUBLIC_TOOL_NAMES, create_capability_registry, create_mcp_server

# A core wheel must stay usable without heavyweight capability extras.
for optional_module in (
    "matplotlib", "moomoo", "pypdf", "schwab", "talib", "numpy", "pandas",
    "yfinance", "exchange_calendars", "curl_cffi",
):
    assert find_spec(optional_module) is None, optional_module
for optional_module in ("opentelemetry.sdk", "opentelemetry.exporter"):
    assert find_spec(optional_module) is None, optional_module

from domain.common.errors import ProviderNotConfigured
from infrastructure.technical import TALibIndicatorEngine
try:
    TALibIndicatorEngine().analyze((), interval="1d")
except ProviderNotConfigured as error:
    assert error.details["extra"] == "technical"
else:
    raise AssertionError("missing technical extra must fail explicitly")

from datetime import UTC, datetime
from infrastructure.calendars.us_market_session_calendar import XnysMarketSessionCalendar
try:
    XnysMarketSessionCalendar().session_at(datetime(2026, 10, 1, 18, tzinfo=UTC))
except ProviderNotConfigured as error:
    assert error.details["extra"] == "market-data"
else:
    raise AssertionError("missing market extra must not invent a trading session")

# Installed layout: packaged YAML must be present next to infrastructure.config.
assert PACKAGED_VENDOR_CHAIN_PATH.is_file(), (
    f"packaged vendor chain missing: {PACKAGED_VENDOR_CHAIN_PATH}"
)
# E1 calendar fixture is packaged the same way; path only (no bootstrap wiring).
assert PACKAGED_A_SHARE_TRADING_CALENDAR_PATH.is_file(), (
    f"packaged A-share trading calendar missing: "
    f"{PACKAGED_A_SHARE_TRADING_CALENDAR_PATH}"
)
# E3 CNINFO org map: packaged force-include only (not bootstrap-wired).
assert PACKAGED_CNINFO_ORG_MAP_PATH.is_file(), (
    f"packaged CNINFO org map missing: {PACKAGED_CNINFO_ORG_MAP_PATH}"
)
# Public loader API against the packaged file; keys are 6-digit codes.
org_map = load_cninfo_org_map(PACKAGED_CNINFO_ORG_MAP_PATH)
for symbol, expected_org in (
    ("600519.SH", "gssh0600519"),
    ("000001.SZ", "gssz0000001"),
):
    code6 = symbol.split(".", 1)[0]
    assert org_map[code6] == expected_org, (symbol, org_map.get(code6), expected_org)

# Real console/MCP path: load from process environment only (no cwd .env).
settings = AppSettings.load()
assert settings.vendor_chain_path == PACKAGED_VENDOR_CHAIN_PATH.resolve(), (
    settings.vendor_chain_path,
    PACKAGED_VENDOR_CHAIN_PATH,
)
assert settings.app_name == "trading-partner-wheel-smoke"
assert settings.database_url.startswith("sqlite:///")
assert settings.runtime_root == Path(os.environ["RUNTIME_ROOT"]).resolve()
assert settings.paths.data == settings.runtime_root / "data"
assert settings.schwab_token_path.is_relative_to(settings.paths.secrets)
assert settings.observation_inbox_dir.is_relative_to(settings.paths.observations)
packaged_checkpoint = (
    Path(settings_module.__file__).resolve().parent / "account_basis_checkpoints.yaml"
)
assert not packaged_checkpoint.exists()

# Optional constructor sanity: packaged default still resolves without kwargs env.
ctor = AppSettings(
    _env_file=None,  # type: ignore[call-arg]
    app_name="ctor-check",
    app_env=AppEnvironment.TEST,
    log_level=LogLevel.INFO,
    database_url=settings.database_url,
    mcp_server_name="ctor-check",
    default_timezone="UTC",
    provider_timeout_seconds=5.0,
)
assert ctor.vendor_chain_path == PACKAGED_VENDOR_CHAIN_PATH.resolve()

container = build_application(settings)
try:
    health = container.services.health.check()
    assert health.ok is True, health
    assert health.data is not None

    server = create_mcp_server(container)
    names = {tool.name for tool in asyncio.run(server.list_tools())}
    assert names == set(PUBLIC_TOOL_NAMES), (len(names), sorted(names))
    assert names == PUBLIC_TOOL_NAMES

    from domain.common.enums import VendorId
    from domain.portfolio.enums import AccountEnvironment
    from domain.portfolio.models import AccountSnapshot
    from infrastructure.persistence.account_snapshot_repository import (
        SqlAlchemyAccountSnapshotRepository,
    )
    from sqlalchemy import event
    at = datetime(2026, 10, 1, tzinfo=UTC)
    SqlAlchemyAccountSnapshotRepository(container.resources.database.engine).append_account(
        AccountSnapshot("synthetic_snapshot", "synthetic_account", VendorId.SCHWAB,
                        AccountEnvironment.REAL, "USD", at, at, None, None, None, None,
                        (), (), False, ())
    )
    writes = []
    def capture(connection, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE")):
            writes.append(statement.split()[0])
    event.listen(container.resources.database.engine, "before_cursor_execute", capture)
    async def read_default_workflow():
        registry = create_capability_registry(container)
        for name, operation in (("view_get", "notes"), ("portfolio_get", "positions")):
            result = await registry.invoke(name, {"request": {"operation": operation}})
            assert result["ok"], result
        assert not writes, writes
    asyncio.run(read_default_workflow())
finally:
    container.close()

print("ISOLATED_WHEEL_SMOKE_OK")
"""


def _run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=cwd, env=env, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Use cached uv packages only")
    parser.add_argument("--wheel", type=Path, help="Verify this prebuilt Trading Partner wheel")
    args = parser.parse_args()
    if args.wheel and (not args.wheel.is_file() or not args.wheel.match("trading_partner-*.whl")):
        parser.error("--wheel must point to an existing Trading Partner wheel")
    if args.offline and not shutil.which("uv"):
        parser.error("--offline requires uv; no network fallback is attempted")
    work = Path(tempfile.mkdtemp(prefix="tp-wheel-smoke-"))
    # Ensure the isolated tree is outside the project root.
    assert not work.is_relative_to(PROJECT_ROOT), work
    try:
        dist_dir = work / "dist"
        venv_dir = work / "venv"
        dist_dir.mkdir()

        # Prefer uv when available (project standard); fall back to pip+build.
        if args.wheel is not None:
            wheel = args.wheel.resolve()
        elif shutil.which("uv"):
            _run(
                ["uv", "build", "--wheel", "--out-dir", str(dist_dir)]
                + (["--offline"] if args.offline else []),
                cwd=PROJECT_ROOT,
            )
        else:
            _run(
                [sys.executable, "-m", "pip", "wheel", ".", "-w", str(dist_dir), "--no-deps"],
                cwd=PROJECT_ROOT,
            )

        if args.wheel is None:
            (wheel,) = dist_dir.glob("trading_partner-*.whl")
        print(f"wheel={wheel}", flush=True)

        venv.create(venv_dir, with_pip=not args.offline, clear=True)
        if sys.platform == "win32":
            python = venv_dir / "Scripts" / "python.exe"
        else:
            python = venv_dir / "bin" / "python"

        # Install only the wheel — no editable, no PYTHONPATH into the repo.
        if args.offline:
            _run(["uv", "pip", "install", "--offline", "--python", str(python), str(wheel)])
        else:
            _run([str(python), "-m", "pip", "install", "--upgrade", "pip"])
            _run([str(python), "-m", "pip", "install", str(wheel)])

        if sys.platform == "win32":
            init_command = venv_dir / "Scripts" / "trading-partner-init.exe"
            notes_cookie_command = venv_dir / "Scripts" / "trading-partner-moomoo-notes-cookie.exe"
            post_market_automation_command = (
                venv_dir / "Scripts" / "trading-partner-us-post-market-automation.exe"
            )
        else:
            init_command = venv_dir / "bin" / "trading-partner-init"
            notes_cookie_command = venv_dir / "bin" / "trading-partner-moomoo-notes-cookie"
            post_market_automation_command = (
                venv_dir / "bin" / "trading-partner-us-post-market-automation"
            )
        missing_commands = tuple(
            path
            for path in (notes_cookie_command, post_market_automation_command)
            if not path.is_file()
        )
        if missing_commands:
            print(
                f"installed operational commands are missing: {missing_commands}",
                file=sys.stderr,
            )
            return 1
        runtime_home = work / "runtime"
        init_result = subprocess.run(
            [
                str(init_command),
                "--runtime-home",
                str(runtime_home),
                "--json",
            ],
            cwd=work,
            env={k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "TMPDIR") if k in os.environ},
            capture_output=True,
            text=True,
            check=False,
        )
        sys.stdout.write(init_result.stdout)
        sys.stderr.write(init_result.stderr)
        if init_result.returncode != 0:
            return init_result.returncode
        init_receipt = json.loads(init_result.stdout)
        if Path(init_receipt["mcp_command"]).resolve().parent != init_command.resolve().parent:
            print(
                f"init returned a non-isolated MCP command: {init_receipt['mcp_command']}",
                file=sys.stderr,
            )
            return 1
        runtime_db = runtime_home / "trading_partner.db"
        with closing(sqlite3.connect(runtime_db)) as connection:
            revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()
        alembic_config = Config()
        alembic_config.set_main_option("script_location", str(migration_script_location()))
        expected_heads = tuple(ScriptDirectory.from_config(alembic_config).get_heads())
        if revision is None or revision[0] not in expected_heads or len(expected_heads) != 1:
            print(f"unexpected packaged migration head: {revision}", file=sys.stderr)
            return 1

        # Allowlist excludes inherited provider credentials and settings overrides.
        env = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "TMPDIR") if k in os.environ}

        # Required process env for installed AppSettings.load() (console/MCP path).
        db_path = runtime_db
        env.update(
            {
                "APP_NAME": "trading-partner-wheel-smoke",
                "APP_ENV": "test",
                "LOG_LEVEL": "INFO",
                "DATABASE_URL": f"sqlite:///{db_path}",
                "MCP_SERVER_NAME": "trading-partner-wheel-smoke",
                "DEFAULT_TIMEZONE": "UTC",
                "PROVIDER_TIMEOUT_SECONDS": "5.0",
                "RUNTIME_ROOT": str(runtime_home),
            }
        )

        # Run probe with cwd outside the repo so relative config cannot leak.
        outside_cwd = work / "cwd"
        outside_cwd.mkdir()
        # Plant a decoy cwd .env that must be ignored under installed layout.
        (outside_cwd / ".env").write_text(
            "APP_NAME=from-cwd-must-not-win\n",
            encoding="utf-8",
        )
        result = subprocess.run(
            [str(python), "-c", PROBE_SCRIPT],
            cwd=str(outside_cwd),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
        if result.returncode != 0:
            return result.returncode
        if "ISOLATED_WHEEL_SMOKE_OK" not in result.stdout:
            print("smoke probe did not print success marker", file=sys.stderr)
            return 1
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
