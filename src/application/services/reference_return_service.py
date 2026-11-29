"""Re-express one verified account return window at historically visible reference rates."""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from application.dto.performance import (
    CoveredReturnWindowDTO,
    DailyEquityPointDTO,
    PerformanceSeriesQueryInput,
    ReturnTransferDTO,
    ReturnWindowRequest,
)
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.services.account_cash_flow_coverage import (
    RETURN_CASH_SCAN_KINDS,
    UNCLASSIFIED_CASH_WARNING,
    is_cash_transfer,
    sum_ledger_amounts,
    transfer_subtotal,
)
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.performance_calculator import (
    DatedReturnFlow,
    PerformanceCalculator,
    ReturnValuation,
)
from application.services.performance_series_evidence import (
    CombinedReturnBasis,
    blocks_transfer_free_return,
    measure_combined_return,
    return_transfer_source,
    return_window_id,
)
from domain.common.errors import DataContractError, TradingPartnerError
from domain.portfolio.enums import AccountEnvironment, AccountTransactionKind
from domain.portfolio.models import AccountTransaction
from domain.portfolio.published_fx import (
    REFERENCE_CURRENCIES,
    PublishedFxCoverage,
    publication_day,
)

REFERENCE_BASIS = "EU_OFFICIAL_JOURNAL_PRIOR_PUBLICATION_DAY_V1"


@dataclass(frozen=True, slots=True)
class ReferenceReturnBasis:
    window: CoveredReturnWindowDTO
    points: tuple[DailyEquityPointDTO, ...]
    transfers: tuple[AccountTransaction, ...]
    cash_evidence: tuple[AccountTransaction, ...]


