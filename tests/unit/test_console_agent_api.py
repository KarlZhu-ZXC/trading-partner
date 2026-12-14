from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from application.dto.agent import AgentTurnEvent, AgentTurnRequest
from application.ports.agent_model_provider import (
    ModelCatalog,
    ModelCatalogItem,
    ModelResponse,
    ModelToolCall,
)
from application.ports.agent_tool_gateway import (
    AgentToolDescriptor,
    AgentToolReceipt,
    AgentToolResult,
)
from application.services.agent_context_service import AgentContextService
from application.services.agent_conversation_metrics import AgentConversationMetricsService
from application.services.agent_preferences_service import AgentPreferencesService
from application.services.agent_runtime_service import AgentRuntimeService
from domain.agent.enums import (
    AgentChannel,
    AgentConversationStatus,
    AgentMessageRole,
    AgentPendingActionStatus,
    AgentTurnStatus,
)
from domain.agent.models import (
    AgentConversation,
    AgentMessage,
    AgentPendingAction,
    AgentTurn,
    arguments_digest,
)
from domain.agent.models import AgentToolReceipt as DurableReceipt
from domain.common.errors import ProviderRateLimitError
from infrastructure.system.clock import SystemClock
from infrastructure.system.id_generator import Uuid7IdGenerator
from interfaces.console import api
from interfaces.console.agent_api import (
    AGENT_OWNER_PRINCIPAL,
    AgentRuntimeState,
    EphemeralContextRequest,
    _event_stream,
    build_agent_runtime_state,
    get_agent_chart_artifact,
)
from interfaces.mcp.tools.compact import CompactCapabilityRegistry


class _Repository:
    def __init__(self) -> None:
        self.conversations: dict[str, AgentConversation] = {}
        self.messages: dict[str, list[AgentMessage]] = {}
        self.receipts: list[DurableReceipt] = []
        self.turns: dict[str, AgentTurn] = {}

    def create_conversation(self, value: AgentConversation) -> AgentConversation:
        self.conversations[value.conversation_id] = value
        self.messages[value.conversation_id] = []
        return value

    def get_conversation(self, conversation_id: str) -> AgentConversation | None:
        return self.conversations.get(conversation_id)

    def list_conversations(
        self,
        owner_principal: str | None = None,
        *,
        include_archived: bool = False,
        limit: int = 100,
    ) -> tuple[AgentConversation, ...]:
        return tuple(
            item
            for item in self.conversations.values()
            if (owner_principal is None or item.owner_principal == owner_principal)
            and (include_archived or item.status.value == "ACTIVE")
        )[:limit]

    def append_message(self, value: AgentMessage) -> AgentMessage:
        conversation = self.conversations[value.conversation_id]
        stored = replace(value, sequence=conversation.next_message_sequence)
        self.messages[value.conversation_id].append(stored)
        self.conversations[value.conversation_id] = replace(
            conversation,
            next_message_sequence=conversation.next_message_sequence + 1,
            updated_at=value.created_at,
            version=conversation.version + 1,
        )
        return stored

    def archive_conversation(
        self,
        conversation_id: str,
        *,
        owner_principal: str | None = None,
        expected_version: int | None = None,
        now: Any = None,
    ) -> AgentConversation:
        current = self.conversations[conversation_id]
        if owner_principal != current.owner_principal or expected_version != current.version:
            from domain.common.errors import PersistenceError

            raise PersistenceError(
                "version conflict",
                code="AGENT_CONVERSATION_VERSION_CONFLICT",
            )
        updated = replace(
            current,
            status=AgentConversationStatus.ARCHIVED,
            updated_at=now or current.updated_at,
            version=current.version + 1,
        )
        self.conversations[conversation_id] = updated
        return updated

    def list_messages(
        self,
        conversation_id: str,
        *,
        after_sequence: int = 0,
        limit: int = 100,
        newest_first: bool = False,
    ) -> tuple[AgentMessage, ...]:
        values = tuple(
            item
            for item in self.messages.get(conversation_id, ())
            if item.sequence > after_sequence
        )
        return values[-limit:] if newest_first else values[:limit]

    def append_tool_receipt(self, value: DurableReceipt) -> DurableReceipt:
        self.receipts.append(value)
        return value

    def create_turn(self, value: AgentTurn) -> AgentTurn:
        self.turns[value.turn_id] = value
        return value

    def get_turn(self, turn_id: str) -> AgentTurn | None:
        return self.turns.get(turn_id)

    def latest_turn(self, conversation_id: str) -> AgentTurn | None:
        values = [item for item in self.turns.values() if item.conversation_id == conversation_id]
        return max(values, key=lambda item: item.started_at) if values else None

    def list_turns(
        self,
        conversation_id: str,
        *,
        limit: int = 100,
        newest_first: bool = True,
    ) -> tuple[AgentTurn, ...]:
        values = sorted(
            (item for item in self.turns.values() if item.conversation_id == conversation_id),
            key=lambda item: item.started_at,
            reverse=newest_first,
        )
        return tuple(values[:limit])

    def update_turn(
        self,
        turn_id: str,
        *,
        status: AgentTurnStatus,
        expected_version: int,
        assistant_message_id: str | None = None,
        error_code: str | None = None,
        error_http_status: int | None = None,
        error_retryable: bool | None = None,
        error_attempts: int | None = None,
        completed_at: Any = None,
        now: Any = None,
    ) -> AgentTurn:
        current = self.turns[turn_id]
        assert current.version == expected_version
        updated = replace(
            current,
            status=status,
            assistant_message_id=assistant_message_id,
            error_code=error_code,
            error_http_status=error_http_status,
            error_retryable=error_retryable,
            error_attempts=error_attempts,
            completed_at=completed_at,
            updated_at=now or current.updated_at,
            version=current.version + 1,
        )
        self.turns[turn_id] = updated
        return updated

    def list_tool_receipts(
        self,
        conversation_id: str,
        *,
        limit: int = 100,
    ) -> tuple[DurableReceipt, ...]:
        return tuple(item for item in self.receipts if item.conversation_id == conversation_id)[
            :limit
        ]

    def update_summary(self, *args: Any, **kwargs: Any) -> AgentConversation:
        raise AssertionError("summary is not expected in this focused fixture")


class _Model:
    def __init__(self, responses: list[ModelResponse]) -> None:
        self.responses = responses
        self.requests: list[Any] = []

    async def complete(self, request: Any) -> ModelResponse:
        self.requests.append(request)
        return self.responses.pop(0)

    async def aclose(self) -> None:
        return None


class _CatalogModel(_Model):
    def __init__(self, responses: list[ModelResponse]) -> None:
        super().__init__(responses)
        self.model = "configured-model"
        self.config = SimpleNamespace(
            model="configured-model",
            api_style="responses",
            reasoning_mode="effort",
            native_web_search="responses_web_search",
            api_key="must-not-leak",
            base_url="https://secret.example/v1",
        )

    async def list_models(self, *, force_refresh: bool = False) -> ModelCatalog:
        _ = force_refresh
        return ModelCatalog(
            models=(
                ModelCatalogItem(id="configured-model"),
                ModelCatalogItem(id="catalog/model", reasoning_efforts=("high", "max")),
                ModelCatalogItem(id="plain-model", reasoning_supported=False),
            ),
            fetched_at=datetime(2026, 8, 13, tzinfo=UTC),
            cached=True,
        )


