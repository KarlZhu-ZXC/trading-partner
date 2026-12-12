"""Application-only runtime service and cross-cutting context bundles."""

from __future__ import annotations

from dataclasses import dataclass

from application.ports.capability_usage import CapabilityUsageStore
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.secret_redactor import SecretRedactor
from application.ports.telemetry import NOOP_TELEMETRY, Telemetry
from application.services.a_share_tool_coordinator import AShareToolCoordinator
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_annotation_service import ActivityAnnotationService
from application.services.activity_review_service import ActivityReviewService
from application.services.association_suggestion_service import AssociationSuggestionService
from application.services.attention_query_service import AttentionQueryService
from application.services.behavior_review_service import BehaviorReviewService
from application.services.broker_order_service import BrokerOrderService
from application.services.cash_sweep_shadow_service import CashSweepShadowService
from application.services.catalyst_agenda_service import CatalystAgendaService
from application.services.catalyst_impact_review_service import CatalystImpactReviewService
from application.services.challenge_review_service import ChallengeReviewService
from application.services.chart_drawing_service import ChartDrawingService
from application.services.cycle_excursion_service import CycleExcursionService
from application.services.daily_equity_materialization_service import (
    DailyEquityMaterializationService,
)
from application.services.data_quality_service import DataQualityService
from application.services.decision_record_service import DecisionRecordService
from application.services.decision_replay_service import DecisionReplayService
from application.services.external_note_review_draft_service import (
    ExternalNoteReviewDraftService,
)
from application.services.external_note_review_service import ExternalNoteReviewService
from application.services.external_note_sync_service import ExternalNoteSyncService
from application.services.health_service import HealthService
from application.services.held_position_risk_service import HeldPositionRiskService
from application.services.instrument_resolve_service import InstrumentResolveService
from application.services.investment_process_service import InvestmentProcessService
from application.services.journal_service import JournalService
from application.services.judgment_calibration_service import JudgmentCalibrationService
from application.services.judgment_scorecard_service import JudgmentScorecardService
from application.services.market_tool_coordinator import MarketToolCoordinator
from application.services.monitor_tool_coordinator import MonitorToolCoordinator
from application.services.note_desk_service import NoteDeskService
from application.services.note_position_preview_service import NotePositionPreviewService
from application.services.note_relative_strength_service import NoteRelativeStrengthService
from application.services.plan_workflow_query_service import PlanWorkflowQueryService
from application.services.portfolio_budget_service import PortfolioBudgetService
from application.services.portfolio_diagnostics import PortfolioDiagnostics
from application.services.portfolio_opportunity_service import PortfolioOpportunityService
from application.services.portfolio_tool_coordinator import PortfolioToolCoordinator
from application.services.position_sleeve_service import PositionSleeveService
from application.services.question_research_service import QuestionResearchService
from application.services.quick_review_service import QuickReviewService
from application.services.reference_return_service import ReferenceReturnService
from application.services.research_archive_service import ResearchArchiveService
from application.services.research_changes_service import ResearchChangesService
from application.services.research_context_builder import ResearchContextBuilder
from application.services.research_links_query_service import ResearchLinksQueryService
from application.services.research_search_service import ResearchSearchService
from application.services.research_state_query_service import ResearchStateQueryService
from application.services.research_subject_service import ResearchSubjectService
from application.services.research_timeline_service import ResearchTimelineService
from application.services.research_workflow_orchestrator import ResearchWorkflowOrchestrator
from application.services.review_item_refresh_service import ReviewItemRefreshService
from application.services.review_item_service import ReviewItemService
from application.services.review_workspace_query_service import ReviewWorkspaceQueryService
from application.services.risk_tool_coordinator import RiskToolCoordinator
from application.services.technical_tool_coordinator import TechnicalToolCoordinator
from application.services.theme_membership_service import ThemeMembershipService
from application.services.thesis_revision_service import ThesisRevisionService
from application.services.today_review_service import TodayReviewService
from application.services.trade_cycle_override_service import TradeCycleOverrideService
from application.services.trade_retro_service import TradeRetroService
from application.services.us_context_tool_coordinator import USContextToolCoordinator
from application.services.us_research_tool_coordinator import USResearchToolCoordinator
from application.services.us_tool_coordinator import USToolCoordinator
from application.services.valuation_service import ValuationService
from application.services.view_review_service import ViewReviewService
from application.services.watchlist_hub_service import WatchlistHubService
from application.services.weekly_review_service import WeeklyReviewService
from application.services.workspace_service import WorkspaceService


