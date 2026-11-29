"""Read a saved Schwab order receipt and its independently qualified quote comparison."""

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal, localcontext
from typing import Literal

from application.dto.investment_process import ProcessExecutionQuoteDTO, ProcessOrderReceiptDTO
from application.ports.broker_order_repository import BrokerOrderRepository
from application.services.account_cash_flow_coverage import sum_ledger_amounts
from domain.common.enums import VendorId
from domain.execution.models import BrokerOrderIntent, BrokerPreviewQuoteAudit
from domain.portfolio.enums import AccountTransactionKind, AccountTransactionSide
from domain.portfolio.models import AccountTransaction

type QuoteRead = tuple[ProcessExecutionQuoteDTO | None, str | None]
type QuoteCandidate = tuple[BrokerOrderIntent, BrokerPreviewQuoteAudit | None]
_MAX_QUOTE_AGE = timedelta(seconds=60)


@dataclass(frozen=True, slots=True)
class FillOrderEvidence:
    receipt: ProcessOrderReceiptDTO | None = None
    quote: ProcessExecutionQuoteDTO | None = None
    gap: str | None = None


def fill_price_difference(
    fill_price: Decimal, quote_price: Decimal, side: AccountTransactionSide,
) -> tuple[Decimal, Decimal]:
    difference = sum_ledger_amounts((fill_price, quote_price.copy_negate()))
    if side is AccountTransactionSide.SELL:
        difference = difference.copy_negate()
    with localcontext() as context:
        context.prec = 50
        return difference, difference / quote_price * Decimal(10_000)


def _compare(
    fill: AccountTransaction, order: BrokerOrderIntent, audit: BrokerPreviewQuoteAudit | None,
) -> QuoteRead:
    expected_side: Literal["ask", "bid"] = (
        "ask" if fill.side is AccountTransactionSide.BUY else "bid"
    )
    if (
        audit is None or audit.price_basis != expected_side
        or audit.time_basis != "provider_quote_time" or order.quote_source != "schwab"
    ):
        return None, "PREVIEW_QUOTE_BASIS_UNAVAILABLE"
    quote_at, quote_price = order.quote_at, order.quote_price
    fill_at = fill.occurred_at
    if (
        quote_at is None or not order.created_at <= audit.recorded_at < fill_at
        or not quote_at <= audit.recorded_at or fill_at - quote_at > _MAX_QUOTE_AGE
    ):
        return None, "PREVIEW_QUOTE_TIME_UNVERIFIED"
    if (
        quote_price is None or not quote_price.is_finite() or quote_price <= 0
        or fill.price is None or fill.price <= 0 or fill.side is None
    ):
        return None, "FILL_OR_QUOTE_PRICE_UNAVAILABLE"
    difference, basis_points = fill_price_difference(fill.price, quote_price, fill.side)
    return ProcessExecutionQuoteDTO(
        order_intent_id=order.order_intent_id, audit_id=audit.audit_id,
        quote_at=quote_at, quote_price=quote_price, quote_side=expected_side,
        adverse_price_difference=difference, adverse_basis_points=basis_points,
    ), None


def _read_order_evidence(
    fill: AccountTransaction, order: BrokerOrderIntent, audit: BrokerPreviewQuoteAudit | None,
    visible_at: datetime,
) -> FillOrderEvidence:
    if (
        fill.instrument_id != order.instrument_id or fill.currency != "USD"
        or fill.side is None or fill.side.value.upper() != order.instruction.value
        or fill.quantity is None or fill.quantity > order.quantity
    ):
        return FillOrderEvidence(gap="ORDER_SCOPE_MISMATCH")
    if (
        order.broker_order_id is None or order.submitted_at is None
        or not order.created_at <= order.submitted_at <= visible_at
        or not order.created_at <= fill.occurred_at <= visible_at
    ):
        return FillOrderEvidence(gap="EXACT_ORDER_RECEIPT_UNAVAILABLE")
    reference_at = order.quote_at
    visible_reference = reference_at is not None and reference_at <= visible_at
    visible_audit = (
        audit if visible_reference and audit
        and order.created_at <= audit.recorded_at <= visible_at else None
    )
    receipt = ProcessOrderReceiptDTO(
        order_intent_id=order.order_intent_id,
        provider_order_id=order.broker_order_id,
        preview_created_at=order.created_at,
        acknowledged_at=order.submitted_at,
        reference_at=reference_at if visible_reference else None,
        reference_price=order.quote_price if visible_reference else None,
        reference_price_basis=visible_audit.price_basis if visible_audit else None,
        reference_time_basis=visible_audit.time_basis if visible_audit else None,
    )
    quote, gap = _compare(fill, order, audit)
    return FillOrderEvidence(receipt, quote, gap)


def read_fill_order_evidence(
    repository: BrokerOrderRepository | None, fills: Iterable[AccountTransaction], *,
    visible_at: datetime,
) -> dict[tuple[VendorId, str, str], FillOrderEvidence]:
    selected = {
        fill.transaction_key: (fill, (fill.account_ref, fill.provider_order_id))
        for fill in fills if fill.provider is VendorId.SCHWAB
        and fill.kind is AccountTransactionKind.TRADE and fill.provider_order_id is not None
    }
    if repository is None or not selected:
        return {}
    candidates: dict[tuple[str, str], list[QuoteCandidate]] = defaultdict(list)
    try:
        for order, audit in repository.read_preview_quotes(tuple({
            identity for _, identity in selected.values()
        })):
            if order.broker_order_id is not None:
                candidates[order.account_ref, order.broker_order_id].append((order, audit))
    except Exception:  # noqa: BLE001 - quote evidence must not hide an otherwise valid fill
        return dict.fromkeys(selected, FillOrderEvidence(gap="PREVIEW_QUOTE_READ_UNAVAILABLE"))
    results: dict[tuple[VendorId, str, str], FillOrderEvidence] = {}
    for key, (fill, identity) in selected.items():
        found = candidates[identity]
        try:
            results[key] = (
                _read_order_evidence(fill, *found[0], visible_at)
                if len(found) == 1 else FillOrderEvidence(gap="EXACT_ORDER_RECEIPT_UNAVAILABLE")
            )
        except (ValueError, TypeError, ArithmeticError):
            results[key] = FillOrderEvidence(gap="PREVIEW_QUOTE_READ_UNAVAILABLE")
    return results
