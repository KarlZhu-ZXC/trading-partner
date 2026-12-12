"""Deterministic, no-score behavior analytics over durable domain records."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal

from domain.behavior.cohort import (
    _annotation_links,
    _closed_active_cycles,
    _cohort,
    _decision_in_cohort,
    _normalize_decision_links,
    _normalize_plan_links,
    _select_cycles,
)
from domain.behavior.cycle_performance import (
    _money_average_metric,
    _payoff_metric,
    _return_average_metric,
    _return_eligible_cycles,
    _return_payoff_metric,
)
from domain.behavior.decision_evidence import (
    _MISSING_INVALIDATION_CODES,
    _NO_DECISION_CODES,
    _coverage_metric,
    _no_action_metrics,
    _same_day_reentry_metric,
    _scenario_metrics,
    _third_attempt_metric,
)
from domain.behavior.enums import BehaviorMetricAvailability
from domain.behavior.metric_values import (
    _count_metric,
    _entry_attempt_metric,
    _median,
    _rate_metric,
    _reason_union,
    _scalar_metric,
    _unavailable_metric,
    _unique_sorted,
    _unsupported_metrics,
    _with_cycle_reasons,
)
from domain.behavior.models import (
    BEHAVIOR_RETURN_BASIS,
    BEHAVIOR_SUMMARY_ALGORITHM_VERSION,
    BehaviorCohort,
    BehaviorMetric,
    BehaviorSummary,
    NoActionReviewSource,
)
from domain.portfolio.enums import (
    TradeCycleClassification,
)
from domain.portfolio.models import ActivityAnnotation, TradeCycle
from domain.research.memory_models import DecisionRecord
from domain.retro.models import TradeRetroFinding


class BehaviorSummaryCalculator:
    """Calculate explainable behavior metrics without persistence or Providers.

    Monetary averages/payoff ratios keep native currencies separate. Counts and
    per-cycle returns may span currencies; returns are normalized within each
    Cycle before equal-weight aggregation.
    """

    algorithm_version = BEHAVIOR_SUMMARY_ALGORITHM_VERSION

    def calculate(
        self,
        cycles: tuple[TradeCycle, ...],
        decisions: tuple[DecisionRecord, ...] | None,
        retro_findings: tuple[TradeRetroFinding, ...] = (),
        cohort: BehaviorCohort | None = None,
        *,
        subject_ids: tuple[str, ...] = (),
        account_scope: bool = False,
        strategy_code: str | None = None,
        strategy_version: str | None = None,
        horizon: str | None = None,
        instrument_ids: tuple[str, ...] = (),
        instrument_id: str | None = None,
        currency: str | None = None,
        classifications: tuple[TradeCycleClassification, ...] = (),
        cycle_decision_links: Mapping[str, tuple[str, ...]] | None = None,
        cycle_plan_links: Mapping[str, tuple[tuple[str, int], ...]] | None = None,
        activity_annotations: tuple[ActivityAnnotation, ...] | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> BehaviorSummary:
        """Return one deterministic summary.

        ``cohort`` is the preferred filter interface.  Keyword filters are
        accepted for small callers and preserve a compact application seam.
        Input order never affects output order or values.

        ``cycle_decision_links`` and ``cycle_plan_links`` are exact durable
        annotations supplied by the application layer.  When absent, the
        calculator never treats instrument/time proximity as a pre-fill link;
        the affected metrics are explicitly ``NOT_SUPPORTED``.
        """

        selected_cohort = _cohort(
            cohort,
            subject_ids=subject_ids,
            strategy_code=strategy_code,
            strategy_version=strategy_version,
            horizon=horizon,
            instrument_ids=instrument_ids,
            instrument_id=instrument_id,
            currency=currency,
            classifications=classifications,
            start=start,
            end=end,
        )
        ordered_cycles = tuple(sorted(cycles, key=lambda item: item.cycle_id))
        ordered_decisions = tuple(sorted(decisions or (), key=lambda item: item.decision_id))
        ordered_findings = tuple(
            sorted(
                retro_findings,
                key=lambda item: (
                    item.code,
                    item.instrument_id or "",
                    item.transaction_ids,
                    item.plan_id or "",
                ),
            )
        )
        decision_links = _normalize_decision_links(cycle_decision_links)
        plan_links = _normalize_plan_links(cycle_plan_links)
        annotation_decision_links, annotation_plans = _annotation_links(
            ordered_cycles,
            activity_annotations,
            as_of=selected_cohort.end,
        )
        if decision_links is None:
            decision_links = annotation_decision_links
        if plan_links is None:
            plan_links = _normalize_plan_links({
                cycle_id: tuple((item.plan_id, item.plan_version) for item in sources)
                for cycle_id, sources in annotation_plans.items()
            }) if annotation_plans is not None else None

        selected_subjects = set(selected_cohort.subject_ids)
        visible_decisions = tuple(
            item
            for item in ordered_decisions
            if (not selected_subjects or item.subject_id in selected_subjects)
            and (selected_cohort.end is None or item.recorded_at <= selected_cohort.end)
        )
        cohort_decisions = tuple(
            item for item in visible_decisions if _decision_in_cohort(item, selected_cohort)
        )
        selected_decisions = tuple(
            item
            for item in cohort_decisions
            if selected_cohort.start is None or item.decided_at >= selected_cohort.start
        )
        visible_by_id = {
            item.decision_id: item for item in visible_decisions
            if not selected_cohort.instrument_ids
            or item.primary_instrument_id in selected_cohort.instrument_ids
        }
        cohort_by_id = {item.decision_id: item for item in cohort_decisions}
        selected_cycles, cohort_excluded = _select_cycles(
            ordered_cycles,
            visible_by_id,
            selected_cohort,
            decision_links=decision_links if decisions is not None else None,
        )
        closed_active, closed_excluded = _closed_active_cycles(
            ordered_cycles,
            selected_cycles,
            cohort_excluded,
        )
        closed_ids = tuple(item.cycle_id for item in closed_active)
        base_excluded = tuple(sorted(closed_excluded))
        base_reasons = _unique_sorted(closed_excluded.values())

        closed_metric = _count_metric(
            "closed_active_trade_cycles",
            numerator=len(closed_active),
            denominator=len(selected_cycles),
            positive_cycle_ids=closed_ids,
            eligible_cycle_ids=closed_ids,
            excluded_cycle_ids=base_excluded,
            exclusion_reasons=base_reasons,
        )

        pnl_cycles = tuple(item for item in closed_active if item.net_realized_pnl is not None)
        pnl_ids = tuple(item.cycle_id for item in pnl_cycles)
        pnl_exclusions = closed_excluded | {
            item.cycle_id: (
                "CYCLE_COST_BASIS_REBASED" if item.basis_checkpoint_ids
                else next((code for code in item.warning_codes if code.startswith("CYCLE_")),
                          "NET_PNL_UNAVAILABLE")
            )
            for item in closed_active
            if item.net_realized_pnl is None
        }
        pnl_excluded = tuple(sorted(pnl_exclusions))
        pnl_reasons = _unique_sorted(pnl_exclusions.values())
        wins = tuple(
            item
            for item in pnl_cycles
            if item.net_realized_pnl is not None and item.net_realized_pnl > 0
        )
        losses = tuple(
            item
            for item in pnl_cycles
            if item.net_realized_pnl is not None and item.net_realized_pnl < 0
        )
        flat = tuple(item for item in pnl_cycles if item.net_realized_pnl == 0)
        win_ids = tuple(item.cycle_id for item in wins)
        loss_ids = tuple(item.cycle_id for item in losses)
        flat_ids = tuple(item.cycle_id for item in flat)

        wins_metric = _count_metric(
            "wins",
            numerator=len(wins),
            denominator=len(pnl_cycles),
            positive_cycle_ids=win_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        losses_metric = _count_metric(
            "losses",
            numerator=len(losses),
            denominator=len(pnl_cycles),
            positive_cycle_ids=loss_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        flat_metric = _count_metric(
            "flat",
            numerator=len(flat),
            denominator=len(pnl_cycles),
            positive_cycle_ids=flat_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        win_rate_metric = _rate_metric(
            "win_rate",
            numerator=len(wins),
            denominator=len(pnl_cycles),
            positive_cycle_ids=win_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )

        avg_win = _money_average_metric(
            "avg_win",
            wins,
            pnl_exclusions | dict.fromkeys((*loss_ids, *flat_ids), "NOT_WIN"),
            opposite_reason="NOT_WIN",
        )
        avg_loss = _money_average_metric(
            "avg_loss",
            losses,
            pnl_exclusions | dict.fromkeys((*win_ids, *flat_ids), "NOT_LOSS"),
            opposite_reason="NOT_LOSS",
        )
        payoff = _payoff_metric(wins, losses, pnl_exclusions)
        return_cycles, return_exclusions = _return_eligible_cycles(
            closed_active, pnl_exclusions,
        )
        return_wins = tuple(
            item
            for item in return_cycles
            if item.net_realized_pnl is not None and item.net_realized_pnl > 0
        )
        return_losses = tuple(
            item
            for item in return_cycles
            if item.net_realized_pnl is not None and item.net_realized_pnl < 0
        )
        return_exclusions.update({
            item.cycle_id: "FLAT_OR_NON_RETURN"
            for item in return_cycles if item.net_realized_pnl == 0
        })
        return_excluded_with_flat = tuple(sorted(return_exclusions))
        return_reasons_with_flat = _unique_sorted(return_exclusions.values())
        win_return_exclusions = return_exclusions | dict.fromkeys(
            (item.cycle_id for item in return_losses), "NOT_WIN",
        )
        loss_return_exclusions = return_exclusions | dict.fromkeys(
            (item.cycle_id for item in return_wins), "NOT_LOSS",
        )
        avg_win_return = _return_average_metric(
            "avg_win_return",
            return_wins,
            excluded_cycle_ids=tuple(sorted(win_return_exclusions)),
            exclusion_reasons=_reason_union(return_reasons_with_flat, ("NOT_WIN",)),
        )
        avg_loss_return = _return_average_metric(
            "avg_loss_return",
            return_losses,
            excluded_cycle_ids=tuple(sorted(loss_return_exclusions)),
            exclusion_reasons=_reason_union(return_reasons_with_flat, ("NOT_LOSS",)),
        )
        return_payoff = _return_payoff_metric(
            return_wins,
            return_losses,
            excluded_cycle_ids=return_excluded_with_flat,
            exclusion_reasons=return_reasons_with_flat,
        )
        durations = tuple(
            item
            for item in closed_active
            if item.holding_duration_seconds is not None
        )
        duration_exclusions = closed_excluded | {
            item.cycle_id: "HOLDING_DURATION_UNAVAILABLE"
            for item in closed_active if item.holding_duration_seconds is None
        }
        duration_ids = tuple(item.cycle_id for item in durations)
        duration_excluded = tuple(sorted(duration_exclusions))
        duration_reasons = _unique_sorted(duration_exclusions.values())
        duration_total = sum(
            (Decimal(item.holding_duration_seconds or 0) for item in durations), Decimal(0),
        )
        median_metric = _scalar_metric(
            "median_holding_duration",
            numerator=None,
            denominator=len(durations),
            value=_median(
                [
                    item.holding_duration_seconds
                    for item in durations
                    if item.holding_duration_seconds is not None
                ]
            )
            if durations
            else None,
            positive_cycle_ids=duration_ids,
            eligible_cycle_ids=duration_ids,
            excluded_cycle_ids=duration_excluded,
            exclusion_reasons=duration_reasons,
        )
        average_metric = _scalar_metric(
            "average_holding_duration",
            numerator=duration_total,
            denominator=len(durations),
            value=duration_total / Decimal(len(durations)) if durations else None,
            positive_cycle_ids=duration_ids,
            eligible_cycle_ids=duration_ids,
            excluded_cycle_ids=duration_excluded,
            exclusion_reasons=duration_reasons,
            note="Duration is measured from TradeCycle opened_at to closed_at/as_of fact.",
        )
        active_cycles = tuple(
            item
            for item in selected_cycles
            if item.classification is not TradeCycleClassification.CASH_MANAGEMENT
            and item.instrument_id is not None
        )
        entry_attempt_metric = _entry_attempt_metric(
            active_cycles,
        )

        plan_metric = _coverage_metric(
            "plan_coverage",
            closed_active,
            cohort_by_id,
            ordered_findings,
            base_exclusions=closed_excluded,
            decision_links=decision_links,
            plan_links=plan_links,
            require_any_links=True,
            plan_sources=annotation_plans if cycle_plan_links is None else None,
            note="Counts exact Plan version links. A saved relationship can postdate the "
            "opening fill.",
            predicate=lambda item, linked, finding_codes, plan_keys: bool(plan_keys),
        )
        decision_metric = _coverage_metric(
            "pre_fill_decision_coverage",
            closed_active,
            cohort_by_id,
            ordered_findings,
            base_exclusions=closed_excluded,
            decision_links=decision_links if decisions is not None else None,
            plan_links=plan_links,
            require_decision_links=True,
            note="Uses the reported Decision time, including retrospective entries.",
            predicate=lambda item, linked, finding_codes, plan_keys: (
                bool(linked) and not bool(finding_codes & _NO_DECISION_CODES)
            ),
        )
        recorded_decision_metric = _coverage_metric(
            "recorded_pre_fill_decision_coverage",
            closed_active,
            cohort_by_id,
            ordered_findings,
            base_exclusions=closed_excluded,
            decision_links=decision_links if decisions is not None else None,
            plan_links=plan_links,
            require_decision_links=True,
            recorded_by_opening_fill=True,
            predicate=lambda cycle, linked, codes, plans: (
                bool(linked) and not bool(codes & _NO_DECISION_CODES)
            ),
            note="An exactly linked Decision was already recorded by the opening fill. "
            "The activity relationship itself may have been confirmed later.",
        )
        invalidation_metric = _coverage_metric(
            "pre_fill_invalidation_proxy",
            closed_active,
            cohort_by_id,
            ordered_findings,
            base_exclusions=closed_excluded,
            decision_links=decision_links,
            plan_links=plan_links,
            require_any_links=True,
            predicate=lambda item, linked, finding_codes, plan_keys: (
                bool(plan_keys) and not bool(finding_codes & _MISSING_INVALIDATION_CODES)
            ),
            note=("Proxy only: exact Trade Plan ID/version; not proof that an invalidation fired."),
        )
        reentry_metric = _same_day_reentry_metric(
            ordered_cycles,
            closed_active,
            base_exclusions=closed_excluded,
        )
        third_metric = _third_attempt_metric(
            selected_cycles,
            cohort_by_id,
            ordered_findings,
            cohort_excluded=cohort_excluded,
            decision_links=decision_links,
            plan_links=plan_links,
        )
        filtered_by_execution = (
            account_scope or selected_cohort.currency or selected_cohort.classifications
        )
        no_action_sources: tuple[NoActionReviewSource, ...] = ()
        if decisions is None or filtered_by_execution:
            reason = (
                "DECISION_SOURCE_UNAVAILABLE"
                if decisions is None
                else "DECISION_EXECUTION_SCOPE_UNAVAILABLE"
            )
            note = (
                "Saved Decisions were unavailable."
                if decisions is None
                else "Decisions have no recorded account, transaction currency or classification. "
                "Clear execution-only filters to read the Decision cohort."
            )
            distribution, no_action_count, no_action_review = (
                _unavailable_metric(
                    name,
                    (),
                    base_exclusions={},
                    reason=reason,
                    note=note,
                    availability=BehaviorMetricAvailability.UNAVAILABLE,
                )
                for name in (
                    "scenario_action_distribution",
                    "no_action_count",
                    "no_action_review_completion",
                )
            )
            scenario_metrics: tuple[BehaviorMetric, ...] = (distribution,)
        else:
            before_start = (
                tuple(item for item in cohort_decisions if item.decided_at < selected_cohort.start)
                if selected_cohort.start is not None else ()
            )
            scenario_metrics = _scenario_metrics(
                selected_decisions,
                selected_cycles,
                decision_links=decision_links,
                before_start=before_start,
            )
            no_action_count, no_action_review, no_action_sources = _no_action_metrics(
                selected_decisions,
                visible_decisions,
                selected_cycles,
                decision_links=decision_links,
                before_start=before_start,
                end=selected_cohort.end,
            )
        native_currencies = _unique_sorted(
            item.currency for item in selected_cycles if item.currency is not None
        )
        unsupported_metrics = _unsupported_metrics(
            closed_active,
            base_exclusions=closed_excluded,
            native_currencies=native_currencies,
        )

        return BehaviorSummary(
            closed_active_trade_cycles=_with_cycle_reasons(closed_metric, closed_excluded),
            wins=_with_cycle_reasons(wins_metric, pnl_exclusions),
            losses=_with_cycle_reasons(losses_metric, pnl_exclusions),
            flat=_with_cycle_reasons(flat_metric, pnl_exclusions),
            win_rate=_with_cycle_reasons(win_rate_metric, pnl_exclusions),
            avg_win=avg_win,
            avg_loss=avg_loss,
            payoff_ratio=payoff,
            avg_win_return=_with_cycle_reasons(avg_win_return, win_return_exclusions),
            avg_loss_return=_with_cycle_reasons(avg_loss_return, loss_return_exclusions),
            return_payoff_ratio=_with_cycle_reasons(return_payoff, return_exclusions),
            average_holding_duration=_with_cycle_reasons(average_metric, duration_exclusions),
            median_holding_duration=_with_cycle_reasons(median_metric, duration_exclusions),
            turnover=unsupported_metrics["turnover"],
            plan_coverage=plan_metric,
            pre_fill_decision_coverage=decision_metric,
            recorded_pre_fill_decision_coverage=recorded_decision_metric,
            pre_fill_invalidation_proxy=invalidation_metric,
            invalidation_adherence=unsupported_metrics["invalidation_adherence"],
            same_day_reentry=reentry_metric,
            entry_attempt_count=entry_attempt_metric,
            same_entry_logic_attempt_count=unsupported_metrics[
                "same_entry_logic_attempt_count"
            ],
            third_attempt_without_new_plan=third_metric,
            add_confirmation_risk_control=unsupported_metrics[
                "add_confirmation_risk_control"
            ],
            planned_holding_period_mismatch=unsupported_metrics[
                "planned_holding_period_mismatch"
            ],
            scenario_action_distribution=scenario_metrics,
            no_action_count=no_action_count,
            no_action_review_completion=no_action_review,
            no_action_review_sources=no_action_sources,
            cohort=selected_cohort,
            cohort_cycle_ids=tuple(item.cycle_id for item in selected_cycles),
            cohort_excluded_cycle_ids=tuple(sorted(cohort_excluded)),
            cohort_exclusion_reasons=_unique_sorted(cohort_excluded.values()),
            native_currencies=native_currencies,
            return_basis=BEHAVIOR_RETURN_BASIS,
            algorithm_version=self.algorithm_version,
        )

    summarize = calculate


__all__ = ["BehaviorSummaryCalculator"]