@dataclass(frozen=True, slots=True)
class ApplicationServices:
    """Tool-facing application graph with no infrastructure dependencies."""

    health: HealthService
    data_quality: DataQualityService
    research_subjects: ResearchSubjectService
    thesis_revisions: ThesisRevisionService
    research_state: ResearchStateQueryService
    research_archive: ResearchArchiveService
    research_search: ResearchSearchService
    research_timeline: ResearchTimelineService
    journal: JournalService
    decisions: DecisionRecordService
    instruments: InstrumentResolveService
    a_share: AShareToolCoordinator
    us_market: USToolCoordinator
    market: MarketToolCoordinator
    technical: TechnicalToolCoordinator
    us_research: USResearchToolCoordinator
    us_context: USContextToolCoordinator
    portfolio: PortfolioToolCoordinator
    risk: RiskToolCoordinator
    monitoring: MonitorToolCoordinator
    research_context: ResearchContextBuilder
    challenge: ChallengeReviewService
    account_transactions: AccountTransactionCoordinator
    activity_annotations: ActivityAnnotationService
    trade_cycle_overrides: TradeCycleOverrideService
    behavior_reviews: BehaviorReviewService
    daily_equity: DailyEquityMaterializationService
    workflows: ResearchWorkflowOrchestrator
    watchlist: WatchlistHubService
    trade_retro: TradeRetroService
    scorecards: JudgmentScorecardService
    catalyst_agenda: CatalystAgendaService
    broker_order_preview: CashSweepShadowService
    broker_orders: BrokerOrderService
    review_items: ReviewItemService
    review_item_refresh: ReviewItemRefreshService
    review_workspace_query: ReviewWorkspaceQueryService
    attention: AttentionQueryService
    external_notes: ExternalNoteSyncService
    external_note_reviews: ExternalNoteReviewService
    external_note_review_drafts: ExternalNoteReviewDraftService
    view_reviews: ViewReviewService
    workspace: WorkspaceService
    activity_review: ActivityReviewService
    note_desk: NoteDeskService
    note_position_preview: NotePositionPreviewService
    note_relative_strength: NoteRelativeStrengthService
    research_changes: ResearchChangesService
    research_links: ResearchLinksQueryService
    question_research: QuestionResearchService
    association_suggestions: AssociationSuggestionService
    plan_workflow: PlanWorkflowQueryService
    decision_replay: DecisionReplayService
    cycle_excursions: CycleExcursionService
    investment_process: InvestmentProcessService
    quick_review: QuickReviewService
    today_review: TodayReviewService
    weekly_review: WeeklyReviewService
    judgment_calibration: JudgmentCalibrationService
    valuation: ValuationService
    chart_drawings: ChartDrawingService
    reference_returns: ReferenceReturnService
    portfolio_diagnostics: PortfolioDiagnostics
    portfolio_budget: PortfolioBudgetService
    held_position_risk: HeldPositionRiskService
    theme_memberships: ThemeMembershipService
    portfolio_opportunities: PortfolioOpportunityService
    position_sleeves: PositionSleeveService
    catalyst_impact_reviews: CatalystImpactReviewService


@dataclass(frozen=True, slots=True)
class RuntimeContext:
    """Cross-cutting deterministic application collaborators."""

    clock: Clock
    id_generator: IdGenerator
    secret_redactor: SecretRedactor
    telemetry: Telemetry = NOOP_TELEMETRY
    capability_usage: CapabilityUsageStore | None = None


@dataclass(frozen=True)
class ReviewWorkspace:
    """Application services sharing the durable Console review context."""

    workspace: WorkspaceService
    activity_review: ActivityReviewService
    note_desk: NoteDeskService
    note_position_preview: NotePositionPreviewService
    note_relative_strength: NoteRelativeStrengthService
    reference_returns: ReferenceReturnService
    portfolio_diagnostics: PortfolioDiagnostics
    portfolio_budget: PortfolioBudgetService
    held_position_risk: HeldPositionRiskService
    theme_memberships: ThemeMembershipService
    portfolio_opportunities: PortfolioOpportunityService
    position_sleeves: PositionSleeveService
    catalyst_impact_reviews: CatalystImpactReviewService
    changes: ResearchChangesService
    calibration: JudgmentCalibrationService
    valuation: ValuationService
    chart_drawings: ChartDrawingService
    quick_review: QuickReviewService
    today_review: TodayReviewService
    weekly_review: WeeklyReviewService
    research_links: ResearchLinksQueryService
    question_research: QuestionResearchService
    association_suggestions: AssociationSuggestionService
    plan_workflow: PlanWorkflowQueryService
    decision_replay: DecisionReplayService
    cycle_excursions: CycleExcursionService
    investment_process: InvestmentProcessService
