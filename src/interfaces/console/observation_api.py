"""Immutable observations, explicit intake and reviewed note interpretations."""

from __future__ import annotations

import asyncio
import json
from dataclasses import asdict, fields
from datetime import datetime
from difflib import SequenceMatcher
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import Field, model_validator

from application.dto.external_note_review import (
    ExternalNoteReviewDTO,
    ExternalNoteReviewTransitionInput,
)
from application.services.external_note_sync_service import (
    ExternalNoteInboxItem,
    ExternalObservationCaptureRequest,
)
from domain.common.errors import TradingPartnerError
from domain.external_note.attribution import attributed_blocks
from interfaces.console._shared import (
    ConsoleRequestModel,
)
from interfaces.console.observation_research_draft import (
    project_observation_research_draft,
)
from interfaces.console.request_context import (
    _container,
    _invoke_capability,
    _sanitized_error,
)
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


class MoomooNotesSyncRequest(ConsoleRequestModel):
    analyze: bool = False


class ObservationSyncRequest(ConsoleRequestModel):
    source_code: str | None = Field(default=None, min_length=1, max_length=64)
    analyze: bool = False


class ObservationCaptureRequest(ConsoleRequestModel):
    source_code: str = Field(min_length=3, max_length=64, pattern=r"^[A-Z][A-Z0-9_]+$")
    external_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=500)
    full_body: str = Field(min_length=1, max_length=100_000)
    observed_at: datetime
    summary: str | None = Field(default=None, min_length=1, max_length=50_000)
    source_timestamp: datetime | None = None
    primary_instrument_id: str | None = Field(default=None, min_length=1, max_length=200)
    related_provider_stock_ids: tuple[str, ...] = Field(default=(), max_length=100)
    related_provider_codes: tuple[str, ...] = Field(default=(), max_length=100)
    visibility: str = Field(default="SELF", min_length=1, max_length=40)
    analyze: bool = False

    @model_validator(mode="after")
    def _aware_timestamps(self) -> ObservationCaptureRequest:
        for field_name in ("observed_at", "source_timestamp"):
            value = getattr(self, field_name)
            if value is not None and (value.tzinfo is None or value.utcoffset() is None):
                raise ValueError(f"{field_name} must be timezone-aware")
        return self


class ObservationAnalysisRequest(ConsoleRequestModel):
    retry_failed: bool = True


class ObservationReviewEnsureRequest(ConsoleRequestModel):
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)


class ObservationReviewTransitionRequest(ConsoleRequestModel):
    status: Literal["DEFERRED", "ADOPTED", "NO_ACTION"]
    expected_version: int = Field(ge=1)
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)
    decision_id: str | None = Field(default=None, min_length=1, max_length=128)
    due_at: datetime | None = None
    authorization_note: str = Field(min_length=1, max_length=4_000)
    idempotency_key: str = Field(min_length=1, max_length=200)
    confirmation: Literal["observation_review_update"]


class ObservationDeepReviewRequest(ConsoleRequestModel):
    force: bool = False


def _start_observation_analysis(
    request: Request,
    note_revision_id: str,
    *,
    retry_failed: bool,
) -> bool:
    """Start one supervised analysis task and retain only closed error codes."""

    task = getattr(request.app.state, "observation_analysis_task", None)
    if task is not None and not task.done():
        return False
    errors: dict[str, str] = request.app.state.observation_analysis_errors
    errors.pop(note_revision_id, None)

    async def run() -> None:
        try:
            await _container(request).services.external_notes.analyze_revision(
                note_revision_id, retry_failed=retry_failed
            )
        except TradingPartnerError as error:
            errors[note_revision_id] = error.code
        except Exception:  # noqa: BLE001 - never retain private payload or exception text
            errors[note_revision_id] = "OBSERVATION_ANALYSIS_UNEXPECTED"

    request.app.state.observation_analysis_task = asyncio.create_task(run())
    return True


def _observation_item_payload(
    item: ExternalNoteInboxItem, review: ExternalNoteReviewDTO | None,
) -> dict[str, Any]:
    revision = item.revision
    blocks = attributed_blocks(revision.full_body) if revision.full_body else revision.blocks
    return {
        "identity": asdict(item.identity),
        "revision": {
            **{field.name: getattr(revision, field.name) for field in fields(revision)
               if field.name != "blocks"},
            "blocks": [asdict(block) for block in blocks],
        },
        "interpretation": (
            {**asdict(item.interpretation), "payload": json.loads(item.interpretation.payload_json)}
            if item.interpretation is not None
            else None
        ),
        "review": review.model_dump(mode="json") if review is not None else None,
    }


