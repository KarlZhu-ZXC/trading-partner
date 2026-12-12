"""Match native account valuations to their source and transfer-coverage receipts."""

import hashlib
import json
from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from itertools import groupby
from typing import Any

from application.dto.market import decimal_to_wire_string
from application.dto.performance import (
    CoveredReturnWindowDTO,
    DailyEquityPointDTO,
    PerformanceSeriesDTO,
    RecordedFlowDifferenceDTO,
    ReturnTransferDTO,
    TransferFreeReturnDTO,
)
from application.services.account_cash_flow_coverage import (
    RETURN_CASH_EVIDENCE_KINDS,
    RETURN_CASH_SCAN_KINDS,
    CoverageSpan,
    coverage_by_account,
    coverage_spans,
    covering_span,
    describe_coverage_gap,
    first_coverage_gap,
    has_unverified_external_flow,
    is_cash_transfer,
)
from application.services.performance_calculator import PerformanceCalculator, ReturnValuation
from domain.common.enums import VendorId
from domain.performance.daily_equity import DAILY_EQUITY_NAV_VERSION, DailyEquitySnapshot
from domain.performance.enums import DailyEquityCoverageStatus, PerformanceStatus
from domain.performance.models import DailyEquityPoint, PerformanceSeries
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountTransactionKind,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountSnapshot,
    AccountTransaction,
    TradeCycle,
)

# These notes concern position classification, book funding, order coverage or
# timestamp provenance. They do not invalidate a matching broker-reported NAV.
_NAV_SOURCE_NOTES = frozenset(
    {
        "ACCOUNT_AS_OF_FETCH_TIME",
        "BROKER_VALUATION_PRICE_DERIVED",
        "PRICE_TIME_IS_FETCH_TIME",
        "PRICE_TIME_UNAVAILABLE",
        "ASSET_TYPE_ASSUMED_EQUITY",
        "MOOMOO_ZERO_QUANTITY_POSITION_OMITTED",
        "MOOMOO_MARGIN_USAGE_UNAVAILABLE",
        "MOOMOO_CASH_MATCHES_NATIVE_FIELD",
        "MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE",
        "SCHWAB_CASH_BALANCE_UNAVAILABLE",
        "MOOMOO_OPEN_ORDERS_UNAVAILABLE",
        "SCHWAB_OPEN_ORDERS_UNAVAILABLE",
        "SCHWAB_OPEN_ORDERS_NOT_INGESTED",
        # Schwab reports liquidationValue separately from normalized positions.
        "SCHWAB_UNSUPPORTED_ASSET_TYPE",
    }
)
_PROJECTION_NOTES = _NAV_SOURCE_NOTES | {
    "RETROSPECTIVE_ENTRY",
    "SNAPSHOT_DEGRADED",
    "EXTERNAL_CASH_FLOW_COVERAGE_UNAVAILABLE",
}


_USABLE_PROJECTION_STATES = {DailyEquityCoverageStatus.COMPLETE, DailyEquityCoverageStatus.PARTIAL}


def _visible_daily_projections(
    daily: tuple[DailyEquitySnapshot, ...] | None, now: datetime,
) -> dict[str, list[DailyEquitySnapshot]] | None:
    if daily is None:
        return None
    current = {
        row.source_snapshot_id for row in daily
        if row.materialized_at <= now and row.algorithm_version == DAILY_EQUITY_NAV_VERSION
    }
    projections: dict[str, list[DailyEquitySnapshot]] = defaultdict(list)
    for row in daily:
        if row.materialized_at <= now and (
            row.algorithm_version != "daily_equity_v1" or row.source_snapshot_id not in current
        ):
            projections[row.source_snapshot_id].append(row)
    return projections


