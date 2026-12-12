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
        "Unable to verify these records. Search again.", workspace.read, **body.model_dump()
    )
