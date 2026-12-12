"""Bounded graph for the read/review/valuation Console workspace."""

from collections.abc import Callable, Mapping
from functools import partial

from sqlalchemy import Engine

from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from application.ports.broker_order_repository import BrokerOrderRepository
from application.ports.catalyst_agenda_repository import CatalystAgendaRepository
from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.external_note_review_repository import ExternalNoteReviewRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.judgment_scorecard_repository import JudgmentScorecardRepository
from application.ports.market_session_calendar import MarketSessionCalendar
from application.ports.monitor_repository import MonitorRepository
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.review_item_repository import ReviewItemRepository
from application.ports.secret_redactor import SecretRedactor
from application.ports.trade_retro_repository import TradeRetroRepository
from application.runtime import ReviewWorkspace
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_context import ActivityContext
from application.services.activity_reason_service import ActivityReasonService
from application.services.activity_review_service import ActivityReviewService
from application.services.association_suggestion_service import AssociationSuggestionService
from application.services.catalyst_impact_review_service import CatalystImpactReviewService
from application.services.chart_adjusted_daily import load_adjusted_chart_daily
from application.services.chart_drawing_service import ChartDrawingService
from application.services.chart_liquidity_session import read_liquidity_session
from application.services.cycle_excursion_service import CycleExcursionService
from application.services.decision_record_service import DecisionRecordService
from application.services.decision_replay_service import DecisionReplayService
from application.services.filing_trading_basis import read_filing_trading_basis
from application.services.held_position_risk_service import HeldPositionRiskService
from application.services.investment_process_service import InvestmentProcessService
from application.services.journal_service import JournalService
from application.services.judgment_calibration_service import JudgmentCalibrationService
from application.services.note_desk_service import NoteDeskService
from application.services.note_portfolio_context import NotePortfolioContext
from application.services.note_position_preview_service import NotePositionPreviewService
from application.services.note_relative_strength_service import NoteRelativeStrengthService
from application.services.plan_workflow_query_service import PlanWorkflowQueryService
from application.services.portfolio_budget_service import PortfolioBudgetService
from application.services.portfolio_diagnostics import PortfolioDiagnostics
from application.services.portfolio_opportunity_service import PortfolioOpportunityService
from application.services.position_sleeve_service import PositionSleeveService
from application.services.question_research_service import QuestionResearchService
from application.services.quick_review_service import QuickReviewService
from application.services.quick_review_thinking import LatestThinkingReader
from application.services.reference_return_service import ReferenceReturnService
from application.services.research_changes_service import ResearchChangesService
from application.services.research_links_query_service import ResearchLinksQueryService
from application.services.risk_policy_service import RiskPolicyService
from application.services.split_price_comparison import compare_split_prices
from application.services.theme_membership_service import ThemeMembershipService
from application.services.today_review_service import TodayReviewService
from application.services.valuation_service import ValuationService
from application.services.weekly_review_service import WeeklyReviewService
from application.services.workspace_service import WorkspaceService
from composition_root.market_facts import MarketFactsBundle
from domain.common.enums import Market
from infrastructure.composition.providers import ProviderInfrastructure
from infrastructure.persistence.workspace_search import SqlAlchemyWorkspaceSearch