def _observation_summary_payload(item: ExternalNoteInboxItem) -> dict[str, Any]:
    identity, revision, interpretation = item.identity, item.revision, item.interpretation
    return {
        "identity": {
            "note_id": identity.note_id,
            "title": identity.title,
            "primary_instrument_id": identity.primary_instrument_id,
        },
        "revision": {
            "note_revision_id": revision.note_revision_id,
            "observed_at": revision.observed_at,
            "summary": revision.summary,
            "coverage": revision.coverage,
        },
        "interpretation": None if interpretation is None else {
            "status": interpretation.status,
            "payload": {
                "material_change_summary": json.loads(interpretation.payload_json).get(
                    "material_change_summary",
                ),
            },
        },
    }


def _observation_inbox_payload(
    request: Request, *, limit: int, summary_only: bool = False,
) -> dict[str, Any]:
    container = _container(request)
    services = container.services
    service = services.external_notes
    sources = [asdict(item) for item in service.source_capabilities()]
    items = service.inbox(limit=limit)
    if summary_only:
        notes = [_observation_summary_payload(item) for item in items]
    else:
        reviews = services.external_note_reviews.get_for_revisions(
            tuple(item.revision.note_revision_id for item in items)
        )
        notes = [
            _observation_item_payload(item, reviews.get(item.revision.note_revision_id))
            for item in items
        ]
    return {
        "external_notes": jsonable_encoder(notes),
        "observation_sources": jsonable_encoder(sources),
        "review_workflow_enabled": container.settings.observation_review_workflow_enabled,
    }


@router.get("/api/observations")
async def observation_inbox(
    request: Request,
    limit: int = Query(default=100, ge=1, le=200),
    view: Literal["full", "summary"] = "full",
) -> JSONResponse:
    """Read the Journal inbox or its summary projection for Overview."""

    try:
        data = await run_sync_read(
            _observation_inbox_payload, request, limit=limit, summary_only=view == "summary",
        )
        return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})
    except Exception as error:  # noqa: BLE001 - retain a closed, secret-safe failure
        raise HTTPException(
            status_code=422,
            detail=_sanitized_error(request, error),
        ) from None


async def _sync_observations(
    request: Request,
    *,
    source_code: str | None,
    analyze: bool,
) -> dict[str, Any]:
    service = _container(request).services.external_notes
    try:
        receipt = await service.sync(analyze=analyze, source_code=source_code)
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=503 if error.retryable else 422,
            detail={"code": error.code, "retryable": error.retryable},
        ) from None
    return {
        "data": {
            **jsonable_encoder(asdict(receipt)),
            "analysis_started": False,
            "source_code": source_code,
        }
    }


@router.get("/api/observations/sources")
async def observation_sources(request: Request) -> dict[str, Any]:
    return {
        "items": [
            asdict(item)
            for item in _container(request).services.external_notes.source_capabilities()
        ]
    }


@router.post("/api/observations/sync")
async def observation_sync(
    request: Request,
    payload: ObservationSyncRequest,
) -> dict[str, Any]:
    return await _sync_observations(
        request,
        source_code=payload.source_code,
        analyze=payload.analyze,
    )


@router.post("/api/observations/import")
async def observation_import(
    request: Request,
    payload: ObservationCaptureRequest,
) -> dict[str, Any]:
    service = _container(request).services.external_notes
    try:
        receipt = await service.capture(
            ExternalObservationCaptureRequest(
                source_code=payload.source_code,
                external_id=payload.external_id,
                title=payload.title,
                full_body=payload.full_body,
                observed_at=payload.observed_at,
                summary=payload.summary,
                source_timestamp=payload.source_timestamp,
                primary_instrument_id=payload.primary_instrument_id,
                related_provider_stock_ids=payload.related_provider_stock_ids,
                related_provider_codes=payload.related_provider_codes,
                visibility=payload.visibility,
            ),
            analyze=payload.analyze,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=503 if error.retryable else 422,
            detail={"code": error.code, "retryable": error.retryable},
        ) from None
    return {
        "data": {
            **jsonable_encoder(asdict(receipt)),
            "source_code": payload.source_code,
            "analysis_started": False,
        }
    }


