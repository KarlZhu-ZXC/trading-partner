from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from sqlalchemy import create_engine

import application.services.review_item_projection as review_projection
import interfaces.console.api as console_api
import interfaces.console.observation_api as observation_api
from application.dto.activity_annotations import ActivityAnnotationDTO
from application.ports.external_note_provider import ObservationSourceCapability
from application.services.review_item_projection import authoritative_review_refs
from application.services.review_item_refresh_service import ReviewItemRefreshService
from application.services.review_item_service import ReviewItemService
from domain.common.enums import VendorId
from domain.common.errors import ActivityAnnotationVersionConflict
from domain.external_note.enums import NoteSyncStatus
from domain.external_note.models import ExternalNoteInterpretation, ExternalNoteSyncReceipt
from domain.portfolio.enums import ActivityAnnotationStatus
from domain.review_item.enums import ReviewItemSeverity, ReviewItemSourceType
from domain.review_item.models import ReviewItemProjection
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.review_item_repository import SqlAlchemyReviewItemRepository
from infrastructure.providers.account.schwab_oauth import (
    SchwabOAuthFlowState,
    SchwabOAuthFlowStatus,
)
from interfaces.mcp.tools.compact import (
    CACHE_DISCOVERY,
    READ_DURABLE,
    SYNC,
    CompactCapabilityRegistry,
)


def test_console_bff_canonicalizes_legacy_subject_transport_fields() -> None:
    assert console_api._canonical_subject_transport(
        {
            "data": {
                "case_id": "case_001",
                "case_type": "company",
                "linked_case_ids": ["case_002"],
            }
        }
    ) == {
        "data": {
            "subject_id": "case_001",
            "subject_type": "company",
            "linked_subject_ids": ["case_002"],
        }
    }


def test_observation_history_diff_is_bounded_and_directional() -> None:
    added, removed = observation_api._bounded_observation_diff(
        "hold\nold risk",
        "hold\nnew catalyst\nnew risk",
    )

    assert added == ("new catalyst", "new risk")
    assert removed == ("old risk",)


@pytest.mark.asyncio
async def test_console_full_result_invocation_keeps_validated_grouped_request() -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    class _Registry:
        async def invoke_uncompacted(
            self,
            capability: str,
            arguments: dict[str, Any],
            *,
            confirmation: str | None = None,
        ) -> dict[str, Any]:
            assert confirmation is None
            calls.append((capability, arguments))
            return {"ok": True, "data": {"pending_candidates": []}}

    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(capability_registry=_Registry()))
    )
    result = await console_api._invoke_capability(
        request,
        "research_get",
        {"request": {"operation": "state", "case_id": "case_001"}},
        preserve_full_result=True,
    )

    assert result["ok"] is True
    assert calls == [
        (
            "research_get",
            {"request": {"operation": "state", "case_id": "case_001"}},
        )
    ]


@pytest.mark.asyncio
async def test_monitor_library_preserves_full_dashboard_result(monkeypatch: Any) -> None:
    calls: list[tuple[str, str, bool]] = []

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        assert confirmation is None
        operation = arguments["request"]["operation"]
        calls.append((tool_name, operation, preserve_full_result))
        key = "items" if operation == "dashboard" else operation
        return {"ok": True, "data": {key: []}, "warnings": [], "errors": []}

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/monitors?run_limit=1&event_limit=1")

    assert response.status_code == 200
    assert calls == [
        ("monitor_read", "dashboard", True),
        ("monitor_read", "runs", True),
        ("monitor_read", "events", True),
    ]


@pytest.mark.asyncio
async def test_tool_workbench_compacts_by_default_and_owned_reads_opt_into_full_result(
    monkeypatch: Any,
) -> None:
    calls: list[bool] = []

    async def fake_invoke(
        _request: Any,
        _tool_name: str,
        _arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        assert confirmation is None
        calls.append(preserve_full_result)
        return {"ok": True, "data": {"items": []}}

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        compact = await client.post(
            "/api/tools/invoke",
            json={"tool_name": "research_get", "arguments": {}},
            headers=headers,
        )
        full = await client.post(
            "/api/tools/invoke",
            json={
                "tool_name": "research_get",
                "arguments": {},
                "preserve_full_result": True,
            },
            headers=headers,
        )

    assert compact.status_code == 200
    assert full.status_code == 200
    assert calls == [False, True]


def test_workflow_attention_projects_overdue_agenda_and_open_retro_only() -> None:
    items = review_projection.workflow_attention_items(
        agenda={
            "data": {
                "items": [
                    {
                        "agenda_item_id": "agenda_overdue",
                        "title": "Earnings",
                        "limitation_codes": ["AGENDA_OUTCOME_UNVERIFIED"],
                    },
                    {
                        "agenda_item_id": "agenda_current",
                        "title": "Investor day",
                        "limitation_codes": [],
                    },
                ]
            }
        },
        retro={
            "data": {
                "runs": [
                    {
                        "run_id": "retro_unreviewed",
                        "findings": [{"code": "MISSING_PLAN"}],
                        "latest_review": None,
                    },
                    {
                        "run_id": "retro_resolved",
                        "findings": [],
                        "latest_review": {"status": "RESOLVED", "action_items": []},
                    },
                ]
            }
        },
    )

    assert [item["key"] for item in items] == [
        "agenda-overdue-agenda_overdue",
        "retro-review-retro_unreviewed-global",
    ]
    assert items[0]["recommended_action"] == "LINK_OUTCOME_OR_REVISE"
    assert items[1]["source_type"] == "TRADE_RETRO"


def test_workflow_attention_projects_each_open_retro_action_as_stable_item() -> None:
    items = review_projection.workflow_attention_items(
        agenda={},
        retro={
            "data": {
                "runs": [
                    {
                        "run_id": "retro_1",
                        "findings": [],
                        "latest_review": {
                            "status": "ACCEPTED",
                            "action_items": [
                                "  Record   the next decision before execution.  ",
                                "Record the next decision before execution.",
                            ],
                        },
                    }
                ]
            }
        },
    )

    assert len(items) == 1
    assert items[0]["key"].startswith("retro-action-retro_1-")
    assert items[0]["detail"] == "Record the next decision before execution."
    assert items[0]["recommended_action"] == "COMPLETE_RETRO_ACTION"


def test_workflow_attention_scopes_multi_subject_retro_without_key_collision() -> None:
    items = review_projection.workflow_attention_items(
        agenda={},
        retro={
            "data": {
                "runs": [
                    {
                        "run_id": "retro_1",
                        "subject_ids": ["case_1", "case_2", "case_1"],
                        "findings": [],
                        "latest_review": None,
                    }
                ]
            }
        },
    )

    assert {item["key"] for item in items} == {
        "retro-review-retro_1-case_1",
        "retro-review-retro_1-case_2",
    }
    assert {item["subject_id"] for item in items} == {"case_1", "case_2"}
    assert authoritative_review_refs(
        retro={"data": {"runs": [{"run_id": "retro_1"}]}}
    ) == frozenset({(ReviewItemSourceType.TRADE_RETRO, "retro_1")})


def test_operational_attention_never_presents_unknown_actions_as_retryable() -> None:
    items = review_projection.operational_attention_items(
        agent_actions=(
            SimpleNamespace(
                action_id="agent_action_1",
                status=SimpleNamespace(value="UNKNOWN"),
                capability="watchlist_manage",
                operation="add",
            ),
        ),
        broker_intents=(
            SimpleNamespace(
                order_intent_id="order_intent_1",
                status="CANCEL_REQUESTED",
                symbol="AAPL",
                instrument_id="equity:US:AAPL",
                provider_status="CANCEL_REQUEST_ACCEPTED",
            ),
        ),
    )

    assert [item["key"] for item in items] == [
        "agent-unresolved-agent_action_1",
        "broker-unresolved-order_intent_1",
    ]
    assert "will not retry automatically" in items[0]["detail"]
    assert items[1]["recommended_action"] == "RECONCILE_BROKER_ORDER"

    submitting = review_projection.operational_attention_items(
        broker_intents=(
            SimpleNamespace(
                order_intent_id="order_intent_2",
                status="SUBMITTING",
                symbol="SGOV",
                instrument_id="etf:US:SGOV",
                provider_status=None,
            ),
        )
    )[0]
    assert submitting["severity"] == "ERROR"
    assert "do not retry" in submitting["detail"]
    assert "Cancellation" not in submitting["detail"]


def test_scorecard_attention_marks_consecutive_gap_as_persistent() -> None:
    items = review_projection.scorecard_attention_items(
        {
            "ok": True,
            "data": {
                "runs": [
                    {
                        "scorecard_id": "scorecard_2",
                        "subject_id": "case_1",
                        "thesis_id": "thesis_1",
                        "thesis_revision_no": 2,
                        "generated_at": "2026-08-13T09:00:00+00:00",
                        "dimensions": [
                            {
                                "code": "EVIDENCE_RECENCY",
                                "status": "NOT_EVALUATED",
                                "result_code": "NO_EXACT_REVISION_EVIDENCE",
                                "title": "Evidence recency",
                                "summary": "No exact-revision evidence is available.",
                            }
                        ],
                    },
                    {
                        "scorecard_id": "scorecard_1",
                        "subject_id": "case_1",
                        "thesis_id": "thesis_1",
                        "thesis_revision_no": 1,
                        "generated_at": "2026-08-12T09:00:00+00:00",
                        "dimensions": [
                            {
                                "code": "EVIDENCE_RECENCY",
                                "status": "NOT_EVALUATED",
                                "result_code": "NO_EXACT_REVISION_EVIDENCE",
                                "title": "Evidence recency",
                                "summary": "No exact-revision evidence is available.",
                            }
                        ],
                    },
                ]
            },
        }
    )

    assert len(items) == 1
    assert items[0]["key"] == "scorecard-gap-thesis_1-EVIDENCE_RECENCY"
    assert items[0]["title"].startswith("Persistent Scorecard gap")
    assert items[0]["subject_id"] == "case_1"
    assert items[0]["source_ref"] == "thesis_1"
    assert items[0]["href"].endswith("#scorecard-scorecard_2")


class _Container:
    def __init__(self) -> None:
        self.context = SimpleNamespace(
            clock=SimpleNamespace(now=lambda: datetime(2026, 8, 21, 12, tzinfo=UTC))
        )

    async def aclose(self) -> None:
        return None


class _OAuthHealth:
    def model_dump(self, *, mode: str) -> dict[str, Any]:
        assert mode == "json"
        return {
            "state": "EXPIRING",
            "reauthorization_due_at": "2026-08-01T05:23:00Z",
            "warning_codes": ["SCHWAB_OAUTH_REAUTH_DUE_SOON"],
        }


class _OAuthManager:
    def __init__(self, flow: SchwabOAuthFlowStatus | None = None) -> None:
        self.flow = flow or SchwabOAuthFlowStatus(state=SchwabOAuthFlowState.IDLE)
        self.renew_calls: list[bool] = []

    def status(self) -> SchwabOAuthFlowStatus:
        return self.flow

    def token_health(self) -> _OAuthHealth:
        return _OAuthHealth()

    def renew(self, *, confirm_retry_after_failure: bool = False) -> SchwabOAuthFlowStatus:
        self.renew_calls.append(confirm_retry_after_failure)
        self.flow = SchwabOAuthFlowStatus(
            state=SchwabOAuthFlowState.SUCCEEDED,
            flow_id="oauth_test",
            message_code="SCHWAB_OAUTH_REAUTHORIZED",
        )
        return self.flow


class _OAuthContainer:
    def __init__(self, manager: _OAuthManager) -> None:
        self.operations = SimpleNamespace(schwab_oauth=manager)
        self.context = SimpleNamespace(
            secret_redactor=SimpleNamespace(redact_text=lambda value: value)
        )

    async def aclose(self) -> None:
        return None


class _AgendaClock:
    def __init__(self, now: datetime) -> None:
        self._now = now

    def now(self) -> datetime:
        return self._now


class _AgendaSyncService:
    def __init__(self, sync_result: Any) -> None:
        self.sync_result = sync_result
        self.synced_inputs: list[Any] = []

    async def sync(self, request: Any) -> Any:
        self.synced_inputs.append(request)
        return self.sync_result


class _AgendaSummaryService:
    def __init__(self, *, preview: Any, receipt: Any) -> None:
        self.preview = preview
        self.receipt = receipt
        self.preview_windows: list[int] = []
        self.enqueue_windows: list[int] = []

    def preview_daily(self, *, window_days: int) -> Any:
        self.preview_windows.append(window_days)
        return self.preview

    async def enqueue_daily(self, *, window_days: int) -> Any:
        self.enqueue_windows.append(window_days)
        return self.receipt


class _ExternalNotesService:
    @asynccontextmanager
    async def exclusive_session(self):
        yield

    def __init__(self, now: datetime) -> None:
        self.now = now
        self.sync_inputs: list[bool] = []
        self.analysis_limits: list[int] = []
        self.captures: list[Any] = []
        self.targeted_analysis: list[str] = []
        self.interpretations: dict[str, ExternalNoteInterpretation] = {}

    def inbox(self, **_kwargs: Any) -> tuple[Any, ...]:
        return ()

    def source_capabilities(self) -> tuple[Any, ...]:
        return (
            ObservationSourceCapability(
                source_code="MOOMOO_NOTE",
                display_name="Moomoo Private Notes",
                supports_full_text=True,
                supports_incremental_sync=True,
                requires_interactive_session=True,
                content_modes=("EDITOR_FULL_TEXT", "LIST_SUMMARY"),
            ),
        )

    async def sync(
        self, *, analyze: bool = False, source_code: str | None = None
    ) -> ExternalNoteSyncReceipt:
        self.sync_inputs.append(analyze)
        return ExternalNoteSyncReceipt(
            receipt_id="external_note_sync_test",
            status=NoteSyncStatus.PARTIAL,
            cache_files_scanned=12,
            notes_seen=3,
            identities_created=1,
            revisions_created=2,
            unchanged_count=1,
            full_count=2,
            summary_only_count=1,
            interpretations_created=0,
            warning_codes=("MOOMOO_NOTE_INTERPRETATION_PENDING",),
            error_codes=(),
            started_at=self.now,
            completed_at=self.now,
        )

    async def analyze_pending(self, *, limit: int = 20) -> tuple[Any, ...]:
        self.analysis_limits.append(limit)
        return ()

    async def capture(self, request: Any, *, analyze: bool = False) -> ExternalNoteSyncReceipt:
        self.captures.append((request, analyze))
        return await self.sync(analyze=analyze, source_code="LOCAL_OBSERVATION_BRIDGE")

    async def analyze_revision(
        self, note_revision_id: str, *, retry_failed: bool = True
    ) -> ExternalNoteInterpretation:
        self.targeted_analysis.append(note_revision_id)
        value = ExternalNoteInterpretation(
            interpretation_id=f"interpretation-{note_revision_id}",
            note_revision_id=note_revision_id,
            status="SUCCEEDED",
            provider="test",
            model="test",
            reasoning_effort="max",
            schema_version="test-v1",
            payload_json="{}",
            error_code=None,
            created_at=self.now,
        )
        self.interpretations[note_revision_id] = value
        return value

    def interpretation_for_revision(
        self, note_revision_id: str
    ) -> ExternalNoteInterpretation | None:
        return self.interpretations.get(note_revision_id)

    def history(self, _note_id: str, _limit: int = 50) -> tuple[Any, ...]:
        return ()


class _ExternalNoteReviewsService:
    def __init__(self) -> None:
        self.ensured: list[str] = []
        self.transitions: list[Any] = []

    def get_for_revision(self, _revision_id: str) -> None:
        return None

    def get_for_revisions(self, _revision_ids: tuple[str, ...]) -> dict[str, Any]:
        return {}

    def ensure_pending(self, *, note_revision_id: str, subject_id: str | None = None) -> Any:
        self.ensured.append(note_revision_id)
        return SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "review_id": f"external_note_review_{note_revision_id}",
                "note_revision_id": note_revision_id,
                "status": "PENDING",
                "subject_id": subject_id,
                "version": 1,
            }
        )

    def pending_projections(self, *, limit: int = 100) -> tuple[Any, ...]:
        assert limit == 100
        return ()

    def transition(self, request: Any) -> Any:
        self.transitions.append(request)
        return SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "review_id": request.review_id,
                "version": request.expected_version + 1,
                "status": request.status,
                "decision_id": request.decision_id,
            }
        )

    def metrics(self) -> Any:
        return SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "total": 1,
                "pending": 1,
                "deferred": 0,
                "adopted": 0,
                "no_action": 0,
                "oldest_unresolved_age_seconds": 60,
                "terminal_with_exact_decision": 0,
                "truncated": False,
            }
        )