class _FailureModel(_Model):
    async def complete(self, request: Any) -> ModelResponse:
        _ = request
        raise RuntimeError("api_key=secret https://secret.example/v1")


class _RateLimitFailureModel(_Model):
    async def complete(self, request: Any) -> ModelResponse:
        _ = request
        raise ProviderRateLimitError(
            "upstream response body must-not-export",
            details={"status_code": 429, "attempts": 2},
        )


class _Gateway:
    def search(
        self,
        query: str,
        limit: int = 3,
        *,
        mode: str = "read",
    ) -> tuple[AgentToolDescriptor, ...]:
        _ = query, limit, mode
        return ()

    async def read(
        self,
        capability: str,
        operation: str | None,
        arguments: Mapping[str, Any],
    ) -> AgentToolResult:
        return AgentToolResult(
            result={"ok": True, "data": dict(arguments)},
            receipt=AgentToolReceipt(
                capability=capability,
                operation=operation,
                request_id="req_test",
                effect="READ_DURABLE",
                result_size_bytes=32,
            ),
        )


class _PendingGateway:
    def __init__(self, action: AgentPendingAction, token: str) -> None:
        self.action = action
        self.token = token

    def get(self, action_id: str) -> AgentPendingAction | None:
        return self.action if action_id == self.action.action_id else None

    def list(self, conversation_id: str, **kwargs: Any) -> tuple[AgentPendingAction, ...]:
        _ = kwargs
        return (self.action,) if conversation_id == self.action.conversation_id else ()

    async def confirm(self, **kwargs: Any) -> Any:
        assert kwargs["token"] == self.token
        self.action = replace(
            self.action,
            status=AgentPendingActionStatus.SUCCEEDED,
            version=self.action.version + 3,
            updated_at=datetime.now(UTC),
        )
        return SimpleNamespace(action=self.action, result={"ok": True, "receipt_id": "r1"})

    def reissue_confirmation(self, **kwargs: Any) -> Any:
        assert kwargs["conversation_id"] == self.action.conversation_id
        assert kwargs["expected_version"] == self.action.version
        self.token = f"{self.token}-rotated"
        self.action = replace(
            self.action,
            token_sha256=hashlib.sha256(self.token.encode()).hexdigest(),
            version=self.action.version + 1,
            updated_at=datetime.now(UTC),
        )
        return SimpleNamespace(action=self.action, confirmation_token=self.token)

    def reject(self, **kwargs: Any) -> AgentPendingAction:
        assert kwargs["token"] == self.token
        self.action = replace(
            self.action,
            status=AgentPendingActionStatus.REJECTED,
            version=self.action.version + 1,
            updated_at=datetime.now(UTC),
        )
        return self.action


def _client_state(*, enabled: bool, model: _Model | None = None) -> tuple[_Repository, str]:
    repository = _Repository()
    context = AgentContextService(
        repository=repository,
        clock=SystemClock(),
        id_generator=Uuid7IdGenerator(),
    )
    conversation = context.create_conversation(
        owner_principal=AGENT_OWNER_PRINCIPAL,
        title="Existing",
    )
    runtime = None
    if enabled and model is not None:
        runtime = AgentRuntimeService(
            repository=repository,
            context_service=context,
            model_provider=model,
            tool_gateway=_Gateway(),
            clock=SystemClock(),
            id_generator=Uuid7IdGenerator(),
            system_prompt="safe prompt",
        )
    api.app.state.console_session_token = "test-token"
    api.app.state.agent_runtime_state = AgentRuntimeState(
        repository=repository,
        context_service=context,
        capability_gateway=None,
        runtime=runtime,
        model_providers={"default": model} if model is not None else {},
        metrics_service=AgentConversationMetricsService(repository),
        status={
            "channel": "CONSOLE",
            "owner_principal": AGENT_OWNER_PRINCIPAL,
            "enabled": enabled,
            "available": runtime is not None,
            "state": "READY" if runtime is not None else "DISABLED",
            "diagnostics": [] if runtime is not None else [{"code": "AGENT_DISABLED"}],
        },
    )
    return repository, conversation.conversation_id


@pytest.mark.asyncio
async def test_question_sources_require_owned_assistant_receipt_and_exact_subject(monkeypatch):
    from unittest.mock import Mock

    from application.dto.question_research import QuestionResearchContext
    from application.services.copilot_research_budget import ResearchBudget

    repository, conversation_id = _client_state(enabled=False)
    context = QuestionResearchContext(
        subject_id="case_fixture",
        question_id="question_fixture",
        question_version=1,
        question_fingerprint="a" * 64,
        evidence_cutoff="2026-10-02T12:00:00Z",
        source_coverage="COMPLETE",
    )
    budget = ResearchBudget(
        mode="research",
        max_seconds=180,
        max_model_calls=8,
        max_tool_calls=24,
        question_context=context,
    )
    message = repository.append_message(
        AgentMessage(
            message_id="agent_message_question_fixture",
            conversation_id=conversation_id,
            role=AgentMessageRole.ASSISTANT,
            content="Synthetic answer",
            created_at=datetime.now(UTC),
            model_receipt_json=json.dumps(
                {
                    "research": budget.snapshot(
                        phase="FINISHED", stop_reason="COMPLETED"
                    ).model_dump()
                }
            ),
        )
    )
    reader = Mock(
        return_value={"context": context.model_dump(), "context_status": "CURRENT", "sources": []}
    )
    monkeypatch.setattr(
        api.app.state,
        "container",
        SimpleNamespace(
            services=SimpleNamespace(question_research=SimpleNamespace(sources_for_result=reader))
        ),
        raising=False,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api.app), base_url="http://127.0.0.1:8765"
    ) as client:
        url = (
            f"/api/agent/conversations/{conversation_id}"
            f"/messages/{message.message_id}/research-sources"
        )
        assert (await client.get(url, params={"subject_id": "case_other"})).status_code == 409
        reader.assert_not_called()
        response = await client.get(url, params={"subject_id": "case_fixture"})
        assert response.status_code == 200
        assert response.json()["data"]["context"]["question_version"] == 1
        reader.assert_called_once()
        repository.conversations[conversation_id] = replace(
            repository.conversations[conversation_id], owner_principal="other-owner"
        )
        assert (await client.get(url, params={"subject_id": "case_fixture"})).status_code == 404
        reader.assert_called_once()


