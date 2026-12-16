"""Descriptive cohorts of observed executions, with explicit units and sample coverage."""

from collections import Counter, defaultdict
from datetime import datetime, timedelta
from decimal import Decimal, localcontext
from typing import Any

from application.services.account_cash_flow_coverage import is_cash_transfer, sum_ledger_amounts
from application.services.activity_path import gross
from application.services.activity_reason_service import ReasonHistory, fill_scope
from domain.attribution.lot_matching import LongInventory
from domain.portfolio.activity_review import Operation, OperationKey
from domain.portfolio.enums import AccountTransactionKind as Kind
from domain.portfolio.enums import AccountTransactionSide, TradeCycleStatus
from domain.portfolio.models import AccountTransaction


def feedback(op: Operation, versions: ReasonHistory) -> dict[str, Any]:
    if not versions or op.cash_management:
        return {}
    versions_for_fill = versions.get(fill_scope(op.fills[0]))
    if not versions_for_fill or versions_for_fill[-1]["purpose"] == "WITHDRAWN":
        return {}
    return versions_for_fill[-1]


def trend(ops: list[Operation], versions: ReasonHistory) -> dict[str, Any]:
    active = [op for op in ops if not op.cash_management]
    saved = [feedback(op, versions) for op in active]
    return {
        "groups": len(active),
        "excluded_cash": len(ops) - len(active),
        "uncertain_groups": sum(bool(op.ambiguity) for op in active),
        "accounts": len({(op.fills[0].provider, op.fills[0].account_ref) for op in active}),
        "currencies": sorted({op.fills[0].currency for op in active if op.fills[0].currency}),
        "fills": sum(len(op.fills) for op in active),
        "with_reason": sum(bool(item) for item in saved),
        "purposes": dict(Counter(item["purpose"] for item in saved if item)),
        "plan": dict(Counter(item.get("adherence", "UNKNOWN") for item in saved)),
        "roles": dict(
            Counter(
                item.get("role")
                or (
                    {"LONG_TERM": "CORE", "TACTICAL": "TACTICAL", "HEDGE": "HEDGE"}.get(
                        item.get("purpose", ""), "UNKNOWN"
                    )
                )
                for item in saved
            )
        ),
        "known_path": sum(not op.ambiguity for op in active),
    }


def _cohorts(
    current: list[Operation], prior: list[Operation], actions: list[dict[str, Any]],
    versions: ReasonHistory,
) -> list[dict[str, Any]]:
    """Compare identical provider/account/currency scopes even when counts are equal."""
    groups: dict[tuple[str, str, str], dict[str, Any]] = {}
    for period, operations in (("current", current), ("previous", prior)):
        for i, op in enumerate(operations):
            if op.cash_management:
                continue
            first = op.fills[0]
            key = first.provider.value, first.account_ref, first.currency or ""
            if key not in groups:
                groups[key] = {
                    "provider": key[0], "account_ref": key[1], "currency": key[2],
                    "current": None, "previous": None, "sample_keys": [],
                }
            group = groups[key]
            if group[period] is None:
                group[period] = {
                    "groups": 0, "actions": Counter(), "process": Counter(), "plan": Counter(),
                }
            bucket = group[period]
            saved = feedback(op, versions)
            bucket["groups"] += 1
            bucket["actions"]["UNKNOWN" if op.ambiguity else op.action] += 1
            bucket["process"][saved.get("process") or "UNKNOWN"] += 1
            bucket["plan"][saved.get("adherence") or "UNKNOWN"] += 1
            if period == "current" and len(group["sample_keys"]) < 3:
                group["sample_keys"].append(actions[i]["review_key"])
    return list(groups.values())


def _scale_path(path: list[Operation], output: dict[OperationKey, dict[str, Any]]) -> None:
    """Compare a group's price with pre-group gross FIFO basis, no future prices or fees."""
    book = LongInventory()
    reductions = 0
    for op in path:
        if op.ambiguity or (amount := gross(op)) is None:
            return
        row = output.get(op.key)
        if row is not None:
            row["path_class"] = op.action
            if op.action == "ADD" and book.quantity > 0 and book.cost is not None:
                count = sum((f.quantity or Decimal(0) for f in op.fills), Decimal(0))
                diff = amount * book.quantity - book.cost * count
                row["path_class"] = "ADD_UP" if diff > 0 else "ADD_DOWN" if diff < 0 else "ADD_FLAT"
                row["prior_fifo_price"] = str(book.cost / book.quantity)
            if op.action in {"REDUCE", "CLOSE"} and reductions:
                row["path_class"] = "STAGED_EXIT"
        if op.action == "REDUCE":
            reductions += 1
        for fill in op.fills:
            if fill.quantity is None or fill.price is None:
                return
            if fill.side is AccountTransactionSide.BUY:
                book.buy(fill.quantity, fill.price, None)
            else:
                _, remaining = book.sell(fill.quantity)
                if remaining:
                    return