class _ViewReviewsService:
    def __init__(self) -> None:
        self.reads: list[str] = []

    def get(self, note_revision_id: str, *, explicit_review: bool = False) -> Any:
        assert explicit_review is True
        self.reads.append(note_revision_id)
        return SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "note_revision_id": note_revision_id,
                "material_change_summary": "Changed view",
                "allowed_actions": ["DEFER", "RECORD_DECISION"],
            }
        )

    def current(self, subject_id: str) -> Any:
        self.reads.append(f"current:{subject_id}")
        return SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "subject_id": subject_id,
                "source_note_revision_id": "external_note_revision_current",
                "decision": {"decision_id": "decision_current"},
            }
        )


class _ReviewDraftsService:
    def __init__(self) -> None:
        self.calls: list[tuple[str, bool, bool]] = []
        self.value: Any = None

    async def review(
        self,
        note_revision_id: str,
        *,
        explicit_review: bool,
        force: bool,
    ) -> Any:
        self.calls.append((note_revision_id, explicit_review, force))
        self.value = SimpleNamespace(
            model_dump=lambda **_kwargs: {
                "note_revision_id": note_revision_id,
                "status": "SUCCEEDED",
                "model": "qwen3.8-max",
            }
        )
        return self.value

    def latest(self, _note_revision_id: str) -> Any:
        return self.value


class _AgendaContainer:
    def __init__(
        self,
        *,
        sync_service: _AgendaSyncService | None = None,
        summary_service: _AgendaSummaryService | None = None,
        now: datetime | None = None,
    ) -> None:
        current = now or datetime.now(UTC)
        self.services = SimpleNamespace(
            decisions=SimpleNamespace(list_review_due=lambda **_kwargs: ()),
            broker_orders=SimpleNamespace(
                list_recent=lambda **_kwargs: (),
                list_unresolved=lambda **_kwargs: (),
            ),
            behavior_reviews=SimpleNamespace(history=lambda **_kwargs: ()),
            activity_annotations=SimpleNamespace(
                list_annotations=lambda **_kwargs: (),
                annotations_for_activities=lambda _keys: (),
                list_unlinked=lambda **_kwargs: SimpleNamespace(
                    model_dump=lambda **_dump_kwargs: {
                        "activities": [],
                        "has_more": False,
                        "observed_complete": True,
                        "limitation_codes": [],
                    }
                ),
            ),
            external_notes=_ExternalNotesService(current),
            external_note_reviews=_ExternalNoteReviewsService(),
            external_note_review_drafts=_ReviewDraftsService(),
            view_reviews=_ViewReviewsService(),
            review_items=SimpleNamespace(
                reconcile=lambda *_args, **_kwargs: (),
                list_open=lambda **_kwargs: (),
                list_recent=lambda **_kwargs: (),
                metrics=lambda **_kwargs: SimpleNamespace(
                    model_dump=lambda **_dump_kwargs: {
                        "total_items": 0,
                        "open_count": 0,
                        "acknowledged_count": 0,
                    }
                ),
            ),
        )
        self.operations = SimpleNamespace(
            catalyst_agenda_sync=sync_service,
            catalyst_agenda_notifications=summary_service,
            agent_pending_actions=SimpleNamespace(list_unresolved=lambda **_kwargs: ()),
        )
        self.context = SimpleNamespace(
            clock=_AgendaClock(current),
            secret_redactor=SimpleNamespace(redact_text=lambda value: value),
        )
        self.settings = SimpleNamespace(observation_review_workflow_enabled=True)
        # Keep the production service's constructor contract while allowing
        # tests to replace individual collaborators after container creation.
        self.services.review_item_refresh = _ReviewItemRefreshProxy(self)

    async def aclose(self) -> None:
        return None


class _ReviewItemRefreshProxy:
    """Test-only adapter that rebuilds the service around current fakes."""

    def __init__(self, container: _AgendaContainer) -> None:
        self._container = container

    def _service(self) -> ReviewItemRefreshService:
        container = self._container
        return ReviewItemRefreshService(
            container.context.clock,
            container.services.decisions,
            container.services.external_note_reviews,
            container.operations.agent_pending_actions,
            container.services.broker_orders,
            container.services.review_items,
        )

    def collect(self, *args: Any, **kwargs: Any) -> Any:
        return self._service().collect(*args, **kwargs)

    def apply(self, batch: Any) -> tuple[Any, ...]:
        return self._service().apply(batch)


