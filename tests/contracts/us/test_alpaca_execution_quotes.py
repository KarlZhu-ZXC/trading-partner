from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest

from application.ports.http_transport import HttpRequest
from domain.common.errors import DataContractError
from domain.execution.models import BrokerExecutionTime
from domain.portfolio.enums import AccountTransactionSide
from infrastructure.providers.common.httpx_transport import HttpxTransport
from infrastructure.providers.us.alpaca_execution_quotes import AlpacaExecutionQuotes


@pytest.mark.asyncio
async def test_sip_reads_the_complete_window_without_collapsing_nanosecond_quotes():
    first = b"""{"next_page_token":"page-2","quotes":{"SPY":[
      {"t":"2026-11-05T15:00:00.123454999Z","bp":100,"ap":100.01,"bs":50,"as":40,"c":["R"]},
      {"t":"2026-11-05T15:00:00.123456001Z","bp":100,"ap":100.03,"bs":50,"as":40,"c":["R"]}
    ]}}"""
    last = b"""{"currency":"USD","next_page_token":null,"quotes":{"SPY":[
      {"t":"2026-11-05T15:00:00.123456002Z","bp":100,"ap":100.02,"bs":50,"as":40,"c":["R"]}
    ]}}"""
    pages = iter([first, last, first, first])
    requests = []

    def send(request):
        requests.append(request)
        assert request.method == "GET"
        assert request.url.scheme == "https" and request.url.host == "data.alpaca.markets"
        assert request.url.path == "/v2/stocks/quotes"
        assert request.url.params["symbols"] == "SPY" and request.url.params["feed"] == "sip"
        assert request.headers["APCA-API-SECRET-KEY"] == "synthetic-key"
        return httpx.Response(200, content=next(pages))

    timestamp = BrokerExecutionTime(datetime(2026, 11, 5, 15, microsecond=123456, tzinfo=UTC), 6)
    async with httpx.AsyncClient(transport=httpx.MockTransport(send)) as client:
        transport = HttpxTransport(max_response_bytes=20_000_000, client=client)
        adapter = AlpacaExecutionQuotes(transport, "synthetic-id", "synthetic-key", 5)
        result = await adapter.read("SPY", timestamp, AccountTransactionSide.BUY)
        assert [request.url.params.get("page_token") for request in requests] == [None, "page-2"]
        with pytest.raises(DataContractError, match="could not be verified"):
            await adapter.read("SPY", timestamp, AccountTransactionSide.BUY)
        insecure = HttpRequest(
            "GET", "http://data.alpaca.markets/v2/stocks/quotes", {},
            {"APCA-API-SECRET-KEY": "synthetic-key"}, None, 5,
        )
        with pytest.raises(DataContractError, match="header is not on the allowlist"):
            await transport.send(insecure)
        assert "synthetic-key" not in repr(insecure)

    assert (result.low, result.high) == (Decimal("100.01"), Decimal("100.03"))
    assert result.updates == 2
    assert result.opening_quote_at == "2026-11-05T15:00:00.123454999Z"
