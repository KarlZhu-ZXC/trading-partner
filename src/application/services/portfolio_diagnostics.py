"""Read-only accounting bridges between exact saved account snapshots."""

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal, localcontext
from typing import Any

from application.dto.portfolio_diagnostics import PortfolioDiagnosticsInput
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.clock import Clock
from application.services.account_cash_flow_coverage import (
    CYCLE_ACTIVITY_KINDS,
    RETURN_CASH_SCAN_KINDS,
    activity_amounts,
    coverage_by_account,
    coverage_spans,
    covering_span,
    has_unverified_external_flow,
    is_cash_transfer,
    sum_ledger_amounts,
    transfer_subtotal,
)
from application.services.account_service import require_saved_account
from application.services.portfolio_scenarios import scenario
from domain.common.errors import DataContractError
from domain.portfolio.budget_preview import calculate_account_budget, open_buy_gaps
from domain.portfolio.budget_valuation import UNVERIFIED_FUNDS_CURRENCY
from domain.portfolio.enums import AccountTransactionKind as Kind
from domain.portfolio.models import AccountSnapshot, AccountTransaction
from domain.portfolio.position_preview import positions_complete, reported_positions_complete

_ZERO = Decimal(0)


def _holding(book: AccountSnapshot, ref: str) -> tuple[Decimal, Decimal] | None:
    row = next((p for p in book.positions if p.instrument_id == ref), None)
    if row is None:
        return (_ZERO, _ZERO) if (
            positions_complete(book) and reported_positions_complete(book, ref)
        ) else None
    value = row.reported_value_at(book.account_as_of)
    if row.currency != book.base_currency or row.side.value != "long" or value is None:
        return None
    return row.quantity, value


def _changes(
    previous: AccountSnapshot, current: AccountSnapshot, activity: tuple[AccountTransaction, ...],
    covered: bool, flow: Decimal | None,
) -> list[dict[str, Any]]:
    before, after = previous.native_net_assets, current.native_net_assets
    if before is None or before <= 0 or after is None or after <= 0:
        return []
    trades: dict[str, list[Decimal]] = defaultdict(list)
    blocked = set()
    for row in activity:
        if row.is_unresolved_security_movement or row.kind is Kind.CORPORATE_ACTION:
            blocked.add(row.instrument_id)
        if row.kind is Kind.TRADE:
            if (
                not row.instrument_id or row.quantity is None
                or row.currency != current.base_currency
            ):
                blocked.add(row.instrument_id)
            else:
                amount = row.quantity if row.side and row.side.value == "buy" else -row.quantity
                trades[row.instrument_id].append(amount)
    items = []
    for ref in sorted({p.instrument_id for p in (*previous.positions, *current.positions)}):
        if not ref.startswith(("equity:", "etf:")):
            continue
        a, b = _holding(previous, ref), _holding(current, ref)
        if a is None or b is None:
            items.append({"instrument_id": ref, "unavailable": True})
            continue
        q0, v0 = a
        q1, v1 = b
        change = (v1 / after - v0 / before) * 100
        denominator = v1 * (before - after) * 100 / (before * after)
        cash = None if flow is None else -v1 * flow * 100 / (before * after)
        # Use the opening mark for quantity changes and ending shares for repricing.
        # A new holding has no opening mark; the separate effects stay unknown.
        matched = (
            covered and ref not in blocked and None not in blocked
            and sum_ledger_amounts(trades[ref]) == q1 - q0 and q0 > 0
        )
        quantity = v0 * (q1 - q0) * 100 / (q0 * before) if matched else None
        causes = [
            code for failed, code in (
                (not covered, "TRADE_WINDOW"),
                (ref in blocked or None in blocked, "SECURITY_EVENT"),
                (q0 <= 0, "OPENING_MARK"),
                (sum_ledger_amounts(trades[ref]) != q1 - q0, "QUANTITY_MISMATCH"),
                (flow is None, "CASH_WINDOW"),
            ) if failed
        ]
        items.append({
            "instrument_id": ref, "weight_change_pp": change,
            "opening_quantity": q0, "closing_quantity": q1,
            "opening_value": v0, "closing_value": v1, "gaps": causes,
            "quantity_pp": quantity,
            "price_pp": (v1 - v0) * 100 / before - quantity if quantity is not None else None,
            "nav_pp": denominator,
            "external_cash_pp": cash,
            "other_nav_pp": denominator - cash if cash is not None else None,
        })
    return items


