"""Query local records and exact holdings without requiring a Research Subject."""

import hashlib
import json
from collections import Counter
from dataclasses import asdict, replace
from datetime import datetime, timedelta
from typing import Any, get_args
from zoneinfo import ZoneInfo

from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from application.ports.secret_redactor import SecretRedactor
from application.ports.workspace_search import WorkspaceKind, WorkspaceRecord, WorkspaceSearch
from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id
from domain.portfolio.models import AccountPosition, AccountSnapshot
from domain.portfolio.position_preview import positions_complete, reported_positions_complete

_PAGE = 8
_NY = ZoneInfo("America/New_York")


def _holdings(
    snapshot: AccountSnapshot, term: str, instrument_id: str | None, now: datetime,
) -> list[dict[str, Any]]:
    # AccountSnapshot enforces one position per instrument. Index the book once per
    # search, including broad market queries that match every position.
    folded = term.casefold()

    def matches(ref: str) -> bool:
        return ref == instrument_id if instrument_id else folded in ref.casefold()

    positions = {p.instrument_id: p for p in snapshot.positions if matches(p.instrument_id)}
    if not positions and not instrument_id:
        return []
    orders = Counter(order.instrument_id for order in snapshot.open_orders)
    complete = positions_complete(snapshot)
    if instrument_id and instrument_id not in positions:
        # An absent ETF may be booked as equity. Only authoritative coverage implies zero.
        complete = complete and reported_positions_complete(snapshot, instrument_id)
        return [_holding(snapshot, instrument_id, None, orders[instrument_id], complete, now)]
    return [
        _holding(snapshot, ref, position, orders[ref], complete, now)
        for ref, position in positions.items()
    ]


def _holding(
    snapshot: AccountSnapshot, ref: str, position: AccountPosition | None,
    observed_orders: int, complete: bool, now: datetime,
) -> dict[str, Any]:
    currency = position.currency if position else snapshot.base_currency
    nav = snapshot.native_net_assets
    value = position.reported_value_at(snapshot.account_as_of) if position else None
    weight = None
    if value is not None and nav and nav > 0 and currency == snapshot.base_currency:
        weight = str(value.copy_abs() * 100 / nav)
    return {
        "instrument_id": ref,
        "provider": snapshot.provider.value, "account_ref": snapshot.account_ref,
        "environment": snapshot.environment.value, "snapshot_id": snapshot.snapshot_id,
        "as_of": snapshot.account_as_of, "fetched_at": snapshot.fetched_at,
        "fetch_basis": snapshot.valuation_uses_fetch_time,
        "stale": now - snapshot.account_as_of > timedelta(hours=24),
        "complete": complete, "warnings": snapshot.warning_codes,
        "quantity": str(position.quantity) if position else ("0" if complete else None),
        "side": position.side.value if position else None,
        "currency": currency, "weight_pct": weight,
        "value": str(value) if value is not None else None,
        "average_cost": str(position.average_cost)
        if position and position.average_cost is not None else None,
        "observed_orders": observed_orders,
    }


class WorkspaceService:
    def __init__(
        self, search: WorkspaceSearch, snapshots: AccountSnapshotRepository,
        clock: Clock, redactor: SecretRedactor,
    ) -> None:
        self._search, self._snapshots = search, snapshots
        self._clock, self._redactor = clock, redactor

    def _present(self, record: WorkspaceRecord, now: datetime) -> WorkspaceRecord:
        status = record.status
        if (
            record.kind == "lesson" and status == "ADOPTED" and record.valid_through
            and record.valid_through < now.astimezone(_NY).date().isoformat()
        ):
            status = "EXPIRED"
        return replace(record, status=status, title=self._redactor.redact_text(record.title)[:180])

    def read(
        self, *, query: str = "", instrument_id: str | None = None,
        kind: WorkspaceKind | None = None, offset: int = 0, boundary: str | None = None,
        chart_through: datetime | None = None,
    ) -> dict[str, Any]:
        term = query.strip()
        if instrument_id:
            parse_instrument_id(instrument_id)
        if not (term or instrument_id) or (offset and not kind) or bool(offset) != bool(boundary):
            raise DataContractError("Invalid workspace scope")
        now = self._clock.now()
        sources = get_args(WorkspaceKind)
        if chart_through is not None:
            sources = ("note", "decision", "trade")
            if not instrument_id or term or (kind and kind not in sources):
                raise DataContractError("Expected chart instrument and event sources only")
            now = min(now, chart_through)
        groups: dict[str, Any] = {}
        warnings: list[str] = []
        accounts: list[dict[str, Any]] = []
        if not kind and chart_through is None:
            try:
                snapshots = self._snapshots.latest_accounts(as_of=now, visible_through=now)
                for snapshot in snapshots:
                    if snapshot.account_as_of > now or snapshot.fetched_at > now:
                        continue
                    accounts.extend(_holdings(snapshot, term, instrument_id, now))
            except Exception:
                warnings.append("holdings")
        for source in (kind,) if kind else sources:
            try:
                hits = self._search.find(source, term, instrument_id, now, offset + _PAGE + 1)
                records = [self._present(r, now) for r in hits if r.at <= now and (
                    not instrument_id or r.instrument_id == instrument_id
                ) and r.kind == source]
            except Exception:
                warnings.append(source)
                continue
            # Hash the already displayed prefix. A change must not silently skip or repeat a hit.
            scope = [term, instrument_id, source, str(chart_through)]
            digest = hashlib.sha256(json.dumps(scope).encode())
            for item in records[:offset]:
                digest.update(json.dumps(asdict(item), default=str).encode())
            if offset and (len(records) < offset or digest.hexdigest() != boundary):
                raise DataContractError("Results changed. Search again.")
            page = records[offset:offset + _PAGE]
            for item in page:
                digest.update(json.dumps(asdict(item), default=str).encode())
            groups[source] = {
                "items": page, "offset": offset,
                "next": digest.hexdigest() if len(records) > offset + _PAGE else None,
            }
        return {
            "instrument_id": instrument_id, "as_of": now, "groups": groups,
            "holdings": accounts, "unavailable": warnings,
        }
