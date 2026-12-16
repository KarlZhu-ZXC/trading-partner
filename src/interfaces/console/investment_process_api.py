"""Explicit read projection. POST keeps account identities out of URLs and history."""

from decimal import Decimal
from hashlib import sha256
from typing import Annotated, cast

from fastapi import APIRouter, HTTPException, Path, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from application.dto.account_transactions import CycleExcursionQuery
from application.dto.investment_process import (
    DecisionLessonScope,
    InvestmentProcessInput,
    ProcessActivityAnchor,
    ProcessActivityPlanInput,
    ProcessDecisionAnchor,
    ProcessExecutionTimeInput,
    ProcessPlanHistoryInput,
)
from application.services.cycle_excursion_service import CycleExcursionEvidenceGap
from bootstrap import ApplicationContainer
from domain.common.errors import (
    DataContractError,
    ProviderAuthenticationError,
    ProviderEntitlementError,
    TradingPartnerError,
)
from interfaces.shared.durable_reads import run_sync_read

router = APIRouter()
_SCHWAB_AUTH_UNAVAILABLE = (
    "Schwab authorization could not be verified. Check Schwab sign-in in Operations."
)


@router.post("/api/investment-process/fill-cycle/read")
async def read_fill_cycle(request: Request, body: ProcessActivityAnchor) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.account_transactions
    try:
        result = await run_sync_read(service.review_fill_cycle, body)
    except TradingPartnerError:
        raise HTTPException(409, "The saved fill or its cycle could not be verified") from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.post("/api/investment-process/broker-execution-time/read")