def _nav_gap(
    snapshot: AccountSnapshot,
    projections: dict[str, list[DailyEquitySnapshot]] | None,
    now: datetime,
) -> str | None:
    if snapshot.provider not in {VendorId.SCHWAB, VendorId.MOOMOO} or (
        snapshot.environment is not AccountEnvironment.REAL
    ):
        return "UNSUPPORTED_SNAPSHOT_SOURCE"
    if snapshot.net_assets is None:
        return "BROKER_NET_ASSETS_UNAVAILABLE"
    if snapshot.fetched_at > now:
        return "SNAPSHOT_NOT_VISIBLE"
    if (snapshot.degraded and not snapshot.warning_codes) or (
        not _NAV_SOURCE_NOTES.issuperset(snapshot.warning_codes)
    ):
        return "SNAPSHOT_QUALITY_UNVERIFIED"
    if projections is None:
        return None
    rows = projections.get(snapshot.snapshot_id, ())
    if not rows:
        return "DAILY_EQUITY_NOT_VISIBLE"
    if not all(
        row.valuation_basis == "BROKER_NET_ASSETS"
        and row.algorithm_version in {"daily_equity_v1", DAILY_EQUITY_NAV_VERSION}
        and row.account_ref == snapshot.account_ref
        and row.currency == snapshot.base_currency
        and row.valuation_at == row.source_snapshot_as_of == snapshot.account_as_of
        and row.source_fetched_at == snapshot.fetched_at
        and snapshot.fetched_at <= row.materialized_at <= now
        and row.equity_value == snapshot.net_assets
        and row.coverage_status in _USABLE_PROJECTION_STATES
        and row.quality_status in _USABLE_PROJECTION_STATES
        and _PROJECTION_NOTES.issuperset(row.warning_codes)
        and (
            DailyEquityCoverageStatus.PARTIAL not in (row.coverage_status, row.quality_status)
            or bool(row.warning_codes)
        )
        for row in rows
    ):
        return "DAILY_EQUITY_UNVERIFIED"
    return None


def _latest_window(
    snapshots: list[AccountSnapshot],
    spans: list[CoverageSpan],
    eligible: set[str],
    blockers: list[datetime] | None = None,
) -> tuple[tuple[AccountSnapshot, ...], CoverageSpan | None]:
    # Select by source and date only. An unverified or duplicate instant breaks a run.
    span_index = 0
    run_start = 0
    best: tuple[int, int, CoverageSpan] | None = None
    for _, same_instant in groupby(enumerate(snapshots), key=lambda pair: pair[1].account_as_of):
        rows = list(same_instant)
        index, snapshot = rows[-1]
        at = snapshot.account_as_of
        while span_index < len(spans) and spans[span_index].end < at:
            span_index += 1
            run_start = index
        if span_index == len(spans):
            break
        span = spans[span_index]
        if len(rows) != 1 or snapshot.snapshot_id not in eligible or at < span.start:
            run_start = index + 1
        elif index > run_start:
            if blockers is not None:
                previous = snapshots[index - 1]
                blocker = bisect_left(blockers, previous.account_as_of)
                if previous.net_assets == 0 or (
                    blocker < len(blockers) and blockers[blocker] <= at
                ):
                    run_start = index
                    continue
            best = run_start, index, span
    if best is None:
        return (), None
    first, last, span = best
    return tuple(snapshots[first : last + 1]), span


def is_cash_corporate_action(activity: AccountTransaction) -> bool:
    return activity.kind is AccountTransactionKind.CORPORATE_ACTION and activity.cash_amount != 0


def blocks_transfer_free_return(activity: AccountTransaction) -> bool:
    return (
        activity.kind is AccountTransactionKind.TRANSFER
        or has_unverified_external_flow(activity)
        or is_cash_corporate_action(activity)
    )


def return_transfer_source(activity: AccountTransaction) -> dict[str, str]:
    source = {"source_type": activity.source_type, "mapping_version": activity.mapping_version}
    if activity.is_unresolved_security_movement:
        if activity.instrument_id is not None:
            source["instrument_id"] = activity.instrument_id
        if activity.quantity:
            source["quantity"] = decimal_to_wire_string(activity.quantity)
    return source


