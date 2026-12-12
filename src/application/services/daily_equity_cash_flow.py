"""Reconcile per-valuation cash flows without changing archived NAV projections."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import datetime
from itertools import groupby
from operator import attrgetter

from application.dto.daily_equity import DailyEquitySnapshotDTO
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.daily_equity_repository import DailyEquityRepository, EquitySourceIdentity
from application.services.account_cash_flow_coverage import (
    RETURN_CASH_EVIDENCE_KINDS,
    RETURN_CASH_SCAN_KINDS,
    UNCLASSIFIED_CASH_WARNING,
    coverage_by_account,
    coverage_spans,
    covering_span,
    has_unverified_external_flow,
    is_cash_transfer,
    transfer_subtotal,
)
from domain.common.enums import VendorId
from domain.performance.daily_equity import DAILY_EQUITY_NAV_VERSION, DailyEquitySnapshot
from domain.portfolio.enums import AccountEnvironment
from domain.portfolio.models import AccountTransaction


def _matches_source(
    row: DailyEquitySnapshot, origin: EquitySourceIdentity | None, now: datetime
) -> bool:
    return (
        origin is not None
        and origin.environment is AccountEnvironment.REAL
        and origin.provider in {VendorId.SCHWAB, VendorId.MOOMOO}
        and row.algorithm_version in {"daily_equity_v1", DAILY_EQUITY_NAV_VERSION}
        and row.account_ref == origin.account_ref
        and row.currency == origin.currency
        and row.source_snapshot_as_of == row.valuation_at == origin.as_of
        and row.source_fetched_at == origin.fetched_at <= row.materialized_at <= now
        and "MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED" not in row.warning_codes
    )


def reconcile_daily_flows(
    selected: tuple[DailyEquitySnapshot, ...],
    *,
    history: tuple[DailyEquitySnapshot, ...],
    repository: DailyEquityRepository,
    ledger: AccountTransactionRepository,
    now: datetime,
) -> tuple[DailyEquitySnapshotDTO, ...]:
    by_id = {r.daily_equity_snapshot_id: DailyEquitySnapshotDTO.from_domain(r) for r in selected}
    origins = repository.source_identities(
        tuple(dict.fromkeys(r.source_snapshot_id for r in history))
    )
    environments: dict[tuple[VendorId, str], set[AccountEnvironment]] = defaultdict(set)
    for origin in origins.values():
        environments[origin.provider, origin.account_ref].add(origin.environment)
    intervals: list[tuple[EquitySourceIdentity, DailyEquitySnapshot, DailyEquitySnapshot]] = []
    ordered = sorted(
        history, key=lambda r: (r.account_ref, r.currency, r.valuation_at, r.source_snapshot_id)
    )
    for _, account_rows in groupby(ordered, key=lambda r: (r.account_ref, r.currency)):
        previous: dict[VendorId, DailyEquitySnapshot] = {}
        for _, bucket in groupby(account_rows, key=lambda r: r.valuation_at):
            same_time = tuple(bucket)
            if any(r.source_snapshot_id not in origins for r in same_time):
                previous.clear()
                continue
            by_provider: dict[VendorId, list[DailyEquitySnapshot]] = defaultdict(list)
            for r in same_time:
                by_provider[origins[r.source_snapshot_id].provider].append(r)
            for provider, rows in by_provider.items():
                row = rows[0]
                if (
                    len(rows) > 1
                    or len(environments[provider, row.account_ref]) > 1
                    or not _matches_source(row, origins[row.source_snapshot_id], now)
                ):
                    previous.pop(provider, None)
                    continue
                prior = previous.get(provider)
                previous[provider] = row
                key = row.daily_equity_snapshot_id
                if key not in by_id:
                    continue
                if prior is None:
                    by_id[key] = by_id[key].model_copy(
                        update={"cash_flow_basis": "PRIOR_VALUATION_UNAVAILABLE"}
                    )
                else:
                    intervals.append((origins[row.source_snapshot_id], prior, row))
    if not intervals:
        return tuple(by_id.values())
    lower = min(prior.valuation_at for _, prior, _ in intervals)
    upper = max(row.valuation_at for _, _, row in intervals)
    providers = tuple(sorted({origin.provider for origin, _, _ in intervals}))
    refs = tuple(sorted({row.account_ref for _, _, row in intervals}))
    receipts = ledger.list_coverage(
        providers=providers, account_refs=refs, start=lower, end=upper, limit=None
    )
    coverage = {
        identity: coverage_spans(group, RETURN_CASH_EVIDENCE_KINDS)
        for identity, group in coverage_by_account(receipts, now).items()
    }
    transfers: dict[tuple[VendorId, str], list[AccountTransaction]] = defaultdict(list)
    uncertain: dict[tuple[VendorId, str], list[datetime]] = defaultdict(list)
    for tx in ledger.list(
        providers=providers,
        account_refs=refs,
        kinds=RETURN_CASH_SCAN_KINDS,
        start=lower,
        end=upper,
        limit=None,
    ):
        if tx.account_ref not in refs:
            continue
        if is_cash_transfer(tx):
            transfers[tx.provider, tx.account_ref].append(tx)
        elif has_unverified_external_flow(tx):
            uncertain[tx.provider, tx.account_ref].append(tx.occurred_at)
    for account_transfers in transfers.values():
        account_transfers.sort(key=attrgetter("occurred_at", "provider_transaction_id"))
    for times in uncertain.values():
        times.sort()
    occurred_at = attrgetter("occurred_at")
    for origin, prior, row in intervals:
        scope = (origin.provider, row.account_ref)
        account_transfers = transfers[scope]
        first = bisect_right(account_transfers, prior.valuation_at, key=occurred_at)
        stop = bisect_right(account_transfers, row.valuation_at, lo=first, key=occurred_at)
        between = account_transfers[first:stop]
        span = covering_span(coverage.get(scope, ()), prior.valuation_at, row.valuation_at)
        references = span.references(prior.valuation_at, row.valuation_at) if span else ()
        times = uncertain[scope]
        index = bisect_left(times, prior.valuation_at)
        ambiguous = index < len(times) and times[index] <= row.valuation_at
        total = transfer_subtotal(between, row.currency) if references and not ambiguous else None
        basis = (
            "VERIFIED_TRANSFER_LEDGER"
            if total is not None
            else (
                "NATIVE_TRANSFER_VALUE_UNAVAILABLE"
                if references
                else "TRANSFER_COVERAGE_INCOMPLETE"
            )
        )
        key = row.daily_equity_snapshot_id
        warnings = set(row.warning_codes)
        if ambiguous:
            basis = UNCLASSIFIED_CASH_WARNING
            warnings.add(UNCLASSIFIED_CASH_WARNING)
        if (
            total is not None
            and row.net_external_cash_flow_since_previous is not None
            and total != row.net_external_cash_flow_since_previous
        ):
            warnings.add("RECORDED_EXTERNAL_FLOW_DIFFERS_FROM_LEDGER")
        by_id[key] = by_id[key].model_copy(
            update={
                "net_external_cash_flow_since_previous": total,
                "cash_flow_basis": basis,
                "previous_source_snapshot_id": prior.source_snapshot_id,
                "external_flow_ids": tuple(tx.provider_transaction_id for tx in between),
                "transfer_coverage_receipt_ids": references,
                "warning_codes": tuple(sorted(warnings)),
            }
        )
    return tuple(by_id.values())
