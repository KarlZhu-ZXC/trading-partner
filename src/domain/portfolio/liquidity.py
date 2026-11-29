"""Reported regular-session turnover for an exact Instrument."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, localcontext

from domain.common.enums import VendorId
from domain.common.errors import DataContractError

LIQUIDITY_SESSIONS = 20
DISPLAYED_BOOK_LEVELS = 10


@dataclass(frozen=True, slots=True)
class ReportedDailyTurnover:
    instrument_id: str
    currency: str
    fetched_at: datetime
    source: VendorId
    sessions: tuple[tuple[datetime, Decimal], ...]


@dataclass(frozen=True, slots=True)
class ReportedOrderBook:
    instrument_id: str
    currency: str
    fetched_at: datetime
    source: VendorId
    bids: tuple[tuple[Decimal, Decimal], ...]
    asks: tuple[tuple[Decimal, Decimal], ...]


@dataclass(frozen=True, slots=True)
class DisplayedSale:
    requested_shares: Decimal
    displayed_shares_used: Decimal
    unpriced_shares: Decimal
    displayed_proceeds: Decimal
    displayed_average_price: Decimal
    best_bid: Decimal
    difference_per_share: Decimal
    difference_basis_points: Decimal
    levels: tuple[tuple[Decimal, Decimal], ...]


def displayed_sale(book: ReportedOrderBook, shares: Decimal) -> DisplayedSale | None:
    """Walk the reported bid side of one captured, non-crossed ladder."""
    if not shares.is_finite() or shares <= 0:
        raise DataContractError("Displayed sale requires a positive share quantity")
    if not book.bids or (book.asks and book.bids[0][0] > book.asks[0][0]):
        return None
    inputs = (shares, *(value for level in book.bids for value in level))
    digits = max(1, max(value.adjusted() + 1 for value in inputs))
    places = max(0, max(-int(value.as_tuple().exponent) for value in inputs))
    with localcontext() as ctx:
        ctx.prec = max(50, 2 * (digits + places) + 8)
        remaining, proceeds = shares, Decimal(0)
        levels = []
        for price, size in book.bids:
            used = min(remaining, size)
            levels.append((price, used))
            proceeds += price * used
            remaining -= used
            if remaining == 0:
                break
        priced = shares - remaining
        average = proceeds / priced
        best_bid = book.bids[0][0]
        difference = best_bid - average
        return DisplayedSale(
            shares, priced, remaining, proceeds, average, best_bid, difference,
            difference * 10000 / best_bid, tuple(levels),
        )