def _transfer_free_blockers(ledger: Sequence[AccountTransaction]) -> list[datetime]:
    return sorted(a.occurred_at for a in ledger if blocks_transfer_free_return(a))


def _latest_transfer_free_return(
    calculator: PerformanceCalculator,
    points: tuple[DailyEquityPoint, ...],
    ledger: tuple[AccountTransaction, ...],
    history: list[AccountSnapshot],
    spans: list[CoverageSpan],
    eligible: set[str],
) -> TransferFreeReturnDTO | None:
    # A transfer on either endpoint makes the transfer-free opening or closing
    # basis ambiguous. Unclassified cash activity also breaks the interval.
    blockers = _transfer_free_blockers(ledger)
    window, span = _latest_window(history, spans, eligible, blockers)
    if span is None:
        return None
    by_source = {point.source_snapshot_id: point for point in points}
    selected = tuple(by_source[s.snapshot_id] for s in window)
    twr = calculator.measure_transfer_free_twr(selected)
    if twr is None:
        return None
    opening, closing = selected[0], selected[-1]
    references = span.references(opening.valuation_at, closing.valuation_at)
    activities = tuple(
        a for a in ledger if opening.valuation_at <= a.occurred_at <= closing.valuation_at
    )
    return TransferFreeReturnDTO(
        window_id=return_window_id(
            window[0].provider, opening.account_ref, opening.currency,
            selected, activities, references,
        ),
        period_start=opening.valuation_at,
        period_end=closing.valuation_at,
        opening_snapshot_id=opening.source_snapshot_id,
        closing_snapshot_id=closing.source_snapshot_id,
        valuation_count=len(selected),
        coverage_receipt_ids=references,
        twr=twr,
    )


@dataclass(frozen=True, slots=True)
class CombinedReturnBasis:
    result: dict[str, Any]
    valuations: tuple[tuple[AccountSnapshot, ...], ...] = ()


def _transfer_comparisons(
    rows: list[AccountTransaction], snapshot_ids: dict[tuple[VendorId, str], str],
) -> dict[tuple[str, str], dict[str, Any]]:
    """Read-only leads across the selected accounts; never net a lead into performance."""
    groups: dict[tuple[str, Decimal], dict[str, list[AccountTransaction]]] = defaultdict(dict)
    for row in rows:
        if is_cash_transfer(row) and row.cash_amount and not row.is_internal_cash_movement:
            snapshot = snapshot_ids[row.provider, row.account_ref]
            groups[row.currency, row.cash_amount].setdefault(snapshot, []).append(row)
    result = {}
    span = timedelta(days=7)
    for (currency, amount), accounts in groups.items():
        opposite = groups.get((currency, amount.copy_negate()), {})
        for snapshot, transfers in accounts.items():
            for row in transfers:
                total = 0
                candidates: list[dict[str, Any]] = []
                for other, entries in opposite.items():
                    if snapshot == other:
                        continue
                    first = bisect_left(entries, row.occurred_at - span,
                                        key=lambda a: a.occurred_at)
                    end = bisect_right(entries, row.occurred_at + span, key=lambda a: a.occurred_at)
                    total += end - first
                    for item in entries[first:min(end, first + 3 - len(candidates))]:
                        candidates.append({
                            "account_snapshot_id": other,
                            **ReturnTransferDTO.model_validate(item).model_dump(mode="json"),
                        })
                result[snapshot, row.provider_transaction_id] = {
                    "candidate_count": total, "candidates": candidates,
                }
    return result


