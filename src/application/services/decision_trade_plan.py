"""Resolve and validate exact historical Trade Plan references."""

from datetime import datetime

from application.dto.decision_replay import DecisionReplayTradePlanDTO, ReplayWarningCode
from application.ports.research_unit_of_work import ResearchUnitOfWork
from domain.common.time import require_aware_datetime
from domain.research.models import DecisionRecord
from domain.trade_plan.models import TradePlan


def historical_plan_issue(
    plan: TradePlan | None, *,
    plan_id: str, version: int, subject_id: str, cutoff: datetime,
) -> ReplayWarningCode | None:
    if plan is None:
        return "TRADE_PLAN_UNAVAILABLE"
    if (plan.plan_id, plan.version) != (plan_id, version):
        return "TRADE_PLAN_REFERENCE_MISMATCH"
    if plan.subject_id != subject_id:
        return "TRADE_PLAN_SCOPE_INVALID"
    created_at = require_aware_datetime(plan.created_at, field_name="created_at")
    reference_at = require_aware_datetime(plan.reference_price_at, field_name="reference_price_at")
    if max(created_at, reference_at) > cutoff:
        return "TRADE_PLAN_AFTER_CUTOFF"
    return None


def resolve_decision_trade_plan(
    uow: ResearchUnitOfWork, decision: DecisionRecord,
) -> tuple[DecisionReplayTradePlanDTO | None, ReplayWarningCode | None]:
    plan_id, version = decision.trade_plan_id, decision.trade_plan_version
    if plan_id is None and version is None:
        return None, None
    if not plan_id or type(version) is not int or version < 1:
        return None, "TRADE_PLAN_REFERENCE_INVALID"
    try:
        plan = uow.trade_plans.get_version(plan_id, version)
        issue = historical_plan_issue(
            plan, plan_id=plan_id, version=version,
            subject_id=decision.subject_id, cutoff=decision.decided_at,
        )
        if issue is not None:
            return None, issue
        return DecisionReplayTradePlanDTO.model_validate(plan, from_attributes=True), None
    except Exception:
        # Persistence errors may contain private values; emit only a closed code.
        return None, "TRADE_PLAN_UNAVAILABLE"
