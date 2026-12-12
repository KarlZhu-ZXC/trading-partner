"""Deterministic native-currency FIFO and broker-basis performance calculation."""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from application.services.account_cash_flow_coverage import (
    CASH_COVERAGE_WARNING,
    RETURN_CASH_EVIDENCE_KINDS,
    UNCLASSIFIED_CASH_WARNING,
    activity_amounts,
    complete_sum,
    coverage_by_account,
    coverage_spans,
    covering_span,
    has_unverified_external_flow,
    is_cash_transfer,
    sum_ledger_amounts,
    transfer_subtotal,
)
from domain.attribution.enums import AttributionStatus, CostBasisMethod, LotDirection
from domain.attribution.lot_matching import (
    LotMatch,
    OpenLot,
    basis_events,
    checkpoint_lot,
    consume_lots,
)
from domain.attribution.models import (
    AccountPerformance,
    InstrumentPerformance,
    PerformanceAttribution,
    PositionBasisCheckpoint,
)
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountPositionSide,
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountPosition,
    AccountSnapshot,
    AccountTransaction,
)
from domain.portfolio.position_preview import positions_complete, reported_positions_complete

type _Account = tuple[VendorId, str]


@dataclass(slots=True)
class _InstrumentAccumulator:
    realized_gross: Decimal = Decimal(0)
    realized_net: Decimal = Decimal(0)
    carries_opening_lots: bool = False
    prices_complete: bool = True
    matched_fees_complete: bool = True
    matched_quantity: Decimal = Decimal(0)
    activities: list[AccountTransaction] = field(default_factory=list)
    basis_checkpoint_ids: list[str] = field(default_factory=list)
    warning_codes: set[str] = field(default_factory=set)


