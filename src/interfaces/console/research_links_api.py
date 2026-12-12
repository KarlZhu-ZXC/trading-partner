"""Read-only Research links projection; all writes use existing Candidate review."""

from __future__ import annotations

import asyncio
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal, cast

from fastapi import APIRouter, HTTPException, Path, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from application.dto.association_suggestions import PrepareAssociationInput
from application.dto.market import decimal_to_wire_string
from application.dto.research_links import ResearchSourcePayload
from application.dto.research_locations import ListSourceLocationsInput, ReadSourceLocationInput
from application.dto.trade_retro import (
    RetroActionDeadlineInput,
    RetroActionFollowUpInput,
    RetroActionFollowUpRead,
    RetroActionReference,
    RetroActionSummaryRead,
    RetroReviewReference,
)
from bootstrap import ApplicationContainer
from domain.common.errors import DataContractError, TradingPartnerError
from interfaces.console._shared import preview_response
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()


@router.get("/api/research/{subject_id}/thesis-revisions/{revision_id}")
async def thesis_revision(request: Request, subject_id: str, revision_id: str) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.research_state
    return await preview_response(
        "The exact confirmed Thesis revision is unavailable",
        service.read_thesis_revision_detail, subject_id, revision_id,
    )


@router.get("/api/research/{subject_id}/probability-calibration")
async def probability_calibration(request: Request, subject_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.question_research.probability_calibration, subject_id,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409, detail="Saved probability questions are unavailable.",
            headers={"Cache-Control": "no-store"},
        ) from None
    return JSONResponse({"data": data}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/questions/{question_id}/versions/{version}")
async def question_version(
    request: Request, subject_id: str, question_id: str, version: Annotated[int, Path(ge=1)],
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.decision_replay
    return await preview_response(
        "The exact question version is unavailable.",
        service.question_version, subject_id, question_id, version,
    )


@router.post("/api/research/{subject_id}/association-context")
async def association_context(
    request: Request,
    subject_id: str,
    body: PrepareAssociationInput,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.association_suggestions.prepare,
            subject_id,
            "local-console",  # Same owner convention as the Console Agent boundary.
            body,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="Selected source or assumptions changed or are unavailable. Prepare again.",
            headers={"Cache-Control": "no-store"},
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.post("/api/research/{subject_id}/evidence-locations")
async def evidence_locations(
    request: Request,
    subject_id: str,
    body: ListSourceLocationsInput,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.research_links.list_source_locations,
            subject_id,
            body.source.to_domain(),
            as_of=body.as_of,
            private_content_authorized=body.include_content,
            offset=body.offset,
            limit=body.limit,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="Exact source locations are unavailable; your draft is retained.",
            headers={"Cache-Control": "no-store"},
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.post("/api/research/{subject_id}/evidence-location")
async def evidence_location(
    request: Request,
    subject_id: str,
    body: ReadSourceLocationInput,
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.research_links.read_source_location,
            subject_id,
            body.source.to_domain(),
            body.source_locator.to_domain(),
            as_of=body.as_of,
            private_content_authorized=body.include_content,
            text_offset=body.text_offset,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="This exact source location is unavailable; your draft is retained.",
            headers={"Cache-Control": "no-store"},
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/questions/{question_id}/research-context")
async def question_research_context(
    request: Request,
    subject_id: str,
    question_id: str,
    version: int = Query(ge=1),
    thesis_revision_id: str | None = Query(default=None, min_length=1, max_length=128),
    assumption_id: str | None = Query(default=None, min_length=1, max_length=128),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.question_research.prepare,
            subject_id,
            question_id,
            version,
            thesis_revision_id,
            assumption_id,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": error.code,
                "message": "Question context changed or is unavailable. Refresh the question.",
            },
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/evidence-links")
async def evidence_links(request: Request, subject_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(container.services.research_links.get, subject_id)
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=422,
            detail={"code": error.code, "message": "Research links are unavailable for this scope"},
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/evidence-source")
async def evidence_source(
    request: Request,
    subject_id: str,
    as_of: datetime,
    kind: str = Query(min_length=1, max_length=20),
    source_id: str = Query(min_length=1, max_length=128),
    monitor_id: str | None = Query(default=None, min_length=1, max_length=128),
    rule_code: str | None = Query(default=None, min_length=1, max_length=64),
    include_content: bool = False,
    block_index: int = Query(default=0, ge=0),
    text_offset: int = Query(default=0, ge=0),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        source = ResearchSourcePayload.model_validate(
            {
                "kind": kind,
                "source_id": source_id,
                "monitor_id": monitor_id,
                "rule_code": rule_code,
            }
        ).to_domain()
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail="Invalid exact source reference",
            headers={"Cache-Control": "no-store"},
        ) from None
    try:
        data = await run_sync_read(
            container.services.research_links.read_source,
            subject_id,
            source,
            as_of=as_of,
            private_content_authorized=include_content,
            block_index=block_index,
            text_offset=text_offset,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            headers={"Cache-Control": "no-store"},
            detail={
                "code": error.code,
                "message": "This exact source passage is unavailable in the selected scope. "
                "Saved evidence links and your draft are retained.",
            },
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/decisions/{decision_id}/replay")
async def decision_replay(request: Request, subject_id: str, decision_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.decision_replay.get, subject_id, decision_id
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=422,
            detail={"code": error.code, "message": "Decision replay is unavailable for this scope"},
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/research/{subject_id}/decisions/{decision_id}/replay/followup")
async def decision_followup(request: Request, subject_id: str, decision_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        result = await run_sync_read(
            container.services.decision_replay.followup, subject_id, decision_id
        )
    except TradingPartnerError:
        raise HTTPException(
            422, "Follow-up unavailable for this Decision", headers={"Cache-Control": "no-store"}
        ) from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.get("/api/research/{subject_id}/plans/{plan_id}/review")
async def plan_version_review(
    request: Request,
    subject_id: str,
    plan_id: str,
    version: int = Query(ge=1),
    monitor_id: str = Query(min_length=1, max_length=128),
    monitor_version: int = Query(ge=1),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await run_sync_read(
            container.services.plan_workflow.review,
            subject_id,
            plan_id,
            version,
            monitor_id,
            monitor_version,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            headers={"Cache-Control": "no-store"},
            detail={
                "code": error.code,
                "message": "This exact Plan version is unavailable for the selected Research "
                "Subject. The Monitor binding remains unchanged.",
            },
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: str})},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/research/{subject_id}/plans/{plan_id}/versions/{version}/reason")
async def plan_version_reason(
    request: Request, subject_id: str, plan_id: str, version: Annotated[int, Path(ge=1)],
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)

    def read() -> dict[str, object]:
        data = container.services.plan_workflow.version_reason(subject_id, plan_id, version)
        reason = data["proposal_reason"]
        if reason:
            data["proposal_reason"] = container.context.secret_redactor.redact_text(reason)
        return data

    return await preview_response("The saved Plan reason is unavailable", read)


@router.get("/api/research/{subject_id}/plans/{plan_id}/workflow")
async def plan_workflow(
    request: Request,
    subject_id: str,
    plan_id: str,
    version: int = Query(ge=1),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.plan_workflow.get, subject_id, plan_id, version
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": error.code,
                "message": "Plan context changed or is unavailable. Reload Research.",
            },
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: str})},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/retro/{run_id}/workflow")
async def retro_workflow(request: Request, run_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(container.services.trade_retro.workflow, run_id)
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": error.code,
                "message": "Retro context is unavailable. Reload the review.",
            },
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/retro/{run_id}/review-receipt")
async def retro_review_receipt(
    request: Request,
    run_id: str,
    idempotency_key: str = Query(min_length=1, max_length=200),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.trade_retro.review_receipt,
            run_id,
            idempotency_key,
        )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": "The review receipt does not match this run."},
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data), "request_id": idempotency_key},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/retro/{run_id}/review-versions/{version}")
async def retro_review_version(
    request: Request, run_id: str, cutoff: AwareDatetime,
    version: int = Path(ge=1), review_id: str = Query(min_length=1, max_length=128),
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    try:
        value = await run_sync_read(service.review_version, run_id, version, review_id, cutoff)
    except TradingPartnerError:
        raise HTTPException(409, "The exact period review is unavailable") from None
    return JSONResponse(
        {"data": value.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


@router.get("/api/retro/review-by-id/{review_id}")
async def retro_review_by_id(
    request: Request, cutoff: AwareDatetime, review_id: str = Path(min_length=1, max_length=128),
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    try:
        value = await run_sync_read(service.review_by_id, review_id, cutoff)
    except TradingPartnerError:
        raise HTTPException(409, "The exact period review is unavailable") from None
    return JSONResponse(
        {"data": value.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


@router.get("/api/retro/{run_id}/detail")
async def retro_detail(request: Request, run_id: str) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(container.services.trade_retro.detail, run_id)
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=404,
            detail={
                "code": error.code,
                "message": "The selected historical review is unavailable.",
            },
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})

@router.get("/api/retro/action-period-summary")
async def retro_action_period_summary(
    request: Request, start: date, end: date, offset: int = Query(0, ge=0),
    through: AwareDatetime | None = None,
) -> JSONResponse:
    if start > end:
        raise HTTPException(422, "Check the period end date range")
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    try:
        value = await run_sync_read(
            service.action_period_summary, start, end, offset=offset, through=through,
        )
    except TradingPartnerError:
        raise HTTPException(409, "Saved action outcomes are unavailable") from None
    return JSONResponse({"data": jsonable_encoder(value)}, headers={"Cache-Control": "no-store"})


@router.get("/api/retro/action-summary")
async def retro_action_summary(
    request: Request, query: Annotated[RetroActionSummaryRead, Query()],
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    source = RetroReviewReference.model_validate(query.model_dump(exclude={"through"}))
    try:
        value = await run_sync_read(service.action_summary, source, through=query.through)
    except TradingPartnerError:
        raise HTTPException(409, "The exact period review summary is unavailable") from None
    return JSONResponse({"data": jsonable_encoder(value)}, headers={"Cache-Control": "no-store"})


@router.get("/api/retro/action-follow-ups")
async def retro_action_follow_ups(
    request: Request, query: Annotated[RetroActionFollowUpRead, Query()],
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    source = RetroActionReference.model_validate(query.model_dump(
        exclude={"request_id", "before", "through"},
    ))
    try:
        value = await run_sync_read(
            service.action_follow_ups, source, query.request_id, before=query.before,
            through=query.through,
        )
    except TradingPartnerError:
        raise HTTPException(409, "The exact period review action is unavailable") from None
    return JSONResponse({"data": jsonable_encoder(value)}, headers={"Cache-Control": "no-store"})


@router.post("/api/retro/action-follow-ups")
async def save_retro_action_follow_up(
    request: Request, body: RetroActionFollowUpInput | RetroActionDeadlineInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.trade_retro
    try:
        value = await asyncio.to_thread(service.save_action_follow_up, body)
    except TradingPartnerError:
        raise HTTPException(409, "The exact follow-up request could not be saved") from None
    data = {"source": body.source, "request_id": body.idempotency_key, "receipt": value}
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/note-desk")
async def note_desk(
    request: Request,
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    snapshot: str | None = Query(default=None, pattern=r"^[0-9a-f]{64}$"),
) -> JSONResponse:
    body = NoteSearchRequest(limit=limit, offset=offset, snapshot=snapshot)
    return await search_notes(request, body)


class NoteSearchRequest(BaseModel):
    snapshot: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    model_config = ConfigDict(extra="forbid")
    query: str = Field(default="", max_length=200)
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=30, ge=1, le=100)


@router.post("/api/note-desk/search")
async def search_notes(request: Request, body: NoteSearchRequest) -> JSONResponse:
    # Read-only POST keeps private title searches out of URLs/access logs.
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(container.services.note_desk.browse, **body.model_dump())
    except DataContractError:
        raise HTTPException(409, "Saved notes changed. Reload the first page.") from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/note-desk/{revision_id}")
async def note_desk_detail(
    request: Request,
    revision_id: str,
    scope: Literal["full", "account_context", "conclusions"] = "full",
    include_content: bool = False,
    include_discussions: bool = False,
    include_portfolio: bool = True,
    block_index: int = Query(default=0, ge=0),
    text_offset: int = Query(default=0, ge=0),
    context_cursor: str | None = Query(default=None, min_length=1, max_length=256),
    journal_id: str | None = Query(default=None, min_length=1, max_length=128),
    cutoff_decision_id: str | None = Query(default=None, min_length=1, max_length=128),
) -> JSONResponse:
    desk = cast(ApplicationContainer, request.app.state.container).services.note_desk
    try:
        if scope == "conclusions":
            data = await run_sync_read(
                desk.saved_conclusions, revision_id, decision_id=cutoff_decision_id,
                journal_id=journal_id, private_content_authorized=include_content,
                text_offset=text_offset,
            )
        elif cutoff_decision_id is not None:
            if (
                scope != "full" or not include_content or include_discussions
                or journal_id is not None or context_cursor is not None
            ):
                raise HTTPException(422, detail="Read the historical note passage separately.")
            data = await run_sync_read(
                desk.note, revision_id, include_content=True, private_content_authorized=True,
                block_index=block_index, text_offset=text_offset,
                cutoff_decision_id=cutoff_decision_id,
            )
        elif scope == "account_context":
            if (
                include_content or include_discussions or journal_id
                or block_index or text_offset or not include_portfolio
            ):
                raise HTTPException(
                    422, detail="Read account context separately from note text or history.",
                )
            data = await asyncio.to_thread(desk.account_context, revision_id, cursor=context_cursor)
        else:
            data = await asyncio.to_thread(
                desk.note,
                revision_id,
                include_content=include_content,
                private_content_authorized=include_content,
                block_index=block_index,
                text_offset=text_offset,
                context_cursor=context_cursor,
                journal_id=journal_id,
                include_discussions=include_discussions,
                include_portfolio=include_portfolio,
            )
    except TradingPartnerError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": error.code,
                "message": "This exact note revision is unavailable. Reload the note list.",
            },
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/note-desk/{revision_id}/history")
async def note_history(
    request: Request,
    revision_id: str,
    cursor: str | None = Query(default=None, min_length=1, max_length=256),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.note_desk.history,
            revision_id,
            cursor=cursor,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="Note history changed or is unavailable. Reload the first page.",
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/note-desk/{revision_id}/conclusion-receipt")
async def note_conclusion_receipt(
    request: Request,
    revision_id: str,
    request_id: str = Query(min_length=1, max_length=128),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.note_desk.conclusion_receipt,
            revision_id,
            request_id,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="Conclusion receipt is unavailable for this note.",
        ) from None
    return JSONResponse({"data": jsonable_encoder(data)}, headers={"Cache-Control": "no-store"})


@router.get("/api/note-desk/{revision_id}/history-trades")
async def note_history_trades(
    request: Request,
    revision_id: str,
    start: datetime,
    end: datetime,
    cursor: str | None = Query(default=None, min_length=1, max_length=256),
) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)
    try:
        data = await asyncio.to_thread(
            container.services.note_desk.history_trades,
            revision_id,
            start=start,
            end=end,
            cursor=cursor,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409,
            detail="Transaction window changed or is unavailable. Reload the first page.",
        ) from None
    return JSONResponse(
        {"data": jsonable_encoder(data, custom_encoder={Decimal: decimal_to_wire_string})},
        headers={"Cache-Control": "no-store"},
    )
