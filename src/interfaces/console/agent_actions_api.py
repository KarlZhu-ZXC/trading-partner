"""Owner-bound pending action reads and exact confirmation, rejection and reissue."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder

from application.services.agent_pending_action_service import pending_action_wire
from domain.common.errors import TradingPartnerError
from interfaces.agent.action_gateway import AgentActionGateway
from interfaces.console.agent_inputs import (
    PendingActionDecisionRequest,
    PendingActionReissueRequest,
)
from interfaces.console.agent_state import (
    AGENT_CHANNEL,
    AGENT_OWNER_PRINCIPAL,
    _owned_conversation,
    _require_action_gateway,
    _state,
)

router = APIRouter()


@router.get("/conversations/{conversation_id}/pending-actions")
def list_agent_pending_actions(
    conversation_id: str,
    request: Request,
    include_terminal: bool = False,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    _owned_conversation(request, conversation_id)
    gateway = _require_action_gateway(_state(request))
    values = gateway.list(
        conversation_id,
        channel=AGENT_CHANNEL,
        principal=AGENT_OWNER_PRINCIPAL,
        include_terminal=include_terminal,
        limit=limit,
    )
    return {"count": len(values), "items": [pending_action_wire(item) for item in values]}


def _pending_action_conversation(
    request: Request,
    conversation_id: str,
    action_id: str,
) -> AgentActionGateway:
    _owned_conversation(request, conversation_id, active=True)
    gateway = _require_action_gateway(_state(request))
    action = gateway.get(action_id)
    if (
        action is None
        or action.conversation_id != conversation_id
        or action.channel is not AGENT_CHANNEL
        or action.principal != AGENT_OWNER_PRINCIPAL
    ):
        raise HTTPException(status_code=404, detail="Copilot pending action was not found")
    return gateway


@router.post("/conversations/{conversation_id}/pending-actions/{action_id}/reissue")
def reissue_agent_pending_action(
    conversation_id: str,
    action_id: str,
    request: Request,
    payload: PendingActionReissueRequest,
) -> dict[str, Any]:
    gateway = _pending_action_conversation(request, conversation_id, action_id)
    try:
        proposal = gateway.reissue_confirmation(
            action_id=action_id,
            conversation_id=conversation_id,
            expected_version=payload.expected_version,
            channel=AGENT_CHANNEL,
            principal=AGENT_OWNER_PRINCIPAL,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "Pending action changed or is no longer valid."},
        ) from None
    # The opaque token is returned exactly once.  ``pending_action_wire`` is
    # intentionally token/hash-free and remains safe to cache in the Console.
    return {
        "action": pending_action_wire(proposal.action),
        "confirmation_token": proposal.confirmation_token,
    }


@router.post("/conversations/{conversation_id}/pending-actions/{action_id}/confirm")
async def confirm_agent_pending_action(
    conversation_id: str,
    action_id: str,
    request: Request,
    payload: PendingActionDecisionRequest,
) -> dict[str, Any]:
    gateway = _pending_action_conversation(request, conversation_id, action_id)
    try:
        result = await gateway.confirm(
            action_id=action_id,
            token=payload.confirmation_token,
            expected_version=payload.expected_version,
            channel=AGENT_CHANNEL,
            principal=AGENT_OWNER_PRINCIPAL,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "Pending action changed or is no longer valid."},
        ) from None
    return {"action": pending_action_wire(result.action), "result": jsonable_encoder(result.result)}


@router.post("/conversations/{conversation_id}/pending-actions/{action_id}/reject")
def reject_agent_pending_action(
    conversation_id: str,
    action_id: str,
    request: Request,
    payload: PendingActionDecisionRequest,
) -> dict[str, Any]:
    gateway = _pending_action_conversation(request, conversation_id, action_id)
    try:
        action = gateway.reject(
            action_id=action_id,
            token=payload.confirmation_token,
            expected_version=payload.expected_version,
            channel=AGENT_CHANNEL,
            principal=AGENT_OWNER_PRINCIPAL,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "Pending action changed or is no longer valid."},
        ) from None
    return {"action": pending_action_wire(action)}
