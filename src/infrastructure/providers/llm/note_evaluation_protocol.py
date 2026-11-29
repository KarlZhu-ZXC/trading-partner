"""Documented OpenCode wire protocols for explicit, private evaluation only.

No business writes, fallback providers, HTTP retries, or automatic paid overage.
The application's interpretation service still owns schema and attribution checks.
"""

from __future__ import annotations

import json
from dataclasses import replace
from time import perf_counter
from typing import Any, Literal, TypedDict

import httpx

from application.ports.agent_model_provider import (
    ModelReasoningEffort,
    ModelRequest,
    ModelResponse,
    ModelToolCall,
    ModelUsage,
)
from domain.common.errors import (
    DataContractError,
    ProviderAuthenticationError,
    ProviderRateLimitError,
    ProviderRequestRejectedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from infrastructure.config.llm import LLMReasoningMode
from infrastructure.config.opencode import OpenCodeModelProfile, OpenCodeProtocol
from infrastructure.providers.llm.anthropic_messages_codec import AnthropicMessagesCodec
from infrastructure.providers.llm.chat_completions_codec import ChatCompletionsCodec
from infrastructure.providers.llm.note_output_compat import normalize_note_ordinals
from infrastructure.providers.llm.openai_compatible import opaque_model_session_id
from infrastructure.providers.llm.responses_codec import ResponsesCodec


class EvaluationProfile(TypedDict):
    family: OpenCodeProtocol
    effort: ModelReasoningEffort | Literal["provider_default"]
    reasoning_mode: LLMReasoningMode
    output_budget: int | None
    http_attempts_per_completion: int
    normalize_note_ordinals: bool


def profile_for(
    provider: str,
    model_profile: OpenCodeModelProfile | None,
    effort: ModelReasoningEffort | Literal["provider_default"],
) -> EvaluationProfile:
    if provider not in {"opencode_go", "opencode_zen"} or model_profile is None:
        raise ValueError("Selected model requires an explicit OpenCode protocol profile")
    family = model_profile.protocol
    mode = model_profile.reasoning_mode
    if mode is None:
        mode = (
            "none"
            if effort == "provider_default"
            else "effort" if family == "responses" else "thinking"
        )
    allowed_efforts = model_profile.reasoning_efforts
    if effort != "provider_default" and (
        mode == "none" or (allowed_efforts is not None and effort not in allowed_efforts)
    ):
        raise ValueError("Selected effort is unavailable for the configured model profile")
    return {
        "family": family,
        "effort": effort,
        "reasoning_mode": mode,
        "output_budget": 32000
        if provider == "opencode_zen" or family in {"messages", "google"}
        else None,
        "http_attempts_per_completion": 1,
        "normalize_note_ordinals": model_profile.normalize_note_ordinals,
    }


class EvaluationProtocolProvider:
    def __init__(
        self,
        *,
        provider: str,
        model: str,
        profile: EvaluationProfile,
        api_key: str,
        client: httpx.AsyncClient,
    ) -> None:
        self.provider, self.model, self.api_key, self.client = provider, model, api_key, client
        self.profile = profile
        self.google_parts: dict[str, dict[str, Any]] = {}
        self.wire_request_snapshots: list[dict[str, Any]] = []
        self.output_adaptations: list[dict[str, Any]] = []

    async def aclose(self) -> None:
        """The evaluation runner owns the shared, credential-free HTTP client."""

    async def complete(self, request: ModelRequest) -> ModelResponse:
        profile = self.profile
        effort = None if profile["effort"] == "provider_default" else profile["effort"]
        effective = replace(
            request,
            model=self.model,
            reasoning_mode=profile["reasoning_mode"],
            reasoning_effort=effort,
            max_output_tokens=profile["output_budget"],
            native_web_search=False,
        )
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "trading-partner-note-evaluation/1.0",
        }
        go = self.provider == "opencode_go"
        # Official free-chat endpoint permits anonymous calls. Never forward a
        # Go subscription credential to the separate free/PAYG endpoint.
        if go:
            headers["Authorization"] = "Bearer " + self.api_key
        root = "https://opencode.ai/inference" + ("/go" if go else "")
        if not request.session_id:
            raise DataContractError("Evaluation request lacks session identity")
        if request.session_id:
            headers["x-opencode-session"] = opaque_model_session_id(request.session_id)
        family = profile["family"]
        if family == "chat":
            path = "/openai/v1/chat/completions"
            payload = ChatCompletionsCodec.encode(effective, max_output_tokens=32000)
            if effective.tools:
                payload["tool_choice"] = {
                    "type": "function",
                    "function": {"name": "submit_note_interpretation"},
                }
            if go:
                payload.pop("max_tokens", None)
        elif family == "responses":
            path = "/openai/v1/responses"
            payload = ResponsesCodec.encode(effective, max_output_tokens=32000)
            if go:
                payload.pop("max_output_tokens", None)
        elif family == "messages":
            path = "/anthropic/v1/messages"
            payload = AnthropicMessagesCodec.encode(
                effective, model=self.model, max_output_tokens=32000
            )
            headers["x-api-key"] = self.api_key
            headers["anthropic-version"] = "2023-06-01"
        else:
            path = "/google/v1beta/models/" + self.model + ":generateContent"
            payload = self._google_encode(effective)
        # Private experiment material only; never retain headers or credentials.
        self.wire_request_snapshots.append({"path": path, "payload": payload})
        started = perf_counter()
        try:
            response = await self.client.post(root + path, headers=headers, json=payload)
        except httpx.TimeoutException as error:
            raise ProviderTimeoutError(
                "Evaluation request timed out", details={"attempts": 1}
            ) from error
        except httpx.HTTPError as error:
            raise ProviderUnavailableError(
                "Evaluation transport failed",
                details={"error_type": type(error).__name__, "attempts": 1},
            ) from error
        status = response.status_code
        details: dict[str, int | str] = {"status_code": status, "attempts": 1}
        if status in {400, 403}:
            # Inspect in memory only; never save arbitrary provider prose.
            body = response.text.lower()
            reason = next(
                (
                    code
                    for phrase, code in (
                        ("freetiererror", "FREE_TIER_RESTRICTION"),
                        ("free tier can only be used", "FREE_TIER_RESTRICTION"),
                        ("regionerror", "REGION_RESTRICTION"),
                        ("model is unavailable", "MODEL_UNAVAILABLE"),
                        ("not support tool", "TOOLS_UNSUPPORTED"),
                        ("unsupported parameter", "PARAMETER_UNSUPPORTED"),
                    )
                    if phrase in body
                ),
                None,
            )
            if reason:
                details["access_reason"] = reason
                raise ProviderRequestRejectedError(
                    "Evaluation access/request rejected", details=details
                )
        if status in {401, 403}:
            raise ProviderAuthenticationError(
                "Evaluation authentication/access failed", details=details
            )
        if status == 429:
            raise ProviderRateLimitError("Evaluation quota/rate limit reached", details=details)
        if 400 <= status < 500:
            raise ProviderRequestRejectedError("Evaluation request rejected", details=details)
        if status >= 400:
            raise ProviderUnavailableError("Evaluation upstream unavailable", details=details)
        try:
            raw = response.json()
        except ValueError as error:
            raise DataContractError("Evaluation returned non-JSON data") from error
        if not isinstance(raw, dict):
            raise DataContractError("Evaluation response is not an object")
        if family == "chat":
            result = ChatCompletionsCodec.decode(raw)
        elif family == "responses":
            result = ResponsesCodec.decode(raw)
        elif family == "messages":
            result = AnthropicMessagesCodec.decode(raw)
        else:
            result = self._google_decode(raw)
        if result.finish_reason in {"length", "max_tokens", "MAX_TOKENS"}:
            raise ProviderUnavailableError(
                "Evaluation output truncated",
                details={"failure_kind": "token_limit", "attempts": 1},
                retryable=False,
            )
        if profile["normalize_note_ordinals"]:
            result, receipts = normalize_note_ordinals(result)
            self.output_adaptations.extend(receipts)
        return replace(
            result,
            model=result.model or self.model,
            latency_ms=round((perf_counter() - started) * 1000),
        )

    def _google_encode(self, request: ModelRequest) -> dict[str, Any]:
        system, contents = [], []
        for item in request.messages:
            message: dict[str, Any] = item.as_dict() if hasattr(item, "as_dict") else dict(item)
            role, content = message.get("role"), message.get("content")
            if role == "system":
                system.append({"text": content or ""})
                continue
            parts: list[dict[str, Any]]
            if role == "tool":
                parts = [
                    {
                        "functionResponse": {
                            "name": message.get("name"),
                            "response": {"result": content or ""},
                        }
                    }
                ]
            else:
                parts = [{"text": content}] if content else []
                for call in message.get("tool_calls", ()):
                    function = call["function"]
                    parts.append(
                        self.google_parts.get(
                            call["id"],
                            {
                                "functionCall": {
                                    "name": function["name"],
                                    "args": json.loads(function["arguments"]),
                                },
                            },
                        )
                    )
            contents.append({"role": "model" if role == "assistant" else "user", "parts": parts})
        declarations = []
        for tool_item in request.tools:
            tool: dict[str, Any] = (
                tool_item.as_dict() if hasattr(tool_item, "as_dict") else dict(tool_item)
            )
            function = tool["function"]
            declarations.append(
                {
                    "name": function["name"],
                    "description": function.get("description", ""),
                    "parametersJsonSchema": function["parameters"],
                }
            )
        return {
            "systemInstruction": {"parts": system},
            "contents": contents,
            "tools": [{"functionDeclarations": declarations}],
            "toolConfig": {
                "functionCallingConfig": {
                    "mode": "ANY",
                    "allowedFunctionNames": [x["name"] for x in declarations],
                }
            },
            "generationConfig": {
                "maxOutputTokens": 32000,
                "thinkingConfig": {"thinkingLevel": "high"},
            },
        }

    def _google_decode(self, raw: dict[str, Any]) -> ModelResponse:
        candidates = raw.get("candidates", [])
        if len(candidates) != 1:
            raise DataContractError("Evaluation Gemini response requires one candidate")
        candidate = candidates[0]
        parts = candidate.get("content", {}).get("parts", [])
        text, calls = [], []
        for index, part in enumerate(parts):
            function = part.get("functionCall")
            if isinstance(function, dict):
                call_id = function.get("id") or f"google_call_{index}"
                self.google_parts[call_id] = part
                calls.append(
                    ModelToolCall(
                        id=call_id,
                        name=function["name"],
                        arguments=json.dumps(function.get("args", {}), ensure_ascii=False),
                    )
                )
            elif isinstance(part.get("text"), str) and not part.get("thought"):
                text.append(part["text"])
        metadata = raw.get("usageMetadata", {})
        output = metadata.get("candidatesTokenCount")
        thought = metadata.get("thoughtsTokenCount", 0)
        if isinstance(output, int) and isinstance(thought, int):
            output += thought
        return ModelResponse(
            text="".join(text),
            tool_calls=tuple(calls),
            model=raw.get("modelVersion"),
            finish_reason=candidate.get("finishReason"),
            usage=ModelUsage(
                input_tokens=metadata.get("promptTokenCount"),
                output_tokens=output,
                total_tokens=metadata.get("totalTokenCount"),
            ),
        )
