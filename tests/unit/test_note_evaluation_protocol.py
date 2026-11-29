"""Offline protocol/privacy contracts; no live or private model calls."""

from __future__ import annotations

import json

import httpx
import pytest

from application.ports.agent_model_provider import ModelRequest
from domain.common.errors import ProviderAuthenticationError, ProviderRateLimitError
from infrastructure.config.opencode import OpenCodeModelProfile
from infrastructure.providers.llm.note_evaluation_protocol import (
    EvaluationProtocolProvider,
    profile_for,
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "protocol", "suffix", "budget"),
    [
        ("opencode_go", "chat", "/go/openai/v1/chat/completions", None),
        ("opencode_go", "responses", "/go/openai/v1/responses", None),
        ("opencode_go", "messages", "/go/anthropic/v1/messages", 32000),
        ("opencode_zen", "chat", "/openai/v1/chat/completions", 32000),
    ],
)
async def test_selected_model_uses_native_protocol_and_declared_budget(
    provider, protocol, suffix, budget
):
    calls = []

    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert request.url.path.endswith(suffix)
        assert request.headers["User-Agent"] == "trading-partner-note-evaluation/1.0"
        assert "x-opencode-session" in request.headers
        assert ("Authorization" in request.headers) == (provider == "opencode_go")
        if suffix.endswith("/responses"):
            assert "max_output_tokens" not in payload
            return httpx.Response(200, json={"status": "completed", "output_text": "ok"})
        if suffix.endswith("/messages"):
            assert payload["max_tokens"] == budget
            return httpx.Response(
                200, json={"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn"}
            )
        assert payload.get("max_tokens") == budget
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]}
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = EvaluationProtocolProvider(
            provider=provider,
            model="selected-evaluation-model",
            profile=profile_for(
                provider, OpenCodeModelProfile(protocol=protocol), "provider_default"
            ),
            api_key="secret",
            client=client,
        )
        response = await adapter.complete(
            ModelRequest(
                messages=({"role": "user", "content": "offline fixture"},),
                session_id="private-session",
                max_output_tokens=5000,
            )
        )
        assert response.text == "ok"
        assert len(calls) == 1
        saved = json.dumps(adapter.wire_request_snapshots)
        assert "secret" not in saved
        assert "private-session" not in saved


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "error"), [(401, ProviderAuthenticationError), (429, ProviderRateLimitError)]
)
async def test_authentication_and_quota_fail_once_without_retry(status, error):
    calls = 0

    async def handler(request):
        nonlocal calls
        calls += 1
        return httpx.Response(status, json={"error": "raw private data must not escape"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = EvaluationProtocolProvider(
            provider="opencode_go",
            model="test-model",
            profile=profile_for("opencode_go", OpenCodeModelProfile(protocol="responses"), "high"),
            api_key="secret",
            client=client,
        )
        with pytest.raises(error) as captured:
            await adapter.complete(ModelRequest(session_id="session"))
        assert calls == 1
        assert captured.value.details["status_code"] == status
        assert "raw private" not in str(captured.value)


@pytest.mark.asyncio
async def test_google_tool_round_preserves_schema_and_thought_signature():
    payloads = []
    schema = {"type": "object", "properties": {"value": {"type": "string"}}, "required": ["value"]}

    async def handler(request):
        payload = json.loads(request.content)
        payloads.append(payload)
        assert request.url.path.endswith(
            "/go/google/v1beta/models/configured-google-model:generateContent"
        )
        assert payload["tools"][0]["functionDeclarations"][0]["parametersJsonSchema"] == schema
        assert payload["generationConfig"]["thinkingConfig"]["thinkingLevel"] == "high"
        return httpx.Response(
            200,
            json={
                "modelVersion": "reported-build",
                "candidates": [
                    {
                        "finishReason": "STOP",
                        "content": {
                            "parts": [
                                {
                                    "functionCall": {
                                        "id": "call-1",
                                        "name": "extract",
                                        "args": {"value": "ok"},
                                    },
                                    "thoughtSignature": "opaque-signature",
                                }
                            ]
                        },
                    }
                ],
                "usageMetadata": {
                    "promptTokenCount": 10,
                    "candidatesTokenCount": 5,
                    "thoughtsTokenCount": 20,
                    "totalTokenCount": 35,
                },
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = EvaluationProtocolProvider(
            provider="opencode_go",
            model="configured-google-model",
            profile=profile_for("opencode_go", OpenCodeModelProfile(protocol="google"), "high"),
            api_key="secret",
            client=client,
        )
        request = ModelRequest(
            messages=(
                {"role": "system", "content": "rules"},
                {"role": "user", "content": "fixture"},
            ),
            tools=({"type": "function", "function": {"name": "extract", "parameters": schema}},),
            session_id="session",
        )
        result = await adapter.complete(request)
        assert result.model == "reported-build"
        assert result.usage.output_tokens == 25
        from dataclasses import replace

        from application.ports.agent_model_provider import ModelMessage

        await adapter.complete(
            replace(
                request,
                messages=(
                    *request.messages,
                    ModelMessage(role="assistant", tool_calls=result.tool_calls),
                    ModelMessage(
                        role="tool", name="extract", tool_call_id="call-1", content="repair"
                    ),
                ),
            )
        )
        assert payloads[1]["contents"][1]["parts"][0]["thoughtSignature"] == "opaque-signature"


def test_profiles_do_not_claim_effort_for_models_using_provider_defaults():
    assert (
        profile_for("opencode_go", OpenCodeModelProfile(), "provider_default")["effort"]
        == "provider_default"
    )
    assert (
        profile_for("opencode_zen", OpenCodeModelProfile(reasoning_mode="effort"), "high")[
            "reasoning_mode"
        ]
        == "effort"
    )
    with pytest.raises(ValueError):
        profile_for("opencode_zen", None, "provider_default")


@pytest.mark.asyncio
async def test_free_policy_rejection_is_not_reported_as_bad_credentials():
    from domain.common.errors import ProviderRequestRejectedError

    async def handler(request):
        return httpx.Response(403, json={"error": {"type": "FreeTierError", "message": "private"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = EvaluationProtocolProvider(
            provider="opencode_zen",
            model="configured-free-model",
            profile=profile_for("opencode_zen", OpenCodeModelProfile(), "provider_default"),
            api_key="secret",
            client=client,
        )
        with pytest.raises(ProviderRequestRejectedError) as captured:
            await adapter.complete(ModelRequest(session_id="session"))
        assert captured.value.details["access_reason"] == "FREE_TIER_RESTRICTION"
        assert "private" not in str(captured.value.details)


@pytest.mark.asyncio
async def test_minimax_array_compatibility_retains_original_and_forces_extraction_tool():
    original = {"viewpoints": [{"source_block_ordinals": {"item": ["0", "2"]}}]}

    async def handler(request):
        payload = json.loads(request.content)
        assert payload["tool_choice"]["function"]["name"] == "submit_note_interpretation"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "tool_calls": [
                                {
                                    "id": "c",
                                    "type": "function",
                                    "function": {
                                        "name": "submit_note_interpretation",
                                        "arguments": json.dumps(original),
                                    },
                                }
                            ]
                        },
                        "finish_reason": "tool_calls",
                    }
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = EvaluationProtocolProvider(
            provider="opencode_go",
            model="configured-xml-array-model",
            profile=profile_for(
                "opencode_go",
                OpenCodeModelProfile(normalize_note_ordinals=True),
                "provider_default",
            ),
            api_key="secret",
            client=client,
        )
        result = await adapter.complete(
            ModelRequest(
                session_id="s",
                tools=(
                    {
                        "type": "function",
                        "function": {
                            "name": "submit_note_interpretation",
                            "parameters": {"type": "object"},
                        },
                    },
                ),
            )
        )
        assert json.loads(result.tool_calls[0].arguments)["viewpoints"][0][
            "source_block_ordinals"
        ] == [0, 2]
        assert json.loads(adapter.output_adaptations[0]["original_arguments"]) == original
