"""Read-only investment process scope and source coverage, without write credentials."""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from application.dto.account_transactions import AccountCoverageDiagnosisDTO, AccountTransactionDTO
from application.dto.decision_replay import DecisionReplayTradePlanDTO
from application.dto.market import DecimalWire
from application.dto.trade_retro import RetroActionDeadline, RetroActionFollowUp
from domain.common.enums import VendorId


class _DTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)


class ProcessNoteAnchor(_DTO):
    kind: Literal["note"]
    note_revision_id: str = Field(min_length=1, max_length=128)


class ProcessActivityAnchor(_DTO):
    kind: Literal["activity"]
    provider: VendorId
    account_ref: str = Field(min_length=1, max_length=128)
    provider_transaction_id: str = Field(min_length=1, max_length=256)


class ProcessExecutionTimeInput(_DTO):
    anchor: ProcessActivityAnchor
    confirmation: Literal["read_broker_execution", "read_broker_execution_and_sip"]


class ProcessMarketQuoteRangeDTO(_DTO):
    source: Literal["alpaca_sip"] = "alpaca_sip"
    side: Literal["bid", "ask"]
    window_start: AwareDatetime
    window_end: AwareDatetime
    opening_quote_at: str
    updates: int = Field(ge=0)
    low: DecimalWire
    high: DecimalWire
    adverse_price_difference_low: DecimalWire
    adverse_price_difference_high: DecimalWire
    adverse_basis_points_low: DecimalWire
    adverse_basis_points_high: DecimalWire


class ProcessExecutionTimeDTO(_DTO):
    anchor: ProcessActivityAnchor
    source: Literal["schwab_order_detail"] = "schwab_order_detail"
    executed_at: AwareDatetime
    observed_at: AwareDatetime
    fractional_digits: int = Field(ge=0, le=6)
    matched_by: Literal["EXACT_TIMESTAMP", "SAME_SECOND"]
    execution_effect: Literal[False] = False
    market_quote_range: ProcessMarketQuoteRangeDTO | None = None
    market_quote_unavailable: bool = False


class FillCycleReceiptDTO(_DTO):
    receipt_id: str
    effective_start: AwareDatetime
    effective_end: AwareDatetime
    fetched_at: AwareDatetime


class FillCycleCoverageGapDTO(_DTO):
    start: AwareDatetime
    end: AwareDatetime


class FillCycleReviewDTO(_DTO):
    anchor: ProcessActivityAnchor
    transaction: AccountTransactionDTO
    read_at: AwareDatetime
    cycle_id: str | None = None
    cycle_status: str | None = None
    opened_at: AwareDatetime | None = None
    closed_at: AwareDatetime | None = None
    algorithm_version: str | None = None
    activity_ids: tuple[str, ...] = ()
    fills: tuple[AccountTransactionDTO, ...] = ()
    receipts: tuple[FillCycleReceiptDTO, ...] = ()
    basis_checkpoint_ids: tuple[str, ...] = ()
    coverage_gap: FillCycleCoverageGapDTO | None = None
    fee_coverage_gap: FillCycleCoverageGapDTO | None = None
    coverage_diagnosis: AccountCoverageDiagnosisDTO | None = None
    first_unresolved_security_activity: AccountTransactionDTO | None = Field(
        default=None, exclude_if=lambda row: row is None,
    )
    recorded_fees: DecimalWire | None = None
    gross_realized_pnl: DecimalWire | None = None
    net_realized_pnl: DecimalWire | None = None
    maximum_deployed_capital: DecimalWire | None = None
    cycle_return: DecimalWire | None = None
    warning_codes: tuple[str, ...] = ()
    execution_effect: Literal[False] = False


class ProcessDecisionAnchor(_DTO):
    kind: Literal["decision"]
    subject_id: str = Field(min_length=1, max_length=128)
    decision_id: str = Field(min_length=1, max_length=128)


ProcessAnchor = Annotated[
    ProcessNoteAnchor | ProcessActivityAnchor | ProcessDecisionAnchor, Field(discriminator="kind")
]


class InvestmentProcessInput(_DTO):
    anchor: ProcessAnchor


class ProcessActivityPlanInput(_DTO):
    anchor: ProcessActivityAnchor
    annotation_version: int = Field(ge=1)
    recorded_at: AwareDatetime
    subject_id: str = Field(min_length=1, max_length=128)
    plan_id: str = Field(min_length=1, max_length=128)
    plan_version: int = Field(ge=1)


class ProcessActivityPlanDTO(_DTO):
    scope: ProcessActivityPlanInput
    plan: DecisionReplayTradePlanDTO


class ProcessPlanHistoryInput(_DTO):
    anchor: ProcessDecisionAnchor
    plan_id: str = Field(min_length=1, max_length=128)
    bound_version: int = Field(ge=1)
    after_version: int = Field(ge=1)
    as_of: AwareDatetime | None = None


