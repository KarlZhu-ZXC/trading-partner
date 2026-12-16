"""FastAPI surface for the loopback-only Trading Partner console."""

from __future__ import annotations

import asyncio
import secrets
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict
from datetime import datetime
from typing import Annotated, Any, Literal, cast

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import Field, ValidationError

from application import __version__
from application.dto.behavior import BehaviorSummaryQueryInput
from application.dto.catalyst_agenda_sync import (
    CatalystAgendaSyncInput,
)
from application.dto.monitoring import (
    MonitorArchiveInput,
    MonitorEventListInput,
    MonitorRunListInput,
)
from application.services.trade_retro_schedule import trade_retro_weekly_windows
from bootstrap import ApplicationContainer, build_default_application
from domain.common.enums import VendorId
from domain.common.errors import TradingPartnerError
from domain.portfolio.enums import AccountTransactionKind
from interfaces.console._shared import (
    ConsoleRequestModel,
    failure_payload,
    run_backup_inventory_read,
)
from interfaces.console.account_aliases import read_account_aliases
from interfaces.console.activity_review_api import router as activity_review_router
from interfaces.console.agent_api import build_agent_runtime_state
from interfaces.console.agent_api import router as agent_router
from interfaces.console.capabilities import create_capability_registry
from interfaces.console.capability_usage_api import router as capability_usage_router
from interfaces.console.catalog import registry_catalog
from interfaces.console.catalyst_impact_api import router as catalyst_impact_router
from interfaces.console.chart_drawing_api import router as chart_drawing_router
from interfaces.console.execution_review_api import router as execution_review_router
from interfaces.console.investment_process_api import router as investment_process_router
from interfaces.console.journal_history import journal_history
from interfaces.console.note_position_api import router as note_position_router
from interfaces.console.note_relative_strength_api import router as note_relative_strength_router
from interfaces.console.observation_api import router as observation_router
from interfaces.console.observation_refresh_api import router as observation_refresh_router
from interfaces.console.overview_api import router as overview_router
from interfaces.console.playbook_api import router as playbook_router
from interfaces.console.portfolio_budget_api import router as portfolio_budget_router
from interfaces.console.portfolio_opportunity_api import router as portfolio_opportunity_router
from interfaces.console.position_sleeve_api import router as position_sleeve_router
from interfaces.console.process_navigation import router as process_navigation_router
from interfaces.console.request_context import (
    _container,
    _invoke_capability,
    _sanitized_error,
)
from interfaces.console.research_links_api import router as research_links_router
from interfaces.console.review_api import router as review_router
from interfaces.console.runtime_identity import build_runtime_identity, python_source_fingerprint
from interfaces.console.valuation_api import router as valuation_router
from interfaces.console.workspace_api import router as workspace_router
from interfaces.shared.durable_reads import run_sync_read
from interfaces.shared.subject_transport import (
    canonical_subject_transport as _canonical_subject_transport,
)


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.console_session_token = secrets.token_urlsafe(32)
    app.state.python_source_at_start = await asyncio.to_thread(python_source_fingerprint)
    container = build_default_application()
    registry = create_capability_registry(container)
    app.state.container = container
    app.state.capability_registry = registry
    app.state.capabilities = registry_catalog(registry)
    agent_state = build_agent_runtime_state(container, registry)
    app.state.agent_runtime_state = agent_state
    # Keep the three collaborators discoverable for channel adapters and
    # diagnostics without exposing any model credentials or endpoint details.
    app.state.agent_runtime = agent_state.runtime
    app.state.agent_gateway = agent_state.capability_gateway
    app.state.agent_context = agent_state.context_service
    app.state.agent_action_gateway = agent_state.action_gateway
    app.state.schwab_oauth_task = None
    app.state.observation_analysis_task = None
    app.state.observation_analysis_errors = {}
    try:
        yield
    finally:
        note_task = getattr(app.state, "observation_analysis_task", None)
        if note_task is not None and not note_task.done():
            note_task.cancel()
            with suppress(asyncio.CancelledError):
                await note_task
        refresh_tasks = list(getattr(app.state, "observation_refresh_tasks", {}).values())
        for refresh_task in refresh_tasks:
            refresh_task.cancel()
        await asyncio.gather(*refresh_tasks, return_exceptions=True)
        await container.aclose()


app = FastAPI(
    title="Trading Partner Local Console API",
    description="Loopback-only operational UI and validated MCP capability execution.",
    version=__version__,
    lifespan=_lifespan,
)

app.include_router(observation_refresh_router)
app.include_router(overview_router)
app.include_router(research_links_router)
app.include_router(note_position_router)
app.include_router(capability_usage_router)
app.include_router(chart_drawing_router)
app.include_router(portfolio_budget_router)
app.include_router(portfolio_opportunity_router)
app.include_router(catalyst_impact_router)
app.include_router(note_relative_strength_router)
app.include_router(investment_process_router)
app.include_router(playbook_router)
app.include_router(activity_review_router)
app.include_router(workspace_router)
app.include_router(position_sleeve_router)
app.include_router(process_navigation_router)


@app.exception_handler(RequestValidationError)
async def _invalid_console_request(request: Request, error: RequestValidationError) -> JSONResponse:
    """Never echo private request bodies or validator exception context."""
    return JSONResponse(status_code=422, content={
        "detail": "Invalid Console request",
        "code": "CONSOLE_REQUEST_INVALID",
    })

_CONSOLE_HOSTS = frozenset({"127.0.0.1", "localhost"})
_CONSOLE_ORIGINS = frozenset(
    {
        "http://127.0.0.1:3000",
        "http://localhost:3000",
    }
)
_CONSOLE_TOKEN_HEADER = "X-Trading-Partner-Console-Token"


@app.middleware("http")
async def _enforce_console_boundary(request: Request, call_next: Any) -> Any:
    """Keep browser writes inside the current loopback Console session."""
    hostname = request.url.hostname
    if hostname not in _CONSOLE_HOSTS:
        return JSONResponse(status_code=400, content={"detail": "Invalid console host"})

    origin = request.headers.get("origin")
    if origin is not None and origin not in _CONSOLE_ORIGINS:
        return JSONResponse(status_code=403, content={"detail": "Console origin is not allowed"})

    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        expected = getattr(request.app.state, "console_session_token", None)
        supplied = request.headers.get(_CONSOLE_TOKEN_HEADER)
        if (
            not isinstance(expected, str)
            or not isinstance(supplied, str)
            or not secrets.compare_digest(supplied, expected)
        ):
            return JSONResponse(
                status_code=403,
                content={"detail": "Console session token is missing or expired",
                             "code": "CONSOLE_SESSION_EXPIRED"},
            )
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(_CONSOLE_ORIGINS),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Accept", "Content-Type", _CONSOLE_TOKEN_HEADER],
)

