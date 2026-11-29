"""Local database backup, retention preview, and maintenance status CLI."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Sequence
from datetime import UTC, date, datetime, time
from typing import Any

from bootstrap import build_default_application
from domain.common.enums import VendorId
from interfaces.cli import backup_retention


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="trading-partner-maintenance")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status", help="Show storage, backup, and retention status.")
    commands.add_parser("backup", help="Create and verify an owner-only SQLite backup.")
    commands.add_parser("backup-retention", help="Preview, run or schedule backup retention.")
    prune = commands.add_parser("prune-cache", help="Preview or apply expired-cache cleanup.")
    prune.add_argument("--retention-days", type=int, default=30)
    prune.add_argument(
        "--apply",
        action="store_true",
        help="Delete matching expired cache rows; omission is a dry run.",
    )
    equity = commands.add_parser("backfill-daily-equity", help="Project missing saved broker NAVs.")
    equity.add_argument("--provider", type=VendorId, choices=(VendorId.SCHWAB, VendorId.MOOMOO),
                        required=True)
    equity.add_argument("--apply", action="store_true", help="Save the projected rows.")
    cash = commands.add_parser("reconcile-schwab-internal-cash",
                               help="Verify or correct saved Schwab cash classifications.")
    cash.add_argument("--apply", action="store_true", help="Save the verified classifications.")
    for command in (equity, cash):
        for date_flag in ("--start-date", "--end-date"):
            command.add_argument(
                date_flag, type=date.fromisoformat, required=True, help="UTC date.",
            )
    return parser


def main(argv: Sequence[str] | None = None) -> None:
    arguments = list(argv) if argv is not None else sys.argv[1:]
    if arguments and arguments[0] == "backup-retention":
        backup_retention.main(arguments[1:])
        return
    parser = _parser()
    args = parser.parse_args(arguments)
    if hasattr(args, "start_date") and args.start_date > args.end_date:
        parser.error("--start-date must be <= --end-date")
    container = build_default_application()
    try:
        payload: dict[str, Any]
        if args.command == "status":
            payload = container.operations.maintenance.status().model_dump(mode="json")
        elif args.command == "backup":
            payload = container.operations.maintenance.backup().model_dump(mode="json")
        elif args.command == "backfill-daily-equity":
            receipt = container.services.daily_equity.backfill_missing(
                provider=args.provider, start=datetime.combine(args.start_date, time.min, UTC),
                end=datetime.combine(args.end_date, time.max, UTC), apply=args.apply,
            )
            payload = {"mode": receipt.mode.value, "candidate_count": receipt.candidate_count,
                       "would_insert_count": receipt.would_insert_count,
                       "inserted_count": receipt.inserted_count,
                       "duplicate_count": receipt.duplicate_count}
        elif args.command == "reconcile-schwab-internal-cash":
            reconcile = container.services.account_transactions.reconcile_schwab_internal_cash
            payload = asyncio.run(reconcile(
                start=datetime.combine(args.start_date, time.min, UTC),
                end=min(
                    datetime.combine(args.end_date, time.max, UTC), container.context.clock.now(),
                ),
                apply=args.apply,
            ))
        else:
            payload = container.operations.maintenance.prune_expired_cache(
                retention_days=args.retention_days, dry_run=not args.apply
            ).model_dump(mode="json")
        print(json.dumps({"ok": True, **payload}, sort_keys=True))
    finally:
        container.close()


if __name__ == "__main__":
    main()