def build_review_workspace(
    *,
    engine: Engine,
    notes: ExternalNoteRepository,
    note_reviews: ExternalNoteReviewRepository,
    review_items: ReviewItemRepository,
    snapshots: AccountSnapshotRepository,
    risk_policies: RiskPolicyService,
    transactions: AccountTransactionRepository,
    annotations: ActivityAnnotationRepository,
    instrument_uow: Callable[[], InstrumentUnitOfWork],
    monitors: MonitorRepository,
    agenda: CatalystAgendaRepository,
    scorecards: JudgmentScorecardRepository,
    retro: TradeRetroRepository,
    uow: Callable[[], ResearchUnitOfWork],
    market_facts: MarketFactsBundle,
    session_calendars: Mapping[Market, MarketSessionCalendar],
    journal: JournalService,
    decisions: DecisionRecordService,
    clock: Clock,
    redactor: SecretRedactor,
    timezone: str,
    reference_providers: ProviderInfrastructure,
    account_transactions: AccountTransactionCoordinator,
    broker_orders: BrokerOrderRepository,
) -> ReviewWorkspace:
    changes = ResearchChangesService(notes, uow, monitors, agenda, clock, instrument_uow)
    today = TodayReviewService(
        uow, review_items, note_reviews, notes, monitors, agenda, clock, timezone, instrument_uow,
    )
    note_desk = NoteDeskService(
        notes, uow, clock, redactor,
        NotePortfolioContext(snapshots, transactions, instrument_uow),
        instruments=instrument_uow,
    )
    research_links = ResearchLinksQueryService(uow, clock, note_desk=note_desk, redactor=redactor)
    relative_strength = NoteRelativeStrengthService(
        notes, instrument_uow, clock, us_data_service=market_facts.us_data,
        a_share_data_service=market_facts.a_share_data, session_calendars=session_calendars,
    )
    theme_memberships = ThemeMembershipService(uow, journal, clock)
    return ReviewWorkspace(
        workspace=WorkspaceService(SqlAlchemyWorkspaceSearch(engine), snapshots, clock, redactor),
        activity_review=ActivityReviewService(
            transactions, account_transactions, snapshots, clock,
            ActivityContext(notes, annotations, instrument_uow, timezone, uow),
            ActivityReasonService(transactions, uow, journal, clock),
        ),
        note_desk=note_desk,
        research_links=research_links,
        question_research=QuestionResearchService(uow, clock),
        association_suggestions=AssociationSuggestionService(
            uow, clock, source_reader=research_links, redactor=redactor,
        ),
        plan_workflow=PlanWorkflowQueryService(uow, monitors, clock),
        decision_replay=DecisionReplayService(uow, clock),
        cycle_excursions=CycleExcursionService(
            account_transactions, transactions, instrument_uow, session_calendars[Market.US],
            clock, reference_providers.alpha_vantage.execution_prices,
            dividend_declarations=reference_providers.alpha_vantage.cash_dividend_declarations,
            finer_prices=(
                reference_providers.moomoo_execution_prices.read
                if reference_providers.moomoo_execution_prices is not None else None
            ),
        ),
        investment_process=InvestmentProcessService(
            uow_factory=uow, notes=notes, transactions=transactions, annotations=annotations,
            retro=retro, clock=clock, redactor=redactor,
            broker_orders=broker_orders,
            schwab_execution_time=reference_providers.schwab_account.read_execution_time,
            market_quote_read=(
                reference_providers.alpaca_execution_quotes.read
                if reference_providers.alpaca_execution_quotes is not None else None
            ),
        ),
        note_position_preview=NotePositionPreviewService(notes, snapshots, instrument_uow, clock),
        note_relative_strength=relative_strength,
        held_position_risk=HeldPositionRiskService(
            snapshots, instrument_uow, clock, risk_policies, relative_strength.compare_pair,
            read_group=relative_strength.read_group,
            us_calendar=session_calendars[Market.US],
            read_turnover=(
                reference_providers.moomoo_execution_prices.turnover
                if reference_providers.moomoo_execution_prices is not None else None
            ),
            read_order_book=(
                reference_providers.moomoo_execution_prices.order_book
                if reference_providers.moomoo_execution_prices is not None else None
            ),
        ),
        reference_returns=ReferenceReturnService(
            snapshots, transactions, account_transactions, reference_providers.journal_fx.read
        ),
        portfolio_diagnostics=PortfolioDiagnostics(snapshots, transactions, clock),
        portfolio_budget=PortfolioBudgetService(
            snapshots, instrument_uow, clock, risk_policies=risk_policies,
            read_fx=reference_providers.ecb_reference.read,
            read_published_fx=reference_providers.journal_fx.read,
            read_theme_membership=theme_memberships.version,
        ),
        theme_memberships=theme_memberships,
        portfolio_opportunities=PortfolioOpportunityService(snapshots, instrument_uow, clock),
        position_sleeves=PositionSleeveService(
            snapshots, transactions, instrument_uow, uow, journal, clock, redactor,
            account_transactions.basis_checkpoints,
        ),
        catalyst_impact_reviews=CatalystImpactReviewService(agenda, uow, journal, clock, redactor),
        changes=changes,
        today_review=today,
        weekly_review=WeeklyReviewService(uow, today, clock, timezone),
        calibration=JudgmentCalibrationService(uow, agenda, scorecards, retro, clock, changes),
        valuation=ValuationService(
            uow, market_facts.us_research, journal, clock,
            read_filing_basis=reference_providers.sec_research.read_filing_share_basis,
            read_filing_ffo=reference_providers.sec_research.read_filing_ffo,
            read_preferred_absence=reference_providers.sec_research.read_preferred_absence,
            read_trading_basis=(
                partial(
                    read_filing_trading_basis,
                    instruments=instrument_uow,
                    calendar=session_calendars[Market.US],
                    read_prices=reference_providers.moomoo_execution_prices.read,
                )
                if reference_providers.moomoo_execution_prices is not None
                else None
            ),
            compare_prices=(
                partial(
                    compare_split_prices,
                    instruments=instrument_uow,
                    calendar=session_calendars[Market.US],
                    read_prices=reference_providers.moomoo_execution_prices.split_price_path,
                    read_factors=reference_providers.alpha_vantage.split_factors,
                )
                if reference_providers.moomoo_execution_prices is not None
                else None
            ),
        ),
        chart_drawings=ChartDrawingService(
            technical=market_facts.technical, journal=journal, uow_factory=uow, clock=clock,
            secret_redactor=redactor,
            liquidity_session=(
                partial(
                    read_liquidity_session,
                    instruments=instrument_uow,
                    calendar=session_calendars[Market.US],
                    read_prices=reference_providers.moomoo_execution_prices.read,
                    read_extended=reference_providers.moomoo_execution_prices.extended_minutes,
                    read_overnight=reference_providers.moomoo_execution_prices.overnight_minutes,
                    read_adjusted=reference_providers.moomoo_execution_prices.adjusted_minutes,
                )
                if reference_providers.moomoo_execution_prices is not None else None
            ),
            load_adjusted_daily=(
                partial(
                    load_adjusted_chart_daily,
                    calendar=session_calendars[Market.US],
                    read_daily=reference_providers.moomoo_execution_prices.adjusted_daily,
                )
                if reference_providers.moomoo_execution_prices is not None else None
            ),
        ),
        quick_review=QuickReviewService(
            uow,
            changes,
            LatestThinkingReader(notes, clock, timezone, instrument_uow),
            snapshots,
            note_reviews,
            decisions,
            clock,
            redactor,
        ),
    )
