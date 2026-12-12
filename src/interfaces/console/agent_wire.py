"""Safe projections of durable conversations, messages, turns and model receipts."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, cast

from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError

from application.dto.association_runtime import (
    association_receipt,
    has_association_marker,
)
from application.dto.copilot_research import CopilotResearchReceipt
from application.ports.agent_conversation_repository import AgentConversationRepository
from application.services.agent_failure_notice import agent_failure_notice
from domain.agent.enums import AgentTurnStatus
from domain.agent.models import AgentConversation, AgentMessage, AgentToolReceipt, AgentTurn


def _time(value: datetime) -> str:
    return value.isoformat()


def _conversation_wire(value: AgentConversation) -> dict[str, Any]:
    return {
        "conversation_id": value.conversation_id,
        "owner_principal": value.owner_principal,
        "title": value.title,
        "status": value.status.value,
        "rolling_summary": value.rolling_summary,
        "summary_through_sequence": value.summary_through_sequence,
        "next_message_sequence": value.next_message_sequence,
        "version": value.version,
        "created_at": _time(value.created_at),
        "updated_at": _time(value.updated_at),
    }


def _safe_research_receipt(value: object) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    try:
        return CopilotResearchReceipt.model_validate(value).model_dump(mode="json")
    except (ValidationError, TypeError, ValueError):
        return None


def _safe_model_receipt(value: str | None) -> tuple[dict[str, Any] | None, str | None]:
    if value is None:
        return None, None
    if len(value) > 16_384:
        return None, "AGENT_MODEL_RECEIPT_TOO_LARGE"
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return None, "AGENT_MODEL_RECEIPT_INVALID"
    if not isinstance(parsed, dict):
        return None, "AGENT_MODEL_RECEIPT_INVALID"
    usage = parsed.get("usage")
    safe_usage: dict[str, int] | None = None
    if isinstance(usage, dict):
        safe_usage = {
            key: candidate
            for key in (
                "input_tokens",
                "output_tokens",
                "total_tokens",
                "web_search_calls",
                "web_extractor_calls",
            )
            if type(candidate := usage.get(key)) is int and candidate >= 0
        }
    urls = parsed.get("web_source_urls")
    safe_urls = (
        [
            candidate
            for candidate in urls[:20]
            if isinstance(candidate, str)
            and len(candidate) <= 2_048
            and candidate.startswith(("https://", "http://"))
        ]
        if isinstance(urls, list)
        else []
    )
    safe_association = None
    if "association" in parsed:
        try:
            safe_association = association_receipt(parsed["association"]).model_dump(mode="json")
        except (TypeError, ValueError):
            # Keep a closed marker so UI cannot offer ordinary edit/resend.
            safe_association = {"kind": "unavailable"}
    safe = {
        **({"association": safe_association} if safe_association is not None else {}),
        "research": _safe_research_receipt(parsed.get("research")),
        "model_calls": parsed.get("model_calls")
        if type(parsed.get("model_calls")) is int and parsed["model_calls"] >= 0
        else None,
        "model": parsed.get("model") if isinstance(parsed.get("model"), str) else None,
        "selected_model": parsed.get("selected_model")
        if isinstance(parsed.get("selected_model"), str)
        else None,
        "finish_reason": parsed.get("finish_reason")
        if isinstance(parsed.get("finish_reason"), str)
        else None,
        "tool_rounds": parsed.get("tool_rounds")
        if type(parsed.get("tool_rounds")) is int
        else None,
        "usage": safe_usage,
        "web_search_used": parsed.get("web_search_used")
        if isinstance(parsed.get("web_search_used"), bool)
        else False,
        "web_extractor_used": parsed.get("web_extractor_used")
        if isinstance(parsed.get("web_extractor_used"), bool)
        else False,
        "web_source_urls": safe_urls,
        "request_id": parsed.get("request_id")
        if isinstance(parsed.get("request_id"), str)
        else None,
        "latency_ms": latency
        if type(latency := parsed.get("latency_ms")) is int and latency >= 0
        else None,
        "tool_trace": [
            item
            for item in parsed.get("tool_trace", [])[:32]
            if isinstance(item, str) and len(item) <= 100
        ]
        if isinstance(parsed.get("tool_trace"), list)
        else [],
        "artifact_urls": [
            item
            for item in parsed.get("artifact_urls", [])[:20]
            if isinstance(item, str)
            and re.fullmatch(r"/api/agent/artifacts/[A-Za-z0-9._-]+\.png", item)
        ]
        if isinstance(parsed.get("artifact_urls"), list)
        else [],
        "selected_provider_id": parsed.get("selected_provider_id")
        if isinstance(parsed.get("selected_provider_id"), str)
        else None,
        "route_reason": parsed.get("route_reason")
        if isinstance(parsed.get("route_reason"), str)
        else None,
        "fallback_from": parsed.get("fallback_from")
        if isinstance(parsed.get("fallback_from"), str)
        else None,
        "fallback_code": parsed.get("fallback_code")
        if isinstance(parsed.get("fallback_code"), str)
        else None,
        "evidence_manifest": (
            parsed.get("evidence_manifest")
            if isinstance(parsed.get("evidence_manifest"), dict)
            and len(json.dumps(parsed.get("evidence_manifest"), ensure_ascii=False)) <= 16_384
            else None
        ),
        "answer_envelope": (
            parsed.get("answer_envelope")
            if isinstance(parsed.get("answer_envelope"), dict)
            and len(json.dumps(parsed.get("answer_envelope"), ensure_ascii=False)) <= 8_192
            else None
        ),
        "trace_id": (
            parsed.get("trace_id")
            if isinstance(parsed.get("trace_id"), str)
            and re.fullmatch(r"[0-9a-f]{32}", parsed["trace_id"])
            else None
        ),
        "capability_search_audits": (
            [
                item
                for item in parsed.get("capability_search_audits", [])[:16]
                if isinstance(item, dict)
            ]
            if isinstance(parsed.get("capability_search_audits"), list)
            else []
        ),
    }
    return cast(dict[str, Any], jsonable_encoder(safe)), None


def _message_wire(value: AgentMessage) -> dict[str, Any]:
    model_receipt, receipt_warning = _safe_model_receipt(value.model_receipt_json)
    if has_association_marker(value.model_receipt_json, value.external_message_ref) and (
        model_receipt is None or not model_receipt.get("association")
    ):
        model_receipt = {**(model_receipt or {}), "association": {"kind": "unavailable"}}
    return {
        "message_id": value.message_id,
        "conversation_id": value.conversation_id,
        "role": value.role.value,
        "content": value.content,
        "sequence": value.sequence,
        "channel": value.channel.value if value.channel is not None else None,
        "external_message_ref": value.external_message_ref,
        "model": value.model,
        "request_id": value.request_id,
        "model_receipt": model_receipt,
        "model_receipt_warning": receipt_warning,
        "attachments": [
            {
                **item.as_dict(),
                "url": (
                    f"/api/agent/conversations/{value.conversation_id}/attachments/"
                    f"{item.attachment_id}"
                ),
            }
            for item in value.attachments
        ],
        "created_at": _time(value.created_at),
    }


def _receipt_wire(value: AgentToolReceipt) -> dict[str, Any]:
    return {
        "receipt_id": value.receipt_id,
        "conversation_id": value.conversation_id,
        "message_id": value.message_id,
        "capability": value.capability,
        "operation": value.operation,
        "arguments_sha256": value.arguments_sha256,
        "request_id": value.request_id,
        "source_codes": list(value.source_codes),
        "warning_codes": list(value.warning_codes),
        "error_codes": list(value.error_codes),
        "created_at": _time(value.created_at),
    }


def _turn_wire(value: AgentTurn) -> dict[str, Any]:
    """Project only bounded lifecycle metadata for Console refresh/replay."""

    failure_notice = (
        agent_failure_notice(
            code=value.error_code,
            provider_id=value.model_id,
            model=value.model,
            http_status=value.error_http_status,
            retryable=value.error_retryable,
            attempts=value.error_attempts,
        )
        if value.status is AgentTurnStatus.FAILED and value.error_code is not None
        else None
    )
    return {
        "turn_id": value.turn_id,
        "conversation_id": value.conversation_id,
        "user_message_id": value.user_message_id,
        "assistant_message_id": value.assistant_message_id,
        "channel": value.channel.value,
        "status": value.status.value,
        "error_code": value.error_code,
        "model_id": value.model_id,
        "model": value.model,
        "reasoning_effort": value.reasoning_effort,
        "error_http_status": value.error_http_status,
        "error_retryable": value.error_retryable,
        "error_attempts": value.error_attempts,
        "failure_notice": failure_notice,
        "started_at": _time(value.started_at),
        "updated_at": _time(value.updated_at),
        "completed_at": _time(value.completed_at) if value.completed_at else None,
        "version": value.version,
    }


def _latest_turn_wire(
    repository: AgentConversationRepository,
    conversation_id: str,
) -> dict[str, Any] | None:
    getter = getattr(repository, "latest_turn", None)
    if getter is None:
        return None
    value = getter(conversation_id)
    return _turn_wire(value) if value is not None else None
