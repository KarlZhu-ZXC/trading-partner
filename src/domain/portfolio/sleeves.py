"""Actual-fill LIFO ownership, with cost-carrying internal sleeve transfers."""

from collections import defaultdict, deque
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from fractions import Fraction
from itertools import groupby
from operator import attrgetter
from typing import Any

from domain.attribution.enums import LotDirection
from domain.attribution.lot_matching import consume_lots
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.portfolio.enums import AccountTransactionKind, AccountTransactionSide
from domain.portfolio.models import AccountTransaction


class Sleeve(StrEnum):
    LONG_TERM = "LONG_TERM"
    TACTICAL = "TACTICAL"
    UNASSIGNED = "UNASSIGNED"


type _PnL = tuple[Decimal | None, Decimal | None]


@dataclass(frozen=True, slots=True)
class SleeveTransfer:
    from_sleeve: Sleeve
    to_sleeve: Sleeve
    quantity: Decimal
    effective_at: datetime

    def __post_init__(self) -> None:
        require_aware_datetime(self.effective_at, field_name="effective_at")
        if (
            not isinstance(self.from_sleeve, Sleeve) or not isinstance(self.to_sleeve, Sleeve)
            or self.from_sleeve is self.to_sleeve
            or not self.quantity.is_finite() or self.quantity <= 0
        ):
            raise DataContractError("Choose different sleeves and a positive finite quantity")


@dataclass(slots=True)
class _Lot:
    quantity: Decimal
    price: Decimal | None
    fee_per_unit: Decimal | None
    source_id: str
    opened_at: datetime
    sleeve: Sleeve = Sleeve.UNASSIGNED
    direction: LotDirection = LotDirection.LONG
    aggregate_basis: bool = False


def _total(lots: list[_Lot], *, with_fees: bool) -> Decimal | None:
    total = Decimal(0)
    for lot in lots:
        if (
            lot.price is None or with_fees and lot.fee_per_unit is None
            or not with_fees and lot.aggregate_basis
        ):
            return None
        unit_cost = lot.price
        if with_fees:
            assert lot.fee_per_unit is not None
            unit_cost += lot.fee_per_unit
        total += lot.quantity * unit_cost
    return total


def _lifo_prefix(
    newest: Iterable[_Lot], quantity: Decimal,
) -> tuple[datetime | None, set[Sleeve]]:
    """A partial use of a timestamp group cannot select between its distinct fills."""
    sleeves: set[Sleeve] = set()
    for at, items in groupby(newest, key=attrgetter("opened_at")):
        group = tuple(items)
        total = sum((lot.quantity for lot in group), Decimal(0))
        if quantity < total:
            if len({lot.source_id for lot in group}) > 1:
                return at, sleeves
            for lot in group:
                sleeves.add(lot.sleeve)
                quantity -= lot.quantity
                if quantity <= 0:
                    break
            return None, sleeves
        sleeves.update(lot.sleeve for lot in group)
        quantity -= total
        if quantity == 0:
            break
    return None, sleeves


def _unit_fee(event: AccountTransaction) -> Decimal | None:
    assert event.quantity is not None
    return event.fees / event.quantity if event.fees is not None else None


def _sale_economics(event: AccountTransaction) -> tuple[Decimal | None, Fraction | None]:
    assert event.quantity is not None
    fee = Fraction(event.fees) / Fraction(event.quantity) if event.fees is not None else None
    return event.price, fee


def _add_pnl(left: _PnL, right: _PnL) -> _PnL:
    before, after = left
    gross, net = right
    return (
        None if before is None or gross is None else before + gross,
        None if after is None or net is None else after + net,
    )