app.include_router(agent_router)


def _runtime_identity(request: Request) -> dict[str, object]:
    """Return safe on-disk source/build identity for Operations diagnostics."""

    database = getattr(getattr(_container(request), "resources", None), "database", None)
    reader = getattr(database, "migration_heads", None)
    try:
        actual_heads = tuple(reader()) if callable(reader) else ()
    except Exception:  # noqa: BLE001 — diagnostics must stay available on schema failure
        actual_heads = ()
    return build_runtime_identity(
        schema_actual_heads=actual_heads,
        python_source_at_start=getattr(request.app.state, "python_source_at_start", None),
    ).as_dict()


@app.get("/api/runtime-identity")
async def runtime_identity(request: Request) -> JSONResponse:
    return JSONResponse(
        {"runtime_identity": await run_sync_read(_runtime_identity, request)},
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/account-aliases")
async def account_aliases(request: Request) -> JSONResponse:
    try:
        aliases = read_account_aliases(_container(request).settings.runtime_root)
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Account aliases unavailable") from None
    return JSONResponse({"aliases": aliases}, headers={"Cache-Control": "no-store"})


class ToolInvokeRequest(ConsoleRequestModel):
    tool_name: str = Field(min_length=1, max_length=100)
    arguments: dict[str, Any] = Field(default_factory=dict)
    confirmation: str | None = Field(default=None, max_length=100)
    preserve_full_result: bool = False


class MonitorArchiveRequest(ConsoleRequestModel):
    expected_version: int = Field(ge=1)
    confirmation: Literal["monitor_archive"]


ConsoleAction = Literal[
    "monitor_run_due",
    "post_market_sync_due",
    "post_market_sync_catch_up",
    "notification_test",
    "notification_flush",
    "database_backup",
    "cache_prune_preview",
    "cache_prune_apply",
    "schwab_oauth_renew",
    "schwab_oauth_renew_confirmed",
]


class ConsoleActionRequest(ConsoleRequestModel):
    action: ConsoleAction
    confirmation: str = Field(min_length=1, max_length=100)
    retention_days: int = Field(default=30, ge=1, le=3650)


class AgendaSyncRequest(ConsoleRequestModel):
    window_days: int = Field(default=30, ge=1, le=180)
    instrument_ids: tuple[str, ...] = ()
    fred_release_ids: tuple[int, ...] = ()
    as_of: datetime | None = None
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=128)


class AgendaMeetingNoticeRequest(ConsoleRequestModel):
    version: int = Field(ge=1, strict=True)


class AgendaSummaryRequest(ConsoleRequestModel):
    window_days: int = Field(default=7, ge=1, le=30)


def _schwab_oauth_status(request: Request) -> dict[str, Any]:
    manager = _container(request).operations.schwab_oauth
    if manager is None:
        return {
            "configured": False,
            "flow": {
                "state": "IDLE",
                "message_code": "SCHWAB_OAUTH_NOT_CONFIGURED",
                "retry_requires_confirmation": False,
            },
            "token_health": None,
        }
    return {
        "configured": True,
        "flow": asdict(manager.status()),
        "token_health": manager.token_health().model_dump(mode="json"),
    }


async def _start_schwab_oauth(
    request: Request,
    *,
    confirm_retry_after_failure: bool,
) -> dict[str, Any]:
    manager = _container(request).operations.schwab_oauth
    if manager is None:
        raise HTTPException(status_code=422, detail="Schwab OAuth is not configured")

    running_task = request.app.state.schwab_oauth_task
    if running_task is not None and not running_task.done():
        return _schwab_oauth_status(request)

    current = manager.status()
    if current.state.value == "ACTIVE":
        return _schwab_oauth_status(request)
    if current.retry_requires_confirmation and not confirm_retry_after_failure:
        raise HTTPException(
            status_code=409,
            detail="Close the previous Schwab authorization tab before starting a new flow",
        )

    task = asyncio.create_task(
        asyncio.to_thread(
            manager.renew,
            confirm_retry_after_failure=confirm_retry_after_failure,
        )
    )
    request.app.state.schwab_oauth_task = task
    for _ in range(20):
        await asyncio.sleep(0.025)
        if task.done() or manager.status().state.value == "ACTIVE":
            break
    return _schwab_oauth_status(request)


@app.get("/api/health")
async def health(request: Request) -> dict[str, Any]:
    return cast(
        dict[str, Any],
        await _invoke_capability(request, "system_health", {}, preserve_full_result=True),
    )


@app.get("/api/capabilities")
def capabilities(request: Request) -> dict[str, Any]:
    items: list[dict[str, Any]] = request.app.state.capabilities
    return {"count": len(items), "items": items}


@app.get("/api/session")
def console_session(request: Request) -> dict[str, str]:
    """Issue the opaque token used by this process's loopback Console UI."""
    return {"token": cast(str, request.app.state.console_session_token)}


@app.post("/api/tools/invoke")
async def invoke_tool(request: Request, payload: ToolInvokeRequest) -> dict[str, Any]:
    result = await _invoke_capability(
        request,
        payload.tool_name,
        payload.arguments,
        confirmation=payload.confirmation,
        preserve_full_result=payload.preserve_full_result,
    )
    return {
        "tool_name": payload.tool_name,
        "result": jsonable_encoder(result),
    }


