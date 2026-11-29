"""DeepSeek V4 Flash structured adapter retained as a selectable fallback."""

from __future__ import annotations

import json

import httpx
from pydantic import ValidationError

from application.ports.monitor_judgment_provider import (
    MonitorJudgmentRequest,
    MonitorJudgmentResponse,
)
from domain.common.errors import (
    DataContractError,
    ProviderAuthenticationError,
    ProviderRateLimitError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from infrastructure.providers.llm.monitor_judgment_output import (
    MONITOR_STRUCTURE_REPAIR_PROMPT,
    MONITOR_SYSTEM_PROMPT,
    StrictMonitorJudgmentOutput,
)


class DeepSeekMonitorJudgmentProvider:
    provider_name = "deepseek"

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        model: str,
        reasoning_effort: str,
        timeout_seconds: float,
        max_output_tokens: int,
        proxy_url: str | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self.model = model
        self.reasoning_effort = reasoning_effort
        self._api_key = api_key
        self._max_output_tokens = max_output_tokens
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            timeout=timeout_seconds,
            proxy=proxy_url,
            follow_redirects=False,
        )

    async def judge(self, request: MonitorJudgmentRequest) -> MonitorJudgmentResponse:
        request_messages = [
            {"role": "system", "content": MONITOR_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": json.dumps(
                    {
                        "playbook": request.playbook,
                        "confirmed_state": json.loads(request.confirmed_state_json),
                        "features": json.loads(request.feature_snapshot_json),
                        "allowed_feature_ids": request.allowed_feature_ids,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                ),
            },
        ]
        request_payload = {
            "model": self.model,
            "messages": request_messages,
            "thinking": {"type": "enabled"},
            "reasoning_effort": self.reasoning_effort,
            "response_format": {"type": "json_object"},
            "max_tokens": self._max_output_tokens,
        }
        effective_effort = self.reasoning_effort
        payload: dict[str, object] = {}
        result: StrictMonitorJudgmentOutput | None = None
        validation_error: Exception | None = None
        for attempt in range(2):
            candidate = request_payload
            if attempt == 1:
                if effective_effort == "max":
                    effective_effort = "high"
                candidate = {
                    **request_payload,
                    "messages": [
                        *request_messages,
                        {"role": "user", "content": MONITOR_STRUCTURE_REPAIR_PROMPT},
                    ],
                    "reasoning_effort": effective_effort,
                }
            payload = await self._post(candidate, retry=attempt == 1)
            content = _content(payload)
            try:
                result = StrictMonitorJudgmentOutput.model_validate_json(content)
                break
            except (KeyError, IndexError, TypeError, ValueError, ValidationError) as exc:
                validation_error = exc
        if result is None:
            raise DataContractError(
                "DeepSeek returned an invalid Monitor judgment"
            ) from validation_error
        if result.quantity_max < result.quantity_min:
            raise DataContractError("DeepSeek returned inverted quantity bounds")
        return MonitorJudgmentResponse(
            **result.model_dump(), reasoning_effort_used=effective_effort
        )

    async def _post(self, payload: dict[str, object], *, retry: bool) -> dict[str, object]:
        label = "retry" if retry else "request"
        try:
            response = await self._client.post(
                "/chat/completions",
                headers={"Authorization": f"Bearer {self._api_key}"},
                json=payload,
            )
        except httpx.TimeoutException as exc:
            raise ProviderTimeoutError(f"DeepSeek Monitor judgment {label} timed out") from exc
        except httpx.HTTPError as exc:
            raise ProviderUnavailableError(
                f"DeepSeek Monitor judgment {label} transport failed"
            ) from exc
        if response.status_code in {401, 403}:
            raise ProviderAuthenticationError("DeepSeek Monitor judgment authentication failed")
        if response.status_code == 429:
            raise ProviderRateLimitError("DeepSeek Monitor judgment was rate limited")
        if response.status_code >= 400:
            raise ProviderUnavailableError(
                f"DeepSeek Monitor judgment {label} failed",
                details={"status_code": response.status_code},
            )
        try:
            value = response.json()
            if not isinstance(value, dict):
                raise TypeError("response must be an object")
            return value
        except (TypeError, ValueError) as exc:
            raise DataContractError("DeepSeek returned a non-JSON response") from exc

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()


class BailianChatMonitorJudgmentProvider(DeepSeekMonitorJudgmentProvider):
    """Bailian Chat Completions route with strict JSON-object output."""

    provider_name = "bailian"


def _content(payload: dict[str, object]) -> str:
    try:
        choices = payload["choices"]
        assert isinstance(choices, list)
        message = choices[0]["message"]
        assert isinstance(message, dict)
        content = message["content"]
        return content if isinstance(content, str) else ""
    except (AssertionError, KeyError, IndexError, TypeError):
        return ""
