"""Durable Monitoring repository protocol."""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.monitoring.enums import (
    MonitorStatus,
)
from domain.monitoring.models import (
    MonitorDefinition,
    MonitorEvent,
    MonitorEventResolution,
    MonitorJudgment,
    MonitorRuleState,
    MonitorRun,
)
from domain.notifications.models import NotificationMessage


@dataclass(frozen=True)
class MonitorDashboardRecord:
    monitor: MonitorDefinition
    created_at: datetime
    states: tuple[MonitorRuleState, ...]
    latest_run: MonitorRun | None
    judgment: MonitorJudgment | None


class MonitorRepository(Protocol):
    def list_dashboard(
        self, status: MonitorStatus | None,
    ) -> tuple[MonitorDashboardRecord, ...]: ...

    def create(self, monitor: MonitorDefinition) -> MonitorDefinition: ...

    def append_version(self, monitor: MonitorDefinition) -> MonitorDefinition: ...

    def get_current(self, monitor_id: str) -> MonitorDefinition | None: ...

    def get_version(self, monitor_id: str, version: int) -> MonitorDefinition | None: ...

    def get_created_at(self, monitor_id: str) -> datetime | None: ...

    def get_by_idempotency_key(self, key: str) -> MonitorDefinition | None: ...

    def list_current(
        self, status: MonitorStatus | None = None
    ) -> tuple[MonitorDefinition, ...]: ...

    def get_rule_states(self, monitor_id: str) -> tuple[MonitorRuleState, ...]: ...

    def last_evaluated_rule_states(
        self, monitor_id: str, version: int, as_of: datetime
    ) -> tuple[MonitorRuleState, ...]:
        """Latest valid state per rule in this version, before the evaluation cutoff."""
        ...

    def record_evaluation(
        self,
        run: MonitorRun,
        states: tuple[MonitorRuleState, ...],
        events: tuple[MonitorEvent, ...],
        notifications: tuple[NotificationMessage, ...],
        judgments: tuple[MonitorJudgment, ...] = (),
        *,
        expected_states: tuple[MonitorRuleState, ...] | None = None,
    ) -> MonitorRun: ...

    def get_run(self, run_id: str) -> MonitorRun | None: ...

    def history_count(self, monitor_id: str, *, events: bool) -> int: ...

    def list_runs(
        self, monitor_id: str | None, limit: int | None, *, offset: int = 0
    ) -> tuple[MonitorRun, ...]: ...

    def latest_run_for_monitor(self, monitor_id: str) -> MonitorRun | None: ...

    def latest_run_for_monitor_version(
        self, monitor_id: str, version: int
    ) -> MonitorRun | None: ...

    def list_events_for_monitor_version(
        self, monitor_id: str, version: int, limit: int = 100
    ) -> tuple[MonitorEvent, ...]: ...

    def latest_judgment(
        self, monitor_id: str, *, version: int | None = None,
    ) -> MonitorJudgment | None: ...

    def list_judgments(self, monitor_id: str, limit: int) -> tuple[MonitorJudgment, ...]: ...

    def get_event(self, event_id: str) -> MonitorEvent | None: ...

    def list_events(
        self, monitor_id: str | None, limit: int | None, *, offset: int = 0
    ) -> tuple[MonitorEvent, ...]: ...

    def append_resolution(self, resolution: MonitorEventResolution) -> MonitorEventResolution: ...

    def get_resolution_by_idempotency_key(self, key: str) -> MonitorEventResolution | None: ...

    def latest_resolution(self, event_id: str) -> MonitorEventResolution | None: ...

    def latest_resolutions(
        self, event_ids: tuple[str, ...],
    ) -> dict[str, MonitorEventResolution]: ...
