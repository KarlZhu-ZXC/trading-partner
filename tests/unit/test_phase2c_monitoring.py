"""Focused Monitoring persistence, state-transition, and MCP coverage."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine

from application.dto.monitoring import (
    MonitorArchiveInput,
    MonitorCreateInput,
    MonitorDashboardInput,
    MonitorEvaluateInput,
    MonitorEventResolveInput,
    MonitorListInput,
    MonitorRuleInput,
    MonitorUpdateInput,
)
from application.dto.tool_envelope import ErrorInfo, ToolEnvelope, WarningInfo
from application.dto.us_market import USQuoteDTO
from application.services.monitor_evaluation_service import MonitorEvaluationService
from application.services.monitor_service import MonitorService
from domain.common.enums import Freshness, TradingSession
from domain.monitoring.enums import (
    MonitorCadence,
    MonitorEventType,
    MonitorRuleStateValue,
    MonitorRuleType,
    MonitorRunStatus,
    MonitorSeverity,
    MonitorStatus,
)
from domain.monitoring.models import MonitorDefinition
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.monitor_repository import SqlAlchemyMonitorRepository
from interfaces.mcp.server import PUBLIC_TOOL_NAMES
from mcp_helpers import routed_mcp_server

NOW = datetime(2026, 7, 20, 12, tzinfo=UTC)


def _monitor(rule: MonitorRuleInput) -> MonitorDefinition:
    return MonitorDefinition(
        monitor_id="monitor_00000000-0000-7000-8000-000000000001",
        version=1,
        name="NVDA downside",
        subject_id=None,
        primary_instrument_id="equity:US:NVDA",
        cadence=MonitorCadence.US_POST_MARKET,
        status=MonitorStatus.ACTIVE,
        rules=(rule.to_domain(),),
        confirmed_by="user",
        idempotency_key="monitor-create-1",
        created_at=NOW,
    )


def _repository(tmp_path) -> SqlAlchemyMonitorRepository:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor.db'}")
    Base.metadata.create_all(engine)
    return SqlAlchemyMonitorRepository(engine)


def _quote(
    last: str, warning_codes: tuple[str, ...] = ()
) -> ToolEnvelope[USQuoteDTO]:
    data = USQuoteDTO(
        instrument_id="equity:US:NVDA",
        quote_at=NOW,
        session=TradingSession.REGULAR,
        last=Decimal(last),
        open=None,
        high=None,
        low=None,
        previous_close=None,
        volume=None,
        average_volume=None,
        market_cap=None,
        beta=None,
        week_52_low=None,
        week_52_high=None,
    )
    warnings = tuple(
        WarningInfo(code=code, message="Fact quality warning.", details={})
        for code in warning_codes
    )
    return ToolEnvelope.success(
        request_id="req_quote",
        market=None,
        as_of=NOW,
        fetched_at=NOW,
        freshness=Freshness.FRESH,
        sources=(),
        data=data,
        degraded=bool(warnings),
        warnings=warnings,
    )


@pytest.mark.asyncio
async def test_price_monitor_emits_only_state_transitions(
    tmp_path, fixed_clock, id_generator
) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type=MonitorRuleType.PRICE_BELOW,
        severity=MonitorSeverity.HIGH,
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("12"),
        max_fact_age_seconds=3600,
    )
    repository = _repository(tmp_path)
    repository.create(_monitor(rule))
    fixed_clock.set(NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=_quote("10"))
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )

    first = await evaluator.evaluate(MonitorEvaluateInput(as_of=NOW))
    second = await evaluator.evaluate(MonitorEvaluateInput(as_of=NOW))
    market.get_market_snapshot.return_value = _quote("13")
    third = await evaluator.evaluate(MonitorEvaluateInput(as_of=NOW))

    assert first.events_created == 1
    assert second.events_created == 0
    assert third.events_created == 1
    events = repository.list_events(None, 10)
    assert {item.event_type for item in events} == {
        MonitorEventType.TRIGGERED,
        MonitorEventType.RECOVERED,
    }
    final_state = repository.get_rule_states("monitor_00000000-0000-7000-8000-000000000001")[0]
    assert final_state.state is MonitorRuleStateValue.QUIET


@pytest.mark.asyncio
async def test_warning_only_monitor_run_succeeds_and_preserves_warnings(
    tmp_path, fixed_clock, id_generator
) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type=MonitorRuleType.PRICE_BELOW,
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("12"),
        max_fact_age_seconds=3600,
    )
    repository = _repository(tmp_path)
    repository.create(_monitor(rule))
    fixed_clock.set(NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(
        return_value=_quote("10", ("DELAYED_US_DATA", "EXTENDED_HOURS_PRICE"))
    )
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )

    result = await evaluator.evaluate(MonitorEvaluateInput(as_of=NOW))

    assert result.status is MonitorRunStatus.SUCCEEDED
    assert result.rules_evaluated == 1
    assert result.warning_codes == ("DELAYED_US_DATA", "EXTENDED_HOURS_PRICE")
    assert result.error_codes == ()


def test_monitor_repository_keeps_append_only_versions(tmp_path) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("100"),
    )
    repository = _repository(tmp_path)
    first = _monitor(rule)
    repository.create(first)
    second = MonitorDefinition(
        monitor_id=first.monitor_id,
        version=2,
        name="Paused",
        subject_id=None,
        primary_instrument_id=first.primary_instrument_id,
        cadence=first.cadence,
        status=MonitorStatus.PAUSED,
        rules=first.rules,
        confirmed_by="user",
        idempotency_key="monitor-update-2",
        created_at=NOW + timedelta(days=1),
    )
    repository.append_version(second)

    assert repository.get_current(first.monitor_id) == second
    assert repository.list_current(MonitorStatus.ACTIVE) == ()
    assert repository.get_by_idempotency_key("monitor-create-1") == first
    assert repository.get_created_at(first.monitor_id) == NOW


def test_monitor_dashboard_distinguishes_created_and_updated_times(
    tmp_path, fixed_clock, id_generator
) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("100"),
    )
    repository = _repository(tmp_path)
    first = _monitor(rule)
    repository.create(first)
    updated_at = NOW + timedelta(days=1)
    repository.append_version(
        replace(
            first,
            version=2,
            name="NVDA downside edited",
            idempotency_key="monitor-update-2",
            created_at=updated_at,
        )
    )
    fixed_clock.set(updated_at)
    service = MonitorService(repository, MagicMock(), fixed_clock, id_generator)

    item = service.dashboard(MonitorDashboardInput()).items[0]

    assert item.monitor_created_at == NOW
    assert item.monitor_updated_at == updated_at


def test_monitor_archive_appends_version_and_keeps_legacy_rules(
    tmp_path, fixed_clock, id_generator
) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("100"),
    )
    repository = _repository(tmp_path)
    first = replace(
        _monitor(rule),
        rules=(replace(rule.to_domain(), description=None),),
        valid_until=NOW + timedelta(hours=1),
    )
    repository.create(first)
    archived_at = NOW + timedelta(days=1)
    fixed_clock.set(archived_at)
    service = MonitorService(repository, MagicMock(), fixed_clock, id_generator)

    result = service.archive(
        MonitorArchiveInput(
            monitor_id=first.monitor_id,
            expected_version=1,
            confirmed_by="user",
            idempotency_key="monitor-archive-1",
        )
    )

    assert result.monitor.version == 2
    assert result.monitor.status is MonitorStatus.ARCHIVED
    assert result.monitor.rules[0].description is None
    assert result.monitor.valid_until is None
    assert repository.get_created_at(first.monitor_id) == NOW


def test_monitor_rule_description_is_required_for_new_inputs() -> None:
    with pytest.raises(ValidationError, match="description"):
        MonitorRuleInput(
            rule_code="price_floor",
            rule_type="PRICE_BELOW",
            instrument_id="equity:US:NVDA",
            price_threshold=Decimal("100"),
        )


@pytest.mark.asyncio
async def test_expired_monitor_is_skipped_without_fetch_or_event(
    tmp_path, fixed_clock, id_generator
) -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("100"),
    )
    repository = _repository(tmp_path)
    repository.create(
        replace(
            _monitor(rule),
            created_at=NOW - timedelta(hours=2),
            valid_until=NOW - timedelta(hours=1),
        )
    )
    fixed_clock.set(NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock()
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )

    result = await evaluator.evaluate(MonitorEvaluateInput(cadence="US_POST_MARKET", as_of=NOW))

    assert result.monitors_evaluated == 0
    assert result.rules_evaluated == 0
    assert result.events_created == 0
    assert result.warning_codes == ("MONITOR_EXPIRED",)
    assert repository.list_events(None, 10) == ()
    market.get_market_snapshot.assert_not_awaited()


def test_monitor_inputs_normalize_conversational_enum_casing() -> None:
    rule = MonitorRuleInput(
        rule_code="price_floor",
        description="Price fell below the configured floor.",
        rule_type=" price_below ",
        severity="high",
        instrument_id="equity:US:NVDA",
        price_threshold=Decimal("100"),
    )
    created = MonitorCreateInput(
        name="NVDA floor",
        cadence="us_post_market",
        rules=(rule,),
        valid_until=NOW + timedelta(days=7),
        confirmed_by="user",
        idempotency_key="monitor-create-lowercase",
    )
    updated = MonitorUpdateInput(
        monitor_id="monitor_example",
        expected_version=1,
        name="NVDA floor",
        cadence="on_demand",
        status="paused",
        rules=(rule,),
        confirmed_by="user",
        idempotency_key="monitor-update-lowercase",
    )
    resolved = MonitorEventResolveInput(
        event_id="monitor_event_example",
        action="acknowledge",
        note="reviewed",
        confirmed_by="user",
        idempotency_key="monitor-resolve-lowercase",
    )

    assert MonitorListInput(status=" active ").status is MonitorStatus.ACTIVE
    assert created.cadence is MonitorCadence.US_POST_MARKET
    assert created.valid_until == NOW + timedelta(days=7)
    assert rule.rule_type is MonitorRuleType.PRICE_BELOW
    assert rule.severity is MonitorSeverity.HIGH
    assert updated.cadence is MonitorCadence.ON_DEMAND
    assert updated.status is MonitorStatus.PAUSED
    assert resolved.action.value == "ACKNOWLEDGE"


@pytest.mark.asyncio
async def test_compact_monitoring_handlers_are_registered_and_delegate() -> None:
    failure = ToolEnvelope.failure(
        request_id="req_monitor",
        market=None,
        as_of=NOW,
        fetched_at=NOW,
        freshness=Freshness.UNKNOWN,
        errors=(ErrorInfo(code="STUB", message="stub", retryable=False, details={}),),
    )
    container = MagicMock()
    container.settings.mcp_server_name = "monitor-test"
    coordinator = MagicMock()
    for name in (
        "create",
        "get",
        "list",
        "dashboard",
        "list_runs",
        "update",
        "list_events",
        "resolve_event",
    ):
        getattr(coordinator, name).return_value = failure
    coordinator.evaluate = AsyncMock(return_value=failure)
    container.services.monitoring = coordinator
    manager = routed_mcp_server(container)._tool_manager

    tools = manager.list_tools()
    assert {tool.name for tool in tools} == set(PUBLIC_TOOL_NAMES)
    rule = {
        "rule_code": "price_floor",
        "description": "Price fell below the configured floor.",
        "rule_type": "PRICE_BELOW",
        "severity": "HIGH",
        "instrument_id": "equity:US:NVDA",
        "price_threshold": "100",
        "max_fact_age_seconds": 3600,
    }
    await manager.call_tool(
        "monitor_manage",
        {
            "request": {
                "operation": "create",
                "name": "NVDA floor",
                "rules": [rule],
                "confirmed_by": "user",
                "idempotency_key": "monitor-create",
            }
        },
    )
    await manager.call_tool(
        "monitor_read",
        {"request": {"operation": "definitions", "monitor_id": "monitor_example"}},
    )
    await manager.call_tool("monitor_read", {"request": {"operation": "definitions"}})
    await manager.call_tool(
        "monitor_read",
        {"request": {"operation": "definitions", "status": "active"}},
    )
    await manager.call_tool(
        "monitor_manage",
        {
            "request": {
                "operation": "update",
                "monitor_id": "monitor_example",
                "expected_version": 1,
                "name": "NVDA floor",
                "cadence": "ON_DEMAND",
                "status": "PAUSED",
                "rules": [rule],
                "confirmed_by": "user",
                "idempotency_key": "monitor-update",
            }
        },
    )
    await manager.call_tool("monitor_read", {"request": {"operation": "events"}})
    await manager.call_tool("monitor_read", {"request": {"operation": "dashboard"}})
    await manager.call_tool(
        "monitor_read",
        {"request": {"operation": "runs", "monitor_id": "monitor_example"}},
    )
    await manager.call_tool(
        "monitor_manage",
        {
            "request": {
                "operation": "resolve_event",
                "event_id": "monitor_event_example",
                "action": "ACKNOWLEDGE",
                "note": "reviewed",
                "confirmed_by": "user",
                "idempotency_key": "event-resolution",
            }
        },
    )
    await manager.call_tool("monitor_evaluate", {})

    coordinator.create.assert_called_once()
    assert coordinator.list.call_args.args[0].status is MonitorStatus.ACTIVE
    coordinator.update.assert_called_once()
    coordinator.dashboard.assert_called_once()
    coordinator.list_runs.assert_called_once()
    coordinator.resolve_event.assert_called_once()
    coordinator.evaluate.assert_awaited_once()


@pytest.mark.asyncio
async def test_monitor_history_uses_real_instants_for_limits_recovery_and_resolutions(
    tmp_path, fixed_clock, id_generator,
):
    from datetime import timezone

    from sqlalchemy import event

    from application.dto.monitoring import MonitorEventListInput, MonitorGetInput
    from domain.monitoring.models import MonitorJudgment

    repo = _repository(tmp_path)
    rule = MonitorRuleInput(
        rule_code="floor", description="Synthetic floor", rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA", price_threshold=Decimal(12), max_fact_age_seconds=3600,
    )
    monitor = repo.create(_monitor(rule))
    first_at = NOW.astimezone(timezone(timedelta(hours=8)))
    next_at = (NOW + timedelta(microseconds=1)).astimezone(timezone(timedelta(hours=-4)))
    fixed_clock.set(first_at)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(side_effect=[_quote("10"), _quote("13")])
    evaluate = MonitorEvaluationService(
        repo, MagicMock(), market, MagicMock(), fixed_clock, id_generator,
    )
    first = await evaluate.evaluate(MonitorEvaluateInput())
    fixed_clock.set(next_at)
    second = await evaluate.evaluate(MonitorEvaluateInput())
    service = MonitorService(repo, MagicMock(), fixed_clock, id_generator)
    for scope in (None, monitor.monitor_id):
        assert [r.run_id for r in repo.list_runs(scope, 1)] == [second.run_id]
    assert repo.history_count(monitor.monitor_id, events=False) == 2
    assert repo.list_runs(monitor.monitor_id, 1, offset=1)[0].run_id == first.run_id
    page = service.list_events(
        MonitorEventListInput(monitor_id=monitor.monitor_id, limit=1, offset=1)
    )
    assert page.total == 2 and len(page.events) == 1
    version_run = repo.latest_run_for_monitor_version(monitor.monitor_id, 1)
    assert version_run and version_run.run_id == second.run_id
    assert service.dashboard(MonitorDashboardInput()).items[0].last_run_at == next_at
    assert first.run_id != second.run_id
    before = NOW - timedelta(microseconds=1)
    assert not repo.last_evaluated_rule_states(monitor.monitor_id, 1, before)
    for cutoff, state in ((NOW, "TRIGGERED"), (next_at, "QUIET")):
        (prior,) = repo.last_evaluated_rule_states(monitor.monitor_id, 1, cutoff)
        assert prior.state.value == state

    latest, original = repo.list_events_for_monitor_version(monitor.monitor_id, 1)
    assert latest.created_at == next_at and original.created_at == first_at
    for when, action in ((first_at, "ACKNOWLEDGE"), (next_at, "RESOLVE")):
        fixed_clock.set(when)
        service.resolve_event(MonitorEventResolveInput(
            event_id=original.event_id, action=action, note="Synthetic review",
            confirmed_by="user", idempotency_key=f"review-{action}",
        ))
    statements = []
    event.listen(repo._engine, "before_cursor_execute",
                 lambda conn, cur, stmt, p, ctx, many: statements.append(stmt))
    events = service.list_events(MonitorEventListInput()).events
    assert events[0].latest_resolution is None
    assert events[1].latest_resolution.action.value == "RESOLVE"
    assert len(statements) == 2 and all(s.lstrip().startswith("SELECT") for s in statements)

    replay = replace(
        second, run_id="judged-run", started_at=first_at, completed_at=next_at,
        observations=tuple(replace(o, run_id="judged-run") for o in second.observations),
    )
    judgment = MonitorJudgment(
        judgment_id="judgment-v1", run_id=replay.run_id, monitor_id=monitor.monitor_id,
        monitor_version=1, status="SKIPPED", urgency=None, phase=None, market_state=None,
        divergence=None, conclusion=None, quantity_min=None, quantity_max=None, summary="Synthetic",
        evidence_feature_ids=(), next_trigger=None, invalidation=None, feature_signature="test",
        result_fingerprint=None, provider="test", model="test", reasoning_effort="test",
        prompt_version="test", warning_codes=(), error_codes=(), created_at=next_at,
    )
    repo.record_evaluation(replay, (), (), (), judgments=(judgment,))
    assert repo.get_run(replay.run_id) == replay
    assert service.dashboard(MonitorDashboardInput()).items[0].latest_judgment is not None
    repo.append_version(replace(monitor, version=2, idempotency_key="v2", created_at=next_at))
    for current in (service.get(MonitorGetInput(monitor_id=monitor.monitor_id)),
                    service.dashboard(MonitorDashboardInput()).items[0]):
        assert not current.rule_states and current.latest_judgment is None
    assert repo.latest_judgment(monitor.monitor_id) == judgment


@pytest.mark.asyncio
async def test_late_monitor_run_is_archived_without_replacing_state_or_sending_an_alert(
    tmp_path, fixed_clock, id_generator,
):
    import asyncio

    from domain.notifications.enums import NotificationChannel

    repo = _repository(tmp_path)
    monitor = repo.create(_monitor(MonitorRuleInput(
        rule_code="floor", description="Synthetic floor", rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA", price_threshold=Decimal(12), max_fact_age_seconds=3600,
    )))
    waiting, release = asyncio.Event(), asyncio.Event()

    async def slow_quote(*args, **kwargs):
        waiting.set()
        await release.wait()
        return _quote("10")

    def evaluator(response):
        market = MagicMock()
        market.get_market_snapshot = response
        return MonitorEvaluationService(
            repo, MagicMock(), market, MagicMock(), fixed_clock, id_generator,
        )

    fixed_clock.set(NOW)
    request = MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,))
    slow = asyncio.create_task(evaluator(AsyncMock(side_effect=slow_quote)).evaluate(request))
    try:
        await asyncio.wait_for(waiting.wait(), timeout=3)
        fixed_clock.set(NOW + timedelta(seconds=1))
        fresh = await evaluator(AsyncMock(return_value=_quote("13"))).evaluate(request)
        fixed_clock.set(NOW + timedelta(seconds=2))
    finally:
        release.set()
        late = await slow

    assert fresh.observations[0].state is MonitorRuleStateValue.QUIET
    assert late.observations[0].state is MonitorRuleStateValue.TRIGGERED
    assert repo.get_rule_states(monitor.monitor_id)[0].state is MonitorRuleStateValue.QUIET
    assert late.status is MonitorRunStatus.PARTIAL and late.events_created == 0
    assert "MONITOR_EVALUATION_SUPERSEDED" in late.warning_codes
    assert repo.get_run(late.run_id) == late
    scoped = repo.list_runs(monitor.monitor_id, 2)
    assert [r.run_id for r in scoped] == [late.run_id, fresh.run_id]
    assert scoped[0].status is MonitorRunStatus.PARTIAL
    assert repo.latest_run_for_monitor(monitor.monitor_id).run_id == fresh.run_id
    assert repo.latest_run_for_monitor_version(monitor.monitor_id, 1).run_id == fresh.run_id
    prior = repo.last_evaluated_rule_states(monitor.monitor_id, 1, fixed_clock.now())
    assert prior[0].state is MonitorRuleStateValue.QUIET
    assert not repo.list_events(None, 10)
    assert not repo.list_due(NotificationChannel.TELEGRAM, fixed_clock.now(), 10)

    # Even a new request that sees the up-to-date baseline may ask for an older cutoff.
    historical = await evaluator(AsyncMock(return_value=_quote("10"))).evaluate(
        MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,), as_of=NOW),
    )
    assert "MONITOR_EVALUATION_SUPERSEDED" in historical.warning_codes
    assert historical.events_created == 0 and repo.get_run(historical.run_id) == historical
    assert repo.latest_run_for_monitor(monitor.monitor_id).run_id == fresh.run_id


def test_concurrent_first_writers_publish_one_transition_and_one_notification(tmp_path):
    import asyncio
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from conftest import FixedClock, SequentialIdGenerator
    from domain.notifications.enums import NotificationChannel

    repo = _repository(tmp_path)
    monitor = repo.create(_monitor(MonitorRuleInput(
        rule_code="floor", description="Synthetic floor", rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA", price_threshold=Decimal(12), max_fact_age_seconds=3600,
    )))
    ready = Barrier(2)

    def evaluate(seed):
        async def quote(*args, **kwargs):
            ready.wait(timeout=5)
            return _quote("10")

        market = MagicMock()
        market.get_market_snapshot = AsyncMock(side_effect=quote)
        service = MonitorEvaluationService(
            repo, MagicMock(), market, MagicMock(), FixedClock(NOW), SequentialIdGenerator(seed),
        )
        request = MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,))
        return asyncio.run(service.evaluate(request))

    with ThreadPoolExecutor(max_workers=2) as pool:
        runs = tuple(pool.map(evaluate, (100, 200)))
    assert sorted(r.events_created for r in runs) == [0, 1]
    assert len(repo.list_runs(monitor.monitor_id, None)) == 2
    assert len(repo.list_events(monitor.monitor_id, None)) == 1
    assert len(repo.list_due(NotificationChannel.TELEGRAM, NOW, 10)) == 1


@pytest.mark.asyncio
async def test_definition_edit_before_commit_keeps_old_observation_in_history_only(
    tmp_path, fixed_clock, id_generator,
):
    from domain.notifications.enums import NotificationChannel

    repo = _repository(tmp_path)
    monitor = repo.create(_monitor(MonitorRuleInput(
        rule_code="floor", description="Synthetic floor", rule_type="PRICE_BELOW",
        instrument_id="equity:US:NVDA", price_threshold=Decimal(12), max_fact_age_seconds=3600,
    )))
    fixed_clock.set(NOW)

    async def edit_then_return_quote(*args, **kwargs):
        repo.append_version(replace(monitor, version=2, idempotency_key="edit-while-running"))
        return _quote("10")

    market = MagicMock()
    market.get_market_snapshot = AsyncMock(side_effect=edit_then_return_quote)
    evaluator = MonitorEvaluationService(
        repo, MagicMock(), market, MagicMock(), fixed_clock, id_generator,
    )
    archived = await evaluator.evaluate(MonitorEvaluateInput(cadence=monitor.cadence))
    assert archived.status is MonitorRunStatus.PARTIAL
    assert archived.observations[0].monitor_version == 1
    assert not repo.get_rule_states(monitor.monitor_id)
    assert repo.latest_run_for_monitor(monitor.monitor_id) is None
    assert not repo.list_due(NotificationChannel.TELEGRAM, NOW, 10)

@pytest.mark.asyncio
async def test_batch_counts_and_dashboard_query_budget(tmp_path, fixed_clock, id_generator):
    from sqlalchemy import event, update

    from infrastructure.persistence.orm import MonitorRunRow

    repo = _repository(tmp_path)
    rule = MonitorRuleInput(rule_code="floor", description="Synthetic threshold",
                            rule_type="PRICE_BELOW", instrument_id="equity:US:NVDA",
                            price_threshold=Decimal(12), max_fact_age_seconds=3600)
    monitors = []
    for i in range(1, 13):
        condition = rule.model_copy(update={"price_threshold": Decimal(i)}).to_domain()
        monitor = replace(_monitor(rule), monitor_id=f"monitor_{i}",
                          idempotency_key=f"key_{i}", rules=(condition,))
        monitors.append(repo.create(monitor))
    fixed_clock.set(NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=_quote("10.5"))
    evaluation = MonitorEvaluationService(repo, MagicMock(), market, MagicMock(),
                                          fixed_clock, id_generator)
    run = await evaluation.evaluate(MonitorEvaluateInput())
    assert run.events_created == 2
    statements = []
    def count(conn, cursor, stmt, params, ctx, many):
        if stmt.lstrip().upper().startswith("SELECT"):
            statements.append(stmt)
    event.listen(repo._engine, "before_cursor_execute", count)
    records = repo.list_dashboard(MonitorStatus.ACTIVE)
    assert len(records) == 12 and len(statements) == 5
    counts = {record.monitor.monitor_id: record.latest_run.events_created for record in records}
    assert counts == {monitor.monitor_id: int(i > 10) for i, monitor in enumerate(monitors, 1)}
    assert repo.list_runs("monitor_11", 1)[0].events_created == 1
    with repo._engine.begin() as conn:
        conn.execute(update(MonitorRunRow).values(event_counts_json=None))
    legacy = repo.list_runs("monitor_11", 1)[0]
    assert legacy.events_created is None
    assert "MONITOR_EVENT_COUNT_UNAVAILABLE" in legacy.warning_codes
    assert repo.get_run(run.run_id).events_created == 2