@router.post("/api/observations/{note_revision_id}/analyze")
async def observation_analyze(
    request: Request,
    note_revision_id: str,
    payload: ObservationAnalysisRequest,
) -> dict[str, Any]:
    task = getattr(request.app.state, "observation_analysis_task", None)
    if task is not None and not task.done():
        return {"data": {"analysis_started": False, "reason": "ANALYSIS_ALREADY_RUNNING"}}
    started = _start_observation_analysis(
        request,
        note_revision_id,
        retry_failed=payload.retry_failed,
    )
    return {"data": {"analysis_started": started, "note_revision_id": note_revision_id}}


@router.get("/api/observations/{note_revision_id}/analysis")
async def observation_analysis_status(
    request: Request,
    note_revision_id: str,
) -> dict[str, Any]:
    interpretation = _container(request).services.external_notes.interpretation_for_revision(
        note_revision_id
    )
    errors: dict[str, str] = request.app.state.observation_analysis_errors
    return {
        "data": {
            "note_revision_id": note_revision_id,
            "status": (
                interpretation.status
                if interpretation is not None
                else "FAILED" if note_revision_id in errors else "PENDING"
            ),
            "error_code": (
                interpretation.error_code
                if interpretation is not None
                else errors.get(note_revision_id)
            ),
        }
    }


