"""Complete local Journal reads; public MCP limits remain unchanged.

Reconstruction and overrides see all opening activity through the end cutoff.
Behavior also keeps the pre-period Cycles so it can explain excluded samples.
The Console paginates these local records; no upstream calls occur here.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from application.dto.account_transactions import TradeCycleQueryInput
from application.dto.behavior import BehaviorSummaryQueryInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from interfaces.shared.durable_reads import run_sync_read


async def journal_history(
    service: AccountTransactionCoordinator,
    *,
    account_refs: list[str],
    instrument_ids: list[str],
    start: datetime | None,
    end: datetime | None,
    include_cycles: bool = True,
    historical_revisions: bool = False,
    behavior: BehaviorSummaryQueryInput | None = None,
    include_cycle_diagnostics: bool = True,
) -> dict[str, Any]:
    return await run_sync_read(
        _journal_history, service, account_refs=account_refs,
        instrument_ids=instrument_ids, start=start, end=end, include_cycles=include_cycles,
        historical_revisions=historical_revisions,
        behavior=behavior,
        include_cycle_diagnostics=include_cycle_diagnostics,
    )


def _journal_history(
    service: AccountTransactionCoordinator,
    *,
    account_refs: list[str],
    instrument_ids: list[str],
    start: datetime | None,
    end: datetime | None,
    include_cycles: bool,
    historical_revisions: bool,
    behavior: BehaviorSummaryQueryInput | None,
    include_cycle_diagnostics: bool,
) -> dict[str, Any]:
    query = TradeCycleQueryInput(
        account_refs=tuple(account_refs),
        instrument_ids=tuple(instrument_ids),
        start=start,
        end=end,
    )
    activity, cycle_result, options, summary = service.read_journal_ledger(
        query, historical_revisions=historical_revisions, include_cycles=include_cycles,
        behavior=behavior,
    )
    transactions = activity.model_dump(mode="json")
    tx_data = transactions.get("data") or {}
    scoped_rows = tx_data.get("transactions", [])
    if transactions.get("ok"):
        tx_data["transactions"] = [
            row
            for row in scoped_rows
            if start is None or datetime.fromisoformat(row["occurred_at"]) >= start
        ]
        tx_data["history_complete"] = True  # local read completeness, not broker coverage
    result = {
        "transactions": transactions,
        "filter_options": {key: list(values) for key, values in options.items()},
    }
    if summary is not None:
        result["behavior"] = summary.model_dump(mode="json")
    if cycle_result is None:
        return result
    cycles = cycle_result.model_dump(
        mode="json",
        exclude=None if include_cycle_diagnostics else {
            "data": {"algorithm_cycles", "override_impacts"},
        },
    )
    cycle_data = cycles.get("data") or {}
    visible_cycles = []
    if cycles.get("ok"):
        visible_cycles = cycle_data.get("cycles", [])
        if not historical_revisions:
            visible_cycles = [row for row in visible_cycles if _in_period(row, start, end)]
            cycle_data["cycles"] = visible_cycles
        cycle_data["history_complete"] = True
    if transactions.get("ok"):
        # Behavior also shows Cycles excluded by date and their source fills.
        cycle_activity_keys = {
            (row["provider"], row["account_ref"], activity_id)
            for row in visible_cycles
            for activity_id in row["activity_ids"]
        }
        tx_data["cycle_activities"] = [
            row
            for row in scoped_rows
            if start is not None
            and datetime.fromisoformat(row["occurred_at"]) < start
            and (row["provider"], row["account_ref"], row["provider_transaction_id"])
            in cycle_activity_keys
        ]
    return {**result, "trade_cycles": cycles}


def _in_period(row: dict[str, Any], start: datetime | None, end: datetime | None) -> bool:
    value = row.get("closed_at") or row.get("opened_at")
    if value is None:
        return start is None and end is None
    timestamp = datetime.fromisoformat(value)
    return (start is None or timestamp >= start) and (end is None or timestamp <= end)
