"""Read-only activity summaries, independent of notes, Subjects and automated jobs."""

from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from datetime import date, datetime, time, timedelta
from itertools import islice, takewhile
from typing import Any, Self
from zoneinfo import ZoneInfo

from application.dto.account_transactions import AccountTransactionDTO
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.clock import Clock
from application.services.account_cash_flow_coverage import (
    AccountCoverage,
    coverage_by_account,
    coverage_spans,
    covering_span,
    sum_ledger_amounts,
)
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_context import ActivityContext, compare_note_intent
from application.services.activity_history import ActivityHistory
from application.services.activity_memory import build_memory
from application.services.activity_path import gross, local_dates, predecessors, statistics
from application.services.activity_questions import rank_questions
from application.services.activity_reason_service import (
    ActivityReasonService,
    ReasonHistory,
    fill_fingerprint,
)
from application.services.activity_snapshots import compare_snapshots
from application.services.activity_studies import across_accounts, funds, period_reports, studies
from application.services.fill_cycle_review import verified_behavior_cycles
from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.portfolio.activity_review import Operation, product_reference
from domain.portfolio.enums import AccountTransactionKind as Kind
from domain.portfolio.enums import TradeCycleStatus
from domain.portfolio.models import AccountTransaction, TradeCycle

_NY = ZoneInfo("America/New_York")
_DAY = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class _Window:
    previous: datetime
    start: datetime
    end: datetime

    @classmethod
    def ending(cls, through: date, days: int, now: datetime) -> Self:
        if through > now.astimezone(_NY).date() or not 1 <= days <= 92:
            raise DataContractError("Use 1–92 calendar days through an observed New York date.")
        try:
            start = datetime.combine(through - _DAY * (days - 1), time.min, _NY)
            end = min(now, datetime.combine(through, time.max, _NY))
            return cls(start - _DAY * days, start, end)
        except OverflowError:
            raise DataContractError("The preceding comparison period is out of range.") from None


def _fill_counts(operations: list[Operation]) -> Counter[str]:
    counts: Counter[str] = Counter()
    for op in operations:
        instrument = op.fills[0].instrument_id
        if instrument and not op.cash_management:
            counts[instrument] += len(op.fills)
    return counts


def _daily(
    history: list[Operation], current: list[Operation], actions: list[dict[str, Any]],
    hints: list[dict[str, str]], end: datetime,
) -> dict[str, Any]:
    cutoff = end.astimezone(_NY)
    midnight = datetime.combine(cutoff.date(), time.min, _NY)
    latest, daily_actions = [], []
    for op, row in zip(current, actions, strict=True):
        if op.fills[0].occurred_at >= midnight:
            latest.append(op)
            daily_actions.append(row)
    yesterday = [
        op for op in history if midnight - _DAY <= op.fills[0].occurred_at <= cutoff - _DAY
    ]
    return {
        "questions": rank_questions(latest, daily_actions, hints)[:2],
        "date": cutoff.date().isoformat(),
        "today": _counts(latest),
        "yesterday": _counts(yesterday),
        "unanswered": sum(
            not row["cash_management"]
            and (not row.get("reason") or row["reason"]["purpose"] == "WITHDRAWN")
            for row in daily_actions
        ),
    }


def _counts(operations: list[Operation]) -> dict[str, Any]:
    active = [op for op in operations if not op.cash_management]
    return {
        "fill_count": sum(len(op.fills) for op in operations),
        "cash_fill_count": sum(len(op.fills) for op in operations if op.cash_management),
        "action_count": len(active),
        "by_action": dict(Counter(op.action for op in active)),
        "instruments": len({op.fills[0].instrument_id for op in active}),
        "ambiguous_count": sum(op.ambiguity is not None for op in active),
    }


def _outcomes(cycles: tuple[TradeCycle, ...], closed: dict[str, bool]) -> list[dict[str, Any]]:
    """Keep classifications and native currencies separate. Never annualize partial results."""
    groups: dict[tuple[str, str], list[TradeCycle]] = defaultdict(list)
    for cycle in cycles:
        if cycle.cycle_id in closed and cycle.currency:
            groups[cycle.classification.value, cycle.currency].append(cycle)
    result = []
    for (role, currency), samples in sorted(groups.items()):
        pnls = [c.net_realized_pnl for c in samples if c.net_realized_pnl is not None]
        durations = [
            c.holding_duration_seconds for c in samples if c.holding_duration_seconds is not None
        ]
        result.append(
            {
                "classification": role,
                "currency": currency,
                "closed_cycles": len(samples),
                "verified_net_cycles": len(pnls),
                "wins": sum(x > 0 for x in pnls) if pnls else None,
                "losses": sum(x < 0 for x in pnls) if pnls else None,
                "flat": sum(x == 0 for x in pnls) if pnls else None,
                "verified_sample_net": str(sum_ledger_amounts(pnls)) if pnls else None,
                "duration_count": len(durations),
                "total_holding_seconds": sum(durations) if durations else None,
            }
        )
    return result