def studies(
    operations: list[Operation],
    current: list[Operation],
    prior: list[Operation],
    actions: list[dict[str, Any]],
    versions: ReasonHistory,
) -> dict[str, Any]:
    paths = defaultdict(list)
    output = {op.key: row for op, row in zip(current, actions, strict=True)}
    affected = {op.cycle.cycle_id for op in current if op.cycle and not op.cash_management}
    for op in reversed(operations):
        if op.cycle and op.cycle.cycle_id in affected:
            paths[op.cycle.cycle_id].append(op)
    with localcontext() as ctx:
        ctx.prec = max(ctx.prec, 64)
        for path in paths.values():
            _scale_path(path, output)
    process: Counter[tuple[str, str]] = Counter()
    returns: Counter[tuple[str, str, str]] = Counter()
    paths_count: Counter[str] = Counter()
    ratings: dict[str, set[str]] = defaultdict(set)
    adherence: dict[str, set[str]] = defaultdict(set)
    results: dict[str, str] = {}
    review_targets: list[str] = []
    repeats: dict[tuple[str, str, str, str, str], list[str]] = defaultdict(list)
    for op, row in zip(current, actions, strict=True):
        if op.cash_management:
            continue
        paths_count[row.get("path_class", "UNKNOWN")] += 1
        saved = row.get("reason") or {}
        if not op.ambiguity and row.get("instrument_id") and row.get("review_key"):
            flags = {
                "偏离计划": saved.get("adherence") == "DEVIATED",
                "一小时内再入场": op.action == "REENTER"
                and op.last_exit_seconds is not None
                and 0 <= op.last_exit_seconds < 3600,
                "高于原成本加仓": row.get("path_class") == "ADD_UP",
            }
            for flag, present in flags.items():
                if present:
                    group = (
                        row["provider"],
                        row["account_ref"],
                        row["instrument_id"],
                        row["currency"],
                        flag,
                    )
                    repeats[group].append(row["review_key"])
        result = "UNVERIFIED"
        cycle = op.cycle
        if cycle and not op.ambiguity and cycle.cycle_id in affected:
            if cycle.status is TradeCycleStatus.OPEN:
                result = "OPEN"
            elif (
                cycle.status is TradeCycleStatus.CLOSED
                and cycle.net_realized_pnl is not None
                and row["verified_net_available"]
            ):
                net = cycle.net_realized_pnl
                result = "WIN" if net > 0 else "LOSS" if net < 0 else "FLAT"
                row["outcome"] = str(net)
        row["cycle_result"] = result
        rating = saved.get("process") or "UNKNOWN"
        process[rating, result] += 1
        if cycle and result in {"WIN", "LOSS", "FLAT"}:
            results[cycle.cycle_id] = result
            ratings[cycle.cycle_id].add(rating)
            adherence[cycle.cycle_id].add(saved.get("adherence") or "UNKNOWN")
        links = row.get("plan_links")
        stated = saved.get("adherence")
        if links is not None and (
            (stated == "FOLLOWED" and links["unplanned"])
            or (stated == "NO_PLAN" and links["linked"])
            or links["versions"] > 1
        ):
            row["check_plan_links"] = True
            review_targets.append(row["review_key"])
        if op.action == "REENTER" and op.last_exit_seconds is not None:
            seconds = op.last_exit_seconds
            gap = (
                "UNDER_1H"
                if seconds < 3600
                else "UNDER_1D"
                if seconds < 86400
                else ("UNDER_7D" if seconds < 604800 else "LONGER")
            )
            why = saved.get("purpose", "UNKNOWN")
            returns[gap, "UNKNOWN" if why == "WITHDRAWN" else why, result] += 1
    # One outcome per cycle with no majority vote across conflicting self-ratings.
    def consistent(values: set[str]) -> str:
        return next(iter(values)) if len(values) == 1 else "VARIED"

    grouped = Counter(
        (consistent(values), consistent(adherence[ref]), results[ref])
        for ref, values in ratings.items()
    )
    return {
        "cycle_process": [
            {"rating": rating, "adherence": plan, "result": outcome, "count": count}
            for (rating, plan, outcome), count in sorted(grouped.items())
        ],
        "recurring": [
            {
                "provider": provider,
                "account_ref": account,
                "instrument_id": symbol,
                "currency": currency,
                "behavior": flag,
                "count": len(keys),
                "review_key": keys[0],
            }
            for (provider, account, symbol, currency, flag), keys in sorted(
                repeats.items(), key=lambda pair: -len(pair[1])
            )[:8]
            if len(keys) > 1
        ],
        "review_plan_count": len(review_targets),
        "review_plan_keys": review_targets[:3],
        "cohorts": _cohorts(current, prior, actions, versions),
        "current": trend(current, versions),
        "previous": trend(prior, versions),
        "paths": dict(paths_count),
        "reentries": [
            {"gap": gap, "reason": why, "result": outcome, "count": count}
            for (gap, why, outcome), count in sorted(returns.items())
        ],
        "process": [
            {"rating": rating, "result": outcome, "count": count}
            for (rating, outcome), count in sorted(process.items())
        ],
    }