def _pending_client_state() -> tuple[_Repository, str, str, _PendingGateway]:
    repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    created = datetime.now(UTC)
    normalized = {"instrument_id": "equity:US:AAPL"}
    token = "console-confirm-token"
    action = AgentPendingAction(
        action_id="agent_pending_action_1",
        conversation_id=conversation_id,
        channel=AgentChannel.CONSOLE,
        principal=AGENT_OWNER_PRINCIPAL,
        normalized_arguments=normalized,
        arguments_sha256=arguments_digest(normalized),
        presented_summary="Add AAPL to watchlist",
        expires_at=created + timedelta(minutes=5),
        created_at=created,
        updated_at=created,
        status=AgentPendingActionStatus.PRESENTED,
        version=2,
        capability="watchlist_manage",
        operation="add",
        token_sha256=hashlib.sha256(token.encode()).hexdigest(),
    )
    pending = _PendingGateway(action, token)
    state = api.app.state.agent_runtime_state
    api.app.state.agent_runtime_state = replace(state, action_gateway=pending)
    return repository, conversation_id, token, pending


@pytest.mark.asyncio
async def test_disabled_agent_keeps_history_readable_but_rejects_create() -> None:
    _repository, conversation_id = _client_state(enabled=False)
    transport = httpx.ASGITransport(app=api.app)
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        status = await client.get("/api/agent/status")
        conversations = await client.get("/api/agent/conversations")
        messages = await client.get(f"/api/agent/conversations/{conversation_id}/messages")
        create = await client.post(
            "/api/agent/conversations",
            headers=headers,
            json={"title": "New"},
        )

    assert status.status_code == 200
    assert status.json()["state"] == "DISABLED"
    assert conversations.json()["count"] == 1
    assert messages.json()["items"] == []
    assert create.status_code == 503
    assert create.json()["detail"]["code"] == "AGENT_DISABLED"


@pytest.mark.asyncio
async def test_console_agent_post_requires_loopback_session_token() -> None:
    _repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            json={"content": "未经授权"},
        )
    assert response.status_code == 403
    assert "session token" in response.json()["detail"]


@pytest.mark.asyncio
async def test_telegram_handoff_route_is_removed_while_console_agent_remains_available() -> None:
    _repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        status = await client.get("/api/agent/status")
        handoff = await client.post(
            f"/api/agent/conversations/{conversation_id}/handoff/telegram",
            headers=headers,
            json={"ttl_seconds": 600},
        )

    assert status.status_code == 200
    assert status.json()["state"] == "READY"
    assert handoff.status_code == 404


def test_ephemeral_context_request_is_strictly_bounded_and_forbids_extra() -> None:
    valid = EphemeralContextRequest(
        location="/research?subject=case_1",
        selection="selected text",
        content_excerpt="a bounded excerpt",
    )
    assert valid.to_dto().location == "/research?subject=case_1"

    with pytest.raises(ValueError):
        EphemeralContextRequest(
            location="/research?subject=case_1",
            content_excerpt="x" * 16_384,
            extra="must be rejected",
        )

    with pytest.raises(ValueError):
        EphemeralContextRequest(
            selection="x" * 8_192,
            content_excerpt="y" * 8_193,
        )

    navigation = EphemeralContextRequest(
        route_hash="/research?subject=case_1#thesis",
        surface="research",
        selected_subject_id="case_1",
        selected_monitor_id="monitor_1",
        selected_run_id="run_1",
        active_tab="thesis",
        workbench_subject_id="case_1",
    ).to_dto()
    assert navigation.as_dict()["selected_subject_id"] == "case_1"
    assert "case_1" in (navigation.as_dict()["route_hash"] or "")


@pytest.mark.asyncio
async def test_console_agent_sse_emits_fixed_events_and_persists_messages() -> None:
    model = _Model([ModelResponse(text="回答", model="fake-model")])
    repository, conversation_id = _client_state(enabled=True, model=model)
    transport = httpx.ASGITransport(app=api.app)
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            headers=headers,
            json={"content": "问题"},
        )

    events = [line for line in response.text.splitlines() if line.startswith("event: ")]
    payloads = response.text.split("\n\n")
    assert response.status_code == 200
    assert [line.removeprefix("event: ") for line in events] == [
        "message_started",
        "text_delta",
        "completed",
    ]
    assert [item.role.value for item in repository.messages[conversation_id]] == [
        "USER",
        "ASSISTANT",
    ]
    assert len(repository.turns) == 1
    turn = next(iter(repository.turns.values()))
    assert turn.status is AgentTurnStatus.COMPLETED
    completed_payload = next(item for item in payloads if "event: completed" in item)
    assert json.loads(completed_payload.split("data: ", 1)[1])["turn_id"] == turn.turn_id


@pytest.mark.asyncio
async def test_console_lists_provider_models_and_forwards_exact_selection() -> None:
    model = _CatalogModel([ModelResponse(text="回答", model="catalog/model")])
    _repository, conversation_id = _client_state(enabled=True, model=model)
    transport = httpx.ASGITransport(app=api.app)
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        catalog = await client.get("/api/agent/providers/default/models", headers=headers)
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            headers=headers,
            json={
                "content": "问题",
                "model_id": "default",
                "model": "catalog/model",
                "reasoning_effort": "max",
            },
        )

    encoded = json.dumps(catalog.json())
    assert catalog.status_code == 200
    assert [item["id"] for item in catalog.json()["models"]] == [
        "configured-model",
        "catalog/model",
        "plain-model",
    ]
    assert catalog.json()["models"][1]["reasoning_efforts"] == ["high", "max"]
    assert catalog.json()["models"][2]["reasoning_efforts"] == []
    assert "must-not-leak" not in encoded
    assert "secret.example" not in encoded
    assert response.status_code == 200
    assert model.requests[0].model == "catalog/model"