class ProcessPlanVersionDTO(_DTO):
    plan_id: str
    subject_id: str
    version: int
    status: str
    instrument_id: str
    confirmed_by: str
    created_at: AwareDatetime
    notes: str
    proposed_by: str | None = None
    proposal_reason: str | None = None


class ProcessPlanHistoryDTO(_DTO):
    scope: ProcessPlanHistoryInput
    cutoff: AwareDatetime
    as_of: AwareDatetime
    versions: tuple[ProcessPlanVersionDTO, ...]
    has_more: bool


class ProcessNoteDTO(_DTO):
    note_revision_id: str
    title: str
    version: int
    coverage: str
    observed_at: AwareDatetime
    source_timestamp: AwareDatetime | None


class ProcessDecisionDTO(_DTO):
    decision_id: str
    subject_id: str
    title: str
    decision_type: str
    primary_instrument_id: str | None
    decided_at: AwareDatetime
    recorded_at: AwareDatetime
    supersedes_decision_id: str | None = None
    review_due_at: AwareDatetime | None = None
    external_note_revision_id: str | None
    trade_plan_id: str | None
    trade_plan_version: int | None
    strategy_code: str | None = None
    strategy_version: str | None = None


class ProcessDecisionLinksDTO(_DTO):
    anchor: ProcessDecisionAnchor
    as_of: AwareDatetime
    offset: int
    has_more: bool
    predecessor: ProcessDecisionDTO | None
    follow_ups: tuple[ProcessDecisionDTO, ...]
    coverage: Literal["COMPLETE", "PARTIAL"]


class ProcessAnnotationDTO(_DTO):
    annotation_id: str
    version: int
    status: str
    decision_id: str | None
    subject_id: str | None
    trade_plan_id: str | None
    trade_plan_version: int | None
    note: str | None
    created_at: AwareDatetime


class ProcessExecutionQuoteDTO(_DTO):
    order_intent_id: str
    audit_id: str
    quote_at: AwareDatetime
    quote_price: DecimalWire
    quote_side: Literal["bid", "ask"]
    adverse_price_difference: DecimalWire
    adverse_basis_points: DecimalWire


class ProcessOrderReceiptDTO(_DTO):
    order_intent_id: str
    provider_order_id: str
    preview_created_at: AwareDatetime
    acknowledged_at: AwareDatetime
    reference_at: AwareDatetime | None
    reference_price: DecimalWire | None
    reference_price_basis: str | None
    reference_time_basis: str | None


class ProcessActivityDTO(_DTO):
    identity: ProcessActivityAnchor
    transaction: AccountTransactionDTO | None
    annotation: ProcessAnnotationDTO | None
    provider_order_id: str | None = None
    market_quote_configured: bool = False
    order_receipt: ProcessOrderReceiptDTO | None = None
    execution_quote: ProcessExecutionQuoteDTO | None = None
    execution_quote_gap: str | None = None


class ProcessReviewDTO(_DTO):
    run_id: str
    period_start: AwareDatetime
    period_end: AwareDatetime
    generated_at: AwareDatetime
    status: str
    decision_ids: tuple[str, ...]
    review_status: str | None = None
    review_id: str | None = None
    review_version: int | None = None
    reviewed_by: str | None = None
    reviewed_at: AwareDatetime | None = None
    review_note: str | None = None
    action_items: tuple[str, ...] = ()


class DecisionLessonScope(_DTO):
    subject_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=128)


class DecisionLessonDTO(_DTO):
    run_id: str
    review_id: str
    review_version: int
    reviewed_at: AwareDatetime
    review_note: str | None
    period_start: AwareDatetime
    period_end: AwareDatetime
    source_decisions: tuple[ProcessDecisionDTO, ...]
    action_index: int
    action: str
    latest_follow_up: RetroActionFollowUp | None = None
    latest_deadline: RetroActionDeadline | None = None


class DecisionLessonsDTO(_DTO):
    scope: DecisionLessonScope
    as_of: AwareDatetime
    coverage: Literal["COMPLETE", "PARTIAL", "UNAVAILABLE"]
    lessons: tuple[DecisionLessonDTO, ...]


class InvestmentProcessDTO(_DTO):
    anchor: ProcessAnchor
    generated_at: AwareDatetime
    note: ProcessNoteDTO | None
    decisions: tuple[ProcessDecisionDTO, ...]
    activities: tuple[ProcessActivityDTO, ...]
    reviews: tuple[ProcessReviewDTO, ...]
    coverage: dict[str, Literal["COMPLETE", "PARTIAL", "UNAVAILABLE", "NOT_APPLICABLE"]]
    warnings: tuple[str, ...]