@app.post("/api/actions/run")
async def run_action(request: Request, payload: ConsoleActionRequest) -> dict[str, Any]:
    if payload.confirmation != payload.action:
        raise HTTPException(status_code=409, detail="Action confirmation does not match")
    container = _container(request)
    action = payload.action
    lock = None
    acquired = False
    result: object
    try:
        if action == "monitor_run_due":
            lock = container.resources.monitor_run_lock
            acquired = lock.acquire()
            if not acquired:
                raise HTTPException(status_code=409, detail="Monitor run is already active")
            result = await container.operations.monitor_dispatch.run_due()
        elif action in {"post_market_sync_due", "post_market_sync_catch_up"}:
            lock = container.resources.post_market_sync_lock
            acquired = lock.acquire()
            if not acquired:
                raise HTTPException(status_code=409, detail="Post-market sync is already active")
            if action == "post_market_sync_due":
                result = await container.operations.post_market_sync.run_if_due()
            else:
                result = await container.operations.post_market_sync.catch_up_latest_due()
        elif action == "notification_test":
            result = await container.operations.notifications.send_test()
        elif action == "notification_flush":
            lock = container.resources.monitor_run_lock
            acquired = lock.acquire()
            if not acquired:
                raise HTTPException(status_code=409, detail="Monitor operation is already active")
            result = await container.operations.notifications.flush_pending()
        elif action == "database_backup":
            result = container.operations.maintenance.backup()
        elif action in {"schwab_oauth_renew", "schwab_oauth_renew_confirmed"}:
            result = await _start_schwab_oauth(
                request,
                confirm_retry_after_failure=action == "schwab_oauth_renew_confirmed",
            )
        else:
            result = container.operations.maintenance.prune_expired_cache(
                retention_days=payload.retention_days,
                dry_run=action == "cache_prune_preview",
            )
        return {"action": action, "result": jsonable_encoder(result)}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=422,
            detail=_sanitized_error(request, error),
        ) from None
    finally:
        if lock is not None and acquired:
            lock.release()


@app.get("/api/monitors")
async def monitors(
    request: Request,
    scope: Literal["all", "dashboard"] = "all",
    run_limit: int = Query(default=20, ge=1, le=100),
    event_limit: int = Query(default=50, ge=1, le=500),
) -> dict[str, Any]:
    dashboard = _canonical_subject_transport(
        await _invoke_capability(
            request, "monitor_read", {"request": {"operation": "dashboard", "status": None}},
            preserve_full_result=True,
        )
    )
    if scope == "dashboard":
        try:
            delivery = await run_sync_read(_container(request).operations.notifications.status)
            status = delivery.model_dump(mode="json")
        except Exception:
            status = {"enabled": None}
        return {"dashboard": dashboard, "delivery": status}
    return {
        "dashboard": dashboard,
        "runs": _canonical_subject_transport(
            await _invoke_capability(
                request,
                "monitor_read",
                {"request": {"operation": "runs", "limit": run_limit}},
                preserve_full_result=True,
            )
        ),
        "events": _canonical_subject_transport(
            await _invoke_capability(
                request,
                "monitor_read",
                {"request": {"operation": "events", "limit": event_limit}},
                preserve_full_result=True,
            )
        ),
    }


@app.get("/api/monitors/{monitor_id}/history")
async def monitor_history(
    request: Request,
    monitor_id: str,
    view: Literal["runs", "events"],
    offset: int = Query(0, ge=0, le=10_000_000),
) -> dict[str, Any]:
    service = _container(request).services.monitoring
    if view == "runs":
        runs = await run_sync_read(
            service.list_runs, MonitorRunListInput(monitor_id=monitor_id, limit=20, offset=offset)
        )
    else:
        events = await run_sync_read(
            service.list_events,
            MonitorEventListInput(monitor_id=monitor_id, limit=20, offset=offset),
        )
    result = runs if view == "runs" else events
    if not result.ok or result.data is None:
        raise HTTPException(503, "暂时无法读取监控历史，请重试。")
    return cast(dict[str, Any], _canonical_subject_transport(result.data.model_dump(mode="json")))


@app.post("/api/monitors/{monitor_id}/archive")
def archive_monitor(
    monitor_id: str,
    payload: MonitorArchiveRequest,
    request: Request,
) -> dict[str, Any]:
    """Soft-delete one Monitor through the shared application service."""
    result = _container(request).services.monitoring.archive(
        MonitorArchiveInput(
            monitor_id=monitor_id,
            expected_version=payload.expected_version,
            confirmed_by="user",
            idempotency_key=f"console-monitor-archive-{monitor_id}-{payload.expected_version}",
        )
    )
    return result.model_dump(mode="json")


@app.get("/api/accounts")
async def accounts(request: Request) -> dict[str, Any]:
    return cast(
        dict[str, Any],
        await _invoke_capability(
            request,
            "portfolio_get",
            {"request": {"operation": "positions"}},
            preserve_full_result=True,
        ),
    )


@app.get("/api/portfolio")
async def portfolio(
    request: Request,
    transaction_limit: int = Query(default=500, ge=1, le=1000),
    coverage_limit: int = Query(default=100, ge=1, le=500),
    scope: Literal["full", "holdings", "activity", "returns", "risk"] = "full",
) -> dict[str, Any]:
    """Build the durable Portfolio Hub from complete validated read capabilities."""

    if scope == "returns":
        return await _portfolio_return_context(request)

    async def read(
        operation: str, tool: str = "portfolio_get", **filters: int | tuple[str, ...],
    ) -> dict[str, Any]:
        return await _durable_console_call(
            request, tool, {"request": {"operation": operation, **filters}}
        )

    accounts = await read("positions")
    account_data = accounts.get("data") or {}
    snapshot_ids = tuple(row["snapshot_id"] for row in account_data.get("accounts", ()))
    results = {"accounts": accounts}
    if scope in {"full", "activity"}:
        results["transactions"] = await read("transactions", limit=transaction_limit)
        results["trade_cycles"] = await read("trade_cycles", limit=200)
    if scope == "full":
        results.update(await _portfolio_return_context(request))
    if scope in {"full", "holdings"}:
        results["exposure"] = await read("exposure", account_snapshot_ids=snapshot_ids)
    if scope in {"full", "activity"}:
        results["coverage"] = await read("coverage", limit=coverage_limit)
    if scope in {"full", "risk"}:
        results["risk_policy"] = await read("policy", "portfolio_risk_get")
        results["risk_check"] = await read(
            "check", "portfolio_risk_get", account_snapshot_ids=snapshot_ids,
        )
    return results


async def _portfolio_return_context(request: Request) -> dict[str, Any]:
    performance_now = _container(request).context.clock.now()
    performance_series_result = await _durable_console_call(
        request,
        "portfolio_get",
        {
            "request": {
                "operation": "performance_series",
                "start": performance_now.replace(
                    month=1,
                    day=1,
                    hour=0,
                    minute=0,
                    second=0,
                    microsecond=0,
                ),
                "end": performance_now,
            }
        },
    )
    daily_equity_result = await _durable_console_call(
        request,
        "portfolio_get",
        {"request": {"operation": "daily_equity", "limit": 500}},
    )
    return {"performance_series": performance_series_result, "daily_equity": daily_equity_result}


