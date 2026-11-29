"""Explicit Catalyst Agenda Provider synchronization CLI."""

from __future__ import annotations

import argparse
import asyncio
import json
from collections.abc import Sequence
from datetime import date, datetime

from application.dto.catalyst_agenda_sync import CatalystAgendaSyncInput
from domain.common.errors import TradingPartnerError
from interfaces.cli._lifecycle import application_container


async def _run(args: argparse.Namespace) -> int:
    async with application_container() as container:
        try:
            if args.command == "meeting-notices":
                index = await container.operations.catalyst_agenda_sync.meeting_notices(
                    args.instrument_id, start=args.start, end=args.end,
                    original_id=args.original_id, publication_cutoff=args.as_of,
                )
                print(json.dumps({"ok": True, **index.model_dump(mode="json")}, ensure_ascii=False))
                return 0
            if args.command == "status":
                receipt = container.operations.catalyst_agenda_sync.latest()
                print(
                    json.dumps(
                        {
                            "ok": receipt is not None,
                            "receipt": receipt.model_dump(mode="json") if receipt else None,
                            "error_codes": (
                                [] if receipt else ["CATALYST_AGENDA_SYNC_RECEIPT_MISSING"]
                            ),
                        },
                        ensure_ascii=False,
                        sort_keys=True,
                    )
                )
                return 0 if receipt is not None else 2
            request = CatalystAgendaSyncInput(
                instrument_ids=tuple(args.instrument_ids or ()),
                fred_release_ids=tuple(args.fred_release_ids or ()),
                window_days=args.window_days,
                as_of=args.as_of,
                idempotency_key=args.idempotency_key,
            )
            receipt = await container.operations.catalyst_agenda_sync.sync(request)
            payload: dict[str, object] = receipt.model_dump(mode="json")
            if args.notify:
                notification_batch = (
                    await container.operations.catalyst_agenda_notifications.enqueue_batch(
                        window_days=min(args.window_days, 30),
                        additional_limitations=receipt.limitation_codes,
                    )
                )
                payload["notifications"] = notification_batch.model_dump(mode="json")
            if args.flush:
                delivery = await container.operations.notifications.flush_pending()
                payload["delivery"] = delivery.model_dump(mode="json")
            print(
                json.dumps(
                    {"ok": receipt.status != "FAILED", **payload},
                    ensure_ascii=False,
                    sort_keys=True,
                )
            )
            return 0 if receipt.status != "FAILED" else 1
        except TradingPartnerError as exc:
            print(
                json.dumps(
                    {"ok": False, "error_codes": [exc.code], "execution_effect": False},
                    ensure_ascii=False,
                    sort_keys=True,
                )
            )
            return 1


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="trading-partner-catalyst-sync",
        description="Refresh Catalyst Agenda dates or look up official A-share meeting notices.",
    )
    subcommands = parser.add_subparsers(dest="command")
    sync = subcommands.add_parser("sync", help="Run one explicit Provider synchronization.")
    sync.add_argument(
        "--instrument-id",
        action="append",
        dest="instrument_ids",
        help="Durable US equity/ETF Instrument ID; repeatable. Empty uses durable scope.",
    )
    sync.add_argument(
        "--fred-release-id",
        action="append",
        type=int,
        dest="fred_release_ids",
        help="Positive FRED release ID; repeatable. Empty skips macro calendars.",
    )
    sync.add_argument("--window-days", type=int, default=30)
    sync.add_argument("--as-of", type=datetime.fromisoformat)
    sync.add_argument("--idempotency-key")
    sync.add_argument(
        "--notify",
        action="store_true",
        help="Queue one daily Agenda summary and material date/cancel changes.",
    )
    sync.add_argument(
        "--flush",
        action="store_true",
        help="Flush the generic Telegram Outbox after synchronization.",
    )
    subcommands.add_parser(
        "status", help="Read the latest durable receipt without Provider access."
    )
    notices = subcommands.add_parser(
        "meeting-notices", help="Look up CNINFO meeting documents by Shanghai disclosure date."
    )
    notices.add_argument("--instrument-id", required=True)
    notices.add_argument("--start", type=date.fromisoformat, required=True)
    notices.add_argument("--end", type=date.fromisoformat, required=True)
    notices.add_argument("--as-of", type=datetime.fromisoformat, help="Aware publication cutoff.")
    notices.add_argument(
        "--original-id", help="Verify postponement or cancellation against this PDF.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> None:
    args = _parser().parse_args(argv)
    args.command = args.command or "sync"
    raise SystemExit(asyncio.run(_run(args)))


if __name__ == "__main__":
    main()