@pytest.mark.asyncio
async def test_console_turn_history_is_readable_after_refresh() -> None:
    repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    now = datetime.now(UTC)
    repository.create_turn(
        AgentTurn(
            turn_id="agent_turn_console",
            conversation_id=conversation_id,
            user_message_id="agent_message_missing_user",
            assistant_message_id=None,
            channel=AgentChannel.CONSOLE,
            status=AgentTurnStatus.RUNNING,
            model_id="model",
            reasoning_effort=None,
            started_at=now,
            updated_at=now,
        )
    )
    failed_at = now + timedelta(seconds=1)
    repository.create_turn(
        AgentTurn(
            turn_id="agent_turn_console_failed",
            conversation_id=conversation_id,
            user_message_id="agent_message_missing_failed_user",
            channel=AgentChannel.CONSOLE,
            status=AgentTurnStatus.FAILED,
            model_id="opencode_zen",
            model="hy3-free",
            error_code="PROVIDER_UNAVAILABLE_ERROR",
            error_http_status=503,
            error_retryable=True,
            error_attempts=1,
            started_at=failed_at,
            updated_at=failed_at,
            completed_at=failed_at,
        )
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.get(
            f"/api/agent/conversations/{conversation_id}/turns",
            headers=headers,
        )
    assert response.status_code == 200
    latest = response.json()["latest_turn"]
    assert latest["turn_id"] == "agent_turn_console_failed"
    assert latest["failure_notice"]["http_status"] == 503
    assert latest["failure_notice"]["provider_id"] == "opencode_zen"
    assert latest["failure_notice"]["model"] == "hy3-free"


@pytest.mark.asyncio
async def test_console_reconnect_replays_terminal_turn_without_live_runtime() -> None:
    repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    now = datetime.now(UTC)
    user = repository.append_message(
        AgentMessage(
            message_id="agent_message_reconnect_user",
            conversation_id=conversation_id,
            role=AgentMessageRole.USER,
            content="原问题",
            created_at=now,
        )
    )
    assistant = repository.append_message(
        AgentMessage(
            message_id="agent_message_reconnect_assistant",
            conversation_id=conversation_id,
            role=AgentMessageRole.ASSISTANT,
            content="已完成的回答",
            created_at=now,
        )
    )
    repository.create_turn(
        AgentTurn(
            turn_id="agent_turn_reconnect",
            conversation_id=conversation_id,
            user_message_id=user.message_id,
            assistant_message_id=assistant.message_id,
            channel=AgentChannel.CONSOLE,
            status=AgentTurnStatus.COMPLETED,
            started_at=now,
            updated_at=now,
            completed_at=now,
            version=2,
        )
    )
    state = api.app.state.agent_runtime_state
    api.app.state.agent_runtime_state = replace(state, runtime=None)
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.get(
            f"/api/agent/conversations/{conversation_id}/turns/agent_turn_reconnect/stream",
            headers=headers,
        )

    assert response.status_code == 200
    assert "event: completed" in response.text
    assert "已完成的回答" in response.text
    assert '"replay":true' in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("research", [False, True])
@pytest.mark.parametrize("prior_messages", [0, 505])
async def test_console_retry_replays_failed_turn_from_durable_original_prompt(
    research: bool,
    prior_messages: int,
) -> None:
    from application.services.copilot_research_budget import ResearchBudget

    policy = (
        ResearchBudget(mode="research", max_seconds=60, max_model_calls=1, max_tool_calls=2)
        .snapshot()
        .model_dump()
    )
    model = _Model([ModelResponse(text="重试已完成")])
    repository, conversation_id = _client_state(enabled=True, model=model)
    failed_at = datetime.now(UTC)
    for index in range(prior_messages):
        repository.append_message(
            AgentMessage(
                message_id=f"history_{index}",
                conversation_id=conversation_id,
                role=AgentMessageRole.USER,
                content="Earlier synthetic prompt",
                created_at=failed_at,
            )
        )
    original = repository.append_message(
        AgentMessage(
            message_id="agent_message_retry_source",
            conversation_id=conversation_id,
            role=AgentMessageRole.USER,
            content="读取原始问题",
            model_receipt_json=json.dumps({"research": policy}) if research else None,
            channel=AgentChannel.CONSOLE,
            created_at=failed_at,
        )
    )
    repository.create_turn(
        AgentTurn(
            turn_id="agent_turn_retry_source",
            conversation_id=conversation_id,
            user_message_id=original.message_id,
            channel=AgentChannel.CONSOLE,
            status=AgentTurnStatus.FAILED,
            model_id="default",
            reasoning_effort="high",
            error_code="AGENT_TURN_PROCESS_INTERRUPTED",
            started_at=failed_at,
            updated_at=failed_at,
            completed_at=failed_at,
            version=2,
        )
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/turns/agent_turn_retry_source/retry",
            headers=headers,
        )

    assert response.status_code == 200
    assert "event: completed" in response.text
    assert "重试已完成" in response.text
    assert len(model.requests) == (2 if prior_messages and not research else 1)
    if research:
        assert all(
            t.name not in {"tp_propose", "tp_prepare_action"} for t in model.requests[0].tools
        )
        last = repository.messages[conversation_id][-1]
        restored = json.loads(last.model_receipt_json)["research"]
        assert restored["max_model_calls"] == 1
        assert restored["mode"] == "research"
    assert model.requests[0].reasoning_effort == "high"
    turns = repository.list_turns(conversation_id)
    assert len(turns) == 2
    assert turns[0].status is AgentTurnStatus.COMPLETED
    assert turns[0].turn_id != "agent_turn_retry_source"
    repeated_prompts = [item.content for item in repository.messages[conversation_id]].count(
        "读取原始问题"
    )
    assert repeated_prompts == 2


@pytest.mark.asyncio
async def test_agent_conversation_metrics_are_durable_and_secret_safe() -> None:
    repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    repository.append_message(
        AgentMessage(
            message_id="agent_message_metrics",
            conversation_id=conversation_id,
            role=AgentMessageRole.ASSISTANT,
            content="answer",
            model_receipt_json=json.dumps(
                {
                    "model_calls": 2,
                    "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
                    "latency_ms": 220,
                    "web_search_used": True,
                    "api_style": "responses",
                }
            ),
            created_at=datetime.now(UTC),
        )
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.get(
            f"/api/agent/conversations/{conversation_id}/metrics",
            headers=headers,
        )
    assert response.status_code == 200
    metrics = response.json()["metrics"]
    assert metrics["model_calls"] == 2
    assert metrics["total_tokens"] == 15
    assert metrics["latency_ms"] == 220
    assert metrics["api_styles"] == ["responses"]


@pytest.mark.asyncio
async def test_console_agent_preferences_are_versioned_and_reject_fact_fields() -> None:
    class PreferencesRepo:
        value = None
        revisions: list[Any] = []

        def get(self, owner: str) -> Any:
            return self.value if self.value and self.value.owner_principal == owner else None

        def create(self, value: Any, revision: Any) -> Any:
            self.value = value
            self.revisions.append(revision)
            return value

        def update(self, value: Any, *, expected_version: int, revision: Any) -> Any:
            assert self.value.version == expected_version
            self.value = value
            self.revisions.append(revision)
            return value

        def list_history(self, owner: str, *, limit: int = 100) -> tuple[Any, ...]:
            return tuple(item for item in self.revisions if item.owner_principal == owner)[:limit]

    _repository, _conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    service = AgentPreferencesService(PreferencesRepo(), SystemClock(), Uuid7IdGenerator())
    api.app.state.agent_runtime_state = replace(
        api.app.state.agent_runtime_state,
        preferences_service=service,
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        initial = await client.get("/api/agent/preferences", headers=headers)
        updated = await client.put(
            "/api/agent/preferences",
            headers=headers,
            json={
                "language": "en",
                "response_density": "compact",
                "expected_version": 0,
                "idempotency_key": "console-pref-create",
                "authorization_note": "Explicit Console presentation preference.",
            },
        )
        rejected = await client.put(
            "/api/agent/preferences",
            headers=headers,
            json={
                "price": 4310,
                "expected_version": 1,
                "idempotency_key": "console-pref-bad",
                "authorization_note": "Must reject factual fields.",
            },
        )
        history = await client.get("/api/agent/preferences/history", headers=headers)
    assert initial.json()["preferences"]["version"] == 0
    assert updated.status_code == 200
    assert updated.json()["preferences"]["language"] == "en"
    assert updated.json()["preferences"]["version"] == 1
    assert rejected.status_code == 422
    assert len(history.json()["items"]) == 1


def test_agent_status_metadata_is_secret_safe() -> None:
    repository = _Repository()
    container = SimpleNamespace(
        settings=SimpleNamespace(
            agent_enabled=True,
            resolved_llm_config=SimpleNamespace(
                model="safe-model",
                api_style="responses",
                reasoning_mode="effort",
                native_web_search="disabled",
                base_url="https://secret.example/v1",
                api_key="secret-key",
            ),
        ),
        operations=SimpleNamespace(agent_conversations=repository),
        context=SimpleNamespace(clock=SystemClock(), id_generator=Uuid7IdGenerator()),
        resources=SimpleNamespace(agent_model_provider=_Model([ModelResponse(text="ok")])),
    )
    state = build_agent_runtime_state(container, CompactCapabilityRegistry())
    encoded = json.dumps(state.status, ensure_ascii=False)
    assert state.status["model"] == "safe-model"
    assert state.status["default_model_id"] == "default"
    assert state.status["models"] == [
        {
            "id": "default",
            "provider": "default",
            "model": "safe-model",
            "api_style": "responses",
            "reasoning_mode": "effort",
            "reasoning_effort": None,
            "reasoning_efforts": ["low", "medium", "high", "max"],
            "native_web_search": "disabled",
            "web_search_available": False,
            "is_default": True,
        }
    ]
    assert "secret.example" not in encoded
    assert "secret-key" not in encoded
    assert "api_key" not in encoded


@pytest.mark.asyncio
async def test_archive_requires_owner_and_expected_version() -> None:
    repository, conversation_id = _client_state(
        enabled=True,
        model=_Model([ModelResponse(text="unused")]),
    )
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        stale = await client.post(
            f"/api/agent/conversations/{conversation_id}/archive",
            headers=headers,
            json={"expected_version": 2},
        )
        archived = await client.post(
            f"/api/agent/conversations/{conversation_id}/archive",
            headers=headers,
            json={"expected_version": 1},
        )

    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "AGENT_CONVERSATION_VERSION_CONFLICT"
    assert archived.status_code == 200
    assert repository.conversations[conversation_id].status is AgentConversationStatus.ARCHIVED


@pytest.mark.asyncio
async def test_pending_action_console_projection_and_confirm_token_alias() -> None:
    _repository, conversation_id, token, pending = _pending_client_state()
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        listed = await client.get(
            f"/api/agent/conversations/{conversation_id}/pending-actions",
            headers=headers,
        )
        confirmed = await client.post(
            f"/api/agent/conversations/{conversation_id}/pending-actions/"
            f"{pending.action.action_id}/confirm",
            headers=headers,
            json={"token": token, "expected_version": 2},
        )
    item = listed.json()["items"][0]
    assert listed.status_code == 200
    assert "confirmation_token" not in item
    assert "normalized_arguments" not in item
    assert confirmed.status_code == 200
    assert confirmed.json()["action"]["status"] == "SUCCEEDED"


@pytest.mark.asyncio
async def test_pending_action_reissue_returns_one_new_token_and_safe_projection() -> None:
    _repository, conversation_id, old_token, pending = _pending_client_state()
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/pending-actions/"
            f"{pending.action.action_id}/reissue",
            headers=headers,
            json={"expected_version": 2},
        )

    body = response.json()
    assert response.status_code == 200
    assert body["confirmation_token"] != old_token
    assert body["action"]["version"] == 3
    encoded = json.dumps(body, ensure_ascii=False)
    assert "token_sha256" not in encoded
    assert pending.action.token_sha256 not in encoded


@pytest.mark.asyncio
async def test_sse_tool_events_and_failures_are_bounded() -> None:
    model = _Model(
        [
            ModelResponse(
                tool_calls=(
                    ModelToolCall(
                        id="call_search",
                        name="tp_capability_search",
                        arguments=json.dumps({"query": "positions"}),
                    ),
                )
            ),
            ModelResponse(text="工具完成"),
        ]
    )
    _repository, conversation_id = _client_state(enabled=True, model=model)
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            headers=headers,
            json={"content": "工具问题"},
        )
    events = [
        line.removeprefix("event: ")
        for line in response.text.splitlines()
        if line.startswith("event: ")
    ]
    assert events == [
        "message_started",
        "tool_started",
        "tool_finished",
        "text_delta",
        "completed",
    ]

    failure_model = _FailureModel([])
    failure_repository, conversation_id = _client_state(enabled=True, model=failure_model)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        failed = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            headers=headers,
            json={"content": "失败问题"},
        )
    assert "failed" in failed.text
    assert "secret.example" not in failed.text
    assert "api_key=secret" not in failed.text
    failed_turn = next(iter(failure_repository.turns.values()))
    assert failed_turn.status is AgentTurnStatus.FAILED
    failed_payload = next(item for item in failed.text.split("\n\n") if "event: failed" in item)
    assert json.loads(failed_payload.split("data: ", 1)[1])["turn_id"] == failed_turn.turn_id

    rate_model = _RateLimitFailureModel([])
    rate_repository, conversation_id = _client_state(enabled=True, model=rate_model)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        limited = await client.post(
            f"/api/agent/conversations/{conversation_id}/messages/stream",
            headers=headers,
            json={"content": "限流问题"},
        )
    limited_payload = next(item for item in limited.text.split("\n\n") if "event: failed" in item)
    limited_wire = json.loads(limited_payload.split("data: ", 1)[1])
    assert limited_wire["notification"]["code"] == "PROVIDER_RATE_LIMIT_ERROR"
    assert limited_wire["notification"]["http_status"] == 429
    assert limited_wire["notification"]["retryable"] is True
    assert limited_wire["notification"]["attempts"] == 2
    assert "must-not-export" not in limited.text
    persisted = next(iter(rate_repository.turns.values()))
    assert persisted.error_http_status == 429


