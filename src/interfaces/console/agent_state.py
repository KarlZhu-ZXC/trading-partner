"""Console runtime lifecycle, ownership checks and provider availability."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, NoReturn, cast

from fastapi import HTTPException, Request

from application.ports.agent_attachment_store import AgentAttachmentStore
from application.ports.agent_conversation_repository import AgentConversationRepository
from application.ports.agent_model_provider import AgentModelProvider
from application.ports.telemetry import NOOP_TELEMETRY
from application.services.agent_context_service import AgentContextService
from application.services.agent_conversation_metrics import AgentConversationMetricsService
from application.services.agent_preferences_service import AgentPreferencesService
from application.services.agent_runtime_service import AgentRuntimeService
from bootstrap import ApplicationContainer
from domain.agent.enums import AgentChannel, AgentConversationStatus, AgentTurnStatus
from domain.agent.models import AgentConversation
from domain.common.errors import TradingPartnerError
from interfaces.agent.action_gateway import AgentActionGateway
from interfaces.agent.capability_gateway import AgentCapabilityGateway
from interfaces.agent.prompts import build_agent_system_prompt
from interfaces.capabilities import CompactCapabilityRegistry

AGENT_OWNER_PRINCIPAL = "local-console"
AGENT_CHANNEL = AgentChannel.CONSOLE


@dataclass(frozen=True, slots=True)
class AgentRuntimeState:
    """Lifespan-owned collaborators and secret-safe readiness diagnostics."""

    repository: AgentConversationRepository | None
    context_service: AgentContextService | None
    capability_gateway: AgentCapabilityGateway | None
    runtime: AgentRuntimeService | None
    status: dict[str, Any]
    model_providers: Mapping[str, AgentModelProvider] = field(default_factory=dict)
    attachment_store: AgentAttachmentStore | None = None
    action_gateway: AgentActionGateway | None = None
    preferences_service: AgentPreferencesService | None = None
    metrics_service: AgentConversationMetricsService | None = None


def _diagnostic(code: str, message: str) -> dict[str, str]:
    return {"code": code, "message": message}


def _reconcile_orphaned_agent_turns(
    repository: AgentConversationRepository,
    *,
    clock: Any,
) -> int:
    """Converge pre-start active turns without rerunning any model or tool."""

    reconciled = 0
    conversations = repository.list_conversations(
        AGENT_OWNER_PRINCIPAL,
        include_archived=True,
        limit=500,
    )
    getter = getattr(repository, "latest_turn", None)
    updater = getattr(repository, "update_turn", None)
    if not callable(getter) or not callable(updater):
        return 0
    for conversation in conversations:
        turn = getter(conversation.conversation_id)
        if turn is None or turn.status not in {
            AgentTurnStatus.RUNNING,
            AgentTurnStatus.WAITING_TOOL,
        }:
            continue
        now = clock.now()
        try:
            updater(
                turn.turn_id,
                status=AgentTurnStatus.FAILED,
                expected_version=turn.version,
                error_code="AGENT_TURN_PROCESS_INTERRUPTED",
                completed_at=now,
                now=now,
            )
        except TradingPartnerError:
            continue
        reconciled += 1
    return reconciled


def build_agent_runtime_state(
    container: ApplicationContainer,
    registry: CompactCapabilityRegistry,
) -> AgentRuntimeState:
    """Construct the Console Agent graph without exposing endpoint secrets."""

    settings = getattr(container, "settings", None)
    enabled = bool(getattr(settings, "agent_enabled", False))
    operations = getattr(container, "operations", None)
    repository = cast(
        AgentConversationRepository | None,
        getattr(operations, "agent_conversations", None),
    )
    service_graph = getattr(container, "services", None)
    container_context = getattr(container, "context", None)
    review_item_service = getattr(service_graph, "review_items", None)
    gateway = AgentCapabilityGateway(
        registry,
        review_item_service=review_item_service,
        clock=getattr(container_context, "clock", None),
    )
    context_service: AgentContextService | None = None
    runtime: AgentRuntimeService | None = None
    action_gateway: AgentActionGateway | None = None
    preferences_service: AgentPreferencesService | None = None
    metrics_service = cast(
        AgentConversationMetricsService | None,
        getattr(operations, "agent_metrics", None),
    )
    attachment_store = cast(
        AgentAttachmentStore | None,
        getattr(getattr(container, "resources", None), "agent_attachment_store", None),
    )
    if metrics_service is None and repository is not None:
        metrics_service = AgentConversationMetricsService(repository)
    diagnostics: list[dict[str, str]] = []
    reconciled_turn_count = 0

    if repository is None:
        diagnostics.append(
            _diagnostic(
                "AGENT_RUNTIME_UNAVAILABLE",
                "Copilot conversation storage is unavailable.",
            )
        )
    else:
        context = getattr(container, "context", None)
        clock = getattr(context, "clock", None)
        id_generator = getattr(context, "id_generator", None)
        if clock is None or id_generator is None:
            diagnostics.append(
                _diagnostic(
                    "AGENT_RUNTIME_UNAVAILABLE",
                    "Copilot runtime context is unavailable.",
                )
            )
        else:
            reconciled_turn_count = _reconcile_orphaned_agent_turns(
                repository,
                clock=clock,
            )
            context_service = AgentContextService(
                repository=repository,
                clock=clock,
                id_generator=id_generator,
                attachment_store=attachment_store,
            )
            pending_repository = cast(Any, getattr(operations, "agent_pending_actions", None))
            if pending_repository is not None:
                action_gateway = AgentActionGateway.from_dependencies(
                    repository=pending_repository,
                    registry=registry,
                    clock=clock,
                    id_generator=id_generator,
                    review_item_service=review_item_service,
                )
            preferences_repository = cast(Any, getattr(operations, "agent_preferences", None))
            if preferences_repository is not None:
                preferences_service = AgentPreferencesService(
                    preferences_repository,
                    clock,
                    id_generator,
                )

    resources = getattr(container, "resources", None)
    web_search_sidecar_available = getattr(resources, "agent_web_search_provider", None) is not None
    model_provider = getattr(resources, "agent_model_provider", None)
    raw_model_providers = getattr(resources, "agent_model_providers", {})
    model_providers = dict(raw_model_providers) if isinstance(raw_model_providers, Mapping) else {}
    default_model_id = getattr(settings, "default_agent_llm_id", None)
    if not model_providers and model_provider is not None:
        default_model_id = default_model_id or "default"
        model_providers[default_model_id] = model_provider
    if default_model_id not in model_providers:
        default_model_id = next(iter(model_providers), None)
    if default_model_id is not None:
        model_provider = model_providers.get(default_model_id)
    model_metadata: dict[str, object] = {
        "model": None,
        "default_model_id": None,
        "models": [],
        "providers": [],
        "api_style": None,
        "reasoning_mode": None,
        "native_web_search": None,
        "native_web_extractor": None,
    }
    try:
        configs = getattr(settings, "resolved_agent_llm_configs", {})
        if "agy" in model_providers:
            configs = {"agy": model_providers["agy"], **configs}
        endpoint = (
            configs.get(default_model_id)
            if isinstance(configs, Mapping)
            and default_model_id is not None
            and default_model_id in configs
            else getattr(settings, "resolved_llm_config", None)
        )
        if endpoint is not None:
            model_metadata = {
                "model": getattr(endpoint, "model", None),
                "default_model_id": default_model_id,
                "models": [
                    {
                        "id": model_id,
                        "provider": model_id,
                        "model": getattr(config, "model", None),
                        "api_style": getattr(config, "api_style", None),
                        "reasoning_mode": getattr(config, "reasoning_mode", None),
                        "reasoning_effort": getattr(config, "reasoning_effort", None),
                        "reasoning_efforts": list(
                            _configured_reasoning_efforts(model_providers[model_id], config)
                        ),
                        "native_web_search": getattr(config, "native_web_search", None),
                        "web_search_available": (
                            web_search_sidecar_available
                            or getattr(config, "native_web_search", "disabled")
                            == "responses_web_search"
                        ),
                        "is_default": model_id == default_model_id,
                    }
                    for model_id, config in configs.items()
                    if model_id in model_providers
                ]
                if isinstance(configs, Mapping) and configs
                else [
                    {
                        "id": default_model_id or "default",
                        "provider": default_model_id or "default",
                        "model": getattr(endpoint, "model", None),
                        "api_style": getattr(endpoint, "api_style", None),
                        "reasoning_mode": getattr(endpoint, "reasoning_mode", None),
                        "reasoning_effort": getattr(endpoint, "reasoning_effort", None),
                        "reasoning_efforts": list(
                            _configured_reasoning_efforts(model_provider, endpoint)
                        ),
                        "native_web_search": getattr(endpoint, "native_web_search", None),
                        "web_search_available": (
                            web_search_sidecar_available
                            or getattr(endpoint, "native_web_search", "disabled")
                            == "responses_web_search"
                        ),
                        "is_default": True,
                    }
                ],
                "api_style": getattr(endpoint, "api_style", None),
                "reasoning_mode": getattr(endpoint, "reasoning_mode", None),
                "native_web_search": getattr(endpoint, "native_web_search", None),
                "native_web_extractor": getattr(endpoint, "native_web_extractor", None),
            }
            model_metadata["providers"] = model_metadata["models"]
    except Exception:  # noqa: BLE001 - diagnostics must remain secret-safe
        model_metadata = {
            "model": None,
            "default_model_id": None,
            "models": [],
            "providers": [],
            "api_style": None,
            "reasoning_mode": None,
            "native_web_search": None,
            "native_web_extractor": None,
        }
    if not enabled:
        diagnostics.append(
            _diagnostic(
                "AGENT_DISABLED",
                "Console Agent is disabled by configuration.",
            )
        )
    elif model_provider is None:
        diagnostics.append(
            _diagnostic(
                "AGENT_CONFIGURATION_UNAVAILABLE",
                "Console Agent is enabled but no configured model endpoint is available.",
            )
        )
    elif context_service is not None:
        assert repository is not None
        runtime = AgentRuntimeService(
            repository=repository,
            context_service=context_service,
            model_provider=model_provider,
            model_providers=model_providers,
            default_model_id=default_model_id or "default",
            tool_gateway=gateway,
            clock=cast(Any, getattr(getattr(container, "context", None), "clock", None)),
            id_generator=cast(
                Any,
                getattr(getattr(container, "context", None), "id_generator", None),
            ),
            system_prompt=build_agent_system_prompt(),
            pending_action_gateway=action_gateway,
            attachment_store=attachment_store,
            web_search_provider=getattr(
                container.resources,
                "agent_web_search_provider",
                None,
            ),
            preferences_service=preferences_service,
            question_research=getattr(
                getattr(container, "services", None), "question_research", None
            ),
            association_suggestions=getattr(
                getattr(container, "services", None), "association_suggestions", None
            ),
            telemetry=getattr(container.context, "telemetry", NOOP_TELEMETRY),
            turn_lock_factory=cast(
                Any,
                getattr(getattr(container, "resources", None), "agent_turn_lock_factory", None),
            ),
        )

    if diagnostics:
        state = "DISABLED" if not enabled else "UNAVAILABLE"
        available = False
    else:
        state = "READY"
        available = True
    status = {
        "channel": AGENT_CHANNEL.value,
        "owner_principal": AGENT_OWNER_PRINCIPAL,
        "enabled": enabled,
        "available": available,
        "state": state,
        "diagnostics": diagnostics,
        "model_configured": model_provider is not None,
        "web_search_sidecar_available": web_search_sidecar_available,
        **model_metadata,
        "read_capability_count": sum(
            1 for descriptor in gateway.descriptors() if descriptor.auto_allowed
        ),
        "reconciled_turn_count": reconciled_turn_count,
    }
    return AgentRuntimeState(
        repository=repository,
        context_service=context_service,
        capability_gateway=gateway,
        runtime=runtime,
        model_providers=model_providers,
        attachment_store=attachment_store,
        action_gateway=action_gateway,
        preferences_service=preferences_service,
        metrics_service=metrics_service,
        status=status,
    )


def unavailable_agent_state(*, code: str, message: str) -> AgentRuntimeState:
    """Return a status-only state when composition cannot load configuration."""

    return AgentRuntimeState(
        repository=None,
        context_service=None,
        capability_gateway=None,
        runtime=None,
        action_gateway=None,
        preferences_service=None,
        metrics_service=None,
        attachment_store=None,
        status={
            "channel": AGENT_CHANNEL.value,
            "owner_principal": AGENT_OWNER_PRINCIPAL,
            "enabled": False,
            "available": False,
            "state": "UNAVAILABLE",
            "diagnostics": [_diagnostic(code, message)],
            "model_configured": False,
            "model": None,
            "default_model_id": None,
            "models": [],
            "providers": [],
            "api_style": None,
            "reasoning_mode": None,
            "native_web_search": None,
            "native_web_extractor": None,
            "read_capability_count": 0,
        },
    )


def _state(request: Request) -> AgentRuntimeState:
    state = getattr(request.app.state, "agent_runtime_state", None)
    if isinstance(state, AgentRuntimeState):
        return state
    return unavailable_agent_state(
        code="AGENT_RUNTIME_UNAVAILABLE",
        message="Console Agent runtime is not initialized.",
    )


def _raise_unavailable(state: AgentRuntimeState, *, write: bool) -> NoReturn:
    diagnostics = state.status.get("diagnostics")
    first_code = (
        diagnostics[0].get("code")
        if isinstance(diagnostics, list) and diagnostics and isinstance(diagnostics[0], dict)
        else None
    )
    if state.status.get("state") == "DISABLED" or first_code == "AGENT_DISABLED":
        code = "AGENT_DISABLED"
        message = "Console Agent is disabled by configuration."
    elif first_code == "AGENT_RUNTIME_UNAVAILABLE":
        code = "AGENT_RUNTIME_UNAVAILABLE"
        message = "Console Agent runtime is not initialized."
    else:
        code = "AGENT_CONFIGURATION_UNAVAILABLE"
        message = "Console Agent is not available because its model endpoint is not configured."
    # Reads of durable history remain available while disabled.  Creation and
    # turns are writes to the Agent conversation boundary and fail clearly.
    raise HTTPException(
        status_code=503,
        detail={"code": code, "message": message, "write": write},
    )


def _require_repository(state: AgentRuntimeState) -> AgentConversationRepository:
    repository = state.repository
    if repository is None:
        _raise_unavailable(state, write=False)
    return repository


def _require_runtime(state: AgentRuntimeState) -> AgentRuntimeService:
    if state.runtime is None:
        _raise_unavailable(state, write=True)
    return state.runtime


def _owned_conversation(
    request: Request,
    conversation_id: str,
    *,
    active: bool = False,
) -> AgentConversation:
    state = _state(request)
    repository = _require_repository(state)
    conversation = repository.get_conversation(conversation_id)
    # Return not-found for a principal mismatch so the local Console cannot
    # enumerate another channel/principal's conversations by timing.
    if conversation is None or conversation.owner_principal != AGENT_OWNER_PRINCIPAL:
        raise HTTPException(status_code=404, detail="Copilot conversation was not found")
    if active and conversation.status is not AgentConversationStatus.ACTIVE:
        raise HTTPException(status_code=409, detail="Copilot conversation is archived")
    return conversation


def _require_action_gateway(state: AgentRuntimeState) -> AgentActionGateway:
    _require_runtime(state)
    if state.action_gateway is None:
        _raise_unavailable(state, write=True)
    return state.action_gateway


def _reasoning_efforts_for_mode(mode: object) -> tuple[str, ...]:
    if mode == "thinking":
        return ("high", "max")
    if mode == "effort":
        return ("low", "medium", "high", "max")
    return ()


def _configured_reasoning_efforts(provider: object, config: object) -> tuple[str, ...]:
    configured = getattr(provider, "configured_reasoning_efforts", None)
    if configured is not None:
        return tuple(configured)
    return _reasoning_efforts_for_mode(getattr(config, "reasoning_mode", "none"))