def combined_transfer_free_basis(
    accounts: tuple[AccountSnapshot, ...],
    histories: tuple[tuple[AccountSnapshot, ...], ...],
    daily: tuple[DailyEquitySnapshot, ...] | None,
    receipts: tuple[AccountActivityCoverageReceipt, ...],
    activities: tuple[AccountTransaction, ...],
    now: datetime,
    *,
    start: datetime,
    end: datetime,
    reference_currency: str | None,
    cash_offset: int = 0,
) -> CombinedReturnBasis:
    """Find the latest run of synchronized valuations with proven transfer coverage."""
    projections = _visible_daily_projections(daily, now)
    histories_at = []
    spans = []
    by_account = coverage_by_account(receipts, now)
    currency_boundaries = {}
    comparable_after: datetime | None = None
    for account, history in zip(accounts, histories, strict=True):
        different = max(
            (row for row in history if row.base_currency != account.base_currency),
            key=lambda row: (row.account_as_of, row.fetched_at, row.snapshot_id),
            default=None,
        )
        if different is not None:
            at = different.account_as_of
            comparable_after = at if comparable_after is None else max(comparable_after, at)
            currency_boundaries[account.snapshot_id] = {
                "snapshot_id": different.snapshot_id,
                "at": at.astimezone(UTC).isoformat(),
                "previous_currency": different.base_currency,
                "selected_currency": account.base_currency,
            }
    for account, history in zip(accounts, histories, strict=True):
        by_time: dict[datetime, list[AccountSnapshot]] = defaultdict(list)
        for snapshot in history:
            if comparable_after is None or snapshot.account_as_of > comparable_after:
                by_time[snapshot.account_as_of].append(snapshot)
        histories_at.append(by_time)
        spans.append(coverage_spans(by_account[account.provider, account.account_ref],
                                    RETURN_CASH_SCAN_KINDS))
    ordered = sorted(activities, key=lambda row: (
        row.occurred_at, row.provider.value, row.account_ref, row.provider_transaction_id,
    ))
    blockers = [row for row in ordered if blocks_transfer_free_return(row)]
    blocker_times = [row.occurred_at for row in blockers]
    account_snapshots = {(row.provider, row.account_ref): row.snapshot_id for row in accounts}
    blocking_intervals: dict[int, list[dict[str, str]]] = defaultdict(list)
    shared = sorted(set.intersection(*(set(history) for history in histories_at)))
    gaps: dict[str, int] = defaultdict(int)
    first_gaps: dict[str, dict[str, Any]] = {}
    visible_receipts: dict[tuple[VendorId, str], list[AccountActivityCoverageReceipt]] = (
        defaultdict(list)
    )
    for receipt in receipts:
        if receipt.fetched_at <= now:
            visible_receipts[receipt.provider, receipt.account_ref].append(receipt)

    def gap_detail(account: AccountSnapshot, gap: dict[str, datetime]) -> dict[str, Any]:
        diagnosis = describe_coverage_gap(
            visible_receipts[account.provider, account.account_ref], gap, RETURN_CASH_SCAN_KINDS,
        )
        return {
            **{name: value.astimezone(UTC).isoformat() for name, value in gap.items()},
            **diagnosis.model_dump(
                exclude={"activity_kinds_without_continuous_coverage"}
                if not diagnosis.activity_kinds_without_continuous_coverage else None,
            ),
        }

    requested_gaps = {
        account.snapshot_id: gap_detail(account, gap)
        for account, account_spans in zip(accounts, spans, strict=True)
        if start < end and (gap := first_coverage_gap(account_spans, start, end)) is not None
    }
    first_valuation_gaps: dict[str, dict[str, Any]] = {}
    run: list[tuple[datetime, tuple[AccountSnapshot, ...]]] = []
    best = []
    previous_verified: datetime | None = None
    for at in shared:
        rows = [history[at] for history in histories_at]
        unverified = False
        for account, items in zip(accounts, rows, strict=True):
            reason = (
                _nav_gap(items[0], projections, now)
                if len(items) == 1 else "MULTIPLE_SNAPSHOTS"
            )
            if reason is None:
                continue
            unverified = True
            first_valuation_gaps.setdefault(account.snapshot_id, {
                "at": at.astimezone(UTC).isoformat(),
                "candidate_count": len(items),
                "candidate_snapshot_id": items[0].snapshot_id if len(items) == 1 else None,
                "reason": reason,
            })
        if unverified:
            gaps["UNVERIFIED_COMMON_VALUATION"] += 1
            run = []
            continue
        sources = tuple(items[0] for items in rows)
        if previous_verified is not None:
            previous = previous_verified
            blocker = bisect_left(blocker_times, previous)
            coverage_gap = False
            for account, account_spans in zip(accounts, spans, strict=True):
                if covering_span(account_spans, previous, at) is not None:
                    continue
                coverage_gap = True
                if account.snapshot_id not in first_gaps:
                    gap = first_coverage_gap(account_spans, previous, at)
                    assert gap is not None
                    first_gaps[account.snapshot_id] = gap_detail(account, gap)
            has_blocker = blocker < len(blockers) and blocker_times[blocker] <= at
            if coverage_gap:
                gaps["ACTIVITY_COVERAGE_GAP"] += 1
            if has_blocker:
                gaps["TRANSFER_OR_UNVERIFIED_ACTIVITY"] += 1
                interval = {
                    "start": previous.astimezone(UTC).isoformat(),
                    "end": at.astimezone(UTC).isoformat(),
                }
                for index in range(blocker, bisect_right(blocker_times, at, lo=blocker)):
                    blocking_intervals[index].append(interval)
            if coverage_gap or has_blocker:
                run = []
        run.append((at, sources))
        previous_verified = at
        if len(run) >= 2:
            best = run
    def cash_evidence(row: AccountTransaction) -> dict[str, Any]:
        return {
            **ReturnTransferDTO.model_validate(row).model_dump(mode="json"),
            "account_snapshot_id": account_snapshots[row.provider, row.account_ref],
            "kind": row.kind.value,
            **return_transfer_source(row),
            **({"unresolved_security": True} if row.is_unresolved_security_movement else {}),
        }

    comparisons = _transfer_comparisons(blockers, account_snapshots)
    cash = [
        {**cash_evidence(row), "interrupted_intervals": blocking_intervals.get(index, []),
         **({"counterpart_search": comparison} if (comparison := comparisons.get((
             account_snapshots[row.provider, row.account_ref], row.provider_transaction_id,
         ))) is not None else {})}
        for index, row in reversed(tuple(enumerate(blockers)))
    ]
    internal = [cash_evidence(row) for row in reversed(ordered) if row.is_internal_cash_movement]
    result: dict[str, Any] = {
        "common_valuation_count": len(shared), "gaps": dict(gaps), "window": None,
        "blocking_cash_total": len(cash),
        "blocking_cash": cash[cash_offset : cash_offset + 20],
    }
    if internal:
        result["internal_cash_total"] = len(internal)
        result["internal_cash"] = internal[cash_offset : cash_offset + 20]
    references = []
    if best:
        first, last = best[0][0], best[-1][0]
        for account_spans in spans:
            span = covering_span(account_spans, first, last)
            assert span is not None
            references.append(span.references(first, last))
        result["window"] = {
            "period_start": first, "period_end": last, "valuation_count": len(best),
            "sources": [
                {
                    "account_snapshot_id": account.snapshot_id,
                    "opening_snapshot_id": best[0][1][index].snapshot_id,
                    "closing_snapshot_id": best[-1][1][index].snapshot_id,
                    "coverage_receipt_ids": references[index],
                }
                for index, account in enumerate(accounts)
            ],
        }
    evidence: list[object] = [
        [row.snapshot_id for row in accounts], reference_currency, cash, sorted(gaps.items()),
        len(shared), [[snapshot.snapshot_id for snapshot in rows] for _, rows in best], references,
    ]
    if currency_boundaries:
        result["reporting_currency_boundaries"] = currency_boundaries
        evidence.append({"reporting_currency_boundaries": currency_boundaries})
    if internal:
        evidence.append({"internal_cash": internal})
    if first_gaps:
        result["first_activity_coverage_gaps"] = first_gaps
        evidence.append({
            snapshot_id: {"start": gap["start"], "end": gap["end"]}
            for snapshot_id, gap in first_gaps.items()
        })
    if requested_gaps:
        result["requested_activity_coverage_gaps"] = requested_gaps
        evidence.append({
            "requested_activity_coverage_gaps": {
                snapshot_id: (gap["start"], gap["end"])
                for snapshot_id, gap in requested_gaps.items()
            },
        })
    if first_valuation_gaps:
        result["first_common_valuation_gaps"] = first_valuation_gaps
        evidence.append({
            snapshot_id: {key: value for key, value in gap.items() if key != "reason"}
            for snapshot_id, gap in first_valuation_gaps.items()
        })
    result["blocking_cash_id"] = hashlib.sha256(
        json.dumps(evidence, sort_keys=True).encode(),
    ).hexdigest()
    return CombinedReturnBasis(result, tuple(rows for _, rows in best))


