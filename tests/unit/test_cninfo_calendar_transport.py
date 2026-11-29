"""Only the two verified public CNINFO reservation POST paths are allowed."""

from __future__ import annotations

import httpx
import pytest

from application.ports.http_transport import HttpRequest
from domain.common.errors import DataContractError
from infrastructure.providers.a_share.cninfo_calendar import PERIODS_URL, RESERVATIONS_URL
from infrastructure.providers.common.httpx_transport import HttpxTransport


def _request(url: str, method: str = "POST") -> HttpRequest:
    return HttpRequest(
        method=method,
        url=url,
        params={},
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        body=b"rows=4" if method == "POST" else None,
        timeout_seconds=1,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [PERIODS_URL, RESERVATIONS_URL])
async def test_exact_calendar_posts_allowed(url) -> None:
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        transport = HttpxTransport(client=client, max_response_bytes=10_000)
        response = await transport.send(_request(url))
        assert response.status_code == 200
        assert len(calls) == 1 and calls[0].method == "POST"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url,method",
    [
        (PERIODS_URL, "GET"),
        (RESERVATIONS_URL, "GET"),
        (PERIODS_URL + "/extra", "POST"),
        (RESERVATIONS_URL + "/", "POST"),
        ("https://www.cninfo.com.cn/new/information/other", "POST"),
        ("https://webapi.cninfo.com.cn/api/stock/p_stock2237", "POST"),
        ("https://cninfo.com.cn/new/information/getSelectData", "POST"),
    ],
)
async def test_calendar_allowlist_does_not_expand_to_other_routes_or_methods(url, method) -> None:
    def handler(request):
        raise AssertionError("unapproved route must not access network")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        transport = HttpxTransport(client=client, max_response_bytes=10_000)
        with pytest.raises(DataContractError):
            await transport.send(_request(url, method))