async def _console_headers(client: httpx.AsyncClient) -> dict[str, str]:
    response = await client.get(
        "/api/session",
        headers={"Origin": "http://127.0.0.1:3000"},
    )
    assert response.status_code == 200
    return {
        "Origin": "http://127.0.0.1:3000",
        "X-Trading-Partner-Console-Token": response.json()["token"],
    }


@pytest.mark.asyncio
async def test_moomoo_note_sync_does_not_implicitly_analyze_pending_notes(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    service = container.services.external_notes
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post("/api/moomoo-notes/sync", json={"analyze": False})
        headers = await _console_headers(client)
        response = await client.post(
            "/api/moomoo-notes/sync",
            json={"analyze": False},
            headers=headers,
        )
        await asyncio.sleep(0)

    assert denied.status_code == 403
    assert response.status_code == 200
    assert response.json()["data"]["revisions_created"] == 2
    assert response.json()["data"]["analysis_started"] is False
    assert service.sync_inputs == [False]
    assert service.analysis_limits == []


@pytest.mark.asyncio
async def test_observation_source_hub_lists_capabilities_and_syncs_all_sources(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    service = container.services.external_notes
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        inbox = await client.get("/api/observations?limit=25")
        summary = await client.get("/api/observations?limit=25&view=summary")
        sources = await client.get("/api/observations/sources")
        history = await client.get("/api/observations/external_note_test/history")
        headers = await _console_headers(client)
        synced = await client.post(
            "/api/observations/sync",
            json={"source_code": None, "analyze": False},
            headers=headers,
        )
        await asyncio.sleep(0)

    assert inbox.status_code == 200
    assert summary.status_code == 200
    assert summary.headers["cache-control"] == inbox.headers["cache-control"] == "no-store"
    assert set(inbox.json()["data"]) == {
        "external_notes",
        "observation_sources",
        "review_workflow_enabled",
    }
    assert sources.status_code == 200
    assert sources.json()["items"][0]["source_code"] == "MOOMOO_NOTE"
    assert history.status_code == 200
    assert history.json()["data"]["items"] == []
    assert synced.status_code == 200
    assert synced.json()["data"]["source_code"] is None
    assert synced.json()["data"]["analysis_started"] is False
    assert service.analysis_limits == []
    assert service.sync_inputs == [False]


@pytest.mark.asyncio
async def test_observation_capture_route_is_session_gated_and_source_neutral(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    service = container.services.external_notes
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    payload = {
        "source_code": "TRADINGVIEW_NOTE",
        "external_id": "layout-afrm",
        "title": "AFRM Layout Note",
        "full_body": "Range observation.",
        "observed_at": "2026-08-27T12:00:00Z",
        "primary_instrument_id": "equity:US:AFRM",
        "related_provider_codes": ["NASDAQ:AFRM"],
        "analyze": False,
    }
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post("/api/observations/import", json=payload)
        headers = await _console_headers(client)
        accepted = await client.post(
            "/api/observations/import",
            json=payload,
            headers=headers,
        )
        await asyncio.sleep(0)

    assert denied.status_code == 403
    assert accepted.status_code == 200
    assert accepted.json()["data"]["source_code"] == "TRADINGVIEW_NOTE"
    assert service.captures[0][0].external_id == "layout-afrm"
    assert accepted.json()["data"]["analysis_started"] is False
    assert service.analysis_limits == []


@pytest.mark.asyncio
async def test_observation_analysis_route_starts_one_target_and_reports_terminal_status(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    service = container.services.external_notes
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    revision_id = "external_note_revision_afrm"
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        started = await client.post(
            f"/api/observations/{revision_id}/analyze",
            json={"retry_failed": True},
            headers=headers,
        )
        await asyncio.sleep(0)
        status = await client.get(f"/api/observations/{revision_id}/analysis")

    assert started.status_code == 200
    assert started.json()["data"]["analysis_started"] is True
    assert status.json()["data"]["status"] == "SUCCEEDED"
    assert service.targeted_analysis == [revision_id]


@pytest.mark.asyncio
async def test_observation_review_routes_are_session_gated_and_preserve_exact_links(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    reviews = container.services.external_note_reviews
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    revision_id = "external_note_revision_afrm"
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post(
            f"/api/observations/{revision_id}/review/ensure",
            json={"subject_id": "case_afrm"},
        )
        headers = await _console_headers(client)
        ensured = await client.post(
            f"/api/observations/{revision_id}/review/ensure",
            json={"subject_id": "case_afrm"},
            headers=headers,
        )
        transitioned = await client.post(
            f"/api/observation-reviews/external_note_review_{revision_id}",
            json={
                "status": "ADOPTED",
                "expected_version": 1,
                "subject_id": "case_afrm",
                "decision_id": "decision_afrm",
                "authorization_note": "Adopt exact reviewed revision.",
                "idempotency_key": "console-review-afrm",
                "confirmation": "observation_review_update",
            },
            headers=headers,
        )

    assert denied.status_code == 403
    assert ensured.status_code == 200
    assert reviews.ensured == [revision_id]
    assert transitioned.status_code == 200
    assert reviews.transitions[0].decision_id == "decision_afrm"
    assert reviews.transitions[0].actor == "user"


@pytest.mark.asyncio
async def test_observation_review_package_uses_the_shared_deterministic_service(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    revision_id = "external_note_revision_afrm"
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get(f"/api/observations/{revision_id}/review")

    assert response.status_code == 200
    assert response.json()["data"]["allowed_actions"] == ["DEFER", "RECORD_DECISION"]
    assert container.services.view_reviews.reads == [revision_id]


@pytest.mark.asyncio
async def test_observation_deep_review_is_explicit_session_gated_and_readable(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    revision_id = "external_note_revision_afrm"
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post(
            f"/api/observations/{revision_id}/deep-review",
            json={"force": False},
        )
        headers = await _console_headers(client)
        reviewed = await client.post(
            f"/api/observations/{revision_id}/deep-review",
            json={"force": False},
            headers=headers,
        )
        latest = await client.get(f"/api/observations/{revision_id}/deep-review")

    assert denied.status_code == 403
    assert reviewed.status_code == 200
    assert reviewed.json()["data"]["model"] == "qwen3.8-max"
    assert latest.json()["data"]["status"] == "SUCCEEDED"
    assert container.services.external_note_review_drafts.calls == [(revision_id, True, False)]


@pytest.mark.asyncio
async def test_thesis_proposal_receipt_accepts_existing_console_keys(monkeypatch: Any) -> None:
    container = _AgendaContainer()
    subject_id = "case_original"
    confirmed = {"candidate_id": "run_confirmed", "status": "confirmed"}
    container.services.research_state = SimpleNamespace(
        thesis_proposal_receipt=lambda scope, _key: confirmed if scope == subject_id else None,
    )
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api, "create_capability_registry", lambda _: CompactCapabilityRegistry(),
    )
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=console_api.app), base_url="http://127.0.0.1",
        ) as client,
    ):
        path = f"/api/research/{subject_id}/thesis-proposal-receipt"
        for suffix in ("a" * 32, "1790000000000-a1b2c3d4"):
            key = f"console-thesis-propose-{suffix}"
            response = await client.get(path, params={"key": key})
            assert response.status_code == 200
            assert response.json() == {"subject_id": subject_id, "key": key, "receipt": confirmed}
            other = await client.get(path.replace(subject_id, "case_other"), params={"key": key})
            assert other.json()["receipt"] is None
        invalid = await client.get(path, params={"key": "console-thesis-propose-malformed"})
        assert invalid.status_code == 422


@pytest.mark.asyncio
async def test_current_view_route_is_derived_from_confirmed_review(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/current-view?subject_id=case_afrm")

    assert response.status_code == 200
    assert response.json()["data"]["decision"]["decision_id"] == "decision_current"
    assert container.services.view_reviews.reads == ["current:case_afrm"]


@pytest.mark.asyncio
async def test_observation_analysis_task_consumes_unexpected_failure_as_closed_code(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 27, 12, tzinfo=UTC))
    service = container.services.external_notes

    async def fail_analysis(*_args: Any, **_kwargs: Any) -> Any:
        raise RuntimeError("private upstream detail must not escape")

    service.analyze_revision = fail_analysis
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    revision_id = "external_note_revision_failure"
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        started = await client.post(
            f"/api/observations/{revision_id}/analyze",
            json={"retry_failed": True},
            headers=headers,
        )
        await asyncio.sleep(0)
        status = await client.get(f"/api/observations/{revision_id}/analysis")

    assert started.status_code == 200
    assert status.json()["data"] == {
        "note_revision_id": revision_id,
        "status": "FAILED",
        "error_code": "OBSERVATION_ANALYSIS_UNEXPECTED",
    }


class _ActivityAnnotationService:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.requests: list[Any] = []

    def append_revision(self, request: Any) -> ActivityAnnotationDTO:
        self.requests.append(request)
        if self.error is not None:
            raise self.error
        return ActivityAnnotationDTO(
            annotation_id="activity_annotation_00000000-0000-7000-8000-000000000001",
            provider=request.provider,
            account_ref=request.account_ref,
            provider_transaction_id=request.provider_transaction_id,
            version=1,
            status=request.status,
            decision_id=request.decision_id,
            trade_plan_id=request.trade_plan_id,
            trade_plan_version=request.trade_plan_version,
            subject_id=request.subject_id,
            note=request.note,
            actor=request.actor,
            authorization_note=request.authorization_note,
            idempotency_key=request.idempotency_key,
            created_at=datetime(2026, 8, 21, 12, tzinfo=UTC),
        )


@pytest.mark.asyncio
async def test_activity_annotation_console_route_requires_session_and_appends_exact_request(
    monkeypatch: Any,
) -> None:
    service = _ActivityAnnotationService()
    container = _AgendaContainer()
    container.services.activity_annotations = service
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    payload = {
        "provider": "broker",
        "account_ref": "acct-1",
        "provider_transaction_id": "tx-1",
        "status": "UNPLANNED",
        "note": "External terminal activity.",
        "expected_version": 0,
        "idempotency_key": "console-annotation-1",
        "authorization_note": "User classified the exact activity.",
    }

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        unauthenticated = await client.post("/api/activity-annotations", json=payload)
        headers = await _console_headers(client)
        response = await client.post("/api/activity-annotations", json=payload, headers=headers)

    assert unauthenticated.status_code == 403
    assert response.status_code == 200
    assert response.json()["status"] == "UNPLANNED"
    assert len(service.requests) == 1
    request = service.requests[0]
    assert request.provider is VendorId.BROKER
    assert request.status is ActivityAnnotationStatus.UNPLANNED
    assert request.actor == "user"


@pytest.mark.asyncio
async def test_activity_annotation_console_route_maps_validation_and_revision_conflicts(
    monkeypatch: Any,
) -> None:
    service = _ActivityAnnotationService(ActivityAnnotationVersionConflict("stale revision"))
    container = _AgendaContainer()
    container.services.activity_annotations = service
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    headers_payload = {
        "provider": "broker",
        "account_ref": "acct-1",
        "provider_transaction_id": "tx-1",
        "status": "not-a-status",
        "idempotency_key": "console-annotation-2",
        "authorization_note": "User classified the exact activity.",
    }
    valid_payload = {**headers_payload, "status": "UNPLANNED"}

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        invalid = await client.post(
            "/api/activity-annotations", json=headers_payload, headers=headers
        )
        conflict = await client.post(
            "/api/activity-annotations", json=valid_payload, headers=headers
        )

    assert invalid.status_code == 422
    assert invalid.json()["detail"]["code"] == "INPUT_VALIDATION_ERROR"
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "ACTIVITY_ANNOTATION_VERSION_CONFLICT"


@pytest.mark.asyncio
async def test_phase4_manual_cycle_and_behavior_review_writes_use_console_session(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer(now=datetime(2026, 8, 21, 12, tzinfo=UTC))
    projection = object()
    override_requests: list[Any] = []
    behavior_requests: list[Any] = []
    container.services.account_transactions = SimpleNamespace(
        project_trade_cycles_for_override=lambda _request: projection
    )
    container.services.trade_cycle_overrides = SimpleNamespace(
        preview_revision=lambda request, projection: (
            override_requests.append(("preview", request, projection))
            or SimpleNamespace(model_dump=lambda **_kwargs: {"impacts": []})
        ),
        append_revision=lambda request, projection: (
            override_requests.append(("append", request, projection))
            or SimpleNamespace(model_dump=lambda **_kwargs: {"version": 1})
        ),
    )
    container.services.behavior_reviews = SimpleNamespace(
        run=lambda request: (
            behavior_requests.append(request)
            or SimpleNamespace(model_dump=lambda **_kwargs: {"status": "COMPLETE"})
        )
    )
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api, "create_capability_registry", lambda _container: CompactCapabilityRegistry()
    )
    transport = httpx.ASGITransport(app=console_api.app)
    override = {
        "root_cycle_id": "trade_cycle_1",
        "operation": "SPLIT",
        "cycle_ids": ["trade_cycle_1"],
        "split_groups": [["tx-1"], ["tx-2"]],
        "expected_version": 0,
        "idempotency_key": "override-1",
        "authorization_note": "User reviewed the exact split impact.",
    }
    review = {
        "period_kind": "WEEKLY",
        "period_start": "2026-08-10T00:00:00Z",
        "period_end": "2026-08-17T00:00:00Z",
        "subject_ids": ["case_1"],
        "idempotency_key": "behavior-week-1",
    }

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post("/api/trade-cycle-overrides/preview", json=override)
        headers = await _console_headers(client)
        preview = await client.post(
            "/api/trade-cycle-overrides/preview", json=override, headers=headers
        )
        applied = await client.post("/api/trade-cycle-overrides", json=override, headers=headers)
        reviewed = await client.post("/api/behavior-reviews", json=review, headers=headers)

    assert denied.status_code == 403
    assert preview.json() == {"impacts": []}
    assert applied.json() == {"version": 1}
    assert reviewed.json() == {"status": "COMPLETE"}
    assert [item[0] for item in override_requests] == ["preview", "append"]
    assert all(item[2] is projection for item in override_requests)
    assert override_requests[1][1].actor == "user"
    assert behavior_requests[0].period_kind.value == "WEEKLY"


@pytest.mark.asyncio
async def test_decision_workbench_does_not_read_or_return_unlinked_activity(
    monkeypatch: Any,
) -> None:
    container = _AgendaContainer()
    container.services.account_transactions = SimpleNamespace()
    container.services.activity_annotations.list_unlinked = lambda **_kwargs: (_ for _ in ()).throw(
        AssertionError("Journal must not materialize Unlinked Activity")
    )

    async def fake_subject_choices(
        _request: Any,
        *,
        include_archived: bool,
        selected_subject_id: str | None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        assert include_archived is False
        assert selected_subject_id is None
        return [], {"total": 0, "page_size": 200, "ok": True}

    async def fake_durable_call(
        _request: Any,
        tool_name: str,
        _arguments: dict[str, Any],
    ) -> dict[str, Any]:
        if tool_name == "portfolio_get" and _arguments["request"]["operation"] in {
            "positions", "transactions"
        }:
            return {"ok": True, "data": {"accounts": [], "transactions": []}}
        if tool_name == "portfolio_get":
            return {"ok": True, "data": {"cycles": [], "runs": []}}
        if tool_name == "research_get":
            return {"ok": True, "data": {"runs": []}}
        return {"ok": True, "data": {"items": []}}

    monkeypatch.setattr(console_api, "_console_subject_choices", fake_subject_choices)

    async def fake_history(_service: Any, **filters: Any) -> dict[str, Any]:
        return {
            "transactions": await fake_durable_call(
                None, "portfolio_get", {"request": {"operation": "transactions"}}
            ),
            "trade_cycles": await fake_durable_call(
                None, "portfolio_get", {"request": {"operation": "trade_cycles"}}
            ),
            "filter_options": {},
        }

    monkeypatch.setattr(console_api, "journal_history", fake_history)
    monkeypatch.setattr(console_api, "_durable_console_call", fake_durable_call)
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(container=container),
        )
    )

    result = await console_api.decision_workbench(request, subject_id=None)

    assert "unlinked_activity" not in result


@pytest.mark.asyncio
async def test_tool_workbench_invokes_reads_and_gates_writes(monkeypatch: Any) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def system_health() -> dict[str, Any]:
        calls.append(("system_health", {}))
        return {"ok": True, "tool": "system_health"}

    async def instrument_resolve(market: str, query: str) -> dict[str, Any]:
        calls.append(("instrument_resolve", {"market": market, "query": query}))
        return {"ok": True, "tool": "instrument_resolve"}

    async def external_state_sync(request: dict[str, Any]) -> dict[str, Any]:
        calls.append(("external_state_sync", {"request": request}))
        return {"ok": True, "tool": "external_state_sync"}

    registry = CompactCapabilityRegistry()
    registry.add_capability(
        system_health,
        name="system_health",
        description="health",
        policy=READ_DURABLE,
    )
    registry.add_capability(
        instrument_resolve,
        name="instrument_resolve",
        description="resolve",
        policy=CACHE_DISCOVERY,
    )
    registry.add_capability(
        external_state_sync,
        name="external_state_sync",
        description="sync",
        policy=SYNC,
    )
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: registry,
    )

    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        console_headers = await _console_headers(client)
        catalog = await client.get("/api/capabilities")
        health = await client.get("/api/health")
        read = await client.post(
            "/api/tools/invoke",
            json={"tool_name": "system_health", "arguments": {}},
            headers=console_headers,
        )
        resolved = await client.post(
            "/api/tools/invoke",
            json={
                "tool_name": "instrument_resolve",
                "arguments": {"market": "US", "query": "TTWO"},
            },
            headers=console_headers,
        )
        rejected = await client.post(
            "/api/tools/invoke",
            json={
                "tool_name": "external_state_sync",
                "arguments": {"request": {"operation": "accounts"}},
            },
            headers=console_headers,
        )
        accepted = await client.post(
            "/api/tools/invoke",
            json={
                "tool_name": "external_state_sync",
                "arguments": {"request": {"operation": "accounts"}},
                "confirmation": "external_state_sync",
            },
            headers=console_headers,
        )

    assert catalog.status_code == 200
    sync_item = next(
        item for item in catalog.json()["items"] if item["name"] == "external_state_sync"
    )
    assert sync_item["effect"] == "SYNC"
    assert sync_item["confirmation_required"] is True
    assert health.status_code == 200
    assert read.status_code == 200
    assert resolved.status_code == 200
    assert rejected.status_code == 409
    assert accepted.status_code == 200
    assert calls == [
        ("system_health", {}),
        ("system_health", {}),
        ("instrument_resolve", {"market": "US", "query": "TTWO"}),
        ("external_state_sync", {"request": {"operation": "accounts"}}),
    ]


@pytest.mark.asyncio
async def test_console_rejects_untrusted_host_origin_and_missing_session_token(
    monkeypatch: Any,
) -> None:
    calls: list[str] = []

    async def system_health() -> dict[str, Any]:
        calls.append("health")
        return {"ok": True}

    registry = CompactCapabilityRegistry()
    registry.add_capability(
        system_health,
        name="system_health",
        description="health",
        policy=READ_DURABLE,
    )
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: registry,
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        bad_host = await client.get("http://evil.test/api/health")
        bad_origin = await client.get(
            "/api/session",
            headers={"Origin": "http://127.0.0.1:4444"},
        )
        missing_token = await client.post(
            "/api/tools/invoke",
            json={"tool_name": "system_health", "arguments": {}},
            headers={"Origin": "http://127.0.0.1:3000"},
        )
        preview_without_token = [
            await client.post(
                endpoint, json={}, headers={"Origin": "http://127.0.0.1:3000"},
            ) for endpoint in (
                "/api/chart-drawings/prepare", "/api/chart-drawings/versions",
                "/api/portfolio/budget/preview",
                "/api/portfolio/opportunities/preview",
                "/api/agenda/synthetic/impact",
                "/api/agenda/synthetic/impact/receipt",
                "/api/research/synthetic/evidence-locations",
                "/api/research/synthetic/evidence-location",
                "/api/note-desk/synthetic/staged-position-preview",
                "/api/note-desk/synthetic/relative-strength",
            )
        ]
        headers = await _console_headers(client)
        accepted = await client.post(
            "/api/tools/invoke",
            json={"tool_name": "system_health", "arguments": {}},
            headers=headers,
        )

    assert bad_host.status_code == 400
    assert bad_origin.status_code == 403
    assert missing_token.status_code == 403
    assert missing_token.json()["code"] == "CONSOLE_SESSION_EXPIRED"
    assert bad_origin.json().get("code") != "CONSOLE_SESSION_EXPIRED"
    assert all(response.status_code == 403 for response in preview_without_token)
    assert accepted.status_code == 200
    assert calls == ["health"]


@pytest.mark.asyncio
async def test_watchlist_console_uses_moomoo_all_group_for_instrument_count(
    monkeypatch: Any,
) -> None:
    calls: list[dict[str, Any]] = []

    async def watchlist_get(request: dict[str, Any]) -> dict[str, Any]:
        calls.append(request)
        if request["operation"] == "groups":
            return {
                "ok": True,
                "data": {
                    "source": "MOOMOO",
                    "groups": [
                        {
                            "name": "Favorites",
                            "source_group_key": "Favorites",
                            "group_type": "SYSTEM",
                            "active": True,
                        },
                        {
                            "name": "All",
                            "source_group_key": "All",
                            "group_type": "SYSTEM",
                            "active": True,
                        },
                    ],
                },
            }
        return {"ok": True, "data": {"group": {"name": request.get("group_name")}, "items": []}}

    registry = CompactCapabilityRegistry()
    registry.add_capability(
        watchlist_get,
        name="watchlist_get",
        description="watchlist",
        policy=READ_DURABLE,
    )
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: registry,
    )

    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/watchlist")

    assert response.status_code == 200
    assert calls == [
        {"operation": "groups"},
        {"operation": "items", "limit": 500, "group_name": "All"},
    ]
    assert response.json()["groups"]["data"]["groups"][1]["source_group_key"] == "All"
    assert response.json()["scope"] == {
        "group_name": "All",
        "all_active_moomoo_items": True,
    }


