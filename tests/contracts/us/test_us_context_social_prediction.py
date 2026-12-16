"""Lean Phase 1H social and prediction-provider contracts."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest

from application.ports.http_transport import HttpRequest, HttpResponse
from conftest import FixedClock
from domain.common.enums import AssetType, Freshness, Market
from domain.common.errors import NoMarketData
from domain.instruments.models import Instrument
from domain.us_context.enums import (
    USSentimentDirection,
    USSentimentLabelOrigin,
)
from infrastructure.providers.us.moomoo_sentiment import MoomooSentimentAdapter
from infrastructure.providers.us.polymarket import PolymarketPredictionAdapter

UTC = ZoneInfo("UTC")
NOW = datetime(2026, 7, 18, 12, tzinfo=UTC)


def _instrument() -> Instrument:
    return Instrument(
        instrument_id="equity:US:NVDA",
        symbol="NVDA",
        name="NVIDIA",
        market=Market.US,
        exchange="NASDAQ",
        currency="USD",
        timezone="America/New_York",
        asset_type=AssetType.EQUITY,
    )


class PayloadTransport:
    def __init__(self, payload: bytes, content_type: str) -> None:
        self.payload = payload
        self.content_type = content_type
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        return HttpResponse(200, {"content-type": self.content_type}, self.payload)


class SequenceTransport:
    def __init__(self, responses: list[HttpResponse]) -> None:
        self.responses = responses
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        return self.responses.pop(0)


@pytest.mark.asyncio
async def test_moomoo_feed_is_exact_filtered_deterministic_and_cached() -> None:
    recent = int((NOW - timedelta(minutes=15)).timestamp())
    newer = int((NOW - timedelta(minutes=10)).timestamp())
    payload = {
        "code": 0,
        "data": [
            {
                "id": "bull-old",
                "title": '<nnstock stockcode="NVDA" stocksymbol="NVDA.US">NVDA</nnstock>',
                "desc": "Strong demand supports a breakout with more upside ahead.",
                "publish_time": str(recent),
                "url": "https://example.test/bull-old",
            },
            {
                "id": "bull-new",
                "title": '<nnstock stockcode="NVDA" stocksymbol="NVDA.US">NVDA</nnstock>',
                "desc": "Strong demand supports a breakout with more upside ahead.",
                "publish_time": str(newer),
                "url": "https://example.test/bull-new",
            },
            {
                "id": "bear",
                "title": '<nnstock stockcode="NVDA" stocksymbol="NVDA.US">NVDA</nnstock>',
                "desc": "估值高估且需求疲软，我选择减仓并防范下跌风险。",
                "publish_time": str(recent),
            },
            {
                "id": "ticker-only",
                "title": '<nnstock stockcode="NVDA" stocksymbol="NVDA.US">$NVDA</nnstock>',
                "desc": "",
                "publish_time": str(recent),
            },
            {
                "id": "irrelevant",
                "title": '<nnstock stockcode="INTC" stocksymbol="INTC.US">INTC</nnstock>',
                "desc": "Bullish earnings beat and strong demand support a breakout.",
                "publish_time": str(recent),
            },
        ],
    }
    transport = PayloadTransport(json.dumps(payload).encode(), "application/json")
    adapter = MoomooSentimentAdapter(transport, clock=FixedClock(NOW))

    first = await adapter.get_sentiment_samples(
        _instrument(), start=None, end=None, limit=20, as_of=NOW
    )
    second = await adapter.get_sentiment_samples(
        _instrument(), start=None, end=None, limit=20, as_of=NOW
    )

    assert first.value == second.value
    assert len(first.value) == 2
    assert [sample.direction for sample in first.value] == [
        USSentimentDirection.BULLISH,
        USSentimentDirection.BEARISH,
    ]
    assert all(
        sample.label_origin is USSentimentLabelOrigin.DETERMINISTIC_INFERENCE
        and sample.classifier_version == "moomoo_rules_v1"
        and sample.likes is None
        and sample.comments is None
        for sample in first.value
    )
    assert first.value[0].url == "https://example.test/bull-new"
    assert second.meta.freshness is Freshness.FRESH
    assert "MOOMOO_SENTIMENT_DETERMINISTIC_RULES" in first.meta.warnings
    assert len(transport.requests) == 1
    assert transport.requests[0].url.endswith("/stock_feed")
    assert transport.requests[0].params == {"keyword": "NVDA", "size": "30"}


@pytest.mark.asyncio
async def test_polymarket_is_current_only_and_filters_closed_markets() -> None:
    payload = {
        "events": [
            {
                "slug": "fed-cut",
                "markets": [
                    {
                        "id": "open",
                        "question": "Will the Fed cut rates?",
                        "closed": False,
                        "endDate": "2026-09-01T00:00:00Z",
                        "outcomes": '["Yes", "No"]',
                        "outcomePrices": '["0.65", "0.35"]',
                        "volumeNum": "1000000",
                    },
                    {
                        "id": "closed",
                        "question": "Old market",
                        "closed": True,
                        "outcomes": '["Yes", "No"]',
                        "outcomePrices": '["1", "0"]',
                    },
                ],
            }
        ]
    }
    transport = PayloadTransport(json.dumps(payload).encode(), "application/json")
    adapter = PolymarketPredictionAdapter(transport, clock=FixedClock(NOW))
    success = await adapter.get_prediction_market_context(topic="Fed cut", limit=6, as_of=NOW)
    assert [item.market_id for item in success.value.markets] == ["open"]
    assert success.value.markets[0].outcomes[0][1] == Decimal("0.65")

    with pytest.raises(NoMarketData):
        await adapter.get_prediction_market_context(
            topic="Fed cut", limit=6, as_of=NOW - timedelta(hours=1)
        )
    assert len(transport.requests) == 1


@pytest.mark.asyncio
async def test_closed_market_history_uses_first_outcome_and_stops_at_requested_cutoff() -> None:
    cutoff = NOW - timedelta(days=20)
    stamp = int(cutoff.timestamp())
    market = {
        "id": "17",
        "question": "Rate cut?",
        "closed": True,
        "outcomes": ["No", "Yes"],
        "outcomePrices": ["1", "0"],
        "clobTokenIds": '["987", "654"]',
    }
    series = [
        {"timestamp": stamp, "price": "0.64", "resolution_seconds": 3600},
        {"timestamp": stamp - 3600, "price": "0.4", "resolution_seconds": 3600},
        {"timestamp": stamp + 3600, "price": "1", "resolution_seconds": 3600},
        {"timestamp": stamp - 7200, "price": "-1", "resolution_seconds": 3600},
        {"timestamp": stamp, "price": "1", "resolution_seconds": 0},
    ]
    transport = SequenceTransport(
        [
            HttpResponse(200, {}, json.dumps([{"slug": "rate-cut", "markets": [market]}]).encode()),
            HttpResponse(200, {}, json.dumps({"data": series}).encode()),
        ]
    )
    result = await PolymarketPredictionAdapter(
        transport, clock=FixedClock(NOW)
    ).get_prediction_market_context(
        topic="https://polymarket.com/event/rate-cut?utm_source=test",
        limit=1,
        as_of=NOW,
        include_closed=True,
        history_market_id="17",
        history_end=cutoff,
    )
    listing, history = transport.requests
    assert listing.params == {"slug": "rate-cut"}
    assert history.url == "https://data-api.polymarket.com/v2/prices-history"
    assert history.params["token_id"] == "987"
    assert history.params["end"] == str(stamp)
    row = result.value.markets[0]
    assert row.closed
    assert row.history == (
        (cutoff - timedelta(hours=1), Decimal("0.4"), 3600),
        (cutoff, Decimal("0.64"), 3600),
    )


@pytest.mark.asyncio
async def test_exact_prediction_contract_precedes_volume_ranking() -> None:
    rows = [
        {"id": str(i), "slug": f"outcome-{i}", "question": "Event?",
         "outcomes": ["Yes", "No"], "outcomePrices": ["0.7", "0.3"], "volumeNum": i}
        for i in range(1, 23)
    ]
    payload = json.dumps([{"slug": "sample", "markets": rows}]).encode()
    adapter = PolymarketPredictionAdapter(
        PayloadTransport(payload, "application/json"), clock=FixedClock(NOW)
    )
    result = await adapter.get_prediction_market_context(
        topic="https://polymarket.com/event/sample/outcome-1", as_of=NOW, limit=20
    )
    assert [m.market_id for m in result.value.markets] == ["1"]
    rows[0].update(updatedAt=NOW.isoformat(), bestBid="0.65", bestAsk="0.72")
    transport = PayloadTransport(json.dumps(rows).encode(), "application/json")
    adapter = PolymarketPredictionAdapter(transport, clock=FixedClock(NOW))
    result = await adapter.get_prediction_market_context(topic="market:1", as_of=NOW, limit=1)
    market, = result.value.markets
    assert market.market_id == "1" and market.updated_at == NOW
    assert market.best_bid == Decimal("0.65") and market.best_ask == Decimal("0.72")
    assert transport.requests[0].params == {"id": "1"}
