"""Closed application DTOs for read-only Phase 4D behavior analytics."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from application.dto.market import DecimalWire
from domain.behavior.enums import BehaviorMetricAvailability
from domain.behavior.models import (
    BEHAVIOR_RETURN_BASIS,
    BehaviorCohort,
    BehaviorMetric,
    BehaviorSummary,
)
from domain.common.enums import VendorId
from domain.portfolio.enums import TradeCycleClassification
from domain.research.models import DecisionRecord


class _DTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)


class BehaviorCohortDTO(_DTO):
    subject_ids: tuple[str, ...] = ()
    providers: tuple[VendorId, ...] = ()
    account_refs: tuple[str, ...] = ()
    strategy_code: str | None = None
    strategy_version: str | None = None
    horizon: str | None = None
    instrument_ids: tuple[str, ...] = ()
    currency: str | None = None
    classifications: tuple[TradeCycleClassification, ...] = ()
    start: datetime | None = None
    end: datetime | None = None

    @classmethod
    def from_domain(cls, value: BehaviorCohort) -> BehaviorCohortDTO:
        return cls.model_validate(value)


BehaviorScalarWire = DecimalWire | int | None


class PreFillDecisionReferenceDTO(_DTO):
    decision_id: str
    subject_id: str
    decided_at: AwareDatetime
    recorded_at: AwareDatetime
    contributes: bool


class PreFillCycleSourceDTO(_DTO):
    opening_fill_at: AwareDatetime | None
    decisions: tuple[PreFillDecisionReferenceDTO, ...]
    review_flags: tuple[str, ...]


class PlanCoverageReferenceDTO(_DTO):
    plan_id: str
    plan_version: int
    activity_id: str | None = None
    annotation_version: int | None = None
    subject_id: str | None = None
    decision_id: str | None = None
    recorded_at: AwareDatetime | None = None


class BehaviorMetricDTO(_DTO):
    name: str
    numerator: BehaviorScalarWire
    denominator: int | None
    value: BehaviorScalarWire
    excluded_count: int
    exclusion_reasons: tuple[str, ...]
    cycle_ids: tuple[str, ...] = ()
    eligible_cycle_ids: tuple[str, ...] = ()
    excluded_cycle_ids: tuple[str, ...] = ()
    excluded_cycles_by_reason: dict[str, tuple[str, ...]] = Field(default_factory=dict)
    decision_ids: tuple[str, ...] = ()
    eligible_decision_ids: tuple[str, ...] = ()
    excluded_decision_ids: tuple[str, ...] = ()
    excluded_decisions_by_reason: dict[str, tuple[str, ...]] = Field(default_factory=dict)
    native_currencies: tuple[str, ...] = ()
    note: str | None = None
    availability: BehaviorMetricAvailability = BehaviorMetricAvailability.AVAILABLE
    unavailable_reason: str | None = None
    pre_fill_evidence: dict[str, PreFillCycleSourceDTO] | None = None
    plan_coverage_evidence: dict[str, tuple[PlanCoverageReferenceDTO, ...]] | None = None

    @classmethod
    def from_domain(cls, value: BehaviorMetric) -> BehaviorMetricDTO:
        grouped: dict[str, list[str]] = {}
        for cycle_id, reason in value.excluded_cycle_reasons:
            grouped.setdefault(reason, []).append(cycle_id)
        decisions_by_reason: dict[str, list[str]] = {}
        for decision_id, reason in value.excluded_decision_reasons:
            decisions_by_reason.setdefault(reason, []).append(decision_id)
        return cls.model_validate(value).model_copy(update={
            "excluded_cycles_by_reason": {reason: tuple(ids) for reason, ids in grouped.items()},
            "excluded_decisions_by_reason": {
                reason: tuple(ids) for reason, ids in decisions_by_reason.items()
            },
            "pre_fill_evidence": (
                {source.cycle_id: PreFillCycleSourceDTO.model_validate(source)
                 for source in value.pre_fill_sources}
                if value.pre_fill_sources is not None else None
            ),
            "plan_coverage_evidence": (
                {cycle_id: tuple(PlanCoverageReferenceDTO.model_validate(item) for item in sources)
                 for cycle_id, sources in value.plan_sources}
                if value.plan_sources is not None else None
            ),
        })


class NoActionReviewSourceDTO(_DTO):
    decision_id: str
    subject_id: str
    review_due_at: AwareDatetime
    follow_up_decision_id: str
    follow_up_decided_at: AwareDatetime
    follow_up_recorded_at: AwareDatetime


class BehaviorSummaryDTO(_DTO):
    closed_active_trade_cycles: BehaviorMetricDTO
    wins: BehaviorMetricDTO
    losses: BehaviorMetricDTO
    flat: BehaviorMetricDTO
    win_rate: BehaviorMetricDTO
    avg_win: BehaviorMetricDTO
    avg_loss: BehaviorMetricDTO
    payoff_ratio: BehaviorMetricDTO
    avg_win_return: BehaviorMetricDTO
    avg_loss_return: BehaviorMetricDTO
    return_payoff_ratio: BehaviorMetricDTO
    average_holding_duration: BehaviorMetricDTO
    median_holding_duration: BehaviorMetricDTO
    turnover: BehaviorMetricDTO
    plan_coverage: BehaviorMetricDTO
    pre_fill_decision_coverage: BehaviorMetricDTO
    recorded_pre_fill_decision_coverage: BehaviorMetricDTO | None = None
    decision_subject_ids: dict[str, str] = Field(default_factory=dict)
    pre_fill_invalidation_proxy: BehaviorMetricDTO
    invalidation_adherence: BehaviorMetricDTO
    same_day_reentry: BehaviorMetricDTO
    entry_attempt_count: BehaviorMetricDTO
    same_entry_logic_attempt_count: BehaviorMetricDTO
    third_attempt_without_new_plan: BehaviorMetricDTO
    add_confirmation_risk_control: BehaviorMetricDTO
    planned_holding_period_mismatch: BehaviorMetricDTO
    scenario_action_distribution: tuple[BehaviorMetricDTO, ...] = Field(default=())
    no_action_count: BehaviorMetricDTO
    no_action_review_completion: BehaviorMetricDTO
    no_action_review_sources: dict[str, NoActionReviewSourceDTO] = Field(default_factory=dict)
    cohort: BehaviorCohortDTO
    cohort_cycle_ids: tuple[str, ...] = ()
    cohort_excluded_cycle_ids: tuple[str, ...] = ()
    cohort_exclusion_reasons: tuple[str, ...] = ()
    native_currencies: tuple[str, ...] = ()
    return_basis: str = BEHAVIOR_RETURN_BASIS
    algorithm_version: str
    execution_effect: bool = False

    @classmethod
    def from_domain(
        cls, value: BehaviorSummary, *, decisions: tuple[DecisionRecord, ...] = (),
        providers: tuple[VendorId, ...] = (), account_refs: tuple[str, ...] = (),
    ) -> BehaviorSummaryDTO:
        referenced = {
            decision_id
            for metric in value.metric_items
            for decision_id in (
                *metric.decision_ids,
                *metric.eligible_decision_ids,
                *metric.excluded_decision_ids,
            )
        }
        return cls(
            decision_subject_ids={
                item.decision_id: item.subject_id
                for item in decisions
                if item.decision_id in referenced
            },
            recorded_pre_fill_decision_coverage=BehaviorMetricDTO.from_domain(
                value.recorded_pre_fill_decision_coverage
            ),
            closed_active_trade_cycles=BehaviorMetricDTO.from_domain(
                value.closed_active_trade_cycles
            ),
            wins=BehaviorMetricDTO.from_domain(value.wins),
            losses=BehaviorMetricDTO.from_domain(value.losses),
            flat=BehaviorMetricDTO.from_domain(value.flat),
            win_rate=BehaviorMetricDTO.from_domain(value.win_rate),
            avg_win=BehaviorMetricDTO.from_domain(value.avg_win),
            avg_loss=BehaviorMetricDTO.from_domain(value.avg_loss),
            payoff_ratio=BehaviorMetricDTO.from_domain(value.payoff_ratio),
            avg_win_return=BehaviorMetricDTO.from_domain(value.avg_win_return),
            avg_loss_return=BehaviorMetricDTO.from_domain(value.avg_loss_return),
            return_payoff_ratio=BehaviorMetricDTO.from_domain(value.return_payoff_ratio),
            average_holding_duration=BehaviorMetricDTO.from_domain(value.average_holding_duration),
            median_holding_duration=BehaviorMetricDTO.from_domain(value.median_holding_duration),
            turnover=BehaviorMetricDTO.from_domain(value.turnover),
            plan_coverage=BehaviorMetricDTO.from_domain(value.plan_coverage),
            pre_fill_decision_coverage=BehaviorMetricDTO.from_domain(
                value.pre_fill_decision_coverage
            ),
            pre_fill_invalidation_proxy=BehaviorMetricDTO.from_domain(
                value.pre_fill_invalidation_proxy
            ),
            invalidation_adherence=BehaviorMetricDTO.from_domain(value.invalidation_adherence),
            same_day_reentry=BehaviorMetricDTO.from_domain(value.same_day_reentry),
            entry_attempt_count=BehaviorMetricDTO.from_domain(value.entry_attempt_count),
            same_entry_logic_attempt_count=BehaviorMetricDTO.from_domain(
                value.same_entry_logic_attempt_count
            ),
            third_attempt_without_new_plan=BehaviorMetricDTO.from_domain(
                value.third_attempt_without_new_plan
            ),
            add_confirmation_risk_control=BehaviorMetricDTO.from_domain(
                value.add_confirmation_risk_control
            ),
            planned_holding_period_mismatch=BehaviorMetricDTO.from_domain(
                value.planned_holding_period_mismatch
            ),
            scenario_action_distribution=tuple(
                BehaviorMetricDTO.from_domain(item) for item in value.scenario_action_distribution
            ),
            no_action_count=BehaviorMetricDTO.from_domain(value.no_action_count),
            no_action_review_completion=BehaviorMetricDTO.from_domain(
                value.no_action_review_completion
            ),
            no_action_review_sources={
                source.decision_id: NoActionReviewSourceDTO.model_validate(source)
                for source in value.no_action_review_sources
            },
            cohort=BehaviorCohortDTO.from_domain(value.cohort).model_copy(update={
                "providers": providers, "account_refs": account_refs,
            }),
            cohort_cycle_ids=value.cohort_cycle_ids,
            cohort_excluded_cycle_ids=value.cohort_excluded_cycle_ids,
            cohort_exclusion_reasons=value.cohort_exclusion_reasons,
            native_currencies=value.native_currencies,
            return_basis=value.return_basis,
            algorithm_version=value.algorithm_version,
            execution_effect=value.execution_effect,
        )

    @property
    def metric_items(self) -> tuple[BehaviorMetricDTO, ...]:
        return (
            self.closed_active_trade_cycles,
            self.wins,
            self.losses,
            self.flat,
            self.win_rate,
            self.avg_win,
            self.avg_loss,
            self.payoff_ratio,
            self.avg_win_return,
            self.avg_loss_return,
            self.return_payoff_ratio,
            self.average_holding_duration,
            self.median_holding_duration,
            self.turnover,
            self.plan_coverage,
            self.pre_fill_decision_coverage,
            *(
                (self.recorded_pre_fill_decision_coverage,)
                if self.recorded_pre_fill_decision_coverage
                else ()
            ),
            self.pre_fill_invalidation_proxy,
            self.invalidation_adherence,
            self.same_day_reentry,
            self.entry_attempt_count,
            self.same_entry_logic_attempt_count,
            self.third_attempt_without_new_plan,
            self.add_confirmation_risk_control,
            self.planned_holding_period_mismatch,
            *self.scenario_action_distribution,
            self.no_action_count,
            self.no_action_review_completion,
        )

    @property
    def avg_holding_duration(self) -> BehaviorMetricDTO:
        return self.average_holding_duration

    @property
    def invalidation_exit_ratio(self) -> BehaviorMetricDTO:
        return self.invalidation_adherence

    @property
    def horizon_drift(self) -> BehaviorMetricDTO:
        return self.planned_holding_period_mismatch

    @property
    def unavailable_metrics(self) -> tuple[BehaviorMetricDTO, ...]:
        return tuple(
            item
            for item in self.metric_items
            if item.availability is not BehaviorMetricAvailability.AVAILABLE
        )


class BehaviorSummaryQueryInput(_DTO):
    case_id: str | None = Field(default=None, min_length=1, max_length=128)
    subject_ids: tuple[Annotated[str, Field(min_length=1, max_length=128)], ...] = Field(
        default=(), max_length=100
    )
    providers: tuple[VendorId, ...] = ()
    account_refs: tuple[str, ...] = ()
    instrument_ids: tuple[str, ...] = ()
    strategy_code: str | None = Field(default=None, min_length=1, max_length=128)
    strategy_version: str | None = Field(default=None, min_length=1, max_length=128)
    horizon: str | None = Field(default=None, min_length=1, max_length=128)
    currency: str | None = Field(default=None, min_length=1, max_length=32)
    classifications: tuple[TradeCycleClassification, ...] = ()
    start: AwareDatetime | None = None
    end: AwareDatetime | None = None

    @property
    def selected_subject_ids(self) -> tuple[str, ...]:
        return (self.case_id,) if self.case_id else self.subject_ids

    @model_validator(mode="after")
    def validate_window(self) -> BehaviorSummaryQueryInput:
        if self.case_id is not None and self.subject_ids:
            raise ValueError("Use one subject selector for a Behavior cohort")
        if len(set(self.subject_ids)) != len(self.subject_ids):
            raise ValueError("Subject identifiers must be unique")
        if self.start is not None and self.end is not None and self.start > self.end:
            raise ValueError("behavior summary start must be <= end")
        return self


__all__ = [
    "BehaviorCohortDTO",
    "BehaviorMetricDTO",
    "BehaviorScalarWire",
    "BehaviorSummaryDTO",
    "BehaviorSummaryQueryInput",
]
