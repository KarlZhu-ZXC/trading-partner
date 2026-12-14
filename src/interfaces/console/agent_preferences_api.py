"""Read and revise owner presentation preferences and enumerate configured models."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from application.services.agent_preferences_service import AgentPreferencesService
from domain.agent.preferences import DEFAULT_AGENT_PREFERENCES, AgentPreferences
from domain.common.errors import TradingPartnerError
from interfaces.console.agent_inputs import (
    ResetAgentPreferencesRequest,
    UpdateAgentPreferencesRequest,
)
from interfaces.console.agent_state import (
    AGENT_OWNER_PRINCIPAL,
    AgentRuntimeState,
    _configured_reasoning_efforts,
    _require_runtime,
    _state,
)
from interfaces.console.agent_wire import (
    _time,
)

router = APIRouter()


def _preferences_wire(value: AgentPreferences | None) -> dict[str, Any]:
    if value is not None:
        return {
            "preferences_id": value.preferences_id,
            **value.as_dict(),
            "created_at": _time(value.created_at) if value.created_at else None,
        }
    return {
        "preferences_id": None,
        "language": "zh-CN",
        "response_density": "standard",
        "preferred_source_codes": [],
        "risk_style": "balanced",
        "default_chart": DEFAULT_AGENT_PREFERENCES["default_chart"],
        "web_background": DEFAULT_AGENT_PREFERENCES["web_background"],
        "version": 0,
        "created_at": None,
        "updated_at": None,
    }


def _require_preferences(state: AgentRuntimeState) -> AgentPreferencesService:
    if state.preferences_service is None:
        raise HTTPException(status_code=503, detail="Copilot preferences are unavailable")
    return state.preferences_service


@router.get("/preferences")
def get_agent_preferences(request: Request) -> dict[str, Any]:
    service = _require_preferences(_state(request))
    return {"preferences": _preferences_wire(service.get(AGENT_OWNER_PRINCIPAL))}


@router.put("/preferences")
def update_agent_preferences(
    request: Request,
    payload: UpdateAgentPreferencesRequest,
) -> dict[str, Any]:
    service = _require_preferences(_state(request))
    patch = payload.model_dump(
        exclude={"expected_version", "idempotency_key", "authorization_note"},
        exclude_none=True,
    )
    try:
        value = service.update(
            AGENT_OWNER_PRINCIPAL,
            patch,
            expected_version=payload.expected_version,
            actor="user",
            idempotency_key=payload.idempotency_key,
            authorization_note=payload.authorization_note,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "Copilot preferences were not updated."},
        ) from None
    return {"preferences": _preferences_wire(value)}


@router.post("/preferences/reset")
def reset_agent_preferences(
    request: Request,
    payload: ResetAgentPreferencesRequest,
) -> dict[str, Any]:
    service = _require_preferences(_state(request))
    try:
        value = service.reset(
            AGENT_OWNER_PRINCIPAL,
            expected_version=payload.expected_version,
            actor="user",
            idempotency_key=payload.idempotency_key,
            authorization_note=payload.authorization_note,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "Copilot preferences were not reset."},
        ) from None
    return {"preferences": _preferences_wire(value)}


@router.get("/preferences/history")
def get_agent_preferences_history(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    service = _require_preferences(_state(request))
    items = service.history(AGENT_OWNER_PRINCIPAL, limit=limit)
    return {
        "items": [
            {
                "revision_id": item.revision_id,
                "operation": item.operation,
                "actor": item.actor,
                "preferences": _preferences_wire(item.preferences),
                "created_at": _time(item.created_at),
            }
            for item in items
        ]
    }


@router.get("/providers/{provider_id}/models")
async def list_agent_provider_models(
    provider_id: str,
    request: Request,
    refresh: bool = False,
) -> dict[str, Any]:
    """Return a bounded, secret-safe model directory for one configured Provider."""

    if re.fullmatch(r"[a-z0-9][a-z0-9._:-]{0,63}", provider_id) is None:
        raise HTTPException(status_code=404, detail="Copilot Provider was not found")
    state = _state(request)
    _require_runtime(state)
    provider = state.model_providers.get(provider_id)
    if provider is None:
        raise HTTPException(status_code=404, detail="Copilot Provider was not found")
    # Local CLI adapters expose public model metadata on the provider itself.
    config = getattr(provider, "config", provider)
    configured_model = getattr(config, "model", None) or getattr(provider, "model", None)
    list_models = getattr(provider, "list_models", None)
    try:
        if callable(list_models):
            catalog = await list_models(force_refresh=refresh)
            raw_items = getattr(catalog, "models", ())
            fetched_at = getattr(catalog, "fetched_at", None)
            cached = bool(getattr(catalog, "cached", False))
        else:
            raw_items = ()
            fetched_at = None
            cached = True
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=502,
            detail={
                "code": error.code,
                "message": "Unable to load the Provider model directory.",
            },
        ) from None
    except Exception:
        raise HTTPException(
            status_code=502,
            detail={
                "code": "AGENT_MODEL_CATALOG_UNAVAILABLE",
                "message": "Unable to load the Provider model directory.",
            },
        ) from None

    fallback_efforts = _configured_reasoning_efforts(provider, config)
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    candidates = tuple(raw_items) or ((configured_model,) if configured_model else ())
    for raw_item in candidates[:200]:
        model_id = raw_item if isinstance(raw_item, str) else getattr(raw_item, "id", None)
        if (
            not isinstance(model_id, str)
            or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}", model_id) is None
            or model_id in seen
        ):
            continue
        raw_efforts = (
            ()
            if isinstance(raw_item, str)
            else getattr(
                raw_item,
                "reasoning_efforts",
                (),
            )
        )
        reasoning_supported = (
            None if isinstance(raw_item, str) else getattr(raw_item, "reasoning_supported", None)
        )
        efforts = (
            ()
            if reasoning_supported is False
            else tuple(value for value in ("low", "medium", "high", "max") if value in raw_efforts)
            or fallback_efforts
        )
        seen.add(model_id)
        items.append(
            {
                "id": model_id,
                "label": model_id,
                "is_default": model_id == configured_model,
                "reasoning_efforts": list(efforts),
            }
        )
    return {
        "provider_id": provider_id,
        "default_model": configured_model,
        "api_style": getattr(config, "api_style", None),
        "reasoning_mode": getattr(config, "reasoning_mode", "none"),
        "native_web_search": getattr(config, "native_web_search", "disabled"),
        "web_search_available": bool(
            state.status.get("web_search_sidecar_available")
            or getattr(config, "native_web_search", "disabled") == "responses_web_search"
        ),
        "fetched_at": _time(fetched_at) if isinstance(fetched_at, datetime) else None,
        "cached": cached,
        "models": items,
    }