@pytest.mark.asyncio
async def test_accounts_console_uses_grouped_durable_positions_contract(
    monkeypatch: Any,
) -> None:
    calls: list[dict[str, Any]] = []

    async def account_get(request: dict[str, Any]) -> dict[str, Any]:
        calls.append(request)
        return {"ok": True, "data": {"accounts": []}}

    registry = CompactCapabilityRegistry()
    registry.add_capability(
        account_get,
        name="portfolio_get",
        description="accounts",
        policy=READ_DURABLE,
    )
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: registry,
    )

    transport = httpx.ASGITransport(app=console_api.app)
    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/accounts")

    assert response.status_code == 200
    assert response.json()["data"] == {"accounts": []}
    assert calls == [{"operation": "positions"}]


@pytest.mark.asyncio
async def test_portfolio_console_aggregates_durable_compact_reads_without_sync(
    monkeypatch: Any,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    captured = ("snapshot_old_a", "snapshot_old_b")

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        _ = confirmation
        assert preserve_full_result is True
        request = arguments["request"]
        calls.append((tool_name, request))
        if tool_name == "portfolio_get" and request["operation"] == "positions":
            return {"ok": True, "data": {"accounts": [{"snapshot_id": i} for i in captured]}}
        if tool_name == "watchlist_get" and request["operation"] == "groups":
            return {
                "ok": True,
                "data": {
                    "source": "MOOMOO",
                    "groups": [
                        {
                            "name": "All",
                            "source_group_key": "All",
                            "group_type": "SYSTEM",
                            "active": True,
                        }
                    ],
                },
            }
        return {"ok": True, "data": {"tool": tool_name, **request}}

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/portfolio?transaction_limit=17&coverage_limit=23")
        full_calls = calls.copy()
        scoped = await client.get("/api/portfolio?scope=returns")
        assert scoped.status_code == 200
        assert set(scoped.json()) == {"performance_series", "daily_equity"}
        assert [args["operation"] for _, args in calls[len(full_calls) :]] == [
            "performance_series",
            "daily_equity",
        ]
        for scope, keys, operations in (
            ("holdings", {"accounts", "exposure"}, ["positions", "exposure"]),
            (
                "activity",
                {"accounts", "transactions", "trade_cycles", "coverage"},
                ["positions", "transactions", "trade_cycles", "coverage"],
            ),
            ("risk", {"accounts", "risk_policy", "risk_check"}, ["positions", "policy", "check"]),
        ):
            before = len(calls)
            scoped = await client.get(
                "/api/portfolio",
                params={"scope": scope, "transaction_limit": 17, "coverage_limit": 23},
            )
            assert scoped.status_code == 200
            assert scoped.json() == {key: response.json()[key] for key in keys}
            assert [args["operation"] for _, args in calls[before:]] == operations

    assert response.status_code == 200
    payload = response.json()
    assert set(payload) == {
        "accounts",
        "transactions",
        "trade_cycles",
        "performance_series",
        "daily_equity",
        "exposure",
        "coverage",
        "risk_policy",
        "risk_check",
    }
    assert full_calls == [
        ("portfolio_get", {"operation": "positions"}),
        ("portfolio_get", {"operation": "transactions", "limit": 17}),
        ("portfolio_get", {"operation": "trade_cycles", "limit": 200}),
        (
            "portfolio_get",
            {
                "operation": "performance_series",
                "start": datetime(2026, 1, 1, tzinfo=UTC),
                "end": datetime(2026, 8, 21, 12, tzinfo=UTC),
            },
        ),
        ("portfolio_get", {"operation": "daily_equity", "limit": 500}),
        ("portfolio_get", {"operation": "exposure", "account_snapshot_ids": captured}),
        ("portfolio_get", {"operation": "coverage", "limit": 23}),
        ("portfolio_risk_get", {"operation": "policy"}),
        ("portfolio_risk_get", {"operation": "check", "account_snapshot_ids": captured}),
    ]
    assert all(tool != "watchlist_get" for tool, _request in calls)
    assert all(tool != "external_state_sync" for tool, _request in calls)


@pytest.mark.asyncio
async def test_research_console_pages_all_subjects_and_keeps_partial_state_failure(
    monkeypatch: Any,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    full_result_calls: list[tuple[str, str]] = []
    first_page = [{"case_id": "case_001", "title": "First", "status": "active"} for _ in range(200)]
    first_page[0] = {"case_id": "case_001", "title": "First", "status": "active"}
    second_page = [{"case_id": "case_201", "title": "Archived", "status": "archived"}]

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        _ = confirmation
        calls.append((tool_name, arguments))
        if preserve_full_result:
            full_result_calls.append((tool_name, arguments["request"]["operation"]))
        if tool_name == "research_get" and arguments["request"]["operation"] == "query":
            offset = arguments["request"]["offset"]
            items = first_page if offset == 0 else second_page
            return {"ok": True, "data": {"items": items, "total": len(items)}}
        case_id = arguments["request"]["case_id"]
        if case_id == "case_001":
            return {
                "ok": False,
                "data": None,
                "warnings": [],
                "errors": [{"code": "CASE_STATE_FAILED", "message": "fixture failure"}],
                "degraded": True,
            }
        return {
            "ok": True,
            "data": {
                "theses": [],
                "latest_revisions": [],
            },
            "warnings": [],
            "errors": [],
        }

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get("/api/research")

    assert response.status_code == 200
    payload = response.json()
    assert payload["subject_list"]["page_size"] == 200
    assert payload["subject_list"]["total"] == 201
    assert len(payload["subjects"]) == 201
    assert payload["subjects"][0]["subject"]["subject_id"] == "case_001"
    assert payload["subjects"][0]["state"]["errors"][0]["code"] == "CASE_STATE_FAILED"
    assert payload["subjects"][-1]["state"]["ok"] is True

    list_calls = [
        arguments for name, arguments in calls
        if name == "research_get" and arguments["request"]["operation"] == "query"
    ]
    assert [call["request"] for call in list_calls] == [
        {"operation": "query", "include_archived": True, "limit": 200, "offset": 0},
        {"operation": "query", "include_archived": True, "limit": 200, "offset": 200},
    ]
    state_calls = [
        arguments for name, arguments in calls
        if name == "research_get" and arguments["request"]["operation"] == "state"
    ]
    assert state_calls[0]["request"] == {
        "operation": "state",
        "case_id": "case_001",
        "include_archived_theses": True,
        "include_watchlist": True,
    }
    assert state_calls[-1]["request"]["case_id"] == "case_201"
    assert full_result_calls.count(("research_get", "query")) == 2
    assert full_result_calls.count(("research_get", "state")) == 201
    assert set(full_result_calls) == {("research_get", "query"), ("research_get", "state")}


@pytest.mark.asyncio
async def test_scorecard_console_reads_subjects_and_history_through_compact_capabilities(
    monkeypatch: Any,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        assert confirmation is None
        assert preserve_full_result is True
        compact_request = arguments["request"]
        calls.append((tool_name, compact_request))
        if tool_name == "research_get" and compact_request["operation"] == "query":
            return {
                "ok": True,
                "data": {
                    "items": [
                        {
                            "case_id": "case_001",
                            "case_type": "company",
                            "title": "TTWO",
                        }
                    ]
                },
            }
        if compact_request["operation"] == "state":
            return {
                "ok": True,
                "data": {"theses": [{"thesis_id": "thesis_001", "title": "Base"}]},
            }
        return {
            "ok": True,
            "data": {
                "items": [
                    {
                        "scorecard_id": "scorecard_001",
                        "case_id": "case_001",
                        "thesis_id": "thesis_001",
                    }
                ],
                "total": 1,
            },
        }

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get(
            "/api/scorecards?subject_id=case_001&thesis_id=thesis_001&limit=12&offset=3"
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["subjects"][0]["subject"]["subject_id"] == "case_001"
    assert payload["scorecards"]["data"]["items"][0]["subject_id"] == "case_001"
    assert calls == [
        (
            "research_get",
            {"operation": "query", "include_archived": True, "limit": 200, "offset": 0},
        ),
        (
            "research_get",
            {
                "operation": "state",
                "case_id": "case_001",
                "include_archived_theses": True,
                "include_watchlist": False,
            },
        ),
        (
            "research_get",
            {
                "operation": "scorecard_history",
                "limit": 12,
                "offset": 3,
                "case_id": "case_001",
                "thesis_id": "thesis_001",
            },
        ),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(("scope", "counts_available"), [
    ("full", True), ("execution", True), ("execution", False),
    ("behavior", True), ("reviews", True), ("overview", True), ("timeline", True), ("cycles", True),
])
async def test_decision_workbench_loads_one_subject_and_preserves_partial_failures(
    monkeypatch: Any, scope: str, counts_available: bool,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    annotation_reads: list[tuple[tuple[VendorId, str, str], ...]] = []
    history_filters: list[dict[str, Any]] = []

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        assert confirmation is None
        assert preserve_full_result is True
        compact_request = arguments["request"]
        calls.append((tool_name, compact_request))
        if tool_name == "research_get" and compact_request["operation"] == "query":
            return {
                "ok": True,
                "data": {
                    "items": [
                        {
                            "case_id": "case_001",
                            "case_type": "company",
                            "title": "TTWO",
                            "status": "ACTIVE",
                        },
                        {
                            "case_id": "case_002",
                            "case_type": "theme",
                            "title": "AI infrastructure",
                            "status": "DRAFT",
                        },
                    ]
                },
            }
        if tool_name == "monitor_read":
            raise RuntimeError("monitor dashboard unavailable")
        if tool_name == "research_get" and compact_request["operation"] == "state":
            return {
                "ok": True,
                "data": {
                    "theses": [{"thesis_id": "thesis_001"}],
                    "current_trade_plan": {
                        "plan_id": "plan_001",
                        "instrument_id": "equity:US:TTWO",
                    },
                },
            }
        if tool_name == "research_get" and compact_request["operation"] == "scorecard_history":
            return {"ok": True, "data": {"runs": []}}
        if tool_name == "research_get" and compact_request["operation"] in {"agenda", "timeline"}:
            return {"ok": True, "data": {"items": []}}
        if tool_name == "portfolio_get" and compact_request["operation"] in {
            "positions", "transactions"
        }:
            if compact_request["operation"] == "positions":
                return {
                    "ok": True,
                    "data": {
                        "accounts": [
                            {
                                "account_ref": "account_001",
                                "positions": [
                                    {
                                        "instrument_id": "equity:US:TTWO",
                                        "quantity": "10",
                                    }
                                ],
                            }
                        ]
                    },
                }
            return {
                "ok": True,
                "data": {
                    "transactions": [
                        {
                            "provider_transaction_id": "tx_001",
                            "provider": "schwab",
                            "account_ref": "account_001",
                            "instrument_id": "equity:US:TTWO",
                            "kind": "TRADE",
                        },
                        {"kind": "transfer", "provider": "schwab", "account_ref": "account_002",
                         "provider_transaction_id": "cash_001"},
                    ]
                },
            }
        assert tool_name == "portfolio_get"
        if compact_request["operation"] == "trade_cycles":
            return {
                "ok": True,
                "data": {
                    "cycles": [
                        {
                            "cycle_id": "trade_cycle_001",
                            "instrument_id": "equity:US:TTWO",
                            "status": "OPEN",
                        }
                    ]
                },
            }
        if compact_request["operation"] == "behavior_summary":
            return {"ok": True, "data": {"algorithm_version": "behavior_summary_v1"}}
        return {
            "ok": True,
            "data": {
                "runs": [
                    {
                        "run_id": "retro_001",
                        "subject_ids": ["case_001"],
                        "findings": [{"plan_id": "plan_001"}],
                        "latest_review": {
                            "status": "OPEN",
                            "action_items": ["Check the next entry against the plan."],
                        },
                    }
                ]
            },
        }

    container = _AgendaContainer()
    container.services.account_transactions = SimpleNamespace()
    def exact_annotations(keys):
        annotation_reads.append(keys)
        return ()

    container.services.activity_annotations.annotations_for_activities = exact_annotations
    reconciled: list[ReviewItemProjection] = []
    if not counts_available:
        def failed_metrics(*, subject_id: str) -> Any:
            raise RuntimeError("Synthetic count read failed")

        monkeypatch.setattr(container.services.review_items, "metrics", failed_metrics)
    container.services.review_items.reconcile = lambda projections, **_kwargs: reconciled.extend(
        projections
    )

    async def fake_history(_service: Any, **filters: Any) -> dict[str, Any]:
        history_filters.append(filters)
        history = {
            "transactions": await fake_invoke(
                None,
                "portfolio_get",
                {"request": {"operation": "transactions"}},
                preserve_full_result=True,
            ),
            "filter_options": {},
        }
        if filters["include_cycles"]:
            history["trade_cycles"] = await fake_invoke(
                None,
                "portfolio_get",
                {"request": {"operation": "trade_cycles"}},
                preserve_full_result=True,
            )
        if filters["behavior"] is not None:
            history["behavior"] = {"ok": True, "data": {"algorithm_version": "behavior_summary_v1"}}
        return history

    monkeypatch.setattr(console_api, "journal_history", fake_history)
    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get(
            "/api/decision-workbench", params={
                "subject_id": "case_001", "scope": scope,
                **({"cycle_view": "effective"} if scope in {"behavior", "cycles"} else {}),
            }
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["selected_subject_id"] == "case_001"
    assert payload["subjects"][0]["subject"]["subject_id"] == "case_001"
    assert payload["subjects"][0]["state"]["data"]["theses"][0]["thesis_id"] == "thesis_001"
    assert payload["subjects"][1]["state"] is None
    assert payload["accounts"]["data"]["accounts"][0]["positions"][0]["quantity"] == "10"
    assert payload["transactions"]["data"]["transactions"][0]["provider_transaction_id"] == "tx_001"
    assert history_filters[0]["include_cycle_diagnostics"] is (scope not in {"behavior", "cycles"})
    assert reconciled == []
    if scope == "execution":
        assert payload["scope"] == "execution"
        assert payload["partial_failures"] == ([] if counts_available else ["review_item_metrics"])
        assert (payload["review_item_metrics"] is not None) == counts_available
        assert {req["operation"] for _, req in calls} == {
            "query",
            "state",
            "timeline",
            "positions",
            "transactions",
        }
        assert {"behavior", "trade_cycles", "performance_series"} <= set(
            payload["unloaded_sections"]
        )
        assert set(payload["unloaded_sections"]).isdisjoint(payload)
        assert "activity_annotations" in payload
        assert payload["activity_annotations_complete"] is True
        assert annotation_reads == [((VendorId.SCHWAB, "account_001", "tx_001"),)]
        return
    if scope == "timeline":
        assert annotation_reads == [(
            (VendorId.SCHWAB, "account_001", "tx_001"),
            (VendorId.SCHWAB, "account_002", "cash_001"),
        )]
        assert payload["activity_annotations_complete"] is True
        assert {req["operation"] for _, req in calls} == {
            "query", "state", "timeline", "positions", "transactions",
        }
        assert {"timeline", "order_intents", "activity_annotations"} <= payload.keys()
        assert {"trade_cycles", "performance_series", "behavior"}.isdisjoint(payload)
        return
    assert annotation_reads == []
    assert payload["trade_cycles"]["data"]["cycles"][0]["status"] == "OPEN"
    if scope in {"behavior", "cycles"}:
        operations = {"query", "state", "timeline", "positions", "transactions", "trade_cycles"}
        if scope == "behavior":
            assert payload["behavior"]["ok"]
            assert history_filters[0]["historical_revisions"] is True
            assert history_filters[0]["instrument_ids"] == []
            behavior_query = history_filters[0]["behavior"]
            assert behavior_query.selected_subject_ids == ("case_001",)
            assert history_filters[0]["end"] == behavior_query.end == container.context.clock.now()
        else:
            assert "behavior" not in payload
        assert {req["operation"] for _, req in calls} == operations
        assert not payload["partial_failures"]
        assert {"retro", "performance_series", "behavior_review_runs"}.isdisjoint(payload)
        return
    assert payload["monitors"]["ok"] is False
    assert payload["partial_failures"] == ["monitors"]
    if scope == "overview":
        required = {"performance_series", "trade_cycles", "retro", "agenda", "scorecards"}
        unloaded = {"behavior", "daily_equity", "behavior_review_runs", "order_intents"}
        assert required <= payload.keys() and unloaded.isdisjoint(payload)
    if scope == "reviews":
        unloaded = {"behavior", "performance_series", "daily_equity", "order_intents"}
        assert unloaded.isdisjoint(payload)
        assert {"behavior_summary", "performance_series", "daily_equity"}.isdisjoint(
            req["operation"] for _, req in calls
        )
        required = {"retro", "trade_cycles", "behavior_review_runs"}
        assert required <= payload.keys()
    assert (
        calls.count(
            (
                "research_get",
                {
                    "operation": "state",
                    "case_id": "case_001",
                    "include_archived_theses": True,
                    "include_watchlist": False,
                },
            )
        )
        == 1
    )
    assert (
        "research_get",
        {
            "operation": "agenda",
            "window_days": 90,
            "include_history": False,
            "limit": 100,
            "offset": 0,
            "filters": {"case_ids": ["case_001"]},
        },
    ) in calls
    assert (
        "research_get",
        {
            "operation": "timeline",
            "case_id": "case_001",
            "entity_types": ["decision", "journal"],
            "limit": 20,
        },
    ) in calls
    assert ("portfolio_get", {"operation": "positions"}) in calls
    assert ("portfolio_get", {"operation": "transactions"}) in calls
    assert (
        "portfolio_get",
        {
            "operation": "trade_cycles",
        },
    ) in calls
    assert all(name != "external_state_sync" for name, _request in calls)


@pytest.mark.asyncio
@pytest.mark.parametrize("chosen_subjects", [[], ["case_001", "case_002"]])
async def test_decision_workbench_without_subject_id_uses_global_journal_scope(
    monkeypatch: Any, chosen_subjects: list[str],
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_subject_choices(
        _request: Any,
        *,
        include_archived: bool,
        selected_subject_id: str | None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        assert include_archived is False
        assert selected_subject_id is None
        return [
            {"subject": {"subject_id": "case_001", "title": "TTWO"}, "state": None},
            {"subject": {"subject_id": "case_002", "title": "AI"}, "state": None},
        ], {"total": 2, "page_size": 200, "ok": True}

    async def fake_durable_call(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> dict[str, Any]:
        compact_request = arguments["request"]
        calls.append((tool_name, compact_request))
        operation = compact_request.get("operation")
        if tool_name == "portfolio_get" and operation == "trade_cycles":
            return {
                "ok": True,
                "data": {
                    "cycles": [
                        {
                            "cycle_id": "cycle_global",
                            "instrument_id": "equity:US:TTWO",
                        }
                    ]
                },
            }
        if tool_name == "portfolio_get" and operation == "behavior_summary":
            return {
                "ok": True,
                "data": {
                    "cohort": {"strategy_code": None},
                    "cohort_cycle_ids": ["cycle_global"],
                },
            }
        if tool_name == "portfolio_get" and operation == "transactions":
            return {
                "ok": True,
                "data": {"transactions": [{"provider_transaction_id": "tx_global"}]},
            }
        if tool_name == "research_get" and operation == "agenda":
            return {"ok": True, "data": {"items": []}}
        if tool_name == "research_get":
            return {"ok": True, "data": {"runs": []}}
        return {"ok": True, "data": {"items": [], "runs": []}}

    review_item = SimpleNamespace(
        model_dump=lambda **_kwargs: {
            "review_item_id": "review_global",
            "subject_id": "case_002",
            "status": "OPEN",
        }
    )
    review_metrics = {"total_items": 1, "open_count": 1, "acknowledged_count": 0}
    review_calls: list[tuple[str, dict[str, Any]]] = []

    def list_open(**kwargs: Any) -> tuple[Any, ...]:
        review_calls.append(("open", kwargs))
        return (review_item,)

    def metrics(**kwargs: Any) -> Any:
        review_calls.append(("metrics", kwargs))
        return SimpleNamespace(model_dump=lambda **_kwargs: review_metrics)

    def reconcile(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("global Journal reads must not reconcile ReviewItems")

    container = _AgendaContainer()
    container.services.account_transactions = SimpleNamespace()
    container.services.review_items = SimpleNamespace(
        reconcile=reconcile,
        list_open=list_open,
        metrics=metrics,
    )
    monkeypatch.setattr(console_api, "_console_subject_choices", fake_subject_choices)

    async def fake_history(_service: Any, **filters: Any) -> dict[str, Any]:
        return {
            "transactions": await fake_durable_call(
                None, "portfolio_get", {"request": {"operation": "transactions"}}
            ),
            "trade_cycles": await fake_durable_call(
                None, "portfolio_get", {"request": {"operation": "trade_cycles"}}
            ),
            "filter_options": {},
        }

    monkeypatch.setattr(console_api, "journal_history", fake_history)
    monkeypatch.setattr(console_api, "_durable_console_call", fake_durable_call)
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(container=container)),
    )

    result = await console_api.decision_workbench(
        request,
        subject_id=None,
        subject_ids=chosen_subjects,
        classification=None,
        classifications=["ACTIVE_TRADE", "HEDGE"],
        account_refs=["schwab_test_ira"],
        behavior_start=datetime(2026, 7, 1, tzinfo=UTC),
        behavior_end=datetime(2026, 7, 31, 23, 59, tzinfo=UTC),
    )

    assert result["selected_subject_id"] is None
    assert all(item["state"] is None for item in result["subjects"])
    assert (
        result["transactions"]["data"]["transactions"][0]["provider_transaction_id"] == "tx_global"
    )
    assert result["trade_cycles"]["data"]["cycles"][0]["cycle_id"] == "cycle_global"
    assert result["behavior"]["data"]["cohort"]["strategy_code"] is None
    assert result["review_items"] == [
        {"review_item_id": "review_global", "subject_id": "case_002", "status": "OPEN"}
    ]
    assert result["review_item_metrics"] == review_metrics
    assert review_calls == [
        ("open", {"subject_id": None, "limit": 500}),
        ("metrics", {"subject_id": None}),
    ]
    assert (
        "portfolio_get",
        {
            "operation": "trade_cycles",
        },
    ) in calls
    behavior_requests = [
        request
        for tool, request in calls
        if tool == "portfolio_get" and request["operation"] == "behavior_summary"
    ]
    assert len(behavior_requests) == 1
    assert behavior_requests[0].get("subject_ids", []) == chosen_subjects
    assert behavior_requests[0]["case_id"] is None
    assert behavior_requests[0]["instrument_ids"] == []
    assert behavior_requests[0]["strategy_code"] is None
    assert behavior_requests[0]["account_refs"] == ["schwab_test_ira"]
    assert behavior_requests[0]["classifications"] == ["ACTIVE_TRADE", "HEDGE"]
    assert behavior_requests[0]["start"] == datetime(2026, 7, 1, tzinfo=UTC)
    assert behavior_requests[0]["end"] == datetime(2026, 7, 31, 23, 59, tzinfo=UTC)


@pytest.mark.asyncio
async def test_review_item_console_transition_requires_session_and_expected_version(
    monkeypatch: Any,
    tmp_path: Any,
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'review-items.db'}")
    Base.metadata.create_all(engine)
    container = _AgendaContainer(now=datetime(2026, 8, 13, 9, tzinfo=UTC))
    container.context.id_generator = SimpleNamespace(new=lambda _prefix: "review_item_1")
    review_service = ReviewItemService(
        SqlAlchemyReviewItemRepository(engine),
        container.context.clock,
        container.context.id_generator,
    )
    container.services.review_items = review_service
    created = review_service.reconcile(
        (
            ReviewItemProjection(
                source_key="scorecard-gap-thesis_1-EVIDENCE_RECENCY",
                source_type=ReviewItemSourceType.SCORECARD_GAP,
                source_ref="scorecard_1",
                subject_id="case_1",
                title="Persistent Scorecard gap · Evidence recency",
                detail="No exact-revision evidence is available.",
                severity=ReviewItemSeverity.ATTENTION,
                recommended_action="REVIEW_SCORECARD_GAP",
                href="/scorecards?subject_id=case_1",
            ),
        ),
        observed_source_types=frozenset({ReviewItemSourceType.SCORECARD_GAP}),
    )[0]
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)
    body = {
        "status": "RESOLVED",
        "expected_version": created.version,
        "resolution_note": "Added exact-revision evidence and reran the Scorecard.",
        "resolution_ref": "scorecard_2",
        "idempotency_key": "console-review-resolve-1",
        "authorization_note": "User explicitly resolved this ReviewItem in Console.",
        "confirmation": "review_item_update",
    }

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        denied = await client.post(
            f"/api/review-items/{created.review_item_id}/transition", json=body
        )
        headers = await _console_headers(client)
        accepted = await client.post(
            f"/api/review-items/{created.review_item_id}/transition",
            json=body,
            headers=headers,
        )
        stale = await client.post(
            f"/api/review-items/{created.review_item_id}/transition",
            json={**body, "idempotency_key": "console-review-resolve-stale"},
            headers=headers,
        )

    assert denied.status_code == 403
    assert accepted.status_code == 200
    assert accepted.json()["item"]["status"] == "RESOLVED"
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "REVIEW_ITEM_VERSION_CONFLICT"


@pytest.mark.asyncio
async def test_retro_console_uses_the_canonical_completed_week_window(
    monkeypatch: Any,
) -> None:
    calls = 0

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        assert tool_name == "portfolio_get"
        assert arguments == {"request": {"operation": "retro_history", "limit": 50}}
        assert confirmation is None
        assert preserve_full_result is True
        return {"ok": True, "data": {"runs": []}}

    container = _AgendaContainer(now=datetime(2026, 8, 9, 8, tzinfo=UTC))
    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        preview = await client.get("/api/retro?windows_only=true")
        assert calls == 0
        response = await client.get("/api/retro")

    assert preview.status_code == response.status_code == 200
    assert calls == 1
    assert response.json()["data"] == {"runs": []}
    assert preview.json() == {"console_windows": response.json()["console_windows"]}
    assert response.json()["console_windows"] == {
        "previous": {
            "start": "2026-08-03T00:00:00Z",
            "end": "2026-08-08T00:00:00Z",
        },
        "next": {
            "start": "2026-08-10T00:00:00Z",
            "end": "2026-08-15T00:00:00Z",
        },
    }


@pytest.mark.asyncio
async def test_agenda_console_reads_durable_items_and_subject_choices_without_sync(
    monkeypatch: Any,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_invoke(
        _request: Any,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        confirmation: str | None = None,
        preserve_full_result: bool = False,
    ) -> dict[str, Any]:
        assert confirmation is None
        assert preserve_full_result is True
        calls.append((tool_name, arguments["request"]))
        if tool_name == "research_get":
            if arguments["request"]["operation"] == "timeline":
                return {
                    "ok": True,
                    "data": {
                        "items": [
                            {
                                "entity_type": "event",
                                "entity_id": "event_001",
                                "subject_id": "case_001",
                            }
                        ]
                    },
                }
            return {
                "ok": True,
                "data": {
                    "items": [{"agenda_item_id": "agenda_001", "subject_id": "case_001"}],
                    "coverage": [],
                },
            }
        return {
            "ok": True,
            "data": {"items": [{"case_id": "case_001", "title": "TTWO"}]},
        }

    monkeypatch.setattr(console_api, "_invoke_capability", fake_invoke)
    monkeypatch.setattr(console_api, "build_default_application", _Container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        response = await client.get(
            "/api/agenda?window_days=14&subject_id=case_001&scope=SUBJECT&kind=EARNINGS"
            "&status=UPCOMING&limit=25"
        )
        candidates_response = await client.get(
            "/api/agenda/outcome-candidates?subject_id=case_001&limit=25"
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["agenda"]["data"]["items"][0]["subject_id"] == "case_001"
    assert payload["subjects"]["data"]["items"][0]["subject_id"] == "case_001"
    assert candidates_response.status_code == 200
    assert candidates_response.json()["candidates"]["data"]["items"][0]["entity_id"] == "event_001"
    assert calls == [
        (
            "research_get",
            {
                "operation": "agenda",
                "window_days": 14,
                "include_history": False,
                "limit": 25,
                "offset": 0,
                "filters": {
                    "case_ids": ["case_001"],
                    "scopes": ["SUBJECT"],
                    "kinds": ["EARNINGS"],
                    "statuses": ["UPCOMING"],
                },
            },
        ),
        (
            "research_get",
            {"operation": "query", "include_archived": False, "limit": 200, "offset": 0},
        ),
        (
            "research_get",
            {
                "operation": "timeline",
                "case_id": "case_001",
                "entity_types": ["event", "report", "evidence"],
                "limit": 25,
            },
        ),
    ]
    assert all(name != "external_state_sync" for name, _request in calls)


@pytest.mark.asyncio
async def test_agenda_console_sync_dispatches_to_catalyst_agenda_sync_service(
    monkeypatch: Any,
) -> None:
    now = datetime(2026, 8, 9, 10, 0, 0, tzinfo=UTC)
    query_result = {"ok": True, "data": {"sync": "ignored"}}
    sync_service = _AgendaSyncService(query_result)
    container = _AgendaContainer(
        sync_service=sync_service,
        now=now,
    )
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        response = await client.post(
            "/api/agenda/sync",
            json={
                "window_days": 14,
                "instrument_ids": ["equity:US:NVDA", "equity:US:MSFT"],
                "fred_release_ids": [501],
                "as_of": "2026-08-09T00:00:00Z",
                "idempotency_key": "agenda-sync-001",
            },
            headers=headers,
        )

    assert response.status_code == 200
    assert response.json() == {"data": query_result}
    synced_input = sync_service.synced_inputs[0]
    assert synced_input.window_days == 14
    assert synced_input.instrument_ids == ("equity:US:NVDA", "equity:US:MSFT")
    assert synced_input.fred_release_ids == (501,)
    assert synced_input.as_of == datetime(2026, 8, 9, 0, 0, tzinfo=UTC)
    assert synced_input.idempotency_key == "agenda-sync-001"


@pytest.mark.asyncio
async def test_agenda_summary_preview_returns_deterministic_grouping_and_counts(
    monkeypatch: Any,
) -> None:
    now = datetime(2026, 8, 9, 10, 0, 0, tzinfo=UTC)
    preview = {
        "source_id": "catalyst-agenda:daily:2026-08-09:w7",
        "title": "催化事项 · 未来 7 天",
        "body": "限制：CATALYST_DATA_PARTIAL",
        "generated_at": now,
        "expires_at": datetime(2026, 8, 10, tzinfo=UTC),
        "window_days": 7,
        "upcoming_count": 1,
        "overdue_count": 1,
        "coverage_gap_count": 1,
        "limitation_codes": ("CATALYST_DATA_PARTIAL",),
    }
    summary_service = _AgendaSummaryService(
        preview=preview,
        receipt={"preview": preview, "notification_id": "notification_001"},
    )
    container = _AgendaContainer(summary_service=summary_service, now=now)
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        response = await client.get(
            "/api/agenda/summary-preview?window_days=7",
            headers=headers,
        )

    payload = response.json()["data"]
    assert response.status_code == 200
    assert payload["title"] == "催化事项 · 未来 7 天"
    assert payload["source_id"] == "catalyst-agenda:daily:2026-08-09:w7"
    assert payload["expires_at"] == "2026-08-10T00:00:00+00:00"
    assert payload["upcoming_count"] == 1
    assert payload["overdue_count"] == 1
    assert payload["coverage_gap_count"] == 1
    assert "限制：CATALYST_DATA_PARTIAL" in payload["body"]
    assert summary_service.preview_windows == [7]


@pytest.mark.asyncio
async def test_agenda_summary_send_enqueues_system_notification(
    monkeypatch: Any,
) -> None:
    now = datetime(2026, 8, 9, 10, 0, 0, tzinfo=UTC)
    receipt = {
        "preview": {
            "source_id": "catalyst-agenda:daily:2026-08-09:w3",
            "title": "催化事项 · 未来 3 天",
        },
        "notification_id": "notification_001",
        "status": "PENDING",
    }
    summary_service = _AgendaSummaryService(
        preview=receipt["preview"],
        receipt=receipt,
    )
    container = _AgendaContainer(summary_service=summary_service, now=now)
    monkeypatch.setattr(console_api, "build_default_application", lambda: container)
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        headers = await _console_headers(client)
        response = await client.post(
            "/api/agenda/summary-send",
            json={"window_days": 3},
            headers=headers,
        )

    assert response.status_code == 200
    payload = response.json()["data"]
    assert payload["notification_id"] == "notification_001"
    assert payload["status"] == "PENDING"
    assert payload["preview"]["source_id"] == "catalyst-agenda:daily:2026-08-09:w3"
    assert summary_service.enqueue_windows == [3]


@pytest.mark.asyncio
async def test_console_starts_one_safe_schwab_oauth_flow(monkeypatch: Any) -> None:
    manager = _OAuthManager()
    monkeypatch.setattr(
        console_api,
        "build_default_application",
        lambda: _OAuthContainer(manager),
    )
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        console_headers = await _console_headers(client)
        before = await client.get("/api/schwab/oauth")
        started = await client.post(
            "/api/actions/run",
            json={
                "action": "schwab_oauth_renew",
                "confirmation": "schwab_oauth_renew",
            },
            headers=console_headers,
        )
        await asyncio.sleep(0.05)
        after = await client.get("/api/schwab/oauth")

    assert before.status_code == 200
    assert before.json()["flow"]["state"] == "IDLE"
    assert before.json()["token_health"]["state"] == "EXPIRING"
    assert started.status_code == 200
    assert manager.renew_calls == [False]
    assert after.json()["flow"]["state"] == "SUCCEEDED"
    serialized = str(after.json()).lower()
    assert "access_token" not in serialized
    assert "refresh_token" not in serialized
    assert "client_secret" not in serialized
    assert "authorization_url" not in serialized


@pytest.mark.asyncio
async def test_console_requires_confirmation_after_failed_schwab_flow(
    monkeypatch: Any,
) -> None:
    manager = _OAuthManager(
        SchwabOAuthFlowStatus(
            state=SchwabOAuthFlowState.FAILED,
            retry_requires_confirmation=True,
        )
    )
    monkeypatch.setattr(
        console_api,
        "build_default_application",
        lambda: _OAuthContainer(manager),
    )
    monkeypatch.setattr(
        console_api,
        "create_capability_registry",
        lambda _container: CompactCapabilityRegistry(),
    )
    transport = httpx.ASGITransport(app=console_api.app)

    async with (
        console_api._lifespan(console_api.app),
        httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client,
    ):
        console_headers = await _console_headers(client)
        rejected = await client.post(
            "/api/actions/run",
            json={
                "action": "schwab_oauth_renew",
                "confirmation": "schwab_oauth_renew",
            },
            headers=console_headers,
        )
        confirmed = await client.post(
            "/api/actions/run",
            json={
                "action": "schwab_oauth_renew_confirmed",
                "confirmation": "schwab_oauth_renew_confirmed",
            },
            headers=console_headers,
        )
        await asyncio.sleep(0.05)

    assert rejected.status_code == 409
    assert confirmed.status_code == 200
    assert manager.renew_calls == [True]


async def test_journal_rejects_reversed_dates_before_reading() -> None:
    with pytest.raises(console_api.HTTPException) as error:
        await console_api.decision_workbench(
            SimpleNamespace(),
            behavior_start=datetime(2026, 8, 2, tzinfo=UTC),
            behavior_end=datetime(2026, 8, 1, tzinfo=UTC),
        )
    assert error.value.status_code == 422


@pytest.mark.asyncio
async def test_observation_lock_contention_returns_retryable_code_without_exception_text():
    from unittest.mock import AsyncMock

    from fastapi import HTTPException

    from domain.common.errors import DataContractError

    notes = SimpleNamespace(
        sync=AsyncMock(
            side_effect=DataContractError(
                "private diagnostic must not escape",
                code="OBSERVATION_SYNC_BUSY",
                retryable=True,
            )
        )
    )
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                container=SimpleNamespace(services=SimpleNamespace(external_notes=notes)),
            )
        )
    )
    with pytest.raises(HTTPException) as caught:
        await observation_api._sync_observations(request, source_code=None, analyze=False)
    assert caught.value.status_code == 503
    assert caught.value.detail == {"code": "OBSERVATION_SYNC_BUSY", "retryable": True}


@pytest.mark.asyncio
async def test_notes_workbench_reads_only_selected_judgment_and_saved_positions(monkeypatch):
    from unittest.mock import AsyncMock

    from interfaces.console import api

    choices = [{"subject": {"subject_id": "subject_synthetic"}, "state": None}]
    monkeypatch.setattr(api, "_console_subject_choices", AsyncMock(
        return_value=(choices, {"ok": True}),
    ))
    reads = AsyncMock(side_effect=[{"ok": True, "data": {}}, {"ok": False}])
    monkeypatch.setattr(api, "_durable_console_call", reads)
    result = await api.decision_workbench(
        None, scope="notes", subject_id="subject_synthetic",
    )
    assert result["scope"] == "notes"
    assert result["selected_subject_id"] == "subject_synthetic"
    assert result["partial_failures"] == ["accounts"]
    assert "trade_cycles" in result["unloaded_sections"]
    assert "trade_cycles" not in result
    assert [(c.args[1], c.args[2]["request"]["operation"])
            for c in reads.call_args_list] == [("research_get", "state"),
                                              ("portfolio_get", "positions")]


@pytest.mark.asyncio
async def test_operations_keeps_healthy_sections_when_one_source_fails(monkeypatch):
    from unittest.mock import Mock

    container = Mock()
    api = console_api
    secret = "never echo the broken source"
    container.operations.maintenance.status.return_value.model_dump.return_value = {
        "database_bytes": 99
    }
    container.operations.post_market_sync.status.side_effect = RuntimeError(secret)
    container.operations.post_market_sync.recent_runs.return_value = []
    container.operations.notifications.status.return_value.model_dump.return_value = {"pending": 2}
    container.operations.notifications.recent_entries.side_effect = RuntimeError(secret)
    container.services.external_note_reviews.metrics.return_value.model_dump.return_value = {}

    async def capability(request, name, inputs, **kwargs):
        if name == "monitor_read":
            raise RuntimeError(secret)
        return {"ok": True, "data": {"status": "HEALTHY"}}

    monkeypatch.setattr(api, "_invoke_capability", capability)
    monkeypatch.setattr(api, "_runtime_identity", Mock(side_effect=RuntimeError(secret)))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(container=container)))
    value = await api.operations(request, include_backups=False)
    assert set(value["unavailable"]) == {
        "identity", "monitor_read", "post_market_sync", "outbox_entries",
    }
    assert not value["monitor_dashboard"]["ok"] and value["health"]["ok"]
    assert value["notifications"]["pending"] == 2 and value["maintenance"]["database_bytes"] == 99
    assert value["outbox_entries"] is None and value["sync_receipts"] == []
    assert secret not in str(value)
    container.operations.maintenance.status.assert_called_once_with(include_backups=False)


def test_operations_reports_pending_deadline_without_delivering_or_exposing_payload():
    from datetime import timedelta
    from unittest.mock import Mock

    from application.services.notification_service import NotificationService
    from domain.notifications.enums import (
        NotificationChannel,
        NotificationSourceType,
        NotificationStatus,
    )
    from domain.notifications.models import NotificationOutboxEntry

    now = datetime(2026, 11, 2, tzinfo=UTC)
    entry = NotificationOutboxEntry(
        notification_id="notification_00000000-0000-7000-8000-000000000012",
        source_type=NotificationSourceType.MANUAL,
        source_id="test-key", channel=NotificationChannel.TELEGRAM, title="Synthetic",
        body="private example", status=NotificationStatus.PENDING, attempt_count=0,
        created_at=now - timedelta(hours=3), next_attempt_at=now - timedelta(hours=2),
        idempotency_key="test-key", confirmed_by="user", authorization_note="private reason",
        expires_at=now + timedelta(hours=1),
    )
    container, repo, sender = Mock(), Mock(), Mock()
    container.context.clock.now.return_value = now
    repo.list_recent.return_value = (entry,)
    repo.counts.return_value = {NotificationStatus.PENDING: 1}
    repo.last_delivery_at.return_value = None
    container.operations.notifications = NotificationService(
        repo, sender, container.context.clock, enabled=False, configured=True,
    )
    result = console_api._operations_status(container)
    assert result["notifications"]["enabled"] is False
    assert result["notifications"]["configured"] is True
    assert result["notifications"]["pending"] == 1
    row, = result["outbox_entries"]
    assert row["delivery_state"] == "FIRST_ATTEMPT_DUE"
    assert row["effective_expires_at"] == entry.expires_at
    assert row["checked_at"] == now and row["attempt_count"] == 0
    assert "private" not in str(row)
    assert "body" not in row and "authorization_note" not in row
    sender.send.assert_not_called()
    repo.record_attempt.assert_not_called()
