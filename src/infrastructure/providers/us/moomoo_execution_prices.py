"""Explicit, as-traded regular-session prices through the local OpenD SDK."""

import asyncio
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation, localcontext
from time import sleep
from typing import Any, Literal

from application.ports.clock import Clock
from application.ports.market_session_calendar import MarketSession
from domain.common.enums import Market, VendorId
from domain.common.errors import DataContractError, ProviderNotConfigured, ProviderUnavailableError
from domain.instruments.models import Instrument
from domain.market.models import MarketBar
from domain.market.regular_minutes import valid_execution_ohlc
from domain.portfolio.cycle_excursion import (
    NEW_YORK,
    DailyExecutionPrices,
    ReportedCashDividend,
    ReportedShareSplit,
)
from domain.portfolio.liquidity import (
    DISPLAYED_BOOK_LEVELS,
    LIQUIDITY_SESSIONS,
    ReportedDailyTurnover,
    ReportedOrderBook,
)
from infrastructure.providers.moomoo_opend import ensure_moomoo_opend_running
from infrastructure.providers.moomoo_rate_limiter import MoomooOpenDOperation, OpenDRequestLimiter

type KLineRows = list[dict[str, object]]
type OpenDHistorySession = Literal["RTH", "ETH", "ALL"]


def _local_time(row: dict[str, object], code: str) -> datetime:
    if row["code"] != code or not isinstance(row["time_key"], str):
        raise ValueError
    local = datetime.fromisoformat(row["time_key"])
    if local.tzinfo is not None:
        raise ValueError
    return local


def _bars(
    rows: KLineRows, code: str, closes: dict[date, datetime] | None = None,
) -> tuple[MarketBar, ...]:
    result = []
    try:
        for row in rows:
            local = _local_time(row, code)
            if closes is not None:
                if local.time() != time.min:
                    raise ValueError
                timestamp = closes[local.date()]
            else:
                timestamp = local.replace(tzinfo=NEW_YORK)
            values = tuple(Decimal(str(row[key])) for key in (
                "open", "high", "low", "close", "volume",
            ))
            bar = MarketBar(timestamp, *values)
            if not valid_execution_ohlc(bar) or not bar.volume.is_finite() or bar.volume < 0:
                raise ValueError
            result.append(bar)
    except (AttributeError, InvalidOperation, KeyError, TypeError, ValueError):
        raise DataContractError("OpenD returned an invalid price path") from None
    return tuple(result)


def _regular_turnover(
    rows: KLineRows, code: str, sessions: tuple[MarketSession, ...],
) -> tuple[tuple[datetime, Decimal], ...]:
    result = []
    minute = timedelta(minutes=1)
    records = iter(rows)
    with localcontext() as ctx:
        ctx.prec = 50
        try:
            for session in sessions:
                if session.open_at is None or session.open_at >= session.close_at:
                    raise ValueError
                timestamp = session.open_at + minute
                total = Decimal(0)
                while timestamp <= session.close_at:
                    row = next(records)
                    if _local_time(row, code).replace(tzinfo=NEW_YORK) != timestamp:
                        raise ValueError
                    amount = Decimal(str(row["turnover"]))
                    volume = Decimal(str(row["volume"]))
                    if (
                        not amount.is_finite() or not volume.is_finite()
                        or amount < 0 or volume < 0 or bool(amount) != bool(volume)
                    ):
                        raise ValueError
                    total += amount
                    timestamp += minute
                if timestamp - minute != session.close_at:
                    raise ValueError
                result.append((session.close_at, total))
            if next(records, None) is not None:
                raise ValueError
        except (InvalidOperation, KeyError, StopIteration, TypeError, ValueError):
            raise DataContractError(
                "OpenD turnover lacks a verified regular-session minute grid"
            ) from None
    return tuple(result)


