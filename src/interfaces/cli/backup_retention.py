"""Token-free backup retention scheduler; no application/provider bootstrap."""

from __future__ import annotations

import argparse
import json
import os
import plistlib
import sqlite3
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path

from application.dto.backup_retention import BackupRetentionPolicy
from application.ports.backup_retention import BackupRetentionRuntime
from composition_root.backup_retention import build_backup_retention
from domain.common.errors import TradingPartnerError

LABEL = "com.trading-partner.backup-retention"
PLIST_PATH = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="trading-partner-maintenance backup-retention")
    parser.add_argument(
        "command", choices=("preview", "run", "install", "status", "uninstall",
                            "pin-web-build", "activate-web-build"),
    )
    parser.add_argument("build_name", nargs="?", help="Existing Console build name.")
    parser.add_argument("--runtime-root", type=Path)
    parser.add_argument("--source-root", type=Path)
    parser.add_argument("--backup-root", type=Path)
    parser.add_argument("--database-path", type=Path)
    parser.add_argument("--staging-root", type=Path)
    for key, default in asdict(BackupRetentionPolicy()).items():
        parser.add_argument("--" + key.replace("_", "-"),
                            type=str if key == "timezone" else int, default=default)
    return parser


def _retention(args: argparse.Namespace) -> BackupRetentionRuntime:
    return build_backup_retention(
        runtime_root=args.runtime_root, database_path=args.database_path,
        source_root=args.source_root, backup_root=args.backup_root, staging_root=args.staging_root,
        policy=BackupRetentionPolicy(**{key: getattr(args, key)
                                       for key in asdict(BackupRetentionPolicy())}),
    )


def _write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(payload, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
            temporary.chmod(0o600)
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def _arguments(retention: BackupRetentionRuntime) -> list[str]:
    arguments = []
    for key in ("runtime_root", "source_root", "backup_root", "database_path", "staging_root"):
        value = getattr(retention, key)
        if value is not None:
            arguments.extend(["--" + key.replace("_", "-"), str(value)])
    for key, value in asdict(retention.policy).items():
        arguments.extend(["--" + key.replace("_", "-"), str(value)])
    return arguments


def _launchd_payload(retention: BackupRetentionRuntime, executable: Path) -> dict[str, object]:
    return {
        "Label": LABEL,
        # Keep the venv executable path; resolving its symlink would discard the venv.
        "ProgramArguments": [str(executable), "-m", "interfaces.cli.backup_retention",
                             "run", *_arguments(retention)],
        "WorkingDirectory": str(retention.runtime_root),
        "RunAtLoad": True, "StartInterval": 3600,
        "ProcessType": "Background", "LowPriorityIO": True, "Nice": 10,
        "StandardOutPath": "/dev/null", "StandardErrorPath": "/dev/null",
    }


def _launchctl(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["/bin/launchctl", *arguments], capture_output=True,
                          text=True, check=False, timeout=15)


def main(argv: Sequence[str] | None = None) -> None:
    parser = _parser()
    args = parser.parse_args(argv)
    if (args.command in {"pin-web-build", "activate-web-build"}) != (args.build_name is not None):
        parser.error("A build name is required only for pin-web-build or activate-web-build")
    try:
        retention = _retention(args)
    except (OSError, ValueError, TradingPartnerError):
        raise SystemExit("BACKUP_RETENTION_CONFIG_INVALID") from None
    if args.command in {"pin-web-build", "activate-web-build"}:
        try:
            if args.command == "pin-web-build":
                retention.pin_web_build(args.build_name)
                status = "WEB_BUILD_PINNED"
            else:
                retention.activate_web_build(args.build_name)
                status = "WEB_BUILD_ACTIVATED"
        except BlockingIOError:
            raise SystemExit("BACKUP_RETENTION_BUSY") from None
        except (OSError, TradingPartnerError):
            failure = ("WEB_BUILD_PIN_FAILED" if args.command == "pin-web-build"
                       else "WEB_BUILD_ACTIVATION_FAILED")
            raise SystemExit(failure) from None
        print(json.dumps({"status": status, "build_name": args.build_name}))
        return
    receipt_path = retention.runtime_root / "data/state/backup-retention/last-run.json"
    domain = f"gui/{os.getuid()}"
    if args.command == "install":
        if not retention.available():
            raise SystemExit("BACKUP_ROOT_UNAVAILABLE")
        PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
        payload = _launchd_payload(retention, Path(sys.executable).absolute())
        PLIST_PATH.write_bytes(plistlib.dumps(payload, sort_keys=True))
        PLIST_PATH.chmod(0o600)
        _launchctl("bootout", domain, str(PLIST_PATH))
        if _launchctl("bootstrap", domain, str(PLIST_PATH)).returncode:
            raise SystemExit("BACKUP_RETENTION_INSTALL_FAILED")
        print(json.dumps({"status": "INSTALLED", "label": LABEL,
                          "policy": asdict(retention.policy)}))
        return
    if args.command == "uninstall":
        _launchctl("bootout", domain, str(PLIST_PATH))
        PLIST_PATH.unlink(missing_ok=True)
        print(json.dumps({"status": "UNINSTALLED", "label": LABEL}))
        return
    if args.command == "status":
        loaded = _launchctl("print", f"{domain}/{LABEL}").returncode == 0
        last = json.loads(receipt_path.read_text()) if receipt_path.is_file() else None
        print(json.dumps({"loaded": loaded, "last_run": last}))
        return
    try:
        receipt = retention.run(dry_run=args.command == "preview")
    except (OSError, ValueError, TradingPartnerError, sqlite3.Error, subprocess.SubprocessError):
        # Never persist process output, SQLite messages, file contents or credentials.
        receipt = {"status": "BACKUP_RETENTION_FAILED", "checked_at": datetime.now(UTC).isoformat(),
                   "dry_run": args.command == "preview", "deleted": 0}
    receipt["policy"] = asdict(retention.policy)
    if args.command == "run" and receipt["status"] != "ALREADY_RUNNING":
        _write_json(receipt_path, receipt)
    print(json.dumps(receipt, sort_keys=True))
    if receipt["status"] not in {"OK", "BACKUP_ROOT_UNAVAILABLE", "ALREADY_RUNNING"}:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
