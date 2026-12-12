"""Loopback Console adapter for the Shared Agent Runtime.

This module owns only the HTTP/channel boundary.  The model loop, operation
policy, durable conversation store, and provider routing remain behind their
application ports.  ``tp_*`` names are private model tools and never become
FastAPI or MCP routes.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import ValidationError

from application.dto.agent import (
    AgentTurnEvent,
    AgentTurnRequest,
)
from application.dto.association_runtime import (
    AssociationRequestReceipt,
    AssociationResultReceipt,
    has_association_marker,
)
from application.dto.copilot_research import CopilotResearchReceipt
from application.ports.agent_conversation_repository import AgentConversationRepository
from application.services.agent_answer_protocol import render_agent_answer
from application.services.agent_failure_notice import agent_failure_notice
from application.services.agent_runtime_service import AgentRuntimeService
from application.services.association_finalization import association_answer
from bootstrap import ApplicationContainer
from domain.agent.attachments import (
    AgentImageAttachment,
)
from domain.agent.enums import AgentTurnStatus
from domain.agent.models import AgentMessage, AgentToolReceipt, AgentTurn
from domain.common.errors import TradingPartnerError
from interfaces.console.agent_actions_api import router as actions_router
from interfaces.console.agent_inputs import (
    ArchiveConversationRequest,
    CreateConversationRequest,
    EphemeralContextRequest,
    PendingActionDecisionRequest,
    PendingActionReissueRequest,
    SendMessageRequest,
)
from interfaces.console.agent_preferences_api import list_agent_provider_models
from interfaces.console.agent_preferences_api import router as preferences_router
from interfaces.console.agent_state import (
    AGENT_CHANNEL,
    AGENT_OWNER_PRINCIPAL,
    AgentRuntimeState,
    _owned_conversation,
    _raise_unavailable,
    _require_repository,
    _require_runtime,
    _state,
    build_agent_runtime_state,
    unavailable_agent_state,
)
from interfaces.console.agent_wire import (
    _conversation_wire,
    _latest_turn_wire,
    _message_wire,
    _receipt_wire,
    _safe_model_receipt,
    _turn_wire,
)

_SAFE_ARTIFACT_NAME = re.compile(r"^[A-Za-z0-9._-]+\.png$")


router = APIRouter(prefix="/api/agent", tags=["agent"])


@router.get("/status")
def agent_status(request: Request) -> dict[str, Any]:
    """Return readiness without exposing API keys, credentials, or endpoint URLs."""

    from interfaces.cli.agent import supervisor_status_snapshot

    return {
        **dict(_state(request).status),
        "components": supervisor_status_snapshot(),
    }


router.include_router(preferences_router)


@router.get("/artifacts/{artifact_name}")
def get_agent_chart_artifact(artifact_name: str) -> FileResponse:
    """Serve only a PNG below the project-owned technical artifact directory."""

    if _SAFE_ARTIFACT_NAME.fullmatch(artifact_name) is None:
        raise HTTPException(status_code=404, detail="Copilot chart artifact was not found")
    root = (Path.cwd() / "data" / "artifacts" / "technical").resolve()
    candidate = (root / artifact_name).resolve()
    if candidate.parent != root or not candidate.is_file() or candidate.suffix.lower() != ".png":
        raise HTTPException(status_code=404, detail="Copilot chart artifact was not found")
    return FileResponse(candidate, media_type="image/png", filename=artifact_name)


@router.get("/conversations")
def list_agent_conversations(
    request: Request,
    include_archived: bool = False,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    state = _state(request)
    repository = _require_repository(state)
    values = repository.list_conversations(
        AGENT_OWNER_PRINCIPAL,
        include_archived=include_archived,
        limit=limit,
    )
    items: list[dict[str, Any]] = []
    for value in values:
        item = _conversation_wire(value)
        item["latest_turn"] = _latest_turn_wire(repository, value.conversation_id)
        items.append(item)
    return {
        "count": len(values),
        "items": items,
    }


@router.post("/conversations", status_code=201)
def create_agent_conversation(
    request: Request,
    payload: CreateConversationRequest,
) -> dict[str, Any]:
    state = _state(request)
    _require_runtime(state)
    if state.context_service is None:
        _raise_unavailable(state, write=True)
    context_service = state.context_service
    conversation = context_service.create_conversation(
        owner_principal=AGENT_OWNER_PRINCIPAL,
        title=payload.title,
    )
    return {"conversation": _conversation_wire(conversation)}


@router.get("/conversations/{conversation_id}/messages")
def list_agent_messages(
    conversation_id: str,
    request: Request,
    after_sequence: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    conversation = _owned_conversation(request, conversation_id)
    values = _require_repository(_state(request)).list_messages(
        conversation.conversation_id,
        after_sequence=after_sequence,
        limit=limit,
    )
    repository = _require_repository(_state(request))
    return {
        "count": len(values),
        "items": [_message_wire(item) for item in values],
        "latest_turn": _latest_turn_wire(repository, conversation.conversation_id),
    }


@router.get("/conversations/{conversation_id}/attachments/{attachment_id}")
def get_agent_attachment(
    conversation_id: str,
    attachment_id: str,
    request: Request,
) -> Response:
    """Serve one image only after proving it belongs to the owned conversation."""

    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{1,159}", attachment_id) is None:
        raise HTTPException(status_code=404, detail="Copilot attachment was not found")
    conversation = _owned_conversation(request, conversation_id)
    state = _state(request)
    store = state.attachment_store
    if store is None:
        raise HTTPException(status_code=404, detail="Copilot attachment was not found")
    repository = _require_repository(state)
    attachment: AgentImageAttachment | None = None
    after_sequence = 0
    for _page in range(20):
        messages = repository.list_messages(
            conversation.conversation_id,
            after_sequence=after_sequence,
            limit=500,
        )
        match = next(
            (
                item
                for message in messages
                for item in message.attachments
                if item.attachment_id == attachment_id
            ),
            None,
        )
        if match is not None:
            attachment = match
            break
        if len(messages) < 500:
            break
        after_sequence = messages[-1].sequence
    if attachment is None:
        raise HTTPException(status_code=404, detail="Copilot attachment was not found")
    try:
        content = store.read(attachment)
    except TradingPartnerError:
        raise HTTPException(status_code=404, detail="Copilot attachment was not found") from None
    return Response(
        content=content,
        media_type=attachment.media_type,
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/conversations/{conversation_id}/turns")
def list_agent_turns(
    conversation_id: str,
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
    newest_first: bool = True,
) -> dict[str, Any]:
    """Return durable turn lifecycle records so a refreshed Console can recover."""

    conversation = _owned_conversation(request, conversation_id)
    repository = _require_repository(_state(request))
    getter = getattr(repository, "list_turns", None)
    if getter is None:
        return {"count": 0, "items": [], "latest_turn": None}
    values = getter(
        conversation.conversation_id,
        limit=limit,
        newest_first=newest_first,
    )
    return {
        "count": len(values),
        "items": [_turn_wire(item) for item in values],
        "latest_turn": _turn_wire(values[0])
        if values and newest_first
        else _latest_turn_wire(
            repository,
            conversation.conversation_id,
        ),
    }


@router.get("/conversations/{conversation_id}/metrics")
def get_agent_conversation_metrics(
    conversation_id: str,
    request: Request,
) -> dict[str, Any]:
    _owned_conversation(request, conversation_id)
    service = _state(request).metrics_service
    if service is None:
        raise HTTPException(status_code=503, detail="Copilot metrics are unavailable")
    return {"metrics": service.aggregate(conversation_id).as_dict()}


@router.post("/conversations/{conversation_id}/archive")
def archive_agent_conversation(
    conversation_id: str,
    request: Request,
    payload: ArchiveConversationRequest,
) -> dict[str, Any]:
    state = _state(request)
    _require_runtime(state)
    repository = _require_repository(state)
    _owned_conversation(request, conversation_id)
    try:
        conversation = repository.archive_conversation(
            conversation_id,
            owner_principal=AGENT_OWNER_PRINCIPAL,
            expected_version=payload.expected_version,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": error.code,
                "message": "Copilot conversation changed; reload and retry.",
            },
        ) from None
    return {"conversation": _conversation_wire(conversation)}


@router.get("/conversations/{conversation_id}/receipts")
def list_agent_receipts(
    conversation_id: str,
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    conversation = _owned_conversation(request, conversation_id)
    values = _require_repository(_state(request)).list_tool_receipts(
        conversation.conversation_id,
        limit=limit,
    )
    return {"count": len(values), "items": [_receipt_wire(item) for item in values]}


router.include_router(actions_router)


def _sse(event: AgentTurnEvent, ordinal: int) -> bytes:
    encoded = json.dumps(
        jsonable_encoder(event.data),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return f"event: {event.type}\nid: {ordinal}\ndata: {encoded}\n\n".encode()


_STREAM_END = object()


def _find_durable_messages(
    repository: AgentConversationRepository,
    conversation_id: str,
    message_ids: set[str],
) -> dict[str, AgentMessage]:
    """Walk durable sequence pages; a long conversation must not lose retry policy."""
    found: dict[str, AgentMessage] = {}
    cursor = 0
    while message_ids - found.keys():
        page = repository.list_messages(conversation_id, after_sequence=cursor, limit=500)
        if not page:
            break
        for item in page:
            if item.conversation_id == conversation_id and item.message_id in message_ids:
                found[item.message_id] = item
        next_cursor = max((item.sequence for item in page), default=cursor)
        if next_cursor <= cursor:
            break
        cursor = next_cursor
        if len(page) < 500:
            break
    return found


@router.get("/conversations/{conversation_id}/messages/{message_id}/association-suggestions")
async def read_association_suggestions(
    request: Request,
    conversation_id: str,
    message_id: str,
    subject_id: str,
    target_index: int | None = Query(default=None, ge=1, le=3),
) -> JSONResponse:
    """Read one owned completed result; drafting eligibility is checked afresh."""
    _owned_conversation(request, conversation_id)
    repository = _require_repository(_state(request))
    message = _find_durable_messages(repository, conversation_id, {message_id}).get(message_id)
    try:
        if message is None or message.role.value != "ASSISTANT" or not message.model_receipt_json:
            raise ValueError("Missing result")
        receipt = AssociationResultReceipt.model_validate(
            json.loads(message.model_receipt_json)["association"]
        )
        if (
            receipt.context.subject_id != subject_id
            or receipt.context.owner_principal != AGENT_OWNER_PRINCIPAL
        ):
            raise ValueError("Wrong scope")
        if message.content != render_agent_answer(
            association_answer(receipt.result, receipt.context)
        ):
            raise ValueError("Stored result and displayed answer disagree")
        getter = getattr(repository, "get_turn", None)
        turn = getter(receipt.turn_id) if callable(getter) else None
        if (
            turn is None
            or turn.conversation_id != conversation_id
            or turn.status is not AgentTurnStatus.COMPLETED
            or turn.assistant_message_id != message_id
            or turn.user_message_id != receipt.user_message_id
            or turn.model_id != receipt.provider_id
            or turn.model != receipt.model
            or turn.reasoning_effort != receipt.reasoning_effort
        ):
            raise ValueError("Incomplete or mismatched turn")
        user = _find_durable_messages(repository, conversation_id, {receipt.user_message_id}).get(
            receipt.user_message_id
        )
        if user is None or user.role.value != "USER" or not user.model_receipt_json:
            raise ValueError("Missing scoped request")
        origin = AssociationRequestReceipt.model_validate(
            json.loads(user.model_receipt_json)["association"]
        )
        if (
            origin.context != receipt.context
            or origin.provider_id != receipt.provider_id
            or origin.model != receipt.model
            or origin.reasoning_effort != receipt.reasoning_effort
        ):
            raise ValueError("Mismatched scoped request")
        selected = {row.target_index for row in receipt.result.suggestions}
        if target_index is not None and target_index not in selected:
            raise ValueError("Target is not suggested")
    except (KeyError, TypeError, ValueError, TradingPartnerError):
        raise HTTPException(
            status_code=409, detail="Saved association suggestions are unavailable for this scope"
        ) from None
    container = cast(ApplicationContainer, request.app.state.container)
    targets = []
    for index in sorted(selected if target_index is None else {target_index}):
        try:
            draft = await asyncio.to_thread(
                container.services.association_suggestions.draft_for_result,
                receipt.context,
                index,
                AGENT_OWNER_PRINCIPAL,
            )
            targets.append(
                {"target_index": index, "available": True, "draft": draft, "reason": None}
            )
        except (TradingPartnerError, TypeError, ValueError):
            targets.append(
                {
                    "target_index": index,
                    "available": False,
                    "draft": None,
                    "reason": "ASSOCIATION_CONTEXT_CHANGED",
                }
            )
    data = {
        "conversation_id": conversation_id,
        "message_id": message_id,
        "turn_id": receipt.turn_id,
        "context": receipt.context.model_dump(mode="json"),
        "result": receipt.result.model_dump(mode="json"),
        "targets": targets,
    }
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/conversations/{conversation_id}/messages/{message_id}/research-sources")
async def question_research_sources(
    request: Request,
    conversation_id: str,
    message_id: str,
    subject_id: str,
) -> JSONResponse:
    _owned_conversation(request, conversation_id)
    repository = _require_repository(_state(request))
    message = _find_durable_messages(repository, conversation_id, {message_id}).get(message_id)
    try:
        if message is None or message.role.value != "ASSISTANT" or not message.model_receipt_json:
            raise ValueError("Missing research message")
        receipt = CopilotResearchReceipt.model_validate(
            json.loads(message.model_receipt_json)["research"]
        )
        if receipt.question_context is None or receipt.question_context.subject_id != subject_id:
            raise ValueError("Mismatched research scope")
        container = cast(ApplicationContainer, request.app.state.container)
        data = await asyncio.to_thread(
            container.services.question_research.sources_for_result, receipt.question_context
        )
    except (ValueError, KeyError, TypeError, TradingPartnerError):
        raise HTTPException(
            status_code=409, detail="Saved question sources are unavailable for this scope"
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


def _replay_turn_events(
    repository: AgentConversationRepository,
    turn: AgentTurn,
    *,
    skip_receipt_ids: set[str] | None = None,
    skip_message_started: bool = False,
) -> tuple[AgentTurnEvent, ...]:
    """Build a deterministic terminal replay from durable records only."""

    events: list[AgentTurnEvent] = []
    if not skip_message_started:
        events.append(
            AgentTurnEvent(
                type="message_started",
                data={
                    "conversation_id": turn.conversation_id,
                    "user_message_id": turn.user_message_id,
                    "turn_id": turn.turn_id,
                    "model_id": turn.model_id,
                    "reasoning_effort": turn.reasoning_effort,
                    "replay": True,
                },
            )
        )
    restored_receipts: list[AgentToolReceipt] = []
    receipts = getattr(repository, "list_tool_receipts", None)
    if callable(receipts):
        for receipt in receipts(turn.conversation_id, limit=500):
            if receipt.message_id == turn.user_message_id:
                restored_receipts.append(receipt)
            if receipt.message_id != turn.user_message_id or (
                skip_receipt_ids is not None and receipt.receipt_id in skip_receipt_ids
            ):
                continue
            events.append(
                AgentTurnEvent(
                    type="tool_finished",
                    data={
                        "conversation_id": turn.conversation_id,
                        "turn_id": turn.turn_id,
                        "receipt": _receipt_wire(receipt),
                        "replay": True,
                    },
                )
            )
    messages = getattr(repository, "list_messages", None)
    assistant: AgentMessage | None = None
    user: AgentMessage | None = None
    if callable(messages):
        wanted = {turn.user_message_id}
        if turn.assistant_message_id is not None:
            wanted.add(turn.assistant_message_id)
        matched = _find_durable_messages(repository, turn.conversation_id, wanted)
        assistant = matched.get(turn.assistant_message_id) if turn.assistant_message_id else None
        user = matched.get(turn.user_message_id)
    final_receipt, _ = _safe_model_receipt(assistant.model_receipt_json if assistant else None)
    initial_receipt, _ = _safe_model_receipt(user.model_receipt_json if user else None)
    research = (final_receipt or {}).get("research")
    initial_research = (initial_receipt or {}).get("research")
    if research is None and isinstance(initial_research, dict):
        research = dict(initial_research)
        terminal = turn.is_terminal
        research.update(
            {
                "phase": "FINISHED" if terminal else "READING",
                "stop_reason": turn.status.value
                if turn.status.value in {"FAILED", "CANCELLED"}
                else None,
                "elapsed_ms": max(
                    0, int((turn.updated_at - turn.started_at).total_seconds() * 1000)
                ),
                "completed_reads": sum(not item.error_codes for item in restored_receipts),
                "usage_complete": False,
                "evidence_status": "STOPPED" if terminal else "NOT_CHECKED",
                "gaps": ["MODEL_USAGE_UNAVAILABLE", "MODEL_PROGRESS_UNAVAILABLE"],
            }
        )
        research["steps"] = [
            {
                "code": step["code"],
                "status": "COMPLETED"
                if step["code"] == "READ" and research["completed_reads"] > 0
                else "STOPPED"
                if terminal
                else "PENDING",
            }
            for step in research["steps"]
        ]
    if research is not None:
        events.append(
            AgentTurnEvent(
                type="research_progress",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "research": research,
                    "replay": True,
                },
            )
        )
    if assistant is not None:
        events.append(
            AgentTurnEvent(
                type="text_delta",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "text": assistant.content,
                    "delta": assistant.content,
                    "replay": True,
                },
            )
        )
    if turn.status is AgentTurnStatus.COMPLETED:
        receipt, _warning = _safe_model_receipt(
            assistant.model_receipt_json if assistant is not None else None
        )
        events.append(
            AgentTurnEvent(
                type="completed",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "user_message_id": turn.user_message_id,
                    "assistant_message_id": turn.assistant_message_id,
                    "model_id": turn.model_id,
                    "model": assistant.model if assistant is not None else None,
                    "model_receipt": receipt,
                    "replay": True,
                },
            )
        )
    elif turn.status is AgentTurnStatus.CANCELLED:
        events.append(
            AgentTurnEvent(
                type="cancelled",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "code": turn.error_code or "AGENT_TURN_CANCELLED",
                    "replay": True,
                },
            )
        )
    elif turn.status is AgentTurnStatus.FAILED:
        notification = agent_failure_notice(
            code=turn.error_code or "AGENT_RUNTIME_FAILED",
            provider_id=turn.model_id,
            model=turn.model,
            http_status=turn.error_http_status,
            retryable=turn.error_retryable,
            attempts=turn.error_attempts,
        )
        events.append(
            AgentTurnEvent(
                type="failed",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "code": turn.error_code or "AGENT_RUNTIME_FAILED",
                    "message": notification["explanation"],
                    "notification": notification,
                    "replay": True,
                },
            )
        )
    return tuple(events)


async def _event_stream(
    runtime: AgentRuntimeService,
    turn: AgentTurnRequest,
) -> AsyncIterator[bytes]:
    queue: asyncio.Queue[AgentTurnEvent | object] = asyncio.Queue()
    stream_open = True

    async def emit(event: AgentTurnEvent) -> None:
        if stream_open:
            await queue.put(event)

    async def produce() -> None:
        try:
            await runtime.run_turn(turn, event_sink=emit)
        except Exception:
            # AgentRuntimeService emits a secret-safe ``failed`` event.  The
            # stream remains a valid SSE sequence even when the model fails.
            pass
        finally:
            if stream_open:
                await queue.put(_STREAM_END)

    task = asyncio.create_task(produce())
    ordinal = 0
    try:
        while True:
            item = await queue.get()
            if item is _STREAM_END:
                break
            ordinal += 1
            yield _sse(cast(AgentTurnEvent, item), ordinal)
    finally:
        stream_open = False
        # Delivery events have no consumer after disconnect. Release queued
        # payloads and let the runtime finish without retaining further deltas.
        while True:
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                break
        # Do not cancel a turn when a browser tab disconnects.  The runtime
        # owns durable append/receipt completion; a reconnect can read the
        # resulting messages and receipts from the history endpoints.
        if task.done():
            with contextlib.suppress(asyncio.CancelledError):
                task.result()


@router.post("/conversations/{conversation_id}/messages/stream")
async def stream_agent_message(
    conversation_id: str,
    request: Request,
    payload: SendMessageRequest,
) -> StreamingResponse:
    state = _state(request)
    runtime = _require_runtime(state)
    _owned_conversation(request, conversation_id, active=True)
    turn = AgentTurnRequest(
        conversation_id=conversation_id,
        owner_principal=AGENT_OWNER_PRINCIPAL,
        channel=AGENT_CHANNEL,
        content=payload.content,
        question_context_token=payload.question_context_token,
        association_context_token=payload.association_context_token,
        private_content_authorized=payload.private_content_authorized,
        contributor_training_opt_in=payload.contributor_training_opt_in,
        research_mode=payload.research_mode,
        research_max_seconds=payload.research_max_seconds,
        research_max_model_calls=payload.research_max_model_calls,
        research_max_tool_calls=payload.research_max_tool_calls,
        model_id=payload.model_id,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
        attachments=payload.image_inputs(),
        external_message_ref=payload.external_message_ref,
        ephemeral_context=(
            payload.ephemeral_context.to_dto() if payload.ephemeral_context is not None else None
        ),
    )
    return StreamingResponse(
        _event_stream(runtime, turn),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/conversations/{conversation_id}/turns/{turn_id}/cancel")
async def cancel_agent_turn(
    conversation_id: str,
    turn_id: str,
    request: Request,
) -> dict[str, Any]:
    """Cancel one exact latest Console turn; repeated cancellation is safe."""

    state = _state(request)
    runtime = _require_runtime(state)
    _owned_conversation(request, conversation_id, active=True)
    try:
        turn = await runtime.cancel_turn(
            conversation_id=conversation_id,
            turn_id=turn_id,
            owner_principal=AGENT_OWNER_PRINCIPAL,
        )
    except TradingPartnerError as error:
        status = 409 if error.code != "AGENT_TURN_NOT_FOUND" else 404
        raise HTTPException(
            status_code=status,
            detail={
                "code": error.code,
                "message": "Copilot turn cannot be cancelled in its current state.",
            },
        ) from None
    return {"turn": _turn_wire(turn)}


@router.post("/conversations/{conversation_id}/turns/{turn_id}/retry")
async def retry_agent_turn(
    conversation_id: str,
    turn_id: str,
    request: Request,
) -> StreamingResponse:
    """Retry one failed/interrupted turn using its durable original prompt."""

    state = _state(request)
    runtime = _require_runtime(state)
    conversation = _owned_conversation(request, conversation_id, active=True)
    repository = _require_repository(state)
    getter = getattr(repository, "get_turn", None)
    turn = getter(turn_id) if callable(getter) else None
    if turn is None or turn.conversation_id != conversation.conversation_id:
        raise HTTPException(status_code=404, detail="Copilot turn was not found")
    runtime.recover_interrupted_turn(turn_id)
    turn = getter(turn_id) if callable(getter) else turn
    if turn is None or turn.status is not AgentTurnStatus.FAILED:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "AGENT_TURN_RETRY_NOT_ALLOWED",
                "message": "Only a failed Copilot turn can be retried.",
            },
        )
    original = _find_durable_messages(repository, conversation_id, {turn.user_message_id}).get(
        turn.user_message_id
    )
    if original is None or original.role.value != "USER":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "AGENT_TURN_RETRY_SOURCE_UNAVAILABLE",
                "message": "The original Copilot prompt is unavailable for retry.",
            },
        )
    research_policy: dict[str, Any] = {}
    scoped_receipt = None
    if (
        has_association_marker(original.model_receipt_json, original.external_message_ref)
        and not original.model_receipt_json
    ):
        raise HTTPException(status_code=409, detail="Scoped retry policy is unavailable")
    if original.model_receipt_json is not None:
        try:
            saved_policy = json.loads(original.model_receipt_json)
            if has_association_marker(original.model_receipt_json, original.external_message_ref):
                scoped_receipt = AssociationRequestReceipt.model_validate(
                    saved_policy["association"]
                )
                if (
                    scoped_receipt.context.owner_principal != AGENT_OWNER_PRINCIPAL
                    or scoped_receipt.provider_id != turn.model_id
                    or scoped_receipt.model != turn.model
                    or scoped_receipt.reasoning_effort != turn.reasoning_effort
                ):
                    raise ValueError("Scoped retry selection mismatch")
            if isinstance(saved_policy, dict) and "research" in saved_policy:
                policy = CopilotResearchReceipt.model_validate(saved_policy["research"])
                research_policy = {
                    "research_mode": policy.mode,
                    "research_max_seconds": policy.max_seconds,
                    "research_max_model_calls": policy.max_model_calls,
                    "research_max_tool_calls": policy.max_tool_calls,
                }
        except (KeyError, ValidationError, TypeError, ValueError):
            raise HTTPException(
                status_code=409, detail="Copilot research retry policy is unavailable"
            ) from None
    if scoped_receipt is not None:
        if not research_policy or policy.mode != "research" or policy.question_context is not None:
            raise HTTPException(status_code=409, detail="Scoped retry policy is unavailable")
        container = cast(ApplicationContainer, request.app.state.container)
        try:
            restored = container.services.association_suggestions.restore(
                scoped_receipt.context, original.content, AGENT_OWNER_PRINCIPAL
            )
        except TradingPartnerError:
            raise HTTPException(
                status_code=409, detail="Prepare the selected material again"
            ) from None
        research_policy.update(
            {
                "association_context_token": restored["association_context_token"],
                "private_content_authorized": scoped_receipt.private_content_authorized,
                "contributor_training_opt_in": scoped_receipt.contributor_training_opt_in,
            }
        )
    if research_policy and policy.question_context is not None:
        container = cast(ApplicationContainer, request.app.state.container)
        try:
            restored = container.services.question_research.restore(
                policy.question_context, original.content
            )
        except TradingPartnerError:
            raise HTTPException(
                status_code=409,
                detail="The saved question changed. Prepare Research from the question again.",
            ) from None
        research_policy["question_context_token"] = restored["question_context_token"]
    retry_request = AgentTurnRequest(
        conversation_id=conversation_id,
        owner_principal=AGENT_OWNER_PRINCIPAL,
        channel=AGENT_CHANNEL,
        content=original.content,
        model_id=turn.model_id,
        model=turn.model,
        **research_policy,
        reasoning_effort=turn.reasoning_effort,
    )
    return StreamingResponse(
        _event_stream(runtime, retry_request),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


async def _reconnect_turn_stream(
    runtime: AgentRuntimeService | None,
    repository: AgentConversationRepository,
    turn_id: str,
) -> AsyncIterator[bytes]:
    ordinal = 0
    started = False
    seen_receipt_ids: set[str] = set()
    while True:
        if runtime is not None:
            runtime.recover_interrupted_turn(turn_id)
        getter = getattr(repository, "get_turn", None)
        turn = getter(turn_id) if callable(getter) else None
        if turn is None:
            return
        if turn.is_terminal:
            for event in _replay_turn_events(
                repository,
                turn,
                skip_receipt_ids=seen_receipt_ids,
                skip_message_started=started,
            ):
                ordinal += 1
                yield _sse(event, ordinal)
            return
        if not started:
            started = True
            event = AgentTurnEvent(
                type="message_started",
                data={
                    "conversation_id": turn.conversation_id,
                    "turn_id": turn.turn_id,
                    "user_message_id": turn.user_message_id,
                    "model_id": turn.model_id,
                    "reasoning_effort": turn.reasoning_effort,
                    "replay": True,
                },
            )
            ordinal += 1
            yield _sse(event, ordinal)
        receipts = getattr(repository, "list_tool_receipts", None)
        if callable(receipts):
            for receipt in receipts(turn.conversation_id, limit=500):
                if (
                    receipt.message_id != turn.user_message_id
                    or receipt.receipt_id in seen_receipt_ids
                ):
                    continue
                seen_receipt_ids.add(receipt.receipt_id)
                ordinal += 1
                yield _sse(
                    AgentTurnEvent(
                        type="tool_finished",
                        data={
                            "conversation_id": turn.conversation_id,
                            "turn_id": turn.turn_id,
                            "receipt": _receipt_wire(receipt),
                            "replay": True,
                        },
                    ),
                    ordinal,
                )
        await asyncio.sleep(0.2)


@router.get("/conversations/{conversation_id}/turns/{turn_id}/stream")
async def reconnect_agent_turn_stream(
    conversation_id: str,
    turn_id: str,
    request: Request,
) -> StreamingResponse:
    """Replay/poll durable turn state without invoking a Provider again."""

    conversation = _owned_conversation(request, conversation_id)
    state = _state(request)
    repository = _require_repository(state)
    getter = getattr(repository, "get_turn", None)
    turn = getter(turn_id) if callable(getter) else None
    if turn is None or turn.conversation_id != conversation.conversation_id:
        raise HTTPException(status_code=404, detail="Copilot turn was not found")
    runtime = state.runtime
    if runtime is None and not turn.is_terminal:
        _raise_unavailable(state, write=False)
    return StreamingResponse(
        _reconnect_turn_stream(runtime, repository, turn_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


__all__ = [
    "AGENT_CHANNEL",
    "AGENT_OWNER_PRINCIPAL",
    "ArchiveConversationRequest",
    "AgentRuntimeState",
    "CreateConversationRequest",
    "EphemeralContextRequest",
    "PendingActionDecisionRequest",
    "PendingActionReissueRequest",
    "SendMessageRequest",
    "agent_status",
    "build_agent_runtime_state",
    "cancel_agent_turn",
    "get_agent_chart_artifact",
    "list_agent_provider_models",
    "reconnect_agent_turn_stream",
    "retry_agent_turn",
    "router",
    "unavailable_agent_state",
]