@router.get("/api/observations/{note_revision_id}/revision")
async def observation_exact_revision(
    request: Request,
    note_revision_id: str,
    subject_id: str | None = None,
) -> JSONResponse:
    """Restore one exact private revision, independent of the latest inbox window."""
    services = _container(request).services
    item = services.external_notes.read_revision(note_revision_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Observation revision was not found")
    if subject_id is not None:
        state = await _invoke_capability(
            request,
            "research_get",
            {"request": {"operation": "state", "case_id": subject_id}},
            preserve_full_result=True,
        )
        data = state.get("data") if isinstance(state, dict) and state.get("ok") is True else None
        subject = data.get("subject") if isinstance(data, dict) else None
        if not isinstance(subject, dict):
            # The public state shape uses case at the compatibility boundary.
            subject = data.get("case") if isinstance(data, dict) else None
        if (
            not isinstance(subject, dict)
            or not item.identity.primary_instrument_id
            or subject.get("primary_instrument_id") != item.identity.primary_instrument_id
        ):
            raise HTTPException(
                status_code=422, detail="Observation does not match this Research Subject"
            )
    review = services.external_note_reviews.get_for_revision(note_revision_id)
    payload = _observation_item_payload(item, review)
    payload["review_workflow_enabled"] = (
        _container(request).settings.observation_review_workflow_enabled is not False
    )
    return JSONResponse(
        content={"data": jsonable_encoder(payload)}, headers={"Cache-Control": "no-store"}
    )


@router.get("/api/observations/{note_revision_id}/research-draft")
async def observation_research_draft(
    request: Request,
    note_revision_id: str,
) -> JSONResponse:
    """Read one exact Observation research draft without any model/provider work."""

    service = _container(request).services.external_notes
    item = service.read_revision(note_revision_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Observation revision was not found")
    draft = _container(request).services.external_note_review_drafts.latest(
        item.revision.note_revision_id
    )
    return JSONResponse(
        content={"data": project_observation_research_draft(item, escalated_review=draft)},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/observations/{note_revision_id}/review/ensure")
async def observation_review_ensure(
    request: Request,
    note_revision_id: str,
    payload: ObservationReviewEnsureRequest,
) -> dict[str, Any]:
    try:
        value = _container(request).services.external_note_reviews.ensure_pending(
            note_revision_id=note_revision_id,
            subject_id=payload.subject_id,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"data": value.model_dump(mode="json")}


@router.get("/api/observations/{note_revision_id}/review")
async def observation_view_review(
    request: Request,
    note_revision_id: str,
) -> dict[str, Any]:
    try:
        value = _container(request).services.view_reviews.get(
            note_revision_id,
            explicit_review=True,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"data": value.model_dump(mode="json")}


@router.get("/api/current-view")
async def current_view(
    request: Request,
    subject_id: str = Query(min_length=1, max_length=128),
) -> dict[str, Any]:
    try:
        value = _container(request).services.view_reviews.current(subject_id)
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"data": value.model_dump(mode="json") if value is not None else None}


@router.post("/api/observations/{note_revision_id}/deep-review")
async def observation_deep_review(
    request: Request,
    note_revision_id: str,
    payload: ObservationDeepReviewRequest,
) -> dict[str, Any]:
    try:
        async with _container(request).services.external_notes.exclusive_session():
            value = await _container(request).services.external_note_review_drafts.review(
                note_revision_id,
                explicit_review=True,
                force=payload.force,
            )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"data": value.model_dump(mode="json") if value is not None else None}


@router.get("/api/observations/{note_revision_id}/deep-review")
async def observation_deep_review_status(
    request: Request,
    note_revision_id: str,
) -> dict[str, Any]:
    value = _container(request).services.external_note_review_drafts.latest(
        note_revision_id
    )
    return {"data": value.model_dump(mode="json") if value is not None else None}


@router.post("/api/observation-reviews/{review_id}")
async def observation_review_transition(
    request: Request,
    review_id: str,
    payload: ObservationReviewTransitionRequest,
) -> dict[str, Any]:
    try:
        value = _container(request).services.external_note_reviews.transition(
            ExternalNoteReviewTransitionInput(
                review_id=review_id,
                status=payload.status,
                expected_version=payload.expected_version,
                subject_id=payload.subject_id,
                decision_id=payload.decision_id,
                due_at=payload.due_at,
                actor="user",
                authorization_note=payload.authorization_note,
                idempotency_key=payload.idempotency_key,
            )
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": _sanitized_error(request, error)},
        ) from None
    return {"data": value.model_dump(mode="json")}


@router.get("/api/observations/{note_id}/history")
async def observation_history(
    request: Request,
    note_id: str,
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    items = _container(request).services.external_notes.history(note_id, limit)
    result: list[dict[str, Any]] = []
    for index, item in enumerate(items):
        older = items[index + 1].revision if index + 1 < len(items) else None
        current_text = item.revision.full_body or item.revision.summary
        older_text = (older.full_body or older.summary) if older is not None else ""
        added_lines, removed_lines = _bounded_observation_diff(older_text, current_text)
        interpretation_payload: dict[str, Any] = {}
        if item.interpretation is not None and item.interpretation.status == "SUCCEEDED":
            try:
                raw_payload = json.loads(item.interpretation.payload_json)
                if isinstance(raw_payload, dict):
                    interpretation_payload = {
                        "change_relation": raw_payload.get("change_relation"),
                        "material_change_summary": raw_payload.get(
                            "material_change_summary"
                        ),
                    }
            except (TypeError, ValueError):
                interpretation_payload = {}
        result.append(
            {
                "revision": {
                    "note_revision_id": item.revision.note_revision_id,
                    "version": item.revision.version,
                    "coverage": item.revision.coverage.value,
                    "source_timestamp": item.revision.source_timestamp,
                    "observed_at": item.revision.observed_at,
                    "content_sha256": item.revision.content_sha256,
                    "text_length": len(current_text),
                    "added_lines": added_lines,
                    "removed_lines": removed_lines,
                },
                "interpretation": (
                    {
                        "status": item.interpretation.status,
                        "error_code": item.interpretation.error_code,
                        **interpretation_payload,
                    }
                    if item.interpretation is not None
                    else None
                ),
            }
        )
    return {"data": {"note_id": note_id, "items": jsonable_encoder(result)}}


def _bounded_observation_diff(
    older: str,
    current: str,
) -> tuple[tuple[str, ...], tuple[str, ...]]:
    older_lines = tuple(line.strip() for line in older.splitlines() if line.strip())
    current_lines = tuple(line.strip() for line in current.splitlines() if line.strip())
    matcher = SequenceMatcher(a=older_lines, b=current_lines, autojunk=False)
    added: list[str] = []
    removed: list[str] = []
    for tag, older_start, older_end, current_start, current_end in matcher.get_opcodes():
        if tag in {"insert", "replace"}:
            added.extend(current_lines[current_start:current_end])
        if tag in {"delete", "replace"}:
            removed.extend(older_lines[older_start:older_end])
    def bound(values: list[str]) -> tuple[str, ...]:
        return tuple(value[:500] for value in values[:5])

    return bound(added), bound(removed)


@router.post("/api/moomoo-notes/sync")
async def moomoo_notes_sync(
    request: Request,
    payload: MoomooNotesSyncRequest,
) -> dict[str, Any]:
    """Compatibility route for pre-source-hub Console builds."""

    return await _sync_observations(
        request,
        source_code="MOOMOO_NOTE",
        analyze=payload.analyze,
    )