def _reported_split(row: dict[str, object], day: date) -> ReportedShareSplit | None:
    # OpenD's base/ert fields identify the old and new share units. The
    # split_ratio value can be their inverse, as in NVDA's 2024 forward split.
    pairs = set()
    for prefix in ("split", "join"):
        try:
            before = Decimal(str(row.get(f"{prefix}_base")))
            after = Decimal(str(row.get(f"{prefix}_ert")))
        except InvalidOperation:
            continue
        if all(
            value.is_finite() and 0 < value <= 2**31 - 1 and value == value.to_integral_value()
            for value in (before, after)
        ) and before != after:
            pairs.add((int(before), int(after)))
    if len(pairs) != 1:
        return None
    before_shares, after_shares = pairs.pop()
    return ReportedShareSplit(day, before_shares, after_shares)


def _reported_cash_dividends(
    rows: list[tuple[date, dict[str, object]]],
) -> tuple[ReportedCashDividend, ...]:
    amounts: dict[date, set[Decimal]] = {}
    for day, row in rows:
        try:
            per_share = Decimal(str(row.get("per_cash_div")))
        except InvalidOperation:
            continue
        if per_share.is_finite() and per_share > 0:
            amounts.setdefault(day, set()).add(per_share)
    return tuple(
        ReportedCashDividend(day, next(iter(values)))
        for day, values in sorted(amounts.items()) if len(values) == 1
    )


_SHARE_ACTION_FIELDS = (
    "split_base", "split_ert", "join_base", "join_ert", "split_ratio",
    "bonus_base", "bonus_ert", "per_share_div_ratio",
    "transfer_base", "transfer_ert", "per_share_trans_ratio",
    "allot_base", "allot_ert", "allotment_ratio", "allotment_price",
    "add_base", "add_ert", "stk_spo_ratio", "stk_spo_price",
    "spin_off_base", "spin_off_ert", "spin_off_ratio", "special_dividend",
)


def _cash_only_action(row: dict[str, object]) -> bool:
    try:
        return all(
            value.is_nan() or value == 0
            for value in (Decimal(str(row[field])) for field in _SHARE_ACTION_FIELDS)
        )
    except (InvalidOperation, KeyError):
        return False


def _nonzero_factor(row: dict[str, object], field: str) -> bool:
    try:
        value = Decimal(str(row.get(field)))
    except InvalidOperation:
        return False
    return value.is_finite() and value != 0


def _book_side(raw: object, *, bid: bool) -> tuple[tuple[Decimal, Decimal], ...]:
    if not isinstance(raw, (list, tuple)) or len(raw) > DISPLAYED_BOOK_LEVELS:
        raise ValueError("Invalid order book side")
    rows: list[tuple[Decimal, Decimal]] = []
    for level in raw:
        if not isinstance(level, (list, tuple)) or len(level) < 2:
            raise ValueError("Invalid order book level")
        price, size = Decimal(str(level[0])), Decimal(str(level[1]))
        if not all(value.is_finite() and value > 0 for value in (price, size)):
            raise ValueError("Invalid order book price or size")
        if rows and (price >= rows[-1][0] if bid else price <= rows[-1][0]):
            raise ValueError("Order book prices are not ordered by level")
        rows.append((price, size))
    return tuple(rows)


