"""Focused Monitoring Hub interval, history, and local scheduler coverage."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine

from application.dto.monitor_dispatch import MonitorDispatchDisposition
from application.dto.monitoring import (
    MonitorCreateInput,
    MonitorEvaluateInput,
    MonitorRuleInput,
)
from application.dto.tool_envelope import ToolEnvelope
from application.dto.us_market import USQuoteDTO
from application.ports.market_session_calendar import MarketSession
from application.services.monitor_dispatch_service import MonitorDispatchService
from application.services.monitor_evaluation_service import MonitorEvaluationService
from application.services.monitor_schedule_service import MonitorScheduleService
from application.services.notification_service import NotificationService
from domain.common.diagnostics import ProviderFailureDiagnostic
from domain.common.enums import Freshness, TradingSession
from domain.monitoring.enums import (
    MonitorCadence,
    MonitorNotificationChannel,
    MonitorRuleStateValue,
    MonitorRuleType,
    MonitorRunStatus,
    MonitorSeverity,
    MonitorStatus,
)
from domain.monitoring.models import MonitorDefinition
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.monitor_repository import SqlAlchemyMonitorRepository
from interfaces.cli.monitor_scheduler import LABEL, _launchd_payload

NOW = datetime(2026, 7, 29, 4, 5, tzinfo=UTC)
POST_CLOSE_NOW = datetime(2026, 7, 29, 20, 15, tzinfo=UTC)
MONITOR_ID = "monitor_00000000-0000-7000-8000-000000000099"
US_MONITOR_ID = "monitor_00000000-0000-7000-8000-000000000100"


def _quote() -> ToolEnvelope[USQuoteDTO]:
    return ToolEnvelope.success(
        request_id="req_interval_quote",
        market=None,
        as_of=NOW,
        fetched_at=NOW,
        freshness=Freshness.FRESH,
        sources=(),
        data=USQuoteDTO(
            instrument_id="future:US:GC=F",
            quote_at=NOW,
            session=TradingSession.REGULAR,
            last=Decimal("4055.7"),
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
        ),
    )


def _interval_monitor() -> MonitorDefinition:
    return MonitorDefinition(
        monitor_id=MONITOR_ID,
        version=1,
        name="Gold four-hour conditions",
        subject_id=None,
        primary_instrument_id="future:US:GC=F",
        cadence=MonitorCadence.INTERVAL,
        interval_minutes=240,
        status=MonitorStatus.ACTIVE,
        rules=(
            MonitorRuleInput(
                rule_code="gold_floor",
                description="Gold fell below its configured floor.",
                rule_type=MonitorRuleType.PRICE_BELOW,
                severity=MonitorSeverity.HIGH,
                instrument_id="future:US:GC=F",
                price_threshold=Decimal("4080"),
                max_fact_age_seconds=86400,
            ).to_domain(),
        ),
        confirmed_by="user",
        idempotency_key="gold-four-hour-monitor",
        created_at=NOW - timedelta(hours=4),
    )


def _us_post_market_monitor() -> MonitorDefinition:
    return MonitorDefinition(
        monitor_id=US_MONITOR_ID,
        version=1,
        name="US post-market condition",
        subject_id=None,
        primary_instrument_id="equity:US:TTWO",
        cadence=MonitorCadence.US_POST_MARKET,
        interval_minutes=None,
        status=MonitorStatus.ACTIVE,
        rules=(
            MonitorRuleInput(
                rule_code="ttwo_floor",
                description="TTWO fell below its configured floor.",
                rule_type=MonitorRuleType.PRICE_BELOW,
                severity=MonitorSeverity.MEDIUM,
                instrument_id="equity:US:TTWO",
                price_threshold=Decimal("250"),
                max_fact_age_seconds=86400,
            ).to_domain(),
        ),
        confirmed_by="user",
        idempotency_key="ttwo-post-market-monitor",
        created_at=NOW,
    )


def _xauusd_interval_monitor() -> MonitorDefinition:
    monitor = _interval_monitor()
    rule = replace(
        monitor.rules[0],
        instrument_id="commodity_spot:OTC:XAUUSD",
    )
    return replace(
        monitor,
        name="XAUUSD two-hour conditions",
        primary_instrument_id="commodity_spot:OTC:XAUUSD",
        interval_minutes=120,
        rules=(rule,),
    )


def _light_oil_interval_monitor() -> MonitorDefinition:
    monitor = _interval_monitor()
    rule = replace(
        monitor.rules[0],
        instrument_id="cfd:OTC:LIGHT_CMD_USD",
    )
    return replace(
        monitor,
        name="Light oil two-hour conditions",
        primary_instrument_id="cfd:OTC:LIGHT_CMD_USD",
        interval_minutes=120,
        rules=(rule,),
    )


class _USCalendar:
    def session_at(self, moment: datetime) -> MarketSession | None:
        if moment.date() == date(2026, 7, 29):
            return MarketSession(
                session_date=date(2026, 7, 29),
                close_at=datetime(2026, 7, 29, 20, 0, tzinfo=UTC),
            )
        return None

    def session_on_or_before(self, _moment: datetime) -> MarketSession | None:
        return MarketSession(
            session_date=date(2026, 7, 29),
            close_at=datetime(2026, 7, 29, 20, 0, tzinfo=UTC),
        )

    def previous_session(self, _session_date: date) -> MarketSession | None:
        return None

    def next_session(self, _session_date: date) -> MarketSession | None:
        return MarketSession(
            session_date=date(2026, 7, 30),
            close_at=datetime(2026, 7, 30, 20, 0, tzinfo=UTC),
        )


def test_interval_configuration_requires_whole_hours() -> None:
    rule = MonitorRuleInput(
        rule_code="gold_floor",
        description="Gold fell below its configured floor.",
        rule_type="PRICE_BELOW",
        instrument_id="future:US:GC=F",
        price_threshold=Decimal("4080"),
    )

    with pytest.raises(ValidationError, match="whole-hour"):
        MonitorCreateInput(
            name="invalid",
            cadence="INTERVAL",
            interval_minutes=90,
            rules=(rule,),
            confirmed_by="user",
            idempotency_key="invalid-interval",
        )


@pytest.mark.asyncio
async def test_hourly_dispatch_skips_until_due_and_keeps_full_observations(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-hub.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    repository.create(_interval_monitor())
    fixed_clock.set(NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=_quote())
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )
    notifications = NotificationService(
        repository,
        None,
        fixed_clock,
        enabled=False,
        configured=False,
    )
    dispatcher = MonitorDispatchService(
        repository,
        evaluator,
        notifications,
        MonitorScheduleService(),
        fixed_clock,
    )

    first = await dispatcher.run_due()
    fixed_clock.set(NOW + timedelta(hours=1))
    skipped = await dispatcher.run_due()

    assert first.disposition is MonitorDispatchDisposition.EXECUTED
    assert first.due_monitor_ids == (MONITOR_ID,)
    assert first.run is not None
    assert first.run.observation_history_complete is True
    assert first.run.observations[0].state is MonitorRuleStateValue.TRIGGERED
    assert first.run.observations[0].observed_value == Decimal("4055.7")
    assert first.run.observations[0].threshold_value == Decimal("4080")
    assert first.run.observations[0].distance_value == Decimal("-24.3")
    persisted = repository.get_run(first.run.run_id)
    assert persisted is not None
    assert persisted.observations[0].rule_code == "gold_floor"
    assert skipped.disposition is MonitorDispatchDisposition.NO_DUE_MONITORS
    assert skipped.next_due_at == NOW.replace(minute=0) + timedelta(hours=4)
    assert market.get_market_snapshot.await_count == 1
    engine.dispose()


@pytest.mark.asyncio
async def test_monitor_run_persists_safe_provider_diagnostics(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-diagnostic.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    repository.create(_interval_monitor())
    diagnostic = ProviderFailureDiagnostic(
        provider="hyperliquid",
        stage="weekend_quote_request",
        error_code="PROVIDER_TIMEOUT_ERROR",
        retryable=True,
        attempt_count=3,
        error_type="timeout",
        status_class="none",
    )
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(
        return_value=SimpleNamespace(
            ok=True,
            data=SimpleNamespace(last=Decimal("4055.7"), quote_at=NOW),
            sources=(),
            warnings=(
                SimpleNamespace(
                    code="PROVIDER_ATTEMPT_DIAGNOSTIC",
                    details={
                        "provider": diagnostic.provider,
                        "stage": diagnostic.stage,
                        "error_code": diagnostic.error_code,
                        "retryable": diagnostic.retryable,
                        "attempt_count": diagnostic.attempt_count,
                        "error_type": diagnostic.error_type,
                        "status_class": diagnostic.status_class,
                        "status_code": diagnostic.status_code,
                    },
                ),
            ),
            errors=(),
        )
    )
    result = await MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    ).evaluate(MonitorEvaluateInput(monitor_ids=(MONITOR_ID,)))

    assert result.observations[0].diagnostics == (diagnostic,)
    persisted = repository.get_run(result.run_id)
    assert persisted is not None
    assert persisted.observations[0].diagnostics == (diagnostic,)
    engine.dispose()


def test_interval_schedule_does_not_drift_past_hourly_wake() -> None:
    monitor = _interval_monitor()
    latest = MagicMock()
    latest.status = MonitorRunStatus.SUCCEEDED
    latest.started_at = NOW + timedelta(seconds=20)

    status = MonitorScheduleService().status(
        monitor,
        latest,
        NOW + timedelta(hours=4, seconds=10),
    )

    assert status.next_due_at == NOW.replace(minute=0) + timedelta(hours=4)
    assert status.due is True
    assert status.health == "OVERDUE"


@pytest.mark.asyncio
async def test_due_dispatch_uses_live_evaluation_time_after_provider_returns(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-live-time.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    repository.create(_interval_monitor())
    fixed_clock.set(NOW)

    async def live_quote(_request):
        observed_at = NOW + timedelta(seconds=1)
        fixed_clock.set(observed_at)
        quote = _quote()
        assert quote.data is not None
        return quote.model_copy(
            update={
                "as_of": observed_at,
                "fetched_at": observed_at,
                "data": quote.data.model_copy(update={"quote_at": observed_at}),
            }
        )

    market = MagicMock()
    market.get_market_snapshot = AsyncMock(side_effect=live_quote)
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )
    dispatcher = MonitorDispatchService(
        repository,
        evaluator,
        NotificationService(
            repository,
            None,
            fixed_clock,
            enabled=False,
            configured=False,
        ),
        MonitorScheduleService(),
        fixed_clock,
    )

    result = await dispatcher.run_due()

    assert result.run is not None
    assert result.run.status is MonitorRunStatus.SUCCEEDED
    assert result.run.observations[0].state is MonitorRuleStateValue.TRIGGERED
    assert result.run.observations[0].fact_age_seconds == 0
    engine.dispose()


@pytest.mark.asyncio
async def test_xauusd_interval_waits_for_dukascopy_weekend_reopen_without_provider_call(
    tmp_path, fixed_clock, id_generator
) -> None:
    saturday = datetime(2026, 8, 1, 11, 0, tzinfo=UTC)
    sunday_reopen = datetime(2026, 8, 2, 22, 0, tzinfo=UTC)
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-weekend.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    repository.create(_xauusd_interval_monitor())
    fixed_clock.set(saturday)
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
    notifications = NotificationService(
        repository,
        None,
        fixed_clock,
        enabled=False,
        configured=False,
    )
    schedule = MonitorScheduleService()
    dispatcher = MonitorDispatchService(
        repository,
        evaluator,
        notifications,
        schedule,
        fixed_clock,
    )

    result = await dispatcher.run_due()
    status = schedule.status(_xauusd_interval_monitor(), None, saturday)

    assert result.disposition is MonitorDispatchDisposition.NO_DUE_MONITORS
    assert result.next_due_at == sunday_reopen
    assert status.health == "MARKET_CLOSED"
    assert status.next_due_at == sunday_reopen
    assert status.due is False
    market.get_market_snapshot.assert_not_awaited()
    engine.dispose()


def test_xauusd_interval_waits_through_daily_dukascopy_break() -> None:
    daily_break = datetime(2026, 8, 3, 21, 30, tzinfo=UTC)
    status = MonitorScheduleService().status(
        _xauusd_interval_monitor(),
        None,
        daily_break,
    )

    assert status.health == "MARKET_CLOSED"
    assert status.next_due_at == datetime(2026, 8, 3, 22, 0, tzinfo=UTC)
    assert status.due is False


def test_xauusd_interval_is_due_during_enabled_ig_weekend_window() -> None:
    saturday = datetime(2026, 8, 1, 11, 0, tzinfo=UTC)
    status = MonitorScheduleService(ig_weekend_gold_enabled=True).status(
        _xauusd_interval_monitor(),
        None,
        saturday,
    )

    assert status.health == "OVERDUE"
    assert status.due is True


@pytest.mark.parametrize(
    "monitor",
    (_xauusd_interval_monitor(), _light_oil_interval_monitor()),
)
def test_weekend_rwa_references_keep_gold_and_oil_intervals_due(
    monitor: MonitorDefinition,
) -> None:
    saturday = datetime(2026, 8, 1, 11, 0, tzinfo=UTC)
    status = MonitorScheduleService(weekend_rwa_proxy_enabled=True).status(
        monitor,
        None,
        saturday,
    )

    assert status.health == "OVERDUE"
    assert status.due is True


def test_xauusd_interval_waits_for_ig_open_after_friday_close() -> None:
    friday = datetime(2026, 7, 31, 22, 0, tzinfo=UTC)
    status = MonitorScheduleService(ig_weekend_gold_enabled=True).status(
        _xauusd_interval_monitor(),
        None,
        friday,
    )

    assert status.health == "MARKET_CLOSED"
    assert status.next_due_at == datetime(2026, 8, 1, 7, 0, tzinfo=UTC)
    assert status.due is False


@pytest.mark.asyncio
async def test_unified_hourly_dispatch_runs_us_post_market_once_per_session(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-market-schedule.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    repository.create(_us_post_market_monitor())
    fixed_clock.set(POST_CLOSE_NOW)
    quote = _quote().model_copy(
        update={
            "as_of": POST_CLOSE_NOW,
            "fetched_at": POST_CLOSE_NOW,
            "data": _quote().data.model_copy(
                update={
                    "instrument_id": "equity:US:TTWO",
                    "quote_at": POST_CLOSE_NOW,
                    "last": Decimal("246"),
                }
            ),
        }
    )
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=quote)
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )
    notifications = NotificationService(
        repository,
        None,
        fixed_clock,
        enabled=False,
        configured=False,
    )
    schedule = MonitorScheduleService(us_calendar=_USCalendar())
    dispatcher = MonitorDispatchService(
        repository,
        evaluator,
        notifications,
        schedule,
        fixed_clock,
    )

    first = await dispatcher.run_due()
    fixed_clock.set(POST_CLOSE_NOW + timedelta(hours=1))
    second = await dispatcher.run_due()

    assert first.disposition is MonitorDispatchDisposition.EXECUTED
    assert first.due_monitor_ids == (US_MONITOR_ID,)
    assert len(first.runs) == 1
    assert first.runs[0].cadence is MonitorCadence.US_POST_MARKET
    assert second.disposition is MonitorDispatchDisposition.NO_DUE_MONITORS
    assert second.next_due_at == datetime(2026, 7, 30, 20, 10, tzinfo=UTC)
    assert market.get_market_snapshot.await_count == 1
    engine.dispose()


@pytest.mark.asyncio
async def test_monitor_scoped_run_history_never_returns_sibling_observations(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-scoped-runs.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    first = _us_post_market_monitor()
    second_id = "monitor_00000000-0000-7000-8000-000000000101"
    second_rule = replace(
        first.rules[0],
        rule_code="tsla_floor",
        instrument_id="equity:US:TSLA",
    )
    second = replace(
        first,
        monitor_id=second_id,
        name="TSLA post-market condition",
        primary_instrument_id="equity:US:TSLA",
        rules=(second_rule,),
        idempotency_key="tsla-post-market-monitor",
    )
    repository.create(first)
    repository.create(second)
    fixed_clock.set(POST_CLOSE_NOW)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=_quote())
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )

    run = await evaluator.evaluate(
        MonitorEvaluateInput(
            monitor_ids=(first.monitor_id, second.monitor_id),
            as_of=POST_CLOSE_NOW,
        )
    )
    scoped = repository.list_runs(first.monitor_id, 1)
    full = repository.get_run(run.run_id)

    assert len(scoped) == 1
    assert scoped[0].selected_monitor_ids == (first.monitor_id,)
    assert scoped[0].rules_evaluated == 1
    assert {item.monitor_id for item in scoped[0].observations} == {first.monitor_id}
    assert full is not None
    assert {item.monitor_id for item in full.observations} == {
        first.monitor_id,
        second.monitor_id,
    }
    engine.dispose()


@pytest.mark.asyncio
async def test_monitor_scoped_latest_run_is_partial_when_fact_was_not_evaluated(
    tmp_path, fixed_clock, id_generator
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'monitor-scoped-partial.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    monitor = _interval_monitor()
    monitor = replace(
        monitor,
        rules=(replace(monitor.rules[0], max_fact_age_seconds=60),),
    )
    repository.create(monitor)
    evaluation_time = NOW + timedelta(hours=2)
    fixed_clock.set(evaluation_time)
    market = MagicMock()
    market.get_market_snapshot = AsyncMock(return_value=_quote())
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        market,
        MagicMock(),
        fixed_clock,
        id_generator,
    )

    run = await evaluator.evaluate(
        MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,), as_of=evaluation_time)
    )
    latest = repository.latest_run_for_monitor(monitor.monitor_id)

    assert run.status is MonitorRunStatus.PARTIAL
    assert latest is not None
    assert latest.status is MonitorRunStatus.PARTIAL
    assert latest.observations[0].state is MonitorRuleStateValue.NOT_EVALUATED
    # A healthy first sample for an edited rule is not a recovery of v1's outage.
    next_monitor = replace(
        monitor, version=2, created_at=evaluation_time, idempotency_key="edited-price-rule",
    )
    repository.append_version(next_monitor)
    fresh = _quote()
    assert fresh.data is not None
    fresh_data = fresh.data.model_copy(
        update={"quote_at": evaluation_time, "last": Decimal("5000")},
    )
    market.get_market_snapshot.return_value = fresh.model_copy(update={"data": fresh_data})
    first_v2 = await evaluator.evaluate(MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,)))
    assert first_v2.observations[0].state is MonitorRuleStateValue.QUIET
    assert all(entry.source_id != first_v2.run_id for entry in repository.list_due(
        MonitorNotificationChannel.TELEGRAM, evaluation_time, 20,
    ))
    engine.dispose()


def test_launchd_job_wakes_hourly_and_runs_due_dispatcher(tmp_path: Path) -> None:
    payload = _launchd_payload(tmp_path, Path("/opt/homebrew/bin/uv"))

    assert payload["Label"] == LABEL
    assert payload["StartCalendarInterval"] == {"Minute": 5}
    assert payload["ProgramArguments"][-2:] == [
        "trading-partner-monitor-run",
        "due",
    ]
    assert payload["StandardOutPath"] == "/dev/null"
    assert "Codex" not in " ".join(payload["ProgramArguments"])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("initial_price", "recovery_price", "expected_state", "expected_events"),
    (
        ("4070", "4070", "TRIGGERED", 0),
        ("4070", "4090", "TRIGGERED", 0),
        ("4070", "4100", "QUIET", 1),
        ("4110", "4090", "QUIET", 0),
        ("4110", "4070", "TRIGGERED", 1),
    ),
)
async def test_xau_outage_preserves_alarm_and_hysteresis(
    tmp_path,
    fixed_clock,
    id_generator,
    initial_price,
    recovery_price,
    expected_state,
    expected_events,
) -> None:
    from application.services.monitor_evaluation_service import _Fact
    from domain.trade_plan.enums import TradePlanComparator, TradePlanFactType

    engine = create_engine(f"sqlite:///{tmp_path / 'xau-recovery.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyMonitorRepository(engine)
    monitor = _xauusd_interval_monitor()
    rule = MonitorRuleInput(
        rule_code="GOLD_FLOOR",
        description="Synthetic gold floor with recovery buffer",
        rule_type=MonitorRuleType.FACT_COMPARISON,
        instrument_id=monitor.primary_instrument_id,
        fact_type=TradePlanFactType.PRICE,
        metric_key="last",
        comparator=TradePlanComparator.LTE,
        numeric_threshold=Decimal("4080"),
        recovery_threshold=Decimal("4100"),
        max_fact_age_seconds=3600,
    ).to_domain()
    repository.create(replace(monitor, rules=(rule,)))
    fixed_clock.set(NOW)
    evaluator = MonitorEvaluationService(
        repository,
        MagicMock(),
        MagicMock(),
        MagicMock(),
        fixed_clock,
        id_generator,
    )
    facts = AsyncMock()
    evaluator._price_fact = facts
    request = MonitorEvaluateInput(monitor_ids=(monitor.monitor_id,))
    facts.return_value = _Fact(Decimal(initial_price), NOW, (), ())
    first = await evaluator.evaluate(request)
    assert first.events_created == (1 if initial_price == "4070" else 0)
    for step in (1, 2):
        fixed_clock.set(NOW + timedelta(minutes=step))
        facts.return_value = _Fact(None, None, (), ())
        outage = await evaluator.evaluate(request)
        assert outage.events_created == (1 if step == 1 else 0)
    cutoff_states = repository.last_evaluated_rule_states(monitor.monitor_id, 1, NOW)
    assert len(cutoff_states) == 1
    assert cutoff_states[0].state.value == ("TRIGGERED" if initial_price == "4070" else "QUIET")
    assert not repository.last_evaluated_rule_states(monitor.monitor_id, 2, NOW)
    assert not repository.last_evaluated_rule_states(
        monitor.monitor_id,
        1,
        NOW - timedelta(seconds=1),
    )
    fixed_clock.set(NOW + timedelta(minutes=3))
    facts.return_value = _Fact(Decimal(recovery_price), fixed_clock.now(), (), ())
    recovered = await evaluator.evaluate(request)
    assert recovered.events_created == expected_events
    latest = repository.get_rule_states(monitor.monitor_id)
    assert latest[0].state.value == expected_state
    pending = repository.list_due(
        MonitorNotificationChannel.TELEGRAM,
        fixed_clock.now(),
        20,
    )
    last = [item for item in pending if item.created_at == fixed_clock.now()]
    assert len(last) == 1
    if expected_events:
        event = "RECOVERED" if expected_state == "QUIET" else "TRIGGERED"
        assert event in last[0].body
        assert "已恢复并重新计算" in last[0].body
    else:
        assert "数据恢复" in last[0].title
    facts.return_value = _Fact(Decimal(recovery_price), fixed_clock.now(), (), ())
    repeated = await evaluator.evaluate(request)
    assert repeated.events_created == 0
    engine.dispose()
