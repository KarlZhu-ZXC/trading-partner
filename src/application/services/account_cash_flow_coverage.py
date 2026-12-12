"""Exact receipt windows and signed external transfers shared by native account reads."""

import re
from bisect import bisect_right
from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, localcontext
from typing import Protocol

from application.dto.account_transactions import (
    AccountCoverageDiagnosisDTO,
    AccountCoverageGapReason,
)
from application.ports.account_transaction_repository import AccountTransactionRepository
from domain.common.enums import VendorId
from domain.portfolio.enums import AccountActivityCoverageStatus, AccountTransactionKind
from domain.portfolio.models import AccountActivityCoverageReceipt, AccountTransaction

RETURN_CASH_EVIDENCE_KINDS = (AccountTransactionKind.TRANSFER, AccountTransactionKind.OTHER)
RETURN_CASH_SCAN_KINDS = (*RETURN_CASH_EVIDENCE_KINDS, AccountTransactionKind.CORPORATE_ACTION)
CYCLE_ACTIVITY_KINDS = frozenset((
    AccountTransactionKind.TRADE, AccountTransactionKind.TRANSFER,
    AccountTransactionKind.CORPORATE_ACTION, AccountTransactionKind.OTHER,
))
UNCLASSIFIED_CASH_WARNING = "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"
CASH_COVERAGE_WARNING = "EXTERNAL_FLOW_COVERAGE_INCOMPLETE"


def is_unclassified_cash(activity: AccountTransaction) -> bool:
    return (
        activity.kind is AccountTransactionKind.OTHER
        and activity.instrument_id is None
        and activity.cash_amount != 0
        and not activity.is_internal_cash_movement
    )


def has_unverified_external_flow(activity: AccountTransaction) -> bool:
    return activity.is_unresolved_security_movement or is_unclassified_cash(activity)


def is_cash_transfer(activity: AccountTransaction) -> bool:
    return (
        activity.kind is AccountTransactionKind.TRANSFER
        and not activity.is_unresolved_security_movement
    )


class CurrencyAmount(Protocol):
    @property
    def currency(self) -> str: ...
    @property
    def cash_amount(self) -> Decimal | None: ...


type AccountCoverage = dict[tuple[VendorId, str], list[AccountActivityCoverageReceipt]]


def coverage_by_account(
    receipts: tuple[AccountActivityCoverageReceipt, ...], now: datetime
) -> AccountCoverage:
    by_account: AccountCoverage = defaultdict(list)
    for r in receipts:
        if (
            r.status is AccountActivityCoverageStatus.COMPLETE
            and not r.gap_codes
            and r.fetched_at <= now
        ):
            by_account[r.provider, r.account_ref].append(r)
    return by_account


def transfer_subtotal(flows: Sequence[CurrencyAmount], currency: str) -> Decimal | None:
    amounts = [f.cash_amount for f in flows if f.currency == currency and f.cash_amount is not None]
    if len(amounts) != len(flows):
        return None
    return sum_ledger_amounts(amounts)


def sum_ledger_amounts(amounts: Sequence[Decimal]) -> Decimal:
    if not amounts:
        return Decimal(0)
    with localcontext() as context:
        places = max(0, -min(int(v.as_tuple().exponent) for v in amounts))
        integer_digits = max(1, max(v.adjusted() + 1 for v in amounts))
        context.prec = max(context.prec, places + integer_digits + len(str(len(amounts))) + 1)
        return sum(amounts, Decimal(0))


def complete_sum(values: Sequence[Decimal | None]) -> Decimal | None:
    """An empty set sums to zero. A missing amount leaves the total unknown."""
    known = [value for value in values if value is not None]
    return sum_ledger_amounts(known) if len(known) == len(values) else None


@dataclass(frozen=True, slots=True)
class ActivityAmounts:
    dividends: Decimal | None
    interest: Decimal | None
    known_fees: Decimal
    fees_complete: bool
    warnings: tuple[str, ...]


def activity_amounts(rows: Sequence[AccountTransaction]) -> ActivityAmounts:
    """Aggregate one currency and window. A separate charge may report both fields."""
    dividends, interest, fees = [], [], []
    for row in rows:
        if row.kind is AccountTransactionKind.DIVIDEND:
            dividends.append(row.cash_amount)
        elif row.kind is AccountTransactionKind.INTEREST:
            interest.append(row.cash_amount)
        elif row.kind is AccountTransactionKind.TRADE:
            fees.append(row.fees)
        elif row.kind is AccountTransactionKind.FEE:
            fees.append(row.cash_amount.copy_abs() if row.cash_amount is not None else row.fees)
    dividend_total, interest_total = complete_sum(dividends), complete_sum(interest)
    known = [fee for fee in fees if fee is not None]
    warnings = []
    if dividend_total is None:
        warnings.append("DIVIDEND_ACTIVITY_AMOUNT_UNAVAILABLE")
    if interest_total is None:
        warnings.append("INTEREST_ACTIVITY_AMOUNT_UNAVAILABLE")
    if len(known) != len(fees):
        warnings.append("FEE_ACTIVITY_AMOUNT_UNAVAILABLE")
    return ActivityAmounts(
        dividend_total, interest_total, sum_ledger_amounts(known), len(known) == len(fees),
        tuple(warnings),
    )