class PortfolioDiagnostics:
    def __init__(
        self, snapshots: AccountSnapshotRepository, ledger: AccountTransactionRepository,
        clock: Clock,
    ) -> None:
        self._snapshots, self._ledger, self._clock = snapshots, ledger, clock

    def _comparison(self, current: AccountSnapshot) -> dict[str, Any] | None:
        account = current.provider, current.account_ref
        candidates = self._snapshots.latest_accounts(
            providers=(current.provider,), account_refs=(current.account_ref,),
            as_of=current.account_as_of - timedelta(microseconds=1),
            visible_through=current.fetched_at,
        )
        if len(candidates) != 1:
            return None
        previous = candidates[0]
        start, end = previous.account_as_of, current.account_as_of
        if (
            (previous.provider, previous.account_ref) != account
            or previous.environment != current.environment
            or previous.base_currency != current.base_currency
            or previous.fetched_at > current.fetched_at or start >= end
        ):
            return None
        rows = tuple(row for row in self._ledger.list(
            providers=(current.provider,), account_keys=(account,), start=start, end=end,
            limit=None,
        ) if start < row.occurred_at <= end and (row.provider, row.account_ref) == account)
        receipts = self._ledger.list_coverage(
            account_keys=(account,), start=start, end=end, limit=None,
        )
        records = coverage_by_account(receipts, current.fetched_at)[account]
        trades = covering_span(coverage_spans(records, CYCLE_ACTIVITY_KINDS), start, end)
        cash = covering_span(coverage_spans(records, RETURN_CASH_SCAN_KINDS), start, end)
        fees = covering_span(coverage_spans(records, {Kind.TRADE, Kind.FEE}), start, end)
        flow = None
        if cash and not any(has_unverified_external_flow(r) for r in rows):
            flow = transfer_subtotal(
                [r for r in rows if is_cash_transfer(r)], current.base_currency,
            )
        amounts = activity_amounts([r for r in rows if r.currency == current.base_currency])
        return {
            "previous_snapshot_id": previous.snapshot_id, "from": start, "through": end,
            "trade_coverage": bool(trades), "external_cash": flow,
            "opening_nav": previous.native_net_assets, "closing_nav": current.native_net_assets,
            "coverage_receipts": {
                kind: sorted(span.references(start, end)) if span else []
                for kind, span in (("trades", trades), ("cash", cash), ("fees", fees))
            },
            "receipt_ids": sorted({
                ref for span in (trades, cash, fees) if span for ref in span.references(start, end)
            }),
            "activity_count": len(rows),
            "fees": amounts.known_fees if fees and amounts.fees_complete else None,
            "changes": _changes(previous, current, rows, bool(trades), flow),
        }

    def read(self, body: PortfolioDiagnosticsInput) -> dict[str, Any]:
        now = self._clock.now()
        ref = body.account
        book = require_saved_account(ref, self._snapshots.get_account(ref.snapshot_id))
        if book.fetched_at > now or book.account_as_of > now:
            raise DataContractError("Account is not visible yet")
        with localcontext(prec=96):
            budget = calculate_account_budget(book, (), valuations=(), now=now)
            nav, cash = book.native_net_assets, book.native_book_cash
            warnings = list(budget["warning_codes"])
            try:
                bridge = self._comparison(book)
            except Exception:
                bridge = None
                warnings.append("COMPARISON_READ_UNAVAILABLE")
            return {
                "account": ref.model_dump(mode="json"), "as_of": book.account_as_of,
                "fetched_at": book.fetched_at, "currency": book.base_currency,
                "cash": cash, "nav": nav, "cash_pct": (
                    cash * 100 / nav if cash is not None and nav and nav > 0 else None
                ),
                "cash_on_hold": book.funds_details.cash_on_hold if (
                    book.funds_details and UNVERIFIED_FUNDS_CURRENCY not in book.warning_codes
                ) else None,
                "limit_buys": budget["account_open_buy_summary"],
                "buy_gaps": open_buy_gaps(book),
                "scenario": scenario(book, body), "comparison": bridge,
                "warnings": sorted(set(warnings)), "execution_effect": False,
            }
