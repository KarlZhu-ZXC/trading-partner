"""Deterministic long-only Trade Cycle projection over durable account activities."""

from __future__ import annotations

import hashlib
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from domain.attribution.enums import LotDirection
from domain.attribution.lot_matching import consume_lots
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.enums import VendorId
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
    TradeCycleQuality,
    TradeCycleStatus,
)
from domain.portfolio.models import AccountTransaction, TradeCycle, TradeCycleProjection


@dataclass(slots=True)
class _Lot:
    quantity: Decimal
    price: Decimal | None
    fee_per_unit: Decimal | None
    direction: LotDirection = LotDirection.LONG


@dataclass(slots=True)
class _Cycle:
    cycle_id: str
    account_ref: str
    provider: VendorId
    instrument_id: str
    currency: str
    opened_at: datetime | None
    reentry_of_cycle_id: str | None
    activity_ids: list[str] = field(default_factory=list)
    basis_checkpoint_ids: list[str] = field(default_factory=list)
    lots: deque[_Lot] = field(default_factory=deque)
    opening_count: int = 0
    add_count: int = 0
    reduce_count: int = 0
    quantity: Decimal = Decimal(0)
    gross_realized: Decimal = Decimal(0)
    net_realized: Decimal = Decimal(0)
    gross_complete: bool = True
    net_complete: bool = True
    deployed_complete: bool = True
    maximum_deployed: Decimal = Decimal(0)
    unresolved: bool = False
    warnings: set[str] = field(default_factory=set)

    def current_deployed(self) -> Decimal | None:
        if not self.deployed_complete or any(lot.price is None for lot in self.lots):
            return None
        return sum(
            (lot.quantity * lot.price for lot in self.lots if lot.price is not None),
            Decimal(0),
        )