@app.get("/api/retro")
async def trade_retro(request: Request, windows_only: bool = False) -> dict[str, Any]:
    """Read weekly windows, with optional durable run and review history."""

    history = {} if windows_only else cast(
        dict[str, Any],
        await _invoke_capability(
            request,
            "portfolio_get",
            {"request": {"operation": "retro_history", "limit": 50}},
            preserve_full_result=True,
        ),
    )
    review_start, review_end, prepare_start, prepare_end = trade_retro_weekly_windows(
        _container(request).context.clock.now()
    )
    return {
        **history,
        "console_windows": {
            "previous": {"start": review_start, "end": review_end},
            "next": {"start": prepare_start, "end": prepare_end},
        },
    }


def _console_failure(request: Request, error: Exception, code: str) -> dict[str, Any]:
    """Represent one failed console capability without hiding other aggregates."""

    return failure_payload(code, _sanitized_error(request, error))


async def _durable_console_call(
    request: Request,
    tool_name: str,
    arguments: dict[str, Any],
) -> dict[str, Any]:
    """Invoke one complete local read and preserve a per-capability failure envelope."""

    try:
        result = await _invoke_capability(
            request,
            tool_name,
            arguments,
            preserve_full_result=True,
        )
    except Exception as error:  # noqa: BLE001 - one failed tile must not hide the hub
        return _console_failure(request, error, "CONSOLE_DURABLE_CALL_FAILED")
    if isinstance(result, dict):
        return result
    return _console_failure(
        request,
        TypeError(f"{tool_name} returned a non-object result"),
        "CONSOLE_DURABLE_CALL_INVALID",
    )


async def _watchlist_envelopes(request: Request) -> dict[str, Any]:
    """Read groups plus the active Moomoo ``All`` aggregate through validated tools."""

    groups = await _durable_console_call(
        request,
        "watchlist_get",
        {"request": {"operation": "groups"}},
    )
    groups_data = groups.get("data")
    group_items = groups_data.get("groups") if isinstance(groups_data, dict) else None
    source = groups_data.get("source") if isinstance(groups_data, dict) else None
    aggregate_group_name = next(
        (
            str(group["name"])
            for group in group_items or ()
            if isinstance(group, dict)
            and source == "MOOMOO"
            and group.get("group_type") == "SYSTEM"
            and group.get("source_group_key") == "All"
            and group.get("active") is True
            and group.get("name")
        ),
        None,
    )
    item_request: dict[str, Any] = {"operation": "items", "limit": 500}
    if aggregate_group_name is not None:
        item_request["group_name"] = aggregate_group_name
    items = await _durable_console_call(
        request,
        "watchlist_get",
        {"request": item_request},
    )
    return {
        "groups": groups,
        "items": items,
        "scope": {
            "group_name": aggregate_group_name,
            "all_active_moomoo_items": aggregate_group_name is not None,
        },
    }


@app.get("/api/watchlist")
async def watchlist(request: Request) -> dict[str, Any]:
    """Return the durable Watchlist items while retaining its groups envelope."""

    return await _watchlist_envelopes(request)


def _research_state_failure(request: Request, error: Exception) -> dict[str, Any]:
    """Keep one Research Subject visible when its state read fails.

    The research console is an audit/read surface.  A broken state read for one
    Research Subject must therefore remain a normal failed envelope rather than
    aborting the whole aggregate.  The exception text is passed through the
    same secret redactor used by the other console endpoints.
    """

    return failure_payload("CONSOLE_RESEARCH_STATE_READ_FAILED", _sanitized_error(request, error))


app.include_router(review_router)


app.include_router(valuation_router)


@app.get("/api/research")
async def research(
    request: Request,
    scope: Literal["full", "library", "subject"] = "full",
    subject_id: str | None = Query(default=None, min_length=1, max_length=100),
) -> dict[str, Any]:
    """Read a compact library, one full Subject state, or the legacy full workspace.

    The library is an application-owned read projection. Actionable state reads
    retain the validated capability registry and its full local result, including
    exact Candidate identities, Conditions, and review details. Reads never refresh
    providers. The default full scope preserves existing Console clients.
    """

    if scope == "library":
        result = await run_sync_read(_container(request).services.research_state.browse_library)
        if not result.ok or result.data is None:
            raise HTTPException(status_code=422, detail="Research library is unavailable")
        return {"scope": "library", **result.data.model_dump(mode="json")}
    if scope == "subject":
        if subject_id is None:
            raise HTTPException(status_code=422, detail="A Research Subject is required")
        state = await _durable_console_call(
            request, "research_get", {"request": {
                "operation": "state", "case_id": subject_id,
                "include_archived_theses": True, "include_watchlist": True,
            }},
        )
        return {"scope": "subject", "subjects": [{
            "subject": {"subject_id": subject_id}, "state": _canonical_subject_transport(state),
        }]}

    page_size = 200
    offset = 0
    subject_pages: list[dict[str, Any]] = []
    subjects: list[dict[str, Any]] = []

    while True:
        page = await _invoke_capability(
            request,
            "research_get",
            {
                "request": {
                    "operation": "query",
                    "include_archived": True,
                    "limit": page_size,
                    "offset": offset,
                }
            },
            preserve_full_result=True,
        )
        if not isinstance(page, dict):
            page = {
                "ok": False,
                "data": None,
                "warnings": [],
                "errors": [
                    {
                        "code": "CONSOLE_RESEARCH_SUBJECT_LIST_INVALID",
                        "message": "research_get returned a non-object result",
                    }
                ],
                "degraded": True,
            }
        page = _canonical_subject_transport(page)
        subject_pages.append(page)

        page_data = page.get("data")
        page_items = page_data.get("items") if isinstance(page_data, dict) else None
        if not isinstance(page_items, list):
            break
        for subject_wire in page_items:
            if not isinstance(subject_wire, dict):
                continue
            item_id = subject_wire.get("subject_id")
            if not isinstance(item_id, str) or not item_id:
                subjects.append(
                    {
                        "subject": subject_wire,
                        "state": _research_state_failure(
                            request,
                            ValueError("Research Subject is missing subject_id"),
                        ),
                    }
                )
                continue
            try:
                state = await _invoke_capability(
                    request,
                    "research_get",
                    {
                        "request": {
                            "operation": "state",
                            "case_id": item_id,
                            "include_archived_theses": True,
                            "include_watchlist": True,
                        }
                    },
                    preserve_full_result=True,
                )
            except Exception as error:  # noqa: BLE001 - preserve other subjects
                state = _research_state_failure(request, error)
            subjects.append(
                {
                    "subject": subject_wire,
                    "state": _canonical_subject_transport(state),
                }
            )

        if len(page_items) < page_size:
            break
        offset += page_size

    # ``ResearchSubjectListDTO.total`` is the page count, not a global count.
    # The aggregate has already walked every page, so its durable count is the
    # number of valid Research Subject records retained below.
    total = len(subjects)
    return {
        "subjects": subjects,
        "subject_list": {
            "pages": subject_pages,
            "total": total,
            "page_size": page_size,
        },
    }


