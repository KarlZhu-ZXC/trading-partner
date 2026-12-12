"""Shared FIFO/LIFO consumption for account attribution, Cycles and sleeve ownership."""

from collections import deque
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, localcontext
from typing import Protocol

from domain.attribution.enums import LotDirection
from domain.attribution.models import PositionBasisCheckpoint
from domain.portfolio.models import AccountTransaction


def basis_events(
    activities: Iterable[AccountTransaction], checkpoints: tuple[PositionBasisCheckpoint, ...],
) -> Iterator[AccountTransaction | PositionBasisCheckpoint]:
    """Order scoped facts before same-instant checkpoints, excluding exact imports only."""
    replacements = {
        (c.provider, c.account_ref, c.instrument_id, c.currency, c.replaces_activity_id): c
        for c in checkpoints if c.replaces_activity_id is not None
    }
    events: list[tuple[datetime, int, str, AccountTransaction | PositionBasisCheckpoint]] = []
    for row in activities:
        if replacements and row.instrument_id is not None:
            checkpoint = replacements.get((
                row.provider, row.account_ref, row.instrument_id,
                row.currency, row.provider_transaction_id,
            ))
            if checkpoint is not None and checkpoint.replaces_position_import(row):
                continue
        events.append((row.occurred_at, 0, row.provider_transaction_id, row))
    events.extend((c.effective_at, 1, c.checkpoint_id, c) for c in checkpoints)
    events.sort(key=lambda item: item[:3])
    return (event for _, _, _, event in events)


@dataclass(slots=True)
class OpenLot[P: Decimal | None]:
    quantity: Decimal
    price: P
    fee_per_unit: Decimal | None
    direction: LotDirection = LotDirection.LONG


def checkpoint_lot(checkpoint: PositionBasisCheckpoint) -> OpenLot[Decimal]:
    return OpenLot(
        checkpoint.quantity, checkpoint.total_cost_basis / checkpoint.quantity, Decimal(0),
    )


class MatchableLot(Protocol):
    quantity: Decimal

    @property
    def price(self) -> Decimal | None: ...

    @property
    def fee_per_unit(self) -> Decimal | None: ...

    @property
    def direction(self) -> LotDirection: ...


@dataclass(frozen=True, slots=True)
class LotMatch[T: MatchableLot]:
    opening: T
    quantity: Decimal

    def pnl(
        self, closing_price: Decimal | None, closing_fee: Decimal | None,
    ) -> tuple[Decimal | None, Decimal | None]:
        price = self.opening.price
        if price is None or closing_price is None:
            return None, None
        difference = closing_price - price
        if self.opening.direction is LotDirection.SHORT:
            difference = -difference
        gross = difference * self.quantity
        fee = self.opening.fee_per_unit
        net = None if fee is None or closing_fee is None else (
            gross - (fee + closing_fee) * self.quantity
        )
        return gross, net


def consume_lots[T: MatchableLot](
    lots: deque[T], quantity: Decimal, opposing: LotDirection = LotDirection.LONG,
    *, last_in_first_out: bool = False,
) -> tuple[tuple[LotMatch[T], ...], Decimal]:
    remaining = quantity
    index = -1 if last_in_first_out else 0
    remove = lots.pop if last_in_first_out else lots.popleft
    matches: list[LotMatch[T]] = []
    while remaining > 0 and lots and lots[index].direction is opposing:
        opening = lots[index]
        matched = min(remaining, opening.quantity)
        matches.append(LotMatch(opening, matched))
        opening.quantity -= matched
        remaining -= matched
        if opening.quantity == 0:
            remove()
    return tuple(matches), remaining


@dataclass(slots=True)
class LongInventory:
    """Remaining FIFO purchase cost without fees, shared by cycles and path comparisons."""

    quantity: Decimal = Decimal(0)
    cost: Decimal | None = Decimal(0)
    _lots: deque[OpenLot[Decimal | None]] = field(default_factory=deque)
    _width: int = 0

    def _precision(self, *amounts: Decimal | None) -> int:
        # A large opening and a tiny fractional lot can coexist. Preserve both
        # sides of the decimal point in products, even after the large lot exits.
        for value in amounts:
            if value is not None:
                self._width = max(
                    self._width, value.adjusted() + 1, -int(value.as_tuple().exponent),
                )
        return 4 * self._width + 32

    def buy(self, quantity: Decimal, price: Decimal | None, fee_per_unit: Decimal | None) -> None:
        self._lots.append(OpenLot(quantity, price, fee_per_unit))
        with localcontext(prec=self._precision(quantity, price)):
            self.quantity += quantity
            if price is None or self.cost is None:
                self.cost = None
            else:
                self.cost += quantity * price

    def sell(
        self, quantity: Decimal,
    ) -> tuple[tuple[LotMatch[OpenLot[Decimal | None]], ...], Decimal]:
        with localcontext(prec=self._precision(quantity)):
            matches, remaining = consume_lots(self._lots, quantity)
            self.quantity -= quantity - remaining
            if remaining:
                self.cost = None
            elif self.cost is not None:
                for match in matches:
                    price = match.opening.price
                    assert price is not None
                    self.cost -= price * match.quantity
            return matches, remaining