def _describe(op: Operation, closed: dict[str, bool]) -> dict[str, Any]:
    first, last = op.fills[0], op.fills[-1]
    dates = local_dates(first)
    product = product_reference(first.instrument_id)
    cycle_id = op.cycle.cycle_id if op.cycle else None
    amount = gross(op)
    amounts = [row.quantity for row in op.fills if row.quantity is not None]
    return {
        "review_key": fill_fingerprint(first),
        "dates": dates,
        "same_market_day_reentry": op.same_day,
        "gross": str(amount) if amount is not None else None,
        "first_fill": AccountTransactionDTO.from_domain(first).model_dump(mode="json"),
        "provider": first.provider.value,
        "account_ref": first.account_ref,
        "provider_transaction_id": first.provider_transaction_id,
        "instrument_id": first.instrument_id,
        "currency": first.currency,
        "occurred_at": first.occurred_at.isoformat(),
        "last_fill_at": last.occurred_at.isoformat(),
        "action": op.action,
        "side": first.side.value if first.side else None,
        "quantity": str(sum_ledger_amounts(amounts)) if len(amounts) == len(op.fills) else None,
        "fill_count": len(op.fills),
        "order_reference_available": first.provider_order_id is not None,
        "cycle_id": cycle_id,
        "cycle_status": op.cycle.status.value if op.cycle else None,
        "verified_net_available": closed.get(cycle_id) if cycle_id else None,
        "cash_management": op.cash_management,
        "seconds_since_exit": op.last_exit_seconds,
        "limitation": op.ambiguity,
        "product_reference": {
            **asdict(product),
            "historical_match": bool(
                (at := dates["market_date"])
                and at >= product.valid_from
                and (not product.valid_through or at <= product.valid_through)
            ),
        }
        if product
        else None,
    }


