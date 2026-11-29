"""Shared FIFO/LIFO consumption for account attribution, Cycles and sleeve ownership."""

from collections import deque
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from domain.attribution.enums import LotDirection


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