@pytest.mark.asyncio
async def test_stream_disconnect_does_not_cancel_durable_turn() -> None:
    model = _Model([ModelResponse(text="断线后仍完成")])
    repository, conversation_id = _client_state(enabled=True, model=model)
    state = api.app.state.agent_runtime_state
    runtime = state.runtime
    assert runtime is not None
    stream = _event_stream(
        runtime,
        AgentTurnRequest(
            conversation_id=conversation_id,
            owner_principal=AGENT_OWNER_PRINCIPAL,
            channel=AgentChannel.CONSOLE,
            content="断线问题",
        ),
    )
    first = await anext(stream)
    assert b"message_started" in first
    await stream.aclose()
    await asyncio.sleep(0)
    assert [item.role.value for item in repository.messages[conversation_id]] == [
        "USER",
        "ASSISTANT",
    ]


@pytest.mark.asyncio
async def test_same_conversation_turns_are_serialized() -> None:
    model = _Model([ModelResponse(text="第一"), ModelResponse(text="第二")])
    repository, conversation_id = _client_state(enabled=True, model=model)
    runtime = api.app.state.agent_runtime_state.runtime
    assert runtime is not None
    await asyncio.gather(
        runtime.run_turn(
            AgentTurnRequest(
                conversation_id=conversation_id,
                owner_principal=AGENT_OWNER_PRINCIPAL,
                channel=AgentChannel.CONSOLE,
                content="一",
            )
        ),
        runtime.run_turn(
            AgentTurnRequest(
                conversation_id=conversation_id,
                owner_principal=AGENT_OWNER_PRINCIPAL,
                channel=AgentChannel.CONSOLE,
                content="二",
            )
        ),
    )
    assert [item.role.value for item in repository.messages[conversation_id]] == [
        "USER",
        "ASSISTANT",
        "USER",
        "ASSISTANT",
    ]


