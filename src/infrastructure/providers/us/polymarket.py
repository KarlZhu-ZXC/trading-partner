"""Polymarket public event search and dated first-outcome price history."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Final

from application.dto.provider_routing import ProviderResultMeta, ProviderSuccess
from application.ports.clock import Clock
from application.ports.http_transport import HttpRequest, HttpTransport
from domain.common.enums import (
    CacheDisposition,
    DataCategory,
    Freshness,
    Market,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import (
    DataContractError,
    NoMarketData,
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderUnavailableError,
)
from domain.common.time import require_aware_datetime
from domain.us_context.models import USPredictionMarket, USPredictionMarketContext
from infrastructure.system.clock import SystemClock

_GAMMA: Final = "https://gamma-api.polymarket.com"
_HISTORY: Final = "https://data-api.polymarket.com/v2/prices-history"
_EVENT: Final = re.compile(
    r"https://(?:www\.)?polymarket\.com/(?:[a-z]{2}/)?event/([a-zA-Z0-9_-]+)(?:/([a-zA-Z0-9_-]+))?/?(?:[?#].*)?"
)


def _decimal(value: object) -> Decimal | None:
    if value is None or value == "":
        return None
    if type(value) is Decimal:
        return value if value.is_finite() else None
    if type(value) is int:
        return Decimal(value)
    if isinstance(value, str):
        try:
            parsed = Decimal(value)
        except InvalidOperation:
            return None
        return parsed if parsed.is_finite() else None
    return None


def _list(value: object) -> list[object]:
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value, parse_float=Decimal, parse_int=int)
        except ValueError:
            return []
        return parsed if isinstance(parsed, list) else []
    return []


class PolymarketPredictionAdapter:
    def __init__(
        self,
        transport: HttpTransport,
        *,
        clock: Clock | None = None,
        enabled: bool = True,
        timeout_seconds: float = 10.0,
        current_window_seconds: int = 300,
    ) -> None:
        self._transport = transport
        self._clock = clock or SystemClock()
        self._enabled = bool(enabled)
        self._timeout = float(timeout_seconds)
        self._current_window = current_window_seconds

    @property
    def vendor_id(self) -> VendorId:
        return VendorId.POLYMARKET

    @property
    def provider_name(self) -> str:
        return self.vendor_id.value

    def supports(self, market: Market, category: DataCategory) -> bool:
        return market is Market.US and category is DataCategory.PREDICTION_MARKET

    def is_configured(self) -> bool:
        return self._enabled

    async def get_prediction_market_context(
        self,
        *,
        topic: str,
        limit: int,
        as_of: datetime,
        include_closed: bool = False,
        history_market_id: str | None = None,
        history_end: datetime | None = None,
    ) -> ProviderSuccess[USPredictionMarketContext]:
        require_aware_datetime(as_of, field_name="as_of")
        if not self.is_configured():
            raise ProviderNotConfigured("Polymarket adapter is disabled")
        now = self._clock.now()
        if as_of > now:
            raise DataContractError("as_of must not be in the future", details={"field": "as_of"})
        if (now - as_of).total_seconds() > self._current_window:
            raise NoMarketData(
                "The event listing requires a current as_of. Use history_end for archived prices",
                details={"vendor": self.vendor_id.value, "rule": "current_only"},
            )
        if history_end is not None:
            require_aware_datetime(history_end, field_name="history_end")
            if history_end > as_of or not history_market_id:
                raise DataContractError("history_end must be bounded by the query time")
        events: object
        match = _EVENT.fullmatch(topic)
        if exact := re.fullmatch(r"market:([0-9]{1,30})", topic):
            found = await self._json(_GAMMA + "/markets", {"id": exact[1]})
            if not isinstance(found, list):
                raise DataContractError("Invalid market listing")
            events = [
                {
                    "markets": [
                        row
                        for row in found
                        if isinstance(row, Mapping) and str(row.get("id")) == exact[1]
                    ]
                }
            ]
        elif match:
            events = await self._json(_GAMMA + "/events", {"slug": match[1]})
        else:
            if "://" in topic:
                raise DataContractError("only Polymarket event URLs are supported")
            params = {"q": topic, "limit_per_type": "10"}
            if include_closed:
                params["keep_closed_markets"] = "1"
            payload = await self._json(_GAMMA + "/public-search", params)
            events = payload.get("events", []) if isinstance(payload, Mapping) else None
        if not isinstance(events, list):
            raise DataContractError("Polymarket payload has invalid shape")
        target = match[2] if match else None
        markets: dict[str, USPredictionMarket] = {}
        for event in events:
            if not isinstance(event, Mapping) or not isinstance(event.get("markets"), list):
                continue
            slug = event.get("slug")
            if match and slug != match[1]:
                continue
            for row in event["markets"]:
                if not isinstance(row, Mapping):
                    continue
                if target and row.get("slug") != target:
                    continue
                if history_market_id and str(row.get("id")) != history_market_id:
                    continue
                market = self._market(row, event_slug=slug, now=now, include_closed=include_closed)
                if market is None or market.market_id in markets:
                    continue
                contract = row.get("slug")
                if (market.url and isinstance(contract, str) and contract != slug
                        and re.fullmatch(r"[a-zA-Z0-9_-]+", contract)
                        and len(market.url) + 1 + len(contract) <= 256):
                    market = replace(market, url=f"{market.url}/{contract}")
                if history_market_id:
                    closed = market.closed_at or (market.resolution_at if market.closed else None)
                    end = min(as_of, history_end or as_of, closed or as_of)
                    points = await self._history(row, end, now)
                    market = replace(market, history=points)
                markets[market.market_id] = market
        ordered = tuple(
            sorted(markets.values(), key=lambda item: item.volume or Decimal(0), reverse=True)[
                :limit
            ]
        )
        fetched_at = self._clock.now()
        context = USPredictionMarketContext(topic, as_of, ordered, False, ())
        meta = ProviderResultMeta(
            self.vendor_id,
            DataCategory.PREDICTION_MARKET,
            SourceRole.SUPPLEMENTAL,
            as_of,
            fetched_at,
            Freshness.FRESH,
            TradingSession.UNKNOWN,
            None,
            CacheDisposition.MISS,
            None,
            None,
            (),
        )
        return ProviderSuccess(context, meta)

    async def _json(self, url: str, params: dict[str, str]) -> object:
        response = await self._transport.send(
            HttpRequest(
                method="GET",
                url=url,
                params=params,
                headers={"Accept": "application/json"},
                body=None,
                timeout_seconds=self._timeout,
            )
        )
        if response.status_code == 429:
            raise ProviderRateLimitError("Polymarket rate limited")
        if response.status_code < 200 or response.status_code >= 300:
            raise ProviderUnavailableError("Polymarket HTTP failure")
        try:
            return json.loads(response.body.decode("utf-8"), parse_float=Decimal, parse_int=int)
        except (UnicodeDecodeError, ValueError, TypeError):
            raise DataContractError("Polymarket response is not valid JSON") from None

    async def _history(
        self, row: Mapping[str, object], end: datetime, now: datetime
    ) -> tuple[tuple[datetime, Decimal, int], ...]:
        tokens = _list(row.get("clobTokenIds"))
        if (
            not tokens
            or not isinstance(tokens[0], str)
            or not re.fullmatch(r"[0-9]{1,80}", tokens[0])
        ):
            return ()
        start = end - timedelta(days=7)
        # The 30-minute archive guarantees 90 days, the three-hour tier is permanent.
        bucket = 3600 if start >= now - timedelta(days=90) else 10800
        start_ts = int(start.timestamp())
        end_ts = int(end.timestamp())
        data = await self._json(
            _HISTORY,
            {
                "token_id": tokens[0],
                "start": str(start_ts),
                "end": str(end_ts),
                "bucket_seconds": str(bucket),
                "limit": "200",
            },
        )
        if not isinstance(data, Mapping) or not isinstance(data.get("data"), list):
            raise DataContractError("Invalid prediction history")
        points: dict[datetime, tuple[Decimal, int]] = {}
        for point in data["data"]:
            if not isinstance(point, Mapping):
                continue
            # Resolution 0 is the payout inserted by the API, even for a bounded
            # request. Never interpret settlement as a pre-event price movement.
            resolution = point.get("resolution_seconds")
            if type(resolution) is not int or resolution <= 0:
                continue
            ts, price = point.get("timestamp"), _decimal(point.get("price"))
            if (
                type(ts) is int
                and start_ts <= ts <= end_ts
                and price is not None
                and 0 <= price <= 1
            ):
                points[datetime.fromtimestamp(ts, UTC)] = (price, resolution)
        return tuple((at, *points[at]) for at in sorted(points))

    @staticmethod
    def _market(
        row: Mapping[str, object], *, event_slug: object, now: datetime, include_closed: bool
    ) -> USPredictionMarket | None:
        closed = row.get("closed") is True
        if closed and not include_closed:
            return None
        question = row.get("question")
        market_id = row.get("id") or row.get("conditionId")
        if not isinstance(question, str) or not question.strip() or market_id is None:
            return None
        resolution_at: datetime | None = None
        raw_end = row.get("endDate")
        if isinstance(raw_end, str) and raw_end:
            try:
                resolution_at = datetime.fromisoformat(raw_end.replace("Z", "+00:00"))
            except ValueError:
                return None
            if resolution_at.tzinfo is None or (resolution_at <= now and not include_closed):
                return None
        closed_at = None
        if closed and isinstance(raw_closed := row.get("closedTime"), str):
            try:
                parsed = datetime.fromisoformat(raw_closed)
                if parsed.tzinfo is not None and parsed <= now:
                    closed_at = parsed
            except ValueError:
                pass
        labels = _list(row.get("outcomes"))
        prices = _list(row.get("outcomePrices"))
        if len(labels) != len(prices) or not labels:
            return None
        outcomes: list[tuple[str, Decimal]] = []
        for label, raw_probability in zip(labels, prices, strict=True):
            probability = _decimal(raw_probability)
            if not isinstance(label, str) or probability is None or not 0 <= probability <= 1:
                return None
            outcomes.append((label[:128], probability))
        slug = (
            event_slug
            if isinstance(event_slug, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", event_slug)
            else None
        )
        url = f"https://polymarket.com/event/{slug}" if slug else None
        updated = None
        if isinstance(raw := row.get("updatedAt"), str):
            try:
                stamp = datetime.fromisoformat(raw)
                if stamp.tzinfo and stamp <= now:
                    updated = stamp
            except ValueError:
                pass
        bid, ask = _decimal(row.get("bestBid")), _decimal(row.get("bestAsk"))
        if bid is None or ask is None or not 0 <= bid <= ask <= 1:
            bid = ask = None
        liquidity = _decimal(row.get("liquidityNum", row.get("liquidity")))
        return USPredictionMarket(
            best_bid=bid,
            best_ask=ask,
            updated_at=updated,
            liquidity=liquidity if liquidity is not None and liquidity >= 0 else None,
            market_id=str(market_id)[:256],
            question=question.strip()[:500],
            outcomes=tuple(outcomes),
            volume=_decimal(row.get("volumeNum", row.get("volume"))),
            resolution_at=resolution_at,
            closed=closed,
            closed_at=closed_at,
            weekly_change=_decimal(row.get("oneWeekPriceChange")),
            url=url[:2_000] if url else None,
        )