def measure_combined_return(
    currency: str, amounts: tuple[tuple[datetime, Decimal | None], ...],
) -> dict[str, Decimal | None]:
    valuations = tuple(
        ReturnValuation(at, currency, value, Decimal(0), ()) for at, value in amounts
    )
    twr = None
    if all(value is not None and value > 0 for _, value in amounts):
        twr = PerformanceCalculator.measure_transfer_free_twr(valuations)
    return {"twr": twr, "opening_equity": amounts[0][1], "closing_equity": amounts[-1][1]}


def return_window_id(
    provider: VendorId,
    account: str,
    currency: str,
    points: Sequence[DailyEquityPoint | DailyEquityPointDTO],
    activities: Sequence[AccountTransaction],
    references: tuple[str, ...],
) -> str:
    """Bind later reads to the same valuations and funding evidence."""
    ordered = sorted(activities, key=lambda a: (a.occurred_at, a.provider_transaction_id))
    facts: list[object] = [
        PerformanceCalculator.algorithm_version,
        provider.value,
        account,
        currency,
        references,
        [
            [
                p.source_snapshot_id,
                p.valuation_at.astimezone(UTC).isoformat(),
                str(p.equity_value),
                "ACCOUNT_AS_OF_FETCH_TIME" in p.warning_codes,
            ]
            for p in points
        ],
        [
            [
                a.provider_transaction_id,
                a.occurred_at.astimezone(UTC).isoformat(),
                a.currency,
                None if a.cash_amount is None else str(a.cash_amount),
                a.kind.value,
                return_transfer_source(a),
            ]
            for a in ordered
            if a.is_internal_cash_movement or blocks_transfer_free_return(a)
        ],
    ]
    return hashlib.sha256(json.dumps(facts, separators=(",", ":")).encode()).hexdigest()