async def read_broker_execution_time(
    request: Request, body: ProcessExecutionTimeInput,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    try:
        fill = await run_sync_read(service.execution_fill, body.anchor)
        result = await service.broker_execution_time(
            fill, include_market=body.confirmation == "read_broker_execution_and_sip",
        )
    except DataContractError as error:
        raise HTTPException(409, error.message) from None
    except ProviderAuthenticationError:
        raise HTTPException(
            503, _SCHWAB_AUTH_UNAVAILABLE, headers={"Cache-Control": "no-store"},
        ) from None
    except TradingPartnerError:
        raise HTTPException(503, "Schwab order detail is unavailable") from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


@router.post("/api/investment-process/lessons/read")
async def read_lesson_suggestions(request: Request, body: DecisionLessonScope) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    result = await run_sync_read(service.lessons, body)
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


class JournalReceiptRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(
        pattern=(
            r"^(console-journal-(decision|entry)-|console-execution-review:)"
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
        )
    )
    include_observation_review: bool = False


@router.post("/api/investment-process/receipts/read")
async def read_journal_receipt(request: Request, body: JournalReceiptRead) -> JSONResponse:
    services = cast(ApplicationContainer, request.app.state.container).services
    review_data = None
    if body.request_id.startswith("console-journal-entry-"):
        entry = await run_sync_read(services.journal.recorded_request, body.request_id)
        value = entry.model_dump(
            mode="json", include={"journal_id", "subject_id", "entry_type", "created_at"}
        ) if entry else None
    elif body.request_id.startswith("console-journal-decision-"):
        decision = await run_sync_read(services.decisions.recorded_request, body.request_id)
        value = (
            decision.model_dump(
                mode="json",
                include={
                    "decision_id",
                    "subject_id",
                    "decided_by",
                    "decided_at",
                    "recorded_at",
                    "decision_type",
                    "external_note_revision_id",
                    "trade_plan_id",
                    "trade_plan_version",
                    "primary_instrument_id",
                    "scenario",
                    "strategy_code",
                    "strategy_version",
                    "supersedes_decision_id",
                },
            )
            if decision
            else None
        )
        if body.include_observation_review and decision and decision.external_note_revision_id:
            try:
                review = await run_sync_read(
                    services.external_note_reviews.get_for_revision,
                    decision.external_note_revision_id,
                )
                if review is not None and review.subject_id == decision.subject_id:
                    review_data = review.model_dump(mode="json", include={
                        "review_id", "note_revision_id", "subject_id", "version", "status",
                        "decision_id", "idempotency_key",
                    })
            except Exception:  # noqa: BLE001 - the independently saved Decision remains readable
                review_data = None
    else:
        annotation = await run_sync_read(
            services.activity_annotations.recorded_request, body.request_id
        )
        value = (
            annotation.model_dump(
                mode="json",
                include={
                    "annotation_id",
                    "idempotency_key",
                    "actor",
                    "version",
                    "status",
                    "provider",
                    "account_ref",
                    "provider_transaction_id",
                    "subject_id",
                    "decision_id",
                    "trade_plan_id",
                    "trade_plan_version",
                    "classification",
                    "order_intent_id",
                },
            )
            if annotation
            else None
        )
        if annotation is not None and value is not None:
            value["note_sha256"] = sha256(
                f"{body.request_id}\n{annotation.note or ''}".encode()
            ).hexdigest()
    return JSONResponse(
        {
            "request_id": body.request_id,
            "status": "RECORDED" if value else "NOT_FOUND",
            "receipt": value,
            **({"observation_review": review_data} if body.include_observation_review else {}),
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/investment-process/read")
async def read_process(request: Request, body: InvestmentProcessInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    result = await run_sync_read(service.read, body)
    return JSONResponse(
        {"data": result.model_dump(mode="json")},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/investment-process/plan-history/read")
async def read_plan_history(request: Request, body: ProcessPlanHistoryInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    try:
        result = await run_sync_read(service.plan_history, body)
    except TradingPartnerError as error:
        raise HTTPException(
            422,
            "Plan history is unavailable for this Decision",
            headers={"Cache-Control": "no-store"},
        ) from error
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.post("/api/investment-process/activity-plan/read")
async def read_activity_plan(request: Request, body: ProcessActivityPlanInput) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    try:
        result = await run_sync_read(service.activity_plan, body)
    except TradingPartnerError:
        raise HTTPException(
            409, "The exact linked Plan version is unavailable",
            headers={"Cache-Control": "no-store"},
        ) from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.get("/api/investment-process/decisions/{subject_id}/{decision_id}/links")
async def read_decision_links(
    request: Request,
    subject_id: Annotated[str, Path(max_length=128)],
    decision_id: Annotated[str, Path(max_length=128)],
    offset: Annotated[int, Query(ge=0)] = 0,
    as_of: AwareDatetime | None = None,
) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.investment_process
    anchor = ProcessDecisionAnchor(kind="decision", subject_id=subject_id, decision_id=decision_id)
    try:
        result = await run_sync_read(service.decision_links, anchor, offset=offset, as_of=as_of)
    except TradingPartnerError:
        raise HTTPException(
            404, "Decision links are unavailable", headers={"Cache-Control": "no-store"}
        ) from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"}
    )


@router.post("/api/journal/cycles/excursions/read")
async def read_cycle_excursions(request: Request, body: CycleExcursionQuery) -> JSONResponse:
    service = cast(ApplicationContainer, request.app.state.container).services.cycle_excursions
    result: dict[str, object] = {
        "scope": body.model_dump(mode="json", exclude_unset=True), "status": "UNAVAILABLE",
    }
    try:
        path = await run_sync_read(service.prepare, body)
        result["data"] = await service.read(path)
        result["status"] = "AVAILABLE"
    except ProviderEntitlementError:
        result["gap"] = (
            "Alpha Vantage requires the historical daily data entitlement for this read."
        )
    except CycleExcursionEvidenceGap as error:
        result.update(gap=error.message, evidence=error.details)
    except TradingPartnerError as error:
        result["gap"] = (
            error.message
            if isinstance(error, DataContractError) and not error.details
            else f"Price or execution path unavailable ({error.code})."
        )
    return JSONResponse(
        jsonable_encoder(result, custom_encoder={Decimal: str}),
        headers={"Cache-Control": "no-store"},
    )