def test_chart_artifact_route_is_png_only_and_traversal_safe(
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)
    root = tmp_path / "data" / "artifacts" / "technical"
    root.mkdir(parents=True)
    (root / "req_1.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    response = get_agent_chart_artifact("req_1.png")
    assert response.media_type == "image/png"
    assert response.path is not None and str(response.path).endswith("req_1.png")

    from fastapi import HTTPException

    with pytest.raises(HTTPException) as traversal:
        get_agent_chart_artifact("../secret.png")
    assert traversal.value.status_code == 404
    with pytest.raises(HTTPException) as missing:
        get_agent_chart_artifact("missing.png")
    assert missing.value.status_code == 404


def test_research_request_policy_and_receipt_are_closed() -> None:
    from pydantic import ValidationError

    from application.services.copilot_research_budget import ResearchBudget
    from interfaces.console.agent_api import SendMessageRequest, _safe_model_receipt

    for values in (
        {"research_max_seconds": 29},
        {"research_max_tool_calls": 49},
        {"research_max_model_calls": 0},
    ):
        with pytest.raises(ValidationError):
            SendMessageRequest(content="Synthetic research", research_mode="research", **values)
    policy = (
        ResearchBudget(mode="research", max_seconds=60, max_model_calls=2, max_tool_calls=2)
        .snapshot()
        .model_dump()
    )
    safe, _ = _safe_model_receipt(json.dumps({"research": policy}))
    assert safe["research"]["mode"] == "research"
    policy["private_prompt"] = "must not appear"
    safe, _ = _safe_model_receipt(json.dumps({"research": policy}))
    assert safe["research"] is None
    assert "must not appear" not in json.dumps(safe)


def test_failed_research_replay_keeps_saved_reads_and_unknown_usage() -> None:
    from application.services.copilot_research_budget import ResearchBudget
    from interfaces.console.agent_api import _replay_turn_events

    repository, cid = _client_state(enabled=False)
    now = datetime.now(UTC)
    policy = (
        ResearchBudget(mode="research", max_seconds=60, max_model_calls=2, max_tool_calls=2)
        .snapshot()
        .model_dump()
    )
    repository.append_message(
        AgentMessage(
            message_id="research_user",
            conversation_id=cid,
            role=AgentMessageRole.USER,
            content="Synthetic private question",
            created_at=now,
            model_receipt_json=json.dumps({"research": policy}),
        )
    )
    repository.append_tool_receipt(
        DurableReceipt(
            receipt_id="saved_read",
            conversation_id=cid,
            capability="portfolio_get",
            operation="positions",
            arguments_sha256="a" * 64,
            request_id="req_saved",
            message_id="research_user",
            created_at=now,
        )
    )
    turn = AgentTurn(
        turn_id="research_failed",
        conversation_id=cid,
        user_message_id="research_user",
        channel=AgentChannel.CONSOLE,
        status=AgentTurnStatus.FAILED,
        started_at=now,
        updated_at=now,
        completed_at=now,
        error_code="PROVIDER_TIMEOUT_ERROR",
    )
    events = _replay_turn_events(repository, turn)
    research = next(e.data["research"] for e in events if e.type == "research_progress")
    assert research["completed_reads"] == 1
    assert research["steps"][0]["status"] == "COMPLETED"
    assert research["usage_complete"] is False
    assert "MODEL_PROGRESS_UNAVAILABLE" in research["gaps"]
    assert "Synthetic private question" not in json.dumps(research)


class _SSEDeliveryRuntime:
    """Pause a real async event producer while the delivery stream disconnects."""

    def __init__(self, *, queued_deltas: int = 0, later_deltas: int = 0) -> None:
        self.resume = asyncio.Event()
        self.completed = asyncio.Event()
        self.queued_deltas = queued_deltas
        self.later_deltas = later_deltas
        self.cancelled = False
        self.persisted: list[str] = []

    async def run_turn(self, turn: AgentTurnRequest, *, event_sink: Any) -> None:
        try:
            await event_sink(AgentTurnEvent(type="message_started", data={"fixture": True}))
            for idx in range(self.queued_deltas):
                await event_sink(AgentTurnEvent(type="text_delta", data={"text": f"queued {idx}"}))
            await self.resume.wait()
            for idx in range(self.later_deltas):
                await event_sink(AgentTurnEvent(type="text_delta", data={"text": f"later {idx}"}))
            self.persisted.append("durable turn completed")
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        finally:
            self.completed.set()


def _capture_sse_queues(monkeypatch: pytest.MonkeyPatch) -> list[asyncio.Queue[Any]]:
    queues: list[asyncio.Queue[Any]] = []

    class _ObservedQueue(asyncio.Queue[Any]):
        def __init__(self) -> None:
            super().__init__()
            queues.append(self)

    monkeypatch.setattr("interfaces.console.agent_api.asyncio.Queue", _ObservedQueue)
    return queues


def _sse_fixture_turn() -> AgentTurnRequest:
    return AgentTurnRequest(
        conversation_id="conv_fixture",
        owner_principal=AGENT_OWNER_PRINCIPAL,
        channel=AgentChannel.CONSOLE,
        content="fixture",
    )


@pytest.mark.asyncio
async def test_stream_disconnect_releases_pending_delivery_without_cancelling_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queues = _capture_sse_queues(monkeypatch)
    runtime = _SSEDeliveryRuntime(queued_deltas=3)
    stream = _event_stream(runtime, _sse_fixture_turn())  # type: ignore[arg-type]
    first = await anext(stream)
    try:
        assert b"message_started" in first
        assert len(queues) == 1 and queues[0].qsize() == 3
        await stream.aclose()
        assert queues[0].qsize() == 0
        assert runtime.completed.is_set() is False
        assert runtime.cancelled is False
    finally:
        await stream.aclose()
        runtime.resume.set()
        await asyncio.wait_for(runtime.completed.wait(), timeout=1.0)

    assert runtime.persisted == ["durable turn completed"]
    assert runtime.cancelled is False
    assert queues[0].qsize() == 0


@pytest.mark.asyncio
async def test_stream_disconnect_drops_later_delivery_but_completes_durable_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queues = _capture_sse_queues(monkeypatch)
    runtime = _SSEDeliveryRuntime(later_deltas=10000)
    stream = _event_stream(runtime, _sse_fixture_turn())  # type: ignore[arg-type]
    await anext(stream)
    await stream.aclose()
    runtime.resume.set()
    await asyncio.wait_for(runtime.completed.wait(), timeout=1.0)

    assert runtime.persisted == ["durable turn completed"]
    assert runtime.cancelled is False
    assert queues[0].qsize() == 0


@pytest.mark.asyncio
async def test_connected_stream_still_delivers_events_and_finishes() -> None:
    runtime = _SSEDeliveryRuntime(queued_deltas=1, later_deltas=2)
    runtime.resume.set()
    stream = _event_stream(runtime, _sse_fixture_turn())  # type: ignore[arg-type]

    async def read() -> list[bytes]:
        return [chunk async for chunk in stream]

    chunks = await asyncio.wait_for(read(), timeout=1.0)

    assert len(chunks) == 4
    assert b"event: message_started" in chunks[0]
    assert all(b"event: text_delta" in chunk for chunk in chunks[1:])
    assert b"queued 0" in chunks[1]
    assert b"later 1" in chunks[-1]
    assert runtime.persisted == ["durable turn completed"]
    assert runtime.cancelled is False


def _scoped_api_context():
    from application.dto.association_suggestions import AssociationContext

    return AssociationContext.model_validate(
        {
            "subject_id": "case_scoped",
            "owner_principal": AGENT_OWNER_PRINCIPAL,
            "source": {
                "kind": "EVIDENCE",
                "source_id": "evidence_01900000-0000-7000-8000-000000000001",
            },
            "source_locator": {"kind": "EVIDENCE_TEXT", "fingerprint": "a" * 64},
            "source_reviewed_as_of": "2026-01-01T00:00:00Z",
            "targets": [
                {
                    "target_index": 1,
                    "thesis_id": "thesis_scoped",
                    "thesis_revision_id": "revision_scoped",
                    "revision_no": 1,
                    "assumption_id": "assumption_scoped",
                    "fingerprint": "b" * 64,
                }
            ],
            "material_fingerprint": "c" * 64,
        }
    )


def _seed_association_api(repository, conversation_id):
    from application.dto.association_runtime import (
        AssociationRequestReceipt,
        AssociationResultReceipt,
    )
    from application.dto.association_suggestions import AssociationSuggestionEnvelope
    from application.services.agent_answer_protocol import render_agent_answer
    from application.services.association_finalization import association_answer

    context = _scoped_api_context()
    origin = AssociationRequestReceipt(
        context=context,
        provider_id="default",
        model="scoped-model",
        private_content_authorized=True,
    )
    result = AssociationResultReceipt(
        context=context,
        provider_id="default",
        model="scoped-model",
        user_message_id="scoped_user",
        turn_id="scoped_turn",
        result=AssociationSuggestionEnvelope.model_validate(
            {
                "suggestions": [
                    {
                        "target_index": 1,
                        "stance": "uncertain",
                        "rationale": "Synthetic rationale",
                        "limitations": "Limited source",
                    }
                ],
                "explanation": "Review needed",
            }
        ),
    )
    now = datetime.now(UTC)
    for identifier, role, receipt in [
        ("scoped_user", AgentMessageRole.USER, origin),
        ("scoped_answer", AgentMessageRole.ASSISTANT, result),
    ]:
        repository.append_message(
            AgentMessage(
                message_id=identifier,
                conversation_id=conversation_id,
                role=role,
                channel=AgentChannel.CONSOLE,
                content=(
                    render_agent_answer(association_answer(result.result, context))
                    if role is AgentMessageRole.ASSISTANT
                    else "Synthetic selected text"
                ),
                external_message_ref=f"association:{identifier}",
                model_receipt_json=json.dumps({"association": receipt.model_dump(mode="json")}),
                created_at=now,
            )
        )
    repository.create_turn(
        AgentTurn(
            turn_id="scoped_turn",
            conversation_id=conversation_id,
            user_message_id="scoped_user",
            assistant_message_id="scoped_answer",
            channel=AgentChannel.CONSOLE,
            status=AgentTurnStatus.COMPLETED,
            model_id="default",
            model="scoped-model",
            started_at=now,
            updated_at=now,
            completed_at=now,
        )
    )
    return context


@pytest.mark.asyncio
async def test_association_result_api_requires_owned_complete_exact_receipts_and_revalidates(
    monkeypatch,
):
    from domain.common.errors import DataContractError

    repository, conversation_id = _client_state(enabled=False)
    context = _seed_association_api(repository, conversation_id)
    calls = []

    def draft(saved, index, owner):
        calls.append((saved, index, owner))
        return {"action": "create", "subject_id": saved.subject_id}

    service = SimpleNamespace(draft_for_result=draft)
    monkeypatch.setattr(
        api.app.state,
        "container",
        SimpleNamespace(services=SimpleNamespace(association_suggestions=service)),
        raising=False,
    )
    route = (
        f"/api/agent/conversations/{conversation_id}/messages/scoped_answer/association-suggestions"
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api.app), base_url="http://127.0.0.1:8765"
    ) as client:
        response = await client.get(route, params={"subject_id": "case_scoped"})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["targets"][0]["available"] is True
        assert calls == [(context, 1, AGENT_OWNER_PRINCIPAL)]
        assert (await client.get(route, params={"subject_id": "another"})).status_code == 409
        assert (
            await client.get(route, params={"subject_id": "case_scoped", "target_index": 2})
        ).status_code == 409

        def changed(*args):
            raise DataContractError("Private exception details must not be returned")

        service.draft_for_result = changed
        unavailable = await client.get(
            route, params={"subject_id": "case_scoped", "target_index": 1}
        )
        assert unavailable.json()["data"]["targets"] == [
            {
                "target_index": 1,
                "available": False,
                "draft": None,
                "reason": "ASSOCIATION_CONTEXT_CHANGED",
            }
        ]
        turn = repository.turns["scoped_turn"]
        repository.turns[turn.turn_id] = replace(turn, status=AgentTurnStatus.FAILED)
        assert (await client.get(route, params={"subject_id": "case_scoped"})).status_code == 409
        repository.turns[turn.turn_id] = turn
        assistant = repository.messages[conversation_id][1]
        repository.messages[conversation_id][1] = replace(assistant, content="Contradictory answer")
        assert (await client.get(route, params={"subject_id": "case_scoped"})).status_code == 409
        repository.messages[conversation_id][1] = assistant
        original = repository.messages[conversation_id][0]
        repository.messages[conversation_id][0] = replace(original, model_receipt_json=None)
        assert (await client.get(route, params={"subject_id": "case_scoped"})).status_code == 409


