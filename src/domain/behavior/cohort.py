"""Sample boundaries, explicit decision links and cycle eligibility."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime

from domain.behavior.models import (
    BehaviorCohort,
    PlanCoverageReference,
)
from domain.portfolio.enums import (
    ActivityAnnotationStatus,
    TradeCycleClassification,
    TradeCycleStatus,
)
from domain.portfolio.models import ActivityAnnotation, TradeCycle
from domain.research.memory_models import DecisionRecord


def _decision_horizon(value: DecisionRecord) -> str | None:
    """Read optional horizon metadata without changing the Phase 4A model.

    Horizon is deliberately not inferred from a strategy name.  The helper
    accepts compatible DTOs/future records that expose one of the explicit
    names, while historical DecisionRecord objects simply have no horizon.
    """

    for field in ("horizon", "time_horizon", "horizon_code"):
        candidate = getattr(value, field, None)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return None


def _plan_key(decision: DecisionRecord) -> str | None:
    if decision.trade_plan_id is None or decision.trade_plan_version is None:
        return None
    return f"{decision.trade_plan_id}:{decision.trade_plan_version}"


def _cohort(
    cohort: BehaviorCohort | None,
    *,
    subject_ids: tuple[str, ...],
    strategy_code: str | None,
    strategy_version: str | None,
    horizon: str | None,
    instrument_ids: tuple[str, ...],
    instrument_id: str | None,
    currency: str | None,
    classifications: tuple[TradeCycleClassification, ...],
    start: datetime | None,
    end: datetime | None,
) -> BehaviorCohort:
    base = cohort or BehaviorCohort()
    selected_instruments = instrument_ids or base.instrument_ids
    if instrument_id is not None:
        selected_instruments = (instrument_id,)
    return BehaviorCohort(
        subject_ids=subject_ids or base.subject_ids,
        strategy_code=strategy_code if strategy_code is not None else base.strategy_code,
        strategy_version=(
            strategy_version if strategy_version is not None else base.strategy_version
        ),
        horizon=horizon if horizon is not None else base.horizon,
        instrument_ids=tuple(selected_instruments),
        currency=currency if currency is not None else base.currency,
        classifications=classifications or base.classifications,
        start=start if start is not None else base.start,
        end=end if end is not None else base.end,
    )


def _decision_in_cohort(decision: DecisionRecord, cohort: BehaviorCohort) -> bool:
    if cohort.strategy_code is not None and decision.strategy_code != cohort.strategy_code:
        return False
    if (
        cohort.strategy_version is not None
        and decision.strategy_version != cohort.strategy_version
    ):
        return False
    if cohort.horizon is not None and _decision_horizon(decision) != cohort.horizon:
        return False
    return not (
        cohort.instrument_ids
        and decision.primary_instrument_id not in cohort.instrument_ids
    )


def _select_cycles(
    cycles: tuple[TradeCycle, ...],
    decisions: Mapping[str, DecisionRecord],
    cohort: BehaviorCohort,
    *,
    decision_links: dict[str, tuple[str, ...]] | None,
) -> tuple[tuple[TradeCycle, ...], dict[str, str]]:
    selected: list[TradeCycle] = []
    excluded: dict[str, str] = {}
    for cycle in cycles:
        cycle_at = cycle.closed_at or cycle.opened_at
        if cycle_at is None and (cohort.start is not None or cohort.end is not None):
            excluded[cycle.cycle_id] = "COHORT_DATE_UNAVAILABLE"
            continue
        if cohort.start is not None and cycle_at is not None and cycle_at < cohort.start:
            excluded[cycle.cycle_id] = "COHORT_DATE_BEFORE_START"
            continue
        if cohort.end is not None and cycle_at is not None and cycle_at > cohort.end:
            excluded[cycle.cycle_id] = "COHORT_DATE_AFTER_END"
            continue
        if cohort.instrument_ids and cycle.instrument_id not in cohort.instrument_ids:
            excluded[cycle.cycle_id] = "COHORT_INSTRUMENT_MISMATCH"
            continue
        if cohort.currency is not None and cycle.currency != cohort.currency:
            excluded[cycle.cycle_id] = "COHORT_CURRENCY_MISMATCH"
            continue
        if cohort.classifications and cycle.classification not in cohort.classifications:
            excluded[cycle.cycle_id] = "COHORT_CLASSIFICATION_MISMATCH"
            continue
        if cohort.subject_ids:
            if decision_links is None:
                excluded[cycle.cycle_id] = "COHORT_SUBJECT_LINK_UNAVAILABLE"
                continue
            if not any(key in decisions for key in decision_links.get(cycle.cycle_id, ())):
                excluded[cycle.cycle_id] = "COHORT_SUBJECT_LINK_MISSING"
                continue
        if any((cohort.strategy_code, cohort.strategy_version, cohort.horizon)):
            if decision_links is None:
                excluded[cycle.cycle_id] = "COHORT_LINK_FACT_UNAVAILABLE"
                continue
            linked = _linked_decisions(cycle, decisions, decision_links)
            # All requested dimensions must describe the same linked Decision.
            matching = tuple(
                item
                for item in linked
                if (
                    not cohort.instrument_ids
                    or item.primary_instrument_id in cohort.instrument_ids
                )
                and (cohort.strategy_code is None or item.strategy_code == cohort.strategy_code)
                and (
                    cohort.strategy_version is None
                    or item.strategy_version == cohort.strategy_version
                )
            )
            if not matching and (cohort.strategy_code or cohort.strategy_version):
                excluded[cycle.cycle_id] = "COHORT_STRATEGY_MISMATCH"
                continue
            if matching and cycle.opened_at is not None:
                matching = tuple(
                    item for item in matching if item.recorded_at <= cycle.opened_at
                )
                if not matching:
                    excluded[cycle.cycle_id] = "COHORT_DECISION_RECORDED_AFTER_FILL"
                    continue
            if cohort.horizon and not any(
                _decision_horizon(item) == cohort.horizon for item in matching
            ):
                excluded[cycle.cycle_id] = (
                    "COHORT_HORIZON_UNAVAILABLE"
                    if matching and all(_decision_horizon(item) is None for item in matching)
                    else "COHORT_HORIZON_MISMATCH"
                )
                continue
        selected.append(cycle)
    return tuple(selected), excluded


def _normalize_decision_links(
    links: Mapping[str, tuple[str, ...]] | None,
) -> dict[str, tuple[str, ...]] | None:
    if links is None:
        return None
    return {
        cycle_id: tuple(sorted(set(decision_ids)))
        for cycle_id, decision_ids in links.items()
    }


def _normalize_plan_links(
    links: Mapping[str, tuple[tuple[str, int], ...]] | None,
) -> dict[str, tuple[tuple[str, int], ...]] | None:
    if links is None:
        return None
    return {
        cycle_id: tuple(sorted(set(plan_refs)))
        for cycle_id, plan_refs in links.items()
    }


def _annotation_links(
    cycles: tuple[TradeCycle, ...],
    annotations: tuple[ActivityAnnotation, ...] | None,
    *,
    as_of: datetime | None,
) -> tuple[
    dict[str, tuple[str, ...]] | None,
    dict[str, tuple[PlanCoverageReference, ...]] | None,
]:
    if annotations is None:
        return None, None
    latest: dict[tuple[object, str, str], ActivityAnnotation] = {}
    for annotation in annotations:
        if as_of is not None and annotation.created_at > as_of:
            continue
        key = annotation.transaction_key
        current = latest.get(key)
        if current is None or (
            annotation.version,
            annotation.annotation_id,
        ) > (current.version, current.annotation_id):
            latest[key] = annotation
    decision_links: dict[str, tuple[str, ...]] = {}
    plan_links: dict[str, tuple[PlanCoverageReference, ...]] = {}
    for cycle in cycles:
        decisions: set[str] = set()
        plans: list[PlanCoverageReference] = []
        for activity_id in sorted(set(cycle.activity_ids)):
            matched_annotation = latest.get(
                (cycle.provider, cycle.account_ref, activity_id)
            )
            if (
                matched_annotation is None
                or matched_annotation.status
                is not ActivityAnnotationStatus.LINKED_DECISION_PLAN
            ):
                continue
            if matched_annotation.decision_id is not None:
                decisions.add(matched_annotation.decision_id)
            if (
                matched_annotation.trade_plan_id is not None
                and matched_annotation.trade_plan_version is not None
            ):
                plans.append(PlanCoverageReference(
                    plan_id=matched_annotation.trade_plan_id,
                    plan_version=matched_annotation.trade_plan_version,
                    activity_id=activity_id,
                    annotation_version=matched_annotation.version,
                    subject_id=matched_annotation.subject_id,
                    decision_id=matched_annotation.decision_id,
                    recorded_at=matched_annotation.created_at,
                ))
        decision_links[cycle.cycle_id] = tuple(sorted(decisions))
        if plans:
            plan_links[cycle.cycle_id] = tuple(plans)
    return decision_links, plan_links


def _linked_decisions(
    cycle: TradeCycle,
    decisions: Mapping[str, DecisionRecord],
    decision_links: dict[str, tuple[str, ...]] | None,
) -> tuple[DecisionRecord, ...]:
    if decision_links is None:
        return ()
    linked = tuple(
        decisions[decision_id]
        for decision_id in decision_links.get(cycle.cycle_id, ())
        if decision_id in decisions
    )
    if cycle.opened_at is None:
        return ()
    return tuple(item for item in linked if item.decided_at <= cycle.opened_at)


def _closed_active_cycles(
    all_cycles: tuple[TradeCycle, ...],
    selected_cycles: tuple[TradeCycle, ...],
    cohort_excluded: dict[str, str],
) -> tuple[tuple[TradeCycle, ...], dict[str, str]]:
    excluded = dict(cohort_excluded)
    selected_ids = {item.cycle_id for item in selected_cycles}
    for cycle in all_cycles:
        if cycle.cycle_id not in selected_ids:
            continue
        if cycle.classification is TradeCycleClassification.CASH_MANAGEMENT:
            excluded[cycle.cycle_id] = "CASH_MANAGEMENT"
        elif cycle.instrument_id is None:
            excluded[cycle.cycle_id] = "MISSING_INSTRUMENT"
        elif cycle.status is TradeCycleStatus.OPEN:
            excluded[cycle.cycle_id] = "OPEN_CYCLE"
        elif cycle.status is TradeCycleStatus.UNRESOLVED:
            excluded[cycle.cycle_id] = "UNRESOLVED_CYCLE"
    return (
        tuple(
            item
            for item in selected_cycles
            if item.cycle_id not in excluded
            and item.status is TradeCycleStatus.CLOSED
            and item.classification is not TradeCycleClassification.CASH_MANAGEMENT
            and item.instrument_id is not None
        ),
        excluded,
    )