class MoomooExecutionPrices:
    def __init__(self, host: str, port: int, clock: Clock, limiter: OpenDRequestLimiter) -> None:
        self._host, self._port, self._clock, self._limiter = host, port, clock, limiter

    async def wti_main_daily(
        self, start: date, end: date,
    ) -> tuple[datetime, tuple[MarketBar, ...]]:
        bars = await asyncio.to_thread(self._wti_main_daily, start, end)
        return self._clock.now(), bars

    def _wti_main_daily(self, start: date, end: date) -> tuple[MarketBar, ...]:
        code = "US.CLmain"
        with self._quote(code, session="ALL") as (moomoo, _, candles):
            rows = candles(start, end, moomoo.KLType.K_DAY)
        bars = _bars(rows, code)
        if any(bar.timestamp.time() != time.min for bar in bars):
            raise DataContractError("OpenD WTI daily rows must carry trade-date labels")
        return bars

    async def read(
        self, instrument: Instrument, closes: tuple[datetime, ...], minute_days: tuple[date, ...],
    ) -> DailyExecutionPrices:
        return await asyncio.to_thread(self._read, instrument, closes, minute_days)

    async def extended_minutes(
        self, instrument: Instrument, day: date,
    ) -> tuple[datetime, tuple[MarketBar, ...]]:
        bars = await asyncio.to_thread(self._minutes, instrument, day, session="ETH")
        return self._clock.now(), bars

    async def overnight_minutes(
        self, instrument: Instrument, day: date,
    ) -> tuple[datetime, tuple[MarketBar, ...]]:
        bars = await asyncio.to_thread(self._minutes, instrument, day, session="ALL")
        return self._clock.now(), bars

    async def adjusted_minutes(
        self, instrument: Instrument, day: date,
    ) -> tuple[datetime, tuple[MarketBar, ...]]:
        bars = await asyncio.to_thread(self._minutes, instrument, day, adjusted=True)
        return self._clock.now(), bars

    def _minutes(
        self, instrument: Instrument, day: date, *,
        session: OpenDHistorySession = "RTH", adjusted: bool = False,
    ) -> tuple[MarketBar, ...]:
        code = f"US.{instrument.symbol}"
        across_midnight = session == "ALL"
        first = day - timedelta(days=1) if across_midnight else day
        with self._quote(
            code, max_pages=3 if across_midnight else 1, session=session, adjusted=adjusted,
        ) as (moomoo, _, candles):
            return _bars(candles(first, day, moomoo.KLType.K_1M), code)

    async def adjusted_daily(
        self, instrument: Instrument, closes: tuple[datetime, ...],
    ) -> tuple[datetime, tuple[MarketBar, ...]]:
        bars = await asyncio.to_thread(self._adjusted_daily, instrument, closes)
        return self._clock.now(), bars

    def _adjusted_daily(
        self, instrument: Instrument, closes: tuple[datetime, ...],
    ) -> tuple[MarketBar, ...]:
        sessions = {close.astimezone(NEW_YORK).date(): close for close in closes}
        code = f"US.{instrument.symbol}"
        with self._quote(code, adjusted=True) as (moomoo, _, candles):
            return _bars(candles(min(sessions), max(sessions), moomoo.KLType.K_DAY), code, sessions)

    async def split_price_path(
        self, instrument: Instrument, closes: tuple[datetime, datetime]
    ) -> DailyExecutionPrices:
        return await asyncio.to_thread(self._split_price_path, instrument, closes)

    def _split_price_path(
        self, instrument: Instrument, closes: tuple[datetime, datetime]
    ) -> DailyExecutionPrices:
        sessions = {value.astimezone(NEW_YORK).date(): value for value in closes}
        start, end = tuple(sessions)
        code = f"US.{instrument.symbol}"
        with self._quote(code) as (moomoo, context, candles):
            dated = self._adjustment_rows(moomoo, context, code)
            splits: dict[date, ReportedShareSplit] = {}
            for day, row in dated:
                if not start < day <= end:
                    continue
                if any(
                    _nonzero_factor(row, f"{prefix}_{part}")
                    for prefix in ("bonus", "transfer", "allot", "add", "spin_off")
                    for part in ("base", "ert")
                ):
                    raise DataContractError("OpenD reports an additional share-basis action")
                split = _reported_split(row, day)
                if split is None:
                    if any(_nonzero_factor(row, f"{prefix}_{part}")
                           for prefix in ("split", "join") for part in ("base", "ert")):
                        raise DataContractError("OpenD split units could not be verified")
                    continue
                if day in splits:
                    raise DataContractError("OpenD returned duplicate split dates")
                splits[day] = split
            raw = [row for day in sessions for row in candles(day, day, moomoo.KLType.K_DAY)]
            bars = _bars(raw, code, sessions)
            return DailyExecutionPrices(
                instrument.instrument_id, self._clock.now(), bars, tuple(sorted(splits)),
                ("RequestHistoryKL", "RequestRehab"), VendorId.MOOMOO.value,
                reported_splits=tuple(splits[day] for day in sorted(splits)),
            )

    def _adjustment_rows(
        self, moomoo: Any, context: Any, code: str,
    ) -> list[tuple[date, dict[str, object]]]:
        self._limiter.wait(MoomooOpenDOperation.ADJUSTMENT_FACTORS)
        try:
            status, factors = context.get_rehab(code)
            if status != moomoo.RET_OK or "ex_div_date" not in factors:
                raise ValueError
            return [
                (date.fromisoformat(row["ex_div_date"]), row)
                for row in factors.to_dict(orient="records")
            ]
        except Exception:
            raise ProviderUnavailableError("OpenD adjustment factors could not be read") from None

    async def order_book(self, instrument: Instrument) -> ReportedOrderBook:
        return await asyncio.to_thread(self._order_book, instrument)

    def _order_book(self, instrument: Instrument) -> ReportedOrderBook:
        self._limiter.wait(MoomooOpenDOperation.ORDER_BOOK)
        code = f"US.{instrument.symbol}"
        with self._quote(code) as (moomoo, context, _):
            try:
                status, _ = context.subscribe(
                    [code], [moomoo.SubType.ORDER_BOOK], subscribe_push=False,
                )
                if status != moomoo.RET_OK:
                    raise ProviderUnavailableError("OpenD order book subscription is unavailable")
                for attempt in range(3):
                    if attempt:
                        sleep(0.35)
                    status, data = context.get_order_book(code, num=DISPLAYED_BOOK_LEVELS)
                    if status == moomoo.RET_OK:
                        break
                else:
                    raise ProviderUnavailableError("OpenD did not return an order book")
                if (
                    not isinstance(data, dict) or data.get("code") != code
                    or data.get("order_book_type") != "NORMAL"
                ):
                    raise ValueError("Invalid order book identity")
                bids, asks = _book_side(data["Bid"], bid=True), _book_side(data["Ask"], bid=False)
                if not bids and not asks:
                    raise ValueError("Empty order book")
            except ProviderUnavailableError:
                raise
            except (InvalidOperation, KeyError, TypeError, ValueError):
                raise DataContractError("OpenD returned an invalid order book") from None
            except Exception:  # noqa: BLE001 - SDK errors may contain private connection details
                raise ProviderUnavailableError("OpenD order book read failed") from None
            return ReportedOrderBook(
                instrument.instrument_id, instrument.currency, self._clock.now(),
                VendorId.MOOMOO, bids, asks,
            )

    @contextmanager
    def _quote(
        self, code: str, *, max_pages: int = 1,
        session: OpenDHistorySession = "RTH", adjusted: bool = False,
    ) -> Iterator[tuple[Any, Any, Callable[[date, date, str], KLineRows]]]:
        try:
            import moomoo
        except ImportError:
            raise ProviderNotConfigured("Moomoo SDK is unavailable") from None
        moomoo.SysConfig.enable_console_log(False)
        try:
            ensure_moomoo_opend_running(self._host, self._port)
            context = moomoo.OpenQuoteContext(host=self._host, port=self._port)
        except Exception:
            raise ProviderUnavailableError("Moomoo OpenD quote connection failed") from None
        def candles(first: date, last: date, interval: str) -> KLineRows:
            self._limiter.wait(MoomooOpenDOperation.HISTORY_KLINE)
            rows: KLineRows = []
            continuation = None
            seen: set[bytes] = set()
            for _ in range(max_pages):
                try:
                    status, frame, continuation = context.request_history_kline(
                        code, start=first.isoformat(), end=last.isoformat(), ktype=interval,
                        autype=moomoo.AuType.QFQ if adjusted else moomoo.AuType.NONE,
                        session=getattr(moomoo.Session, session),
                        extended_time=False, max_count=1000, page_req_key=continuation,
                    )
                    if status != moomoo.RET_OK:
                        break
                    rows.extend(frame.to_dict(orient="records"))
                except Exception:
                    raise ProviderUnavailableError(
                        "OpenD historical prices could not be read"
                    ) from None
                if not continuation:
                    return rows
                if not isinstance(continuation, bytes) or continuation in seen:
                    break
                seen.add(continuation)
            raise ProviderUnavailableError("OpenD did not return the complete requested prices")

        try:
            yield moomoo, context, candles
        finally:
            context.close()

    def _read(
        self, instrument: Instrument, closes: tuple[datetime, ...], minute_days: tuple[date, ...],
    ) -> DailyExecutionPrices:
        sessions = {value.astimezone(NEW_YORK).date(): value for value in closes}
        start, end = min(sessions), max(sessions)
        if (end - start).days > 366:
            raise DataContractError("The OpenD execution-price window exceeds one year")
        code = f"US.{instrument.symbol}"
        with self._quote(code) as (moomoo, context, candles):
            daily = _bars(candles(start, end, moomoo.KLType.K_DAY), code, sessions)
            if tuple(bar.timestamp for bar in daily) != closes:
                raise DataContractError("OpenD daily bars do not cover every expected session")
            dated = [
                (day, row) for day, row in self._adjustment_rows(moomoo, context, code)
                if start <= day <= end
            ]
            events = tuple(sorted({day for day, _ in dated}))
            candidates: dict[date, set[ReportedShareSplit]] = {}
            for day, row in dated:
                if (split := _reported_split(row, day)) is not None:
                    candidates.setdefault(day, set()).add(split)
            splits = tuple(
                next(iter(candidates[day]))
                for day in events if len(candidates.get(day, ())) == 1
            )
            dividends = _reported_cash_dividends(dated)
            cash_only_dates: tuple[date, ...] = ()
            if len(dated) == len(dividends) and all(_cash_only_action(row) for _, row in dated):
                cash_only_dates = tuple(dividend.ex_date for dividend in dividends)
            minutes: list[MarketBar] = []
            if not events or cash_only_dates:
                for day in minute_days:
                    try:
                        minutes.extend(_bars(candles(day, day, moomoo.KLType.K_1M), code))
                    except (DataContractError, ProviderUnavailableError):
                        continue  # The validated daily bar remains available.
            return DailyExecutionPrices(
                instrument.instrument_id, self._clock.now(), daily, events,
                ("RequestHistoryKL", "RequestRehab"), VendorId.MOOMOO.value, tuple(minutes), splits,
                dividends, cash_only_dates,
            )

    async def turnover(
        self, instrument: Instrument, sessions: tuple[MarketSession, ...],
    ) -> ReportedDailyTurnover:
        return await asyncio.to_thread(self._turnover, instrument, sessions)

    def _turnover(
        self, instrument: Instrument, sessions: tuple[MarketSession, ...],
    ) -> ReportedDailyTurnover:
        if (
            instrument.market is not Market.US or instrument.currency != "USD"
            or len(sessions) != LIQUIDITY_SESSIONS
        ):
            raise DataContractError("OpenD turnover requires 20 sessions of a USD US Instrument")
        code = f"US.{instrument.symbol}"
        with self._quote(code, max_pages=9) as (moomoo, _, candles):
            rows = candles(sessions[0].session_date, sessions[-1].session_date, moomoo.KLType.K_1M)
        return ReportedDailyTurnover(
            instrument.instrument_id, instrument.currency, self._clock.now(),
            VendorId.MOOMOO, _regular_turnover(rows, code, sessions),
        )
