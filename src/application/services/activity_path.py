"""Reconstruct earlier operations without borrowing an account, currency or future reason."""

from collections import defaultdict
from datetime import datetime
from decimal import Decimal, localcontext
from typing import Any
from zoneinfo import ZoneInfo

from application.services.account_cash_flow_coverage import sum_ledger_amounts
from domain.portfolio.activity_review import Operation, OperationKey, local_day
from domain.portfolio.models import AccountTransaction


def predecessors(
    history: list[Operation], *, since: datetime,
) -> dict[OperationKey, tuple[Operation, ...]]:
    """Track earlier events, but materialize links only for visible operations."""
    paths: dict[tuple[object, ...], dict[str, Operation]] = defaultdict(dict)
    links: dict[OperationKey, tuple[Operation, ...]] = {}
    for op in reversed(history):
        fill = op.fills[0]
        scope = (fill.provider, fill.account_ref, fill.instrument_id, fill.currency)
        path = paths[scope]
        if op.ambiguity or not op.cycle or op.cash_management:
            path.clear()
            continue
        if op.action == "OPEN":
            path.clear()
        if op.action == "REENTER":
            close = path.get("CLOSE")
            if not close or not close.cycle or close.cycle.cycle_id != op.cycle.reentry_of_cycle_id:
                path.clear()
        if fill.occurred_at >= since:
            earlier = (p for p in path.values() if p.fills[-1].occurred_at < fill.occurred_at)
            links[op.key] = tuple(sorted(earlier, key=lambda p: p.fills[-1].occurred_at))
        if op.action == "REENTER":
            path.clear()
        path[op.action] = op
    return links


def gross(op: Operation) -> Decimal | None:
    amounts = []
    for fill in op.fills:
        if (
            fill.quantity is None
            or fill.price is None
            or not (fill.instrument_id or "").startswith(("equity:", "etf:"))
        ):
            return None
        with localcontext() as ctx:
            ctx.prec = max(
                ctx.prec, len(fill.quantity.as_tuple().digits) + len(fill.price.as_tuple().digits)
            )
            amounts.append(fill.quantity * fill.price)
    return sum_ledger_amounts(amounts)


def local_dates(fill: AccountTransaction) -> dict[str, str | None]:
    day = local_day(fill)
    return {
        "new_york": fill.occurred_at.astimezone(ZoneInfo("America/New_York")).isoformat(),
        "beijing": fill.occurred_at.astimezone(ZoneInfo("Asia/Shanghai")).isoformat(),
        "market_date": day.isoformat() if day else None,
    }


def statistics(operations: list[Operation]) -> list[dict[str, Any]]:
    groups = defaultdict(list)
    for op in operations:
        if not op.cash_management:
            first = op.fills[0]
            groups[first.instrument_id, first.currency].append(op)
    result = []
    for (instrument, currency), entries in sorted(groups.items()):
        amounts = [gross(op) for op in entries]
        signed = [
            row.quantity if row.side and row.side.value == "buy" else row.quantity.copy_negate()
            for op in entries
            for row in op.fills
            if row.quantity is not None
        ]
        result.append(
            {
                "instrument_id": instrument,
                "currency": currency,
                "fills": sum(len(op.fills) for op in entries),
                "operations": len(entries),
                "cycles": len(
                    {op.cycle.cycle_id for op in entries if op.cycle and not op.ambiguity}
                ),
                "uncertain": sum(bool(op.ambiguity) for op in entries),
                "net_traded_quantity": str(sum_ledger_amounts(signed)),
                "gross": (
                    None
                    if None in amounts
                    else str(sum_ledger_amounts([v for v in amounts if v is not None]))
                ),
            }
        )
    return sorted(result, key=lambda item: -item["operations"])