def _window_evidence(
    window: tuple[AccountSnapshot, ...],
    references: tuple[str, ...],
    measured: PerformanceSeries,
    ledger: tuple[AccountTransaction, ...],
    projections: dict[str, list[DailyEquitySnapshot]] | None,
) -> CoveredReturnWindowDTO:
    # Keep NAV provenance even where unrelated position/order details made the
    # immutable Daily Equity rows partial. Never use their cached flow subtotal.
    notes = {code for s in window for code in s.warning_codes}
    differences: list[RecordedFlowDifferenceDTO] = []
    if any("ACCOUNT_AS_OF_FETCH_TIME" in p.warning_codes for p in measured.points):
        notes.add("ACCOUNT_AS_OF_FETCH_TIME")
    if projections is not None:
        notes.update(
            code for s in window for row in projections[s.snapshot_id] for code in row.warning_codes
        )
        if any(
            DailyEquityCoverageStatus.PARTIAL in (row.coverage_status, row.quality_status)
            for s in window
            for row in projections[s.snapshot_id]
        ):
            notes.add("PARTIAL_DAILY_EQUITY_NAV_VERIFIED")
        for point in measured.points[1:]:
            verified = point.net_external_cash_flow_since_previous
            if verified is None:
                continue
            for row in projections[point.source_snapshot_id]:
                recorded = row.net_external_cash_flow_since_previous
                if recorded is not None and recorded != verified:
                    differences.append(
                        RecordedFlowDifferenceDTO(
                            source_snapshot_id=point.source_snapshot_id,
                            valuation_at=point.valuation_at,
                            recorded=recorded,
                            verified=verified,
                        )
                    )
    notes.update(
        code
        for code in measured.warning_codes
        if code.startswith(("TWR_", "XIRR_", "DRAWDOWN_", "EXTERNAL_FLOW_"))
    )
    activities = tuple(
        a for a in ledger
        if window[0].account_as_of <= a.occurred_at <= window[-1].account_as_of
    )
    flows = sorted(
        (a for a in activities if is_cash_transfer(a)),
        key=lambda a: (a.occurred_at, a.provider_transaction_id),
    )
    return CoveredReturnWindowDTO(
        window_id=return_window_id(
            window[0].provider,
            window[0].account_ref,
            window[0].base_currency,
            measured.points,
            activities,
            references,
        ),
        provider=window[0].provider,
        account_ref=window[0].account_ref,
        currency=window[0].base_currency,
        period_start=window[0].account_as_of,
        period_end=window[-1].account_as_of,
        opening_snapshot_id=window[0].snapshot_id,
        closing_snapshot_id=window[-1].snapshot_id,
        valuation_count=len(window),
        coverage_receipt_ids=references,
        external_flow_ids=tuple(a.provider_transaction_id for a in flows),
        transfers=tuple(ReturnTransferDTO.model_validate(a) for a in flows[:20]),
        recorded_flow_difference_count=len(differences),
        recorded_flow_differences=tuple(differences[:20]),
        twr=measured.twr,
        xirr=measured.xirr,
        maximum_drawdown=measured.maximum_drawdown,
        twr_status=measured.twr_status,
        xirr_status=measured.xirr_status,
        drawdown_status=measured.drawdown_status,
        warning_codes=tuple(sorted(notes)),
        algorithm_version=measured.algorithm_version,
    )