class ReferenceReturnService:
    def __init__(
        self,
        snapshots: AccountSnapshotRepository,
        ledger: AccountTransactionRepository,
        returns: AccountTransactionCoordinator,
        read_rates: Callable[[tuple[date, ...]], Awaitable[PublishedFxCoverage]],
    ) -> None:
        self._snapshots = snapshots
        self._ledger = ledger
        self._returns = returns
        self._read_rates = read_rates

    def prepare(
        self, request: ReturnWindowRequest, *, transfer_free: bool = False,
    ) -> ReferenceReturnBasis:
        first = self._snapshots.get_account(request.opening_snapshot_id)
        last = self._snapshots.get_account(request.closing_snapshot_id)
        identity = (
            request.provider,
            AccountEnvironment.REAL,
            request.account_ref,
            request.currency,
        )
        if (
            first is None
            or last is None
            or first.account_as_of >= last.account_as_of
            or any(
                (s.provider, s.environment, s.account_ref, s.base_currency) != identity
                for s in (first, last)
            )
        ):
            raise DataContractError("The selected valuation sources are unavailable")
        kinds = RETURN_CASH_SCAN_KINDS
        activities = tuple(sorted(
            self._ledger.list(
                providers=(request.provider,),
                account_refs=(request.account_ref,),
                kinds=kinds,
                start=first.account_as_of,
                end=last.account_as_of,
                limit=None,
            ),
            key=lambda a: (a.occurred_at, a.provider_transaction_id),
        ))
        if any(
            a.provider is not request.provider
            or a.account_ref != request.account_ref
            or a.kind not in kinds
            or not first.account_as_of <= a.occurred_at <= last.account_as_of
            for a in activities
        ):
            raise DataContractError("The cash evidence scope does not match the return window")
        available = self._returns.read_return_evidence_series(
            PerformanceSeriesQueryInput(
                providers=(request.provider,),
                account_refs=(request.account_ref,),
                start=first.account_as_of,
                end=last.account_as_of,
            ),
            activities,
            transfer_free=transfer_free,
        )
        series = next(
            (
                s
                for s in available
                if s.currency == request.currency
                and s.provider is request.provider
                and s.account_ref == request.account_ref
            ),
            None,
        )
        window = series.covered_window if series is not None else None
        selected = window.transfer_free_return if transfer_free and window is not None else window
        if (
            series is None
            or window is None
            or selected is None
            or selected.window_id != request.window_id
            or selected.opening_snapshot_id != first.snapshot_id
            or selected.closing_snapshot_id != last.snapshot_id
        ):
            raise DataContractError("The selected return window has changed")
        if (
            transfer_free and any(blocks_transfer_free_return(a) for a in activities)
            or return_window_id(
                request.provider,
                request.account_ref,
                request.currency,
                series.points,
                activities,
                selected.coverage_receipt_ids,
            )
            != request.window_id
        ):
            raise DataContractError("The transfer or valuation evidence has changed")
        flows = tuple(a for a in activities if is_cash_transfer(a))
        cash_evidence = tuple(
            a for a in activities if a.is_internal_cash_movement or blocks_transfer_free_return(a)
        )
        return ReferenceReturnBasis(window, series.points, flows, cash_evidence)

    def transfer_page(
        self, request: ReturnWindowRequest, offset: int, include_cash_context: bool = False,
        transfer_free: bool = False,
    ) -> dict[str, Any]:
        basis = self.prepare(request, transfer_free=transfer_free)
        entries = basis.cash_evidence if include_cash_context else basis.transfers
        return {
            "window_id": request.window_id,
            "offset": offset,
            **({"total": len(entries)} if include_cash_context else {}),
            "transfers": [
                {
                    **ReturnTransferDTO.model_validate(flow).model_dump(mode="json"),
                    **return_transfer_source(flow),
                    **(
                        {"classification": _cash_classification(flow)}
                        if include_cash_context else {}
                    ),
                }
                for flow in entries[offset : offset + 20]
            ],
        }

    async def project(self, basis: ReferenceReturnBasis, target: str) -> dict[str, Any]:
        if target not in REFERENCE_CURRENCIES:
            raise DataContractError("Unsupported reference currency")
        # An interrupted public read can still support XIRR with these dates.
        events = [
            (p.valuation_at, p.currency, p.equity_value)
            for p in (basis.points[0], basis.points[-1])
        ]
        events.extend((f.occurred_at, f.currency, f.cash_amount) for f in basis.transfers)
        events.extend((p.valuation_at, p.currency, p.equity_value) for p in basis.points[1:-1])
        days = tuple(
            dict.fromkeys(
                publication_day(at)
                for at, currency, amount in events
                if amount is not None and currency in REFERENCE_CURRENCIES and currency != target
            )
        )
        return project_reference_returns(basis, target, await self._coverage(days))

    async def _coverage(self, days: tuple[date, ...]) -> PublishedFxCoverage:
        try:
            return await self._read_rates(days) if days else PublishedFxCoverage({}, {})
        except TradingPartnerError:
            return PublishedFxCoverage({}, dict.fromkeys(days, "CATALOG_UNAVAILABLE"))

    async def combined(self, basis: CombinedReturnBasis) -> dict[str, Any]:
        if not basis.valuations:
            return basis.result
        currency = basis.result["currency"]
        reference = basis.result.get("reference_currency")
        days = tuple(dict.fromkeys(
            publication_day(row[0].account_as_of) for row in basis.valuations
            if reference and any(snapshot.base_currency != currency for snapshot in row)
        ))
        rates = await self._coverage(days)
        amounts, evidence = [], []
        used = {}
        nonpositive = 0
        for row in basis.valuations:
            at = row[0].account_as_of
            converted = [
                _value(s.snapshot_id, at, s.net_assets, s.base_currency, currency, rates)
                for s in row
            ]
            values = [v["reference_amount"] for v in converted if v["reference_amount"] is not None]
            total = sum_ledger_amounts(values) if len(values) == len(row) else None
            amounts.append((at, total))
            notice = rates.visible(publication_day(at)) if days else None
            if notice is not None:
                used[notice.sha256] = notice.source_receipt()
            rate_gaps = sorted({v["status"] for v in converted if v["reference_amount"] is None})
            if total is not None and total <= 0:
                rate_gaps.append("NONPOSITIVE_COMBINED_EQUITY")
                nonpositive += 1
            evidence.append({
                "at": at, "equity": total, "rate_version": notice.sha256 if notice else None,
                "gaps": rate_gaps, "accounts": [
                    {
                        **{key: value for key, value in item.items() if key != "at"},
                        "valuation_uses_fetch_time": source.valuation_uses_fetch_time,
                    }
                    for item, source in zip(converted, row, strict=True)
                ],
            })
        window = {**basis.result["window"], **measure_combined_return(currency, tuple(amounts))}
        if reference:
            window.update(reference_basis=REFERENCE_BASIS, fx_valuations=evidence,
                          rates=list(used.values()))
        else:
            window["valuations"] = evidence
        gaps = dict(basis.result["gaps"])
        if nonpositive:
            gaps["NONPOSITIVE_COMBINED_EQUITY"] = nonpositive
        return {**basis.result, "window": window, "gaps": gaps}