def test_association_request_api_strict_consent_and_unavailable_projection():
    from interfaces.console.agent_api import SendMessageRequest, _message_wire

    base = dict(
        content="Explicit selected text",
        association_context_token="token",
        research_mode="research",
        model_id="default",
        model="model",
        private_content_authorized=True,
    )
    SendMessageRequest.model_validate(base)
    for patch in [
        {"model_id": "auto"},
        {"private_content_authorized": "true"},
        {"private_content_authorized": False},
        {"model": "model-contributor"},
        {"ephemeral_context": {"selection": "extra"}},
        {"question_context_token": "question"},
    ]:
        with pytest.raises(ValueError):
            SendMessageRequest.model_validate(base | patch)
    message = AgentMessage(
        message_id="scoped_user",
        conversation_id="conversation",
        role=AgentMessageRole.USER,
        content="Private selected text",
        channel=AgentChannel.CONSOLE,
        external_message_ref="association:scoped_user",
        created_at=datetime.now(UTC),
    )
    assert _message_wire(message)["model_receipt"]["association"] == {"kind": "unavailable"}


@pytest.mark.asyncio
async def test_association_retry_restores_exact_saved_policy_and_missing_binding_fails(monkeypatch):
    from application.services.copilot_research_budget import ResearchBudget

    model = _Model(
        [
            ModelResponse(
                text=json.dumps({"suggestions": [], "explanation": "No eligible suggestion"}),
                model="scoped-model",
                finish_reason="stop",
            )
        ]
    )
    model.model = "scoped-model"
    repository, conversation_id = _client_state(enabled=True, model=model)
    context = _seed_association_api(repository, conversation_id)
    repository.messages[conversation_id].pop()
    original = repository.messages[conversation_id][0]
    saved = json.loads(original.model_receipt_json)
    saved["research"] = (
        ResearchBudget(mode="research", max_seconds=90, max_model_calls=1, max_tool_calls=1)
        .snapshot()
        .model_dump()
    )
    repository.messages[conversation_id][0] = replace(
        original, model_receipt_json=json.dumps(saved)
    )
    old_turn = repository.turns["scoped_turn"]
    repository.turns["scoped_turn"] = replace(
        old_turn, status=AgentTurnStatus.FAILED, assistant_message_id=None
    )
    calls = []

    def restore(bound, prompt, owner):
        calls.append((bound, prompt, owner))
        return {"association_context_token": "restored-token"}

    def resolve(token, prompt, owner):
        assert (
            token == "restored-token"
            and prompt == original.content
            and owner == AGENT_OWNER_PRINCIPAL
        )
        return context

    service = SimpleNamespace(restore=restore, resolve=resolve)
    runtime = api.app.state.agent_runtime_state.runtime
    runtime._association_suggestions = service
    monkeypatch.setattr(
        api.app.state,
        "container",
        SimpleNamespace(services=SimpleNamespace(association_suggestions=service)),
        raising=False,
    )
    route = f"/api/agent/conversations/{conversation_id}/turns/scoped_turn/retry"
    headers = {"X-Trading-Partner-Console-Token": "test-token"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api.app), base_url="http://127.0.0.1:8765"
    ) as client:
        retried = await client.post(route, headers=headers)
        assert retried.status_code == 200 and "event: completed" in retried.text
        assert calls == [(context, original.content, AGENT_OWNER_PRINCIPAL)]
        assert len(model.requests) == 1 and model.requests[0].model == "scoped-model"
        scoped = json.loads(repository.messages[conversation_id][-1].model_receipt_json)[
            "association"
        ]
        assert scoped["context"] == context.model_dump(mode="json")
        # Re-read the original failed turn after losing its receipt: never ordinary Chat.
        repository.messages[conversation_id][0] = replace(original, model_receipt_json=None)
        assert (await client.post(route, headers=headers)).status_code == 409
        assert len(model.requests) == 1