class ActivityReviewService:
    def __init__(
        self,
        ledger: AccountTransactionRepository,
        coordinator: AccountTransactionCoordinator,
        snapshots: AccountSnapshotRepository,
        clock: Clock,
        context: ActivityContext | None = None,
        reasons: ActivityReasonService | None = None,
    ):
        self._ledger, self._coordinator = ledger, coordinator
        self._snapshots, self._clock = snapshots, clock
        self.context, self.reasons = context, reasons
        self._history = ActivityHistory(ledger)

    def continuation_generation(self) -> tuple[object, ...] | None:
        generation = self._ledger.activity_generation()
        return (*generation, self._clock.now().astimezone(_NY).date()) if generation else None

    def _coverage(
        self, account_keys: set[tuple[VendorId, str]], window: _Window,
        cycles: tuple[TradeCycle, ...], detail: bool, warnings: list[str],
    ) -> AccountCoverage:
        """Include openings before both windows without adding unrelated accounts."""
        previous, start, end = window.previous, window.start, window.end
        earliest = min(
            (c.opened_at for c in cycles if c.opened_at and c.closed_at and c.closed_at >= start),
            default=previous,
        )
        try:
            receipts = (
                self._ledger.list_coverage(
                    account_keys=tuple(sorted(account_keys)),
                    start=min(previous, earliest),
                    end=end,
                    limit=None,
                )
                if account_keys
                else ()
            )
            records = coverage_by_account(receipts, end)
        except Exception:
            records = {}
            warnings.append("RECEIPTS_UNAVAILABLE")
        for key in account_keys:
            if detail and not covering_span(
                coverage_spans(records.get(key, []), set(Kind)), start, end
            ):
                warnings.append("CASH_WINDOW_UNVERIFIED")
            spans = coverage_spans(records.get(key, []), {Kind.TRADE})
            if not covering_span(spans, start, end):
                warnings.append("TRADE_WINDOW_UNVERIFIED")
            if not covering_span(spans, previous, start):
                warnings.append("PRIOR_WINDOW_UNVERIFIED")
        if not account_keys:
            warnings.append("TRADE_WINDOW_UNVERIFIED")
        return records

    def _cycles(
        self, rows: tuple[AccountTransaction, ...], account_keys: set[tuple[VendorId, str]],
        window: _Window, detail: bool, warnings: list[str],
    ) -> tuple[tuple[TradeCycle, ...], set[str], tuple[TradeCycle, ...]]:
        try:
            projection = self._coordinator.activity_cycles(rows, window.end)
        except Exception:
            # Window warnings must survive even when the cycle calculation fails.
            warnings.append("CYCLES_UNAVAILABLE")
            self._coverage(account_keys, window, (), detail, warnings)
            return (), set(), ()
        records = self._coverage(
            account_keys, window, projection.effective_cycles, detail, warnings,
        )
        try:
            cycles = verified_behavior_cycles(
                self._ledger, projection, rows, as_of=window.end, instrument_filtered=False,
                coverage=records, closed_since=window.start,
            )
            return projection.effective_cycles, projection.recompute_cycle_ids, cycles
        except Exception:
            warnings.append("CYCLES_UNAVAILABLE")
            return (), set(), ()

    def read(
        self, *, through: date | None = None, days: int = 7, detail: bool = False
    ) -> dict[str, Any]:
        now = self._clock.now()
        today = now.astimezone(_NY).date()
        through = through or today
        window = _Window.ending(through, days, now)
        start, end, previous = window.start, window.end, window.previous
        rows = self._history.rows(end)
        warnings: list[str] = []
        account_keys = {(r.provider, r.account_ref) for r in rows if r.occurred_at >= previous}
        try:
            snapshots = self._snapshots.latest_accounts(visible_through=end)
            account_keys.update((s.provider, s.account_ref) for s in snapshots)
        except Exception:
            snapshots = ()
            warnings.append("SNAPSHOTS_UNAVAILABLE")
        if not snapshots:
            warnings.append("ACCOUNT_SCOPE_UNVERIFIED")
        path_cycles, invalidated, cycles = self._cycles(
            rows, account_keys, window, detail, warnings,
        )
        # Only verified window cycles below can contribute a net result. Full
        # history remains necessary for the path, re-entry and prior evidence.
        operations = self._history.operations(rows, path_cycles, invalidated)
        recent = list(takewhile(lambda op: op.fills[-1].occurred_at >= previous, operations))
        current = [op for op in recent if op.fills[0].occurred_at >= start]
        prior = [op for op in recent if previous <= op.fills[0].occurred_at < start]
        closed = {
            c.cycle_id: c.net_realized_pnl is not None
            for c in cycles
            if c.status is TradeCycleStatus.CLOSED
            and c.closed_at
            and c.closed_at >= start
            and c.classification.value not in ("CASH_MANAGEMENT", "TRANSFER_OR_ADMIN")
            and c.instrument_id != "etf:US:SGOV"
        }
        if closed and not all(closed.values()):
            warnings.append("NET_RESULTS_PARTIAL")
        if any(op.ambiguity for op in current):
            warnings.append("ACTION_PATH_UNCERTAIN")
        links = predecessors(operations, since=start)
        actions = [_describe(op, closed) for op in current]
        for op, row in zip(current, actions, strict=True):
            row["prior_actions"] = [
                {
                    "action": old.action,
                    "occurred_at": old.fills[0].occurred_at.isoformat(),
                    "last_fill_at": old.fills[-1].occurred_at.isoformat(),
                    "review_key": fill_fingerprint(old.fills[0]),
                }
                for old in links.get(op.key, ())
            ]
        versions: ReasonHistory = {}
        if self.reasons is not None:
            try:
                versions = self.reasons.enrich(current, actions, end, links)
            except Exception:
                warnings.append("ACTIVITY_REASONS_UNAVAILABLE")
                for row in actions:
                    for field in ("reason", "previous_reason", "fingerprint"):
                        row.pop(field, None)
                    for link in row["prior_actions"]:
                        link.pop("reason_at_fill", None)
                        for field in ("latest_purpose", "latest_label", "latest_recorded_at"):
                            link.pop(field, None)
        hints: list[dict[str, str]] = []
        if self.context is not None:
            self.context.enrich(current, actions, hints, warnings, end)
        questions = rank_questions(current, actions, hints)

        baseline = _fill_counts(prior)
        comparison = [
            {"instrument_id": key, "fills": count, "prior_fills": baseline[key]}
            for key, count in _fill_counts(current).most_common(5)
        ]
        extra: dict[str, Any] = {}
        if detail:
            extra["studies"] = studies(operations, current, prior, actions, versions)
            extra["studies"]["funds"] = funds(rows, current, start)
            extra["studies"]["accounts"] = across_accounts(actions)
            extra["playbook_candidates"] = build_memory(
                operations, current, actions, versions, through
            )
            extra["studies"].update(period_reports(current, actions, versions, start, end))
            if through < today:
                extra["playbook_candidates"] = []
                for action in actions:
                    action.pop("fingerprint", None)
            if self.context:
                try:
                    instruments = {op.fills[0].instrument_id for op in current}
                    scope = tuple(sorted(ref for ref in instruments if ref))
                    judgments = self.context.judgments(scope, start, end)
                    extra["judgments"] = judgments
                    compare_note_intent(actions, judgments)
                except Exception:
                    warnings.append("JUDGMENTS_UNAVAILABLE")
            extra["daily"] = _daily(recent, current, actions, hints, end)
            try:
                compare_snapshots(
                    self._snapshots, current, actions, start, end, account_keys,
                    include_portfolio=bool(snapshots),
                )
            except Exception:
                warnings.append("SNAPSHOTS_UNAVAILABLE")
        return {
            **extra,
            "basis": "SAVED_EXECUTIONS_NOT_INTENT",
            "execution_effect": False,
            "timezone": _NY.key,
            "window_start": start.isoformat(),
            "window_end": end.isoformat(),
            "prior_start": previous.isoformat(),
            "latest_snapshot_at": max((s.account_as_of for s in snapshots), default=None),
            "oldest_snapshot_at": min((s.account_as_of for s in snapshots), default=None),
            "account_count": len(account_keys),
            "current": _counts(current),
            "previous": _counts(prior),
            "outcomes": _outcomes(cycles, closed),
            "closed_cycles": len(closed),
            "verified_net_cycles": sum(closed.values()),
            "top_instruments_by_fills": comparison,
            "by_operations": statistics(current)[:5],
            "question_count": len(questions),
            "questions": questions[:3],
            "warning_codes": sorted(set(warnings)),
            "actions": actions,
        }

    @staticmethod
    def summary(review: dict[str, Any]) -> dict[str, Any]:
        """Project a short digest without fill identities, prices or account references."""
        # Opt in to digest fields. New detail fields must never flow to scheduled output.
        def pick(row: dict[str, Any], fields: tuple[str, ...]) -> dict[str, Any]:
            return {k: row[k] for k in fields if k in row}

        actions = review["actions"]
        active = [row for row in actions if not row["cash_management"]]
        reminders = (row for row in actions if row.get("previous_reason"))
        return {
            **pick(review, (
                "basis", "execution_effect", "timezone", "window_start", "window_end",
                "prior_start", "latest_snapshot_at", "oldest_snapshot_at", "account_count",
                "current", "previous", "outcomes", "closed_cycles", "verified_net_cycles",
                "top_instruments_by_fills", "question_count", "warning_codes",
            )),
            "questions": [
                pick(q, ("code", "scope", "question", "basis", "observations"))
                for q in review["questions"]
            ],
            "prior_reminders": [
                {
                    "instrument_id": row["instrument_id"],
                    "action": row["action"],
                    "previous_reason": pick(row["previous_reason"], (
                        "purpose", "label", "reminder", "recorded_at", "revised", "role",
                        "process", "adherence", "view_change", "lesson", "applicability",
                        "valid_through", "has_sentence", "version_id",
                    )),
                }
                for row in islice(reminders, 3)
            ],
            "recent_sequences": [
                {
                    "instrument_id": row["instrument_id"],
                    "action": row["action"],
                    "at": row["occurred_at"],
                    "fills": row["fill_count"],
                    "seconds_since_exit": row["seconds_since_exit"],
                    "reason": (row.get("reason") or {}).get("purpose"),
                    "note_basis": (row.get("prior_note") or {}).get("basis"),
                    "prior_owner_terms": (row.get("prior_note") or {}).get("owner_terms", []),
                }
                for row in active[:8]
            ],
            "sequences_truncated": len(active) > 8,
        }