def build_return_series(
    calculator: PerformanceCalculator,
    *,
    snapshots: tuple[AccountSnapshot, ...],
    daily: tuple[DailyEquitySnapshot, ...] | None,
    receipts: tuple[AccountActivityCoverageReceipt, ...],
    activities: tuple[AccountTransaction, ...],
    cycles: tuple[TradeCycle, ...],
    start: datetime,
    end: datetime,
    now: datetime,
    include_transfer_free_evidence: bool = False,
) -> tuple[PerformanceSeriesDTO, ...]:
    projections = _visible_daily_projections(daily, now)
    by_account = coverage_by_account(receipts, now)
    groups: dict[tuple[str, str, VendorId], list[AccountSnapshot]] = defaultdict(list)
    environments: dict[tuple[VendorId, str], set[str]] = defaultdict(set)
    for source in snapshots:
        groups[source.account_ref, source.base_currency, source.provider].append(source)
        environments[source.provider, source.account_ref].add(source.environment.value)
    for activity in activities:
        if is_cash_transfer(activity):
            groups.setdefault((activity.account_ref, activity.currency, activity.provider), [])
    for cycle in cycles:
        if cycle.currency:
            groups.setdefault((cycle.account_ref, cycle.currency, cycle.provider), [])
    result: list[PerformanceSeriesDTO] = []
    for (account, currency, provider), history in sorted(groups.items()):
        history.sort(key=lambda source: (source.account_as_of, source.snapshot_id))
        exact_account = len(environments[provider, account]) == 1
        matching = by_account[provider, account] if exact_account else []
        spans = coverage_spans(matching, RETURN_CASH_EVIDENCE_KINDS)
        eligible = {s.snapshot_id for s in history if _nav_gap(s, projections, now) is None}
        window, span = _latest_window(history, spans, eligible)
        whole = (
            bool(window) and window[0].account_as_of == start and window[-1].account_as_of == end
        )
        inputs = tuple(s for s in history if projections is None or s.snapshot_id in projections)
        ledger = tuple(a for a in activities if a.provider is provider and a.account_ref == account)
        scoped_cycles = tuple(
            c for c in cycles if c.provider is provider and c.account_ref == account
        )
        # Income and fees require separate activity coverage.
        income_spans = coverage_spans(
            matching,
            {
                AccountTransactionKind.TRADE,
                AccountTransactionKind.DIVIDEND,
                AccountTransactionKind.INTEREST,
                AccountTransactionKind.FEE,
            },
        )
        income_complete = whole and any(
            span.start <= start and end <= span.end for span in income_spans
        )
        series = calculator.calculate_series(
            snapshots=inputs,
            transactions=ledger,
            cycles=scoped_cycles,
            account_ref=account,
            currency=currency,
            start=start,
            end=end,
            coverage_status=PerformanceStatus.COMPLETE if whole else PerformanceStatus.INCOMPLETE,
            income_coverage_complete=income_complete,
        )
        dto = PerformanceSeriesDTO.from_domain(series)
        # A transfer list alone cannot prove zero. Keep observed transfer IDs
        # while withholding each subtotal whose own interval lacks coverage.
        verified_points = []
        previous_at = None
        for point in dto.points:
            if previous_at is None:
                point = point.model_copy(update={"net_external_cash_flow_since_previous": None})
            elif not any(
                span.start <= previous_at < point.valuation_at <= span.end for span in spans
            ):
                point = point.model_copy(
                    update={
                        "net_external_cash_flow_since_previous": None,
                        "coverage_status": PerformanceStatus.INCOMPLETE,
                        "warning_codes": tuple(
                            sorted(
                                set(point.warning_codes)
                                | {"EXTERNAL_CASH_FLOW_COVERAGE_UNAVAILABLE"}
                            )
                        ),
                    }
                )
            verified_points.append(point)
            previous_at = point.valuation_at
        dto = dto.model_copy(update={"points": tuple(verified_points)})
        if dto.provider is None:
            dto = dto.model_copy(update={"provider": provider})
        evidence_notes: set[str] = set()
        if len(environments[provider, account]) > 1:
            evidence_notes.add("ACCOUNT_ENVIRONMENT_AMBIGUOUS")
        if any(s.snapshot_id not in eligible for s in history):
            evidence_notes.add("RETURN_NAV_SOURCE_UNVERIFIED")
        if not any(span.start <= start and end <= span.end for span in spans):
            evidence_notes.add("RETURN_TRANSFER_COVERAGE_INCOMPLETE")
        if evidence_notes:
            dto = dto.model_copy(
                update={
                    "warning_codes": tuple(sorted(set(dto.warning_codes) | evidence_notes)),
                    "status": PerformanceStatus.INCOMPLETE,
                }
            )
        if span is not None:
            measured = (
                series
                if whole
                else calculator.calculate_series(
                    snapshots=window,
                    transactions=ledger,
                    account_ref=account,
                    currency=currency,
                    start=window[0].account_as_of,
                    end=window[-1].account_as_of,
                    income_coverage_complete=False,
                )
            )
            references = span.references(window[0].account_as_of, window[-1].account_as_of)
            covered = _window_evidence(window, references, measured, ledger, projections)
            if covered.twr is None or include_transfer_free_evidence:
                covered = covered.model_copy(
                    update={
                        "transfer_free_return": _latest_transfer_free_return(
                            calculator, series.points, ledger, history,
                            coverage_spans(matching, RETURN_CASH_SCAN_KINDS), eligible,
                        )
                    }
                )
            dto = dto.model_copy(update={"covered_window": covered})
        result.append(dto)
    return tuple(result)