def funds(
    rows: tuple[AccountTransaction, ...],
    current: list[Operation],
    start: datetime,
) -> list[dict[str, Any]]:
    """Classify reported cash legs, never impute transfers from coincident amounts."""
    cash = {row.transaction_key for op in current if op.cash_management for row in op.fills}
    groups = defaultdict(list)
    for row in rows:
        if row.occurred_at < start:
            continue
        if row.kind is Kind.TRADE:
            category = "CASH_MANAGEMENT" if row.transaction_key in cash else "ACTIVE"
        elif row.is_internal_cash_movement:
            category = "INTERNAL"
        elif is_cash_transfer(row):
            category = "TRANSFER"
        elif row.kind in {Kind.FEE, Kind.DIVIDEND, Kind.INTEREST}:
            category = "INCOME_FEES"
        else:
            category = "UNVERIFIED"
        groups[row.currency, category].append(row.cash_amount)
    result = []
    for (currency, category), values in sorted(groups.items()):
        known = [v for v in values if v is not None]
        result.append(
            {
                "currency": currency,
                "kind": category,
                "count": len(values),
                "missing": len(values) - len(known),
                "inflow": str(sum_ledger_amounts([v for v in known if v > 0])) if known else None,
                "outflow": str(sum_ledger_amounts([v.copy_abs() for v in known if v < 0]))
                if known
                else None,
            }
        )
    return result


def across_accounts(actions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups = defaultdict(list)
    for row in actions:
        if not row["cash_management"]:
            groups[row["instrument_id"], row["currency"]].append(row)
    result = []
    for (instrument, currency), items in sorted(groups.items()):
        accounts = {(row["provider"], row["account_ref"]) for row in items}
        if len(accounts) > 1:
            result.append(
                {
                    "instrument_id": instrument,
                    "currency": currency,
                    "accounts": len(accounts),
                    "groups": len(items),
                    "both_sides": len({row["side"] for row in items}) > 1,
                    "review_key": items[0]["review_key"],
                }
            )
    return result


def period_reports(
    current: list[Operation],
    actions: list[dict[str, Any]],
    versions: ReasonHistory,
    start: datetime,
    end: datetime,
) -> dict[str, list[dict[str, Any]]]:
    """Calendar periods clipped to the requested New York window."""
    result: dict[str, list[dict[str, Any]]] = {}
    changes = []
    for history in versions.values():
        adopted = False
        for item in history:
            when = datetime.fromisoformat(item["recorded_at"])
            if start <= when <= end and (adopted or item.get("lesson") == "ADOPTED"):
                changes.append(when.astimezone(start.tzinfo).date())
            adopted = item.get("lesson") == "ADOPTED"

    for name in ("weeks", "months"):
        periods: list[dict[str, Any]] = []
        cohorts = defaultdict(list)
        for op, row in zip(current, actions, strict=True):
            if op.cash_management:
                continue
            day = op.fills[0].occurred_at.astimezone(start.tzinfo).date()
            key = day - timedelta(days=day.weekday()) if name == "weeks" else day.replace(day=1)
            cohorts[key].append((op, row))
        change_counts = Counter(
            day - timedelta(days=day.weekday()) if name == "weeks" else day.replace(day=1)
            for day in changes
        )
        for period in change_counts:
            cohorts.setdefault(period, [])
        for key, group in sorted(cohorts.items(), reverse=True):
            until = (
                key + timedelta(days=6)
                if name == "weeks"
                else ((key + timedelta(days=32)).replace(day=1) - timedelta(days=1))
            )
            begin, finish = max(start.date(), key), min(end.astimezone(start.tzinfo).date(), until)
            counts = Counter(row["action"] for _, row in group)
            periods.append(
                {
                    "from": begin.isoformat(),
                    "through": finish.isoformat(),
                    "by_action": dict(counts),
                    "sample_keys": [row["review_key"] for _, row in group[:3]],
                    "trend": trend([op for op, _ in group], versions),
                    "experience_changes": change_counts[key],
                }
            )
        result[name] = periods
    return result
