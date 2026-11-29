"""Bounded, read-only SIP quote window around a broker-reported execution time."""

import json
import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from application.ports.http_transport import HttpRequest, HttpTransport
from domain.common.errors import DataContractError, ProviderUnavailableError
from domain.execution.models import BrokerExecutionTime, ExecutionQuoteRange
from domain.portfolio.enums import AccountTransactionSide

_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_STAMP = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z")
_LOOKBACK = timedelta(seconds=2)


def _nanos(value: datetime) -> int:
    delta = value - _EPOCH
    return ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds) * 1000


def _quote_time(value: str) -> int:
    stamp = _STAMP.fullmatch(value)
    if stamp is None:
        raise ValueError("Invalid SIP timestamp")
    whole = datetime.fromisoformat(stamp[1] + "+00:00")
    return _nanos(whole) + int((stamp[2] or "").ljust(9, "0"))


def _price(row: dict[str, object], side: AccountTransactionSide) -> Decimal:
    bid, ask = (Decimal(str(row[key])) for key in ("bp", "ap"))
    sizes = (row.get("bs"), row.get("as"))
    if (
        not bid.is_finite() or not ask.is_finite() or not 0 < bid <= ask
        or row.get("c") not in (["R"], ["R", "R"])
        or not all(type(size) is int and size > 0 for size in sizes)
    ):
        raise DataContractError("SIP quote conditions do not support a price comparison")
    return ask if side is AccountTransactionSide.BUY else bid


class AlpacaExecutionQuotes:
    def __init__(
        self, transport: HttpTransport, key_id: str, secret: str, timeout: float,
    ) -> None:
        self._transport, self._timeout = transport, timeout
        self._headers = {"APCA-API-KEY-ID": key_id, "APCA-API-SECRET-KEY": secret}

    async def read(
        self, symbol: str, execution: BrokerExecutionTime, side: AccountTransactionSide,
    ) -> ExecutionQuoteRange:
        if not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,15}", symbol):
            raise DataContractError("The SIP Instrument symbol is unavailable")
        if not 0 <= execution.fractional_digits <= 6:
            raise DataContractError("The broker timestamp precision is unavailable")
        unit = timedelta(microseconds=10 ** (6 - execution.fractional_digits))
        at = execution.executed_at.astimezone(UTC)
        start, end = at - unit, at + unit
        lower, upper = _nanos(start), _nanos(end)
        request_start = start - _LOOKBACK
        params = {
            "symbols": symbol, "feed": "sip", "currency": "USD", "asof": "-",
            "sort": "asc", "limit": "10000",
            "start": request_start.isoformat(), "end": end.isoformat(),
        }
        opening: list[dict[str, object]] = []
        updates: list[dict[str, object]] = []
        prior = _nanos(request_start)
        tokens: set[str] = set()
        for _ in range(3):
            response = await self._transport.send(HttpRequest(
                "GET", "https://data.alpaca.markets/v2/stocks/quotes",
                dict(params), self._headers, None, self._timeout,
            ))
            if response.status_code != 200:
                raise ProviderUnavailableError("Alpaca historical SIP quotes are unavailable")
            try:
                body = json.loads(response.body, parse_float=Decimal)
                quotes = body["quotes"]
                if (
                    not isinstance(quotes, dict) or quotes.keys() - {symbol}
                    or body.get("currency", "USD") != "USD"
                ):
                    raise ValueError("SIP quote scope mismatch")
                rows = quotes.get(symbol, [])
                if not isinstance(rows, list) or len(rows) > 10000:
                    raise ValueError("Invalid SIP page")
                for row in rows:
                    moment = _quote_time(row["t"])
                    if not prior <= moment <= upper:
                        raise ValueError("SIP quote is outside the ordered window")
                    if moment < lower:
                        if moment != prior:
                            opening.clear()
                        opening.append(row)
                    else:
                        updates.append(row)
                    prior = moment
                token = body["next_page_token"]
                if token is None:
                    break
                if not isinstance(token, str) or not token or token in tokens:
                    raise ValueError("Invalid SIP continuation")
                tokens.add(token)
                params["page_token"] = token
            except (ValueError, KeyError, TypeError) as exc:
                raise DataContractError("Alpaca SIP quote page could not be verified") from exc
        else:
            raise DataContractError("Alpaca SIP quote window exceeds the page limit")
        if not opening:
            raise DataContractError("No recent SIP quote precedes the comparison window")
        try:
            prices = [_price(row, side) for row in (*opening, *updates)]
        except (ArithmeticError, KeyError, TypeError, ValueError) as exc:
            raise DataContractError("Alpaca SIP quote price is unavailable") from exc
        timestamp = opening[-1]["t"]
        assert isinstance(timestamp, str)  # Previously validated by _quote_time.
        return ExecutionQuoteRange(start, end, timestamp, len(updates),
                                   min(prices), max(prices))
