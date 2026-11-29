"""HTTP and run-envelope handling for the bounded Apify clients."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Literal

from application.ports.http_transport import HttpRequest, HttpResponse, HttpTransport
from domain.common.errors import DataContractError, ProviderRateLimitError, ProviderUnavailableError

TERMINAL_RUN_STATUSES = frozenset({"SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"})


async def apify_request(
    transport: HttpTransport,
    api_token: str,
    timeout_seconds: float,
    method: Literal["GET", "POST"],
    path: str,
    *,
    operation: str,
    params: Mapping[str, str] | None = None,
    body: bytes | None = None,
) -> HttpResponse:
    response = await transport.send(
        HttpRequest(
            method=method,
            url=f"https://api.apify.com/v2/{path}",
            params=params or {},
            headers={
                "Accept": "application/json",
                "Authorization": f"Bearer {api_token}",
                "Content-Type": "application/json",
            },
            body=body,
            timeout_seconds=min(30.0, timeout_seconds),
        )
    )
    if response.status_code == 429:
        raise ProviderRateLimitError(f"Apify {operation} rate limited")
    if not 200 <= response.status_code < 300:
        raise ProviderUnavailableError(f"Apify {operation} HTTP failure")
    return response


def apify_run_data(response: HttpResponse, *, operation: str) -> Mapping[str, object]:
    try:
        value = json.loads(response.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise DataContractError(f"Apify {operation} response is not valid JSON") from None
    if not isinstance(value, Mapping):
        raise DataContractError(f"Apify {operation} response must be an object")
    data = value.get("data")
    if not isinstance(data, Mapping):
        raise DataContractError(f"Apify {operation} response is missing data")
    return data
