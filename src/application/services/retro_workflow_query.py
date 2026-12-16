"""Bounded read-time Retro coverage, kept separate from the immutable audit."""

from collections import Counter, defaultdict
from datetime import datetime
from typing import Any

from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from application.ports.trade_retro_repository import TradeRetroRepository
from application.services._research_support import UowFactory
from application.services.retro_followup_progress import followup_progress
from domain.common.errors import TradeRetroRunNotFound
from domain.portfolio.enums import AccountTransactionKind, ActivityAnnotationStatus
from domain.research.models import OpenQuestion
from domain.retro.audit import first_intents, has_intent, plans_by_instrument
from domain.retro.models import trade_retro_finding_key
from domain.trade_plan.enums import TradePlanStatus


def retro_workflow(
    run_id: str,
    repository: TradeRetroRepository,
    transactions: AccountTransactionRepository,
    uow_factory: UowFactory,
    annotations: ActivityAnnotationRepository | None,
    now: datetime,
) -> dict[str, Any]:
    run = repository.get_run(run_id)
    if run is None:
        raise TradeRetroRunNotFound("Trade Retro run was not found")
    warnings: list[str] = []
    snapshot = repository.get_plan_snapshot(run.plan_snapshot_id) if run.plan_snapshot_id else None
    valid_snapshot = (
        snapshot is not None
        and snapshot.captured_at <= run.period_start
        and snapshot.period_start <= run.period_start
        and snapshot.period_end >= run.period_end
    )
    metrics: dict[str, Any] = {
        "recorded_trade_references": len(run.transaction_ids),
        "resolved_trade_count": None,
        "unique_active_snapshot_match_count": None,
        "compatible_preperiod_decision_count": None,
        "unmatched_snapshot_trade_count": None,
        "ambiguous_snapshot_trade_count": None,
        "currently_unlinked_trade_count": None,
        "new_plan_versions_during_period": None,
    }
    try:
        rows = transactions.list(
            providers=(), start=run.period_start, end=run.period_end, limit=5001
        )
        counts = Counter(
            r.provider_transaction_id for r in rows if r.kind is AccountTransactionKind.TRADE
        )
        ids = set(run.transaction_ids)
        if (
            len(rows) > 5000
            or len(ids) != len(run.transaction_ids)
            or any(counts[i] != 1 for i in ids)
        ):
            warnings.append("TRADE_COHORT_UNRESOLVED")
        else:
            trades = tuple(
                r
                for r in rows
                if r.provider_transaction_id in ids and r.kind is AccountTransactionKind.TRADE
            )
            metrics["resolved_trade_count"] = len(trades)
            if valid_snapshot and snapshot is not None:
                plans = plans_by_instrument(snapshot.entries)
                cohort = Counter(t.instrument_id for t in trades)
                active = {
                    instrument: first_intents(entries[0], snapshot.captured_at)
                    for instrument, entries in plans.items()
                    if instrument in cohort
                    and len(entries) == 1
                    and entries[0].status == TradePlanStatus.ACTIVE.value
                }
                metrics.update(
                    unique_active_snapshot_match_count=sum(cohort[key] for key in active),
                    compatible_preperiod_decision_count=sum(
                        has_intent(t, active[t.instrument_id])
                        for t in trades
                        if t.instrument_id is not None and t.instrument_id in active
                    ),
                    unmatched_snapshot_trade_count=sum(
                        n for k, n in cohort.items() if k not in plans
                    ),
                    ambiguous_snapshot_trade_count=sum(
                        cohort[k] for k, entries in plans.items() if len(entries) > 1
                    ),
                )
            if annotations is not None:
                keys = tuple(trade.transaction_key for trade in trades)
                linked = {
                    item.transaction_key
                    for item in annotations.list_for_activities(keys)
                    if item.status is ActivityAnnotationStatus.LINKED_DECISION_PLAN
                    and (item.decision_id or item.trade_plan_id)
                }
                metrics["currently_unlinked_trade_count"] = sum(key not in linked for key in keys)
    except Exception:  # noqa: BLE001 - partial facts cannot imply zero activity
        warnings.append("TRADE_OR_ATTRIBUTION_READ_UNAVAILABLE")
    subjects_out = []
    try:
        with uow_factory() as uow:
            subjects = uow.subjects.list(include_archived=True, limit=501)
            truncated = len(subjects) > 500
            if truncated:
                warnings.append("SUBJECT_COHORT_TRUNCATED")
            subjects = subjects[:500]
            plans_now = uow.trade_plans.get_current_by_subjects(
                tuple(s.subject_id for s in subjects)
            )
            # The period count covers all subjects, but question choices only belong to
            # findings matching the primary instrument or the exact current plan.
            instruments = {f.instrument_id for f in run.findings if f.instrument_id}
            plan_ids = {f.plan_id for f in run.findings if f.plan_id}
            relevant = [
                s
                for s in subjects
                if s.primary_instrument_id in instruments
                or (s.subject_id in plans_now and plans_now[s.subject_id].plan_id in plan_ids)
            ]
            grouped: dict[str, list[OpenQuestion]] = defaultdict(list)
            for question in uow.questions.list_by_subjects(tuple(s.subject_id for s in relevant)):
                grouped[question.subject_id].append(question)
            for subject in relevant:
                plan = plans_now.get(subject.subject_id)
                questions = grouped[subject.subject_id]
                subjects_out.append(
                    {
                        "subject_id": subject.subject_id,
                        "title": subject.title,
                        "instrument_id": subject.primary_instrument_id,
                        "plan_id": plan.plan_id if plan else None,
                        "questions": [
                            {
                                "question_id": q.question_id,
                                "version": q.version,
                                "text": q.text,
                                "status": q.status.value,
                            }
                            for q in questions[:100]
                            if q.asked_at <= now
                        ],
                        "questions_complete": len(questions) <= 100,
                    }
                )
            if not truncated:
                metrics["new_plan_versions_during_period"] = (
                    uow.trade_plans.count_versions_in_period(
                        tuple(p.plan_id for p in plans_now.values()),
                        start=run.period_start,
                        end=run.period_end,
                        as_of=now,
                    )
                )
    except Exception:  # noqa: BLE001 - independent source failures remain explicit
        warnings.append("RESEARCH_COHORT_UNAVAILABLE")
    if not valid_snapshot:
        warnings.append("NO_ELIGIBLE_PREPERIOD_SNAPSHOT")
    return {
        "run_id": run_id,
        "as_of": now,
        "original_run_status": run.status.value,
        "snapshot_id": snapshot.snapshot_id if valid_snapshot and snapshot else None,
        "snapshot_captured_at": snapshot.captured_at if valid_snapshot and snapshot else None,
        "metrics": metrics,
        "followup_progress": followup_progress(run, repository, uow_factory, now),
        "warning_codes": warnings,
        "basis": "READ_TIME_PROJECTION_OF_ORIGINAL_RUN_REFERENCES",
        "findings": [
            {
                "finding_key": trade_retro_finding_key(f),
                "title": f.title,
                "detail": f.detail,
                "instrument_id": f.instrument_id,
                "subjects": [
                    s
                    for s in subjects_out
                    if (f.instrument_id is not None and s["instrument_id"] == f.instrument_id)
                    or (f.plan_id is not None and s.get("plan_id") == f.plan_id)
                ],
            }
            for f in run.findings
        ],
        "execution_effect": False,
    }
