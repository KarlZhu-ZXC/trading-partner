"""Read-only dependency differences for confirmed investment intent."""

from dataclasses import asdict
from datetime import datetime
from typing import Any

from application.dto.decision_replay import DecisionReplayTradePlanDTO
from application.ports.clock import Clock
from application.ports.monitor_repository import MonitorRepository
from application.services._research_support import UowFactory
from application.services.decision_trade_plan import historical_plan_issue
from application.services.plan_monitor_coverage import plan_monitor_coverage
from domain.common.errors import DataContractError

_PLAN_FIELDS = (
    "thesis_id",
    "instrument_id",
    "status",
    "valid_from",
    "valid_until",
    "currency",
    "reference_price",
    "reference_price_at",
    "target_position_percent",
    "max_position_percent",
    "risk_budget_percent",
    "stop_price",
    "notes",
)


class PlanWorkflowQueryService:
    def __init__(self, uow_factory: UowFactory, monitors: MonitorRepository, clock: Clock):
        self._uow = uow_factory
        self._monitors = monitors
        self._clock = clock

    def saved_version(
        self, *, subject_id: str, plan_id: str, version: int, instrument_id: str,
        created_at: datetime, reference_price_at: datetime,
    ) -> DecisionReplayTradePlanDTO:
        """Resolve the exact saved search hit, never the current Plan or a live quote."""
        with self._uow() as uow:
            uow.subjects.get(subject_id)
            plan = uow.trade_plans.get_version(plan_id, version)
        if (
            plan is None
            or historical_plan_issue(
                plan, plan_id=plan_id, version=version, subject_id=subject_id,
                cutoff=self._clock.now(),
            ) is not None
            or plan.instrument_id != instrument_id
            or plan.created_at != created_at
            or plan.reference_price_at != reference_price_at
        ):
            raise DataContractError("Saved Trade Plan reference no longer matches")
        return DecisionReplayTradePlanDTO.model_validate(plan, from_attributes=True)

    def version_reason(self, subject_id: str, plan_id: str, version: int) -> dict[str, Any]:
        with self._uow() as uow:
            rows = uow.trade_plans.version_notes(
                subject_id, plan_id, after_version=version - 1, limit=1, as_of=self._clock.now(),
            )
        if not rows or (rows[0].subject_id, rows[0].plan_id, rows[0].version) != (
            subject_id, plan_id, version,
        ):
            raise DataContractError("Exact Trade Plan version is unavailable")
        return rows[0].model_dump(include={"subject_id", "plan_id", "version", "proposal_reason"})

    def review(
        self, subject_id: str, plan_id: str, version: int,
        monitor_id: str, monitor_version: int,
    ) -> dict[str, Any]:
        """Read one immutable Plan without replacing it with the current intent."""
        now = self._clock.now()
        monitor = self._monitors.get_version(monitor_id, monitor_version)
        if (
            monitor is None
            or monitor.monitor_id != monitor_id
            or monitor.version != monitor_version
            or monitor.subject_id != subject_id
            or monitor.trade_plan_id != plan_id
            or monitor.trade_plan_version != version
            or monitor.created_at > now
        ):
            raise DataContractError("Exact Monitor binding is unavailable for this scope")
        with self._uow() as uow:
            uow.subjects.get(subject_id)
            plan = uow.trade_plans.get_version(plan_id, version)
            if (
                plan is None
                or plan.plan_id != plan_id
                or plan.version != version
                or plan.subject_id != subject_id
                or plan.created_at > now
            ):
                raise DataContractError("Exact Trade Plan version is unavailable for this scope")
            current = uow.trade_plans.get_current_by_subject(subject_id)
            if current is not None and (
                current.subject_id != subject_id or current.created_at > now
            ):
                raise DataContractError("Current Trade Plan scope is unavailable")
        return {
            "subject_id": subject_id,
            "plan_id": plan_id,
            "plan_version": version,
            "as_of": now,
            "monitor": {
                "monitor_id": monitor.monitor_id,
                "version": monitor.version,
                "primary_instrument_id": monitor.primary_instrument_id,
            },
            "plan": {
                **{field: getattr(plan, field) for field in _PLAN_FIELDS},
                "plan_id": plan.plan_id,
                "version": plan.version,
                "subject_id": plan.subject_id,
                "created_at": plan.created_at,
                "confirmed_by": plan.confirmed_by,
                "conditions": [asdict(condition) for condition in plan.conditions],
            },
            "current_plan": {
                "plan_id": current.plan_id,
                "version": current.version,
                "status": current.status,
            } if current is not None else None,
            "is_current": current is not None
            and (current.plan_id, current.version) == (plan_id, version),
            "execution_effect": False,
        }

    def get(self, subject_id: str, plan_id: str, version: int) -> dict[str, Any]:
        now = self._clock.now()
        with self._uow() as uow:
            uow.subjects.get(subject_id)
            plan = uow.trade_plans.get_current_by_subject(subject_id)
            if plan is None or plan.plan_id != plan_id or plan.version != version:
                raise DataContractError("Current Trade Plan changed; reload the Research Subject")
            if plan.subject_id != subject_id or plan.created_at > now:
                raise DataContractError("Trade Plan scope is unavailable")
            previous = uow.trade_plans.get_version(plan_id, version - 1) if version > 1 else None
            revisions = tuple(
                r
                for r in uow.revisions.list_by_thesis(plan.thesis_id)
                if r.subject_id == subject_id and r.confirmed_at <= now
            )
            baseline = max(
                (r for r in revisions if r.confirmed_at <= plan.created_at),
                key=lambda r: r.revision_no,
                default=None,
            )
            latest = max(revisions, key=lambda r: r.revision_no, default=None)
        changes = [
            {"field": field, "before": getattr(previous, field), "after": getattr(plan, field)}
            for field in _PLAN_FIELDS
            if previous is not None and getattr(previous, field) != getattr(plan, field)
        ]
        before = {c.condition_code: c for c in previous.conditions} if previous else {}
        after = {c.condition_code: c for c in plan.conditions}
        condition_changes = [
            {
                "condition_code": code,
                "change": "ADDED"
                if code not in before
                else "REMOVED"
                if code not in after
                else "CHANGED",
                "before": asdict(before[code]) if code in before else None,
                "after": asdict(after[code]) if code in after else None,
            }
            for code in sorted(before.keys() | after.keys())
            if before.get(code) != after.get(code)
        ]
        coverage = plan_monitor_coverage(plan, self._monitors, as_of=now)
        monitors_available = True
        try:
            monitors = tuple(
                m
                for m in self._monitors.list_current()
                if m.subject_id == subject_id and m.trade_plan_id == plan_id and m.created_at <= now
            )
        except Exception:  # noqa: BLE001 - confirmed Plan survives dependency read failure
            monitors = ()
            monitors_available = False
        return {
            "subject_id": subject_id,
            "plan_id": plan_id,
            "plan_version": version,
            "as_of": now,
            "previous_version": previous.version if previous else None,
            "previous_version_available": version == 1 or previous is not None,
            "field_changes": changes,
            "condition_changes": condition_changes,
            "thesis": {
                "thesis_id": plan.thesis_id,
                "revision_at_plan_creation": baseline.revision_id if baseline else None,
                "current_revision_id": latest.revision_id if latest else None,
                "review_needed": baseline is None or latest is None or baseline != latest,
                "basis": "CONFIRMATION_TIME_ORDER_ONLY",
            },
            "coverage": asdict(coverage),
            "monitors_available": monitors_available,
            "monitors": [
                {
                    "monitor_id": m.monitor_id,
                    "version": m.version,
                    "plan_version": m.trade_plan_version,
                    "status": m.status,
                    "valid_until": m.valid_until,
                    "binding": "EXACT" if m.trade_plan_version == version else "OTHER_VERSION",
                }
                for m in monitors
            ],
            "execution_effect": False,
        }
