"""Review the reconstructed trading cycle containing an exact immutable fill."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import replace
from datetime import datetime
from itertools import chain
from operator import attrgetter

from application.dto.account_transactions import AccountTransactionDTO, TradeCycleQueryInput
from application.dto.investment_process import (
    FillCycleCoverageGapDTO,
    FillCycleReceiptDTO,
    FillCycleReviewDTO,
    ProcessActivityAnchor,
)
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.services.account_cash_flow_coverage import (
    CYCLE_ACTIVITY_KINDS,
    AccountCoverage,
    coverage_by_account,
    coverage_spans,
    covering_span,
    describe_coverage_gap,
    read_account_coverage_records,
    select_account_coverage,
    sum_ledger_amounts,
)
from application.services.performance_calculator import PerformanceCalculator
from domain.common.enums import AssetType, VendorId
from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id
from domain.portfolio.enums import AccountTransactionKind as Kind
from domain.portfolio.enums import TradeCycleQuality, TradeCycleStatus
from domain.portfolio.models import AccountTransaction, TradeCycle
from domain.portfolio.trade_cycle_overrides import TradeCycleOverrideProjection


def _verify_window(
    events: Iterable[AccountTransaction], source: AccountTransaction, cycle: TradeCycle
) -> tuple[set[str], AccountTransaction | None]:
    """Check the complete recorded interval, including events without a security identity."""
    warnings: set[str] = set()
    trade_ids = set()
    first_unresolved = None
    for row in events:
        if row.instrument_id not in (None, source.instrument_id):
            continue
        if row.kind is Kind.TRADE:
            trade_ids.add(row.provider_transaction_id)
        elif row.kind is Kind.CORPORATE_ACTION or row.is_unresolved_security_movement:
            warnings.add("CYCLE_UNRESOLVED_SECURITY_ACTIVITY")
            if first_unresolved is None or (
                row.occurred_at, row.provider_transaction_id
            ) < (first_unresolved.occurred_at, first_unresolved.provider_transaction_id):
                first_unresolved = row
        elif row.kind is Kind.FEE:
            warnings.add("CYCLE_SEPARATE_FEE_UNALLOCATED")
    if trade_ids != set(cycle.activity_ids):
        warnings.add("CYCLE_LEDGER_MEMBERSHIP_UNVERIFIED")
    return warnings, first_unresolved


def _path_issues(
    cycle: TradeCycle, fills: tuple[AccountTransaction, ...],
    recompute: set[str],
) -> set[str]:
    issues: set[str] = set()
    if cycle.cycle_id in recompute:
        issues.add("CYCLE_MANUAL_CHANGE_REQUIRES_RECOMPUTE")
    if len({r.occurred_at for r in fills}) != len(fills):
        issues.add("CYCLE_SAME_TIME_ORDER_UNKNOWN")
    if not cycle.instrument_id or parse_instrument_id(cycle.instrument_id)[0] not in {
        AssetType.EQUITY, AssetType.ETF,
    }:
        issues.add("CYCLE_CONTRACT_BASIS_UNVERIFIED")
    if cycle.quality is not TradeCycleQuality.COMPLETE and set(cycle.warning_codes) != {
        "TRANSACTION_FEES_UNAVAILABLE"
    }:
        issues.add("CYCLE_QUALITY_INCOMPLETE")
    return issues


def verified_behavior_cycles(
    ledger: AccountTransactionRepository, projection: TradeCycleOverrideProjection,
    rows: tuple[AccountTransaction, ...], *, as_of: datetime, instrument_filtered: bool,
    coverage: AccountCoverage | None = None, closed_since: datetime | None = None,
) -> tuple[TradeCycle, ...]:
    """Use the same receipt, order and membership gates as individual fill reviews in bulk."""
    cycles = projection.effective_projection.cycles
    if closed_since is not None:
        # Return only the requested cohort. Keep the entire underlying ledger
        # for receipt and membership checks, including pre-window openings.
        cycles = tuple(c for c in cycles if c.closed_at and c.closed_at >= closed_since)
    check = [
        c for c in cycles if c.status is TradeCycleStatus.CLOSED and c.net_realized_pnl is not None
    ]
    if not check:
        return cycles
    keys = tuple(sorted({(c.provider, c.account_ref) for c in check}))
    try:
        if coverage is None:
            receipts = ledger.list_coverage(account_keys=keys, limit=None, end=as_of)
            coverage = coverage_by_account(receipts, as_of)
        spans = {
            key: coverage_spans(coverage.get(key, []), CYCLE_ACTIVITY_KINDS | {Kind.FEE})
            for key in keys
        }
        # An instrument-filtered ledger omits account-wide fees and security movements.
        if instrument_filtered and any(spans.values()):
            rows = ledger.list(
                providers=(), account_keys=keys, start=None, end=as_of, limit=None,
            )
    except Exception:  # A source failure must not turn an estimate into verified income.
        spans = {}
    # Overlapping positions share an account, not a membership scan. Keep unassigned
    # cash and security movements in their own stream, applicable to every instrument.
    recompute = projection.recompute_cycle_ids
    events: dict[tuple[VendorId, str, str | None], list[AccountTransaction]] = defaultdict(list)
    if any(spans.values()):
        for row in rows:
            events[row.provider, row.account_ref, row.instrument_id].append(row)
        for group in events.values():
            group.sort(key=attrgetter("occurred_at", "provider_transaction_id"))

    def window_for(
        key: tuple[VendorId, str, str | None], start: datetime, end: datetime
    ) -> list[AccountTransaction]:
        group = events[key]
        at = attrgetter("occurred_at")
        return group[bisect_left(group, start, key=at):bisect_right(group, end, key=at)]

    def failure(c: TradeCycle) -> str | None:
        key = (c.provider, c.account_ref)
        if not c.opened_at or not c.closed_at or c.opened_at >= c.closed_at:
            return "CYCLE_BOUNDARIES_UNVERIFIED"
        if not covering_span(spans.get(key, ()), c.opened_at, c.closed_at):
            return "CYCLE_FEE_RECEIPT_COVERAGE_MISSING"
        window = window_for((*key, c.instrument_id), c.opened_at, c.closed_at)
        fills = tuple(
            row for row in window if row.kind is Kind.TRADE and row.currency == c.currency
        )
        if (not fills or fills[0].occurred_at != c.opened_at or fills[-1].occurred_at != c.closed_at
                or tuple(row.provider_transaction_id for row in fills) != c.activity_ids):
            return "CYCLE_LEDGER_MEMBERSHIP_UNVERIFIED"
        if any(row.fees is None for row in fills):
            return "TRANSACTION_FEES_UNAVAILABLE"
        unassigned = window_for((*key, None), c.opened_at, c.closed_at)
        issues, _ = _verify_window(chain(window, unassigned), fills[0], c)
        issues.update(_path_issues(c, fills, recompute))
        return min(issues, default=None)

    excluded = {c.cycle_id: reason for c in check if (reason := failure(c))}
    return tuple(
        replace(c, net_realized_pnl=None, warning_codes=(*c.warning_codes, excluded[c.cycle_id]))
        if c.cycle_id in excluded else c for c in cycles
    )


def read_fill_cycle(
    anchor: ProcessActivityAnchor,
    ledger: AccountTransactionRepository,
    now: datetime,
    project: Callable[[TradeCycleQueryInput], TradeCycleOverrideProjection],
) -> FillCycleReviewDTO:
    key = (anchor.provider, anchor.account_ref, anchor.provider_transaction_id)
    sources = ledger.get_many((key,))
    if len(sources) != 1 or sources[0].transaction_key != key:
        raise DataContractError("The exact saved fill is unavailable")
    source = sources[0]
    if source.kind is not Kind.TRADE or source.occurred_at > now or not source.instrument_id:
        raise DataContractError("An observed trade with an exact Instrument is required")
    source_dto = AccountTransactionDTO.from_domain(source)
    result = FillCycleReviewDTO(anchor=anchor, transaction=source_dto, read_at=now)
    projection = project(
        TradeCycleQueryInput(
            providers=(source.provider,),
            account_refs=(source.account_ref,),
            instrument_ids=(source.instrument_id,),
            end=now,
        )
    )
    matches = [
        c
        for c in projection.effective_projection.cycles
        if c.provider is source.provider
        and c.account_ref == source.account_ref
        and c.instrument_id == source.instrument_id
        and c.currency == source.currency
        and source.provider_transaction_id in c.activity_ids
    ]
    if len(matches) != 1:
        warning = "CYCLE_NOT_RECONSTRUCTED" if not matches else "CYCLE_MEMBERSHIP_AMBIGUOUS"
        return result.model_copy(update={"warning_codes": (warning,)})
    cycle = matches[0]
    rows: list[AccountTransaction] = []
    for offset in range(0, len(cycle.activity_ids), 200):
        keys = tuple(
            (source.provider, source.account_ref, ref)
            for ref in cycle.activity_ids[offset : offset + 200]
        )
        rows.extend(ledger.get_many(keys))
    fills = tuple(
        sorted(
            (
                r
                for r in rows
                if r.kind is Kind.TRADE
                and r.instrument_id == source.instrument_id
                and r.provider is source.provider
                and r.account_ref == source.account_ref
                and r.currency == source.currency
                and r.occurred_at <= now
            ),
            key=lambda r: (r.occurred_at, r.provider_transaction_id),
        )
    )
    issues: set[str] = set()
    if tuple(f.provider_transaction_id for f in fills) != cycle.activity_ids or source not in fills:
        issues.add("CYCLE_LEDGER_MEMBERSHIP_UNVERIFIED")
    all_fees = not issues and all(f.fees is not None for f in fills)
    fee_issues: set[str] = set()
    receipts: tuple[FillCycleReceiptDTO, ...] = ()
    gap = None
    fee_gap = None
    diagnosis = None
    first_unresolved = None
    if cycle.status is TradeCycleStatus.OPEN:
        issues.add("CYCLE_STILL_OPEN")
    elif cycle.status is not TradeCycleStatus.CLOSED:
        issues.add("CYCLE_UNRESOLVED_POSITION")
    if cycle.status is TradeCycleStatus.CLOSED:
        if not fills or not (
            cycle.opened_at == fills[0].occurred_at
            and cycle.closed_at == fills[-1].occurred_at
            and cycle.opened_at is not None
            and cycle.closed_at is not None
            and cycle.opened_at < cycle.closed_at
        ):
            issues.add("CYCLE_BOUNDARIES_UNVERIFIED")
        else:
            records = read_account_coverage_records(
                ledger, source, start=cycle.opened_at, end=cycle.closed_at, now=now,
            )
            coverage, fee_gap = select_account_coverage(
                records, start=cycle.opened_at, end=cycle.closed_at,
                required=CYCLE_ACTIVITY_KINDS | {Kind.FEE},
            )
            if not coverage:
                fee_issues.add("CYCLE_FEE_RECEIPT_COVERAGE_MISSING")
                coverage, gap = select_account_coverage(
                    records, start=cycle.opened_at, end=cycle.closed_at,
                    required=CYCLE_ACTIVITY_KINDS,
                )
            receipts = tuple(FillCycleReceiptDTO.model_validate(row) for row in coverage)
            if not receipts:
                issues.add("CYCLE_RECEIPT_COVERAGE_MISSING")
            if gap:
                diagnosis = describe_coverage_gap(records, gap, CYCLE_ACTIVITY_KINDS)
            elif fee_gap and receipts:
                diagnosis = describe_coverage_gap(
                    records, fee_gap, CYCLE_ACTIVITY_KINDS | {Kind.FEE},
                )
            events = ledger.list(
                providers=(source.provider,), account_refs=(source.account_ref,),
                start=cycle.opened_at, end=cycle.closed_at, limit=None,
            )
            window_issues, first_unresolved = _verify_window(events, source, cycle)
            fee_issues.update(window_issues & {"CYCLE_SEPARATE_FEE_UNALLOCATED"})
            issues.update(window_issues - fee_issues)
    issues.update(_path_issues(cycle, fills, projection.recompute_cycle_ids))
    path_verified = not issues
    if not all_fees:
        fee_issues.add("TRANSACTION_FEES_UNAVAILABLE")
    net_verified = path_verified and not fee_issues
    performance = PerformanceCalculator.cycle_performance([cycle])[0]
    if net_verified and performance.cycle_return is None:
        issues.add("CYCLE_RETURN_UNAVAILABLE")
    return FillCycleReviewDTO(
        anchor=anchor,
        transaction=source_dto,
        read_at=now,
        cycle_id=cycle.cycle_id,
        cycle_status=cycle.status.value,
        algorithm_version=cycle.algorithm_version,
        opened_at=cycle.opened_at,
        closed_at=cycle.closed_at,
        activity_ids=cycle.activity_ids,
        fills=tuple(AccountTransactionDTO.from_domain(r) for r in fills),
        receipts=receipts,
        basis_checkpoint_ids=cycle.basis_checkpoint_ids,
        coverage_gap=FillCycleCoverageGapDTO.model_validate(gap) if gap else None,
        fee_coverage_gap=FillCycleCoverageGapDTO.model_validate(fee_gap)
        if fee_gap and receipts
        else None,
        coverage_diagnosis=diagnosis,
        first_unresolved_security_activity=(
            AccountTransactionDTO.from_domain(first_unresolved) if first_unresolved else None
        ),
        recorded_fees=sum_ledger_amounts([r.fees for r in fills if r.fees is not None])
        if all_fees
        else None,
        gross_realized_pnl=performance.gross_realized_pnl if path_verified else None,
        maximum_deployed_capital=performance.maximum_deployed_capital if path_verified else None,
        net_realized_pnl=performance.net_realized_pnl if net_verified else None,
        cycle_return=performance.cycle_return if net_verified else None,
        warning_codes=tuple(sorted(issues | fee_issues | set(cycle.warning_codes))),
    )
