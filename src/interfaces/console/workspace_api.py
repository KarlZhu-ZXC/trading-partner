"""Private local workspace. Keep free text out of URLs and request logs."""

from typing import cast

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field

from application.ports.workspace_search import WorkspaceKind
from bootstrap import ApplicationContainer
from interfaces.console._shared import ConsoleRequestModel, preview_response

router = APIRouter()


class WorkspaceRead(ConsoleRequestModel):
    query: str = Field(default="", max_length=256)
    instrument_id: str | None = Field(None, min_length=1, max_length=128)
    kind: WorkspaceKind | None = None
    offset: int = Field(0, ge=0, le=200_000, multiple_of=8)
    chart_through: AwareDatetime | None = None
    boundary: str | None = Field(None, pattern=r"^[a-f0-9]{64}$")


@router.post("/api/workspace/read")
async def read_workspace(request: Request, body: WorkspaceRead) -> JSONResponse:
    workspace = cast(ApplicationContainer, request.app.state.container).services.workspace
    return await preview_response(
        "无法核对这些记录，请重新搜索。", workspace.read, **body.model_dump()
    )


class SavedPlanRead(ConsoleRequestModel):
    subject_id: str = Field(min_length=1, max_length=128)
    plan_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1, strict=True)
    instrument_id: str = Field(min_length=1, max_length=128)
    created_at: AwareDatetime
    reference_price_at: AwareDatetime


@router.post("/api/workspace/plan/read")
async def read_saved_plan(request: Request, body: SavedPlanRead) -> JSONResponse:
    container = cast(ApplicationContainer, request.app.state.container)

    def read() -> dict[str, object]:
        plan = container.services.plan_workflow.saved_version(**body.model_dump())
        data = plan.model_dump(mode="json")
        redact = container.context.secret_redactor.redact_text
        data["notes"] = redact(data["notes"])
        for condition in data["conditions"]:
            condition["description"] = redact(condition["description"])
        return data

    return await preview_response("无法核对所选交易计划版本，请重新搜索。", read)
