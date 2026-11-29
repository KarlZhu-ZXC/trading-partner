"""Fee-inclusive excursions from actual fills and regular-session, as-traded daily bars."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

from domain.common.errors import DataContractError
from domain.market.models import MarketBar
from domain.market.regular_minutes import regular_minute_gap, valid_execution_ohlc
from domain.portfolio.enums import AccountTransactionKind, AccountTransactionSide
from domain.portfolio.models import AccountTransaction

NEW_YORK = ZoneInfo("America/New_York")
ZERO = Decimal(0)


@dataclass(frozen=True, slots=True)
class ReportedShareSplit:
    effective_date: date
    shares_before: int
    shares_after: int


@dataclass(frozen=True, slots=True)
class ReportedCashDividend:
    ex_date: date
    per_share: Decimal


@dataclass(frozen=True, slots=True)
class CashDividendDeclaration:
    ex_date: date
    payment_date: date
    per_share: Decimal
    fetched_at: datetime


@dataclass(frozen=True, slots=True)
class DailyExecutionPrices:
    instrument_id: str
    fetched_at: datetime
    bars: tuple[MarketBar, ...]
    corporate_action_dates: tuple[date, ...]
    source_reports: tuple[str, ...] = ()
    source: str = "alpha_vantage"
    minute_bars: tuple[MarketBar, ...] = ()
    reported_splits: tuple[ReportedShareSplit, ...] = ()
    reported_cash_dividends: tuple[ReportedCashDividend, ...] = ()
    cash_only_action_dates: tuple[date, ...] = ()


@dataclass(frozen=True, slots=True)
class Excursion:
    observed: Decimal
    upper_bound: Decimal

    @property
    def exact(self) -> bool:
        return self.observed == self.upper_bound


@dataclass(frozen=True, slots=True)
class CycleExcursions:
    adverse: Excursion
    favorable: Excursion
    realized_at_exit: Decimal
    full_holding_sessions: int
    sessions_with_fills: int
    minute_sessions: tuple[date, ...] = ()
    minute_fallbacks: tuple[tuple[date, str], ...] = ()


def _minutes_match_fills(
    minutes: Sequence[MarketBar], fills: Sequence[AccountTransaction],
) -> bool:
    endings = [bar.timestamp for bar in minutes]
    for fill in fills:
        index = bisect_left(endings, fill.occurred_at)
        # A fill exactly on a minute boundary can belong to either adjacent bar.
        stop = index + (2 if endings[index] == fill.occurred_at else 1)
        if fill.price is None or not any(
            bar.low <= fill.price <= bar.high for bar in minutes[index:stop]
        ):
            return False
    return True


def measure_excursions(
    fills: Sequence[AccountTransaction],
    bars: Sequence[MarketBar],
    expected_exit: Decimal,
    *,
    session_opens: Sequence[datetime],
    minute_bars: Sequence[MarketBar] = (),
    requested_minute_days: frozenset[date] | None = None,
    cash_dividends: Sequence[tuple[date, Decimal]] = (),
    include_fees: bool = True,
) -> CycleExcursions:
    """Bound session extremes over every portfolio state consistent with fill times."""
    if not fills or not bars:
        raise DataContractError("The execution path is empty")
    trades = sorted(fills, key=lambda fill: fill.occurred_at)
    if len({trade.occurred_at for trade in trades}) != len(trades):
        raise DataContractError("Same-time fills have no verified ordering")
    by_day: dict[date, list[AccountTransaction]] = defaultdict(list)
    decimals = [expected_exit]
    for trade in trades:
        if (
            trade.kind is not AccountTransactionKind.TRADE
            or trade.price is None
            or trade.price <= 0
            or trade.quantity is None
            or trade.quantity <= 0
            or (include_fees and trade.fees is None)
            or trade.side not in (AccountTransactionSide.BUY, AccountTransactionSide.SELL)
        ):
            raise DataContractError("Prices, quantities, sides and fees must be known")
        by_day[trade.occurred_at.astimezone(NEW_YORK).date()].append(trade)
        decimals.extend((trade.price, trade.quantity))
        if include_fees and trade.fees is not None:
            decimals.append(trade.fees)
    for bar in bars:
        if not valid_execution_ohlc(bar):
            raise DataContractError("Daily OHLC values are inconsistent")
        decimals.extend((bar.high, bar.low, bar.close))
    days = [bar.timestamp.astimezone(NEW_YORK).date() for bar in bars]
    if days != sorted(set(days)) or not set(by_day) <= set(days):
        raise DataContractError("Fills and daily sessions do not match")
    if len(session_opens) != len(bars) or any(
        opened.utcoffset() is None
        or opened >= bar.timestamp
        or opened.astimezone(NEW_YORK).date() != day
        for opened, bar, day in zip(session_opens, bars, days, strict=True)
    ):
        raise DataContractError("Regular-session opening and closing times do not match")
    accruals = dict(cash_dividends)
    if len(accruals) != len(cash_dividends):
        raise DataContractError("Verified cash dividend dates must be unique")
    for ex_date, amount in accruals.items():
        if ex_date not in days[1:] or not amount.is_finite() or amount <= 0:
            raise DataContractError("Verified cash dividend must follow the entry session")
        decimals.append(amount)
    minutes_by_day: dict[date, list[MarketBar]] = defaultdict(list)
    for minute in minute_bars:
        minutes_by_day[minute.timestamp.astimezone(NEW_YORK).date()].append(minute)
        decimals.extend(value for value in (minute.high, minute.low) if value.is_finite())
    minute_sessions = []
    minute_fallbacks = []
    # Retain small fees next to large notional amounts through multiplication and sums.
    width = max(max(0, n.adjusted() + 1) for n in decimals) + max(
        max(0, -int(n.as_tuple().exponent)) for n in decimals
    )
    with localcontext() as ctx:
        ctx.prec = max(38, 2 * width + 10)
        quantity = cash = best = worst = possible_best = possible_worst = ZERO
        full_days = 0

        def book(fill: AccountTransaction) -> None:
            nonlocal cash, quantity, best, worst
            assert fill.price is not None and fill.quantity is not None
            before = cash + quantity * fill.price
            delta = fill.quantity if fill.side is AccountTransactionSide.BUY else -fill.quantity
            quantity += delta
            cash -= delta * fill.price
            if include_fees:
                assert fill.fees is not None
                cash -= fill.fees
            if quantity < 0 or (not quantity and fill is not trades[-1]):
                raise DataContractError("Fills do not form one continuous long cycle")
            best = max(best, before)
            worst = min(worst, cash + quantity * fill.price)

        def observe(bar: MarketBar, states: Sequence[tuple[Decimal, Decimal]]) -> None:
            nonlocal best, worst, possible_best, possible_worst
            highs = [balance + shares * bar.high for balance, shares in states]
            lows = [balance + shares * bar.low for balance, shares in states]
            best, worst = max(best, min(highs)), min(worst, max(lows))
            possible_best = max(possible_best, max(highs))
            possible_worst = min(possible_worst, min(lows))

        for day, bar, opened in zip(days, bars, session_opens, strict=True):
            day_fills = by_day.get(day, ())
            if day in accruals:
                if quantity <= 0:
                    raise DataContractError("No shares held at the start of the ex-dividend date")
                if any(not opened <= fill.occurred_at <= bar.timestamp for fill in day_fills):
                    raise DataContractError("Ex-date fills must occur in the regular session")
                cash += accruals[day]
            times = [fill.occurred_at for fill in day_fills]
            first = bisect_left(times, opened)
            last = bisect_right(times, bar.timestamp)
            for fill in day_fills[:first]:
                book(fill)

            states = [(cash, quantity)]
            regular_fills = day_fills[first:last]
            for fill in regular_fills:
                if fill.price is None or not bar.low <= fill.price <= bar.high:
                    raise DataContractError(
                        "Fill outside its session range; verify price basis and extended hours"
                    )
                book(fill)
                states.append((cash, quantity))

            # Use minute bounds only when they reconcile to the complete daily bar.
            minutes = minutes_by_day.get(day, ())
            gap = None
            if regular_fills:
                gap = regular_minute_gap(minutes, bar, opened)
                if gap is None and not _minutes_match_fills(minutes, regular_fills):
                    gap = "FILL_OUTSIDE_MATCHING_MINUTE"
                if (
                    gap == "MINUTES_UNAVAILABLE"
                    and requested_minute_days is not None and day not in requested_minute_days
                ):
                    gap = "MINUTES_NOT_REQUESTED"
            if regular_fills and gap is None:
                minute_sessions.append(day)
                previous = opened
                for minute in minutes:
                    left = bisect_left(times, previous, first, last) - first
                    right = bisect_right(times, minute.timestamp, first, last) - first
                    observe(minute, states[left:right + 1])
                    previous = minute.timestamp
            else:
                if gap is not None:
                    minute_fallbacks.append((day, gap))
                observe(bar, states)
            if not day_fills and quantity:
                full_days += 1
            for fill in day_fills[last:]:
                book(fill)
        dividend_amount = sum(accruals.values(), ZERO)
        if quantity or cash != expected_exit + dividend_amount:
            raise DataContractError("Execution path differs from the closed Cycle result")
        return CycleExcursions(
            adverse=Excursion(-worst, -min(worst, possible_worst)),
            favorable=Excursion(best, max(best, possible_best)),
            realized_at_exit=cash,
            full_holding_sessions=full_days,
            sessions_with_fills=len(by_day),
            minute_sessions=tuple(minute_sessions),
            minute_fallbacks=tuple(minute_fallbacks),
        )