def project_sleeves(
    transactions: tuple[AccountTransaction, ...], transfers: tuple[SleeveTransfer, ...],
    *, end: datetime, expected_quantity: Decimal,
    checkpoint: PositionBasisCheckpoint | None = None, basis_verified: bool = False,
) -> dict[str, Any]:
    lots: deque[_Lot] = deque()
    warnings: set[str] = set()
    zero_pnl = (Decimal(0), Decimal(0))
    realized: dict[Sleeve, _PnL] = dict.fromkeys(Sleeve, zero_pnl)
    start = checkpoint.effective_at if checkpoint else min(
        (row.occurred_at for row in transactions), default=end,
    )
    if checkpoint:
        warnings.add("OPENING_BASIS_IS_AGGREGATE_LOT")
        lots.append(_Lot(
            checkpoint.quantity, checkpoint.total_cost_basis / checkpoint.quantity,
            Decimal(0), checkpoint.checkpoint_id, checkpoint.effective_at, aggregate_basis=True,
        ))
    # A checkpoint already includes the position at its effective instant.
    # An activity after that instant remains part of the reconstructed path.
    events: list[tuple[datetime, int, str, AccountTransaction | SleeveTransfer]] = [
        (row.occurred_at, 0, row.provider_transaction_id, row)
        for row in transactions
        if start <= row.occurred_at <= end and (checkpoint is None or row.occurred_at > start)
    ]
    for index, transfer in enumerate(transfers):
        if not start <= transfer.effective_at <= end:
            raise DataContractError("Transfer time must be inside the saved source window")
        events.append((transfer.effective_at, 1, f"{index:08}", transfer))
    events.sort(key=lambda event: (event[0], event[1], event[2]))
    buy_times: set[datetime] = set()
    sales: dict[datetime, list[AccountTransaction]] = defaultdict(list)
    for at, _, _, event in events:
        if isinstance(event, AccountTransaction) and event.kind is AccountTransactionKind.TRADE:
            if event.side is AccountTransactionSide.BUY:
                buy_times.add(at)
            else:
                sales[at].append(event)

    order_gap: dict[str, datetime | str] | None = None
    first_unsupported_event: AccountTransaction | None = None
    moves: list[dict[str, Any]] = []
    sale_matches: dict[datetime, dict[tuple[str, Sleeve], _Lot]] = defaultdict(dict)
    sale_pnl: dict[datetime, dict[Sleeve, _PnL]] = defaultdict(dict)
    for at, _, _, event in events:
        if at in buy_times and at in sales:
            order_gap = {"at": at, "reason": "SIMULTANEOUS_BUY_AND_SELL"}
            break
        if isinstance(event, SleeveTransfer):
            available = sum((lot.quantity for lot in lots if lot.sleeve is event.from_sleeve),
                            Decimal(0))
            if event.quantity > available:
                raise DataContractError(
                    "The source sleeve has insufficient shares at transfer time"
                )
            tied_at, _ = _lifo_prefix(
                (lot for lot in reversed(lots) if lot.sleeve is event.from_sleeve),
                event.quantity,
            )
            if tied_at is not None:
                order_gap = {"at": at, "purchase_at": tied_at, "reason": "PARTIAL_TIED_PURCHASES"}
                break
            remaining = event.quantity
            updated: deque[_Lot] = deque()
            pieces = []
            for lot in reversed(lots):
                moved = (
                    min(lot.quantity, remaining) if lot.sleeve is event.from_sleeve else Decimal(0)
                )
                if moved:
                    moved_lot = replace(lot, quantity=moved, sleeve=event.to_sleeve)
                    updated.append(moved_lot)
                    pieces.append({"lot_source_id": lot.source_id, "quantity": moved,
                                   "cost_basis": _total([moved_lot], with_fees=True)
                                   if basis_verified else None})
                    remaining -= moved
                if lot.quantity > moved:
                    updated.append(replace(lot, quantity=lot.quantity - moved))
            lots = deque(reversed(updated))
            moves.append({"effective_at": at, "from_sleeve": event.from_sleeve.value,
                          "to_sleeve": event.to_sleeve.value, "quantity": event.quantity,
                          "pieces": pieces})
            continue
        if event.kind is not AccountTransactionKind.TRADE:
            if event.is_unresolved_security_movement or (
                event.kind is AccountTransactionKind.CORPORATE_ACTION
                and (lots or event.instrument_id is not None or event.quantity)
            ):
                warnings.add("UNSUPPORTED_POSITION_EVENT")
                if first_unsupported_event is None:
                    first_unsupported_event = event
            continue
        assert event.quantity is not None
        unit_fee = _unit_fee(event)
        if event.side is AccountTransactionSide.BUY:
            lots.append(_Lot(
                event.quantity, event.price, unit_fee, event.provider_transaction_id, at,
            ))
            continue
        batch = sales[at]
        if batch[0] is event:
            batch_quantity = sum(
                (row.quantity for row in batch if row.quantity is not None), Decimal(0),
            )
            tied_at, affected = _lifo_prefix(reversed(lots), batch_quantity)
            if tied_at is not None:
                order_gap = {"at": at, "purchase_at": tied_at, "reason": "PARTIAL_TIED_PURCHASES"}
                break
            if len(affected) > 1 and len({_sale_economics(row) for row in batch}) > 1:
                order_gap = {"at": at, "reason": "TIED_SALES_CROSS_SLEEVES"}
                break
        matches, unmatched = consume_lots(lots, event.quantity, last_in_first_out=True)
        if unmatched:
            warnings.add("OPENING_LOTS_MISSING")
        matched_pieces = sale_matches[at]
        batch_pnl = sale_pnl[at]
        for match in matches:
            role = match.opening.sleeve
            key = (match.opening.source_id, role)
            previous = matched_pieces.get(key)
            matched_pieces[key] = replace(
                match.opening, quantity=match.quantity + (previous.quantity if previous else 0),
            )
            gross, net = match.pnl(event.price, unit_fee)
            pnl = (None if match.opening.aggregate_basis else gross, net)
            realized[role] = _add_pnl(realized[role], pnl)
            batch_pnl[role] = _add_pnl(batch_pnl.get(role, zero_pnl), pnl)
    if order_gap is not None:
        warnings.add("FILL_ORDER_UNVERIFIED")
        lots.clear()
        moves.clear()
        sale_matches.clear()
    quantity = None if order_gap is not None else sum((lot.quantity for lot in lots), Decimal(0))
    if quantity is not None and quantity != expected_quantity:
        warnings.add("ENDING_POSITION_MISMATCH")
    if not basis_verified:
        warnings.add("OPENING_OR_ACTIVITY_COVERAGE_UNVERIFIED")
    reconciled = not warnings.intersection({
        "ENDING_POSITION_MISMATCH", "OPENING_LOTS_MISSING", "UNSUPPORTED_POSITION_EVENT",
        "FILL_ORDER_UNVERIFIED",
    })
    money_verified = basis_verified and reconciled
    if not money_verified:
        for move in moves:
            for piece in move["pieces"]:
                piece["cost_basis"] = None
    rows = []
    for role in Sleeve:
        held = [lot for lot in lots if lot.sleeve is role]
        rows.append({
            "sleeve": role.value,
            "quantity": None if order_gap is not None else sum(
                (lot.quantity for lot in held), Decimal(0),
            ),
            "purchase_cost": _total(held, with_fees=False) if money_verified else None,
            "cost_basis": _total(held, with_fees=True) if money_verified else None,
            "realized_pnl_before_fees": realized[role][0] if money_verified else None,
            "realized_pnl_after_fees": realized[role][1] if money_verified else None,
        })
    return {
        "policy": "recorded_lifo_sleeves_v1", "start": start, "end": end,
        "quantity": quantity, "expected_quantity": expected_quantity,
        "reconciled": reconciled, "basis_verified": money_verified, "sleeves": rows,
        "open_lots": [{"lot_source_id": lot.source_id, "sleeve": lot.sleeve.value,
                       "quantity": lot.quantity,
                       "cost_basis": _total([lot], with_fees=True) if money_verified else None}
                      for lot in lots],
        "transfers": moves, "warning_codes": sorted(warnings),
        "sale_batches": [
            {
                "occurred_at": at,
                "sale_source_ids": [row.provider_transaction_id for row in sales[at]],
                "pieces": [
                    {"lot_source_id": lot.source_id, "sleeve": lot.sleeve.value,
                     "quantity": lot.quantity,
                     "cost_basis": _total([lot], with_fees=True) if money_verified else None}
                    for lot in pieces.values()
                ],
                "realized_by_sleeve": [
                    {"sleeve": role.value,
                     "realized_pnl_before_fees": gross if money_verified else None,
                     "realized_pnl_after_fees": net if money_verified else None}
                    for role, (gross, net) in sale_pnl[at].items()
                ],
            }
            for at, pieces in sale_matches.items()
        ],
        **({"fill_order_gap": order_gap} if order_gap is not None else {}),
        **({"first_unsupported_event": {
            "activity_id": first_unsupported_event.provider_transaction_id,
            "kind": first_unsupported_event.kind.value,
            "occurred_at": first_unsupported_event.occurred_at,
            "instrument_id": first_unsupported_event.instrument_id,
            "quantity": first_unsupported_event.quantity,
        }} if first_unsupported_event is not None else {}),
    }