class PerformanceAttributionCalculator:
    """Calculate facts only; no Provider calls, persistence, or judgment scoring."""

    def __init__(
        self, checkpoints: tuple[PositionBasisCheckpoint, ...] = ()
    ) -> None:
        self._checkpoints = checkpoints

    def calculate(
        self, *, transactions: tuple[AccountTransaction, ...],
        snapshots: tuple[AccountSnapshot, ...],
        coverage: tuple[AccountActivityCoverageReceipt, ...],
        start: datetime, end: datetime, observed_by: datetime, method: CostBasisMethod,
    ) -> PerformanceAttribution:
        """Combine scoped history and the latest eligible snapshot per account environment."""
        ledger: dict[_Account, list[AccountTransaction]] = defaultdict(list)
        for row in transactions:
            if row.occurred_at <= min(end, observed_by):
                ledger[row.provider, row.account_ref].append(row)
        valuations: dict[_Account, list[AccountSnapshot]] = defaultdict(list)
        for sample in snapshots:
            if sample.account_as_of <= end and sample.fetched_at <= observed_by:
                valuations[sample.provider, sample.account_ref].append(sample)
        cash_coverage = coverage_by_account(coverage, observed_by)
        receipts: dict[_Account, AccountActivityCoverageReceipt] = {}
        for receipt in coverage:
            if (
                receipt.fetched_at <= observed_by
                and receipt.effective_start <= start
                and receipt.effective_end >= end
            ):
                key = receipt.provider, receipt.account_ref
                if key not in receipts or receipt.fetched_at > receipts[key].fetched_at:
                    receipts[key] = receipt

        accounts = []
        warnings: set[str] = set()
        for key in sorted(ledger.keys() | valuations.keys()):
            rows = tuple(ledger[key])
            candidates = valuations[key]
            snapshot = candidates[0] if len(candidates) == 1 else None
            gaps: set[str] = set()
            if len(candidates) > 1:
                # Activity keys do not identify an account environment.
                gaps.add("ATTRIBUTION_ACCOUNT_ENVIRONMENT_AMBIGUOUS")
            if snapshot is None:
                gaps.add("VALUATION_SNAPSHOT_UNAVAILABLE")
            covering = receipts.get(key)
            if covering is None:
                gaps.add("ATTRIBUTION_COVERAGE_UNAVAILABLE")
            elif covering.status is AccountActivityCoverageStatus.INCOMPLETE:
                gaps.add("ATTRIBUTION_COVERAGE_INCOMPLETE")
                gaps.update(covering.gap_codes)
            spans = coverage_spans(cash_coverage[key], RETURN_CASH_EVIDENCE_KINDS)
            if covering_span(spans, start, end) is None:
                gaps.add(CASH_COVERAGE_WARNING)
            warnings.update(gaps)
            currencies = {item.currency for item in rows}
            if snapshot is not None:
                currencies.add(snapshot.base_currency)
                currencies.update(item.currency for item in snapshot.positions)
            for currency in sorted(currencies):
                account = self.calculate_account(
                    provider=key[0], account_ref=key[1], currency=currency,
                    transactions=rows, snapshot=snapshot, start=start, end=end,
                    method=method, opening_history_verified=False,
                    coverage_warning_codes=tuple(sorted(gaps)),
                )
                accounts.append(account)
                warnings.update(account.warning_codes)
        if not accounts:
            warnings.add("ATTRIBUTION_INPUTS_UNAVAILABLE")
        return PerformanceAttribution(
            start=start, end=end, cost_basis_method=method, accounts=tuple(accounts),
            status=AttributionStatus.INCOMPLETE if warnings else AttributionStatus.COMPLETE,
            warning_codes=tuple(sorted(warnings)),
        )

    def calculate_account(
        self,
        *,
        account_ref: str,
        provider: VendorId,
        currency: str,
        transactions: tuple[AccountTransaction, ...],
        snapshot: AccountSnapshot | None,
        start: datetime,
        end: datetime,
        method: CostBasisMethod,
        opening_history_verified: bool,
        coverage_warning_codes: tuple[str, ...] = (),
    ) -> AccountPerformance:
        if snapshot and (
            snapshot.provider is not provider or snapshot.account_ref != account_ref
            or snapshot.account_as_of > end
        ):
            snapshot = None
            coverage_warning_codes += ("VALUATION_SNAPSHOT_UNAVAILABLE",)
        account_activity = tuple(
            item
            for item in transactions
            if item.provider is provider and item.account_ref == account_ref
            and item.occurred_at <= end
        )
        relevant = tuple(item for item in account_activity if item.currency == currency)
        if any(
            item.occurred_at >= start and has_unverified_external_flow(item)
            for item in account_activity
        ):
            coverage_warning_codes += (UNCLASSIFIED_CASH_WARNING,)
        checkpoints = tuple(
            item
            for item in self._checkpoints
            if item.account_ref == account_ref
            and item.provider is provider
            and item.currency == currency
            and item.effective_at <= end
        )
        if method is CostBasisMethod.BROKER_REPORTED:
            return self._broker_reported(
                account_ref=account_ref,
                provider=provider,
                currency=currency,
                transactions=relevant,
                snapshot=snapshot,
                start=start,
                end=end,
                coverage_warning_codes=coverage_warning_codes,
            )
        return self._fifo(
            account_ref=account_ref,
            provider=provider,
            currency=currency,
            transactions=relevant,
            snapshot=snapshot,
            start=start,
            end=end,
            opening_history_verified=opening_history_verified,
            coverage_warning_codes=coverage_warning_codes,
            checkpoints=checkpoints,
        )

    def _fifo(
        self,
        *,
        account_ref: str,
        provider: VendorId,
        currency: str,
        transactions: tuple[AccountTransaction, ...],
        snapshot: AccountSnapshot | None,
        start: datetime,
        end: datetime,
        opening_history_verified: bool,
        coverage_warning_codes: tuple[str, ...],
        checkpoints: tuple[PositionBasisCheckpoint, ...],
    ) -> AccountPerformance:
        lots: dict[str, deque[OpenLot[Decimal | None]]] = defaultdict(deque)
        accumulators: dict[str, _InstrumentAccumulator] = defaultdict(
            _InstrumentAccumulator
        )
        account_warnings = set(coverage_warning_codes)
        if not opening_history_verified:
            account_warnings.add("FIFO_OPENING_HISTORY_UNVERIFIED")
        latest_checkpoints: dict[str, PositionBasisCheckpoint] = {}
        for checkpoint in checkpoints:
            current = latest_checkpoints.get(checkpoint.instrument_id)
            if current is None or checkpoint.effective_at > current.effective_at:
                latest_checkpoints[checkpoint.instrument_id] = checkpoint
        if any(
            item.kind is AccountTransactionKind.CORPORATE_ACTION
            and (
                item.instrument_id is None
                or item.instrument_id not in latest_checkpoints
                or item.occurred_at > latest_checkpoints[item.instrument_id].effective_at
            )
            for item in transactions
        ):
            account_warnings.add("CORPORATE_ACTION_LOT_EFFECT_UNSUPPORTED")
        window = []
        for event in basis_events(transactions, checkpoints):
            if isinstance(event, PositionBasisCheckpoint):
                seed = checkpoint_lot(event)
                lots[event.instrument_id] = deque([
                    OpenLot(seed.quantity, seed.price, seed.fee_per_unit),
                ])
                accumulators[event.instrument_id].basis_checkpoint_ids.append(
                    event.checkpoint_id
                )
                continue
            activity = event
            in_window = start <= activity.occurred_at <= end
            if in_window:
                window.append(activity)
            if activity.kind is AccountTransactionKind.DIVIDEND:
                if activity.instrument_id is not None and in_window:
                    accumulators[activity.instrument_id].activities.append(activity)
                continue
            if activity.kind is not AccountTransactionKind.TRADE:
                continue
            if activity.instrument_id is None or activity.quantity is None:
                account_warnings.add("TRADE_IDENTITY_INCOMPLETE")
                continue
            accumulator = accumulators[activity.instrument_id]
            if in_window:
                accumulator.activities.append(activity)
            if activity.price is None:
                accumulator.warning_codes.add("TRADE_PRICE_UNAVAILABLE")
            fee_per_unit = (
                activity.fees / activity.quantity if activity.fees is not None else None
            )
            incoming_direction = (
                LotDirection.LONG
                if activity.side is AccountTransactionSide.BUY
                else LotDirection.SHORT
            )
            opposing = (
                LotDirection.SHORT
                if incoming_direction is LotDirection.LONG
                else LotDirection.LONG
            )
            queue = lots[activity.instrument_id]
            matches, remaining = consume_lots(queue, activity.quantity, opposing)
            for match in matches:
                if not in_window:
                    continue
                accumulator.matched_quantity += match.quantity
                gross, net = match.pnl(activity.price, fee_per_unit)
                if match.opening.fee_per_unit is None or fee_per_unit is None:
                    accumulator.matched_fees_complete = False
                if gross is None:
                    accumulator.prices_complete = False
                    accumulator.warning_codes.add("TRADE_PRICE_UNAVAILABLE")
                else:
                    accumulator.realized_gross += gross
                if net is not None:
                    accumulator.realized_net += net
            if remaining > 0:
                queue.append(
                    OpenLot(
                        direction=incoming_direction,
                        quantity=remaining,
                        price=activity.price,
                        fee_per_unit=fee_per_unit,
                    )
                )

            if not in_window:
                accumulator.carries_opening_lots = bool(queue)

        snapshot_positions = self._snapshot_positions(snapshot, currency)
        instruments: list[InstrumentPerformance] = []
        instrument_ids = set(lots) | set(accumulators) | set(snapshot_positions)
        for instrument_id in sorted(instrument_ids):
            queue = lots[instrument_id]
            accumulator = accumulators[instrument_id]
            position = snapshot_positions.get(instrument_id)
            warnings = set(accumulator.warning_codes)
            ending_quantity = sum_ledger_amounts([
                lot.quantity if lot.direction is LotDirection.LONG else lot.quantity.copy_negate()
                for lot in queue
            ])
            open_cost_basis = complete_sum([
                lot.quantity * lot.price if lot.price is not None else None for lot in queue
            ])
            if open_cost_basis is None:
                warnings.add("OPEN_COST_BASIS_UNAVAILABLE")
            expected_quantity = self._signed_snapshot_quantity(position)
            if position is not None and expected_quantity != ending_quantity:
                warnings.add("ENDING_POSITION_MISMATCH")
            elif position is None and ending_quantity != 0:
                warnings.add("VALUATION_SNAPSHOT_POSITION_UNAVAILABLE")
            valuation_price = self._valuation_price(position, snapshot, end)
            unrealized: Decimal | None
            if ending_quantity == 0:
                unrealized = Decimal(0)
            elif valuation_price is None or open_cost_basis is None:
                unrealized = None
                if valuation_price is None:
                    warnings.add("TIMESTAMPED_VALUATION_UNAVAILABLE")
            else:
                # Take the difference before scaling, as with an actual FIFO close.
                unrealized = complete_sum([
                    LotMatch(lot, lot.quantity).pnl(valuation_price, None)[0] for lot in queue
                ])
            amounts = activity_amounts(accumulator.activities)
            warnings.update(amounts.warnings)
            fees_known = accumulator.matched_fees_complete and amounts.fees_complete
            if not fees_known:
                warnings.add("TRANSACTION_FEES_UNAVAILABLE")
            realized_net = (
                accumulator.realized_net if fees_known and accumulator.prices_complete else None
            )
            if (
                realized_net is not None and not queue
                and not accumulator.carries_opening_lots and not accumulator.basis_checkpoint_ids
            ):
                # A complete round trip realizes every fee, including per-unit remainders.
                realized_net = accumulator.realized_gross - amounts.known_fees
            dividend_income = amounts.dividends
            net_trading_pnl = complete_sum([realized_net, unrealized])
            total_pnl = complete_sum([net_trading_pnl, dividend_income])
            instruments.append(
                InstrumentPerformance(
                    instrument_id=instrument_id,
                    currency=currency,
                    ending_quantity=ending_quantity,
                    open_cost_basis=open_cost_basis,
                    realized_pnl_before_fees=(
                        accumulator.realized_gross if accumulator.prices_complete else None
                    ),
                    realized_pnl_after_fees=realized_net,
                    unrealized_pnl_before_fees=unrealized,
                    broker_reported_unrealized_pnl=(
                        position.unrealized_pnl if position is not None else None
                    ),
                    broker_reported_realized_pnl=(
                        position.realized_pnl if position is not None else None
                    ),
                    dividend_income=dividend_income,
                    net_trading_pnl=net_trading_pnl,
                    total_pnl=total_pnl,
                    known_fees=amounts.known_fees,
                    fees_complete=amounts.fees_complete,
                    matched_quantity=accumulator.matched_quantity,
                    activity_ids=tuple(dict.fromkeys(
                        row.provider_transaction_id for row in accumulator.activities
                    )),
                    basis_checkpoint_ids=tuple(
                        dict.fromkeys(accumulator.basis_checkpoint_ids)
                    ),
                    snapshot_id=snapshot.snapshot_id if snapshot is not None else None,
                    warning_codes=tuple(sorted(warnings)),
                )
            )
            account_warnings.update(warnings)
        return self._account_result(
            account_ref=account_ref,
            provider=provider,
            currency=currency,
            method=CostBasisMethod.FIFO,
            window=tuple(window),
            snapshot=snapshot,
            instruments=tuple(instruments),
            warning_codes=account_warnings,
        )

    def _broker_reported(
        self,
        *,
        account_ref: str,
        provider: VendorId,
        currency: str,
        transactions: tuple[AccountTransaction, ...],
        snapshot: AccountSnapshot | None,
        start: datetime,
        end: datetime,
        coverage_warning_codes: tuple[str, ...],
    ) -> AccountPerformance:
        warnings = set(coverage_warning_codes)
        warnings.add("BROKER_REPORTED_REALIZED_PERIOD_UNVERIFIED")
        positions = self._snapshot_positions(snapshot, currency)
        if snapshot is None:
            warnings.add("VALUATION_SNAPSHOT_UNAVAILABLE")
        instruments: list[InstrumentPerformance] = []
        activities_by_instrument: dict[str, list[AccountTransaction]] = defaultdict(list)
        window = tuple(item for item in transactions if start <= item.occurred_at <= end)
        for activity in window:
            if activity.instrument_id is not None:
                activities_by_instrument[activity.instrument_id].append(activity)
        for instrument_id in sorted(set(positions) | set(activities_by_instrument)):
            position = positions.get(instrument_id)
            activities = activities_by_instrument[instrument_id]
            amounts = activity_amounts(activities)
            instrument_warnings = {"BROKER_REPORTED_REALIZED_PERIOD_UNVERIFIED", *amounts.warnings}
            if position is None:
                instrument_warnings.add("VALUATION_SNAPSHOT_POSITION_UNAVAILABLE")
            if not amounts.fees_complete:
                instrument_warnings.add("TRANSACTION_FEES_UNAVAILABLE")
            flat = (
                position is None and snapshot is not None and snapshot.base_currency == currency
                and positions_complete(snapshot)
                and reported_positions_complete(snapshot, instrument_id)
                and all(p.instrument_id != instrument_id for p in snapshot.positions)
            )
            ending_quantity = self._signed_snapshot_quantity(position) if position or flat else None
            basis = Decimal(0) if flat else None
            if position is not None and position.average_cost is not None:
                basis = position.average_cost * position.quantity
            if basis is None:
                instrument_warnings.add("OPEN_COST_BASIS_UNAVAILABLE")
            broker_trading_pnl = (
                complete_sum([position.realized_pnl, position.unrealized_pnl])
                if position is not None else None
            )
            instruments.append(
                InstrumentPerformance(
                    instrument_id=instrument_id,
                    currency=currency,
                    ending_quantity=ending_quantity,
                    open_cost_basis=basis,
                    realized_pnl_before_fees=None,
                    realized_pnl_after_fees=None,
                    unrealized_pnl_before_fees=None,
                    broker_reported_unrealized_pnl=(
                        position.unrealized_pnl if position is not None else None
                    ),
                    broker_reported_realized_pnl=(
                        position.realized_pnl if position is not None else None
                    ),
                    dividend_income=amounts.dividends,
                    net_trading_pnl=broker_trading_pnl,
                    total_pnl=complete_sum([broker_trading_pnl, amounts.dividends]),
                    known_fees=amounts.known_fees,
                    fees_complete=amounts.fees_complete,
                    matched_quantity=Decimal(0),
                    activity_ids=tuple(item.provider_transaction_id for item in activities),
                    basis_checkpoint_ids=(),
                    snapshot_id=snapshot.snapshot_id if snapshot is not None else None,
                    warning_codes=tuple(sorted(instrument_warnings)),
                )
            )
            warnings.update(instrument_warnings)
        return self._account_result(
            account_ref=account_ref,
            provider=provider,
            currency=currency,
            method=CostBasisMethod.BROKER_REPORTED,
            window=window,
            snapshot=snapshot,
            instruments=tuple(instruments),
            warning_codes=warnings,
        )

    @staticmethod
    def _snapshot_positions(
        snapshot: AccountSnapshot | None, currency: str
    ) -> dict[str, AccountPosition]:
        if snapshot is None:
            return {}
        return {
            item.instrument_id: item
            for item in snapshot.positions
            if item.currency == currency
        }

    @staticmethod
    def _signed_snapshot_quantity(position: AccountPosition | None) -> Decimal:
        if position is None:
            return Decimal(0)
        quantity = position.quantity
        return quantity.copy_negate() if position.side is AccountPositionSide.SHORT else quantity

    @staticmethod
    def _valuation_price(
        position: AccountPosition | None,
        snapshot: AccountSnapshot | None,
        end: datetime,
    ) -> Decimal | None:
        if position is None or snapshot is None or snapshot.account_as_of > end:
            return None
        if position.market_price_at and position.market_price_at > min(end, snapshot.fetched_at):
            return None
        if position.market_price is not None and position.market_price_at is not None:
            return position.market_price
        if position.market_value is not None and position.quantity > 0:
            return position.market_value.copy_abs() / position.quantity
        return None

    @staticmethod
    def _account_result(
        *,
        account_ref: str,
        provider: VendorId,
        currency: str,
        method: CostBasisMethod,
        window: tuple[AccountTransaction, ...],
        snapshot: AccountSnapshot | None,
        instruments: tuple[InstrumentPerformance, ...],
        warning_codes: set[str],
    ) -> AccountPerformance:
        if any(
            item.kind is AccountTransactionKind.DIVIDEND and item.instrument_id is None
            for item in window
        ):
            warning_codes.add("DIVIDEND_INSTRUMENT_UNAVAILABLE")
        amounts = activity_amounts(window)
        warning_codes.update(amounts.warnings)
        external_cash = None
        if not warning_codes.intersection({CASH_COVERAGE_WARNING, UNCLASSIFIED_CASH_WARNING}):
            external_cash = transfer_subtotal(
                tuple(item for item in window if is_cash_transfer(item)), currency,
            )
            if external_cash is None:
                warning_codes.add("EXTERNAL_FLOW_VALUE_UNAVAILABLE")
        fifo = method is CostBasisMethod.FIFO
        realized_before = complete_sum([i.realized_pnl_before_fees for i in instruments])
        realized_after = complete_sum([i.realized_pnl_after_fees for i in instruments])
        unrealized = complete_sum([i.unrealized_pnl_before_fees for i in instruments])
        broker_unrealized = complete_sum([i.broker_reported_unrealized_pnl for i in instruments])
        broker_realized = complete_sum([i.broker_reported_realized_pnl for i in instruments])
        return AccountPerformance(
            account_ref=account_ref,
            provider=provider,
            currency=currency,
            cost_basis_method=method,
            snapshot_id=snapshot.snapshot_id if snapshot is not None else None,
            snapshot_as_of=snapshot.account_as_of if snapshot is not None else None,
            realized_pnl_before_fees=realized_before if fifo else None,
            realized_pnl_after_fees=realized_after if fifo else None,
            unrealized_pnl_before_fees=unrealized if fifo else None,
            broker_reported_unrealized_pnl=broker_unrealized if instruments else None,
            broker_reported_realized_pnl=broker_realized if instruments else None,
            dividends=amounts.dividends,
            interest=amounts.interest,
            known_fees=amounts.known_fees,
            fees_complete=amounts.fees_complete,
            net_external_cash_flow=external_cash,
            instruments=instruments,
            status=(
                AttributionStatus.INCOMPLETE
                if warning_codes
                else AttributionStatus.COMPLETE
            ),
            warning_codes=tuple(sorted(warning_codes)),
        )