class TradeCycleCalculator:
    """Reconstruct long-only cycles without Provider access or durable mutation."""

    algorithm_version = "trade_cycle_v1"

    def __init__(
        self, checkpoints: tuple[PositionBasisCheckpoint, ...] = ()
    ) -> None:
        self._checkpoints = checkpoints

    def calculate(
        self,
        *,
        transactions: tuple[AccountTransaction, ...],
        as_of: datetime,
        coverage_status: AccountActivityCoverageStatus,
        start: datetime | None = None,
        limit: int | None = 200,
        coverage_warning_codes: tuple[str, ...] = (),
    ) -> TradeCycleProjection:
        groups: dict[tuple[VendorId, str, str, str], _Cycle] = {}
        last_cycle_ids: dict[tuple[VendorId, str, str, str], str] = {}
        completed: list[TradeCycle] = []
        transaction_scopes = {
            (item.provider, item.account_ref, item.instrument_id, item.currency)
            for item in transactions
            if item.instrument_id is not None
        }
        applicable_checkpoints = tuple(
            item
            for item in self._checkpoints
            if item.effective_at <= as_of
            and (
                item.provider,
                item.account_ref,
                item.instrument_id,
                item.currency,
            )
            in transaction_scopes
        )
        replacement_checkpoints = {
            (item.provider, item.account_ref, item.instrument_id,
             item.currency, item.replaces_activity_id): item
            for item in applicable_checkpoints
            if item.replaces_activity_id is not None
        }
        def is_replaced(item: AccountTransaction) -> bool:
            if item.instrument_id is None:
                return False
            checkpoint = replacement_checkpoints.get((
                item.provider, item.account_ref, item.instrument_id,
                item.currency, item.provider_transaction_id,
            ))
            return checkpoint is not None and checkpoint.replaces_position_import(item)

        events: list[
            tuple[datetime, int, str, AccountTransaction | PositionBasisCheckpoint]
        ] = [
            (item.occurred_at, 0, item.provider_transaction_id, item)
            for item in transactions
            if item.kind is AccountTransactionKind.TRADE
            and not is_replaced(item)
        ]
        events.extend(
            (item.effective_at, 1, item.checkpoint_id, item)
            for item in applicable_checkpoints
        )
        events.sort(key=lambda item: (item[0], item[1], item[2]))
        for _, _, _, event in events:
            if isinstance(event, PositionBasisCheckpoint):
                key = (event.provider, event.account_ref, event.instrument_id, event.currency)
                current = groups.get(key)
                if current is None:
                    current = _Cycle(
                        cycle_id=self._cycle_id(
                            *key,
                            event.checkpoint_id,
                        ),
                        account_ref=event.account_ref,
                        provider=event.provider,
                        instrument_id=event.instrument_id,
                        currency=event.currency,
                        opened_at=None,
                        reentry_of_cycle_id=last_cycle_ids.get(key),
                    )
                    current.warnings.add("BASIS_CHECKPOINT_OPENING_DATE_UNAVAILABLE")
                    groups[key] = current
                current.lots.clear()
                current.lots.append(
                    _Lot(
                        quantity=event.quantity,
                        price=event.total_cost_basis / event.quantity,
                        fee_per_unit=Decimal(0),
                    )
                )
                current.quantity = event.quantity
                current.maximum_deployed = max(
                    current.maximum_deployed, event.total_cost_basis
                )
                current.warnings.add("CYCLE_COST_BASIS_REBASED")
                current.basis_checkpoint_ids.append(event.checkpoint_id)
                continue
            activity = event
            assert activity.instrument_id is not None
            assert activity.quantity is not None
            key = (
                activity.provider, activity.account_ref, activity.instrument_id, activity.currency,
            )
            current = groups.get(key)
            if activity.side is AccountTransactionSide.BUY:
                if current is None:
                    current = _Cycle(
                        cycle_id=self._cycle_id(
                            *key,
                            activity.provider_transaction_id,
                        ),
                        account_ref=activity.account_ref,
                        provider=activity.provider,
                        instrument_id=activity.instrument_id,
                        currency=activity.currency,
                        opened_at=activity.occurred_at,
                        reentry_of_cycle_id=last_cycle_ids.get(key),
                        opening_count=1,
                    )
                    groups[key] = current
                else:
                    current.add_count += 1
                self._buy(current, activity)
                continue

            if current is None:
                unresolved = _Cycle(
                    cycle_id=self._cycle_id(
                        *key,
                        activity.provider_transaction_id,
                    ),
                    account_ref=activity.account_ref,
                    provider=activity.provider,
                    instrument_id=activity.instrument_id,
                    currency=activity.currency,
                    opened_at=None,
                    reentry_of_cycle_id=last_cycle_ids.get(key),
                    reduce_count=1,
                    unresolved=True,
                    gross_complete=False,
                    net_complete=False,
                    deployed_complete=False,
                )
                unresolved.activity_ids.append(activity.provider_transaction_id)
                unresolved.warnings.add("SELL_WITHOUT_OPEN_LONG")
                if activity.price is None:
                    unresolved.warnings.add("TRADE_PRICE_UNAVAILABLE")
                if activity.fees is None:
                    unresolved.warnings.add("TRANSACTION_FEES_UNAVAILABLE")
                value = self._finish(unresolved, closed_at=activity.occurred_at, as_of=as_of)
                completed.append(value)
                last_cycle_ids[key] = value.cycle_id
                continue

            self._sell(current, activity)
            oversold = (
                current.unresolved
                and "OVERSELL_SHORT_UNSUPPORTED" in current.warnings
            )
            if current.quantity == 0 or oversold:
                value = self._finish(current, closed_at=activity.occurred_at, as_of=as_of)
                completed.append(value)
                last_cycle_ids[key] = value.cycle_id
                groups.pop(key, None)

        completed.extend(
            self._finish(value, closed_at=None, as_of=as_of)
            for value in groups.values()
        )
        if start is not None:
            completed = [
                item
                for item in completed
                if item.closed_at is None or item.closed_at >= start
            ]
        completed.sort(
            key=lambda item: (
                item.opened_at or item.closed_at or as_of,
                item.cycle_id,
            ),
            reverse=True,
        )
        warning_codes = set(coverage_warning_codes)
        if not completed:
            warning_codes.add("TRADE_CYCLE_INPUTS_UNAVAILABLE")
        if limit is not None and len(completed) > limit:
            warning_codes.add("TRADE_CYCLE_RESULTS_TRUNCATED")
            completed = completed[:limit]
        warning_codes.update(code for item in completed for code in item.warning_codes)
        status = (
            TradeCycleQuality.INCOMPLETE
            if coverage_status is AccountActivityCoverageStatus.INCOMPLETE
            or warning_codes
            or any(item.quality is TradeCycleQuality.INCOMPLETE for item in completed)
            else TradeCycleQuality.COMPLETE
        )
        return TradeCycleProjection(
            cycles=tuple(completed),
            status=status,
            coverage_status=coverage_status,
            warning_codes=tuple(sorted(warning_codes)),
            algorithm_version=self.algorithm_version,
        )

    @staticmethod
    def _cycle_id(
        provider: VendorId,
        account_ref: str,
        instrument_id: str,
        currency: str,
        opening_activity_id: str,
    ) -> str:
        digest = hashlib.sha256(
            (
                f"{provider.value}|{account_ref}|{instrument_id}|{currency}|"
                f"{opening_activity_id}"
            ).encode()
        ).hexdigest()[:24]
        return f"trade_cycle_{digest}"

    @staticmethod
    def _buy(current: _Cycle, activity: AccountTransaction) -> None:
        assert activity.quantity is not None
        current.activity_ids.append(activity.provider_transaction_id)
        current.quantity += activity.quantity
        if activity.price is None:
            current.gross_complete = False
            current.net_complete = False
            current.deployed_complete = False
            current.unresolved = True
            current.warnings.add("TRADE_PRICE_UNAVAILABLE")
        if activity.fees is None:
            current.net_complete = False
            current.warnings.add("TRANSACTION_FEES_UNAVAILABLE")
        fee_per_unit = (
            activity.fees / activity.quantity if activity.fees is not None else None
        )
        current.lots.append(
            _Lot(
                quantity=activity.quantity,
                price=activity.price,
                fee_per_unit=fee_per_unit,
            )
        )
        deployed = current.current_deployed()
        if deployed is None:
            current.deployed_complete = False
        else:
            current.maximum_deployed = max(current.maximum_deployed, deployed)

    @staticmethod
    def _sell(current: _Cycle, activity: AccountTransaction) -> None:
        assert activity.quantity is not None
        current.activity_ids.append(activity.provider_transaction_id)
        current.reduce_count += 1
        if activity.fees is None:
            current.net_complete = False
            current.warnings.add("TRANSACTION_FEES_UNAVAILABLE")
        if activity.price is None:
            current.gross_complete = False
            current.net_complete = False
            current.unresolved = True
            current.warnings.add("TRADE_PRICE_UNAVAILABLE")
        sell_fee_per_unit = (
            activity.fees / activity.quantity if activity.fees is not None else None
        )
        matches, remaining = consume_lots(current.lots, activity.quantity)
        for match in matches:
            gross, net = match.pnl(activity.price, sell_fee_per_unit)
            if gross is None:
                current.gross_complete = False
                current.net_complete = False
            else:
                current.gross_realized += gross
                if net is None:
                    current.net_complete = False
                else:
                    current.net_realized += net
        matched_total = activity.quantity - remaining
        current.quantity = max(Decimal(0), current.quantity - matched_total)
        if remaining > 0:
            current.unresolved = True
            current.gross_complete = False
            current.net_complete = False
            current.deployed_complete = False
            current.warnings.add("OVERSELL_SHORT_UNSUPPORTED")
            current.quantity = Decimal(0)
            current.lots.clear()

    def _finish(
        self,
        current: _Cycle,
        *,
        closed_at: datetime | None,
        as_of: datetime,
    ) -> TradeCycle:
        status = (
            TradeCycleStatus.UNRESOLVED
            if current.unresolved
            else TradeCycleStatus.CLOSED
            if closed_at is not None
            else TradeCycleStatus.OPEN
        )
        quality = (
            TradeCycleQuality.INCOMPLETE
            if current.unresolved
            or current.warnings
            or not current.gross_complete
            or not current.net_complete
            or not current.deployed_complete
            else TradeCycleQuality.COMPLETE
        )
        duration = (
            round(((closed_at or as_of) - current.opened_at).total_seconds())
            if current.opened_at is not None
            else None
        )
        deployed = current.current_deployed()
        current_average_cost = (
            deployed / current.quantity
            if status is TradeCycleStatus.OPEN
            and current.quantity > 0
            and deployed is not None
            else None
        )
        original_basis = not current.basis_checkpoint_ids
        return TradeCycle(
            cycle_id=current.cycle_id,
            account_ref=current.account_ref,
            provider=current.provider,
            instrument_id=current.instrument_id,
            currency=current.currency,
            activity_ids=tuple(current.activity_ids),
            opened_at=current.opened_at,
            closed_at=closed_at,
            status=status,
            classification=(
                TradeCycleClassification.CASH_MANAGEMENT
                if current.instrument_id == "etf:US:SGOV"
                else TradeCycleClassification.UNCLASSIFIED
            ),
            opening_count=current.opening_count,
            add_count=current.add_count,
            reduce_count=current.reduce_count,
            ending_quantity=current.quantity,
            current_average_cost=current_average_cost,
            gross_realized_pnl=(
                current.gross_realized if original_basis and current.gross_complete else None
            ),
            net_realized_pnl=(
                current.net_realized if original_basis and current.net_complete else None
            ),
            maximum_deployed_capital=(
                current.maximum_deployed if original_basis and current.deployed_complete else None
            ),
            holding_duration_seconds=duration,
            reentry_of_cycle_id=current.reentry_of_cycle_id,
            quality=quality,
            warning_codes=tuple(sorted(current.warnings)),
            algorithm_version=self.algorithm_version,
            basis_checkpoint_ids=tuple(dict.fromkeys(current.basis_checkpoint_ids)),
        )


__all__ = ["TradeCycleCalculator"]
