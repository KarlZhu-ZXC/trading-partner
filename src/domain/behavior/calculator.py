"""Deterministic, no-score behavior analytics over durable domain records."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import replace
from datetime import datetime
from decimal import Decimal

from domain.behavior.enums import BehaviorMetricAvailability
from domain.behavior.models import (
    BEHAVIOR_RETURN_BASIS,
    BEHAVIOR_SUMMARY_ALGORITHM_VERSION,
    BehaviorCohort,
    BehaviorMetric,
    BehaviorScalar,
    BehaviorSummary,
    NoActionReviewSource,
    PlanCoverageReference,
    PreFillCycleSource,
    PreFillDecisionReference,
)
from domain.common.enums import DecisionType
from domain.common.values import parse_instrument_id
from domain.market.session import market_local_date
from domain.portfolio.enums import (
    ActivityAnnotationStatus,
    TradeCycleClassification,
    TradeCycleStatus,
)
from domain.portfolio.models import ActivityAnnotation, TradeCycle
from domain.research.memory_models import DecisionRecord
from domain.retro.models import TradeRetroFinding

_NO_DECISION_CODES = {"ACTION_RECORD_MISMATCH", "NO_PREFILL_DECISION", "MISSING_DECISION"}
_MISSING_INVALIDATION_CODES = {"MISSING_INVALIDATION", "NO_PRETRADE_INVALIDATION"}
_THIRD_ATTEMPT_CODES = {
    "THIRD_ATTEMPT_WITHOUT_NEW_PLAN",
    "THIRD_ATTEMPT_NO_NEW_PLAN",
    "REPEATED_ATTEMPT_WITHOUT_NEW_PLAN",
}


def _unique_sorted(values: Iterable[str]) -> tuple[str, ...]:
    return tuple(sorted(set(values)))


def _with_cycle_reasons(metric: BehaviorMetric, reasons: Mapping[str, str]) -> BehaviorMetric:
    return replace(metric, excluded_cycle_reasons=tuple(
        (cycle_id, reasons[cycle_id]) for cycle_id in metric.excluded_cycle_ids
    ))


def _with_decision_exclusions(
    metric: BehaviorMetric, reasons: Mapping[str, str],
) -> BehaviorMetric:
    return replace(
        metric,
        excluded_count=len(reasons),
        exclusion_reasons=_unique_sorted(reasons.values()),
        excluded_decision_ids=tuple(sorted(reasons)),
        excluded_decision_reasons=tuple(sorted(reasons.items())),
    )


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


def _safe_ratio(numerator: int | Decimal, denominator: int) -> Decimal | None:
    if denominator == 0:
        return None
    value = Decimal(numerator) / Decimal(denominator)
    return value if value.is_finite() else None


def _median(values: list[int]) -> Decimal | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return Decimal(ordered[middle])
    return (Decimal(ordered[middle - 1]) + Decimal(ordered[middle])) / Decimal(2)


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

        selected_cohort = self._cohort(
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
        decision_links = self._normalize_decision_links(cycle_decision_links)
        plan_links = self._normalize_plan_links(cycle_plan_links)
        annotation_decision_links, annotation_plans = self._annotation_links(
            ordered_cycles,
            activity_annotations,
            as_of=selected_cohort.end,
        )
        if decision_links is None:
            decision_links = annotation_decision_links
        if plan_links is None:
            plan_links = self._normalize_plan_links({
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
            item for item in visible_decisions if self._decision_in_cohort(item, selected_cohort)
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
        selected_cycles, cohort_excluded = self._select_cycles(
            ordered_cycles,
            visible_by_id,
            selected_cohort,
            decision_links=decision_links if decisions is not None else None,
        )
        closed_active, closed_excluded = self._closed_active_cycles(
            ordered_cycles,
            selected_cycles,
            cohort_excluded,
        )
        closed_ids = tuple(item.cycle_id for item in closed_active)
        base_excluded = tuple(sorted(closed_excluded))
        base_reasons = _unique_sorted(closed_excluded.values())

        closed_metric = self._count_metric(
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
                "CYCLE_COST_BASIS_REBASED" if item.basis_checkpoint_ids else "NET_PNL_UNAVAILABLE"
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

        wins_metric = self._count_metric(
            "wins",
            numerator=len(wins),
            denominator=len(pnl_cycles),
            positive_cycle_ids=win_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        losses_metric = self._count_metric(
            "losses",
            numerator=len(losses),
            denominator=len(pnl_cycles),
            positive_cycle_ids=loss_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        flat_metric = self._count_metric(
            "flat",
            numerator=len(flat),
            denominator=len(pnl_cycles),
            positive_cycle_ids=flat_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )
        win_rate_metric = self._rate_metric(
            "win_rate",
            numerator=len(wins),
            denominator=len(pnl_cycles),
            positive_cycle_ids=win_ids,
            eligible_cycle_ids=pnl_ids,
            excluded_cycle_ids=pnl_excluded,
            exclusion_reasons=pnl_reasons,
        )

        avg_win = self._money_average_metric(
            "avg_win",
            wins,
            pnl_exclusions | dict.fromkeys((*loss_ids, *flat_ids), "NOT_WIN"),
            opposite_reason="NOT_WIN",
        )
        avg_loss = self._money_average_metric(
            "avg_loss",
            losses,
            pnl_exclusions | dict.fromkeys((*win_ids, *flat_ids), "NOT_LOSS"),
            opposite_reason="NOT_LOSS",
        )
        payoff = self._payoff_metric(wins, losses, pnl_exclusions)
        return_cycles, return_exclusions = self._return_eligible_cycles(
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
        avg_win_return = self._return_average_metric(
            "avg_win_return",
            return_wins,
            excluded_cycle_ids=tuple(sorted(win_return_exclusions)),
            exclusion_reasons=self._reason_union(return_reasons_with_flat, ("NOT_WIN",)),
        )
        avg_loss_return = self._return_average_metric(
            "avg_loss_return",
            return_losses,
            excluded_cycle_ids=tuple(sorted(loss_return_exclusions)),
            exclusion_reasons=self._reason_union(return_reasons_with_flat, ("NOT_LOSS",)),
        )
        return_payoff = self._return_payoff_metric(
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
        median_metric = self._scalar_metric(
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
        average_metric = self._scalar_metric(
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
        entry_attempt_metric = self._entry_attempt_metric(
            active_cycles,
        )

        plan_metric = self._coverage_metric(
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
        decision_metric = self._coverage_metric(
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
        recorded_decision_metric = self._coverage_metric(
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
        invalidation_metric = self._coverage_metric(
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
        reentry_metric = self._same_day_reentry_metric(
            ordered_cycles,
            closed_active,
            base_exclusions=closed_excluded,
        )
        third_metric = self._third_attempt_metric(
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
                self._unavailable_metric(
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
            scenario_metrics = self._scenario_metrics(
                selected_decisions,
                selected_cycles,
                decision_links=decision_links,
                before_start=before_start,
            )
            no_action_count, no_action_review, no_action_sources = self._no_action_metrics(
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
        unsupported_metrics = self._unsupported_metrics(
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

    @staticmethod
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

    @staticmethod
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

    @classmethod
    def _select_cycles(
        cls,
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
                linked = cls._linked_decisions(cycle, decisions, decision_links)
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

    @staticmethod
    def _normalize_decision_links(
        links: Mapping[str, tuple[str, ...]] | None,
    ) -> dict[str, tuple[str, ...]] | None:
        if links is None:
            return None
        return {
            cycle_id: tuple(sorted(set(decision_ids)))
            for cycle_id, decision_ids in links.items()
        }

    @staticmethod
    def _normalize_plan_links(
        links: Mapping[str, tuple[tuple[str, int], ...]] | None,
    ) -> dict[str, tuple[tuple[str, int], ...]] | None:
        if links is None:
            return None
        return {
            cycle_id: tuple(sorted(set(plan_refs)))
            for cycle_id, plan_refs in links.items()
        }

    @staticmethod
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

    @staticmethod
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

    @classmethod
    def _closed_active_cycles(
        cls,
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

    @staticmethod
    def _reason_union(*values: Iterable[str]) -> tuple[str, ...]:
        return _unique_sorted(code for group in values for code in group)

    @classmethod
    def _finding_codes(
        cls,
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

    @classmethod
    def _count_metric(
        cls,
        name: str,
        *,
        numerator: int,
        denominator: int,
        positive_cycle_ids: tuple[str, ...],
        eligible_cycle_ids: tuple[str, ...],
        excluded_cycle_ids: tuple[str, ...],
        exclusion_reasons: tuple[str, ...],
    ) -> BehaviorMetric:
        return BehaviorMetric(
            name=name,
            numerator=numerator,
            denominator=denominator,
            value=numerator,
            excluded_count=len(excluded_cycle_ids),
            exclusion_reasons=exclusion_reasons,
            cycle_ids=_unique_sorted(positive_cycle_ids),
            eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
            excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
        )

    @classmethod
    def _rate_metric(
        cls,
        name: str,
        *,
        numerator: int,
        denominator: int,
        positive_cycle_ids: tuple[str, ...],
        eligible_cycle_ids: tuple[str, ...],
        excluded_cycle_ids: tuple[str, ...],
        exclusion_reasons: tuple[str, ...],
    ) -> BehaviorMetric:
        return BehaviorMetric(
            name=name,
            numerator=numerator,
            denominator=denominator,
            value=_safe_ratio(numerator, denominator),
            excluded_count=len(excluded_cycle_ids),
            exclusion_reasons=exclusion_reasons,
            cycle_ids=_unique_sorted(positive_cycle_ids),
            eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
            excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
        )

    @classmethod
    def _scalar_metric(
        cls,
        name: str,
        *,
        numerator: BehaviorScalar,
        denominator: int,
        value: BehaviorScalar,
        positive_cycle_ids: tuple[str, ...],
        eligible_cycle_ids: tuple[str, ...],
        excluded_cycle_ids: tuple[str, ...],
        exclusion_reasons: tuple[str, ...],
        native_currencies: tuple[str, ...] = (),
        note: str | None = None,
    ) -> BehaviorMetric:
        return BehaviorMetric(
            name=name,
            numerator=numerator,
            denominator=denominator,
            value=value,
            excluded_count=len(excluded_cycle_ids),
            exclusion_reasons=exclusion_reasons,
            cycle_ids=_unique_sorted(positive_cycle_ids),
            eligible_cycle_ids=_unique_sorted(eligible_cycle_ids),
            excluded_cycle_ids=_unique_sorted(excluded_cycle_ids),
            native_currencies=native_currencies,
            note=note,
        )

    @classmethod
    def _entry_attempt_metric(
        cls,
        cycles: tuple[TradeCycle, ...],
    ) -> BehaviorMetric:
        attempts = sum(
            (item.opening_count + item.add_count for item in cycles),
            0,
        )
        denominator = len(cycles)
        value = (
            Decimal(attempts) / Decimal(denominator)
            if denominator
            else None
        )
        return cls._scalar_metric(
            "entry_attempt_count",
            numerator=attempts,
            denominator=denominator,
            value=value,
            positive_cycle_ids=tuple(item.cycle_id for item in cycles),
            eligible_cycle_ids=tuple(item.cycle_id for item in cycles),
            excluded_cycle_ids=(),
            exclusion_reasons=(),
            note=(
                "Observed opening_count + add_count; no same-entry-logic identity "
                "is inferred."
            ),
        )

    @classmethod
    def _unsupported_metrics(
        cls,
        cycles: tuple[TradeCycle, ...],
        *,
        base_exclusions: Mapping[str, str],
        native_currencies: tuple[str, ...],
    ) -> dict[str, BehaviorMetric]:
        specs = {
            "turnover": (
                "TURNOVER_NOT_SUPPORTED_NO_TRADE_NOTIONAL_FACT",
                "TradeCycle retains activity IDs and counts, not traded notional; "
                "turnover is unavailable.",
            ),
            "invalidation_adherence": (
                "INVALIDATION_ADHERENCE_NOT_SUPPORTED_NO_EXIT_REASON_FACT",
                "Existing facts do not identify whether an exit was caused by an "
                "invalidation condition.",
            ),
            "same_entry_logic_attempt_count": (
                "ENTRY_LOGIC_NOT_SUPPORTED_NO_LOGIC_ID",
                "TradeCycle add counts are observable, but no exact entry-logic "
                "identity is stored.",
            ),
            "add_confirmation_risk_control": (
                "ADD_RISK_CONTROL_NOT_SUPPORTED_NO_COMBINED_RISK_FACT",
                "Decision and Cycle facts do not prove a new ADD confirmation or "
                "unchanged combined risk.",
            ),
            "planned_holding_period_mismatch": (
                "PLAN_HORIZON_NOT_SUPPORTED_NO_PLAN_HORIZON_FACT",
                "Current exact inputs do not include a versioned planned holding "
                "horizon to compare.",
            ),
        }
        return {
            name: cls._unavailable_metric(
                name,
                cycles,
                base_exclusions=base_exclusions,
                reason=reason,
                native_currencies=native_currencies,
                note=note,
            )
            for name, (reason, note) in specs.items()
        }

    @classmethod
    def _money_average_metric(
        cls,
        name: str,
        cycles: tuple[TradeCycle, ...],
        exclusions: dict[str, str],
        *,
        opposite_reason: str,
    ) -> BehaviorMetric:
        valid_cycles = tuple(item for item in cycles if item.currency is not None)
        ids = tuple(item.cycle_id for item in valid_cycles)
        currencies = _unique_sorted(
            item.currency for item in valid_cycles if item.currency is not None
        )
        exclusions.update({
            item.cycle_id: "NATIVE_CURRENCY_UNAVAILABLE"
            for item in cycles if item.currency is None
        })
        reasons = _unique_sorted((*exclusions.values(), opposite_reason))
        total: Decimal | None = None
        value: Decimal | None = None
        note: str | None = None
        denominator = len(valid_cycles)
        if len(currencies) == 1:
            values = [
                item.net_realized_pnl for item in valid_cycles if item.net_realized_pnl is not None
            ]
            total = sum(values, Decimal(0))
            denominator = len(values)
            value = total / Decimal(denominator) if denominator else None
        else:
            if currencies:
                reasons = _unique_sorted((*reasons, "MULTIPLE_NATIVE_CURRENCIES"))
            note = "Native-currency values are not converted or summed across currencies."
        metric = cls._scalar_metric(
            name,
            numerator=total,
            denominator=denominator,
            value=value,
            positive_cycle_ids=ids,
            eligible_cycle_ids=ids,
            excluded_cycle_ids=tuple(sorted(exclusions)),
            exclusion_reasons=reasons,
            native_currencies=currencies,
            note=note,
        )
        return _with_cycle_reasons(metric, exclusions)

    @staticmethod
    def _cycle_return(cycle: TradeCycle) -> Decimal:
        assert cycle.net_realized_pnl is not None
        assert cycle.maximum_deployed_capital is not None
        return cycle.net_realized_pnl / cycle.maximum_deployed_capital

    @classmethod
    def _return_eligible_cycles(
        cls,
        cycles: tuple[TradeCycle, ...],
        base_exclusions: Mapping[str, str],
    ) -> tuple[tuple[TradeCycle, ...], dict[str, str]]:
        eligible: list[TradeCycle] = []
        excluded = dict(base_exclusions)
        for cycle in cycles:
            if cycle.net_realized_pnl is None or not cycle.net_realized_pnl.is_finite():
                excluded.setdefault(cycle.cycle_id, "NET_PNL_UNAVAILABLE")
                continue
            capital = cycle.maximum_deployed_capital
            if capital is None or not capital.is_finite() or capital <= 0:
                excluded[cycle.cycle_id] = "MAXIMUM_DEPLOYED_CAPITAL_UNAVAILABLE"
                continue
            if cycle.currency is None or not cycle.currency.strip():
                excluded[cycle.cycle_id] = "NATIVE_CURRENCY_UNAVAILABLE"
                continue
            try:
                value = cls._cycle_return(cycle)
            except (ArithmeticError, ValueError):
                excluded[cycle.cycle_id] = "CYCLE_RETURN_UNAVAILABLE"
                continue
            if not value.is_finite():
                excluded[cycle.cycle_id] = "CYCLE_RETURN_UNAVAILABLE"
                continue
            eligible.append(cycle)
        return tuple(eligible), excluded

    @classmethod
    def _return_average_metric(
        cls,
        name: str,
        cycles: tuple[TradeCycle, ...],
        *,
        excluded_cycle_ids: tuple[str, ...],
        exclusion_reasons: tuple[str, ...],
    ) -> BehaviorMetric:
        values = tuple(cls._cycle_return(item) for item in cycles)
        total = sum(values, Decimal(0))
        denominator = len(values)
        value = (
            total / Decimal(denominator)
            if denominator
            else None
        )
        return cls._scalar_metric(
            name,
            numerator=total,
            denominator=denominator,
            value=value,
            positive_cycle_ids=tuple(item.cycle_id for item in cycles),
            eligible_cycle_ids=tuple(item.cycle_id for item in cycles),
            excluded_cycle_ids=excluded_cycle_ids,
            exclusion_reasons=exclusion_reasons,
            native_currencies=_unique_sorted(
                item.currency for item in cycles if item.currency is not None
            ),
            note=(
                "Equal-weight average of per-cycle net P/L divided by maximum "
                "deployed capital; value is a fraction (0.2 = 20%)."
            ),
        )

    @classmethod
    def _return_payoff_metric(
        cls,
        wins: tuple[TradeCycle, ...],
        losses: tuple[TradeCycle, ...],
        *,
        excluded_cycle_ids: tuple[str, ...],
        exclusion_reasons: tuple[str, ...],
    ) -> BehaviorMetric:
        win_values = tuple(cls._cycle_return(item) for item in wins)
        loss_values = tuple(cls._cycle_return(item) for item in losses)
        win_total = sum(win_values, Decimal(0))
        loss_total = sum((abs(item) for item in loss_values), Decimal(0))
        win_count = len(win_values)
        loss_count = len(loss_values)
        average_win = win_total / Decimal(win_count) if win_count else Decimal(0)
        average_loss = loss_total / Decimal(loss_count) if loss_count else Decimal(0)
        value = average_win / average_loss if win_count and loss_count and average_loss else None
        return cls._scalar_metric(
            "return_payoff_ratio",
            numerator=win_total,
            denominator=loss_count,
            value=value,
            positive_cycle_ids=tuple(item.cycle_id for item in wins),
            eligible_cycle_ids=tuple(item.cycle_id for item in (*wins, *losses)),
            excluded_cycle_ids=excluded_cycle_ids,
            exclusion_reasons=exclusion_reasons,
            native_currencies=_unique_sorted(
                item.currency
                for item in (*wins, *losses)
                if item.currency is not None
            ),
            note=(
                "Dimensionless ratio of equal-weight average winning-cycle return "
                "to absolute average losing-cycle return."
            ),
        )

    @classmethod
    def _payoff_metric(
        cls,
        wins: tuple[TradeCycle, ...],
        losses: tuple[TradeCycle, ...],
        pnl_exclusions: dict[str, str],
    ) -> BehaviorMetric:
        all_cycles = (*wins, *losses)
        valid_cycles = tuple(item for item in all_cycles if item.currency is not None)
        missing_currency = tuple(item.cycle_id for item in all_cycles if item.currency is None)
        currencies = _unique_sorted(
            item.currency for item in valid_cycles if item.currency is not None
        )
        ids = tuple(item.cycle_id for item in valid_cycles)
        pnl_reasons = _unique_sorted(pnl_exclusions.values())
        reasons = cls._reason_union(pnl_reasons, ("FLAT_OR_NON_PAYOFF",))
        valid_wins = tuple(item for item in wins if item.currency is not None)
        valid_losses = tuple(item for item in losses if item.currency is not None)
        has_both_sides = bool(valid_wins) and bool(valid_losses)
        if len(currencies) != 1 or missing_currency:
            exclusions = pnl_exclusions | dict.fromkeys(
                missing_currency, "NATIVE_CURRENCY_UNAVAILABLE",
            )
            metric = cls._scalar_metric(
                "payoff_ratio",
                numerator=None,
                denominator=len(valid_losses),
                value=None,
                positive_cycle_ids=tuple(item.cycle_id for item in valid_wins),
                eligible_cycle_ids=ids,
                excluded_cycle_ids=tuple(sorted(exclusions)),
                exclusion_reasons=cls._reason_union(
                    reasons,
                    ("NATIVE_CURRENCY_UNAVAILABLE",) if missing_currency else (),
                    ("MULTIPLE_NATIVE_CURRENCIES",) if len(currencies) > 1 else (),
                ),
                native_currencies=currencies,
                note="Payoff ratio is undefined without a single native currency and both sides.",
            )
            return _with_cycle_reasons(metric, exclusions)
        gross_wins = sum(
            (item.net_realized_pnl or Decimal(0) for item in valid_wins),
            Decimal(0),
        )
        gross_losses = sum(
            (abs(item.net_realized_pnl or Decimal(0)) for item in valid_losses),
            Decimal(0),
        )
        average_win = gross_wins / Decimal(len(valid_wins)) if valid_wins else Decimal(0)
        average_loss = gross_losses / Decimal(len(valid_losses)) if valid_losses else Decimal(0)
        value = average_win / average_loss if has_both_sides and average_loss != 0 else None
        metric = cls._scalar_metric(
            "payoff_ratio",
            numerator=gross_wins,
            denominator=len(valid_losses),
            value=value,
            positive_cycle_ids=tuple(item.cycle_id for item in wins),
            eligible_cycle_ids=ids,
            excluded_cycle_ids=tuple(sorted(pnl_exclusions)),
            exclusion_reasons=pnl_reasons,
            native_currencies=currencies,
            note=(
                "Payoff ratio is average winning-cycle P/L divided by absolute "
                "average losing-cycle P/L."
            ),
        )
        return _with_cycle_reasons(metric, pnl_exclusions)

    @classmethod
    def _coverage_metric(
        cls,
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
            return cls._unavailable_metric(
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
            reported = linked = cls._linked_decisions(cycle, decisions, decision_links)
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
            codes = cls._finding_codes(cycle, findings)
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

    @classmethod
    def _unavailable_metric(
        cls,
        name: str,
        cycles: tuple[TradeCycle, ...],
        *,
        base_exclusions: Mapping[str, str],
        reason: str,
        native_currencies: tuple[str, ...] = (),
        note: str,
        availability: BehaviorMetricAvailability = BehaviorMetricAvailability.NOT_SUPPORTED,
    ) -> BehaviorMetric:
        exclusions = dict(base_exclusions) | dict.fromkeys(
            (item.cycle_id for item in cycles), reason,
        )
        metric = BehaviorMetric(
            name=name,
            numerator=None,
            denominator=None,
            value=None,
            excluded_count=len(exclusions),
            exclusion_reasons=(reason,),
            excluded_cycle_ids=tuple(sorted(exclusions)),
            native_currencies=native_currencies,
            note=note,
            availability=availability,
            unavailable_reason=reason,
        )
        return _with_cycle_reasons(metric, exclusions)

    @classmethod
    def _same_day_reentry_metric(
        cls,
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
        metric = cls._rate_metric(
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

    @classmethod
    def _third_attempt_metric(
        cls,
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
            return cls._unavailable_metric(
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
            codes = cls._finding_codes(cycle, findings)
            linked = cls._linked_decisions(cycle, decisions, decision_links)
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
        metric = cls._rate_metric(
            "third_attempt_without_new_plan",
            numerator=len(positives),
            denominator=len(candidates),
            positive_cycle_ids=tuple(positives),
            eligible_cycle_ids=tuple(item.cycle_id for item in candidates),
            excluded_cycle_ids=tuple(sorted(exclusions)),
            exclusion_reasons=_unique_sorted(exclusions.values()),
        )
        return _with_cycle_reasons(metric, exclusions)

    @classmethod
    def _scenario_metrics(
        cls,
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
        union_cycle_ids = cls._cycle_ids_for_decisions(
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
                    cycle_ids=cls._cycle_ids_for_decisions(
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

    @classmethod
    def _cycle_ids_for_decisions(
        cls,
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

    @classmethod
    def _no_action_metrics(
        cls,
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
        cycle_ids = cls._cycle_ids_for_decisions(no_actions, cycles, decision_links)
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
            cycle_ids=cls._cycle_ids_for_decisions(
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


__all__ = ["BehaviorSummaryCalculator"]
