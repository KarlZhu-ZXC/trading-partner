"""Decision and plan coverage, reentry, repeat attempts and follow-up evidence."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import replace
from datetime import datetime

from domain.behavior.cohort import (
    _linked_decisions,
    _plan_key,
)
from domain.behavior.enums import BehaviorMetricAvailability
from domain.behavior.metric_values import (
    _rate_metric,
    _safe_ratio,
    _unavailable_metric,
    _unique_sorted,
    _with_cycle_reasons,
    _with_decision_exclusions,
)
from domain.behavior.models import (
    BehaviorMetric,
    NoActionReviewSource,
    PlanCoverageReference,
    PreFillCycleSource,
    PreFillDecisionReference,
)
from domain.common.enums import DecisionType
from domain.common.values import parse_instrument_id
from domain.market.session import market_local_date
from domain.portfolio.enums import (
    TradeCycleClassification,
    TradeCycleStatus,
)
from domain.portfolio.models import TradeCycle
from domain.research.memory_models import DecisionRecord
from domain.retro.models import TradeRetroFinding

_NO_DECISION_CODES = {"ACTION_RECORD_MISMATCH", "NO_PREFILL_DECISION", "MISSING_DECISION"}
_MISSING_INVALIDATION_CODES = {"MISSING_INVALIDATION", "NO_PRETRADE_INVALIDATION"}
_THIRD_ATTEMPT_CODES = {
    "THIRD_ATTEMPT_WITHOUT_NEW_PLAN",
    "THIRD_ATTEMPT_NO_NEW_PLAN",
    "REPEATED_ATTEMPT_WITHOUT_NEW_PLAN",
}


def _finding_codes(
    cycle: TradeCycle,
    findings: tuple[TradeRetroFinding, ...],
) -> set[str]:
    activity_ids = set(cycle.activity_ids)
    return {
        item.code
        for item in findings
        if (
            bool(activity_ids.intersection(item.transaction_ids))
            if item.transaction_ids
            else item.instrument_id == cycle.instrument_id
        )
    }


def _coverage_metric(
    name: str,
    cycles: tuple[TradeCycle, ...],
    decisions: Mapping[str, DecisionRecord],
    findings: tuple[TradeRetroFinding, ...],
    *,
    base_exclusions: Mapping[str, str],
    predicate: object,
    note: str | None = None,
    decision_links: dict[str, tuple[str, ...]] | None,
    plan_links: dict[str, tuple[tuple[str, int], ...]] | None,
    require_decision_links: bool = False,
    recorded_by_opening_fill: bool = False,
    require_any_links: bool = False,
    plan_sources: Mapping[str, tuple[PlanCoverageReference, ...]] | None = None,
) -> BehaviorMetric:
    if (require_decision_links and decision_links is None) or (
        require_any_links and decision_links is None and plan_links is None
    ):
        return _unavailable_metric(
            name,
            cycles,
            base_exclusions=base_exclusions,
            reason=(
                "PREFILL_DECISION_LINK_FACT_UNAVAILABLE"
                if require_decision_links
                else "EXACT_PLAN_LINK_FACT_UNAVAILABLE"
            ),
            native_currencies=tuple(
                sorted({item.currency for item in cycles if item.currency is not None})
            ),
            note=(
                "No exact cycle-to-Decision annotation was supplied; temporal and "
                "instrument proximity is not treated as a link."
                if require_decision_links
                else "No exact cycle-to-Plan/Decision annotation was supplied."
            ),
            availability=BehaviorMetricAvailability.UNAVAILABLE,
        )
    positive: list[str] = []
    positive_decisions: set[str] = set()
    pre_fill_sources: list[PreFillCycleSource] = []
    covered_plans: list[tuple[str, tuple[PlanCoverageReference, ...]]] = []
    eligible = tuple(item.cycle_id for item in cycles)
    for cycle in cycles:
        reported = linked = _linked_decisions(cycle, decisions, decision_links)
        if recorded_by_opening_fill and cycle.opened_at is not None:
            linked = tuple(item for item in linked if item.recorded_at <= cycle.opened_at)
        plan_keys = (
            tuple(
                f"{plan_id}:{version}"
                for plan_id, version in plan_links.get(cycle.cycle_id, ())
            )
            if plan_links is not None
            else tuple(plan_key for item in linked if (plan_key := _plan_key(item)))
        )
        codes = _finding_codes(cycle, findings)
        contributes = bool(predicate(cycle, linked, codes, plan_keys))  # type: ignore[operator]
        if contributes:
            positive.append(cycle.cycle_id)
            if require_decision_links:
                positive_decisions.update(item.decision_id for item in linked)
            if name == "plan_coverage":
                if plan_sources is not None:
                    sources = plan_sources.get(cycle.cycle_id, ())
                elif plan_links is not None:
                    sources = tuple(
                        PlanCoverageReference(plan_id, version)
                        for plan_id, version in plan_links.get(cycle.cycle_id, ())
                    )
                else:
                    sources = tuple(
                        PlanCoverageReference(
                            item.trade_plan_id, item.trade_plan_version,
                            subject_id=item.subject_id, decision_id=item.decision_id,
                            recorded_at=item.recorded_at,
                        )
                        for item in linked
                        if item.trade_plan_id is not None
                        and item.trade_plan_version is not None
                    )
                covered_plans.append((cycle.cycle_id, sources))
        if require_decision_links:
            flags = _unique_sorted(codes & _NO_DECISION_CODES)
            if reported or flags:
                counted_ids = {item.decision_id for item in linked} if contributes else set()
                pre_fill_sources.append(PreFillCycleSource(
                    cycle.cycle_id, cycle.opened_at,
                    tuple(PreFillDecisionReference(
                        item.decision_id, item.subject_id, item.decided_at, item.recorded_at,
                        item.decision_id in counted_ids,
                    ) for item in reported),
                    flags,
                ))
    metric = BehaviorMetric(
        name=name, numerator=len(positive), denominator=len(cycles),
        value=_safe_ratio(len(positive), len(cycles)), excluded_count=len(base_exclusions),
        exclusion_reasons=_unique_sorted(base_exclusions.values()),
        cycle_ids=_unique_sorted(positive),
        eligible_cycle_ids=_unique_sorted(eligible),
        excluded_cycle_ids=tuple(sorted(base_exclusions)),
        decision_ids=_unique_sorted(positive_decisions), note=note,
        pre_fill_sources=tuple(pre_fill_sources) if require_decision_links else None,
        plan_sources=tuple(covered_plans) if name == "plan_coverage" else None,
    )
    return _with_cycle_reasons(metric, base_exclusions)


def _same_day_reentry_metric(
    all_cycles: tuple[TradeCycle, ...],
    closed_active: tuple[TradeCycle, ...],
    *,
    base_exclusions: Mapping[str, str],
) -> BehaviorMetric:
    parent_by_id = {item.cycle_id: item for item in all_cycles}
    positives: list[str] = []
    exclusions = dict(base_exclusions)
    for cycle in closed_active:
        if cycle.reentry_of_cycle_id is None:
            continue
        parent = parent_by_id.get(cycle.reentry_of_cycle_id)
        if (
            parent is None or parent.status is not TradeCycleStatus.CLOSED
            or parent.closed_at is None or cycle.opened_at is None
            or cycle.instrument_id is None or parent.closed_at > cycle.opened_at
            or (parent.provider, parent.account_ref, parent.instrument_id, parent.currency)
            != (cycle.provider, cycle.account_ref, cycle.instrument_id, cycle.currency)
        ):
            exclusions[cycle.cycle_id] = "REENTRY_SOURCE_UNAVAILABLE"
            continue
        _, market, _ = parse_instrument_id(cycle.instrument_id)
        opened = market_local_date(market, cycle.opened_at)
        if opened is None:
            exclusions[cycle.cycle_id] = "REENTRY_MARKET_DATE_UNAVAILABLE"
        elif opened == market_local_date(market, parent.closed_at):
            positives.append(cycle.cycle_id)
    eligible = tuple(item.cycle_id for item in closed_active if item.cycle_id not in exclusions)
    metric = _rate_metric(
        "same_day_reentry",
        numerator=len(positives),
        denominator=len(eligible),
        positive_cycle_ids=tuple(positives),
        eligible_cycle_ids=eligible,
        excluded_cycle_ids=tuple(sorted(exclusions)),
        exclusion_reasons=_unique_sorted(exclusions.values()),
    )
    return _with_cycle_reasons(replace(
        metric,
        note="Uses the market's local calendar date for the exact prior closed Cycle "
        "and reopening in the same broker, account, Instrument and currency.",
    ), exclusions)


def _third_attempt_metric(
    selected_cycles: tuple[TradeCycle, ...],
    decisions: Mapping[str, DecisionRecord],
    findings: tuple[TradeRetroFinding, ...],
    *,
    cohort_excluded: dict[str, str],
    decision_links: dict[str, tuple[str, ...]] | None,
    plan_links: dict[str, tuple[tuple[str, int], ...]] | None,
) -> BehaviorMetric:
    active = tuple(
        item
        for item in selected_cycles
        if item.classification is not TradeCycleClassification.CASH_MANAGEMENT
        and item.instrument_id is not None
    )
    below = tuple(item.cycle_id for item in active if item.opening_count + item.add_count < 3)
    candidates = tuple(item for item in active if item.opening_count + item.add_count >= 3)
    if decision_links is None and plan_links is None:
        return _unavailable_metric(
            "third_attempt_without_new_plan",
            candidates,
            base_exclusions=cohort_excluded,
            reason="EXACT_PLAN_LINK_FACT_UNAVAILABLE",
            note=(
                "Third-attempt behavior requires exact cycle Decision/Plan links; "
                "missing links are not treated as a plan violation."
            ),
            availability=BehaviorMetricAvailability.UNAVAILABLE,
        )
    positives: list[str] = []
    for cycle in candidates:
        codes = _finding_codes(cycle, findings)
        linked = _linked_decisions(cycle, decisions, decision_links)
        decision_plan_keys = {
            plan_key
            for item in linked
            if (plan_key := _plan_key(item)) is not None
        }
        explicit_plan_keys = {
            f"{plan_id}:{version}"
            for plan_id, version in (
                plan_links.get(cycle.cycle_id, ()) if plan_links is not None else ()
            )
        }
        plan_keys = explicit_plan_keys or decision_plan_keys
        if codes & _THIRD_ATTEMPT_CODES or len(plan_keys) <= 1:
            positives.append(cycle.cycle_id)
    exclusions = cohort_excluded | dict.fromkeys(below, "ATTEMPTS_BELOW_THIRD")
    metric = _rate_metric(
        "third_attempt_without_new_plan",
        numerator=len(positives),
        denominator=len(candidates),
        positive_cycle_ids=tuple(positives),
        eligible_cycle_ids=tuple(item.cycle_id for item in candidates),
        excluded_cycle_ids=tuple(sorted(exclusions)),
        exclusion_reasons=_unique_sorted(exclusions.values()),
    )
    return _with_cycle_reasons(metric, exclusions)


def _scenario_metrics(
    decisions: tuple[DecisionRecord, ...],
    cycles: tuple[TradeCycle, ...],
    *,
    decision_links: dict[str, tuple[str, ...]] | None,
    before_start: tuple[DecisionRecord, ...],
) -> tuple[BehaviorMetric, ...]:
    with_scenario = tuple(item for item in decisions if item.scenario is not None)
    exclusions = {
        item.decision_id: "COHORT_DATE_BEFORE_START" for item in before_start
    } | {
        item.decision_id: "SCENARIO_UNAVAILABLE" for item in decisions if item.scenario is None
    }
    by_bucket: dict[tuple[str, str], list[DecisionRecord]] = defaultdict(list)
    for item in with_scenario:
        assert item.scenario is not None
        by_bucket[(item.scenario.value, item.decision_type.value)].append(item)
    union_cycle_ids = _cycle_ids_for_decisions(
        with_scenario,
        cycles,
        decision_links,
    )
    distribution = BehaviorMetric(
        name="scenario_action_distribution",
        numerator=len(with_scenario),
        denominator=len(decisions),
        value=len(with_scenario),
        excluded_count=0,
        exclusion_reasons=(),
        cycle_ids=union_cycle_ids,
        decision_ids=tuple(item.decision_id for item in with_scenario),
        eligible_decision_ids=tuple(item.decision_id for item in with_scenario),
        note="Denominator includes selected Decisions with and without a recorded scenario.",
    )
    buckets: list[BehaviorMetric] = [distribution]
    for (scenario, action), bucket in sorted(by_bucket.items()):
        bucket_ids = tuple(item.decision_id for item in bucket)
        buckets.append(
            BehaviorMetric(
                name=f"scenario_action:{scenario}:{action}",
                numerator=len(bucket),
                denominator=len(with_scenario),
                value=len(bucket),
                excluded_count=0,
                exclusion_reasons=(),
                cycle_ids=_cycle_ids_for_decisions(
                    tuple(bucket),
                    cycles,
                    decision_links,
                ),
                eligible_decision_ids=tuple(item.decision_id for item in with_scenario),
                decision_ids=bucket_ids,
                note="Scenario/action distribution; no aggregate discipline score.",
            )
        )
    return tuple(_with_decision_exclusions(metric, exclusions) for metric in buckets)


def _cycle_ids_for_decisions(
    decisions: tuple[DecisionRecord, ...],
    cycles: tuple[TradeCycle, ...],
    decision_links: dict[str, tuple[str, ...]] | None,
) -> tuple[str, ...]:
    if decision_links is None:
        return ()
    decision_ids = {item.decision_id for item in decisions}
    ids: set[str] = set()
    for cycle in cycles:
        if decision_ids.intersection(decision_links.get(cycle.cycle_id, ())):
            ids.add(cycle.cycle_id)
    return tuple(sorted(ids))


def _no_action_metrics(
    decisions: tuple[DecisionRecord, ...],
    all_decisions: tuple[DecisionRecord, ...],
    cycles: tuple[TradeCycle, ...],
    *,
    decision_links: dict[str, tuple[str, ...]] | None,
    before_start: tuple[DecisionRecord, ...],
    end: datetime | None,
) -> tuple[BehaviorMetric, BehaviorMetric, tuple[NoActionReviewSource, ...]]:
    no_actions = tuple(
        item for item in decisions if item.decision_type is DecisionType.NO_ACTION
    )
    no_action_ids = tuple(item.decision_id for item in no_actions)
    cycle_ids = _cycle_ids_for_decisions(no_actions, cycles, decision_links)
    count = BehaviorMetric(
        name="no_action_count",
        numerator=len(no_actions),
        denominator=len(decisions),
        value=len(no_actions),
        excluded_count=0,
        exclusion_reasons=(),
        cycle_ids=cycle_ids,
        decision_ids=no_action_ids,
        eligible_decision_ids=tuple(item.decision_id for item in decisions),
    )
    with_review_due = tuple(
        item for item in no_actions
        if item.review_due_at is not None and (end is None or item.review_due_at <= end)
    )
    count_exclusions = dict.fromkeys(
        (item.decision_id for item in before_start), "COHORT_DATE_BEFORE_START",
    )
    review_exclusions = {
        item.decision_id: "COHORT_DATE_BEFORE_START"
        for item in before_start if item.decision_type is DecisionType.NO_ACTION
    } | {
        item.decision_id: "REVIEW_DUE_UNAVAILABLE"
        for item in no_actions if item.review_due_at is None
    } | {
        item.decision_id: "REVIEW_NOT_YET_DUE"
        for item in no_actions
        if end is not None and item.review_due_at is not None and item.review_due_at > end
    }
    # Global review can contain many unrelated Decisions. Resolve each explicit
    # successor once, within its own Subject and the supplied visibility window.
    originals = {(item.subject_id, item.decision_id): item for item in with_review_due}
    latest_review: dict[tuple[str, str], DecisionRecord] = {}
    for candidate in all_decisions:
        prior = candidate.supersedes_decision_id
        if not prior or prior == candidate.decision_id:
            continue
        key = (candidate.subject_id, prior)
        original = originals.get(key)
        if original is not None and original.recorded_at <= candidate.recorded_at:
            latest_review[key] = max(
                latest_review.get(key, candidate), candidate,
                key=lambda item: (item.recorded_at, item.decision_id),
            )
    sources = tuple(
        NoActionReviewSource(
            item.decision_id, item.subject_id, item.review_due_at,
            later.decision_id, later.decided_at, later.recorded_at,
        )
        for item in with_review_due
        if item.review_due_at is not None
        and (later := latest_review.get((item.subject_id, item.decision_id))) is not None
    )
    review = BehaviorMetric(
        name="no_action_review_completion",
        numerator=len(sources),
        denominator=len(with_review_due),
        value=_safe_ratio(len(sources), len(with_review_due)),
        excluded_count=0,
        exclusion_reasons=(),
        cycle_ids=_cycle_ids_for_decisions(
            with_review_due,
            cycles,
            decision_links,
        ),
        eligible_decision_ids=tuple(item.decision_id for item in with_review_due),
        decision_ids=tuple(item.decision_id for item in sources),
        note="Only Decisions with a review deadline reached by the cutoff enter the rate."
        if end is not None else "All Decisions with a recorded review deadline.",
    )
    return (
        _with_decision_exclusions(count, count_exclusions),
        _with_decision_exclusions(review, review_exclusions),
        sources,
    )