@dataclass
class CoverageSpan:
    start: datetime
    end: datetime
    receipts: list[AccountActivityCoverageReceipt]

    def references(self, start: datetime, end: datetime) -> tuple[str, ...]:
        return tuple(row.receipt_id for row in self.receipts_for(start, end))

    def receipts_for(
        self, start: datetime, end: datetime,
    ) -> tuple[AccountActivityCoverageReceipt, ...]:
        # Include only the receipts needed to cover this particular interval.
        selected: list[AccountActivityCoverageReceipt] = []
        index, frontier = 0, start
        while frontier < end:
            next_end, best = frontier, None
            while index < len(self.receipts) and self.receipts[index].effective_start <= frontier:
                receipt = self.receipts[index]
                observed_end = min(receipt.effective_end, receipt.fetched_at)
                if observed_end > next_end:
                    next_end, best = observed_end, receipt
                index += 1
            if best is None:
                return ()
            selected.append(best)
            frontier = next_end
        return tuple(selected)


def coverage_spans(
    receipts: list[AccountActivityCoverageReceipt], required: Collection[AccountTransactionKind]
) -> list[CoverageSpan]:
    spans: list[CoverageSpan] = []
    required_kinds = set(required)
    for r in sorted(receipts, key=lambda r: (r.effective_start, r.effective_end, r.receipt_id)):
        if (
            not required_kinds.issubset(r.supported_kinds)
            or required_kinds.intersection(r.unavailable_kinds)
        ):
            continue
        observed_end = min(r.effective_end, r.fetched_at)
        if observed_end <= r.effective_start:
            continue
        if spans and r.effective_start <= spans[-1].end:
            spans[-1].end = max(spans[-1].end, observed_end)
            spans[-1].receipts.append(r)
        else:
            spans.append(CoverageSpan(r.effective_start, observed_end, [r]))
    return spans


def covering_span(
    spans: Sequence[CoverageSpan], start: datetime, end: datetime,
) -> CoverageSpan | None:
    """Search the ordered, non-overlapping intervals returned by coverage_spans."""
    index = bisect_right(spans, start, key=lambda span: span.start) - 1
    return spans[index] if index >= 0 and end <= spans[index].end else None


def first_coverage_gap(
    spans: Sequence[CoverageSpan], start: datetime, end: datetime,
) -> dict[str, datetime] | None:
    for span in spans:
        if span.end < start:
            continue
        if span.start > start:
            return {"start": start, "end": min(span.start, end)}
        if span.end >= end:
            return None
        start = span.end
    return {"start": start, "end": end}


def describe_coverage_gap(
    records: Sequence[AccountActivityCoverageReceipt], gap: dict[str, datetime],
    required: Collection[AccountTransactionKind],
) -> AccountCoverageDiagnosisDTO:
    start, end = gap["start"], gap["end"]
    overlaps = [
        row for row in records
        if max(start, row.effective_start) < min(end, row.effective_end, row.fetched_at)
    ]
    reason: AccountCoverageGapReason
    if covering_span(coverage_spans(overlaps, ()), start, end) is None:
        reason = "TIME_WINDOW"
    elif covering_span(coverage_spans(overlaps, required), start, end) is None:
        reason = "ACTIVITY_TYPES"
    else:
        reason = "RECEIPT_INCOMPLETE"
    codes = tuple(sorted({
        code for row in overlaps for code in row.gap_codes
        if re.fullmatch(r"[A-Z][A-Z0-9_]{0,127}", code)
    }))[:12]
    kinds: tuple[AccountTransactionKind, ...] = ()
    if reason == "ACTIVITY_TYPES":
        kinds = tuple(
            kind for kind in sorted(required)
            if covering_span(coverage_spans(overlaps, {kind}), start, end) is None
        )
        if not kinds:
            reason = "SPLIT_ACTIVITY_TYPES"
    return AccountCoverageDiagnosisDTO(
        reason=reason, receipt_warning_codes=codes,
        activity_kinds_without_continuous_coverage=kinds,
    )


def read_account_coverage_records(
    ledger: AccountTransactionRepository, source: AccountTransaction, *,
    start: datetime, end: datetime, now: datetime,
) -> list[AccountActivityCoverageReceipt]:
    records = ledger.list_coverage(
        providers=(source.provider,), account_refs=(source.account_ref,),
        start=start, end=end, limit=None,
    )
    return [
        row for row in records
        if (row.provider, row.account_ref) == (source.provider, source.account_ref)
        and row.fetched_at <= now
    ]


def select_account_coverage(
    records: list[AccountActivityCoverageReceipt], *,
    start: datetime, end: datetime, required: Collection[AccountTransactionKind],
) -> tuple[tuple[AccountActivityCoverageReceipt, ...], dict[str, datetime] | None]:
    spans = coverage_spans([
        row for row in records
        if row.status is AccountActivityCoverageStatus.COMPLETE and not row.gap_codes
    ], required)
    span = covering_span(spans, start, end)
    return (span.receipts_for(start, end), None) if span else (
        (), first_coverage_gap(spans, start, end),
    )