@pytest.mark.asyncio
async def test_association_disconnect_keeps_completed_durable_turn():
    from interfaces.console.agent_api import _replay_turn_events

    model = _Model(
        [
            ModelResponse(
                text=json.dumps({"suggestions": [], "explanation": "No eligible suggestion"}),
                model="scoped-model",
                finish_reason="stop",
            )
        ]
    )
    model.model = "scoped-model"
    repository, conversation_id = _client_state(enabled=True, model=model)
    runtime = api.app.state.agent_runtime_state.runtime
    runtime._association_suggestions = SimpleNamespace(resolve=lambda *_args: _scoped_api_context())
    stream = _event_stream(
        runtime,
        AgentTurnRequest(
            conversation_id=conversation_id,
            owner_principal=AGENT_OWNER_PRINCIPAL,
            channel=AgentChannel.CONSOLE,
            content="Synthetic selected prompt",
            model_id="default",
            model="scoped-model",
            research_mode="research",
            association_context_token="token",
            private_content_authorized=True,
        ),
    )
    assert b"message_started" in await anext(stream)
    await stream.aclose()
    await asyncio.sleep(0)
    turn = repository.latest_turn(conversation_id)
    assert turn.status is AgentTurnStatus.COMPLETED
    assert len(repository.messages[conversation_id]) == 2 and len(model.requests) == 1
    replay = _replay_turn_events(repository, turn)
    assert any(event.type == "completed" for event in replay)
    assert len(model.requests) == 1


def test_association_projection_leaves_ordinary_message_actions_available():
    from interfaces.console.agent_api import _safe_model_receipt

    ordinary, warning = _safe_model_receipt(
        json.dumps({"model": "ordinary-model", "usage": {"input_tokens": 2}})
    )
    assert warning is None and "association" not in ordinary
    malformed, _ = _safe_model_receipt(json.dumps({"association": None}))
    assert malformed["association"] == {"kind": "unavailable"}


@pytest.mark.asyncio
async def test_neon_console_default_and_catalog_are_account_bound(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock

    from test_agy_cli import _PIN, _reply, _settings

    from infrastructure.composition.runtime import build_agent_model_providers
    from infrastructure.providers.llm import agy_cli

    settings = _settings(agent_enabled=True)
    providers = build_agent_model_providers(settings)
    repo, conversation_id = _client_state(enabled=True)
    container = SimpleNamespace(
        settings=settings,
        operations=SimpleNamespace(agent_conversations=repo),
        context=SimpleNamespace(clock=SystemClock(), id_generator=Uuid7IdGenerator()),
        resources=SimpleNamespace(agent_model_providers=providers),
    )
    model = "gemini-4-neon-medium"
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(agy_cli, "account_digest", AsyncMock(return_value=_PIN))
    final = {"answer": "synthetic response", "name": "FINAL_ANSWER", "arguments": "{}"}
    run = AsyncMock(return_value=_reply(final, model))
    monkeypatch.setattr(agy_cli, "run_note_cli", run)
    try:
        state = build_agent_runtime_state(container, CompactCapabilityRegistry())
        assert state.status["default_model_id"] == "agy" and state.status["model"] == model
        assert _PIN not in json.dumps(state.status)
        monkeypatch.setattr(api.app.state, "agent_runtime_state", state)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=api.app), base_url="http://127.0.0.1:8765"
        ) as client:
            catalog = await client.get("/api/agent/providers/agy/models")
            assert len(catalog.json()["models"]) == 4
            assert catalog.json()["api_style"] == "agy_cli"
            assert catalog.json()["default_model"] == model
            assert _PIN not in catalog.text
            response = await client.post(
                f"/api/agent/conversations/{conversation_id}/messages/stream",
                headers={"X-Trading-Partner-Console-Token": "test-token"},
                json={"content": "synthetic input"},
            )
        assert response.status_code == 200 and "synthetic response" in response.text
        assert run.await_count == 1
    finally:
        for adapter in providers.values():
            await adapter.aclose()