async def _console_subject_choices(
    request: Request,
    *,
    include_archived: bool,
    selected_subject_id: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Page lightweight Subject choices and load state only for the selected row."""

    page_size = 200
    offset = 0
    subjects: list[dict[str, Any]] = []
    read_ok = True
    while True:
        page = await _durable_console_call(
            request,
            "research_get",
            {
                "request": {
                    "operation": "query",
                    "include_archived": include_archived,
                    "limit": page_size,
                    "offset": offset,
                }
            },
        )
        data = page.get("data") if isinstance(page, dict) else None
        items = data.get("items") if isinstance(data, dict) else None
        if not isinstance(items, list):
            read_ok = False
            break
        for item in items:
            if not isinstance(item, dict):
                continue
            aggregate: dict[str, Any] = {
                "subject": _canonical_subject_transport(item),
                "state": None,
            }
            case_id = item.get("case_id")
            if selected_subject_id is not None and case_id == selected_subject_id:
                aggregate["state"] = _canonical_subject_transport(
                    await _durable_console_call(
                        request,
                        "research_get",
                        {
                            "request": {
                                "operation": "state",
                                "case_id": selected_subject_id,
                                "include_archived_theses": True,
                                "include_watchlist": False,
                            }
                        },
                    )
                )
            subjects.append(aggregate)
        if len(items) < page_size:
            break
        offset += len(items)
    return subjects, {"total": len(subjects), "page_size": page_size, "ok": read_ok}


app.include_router(execution_review_router)


@app.get("/api/decision-workbench")
async def decision_workbench(
    request: Request,
    scope: Literal[
        "full", "notes", "execution", "behavior", "reviews", "overview", "timeline", "cycles",
    ] = "full",
    subject_id: str | None = Query(default=None, min_length=1, max_length=100),
    subject_ids: Annotated[list[str] | None, Query()] = None,
    classification: str | None = Query(default=None, min_length=1, max_length=64),
    classifications: Annotated[list[str] | None, Query()] = None,
    account_refs: Annotated[list[str] | None, Query()] = None,
    instrument_ids: Annotated[list[str] | None, Query()] = None,
    behavior_start: datetime | None = None,
    behavior_end: datetime | None = None,
    cycle_view: Literal["full", "effective"] = "full",
) -> dict[str, Any]:
    """Aggregate one durable Research Subject decision loop for the Console.

    The endpoint deliberately performs no Provider refresh and no user/domain
    write or ReviewItem materialization. The notes scope loads only Subject
    choices, selected judgment state and saved positions. Execution reads saved
    fills, annotations, Decision choices and open review counts. The full scope
    loads state for only the selected Subject, then reads the independent
    Monitor, Agenda, account, transaction, Retro, and Scorecard sections
    concurrently. Each section retains its own envelope so one failed read
    cannot blank the workflow. Each tab uses the same durable readers for its
    own projections.
    """

    if behavior_start is not None and behavior_end is not None:
        try:
            invalid_window = behavior_start > behavior_end
        except TypeError:
            raise HTTPException(
                status_code=422, detail="Dates must use matching timezones"
            ) from None
        if invalid_window:
            raise HTTPException(status_code=422, detail="Start Date must not be after End Date")

    subjects, subject_list = await _console_subject_choices(
        request,
        include_archived=False,
        selected_subject_id=subject_id,
    )
    selected_subject_id = subject_id

    selected = next(
        (
            item
            for item in subjects
            if isinstance(item.get("subject"), dict)
            and item["subject"].get("subject_id") == selected_subject_id
        ),
        None,
    )
    if selected is not None and selected.get("state") is None:
        selected["state"] = _canonical_subject_transport(
            await _durable_console_call(
                request,
                "research_get",
                {
                    "request": {
                        "operation": "state",
                        "case_id": selected_subject_id,
                        "include_archived_theses": True,
                        "include_watchlist": False,
                    }
                },
            )
        )

    if scope == "notes":
        accounts = _canonical_subject_transport(await _durable_console_call(
            request, "portfolio_get", {"request": {"operation": "positions"}},
        ))
        failures = []
        if subject_list.get("ok") is False:
            failures.append("research_subjects")
        if selected is not None and (selected.get("state") or {}).get("ok") is False:
            failures.append("research_state")
        if accounts.get("ok") is False:
            failures.append("accounts")
        return {
            "scope": "notes",
            "selected_subject_id": selected_subject_id if selected is not None else None,
            "subjects": subjects,
            "subject_list": subject_list,
            "accounts": accounts,
            "partial_failures": failures,
            "unloaded_sections": [
                "monitors", "agenda", "timeline", "transactions", "trade_cycles",
                "daily_equity", "performance_series", "behavior", "retro", "scorecards",
                "activity_annotations", "order_intents", "behavior_review_runs", "review_items",
            ],
        }

    cycle_instrument_ids: list[str] = list(instrument_ids or ())
    if subject_ids and not cycle_instrument_ids:
        cycle_instrument_ids = sorted(
            {
                item["subject"]["primary_instrument_id"]
                for item in subjects
                if isinstance(item.get("subject"), dict)
                and item["subject"].get("subject_id") in subject_ids
                and item["subject"].get("primary_instrument_id")
            }
        )
    if selected is not None:
        state_envelope = selected.get("state")
        state_data = state_envelope.get("data") if isinstance(state_envelope, dict) else None
        current_plan = (
            state_data.get("current_trade_plan") if isinstance(state_data, dict) else None
        )
        instrument_id = (
            current_plan.get("instrument_id") if isinstance(current_plan, dict) else None
        )
        if not isinstance(instrument_id, str) or not instrument_id:
            subject_value = selected.get("subject")
            instrument_id = (
                subject_value.get("primary_instrument_id")
                if isinstance(subject_value, dict)
                else None
            )
        if isinstance(instrument_id, str) and instrument_id and not cycle_instrument_ids:
            cycle_instrument_ids.append(instrument_id)

    include_cycles = scope not in {"execution", "timeline"}
    include_review_context = scope in {"full", "overview", "reviews"}
    cycle_end = behavior_end
    if scope == "behavior":
        cycle_instrument_ids = list(instrument_ids or ())
        now = _container(request).context.clock.now()
        try:
            cycle_end = min(behavior_end, now) if behavior_end is not None else now
            if behavior_start is not None and behavior_start > cycle_end:
                raise HTTPException(status_code=422, detail="Start Date is after the read cutoff")
        except TypeError:
            raise HTTPException(status_code=422, detail="Dates must include a timezone") from None
    behavior_filters: dict[str, Any] = {}
    behavior_query = None
    if scope in {"full", "behavior"}:
        behavior_subjects = list(
            dict.fromkeys(subject_ids or ([selected_subject_id] if selected_subject_id else []))
        )
        behavior_filters = {
            "case_id": behavior_subjects[0] if len(behavior_subjects) == 1 else None,
            "account_refs": account_refs or [],
            "instrument_ids": instrument_ids or [],
            "strategy_code": None,
            "classifications": classifications or ([classification] if classification else []),
            "start": behavior_start,
            "end": cycle_end,
            **({"subject_ids": behavior_subjects} if len(behavior_subjects) > 1 else {}),
        }
        if scope == "behavior":
            # Keep the invalid summary isolated from the valid ledger sections.
            with suppress(ValidationError):
                behavior_query = BehaviorSummaryQueryInput.model_validate(behavior_filters)
    try:
        history = await journal_history(
            _container(request).services.account_transactions,
            account_refs=list(account_refs or ()),
            instrument_ids=cycle_instrument_ids,
            start=behavior_start,
            end=cycle_end,
            include_cycles=include_cycles,
            historical_revisions=scope == "behavior",
            behavior=behavior_query,
            include_cycle_diagnostics=cycle_view == "full",
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="Invalid Journal filters") from exc

    def read(tool: str, operation: str, **filters: Any) -> Awaitable[dict[str, Any]]:
        return _durable_console_call(
            request, tool, {"request": {"operation": operation, **filters}}
        )

    reads = {"accounts": read("portfolio_get", "positions")}
    if selected_subject_id is not None:
        reads["timeline"] = read(
            "research_get",
            "timeline",
            case_id=selected_subject_id,
            entity_types=["decision", "journal"],
            limit=20,
        )
    if include_review_context:
        agenda_scope = (
            {"filters": {"case_ids": [selected_subject_id]}} if selected_subject_id else {}
        )
        scorecard_scope = {"case_id": selected_subject_id} if selected_subject_id else {}
        reads.update(
            {
                "monitors": read("monitor_read", "dashboard", status=None),
                "agenda": read(
                    "research_get",
                    "agenda",
                    window_days=90,
                    include_history=False,
                    limit=100,
                    offset=0,
                    **agenda_scope,
                ),
                "scorecards": read(
                    "research_get", "scorecard_history", limit=20, offset=0, **scorecard_scope
                ),
                "retro": read("portfolio_get", "retro_history", limit=50),
            }
        )
    if scope == "full":
        reads["daily_equity"] = read("portfolio_get", "daily_equity", limit=500)
    if scope in {"full", "overview"}:
        performance_now = _container(request).context.clock.now()
        reads["performance_series"] = read(
            "portfolio_get",
            "performance_series",
            start=performance_now.replace(
                month=1, day=1, hour=0, minute=0, second=0, microsecond=0,
            ),
            end=performance_now,
        )
    if behavior_filters and behavior_query is None:
        reads["behavior"] = read("portfolio_get", "behavior_summary", **behavior_filters)
    results = dict(zip(reads, await asyncio.gather(*reads.values()), strict=True))
    if behavior_query is not None:
        results["behavior"] = history["behavior"]
    results.setdefault("timeline", {"ok": True, "data": {"items": [], "total": 0}})
    results["transactions"] = history["transactions"]
    if include_cycles:
        results["trade_cycles"] = history["trade_cycles"]
    sections = {key: _canonical_subject_transport(value) for key, value in results.items()}
    sections["history_filter_options"] = history["filter_options"]
    if selected is not None and isinstance(selected.get("state"), dict):
        sections["research_state"] = selected["state"]
    partial_failures = [name for name, envelope in sections.items() if envelope.get("ok") is False]
    scoped_annotations_complete = False
    try:
        annotation_service = _container(request).services.activity_annotations
        if scope in {"execution", "timeline"}:
            transactions = history["transactions"]
            rows = (transactions.get("data") or {}).get("transactions", [])
            keys = tuple(
                (VendorId(row["provider"]), row["account_ref"], row["provider_transaction_id"])
                for row in rows if scope == "timeline"
                or str(row["kind"]).lower() == AccountTransactionKind.TRADE
            )
            annotations = await run_sync_read(annotation_service.annotations_for_activities, keys)
            scoped_annotations_complete = transactions.get("ok") is True
        else:
            annotations = await run_sync_read(annotation_service.list_annotations, limit=500)
        activity_annotations = [item.model_dump(mode="json") for item in annotations]
    except Exception:  # noqa: BLE001 - retain other durable Journal sections
        activity_annotations = []
        scoped_annotations_complete = False
        partial_failures.append("activity_annotations")
    if subject_list["ok"] is False:
        partial_failures.insert(0, "research_subjects")
    durable_review_items: tuple[Any, ...] = ()
    if include_review_context and selected_subject_id is not None:
        refresh_batch = _container(request).services.review_item_refresh.collect(
            results["agenda"],
            results["retro"],
            results["scorecards"],
            subject_id=selected_subject_id,
        )
        # Collect source coverage without changing materialized or human state.
        partial_failures.extend(refresh_batch.partial_failures)
    try:
        durable_review_items = _container(request).services.review_items.list_open(
            subject_id=selected_subject_id, limit=500,
        )
    except Exception:  # noqa: BLE001 - retain other durable stages when the queue fails
        partial_failures.append("review_items")
    review_metrics = None
    if "review_items" not in partial_failures:
        try:
            review_metrics = (
                _container(request).services.review_items.metrics(subject_id=selected_subject_id)
                .model_dump(mode="json")
            )
        except Exception:  # noqa: BLE001 - a badge read cannot invalidate saved fills or review rows
            partial_failures.append("review_item_metrics")
    response = {
        "scope": scope,
        "selected_subject_id": selected_subject_id if selected is not None else None,
        "subjects": subjects,
        "subject_list": subject_list,
        **{name: value for name, value in sections.items() if name != "research_state"},
        "partial_failures": partial_failures,
        "review_items": [item.model_dump(mode="json") for item in durable_review_items],
        "activity_annotations": activity_annotations,
        "review_item_metrics": review_metrics,
    }
    if scope in {"execution", "timeline"}:
        response["activity_annotations_complete"] = scoped_annotations_complete
    if scope == "execution":
        response["unloaded_sections"] = [
            "trade_cycles",
            "monitors",
            "agenda",
            "scorecards",
            "retro",
            "daily_equity",
            "performance_series",
            "behavior",
            "order_intents",
            "behavior_review_runs",
        ]
        return response
    if scope in {"full", "timeline"}:
        try:
            response["order_intents"] = [
                item.model_dump(mode="json")
                for item in _container(request).services.broker_orders.list_recent(limit=200)
            ]
        except Exception:  # noqa: BLE001 - retain source facts when order history fails
            response["order_intents"] = []
            partial_failures.append("order_intents")
    if scope not in {"full", "reviews"}:
        return response
    try:
        behavior_review_runs = [
            item.model_dump(mode="json")
            for item in _container(request).services.behavior_reviews.history(limit=50)
        ]
    except Exception:  # noqa: BLE001 - do not hide other review evidence
        behavior_review_runs = []
        partial_failures.append("behavior_reviews")
    return {**response, "behavior_review_runs": behavior_review_runs}


app.include_router(observation_router)


@app.get("/api/scorecards")
async def scorecards(
    request: Request,
    outcome: str | None = Query(None, pattern="^[A-Z0-9_]{1,96}$"),
    subject_id: str | None = Query(default=None, min_length=1, max_length=100),
    thesis_id: str | None = Query(default=None, min_length=1, max_length=100),
    limit: int = Query(default=50, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    """Return Research Subjects plus immutable Judgment Scorecard history.

    Both reads stay behind the validated capability registry and remain durable-only.
    A failed history read is retained beside the independently readable Research
    Subjects so the Console can diagnose the exact boundary instead of hiding the
    whole page.
    """

    subjects, subject_list = await _console_subject_choices(
        request,
        include_archived=True,
        selected_subject_id=subject_id,
    )
    history_request: dict[str, Any] = {
        "operation": "scorecard_history",
        "limit": limit,
        "offset": offset,
    }
    if outcome:
        history_request["outcome"] = outcome
    if subject_id is not None:
        history_request["case_id"] = subject_id
    if thesis_id is not None:
        history_request["thesis_id"] = thesis_id
    history = await _durable_console_call(
        request,
        "research_get",
        {"request": history_request},
    )
    return {
        "subjects": subjects,
        "subject_list": subject_list,
        "scorecards": _canonical_subject_transport(history),
    }


@app.get("/api/agenda")
async def catalyst_agenda(
    request: Request,
    as_of: datetime | None = None,
    window_days: int = Query(default=30, ge=1, le=180),
    agenda_item_id: str | None = Query(default=None, min_length=1, max_length=128),
    include_history: bool = False,
    subject_id: str | None = Query(default=None, min_length=1, max_length=128),
    instrument_id: str | None = Query(default=None, min_length=1, max_length=128),
    scope: str | None = Query(default=None, min_length=1, max_length=32),
    kind: str | None = Query(default=None, min_length=1, max_length=32),
    status: str | None = Query(default=None, min_length=1, max_length=32),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    """Return durable Catalyst Agenda items and lightweight Subject choices."""

    filters = {
        key: [value]
        for key, value in (
            ("case_ids", subject_id),
            ("instrument_ids", instrument_id),
            ("scopes", scope),
            ("kinds", kind),
            ("statuses", status),
        )
        if value is not None
    }
    agenda_request: dict[str, Any] = {
        "operation": "agenda",
        "window_days": window_days,
        "include_history": include_history,
        "limit": limit,
        "offset": offset,
    }
    if as_of is not None:
        agenda_request["as_of"] = as_of
    if agenda_item_id is not None:
        agenda_request["agenda_item_id"] = agenda_item_id
    if filters:
        agenda_request["filters"] = filters

    agenda = await _durable_console_call(
        request,
        "research_get",
        {"request": agenda_request},
    )
    subject_aggregates, subject_list = await _console_subject_choices(
        request,
        include_archived=False,
    )
    subject_items = [item["subject"] for item in subject_aggregates]
    subjects = {
        "ok": True,
        "data": {
            "items": subject_items,
            "total": subject_list["total"],
            "has_more": False,
        },
        "warnings": [],
        "errors": [],
        "degraded": False,
    }
    return {
        "agenda": _canonical_subject_transport(agenda),
        "subjects": _canonical_subject_transport(subjects),
    }


@app.post("/api/agenda/sync")
async def catalyst_agenda_sync(request: Request, payload: AgendaSyncRequest) -> dict[str, Any]:
    input_value = CatalystAgendaSyncInput(
        instrument_ids=payload.instrument_ids,
        fred_release_ids=payload.fred_release_ids,
        window_days=payload.window_days,
        as_of=payload.as_of,
        idempotency_key=payload.idempotency_key,
    )
    sync_result = await _container(request).operations.catalyst_agenda_sync.sync(input_value)
    return {"data": jsonable_encoder(sync_result)}


@app.post("/api/agenda/{agenda_item_id}/meeting-notices/read")
async def agenda_meeting_notices(
    request: Request, agenda_item_id: str, payload: AgendaMeetingNoticeRequest,
) -> JSONResponse:
    try:
        result = await _container(request).operations.catalyst_agenda_sync.review_saved_meeting(
            agenda_item_id, payload.version,
        )
    except TradingPartnerError:
        raise HTTPException(
            status_code=409, detail="Unable to verify the original CNINFO meeting notice.",
        ) from None
    return JSONResponse(
        {"data": result.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


@app.get("/api/agenda/outcome-candidates")
async def catalyst_agenda_outcome_candidates(
    request: Request,
    subject_id: str | None = Query(default=None, min_length=1, max_length=128),
    instrument_id: str | None = Query(default=None, min_length=1, max_length=256),
    as_of: datetime | None = None,
    limit: int = Query(default=50, ge=1, le=100),
) -> dict[str, Any]:
    """Read bounded durable outcome candidates; never refresh a Provider."""

    if subject_id is not None:
        candidate_request: dict[str, Any] = {
            "operation": "timeline",
            "case_id": subject_id,
            "entity_types": ["event", "report", "evidence"],
            "limit": limit,
        }
    else:
        candidate_request = {
            "operation": "search",
            "entity_types": ["event", "report", "evidence"],
            "include_superseded": False,
            "limit": limit,
            "offset": 0,
        }
        if instrument_id is not None:
            candidate_request["instrument_id"] = instrument_id
    if as_of is not None:
        candidate_request["as_of"] = as_of
    candidates = await _durable_console_call(
        request,
        "research_get",
        {"request": candidate_request},
    )
    return {"candidates": _canonical_subject_transport(candidates)}


@app.get("/api/agenda/summary-preview")
async def catalyst_agenda_summary_preview(
    request: Request,
    window_days: int = Query(default=7, ge=1, le=30),
) -> dict[str, Any]:
    preview = _container(request).operations.catalyst_agenda_notifications.preview_daily(
        window_days=window_days
    )
    return {"data": jsonable_encoder(preview)}


@app.post("/api/agenda/summary-send")
async def catalyst_agenda_summary_send(
    request: Request,
    payload: AgendaSummaryRequest,
) -> dict[str, Any]:
    receipt = await _container(request).operations.catalyst_agenda_notifications.enqueue_daily(
        window_days=payload.window_days
    )
    return {"data": jsonable_encoder(receipt)}


@app.get("/api/operations")
async def operations(request: Request, include_backups: bool = True) -> dict[str, Any]:
    container = _container(request)
    missing: list[str] = []

    async def capability(name: str, inputs: dict[str, Any]) -> dict[str, Any]:
        try:
            result = await _invoke_capability(request, name, inputs, preserve_full_result=True)
            if isinstance(result, dict) and result.get("ok") is True:
                return result
        except Exception:
            pass  # Raw provider and maintenance errors must not reach a diagnostic response.
        missing.append(name)
        return failure_payload("STATUS_UNAVAILABLE", "Local status unavailable.")

    health = await capability("system_health", {})
    monitor_dashboard = await capability(
        "monitor_read", {"request": {"operation": "dashboard", "status": None}},
    )
    try:
        identity = await run_sync_read(_runtime_identity, request)
    except Exception:
        identity = {}
        missing.append("identity")
    local = await run_sync_read(_operations_status, container)
    try:
        status = container.operations.maintenance.status
        maintenance = (
            await run_backup_inventory_read(request, status)
            if include_backups else await run_sync_read(status, include_backups=False)
        )
        details = maintenance.model_dump(mode="json")
    except Exception:
        details = {}
        missing.append("maintenance")
    return {
        "runtime_identity": identity,
        "maintenance": details,
        "health": health,
        "monitor_dashboard": _canonical_subject_transport(monitor_dashboard),
        "unavailable": sorted(missing + [key for key, value in local.items() if value is None]),
        **local,
    }


@app.get("/api/maintenance/backups")
async def backup_inventory(request: Request) -> JSONResponse:
    read = _container(request).operations.maintenance.backup_inventory
    data = await run_backup_inventory_read(request, read)
    return JSONResponse(
        {"data": data.model_dump(mode="json")}, headers={"Cache-Control": "no-store"},
    )


def _operations_status(container: ApplicationContainer) -> dict[str, Any]:
    services = container.operations

    def read(reader: Callable[[], Any]) -> Any:
        try:
            return reader()
        except Exception:
            return None

    def outbox_entries() -> list[dict[str, Any]]:
        entries = services.notifications.recent_entries(50)
        if not entries:
            return []
        checked_at = container.context.clock.now()
        return [
            {
                "notification_id": item.notification_id,
                "source_type": item.source_type,
                "source_id": item.source_id,
                "channel": item.channel,
                "title": item.title,
                "status": item.status,
                "attempt_count": item.attempt_count,
                "next_attempt_at": item.next_attempt_at,
                "created_at": item.created_at,
                "last_attempt_at": item.last_attempt_at,
                "delivered_at": item.delivered_at,
                "last_error_code": item.last_error_code,
                "expires_at": item.expires_at,
                "checked_at": checked_at,
                "effective_expires_at": services.notifications.delivery_deadline(item),
                "delivery_state": services.notifications.delivery_state(item, checked_at),
            }
            for item in entries
        ]

    return {
        "post_market_sync": read(
            lambda: services.post_market_sync.status().model_dump(mode="json")
        ),
        "notifications": read(lambda: services.notifications.status().model_dump(mode="json")),
        "observation_review_metrics": read(
            lambda: container.services.external_note_reviews.metrics().model_dump(mode="json")
        ),
        "sync_receipts": read(lambda: [
            {
                "run_id": item.run_id,
                "market_session_date": item.market_session_date,
                "scheduled_for": item.scheduled_for,
                "started_at": item.started_at,
                "completed_at": item.completed_at,
                "status": item.status,
                "portfolio_status": item.portfolio_status,
                "watchlist_status": item.watchlist_status,
                "account_snapshot_count": len(item.account_snapshot_ids),
                "watchlist_groups_synced": item.watchlist_groups_synced,
                "watchlist_membership_relations_synced": (
                    item.watchlist_membership_relations_synced
                ),
                "warning_codes": item.warning_codes,
                "error_codes": item.error_codes,
                "attempt_count": item.attempt_count,
            }
            for item in services.post_market_sync.recent_runs(20)
        ]),
        "outbox_entries": read(outbox_entries),
    }


@app.get("/api/schwab/oauth")
def schwab_oauth(request: Request) -> dict[str, Any]:
    return _schwab_oauth_status(request)