def _cash_classification(flow: AccountTransaction) -> str:
    if is_cash_transfer(flow):
        return "EXTERNAL_TRANSFER"
    if flow.is_unresolved_security_movement:
        return "UNVERIFIED_SECURITY"
    if flow.kind is AccountTransactionKind.CORPORATE_ACTION:
        return "CASH_CORPORATE_ACTION"
    return "INTERNAL_MOVEMENT" if flow.is_internal_cash_movement else "UNVERIFIED"


def _value(
    ref: str,
    at: datetime,
    amount: Decimal | None,
    currency: str,
    target: str,
    rates: PublishedFxCoverage,
) -> dict[str, Any]:
    converted, version = None, None
    if amount is None:
        status = "SOURCE_AMOUNT_UNAVAILABLE"
    elif currency == target:
        status, converted = "SAME_CURRENCY", amount
    elif currency not in REFERENCE_CURRENCIES:
        status = "CURRENCY_UNSUPPORTED"
    else:
        day = publication_day(at)
        notice = rates.visible(day)
        if notice is None:
            status = rates.gaps.get(day, "PUBLICATION_UNAVAILABLE")
        else:
            converted = notice.convert(amount, currency, target)
            status = "REFERENCE_RATE" if converted is not None else "CURRENCY_RATE_UNAVAILABLE"
            version = notice.sha256
    return {
        "source_id": ref,
        "at": at,
        "source_currency": currency,
        "source_amount": amount,
        "reference_amount": converted,
        "rate_version": version,
        "status": status,
    }


def project_reference_returns(
    basis: ReferenceReturnBasis, target: str, rates: PublishedFxCoverage
) -> dict[str, Any]:
    if target not in REFERENCE_CURRENCIES:
        raise DataContractError("Unsupported reference currency")
    transfers = [
        _value(f.provider_transaction_id, f.occurred_at, f.cash_amount, f.currency, target, rates)
        for f in basis.transfers
    ]
    converted = tuple(
        DatedReturnFlow(row["at"], target, row["reference_amount"]) for row in transfers
    )
    times = [flow.occurred_at for flow in converted]
    points, valuations = [], []
    previous = 0
    for index, point in enumerate(basis.points):
        row = _value(
            point.source_snapshot_id,
            point.valuation_at,
            point.equity_value,
            point.currency,
            target,
            rates,
        )
        boundary = bisect_right(times, point.valuation_at)
        subtotal = (
            transfer_subtotal(converted[previous:boundary], target)
            if index and UNCLASSIFIED_CASH_WARNING not in point.warning_codes
            else None
        )
        points.append(
            ReturnValuation(
                point.valuation_at, target, row["reference_amount"], subtotal, point.warning_codes
            )
        )
        valuations.append(row)
        previous = boundary
    measured = PerformanceCalculator.measure_return_path(
        tuple(points),
        converted,
        inputs_complete=True,
        unclassified_cash=UNCLASSIFIED_CASH_WARNING in basis.window.warning_codes,
    )
    used = {r["rate_version"] for r in (*valuations, *transfers) if r["rate_version"]}
    notices = {r.sha256: r for r in rates.rates.values() if r.sha256 in used}
    return {
        "basis": REFERENCE_BASIS,
        "window_id": basis.window.window_id,
        "provider": basis.window.provider.value,
        "account_ref": basis.window.account_ref,
        "source_currency": basis.window.currency,
        "target_currency": target,
        "period_start": basis.window.period_start,
        "period_end": basis.window.period_end,
        "coverage_receipt_ids": basis.window.coverage_receipt_ids,
        "valuations": valuations,
        "transfers": transfers,
        "rates": [
            r.source_receipt()
            for r in sorted(notices.values(), key=lambda n: (n.published_on, n.document))
        ],
        "twr": measured.twr,
        "xirr": measured.xirr,
        "maximum_drawdown": measured.maximum_drawdown,
        "twr_status": measured.twr_status,
        "xirr_status": measured.xirr_status,
        "drawdown_status": measured.drawdown_status,
        "warning_codes": measured.warning_codes,
        "return_algorithm": PerformanceCalculator.algorithm_version,
        "execution_effect": False,
    }
