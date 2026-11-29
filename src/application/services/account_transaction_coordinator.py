"""Read-only historical account transaction refresh and query boundary."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, datetime

from application.dto.account_transactions import (
    AccountActivityCoverageDTO,
    AccountActivityCoverageReceiptDTO,
    AccountGetActivityCoverageInput,
    AccountGetTransactionsInput,
    AccountTransactionDTO,
    AccountTransactionsDTO,
    TradeCycleDTO,
    TradeCycleProjectionDTO,
    TradeCycleQueryInput,
)
from application.dto.behavior import BehaviorSummaryDTO, BehaviorSummaryQueryInput
from application.dto.error_mapper import to_error_info, to_error_info_from_exception
from application.dto.investment_process import FillCycleReviewDTO, ProcessActivityAnchor
from application.dto.performance import (
    PerformanceSeriesCollectionDTO,
    PerformanceSeriesDTO,
    PerformanceSeriesQueryInput,
)
from application.dto.performance_attribution import (
    PerformanceAttributionDTO,
    PerformanceAttributionInput,
)
from application.dto.portfolio_budget import CombinedReturnInput
from application.dto.tool_envelope import SourceReference, ToolEnvelope, WarningInfo
from application.dto.trade_cycle_overrides import (
    TradeCycleOverrideImpactDTO,
    TradeCycleOverrideRevisionDTO,
)
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_provider import AccountTransactionProvider
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from application.ports.clock import Clock
from application.ports.daily_equity_repository import DailyEquityRepository
from application.ports.id_generator import IdGenerator
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.ports.trade_cycle_override_repository import TradeCycleOverrideRepository
from application.services.account_cash_flow_coverage import (
    CASH_COVERAGE_WARNING,
    RETURN_CASH_EVIDENCE_KINDS,
    RETURN_CASH_SCAN_KINDS,
    UNCLASSIFIED_CASH_WARNING,
    coverage_by_account,
    coverage_spans,
    covering_span,
)
from application.services.account_service import resolve_saved_accounts
from application.services.fill_cycle_review import read_fill_cycle
from application.services.performance_attribution_calculator import (
    PerformanceAttributionCalculator,
)
from application.services.performance_calculator import PerformanceCalculator
from application.services.performance_series_evidence import (
    CombinedReturnBasis,
    build_return_series,
    combined_transfer_free_basis,
)
from application.services.trade_cycle_calculator import TradeCycleCalculator
from domain.attribution.enums import AttributionStatus
from domain.attribution.models import PerformanceAttribution, PositionBasisCheckpoint
from domain.behavior.calculator import BehaviorSummaryCalculator
from domain.common.enums import Freshness, SourceRole, VendorId
from domain.common.errors import DataContractError, TradingPartnerError
from domain.common.ids import EntityIdPrefix
from domain.common.time import require_aware_datetime
from domain.performance.daily_equity import DailyEquitySnapshot
from domain.portfolio.combined_budget import require_distinct_real_accounts
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    ActivityAnnotationStatus,
    TradeCycleClassification,
    TradeCycleQuality,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountSnapshot,
    AccountTransaction,
    ActivityAnnotation,
    TradeCycleProjection,
)
from domain.portfolio.published_fx import REFERENCE_CURRENCIES
from domain.portfolio.trade_cycle_overrides import (
    TradeCycleOverrideProjection,
    apply_trade_cycle_overrides,
)
from domain.research.models import DecisionRecord

_PROVIDER_WARNING_MESSAGES = {
    "SCHWAB_TRANSACTION_SIDE_INFERRED_FROM_SIGN": (
        "Schwab omitted explicit trade instruction; side was derived from the signed "
        "security quantity."
    ),
    "SCHWAB_TRANSACTION_ITEM_OMITTED": (
        "One or more Schwab transaction items could not be normalized."
    ),
    "SCHWAB_TRANSACTION_WINDOW_DEFAULTED": (
        "Schwab transaction history used its supported default lookback window."
    ),
    "SCHWAB_TRANSACTION_WINDOW_PAGED": (
        "Schwab transaction history was accumulated through bounded 60-day windows."
    ),
    "TRANSACTION_FEES_UNAVAILABLE": "Broker transaction fees are unavailable.",
    "MOOMOO_ACTIVITY_TYPES_UNAVAILABLE": (
        "Moomoo history deals include trades but not the full cash-activity ledger."
    ),
    "PROVIDER_RESULT_TRUNCATED": "The provider result reached the requested item limit.",
    "TRANSACTION_WINDOW_DEFAULTED": (
        "Transaction history used the provider's bounded default lookback window."
    ),
    "ACCOUNT_SNAPSHOTS_UNAVAILABLE": (
        "No durable account snapshot exists inside the activity coverage window."
    ),
    "COVERAGE_WINDOW_CLAMPED": (
        "The effective provider window does not cover the full requested interval."
    ),
    "SCHWAB_CORPORATE_ACTION_DETAILS_PARTIAL": (
        "A corporate action is preserved, but its detailed transformation is incomplete."
    ),
    "SCHWAB_REVERSAL_LINK_UNAVAILABLE": (
        "A reversal-like activity could not be linked to its original broker event."
    ),
}

_ATTRIBUTION_WARNING_MESSAGES = {
    CASH_COVERAGE_WARNING: "Saved activity does not cover the full cash flow window.",
    UNCLASSIFIED_CASH_WARNING: "A saved cash or securities movement could not be classified.",
    "EXTERNAL_FLOW_VALUE_UNAVAILABLE": "A cash transfer is missing its recorded amount.",
    "ATTRIBUTION_INPUTS_UNAVAILABLE": (
        "No durable account activities or account snapshots matched the request."
    ),
    "ATTRIBUTION_COVERAGE_UNAVAILABLE": (
        "No durable activity receipt proves coverage of the attribution window."
    ),
    "ATTRIBUTION_COVERAGE_INCOMPLETE": (
        "The durable activity receipt reports one or more coverage gaps."
    ),
    "FIFO_OPENING_HISTORY_UNVERIFIED": (
        "The activity ledger does not prove full account-inception history for FIFO lots."
    ),
    "CORPORATE_ACTION_LOT_EFFECT_UNSUPPORTED": (
        "A corporate action exists but its lot transformation is not yet modeled."
    ),
    "TRANSACTION_FEES_UNAVAILABLE": (
        "Net realized performance is unavailable because at least one fee is missing."
    ),
    "VALUATION_SNAPSHOT_UNAVAILABLE": (
        "No durable account snapshot at or before the requested end time is available."
    ),
    "TIMESTAMPED_VALUATION_UNAVAILABLE": (
        "A timestamped end valuation is unavailable for an open lot."
    ),
    "ENDING_POSITION_MISMATCH": (
        "Reconstructed activity lots do not reconcile to the durable ending position."
    ),
    "BROKER_REPORTED_REALIZED_PERIOD_UNVERIFIED": (
        "Broker-reported position P&L is not presented as realized P&L for this period."
    ),
}

_TRADE_CYCLE_WARNING_MESSAGES = {
    "TRADE_CYCLE_INPUTS_UNAVAILABLE": "No durable trade activities matched the cycle request.",
    "TRADE_CYCLE_COVERAGE_INCOMPLETE": (
        "Durable activity receipts do not prove the complete requested cycle window."
    ),
    "TRADE_CYCLE_RESULTS_TRUNCATED": "The Trade Cycle result reached the requested limit.",
    "SELL_WITHOUT_OPEN_LONG": "A sell appeared without a reconstructed open long cycle.",
    "OVERSELL_SHORT_UNSUPPORTED": (
        "A sell exceeded the reconstructed long quantity; short projection is unsupported."
    ),
    "TRADE_PRICE_UNAVAILABLE": "A cycle activity has no executable trade price.",
    "TRANSACTION_FEES_UNAVAILABLE": "Net cycle P/L is unavailable because a fee is missing.",
}

_PERFORMANCE_SERIES_WARNING_MESSAGES = {
    "RETURN_NAV_SOURCE_UNVERIFIED": "A saved NAV could not be verified.",
    "RETURN_TRANSFER_COVERAGE_INCOMPLETE": (
        "Saved receipts do not cover transfers and other cash activity for the full period."
    ),
    "ACCOUNT_ENVIRONMENT_AMBIGUOUS": "Several account environments share this ledger identity.",
    "TWR_TRANSFER_ORDER_UNVERIFIED": "Transfer and valuation order cannot be verified.",
    "XIRR_TRANSFER_ORDER_UNVERIFIED": "Closing valuation and transfer order are unknown.",
    "PERFORMANCE_SERIES_INPUTS_UNAVAILABLE": (
        "No durable account equity series matched the request."
    ),
    "INPUT_COVERAGE_INCOMPLETE": "Durable snapshots or external cash-flow coverage is incomplete.",
    "PERIOD_START_VALUATION_UNAVAILABLE": (
        "The exact period-start account valuation is unavailable."
    ),
    "PERIOD_END_VALUATION_UNAVAILABLE": "The exact period-end account valuation is unavailable.",
    "VALUATION_SNAPSHOTS_UNAVAILABLE": "No durable broker net-assets snapshots are available.",
    "EQUITY_VALUE_UNAVAILABLE": "A broker net-assets value is missing and was not reconstructed.",
    "EXTERNAL_FLOW_VALUE_UNAVAILABLE": "A transfer lacks a value in the valuation currency.",
    "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED": "A cash activity may be external to the account.",
    "TWR_CASH_FLOW_BOUNDARY_MISSING": "An external cash flow lacks an exact valuation boundary.",
    "XIRR_MULTIPLE_ROOTS": "MWR/XIRR has multiple roots and is not reported.",
    "XIRR_NO_SIGN_CHANGE": "MWR/XIRR cannot be computed without a cash-flow sign change.",
}


@dataclass(frozen=True, slots=True)
class _ReturnSeriesSources:
    identities: tuple[tuple[VendorId, str], ...]
    snapshots: tuple[AccountSnapshot, ...]
    daily: tuple[DailyEquitySnapshot, ...] | None
    receipts: tuple[AccountActivityCoverageReceipt, ...]


class AccountTransactionCoordinator:
    def __init__(
        self,
        providers: Mapping[VendorId, AccountTransactionProvider],
        repository: AccountTransactionRepository,
        snapshots: AccountSnapshotRepository,
        clock: Clock,
        id_generator: IdGenerator,
        secret_redactor: SecretRedactor,
        research_uow_factory: Callable[[], ResearchUnitOfWork] | None = None,
        activity_annotations: ActivityAnnotationRepository | None = None,
        trade_cycle_overrides: TradeCycleOverrideRepository | None = None,
        daily_equity: DailyEquityRepository | None = None,
        basis_checkpoints: tuple[PositionBasisCheckpoint, ...] = (),
    ) -> None:
        self._providers = dict(providers)
        self._repository = repository
        self._snapshots = snapshots
        self._clock = clock
        self._ids = id_generator
        self._redactor = secret_redactor
        self._research_uow_factory = research_uow_factory
        self._activity_annotations = activity_annotations
        self._trade_cycle_overrides = trade_cycle_overrides
        self._daily_equity = daily_equity
        self._attribution = PerformanceAttributionCalculator(basis_checkpoints)
        self._trade_cycles = TradeCycleCalculator(basis_checkpoints)
        self._performance_series = PerformanceCalculator()
        self._behavior = BehaviorSummaryCalculator()
        self._basis_checkpoints = basis_checkpoints

    @property
    def basis_checkpoints(self) -> tuple[PositionBasisCheckpoint, ...]:
        return self._basis_checkpoints

    def _effective_cycles(
        self, projection: TradeCycleProjection, *, as_of: datetime | None = None
    ) -> TradeCycleOverrideProjection:
        revisions = (
            self._trade_cycle_overrides.list(root_cycle_id=None, limit=None)
            if self._trade_cycle_overrides is not None
            else ()
        )
        if as_of is not None:
            revisions = tuple(item for item in revisions if item.created_at <= as_of)
        return apply_trade_cycle_overrides(projection, revisions)

    def _cycle_annotations(
        self,
        projection: TradeCycleProjection,
        request: BehaviorSummaryQueryInput | TradeCycleQueryInput,
        *,
        as_of: datetime,
    ) -> tuple[ActivityAnnotation, ...]:
        if self._activity_annotations is None:
            return ()
        if not request.instrument_ids:
            return self._activity_annotations.list_latest(
                providers=request.providers, account_refs=request.account_refs, as_of=as_of,
            )
        keys = tuple(
            (cycle.provider, cycle.account_ref, activity_id)
            for cycle in projection.cycles
            for activity_id in cycle.activity_ids
        )
        return self._activity_annotations.list_for_activities(keys, as_of=as_of)

    def _classify_cycles(
        self,
        projection: TradeCycleProjection,
        *,
        latest: tuple[ActivityAnnotation, ...] | None = None,
    ) -> TradeCycleProjection:
        if self._activity_annotations is None:
            return projection
        if latest is None:
            latest = self._activity_annotations.list_latest(limit=None)
        by_key = {item.transaction_key: item for item in latest}
        warnings = set(projection.warning_codes)
        cycles = []
        for cycle in projection.cycles:
            annotations = tuple(
                item
                for activity_id in cycle.activity_ids
                if (item := by_key.get((cycle.provider, cycle.account_ref, activity_id)))
                is not None
            )
            explicit = {item.classification for item in annotations if item.classification}
            if len(explicit) > 1:
                classification = TradeCycleClassification.UNCLASSIFIED
                cycle_warnings = tuple(
                    sorted({*cycle.warning_codes, "ACTIVITY_CLASSIFICATION_CONFLICT"})
                )
                warnings.add("ACTIVITY_CLASSIFICATION_CONFLICT")
            elif explicit:
                classification = next(iter(explicit))
                cycle_warnings = cycle.warning_codes
            elif any(
                item.status is ActivityAnnotationStatus.CASH_MANAGEMENT
                for item in annotations
            ):
                classification = TradeCycleClassification.CASH_MANAGEMENT
                cycle_warnings = cycle.warning_codes
            elif any(
                item.status is ActivityAnnotationStatus.TRANSFER_OR_CORPORATE_ACTION
                for item in annotations
            ):
                classification = TradeCycleClassification.TRANSFER_OR_ADMIN
                cycle_warnings = cycle.warning_codes
            else:
                classification = cycle.classification
                cycle_warnings = cycle.warning_codes
            cycles.append(
                replace(
                    cycle,
                    classification=classification,
                    warning_codes=cycle_warnings,
                )
            )
        return replace(
            projection,
            cycles=tuple(cycles),
            warning_codes=tuple(sorted(warnings)),
            status=(
                TradeCycleQuality.INCOMPLETE
                if "ACTIVITY_CLASSIFICATION_CONFLICT" in warnings
                else projection.status
            ),
        )

    def get_behavior_summary(
        self, request: BehaviorSummaryQueryInput
    ) -> ToolEnvelope[BehaviorSummaryDTO]:
        """Calculate an explainable, no-score behavior cohort from durable facts."""

        return self._behavior_summary(request)

    def _behavior_summary(
        self,
        request: BehaviorSummaryQueryInput,
        *,
        transactions: tuple[AccountTransaction, ...] | None = None,
    ) -> ToolEnvelope[BehaviorSummaryDTO]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        now = self._clock.now()
        as_of = min(request.end, now) if request.end else now
        try:
            if transactions is None:
                transactions = self._repository.list(
                    providers=request.providers,
                    account_refs=request.account_refs,
                    instrument_ids=request.instrument_ids,
                    start=None,
                    end=as_of,
                    limit=None,
                )
            projection = self._trade_cycles.calculate(
                transactions=transactions,
                as_of=as_of,
                coverage_status=AccountActivityCoverageStatus.INCOMPLETE,
                limit=None,
                coverage_warning_codes=("TRADE_CYCLE_COVERAGE_INCOMPLETE",),
            )
            annotations = (
                self._cycle_annotations(projection, request, as_of=as_of)
                if self._activity_annotations is not None else None
            )
            projection = self._classify_cycles(projection, latest=annotations)
            decisions: tuple[DecisionRecord, ...] | None = None
            if self._research_uow_factory is not None:
                try:
                    with self._research_uow_factory() as uow:
                        if all(
                            uow.subjects.get(key) is not None
                            for key in request.selected_subject_ids
                        ):
                            decisions = uow.decisions.list_for_behavior(
                                subject_ids=request.selected_subject_ids,
                                instrument_ids=request.instrument_ids,
                                recorded_by=as_of,
                            )
                except Exception:  # noqa: BLE001 - independent saved Cycle facts remain usable
                    decisions = None
            effective = self._effective_cycles(projection, as_of=as_of)
            summary = self._behavior.calculate(
                cycles=effective.effective_projection.cycles,
                decisions=decisions,
                subject_ids=request.selected_subject_ids,
                account_scope=bool(request.providers or request.account_refs),
                activity_annotations=annotations,
                strategy_code=request.strategy_code,
                strategy_version=request.strategy_version,
                horizon=request.horizon,
                instrument_ids=request.instrument_ids,
                currency=request.currency,
                classifications=request.classifications,
                start=request.start,
                end=as_of,
            )
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=now,
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=BehaviorSummaryDTO.from_domain(
                    summary, decisions=decisions or (),
                    providers=request.providers, account_refs=request.account_refs,
                ),
                degraded=decisions is None,
                warnings=(
                    WarningInfo(
                        code="BEHAVIOR_DECISIONS_UNAVAILABLE",
                        message="Saved Decision history could not be verified.",
                    ),
                )
                if decisions is None
                else (),
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=now,
                fetched_at=now,
                errors=(error,),
            )

    async def reconcile_schwab_internal_cash(
        self, *, start: datetime, end: datetime, apply: bool = False,
    ) -> dict[str, int | str]:
        """Replay Schwab's verified cash mappings without importing other activity."""
        require_aware_datetime(start, field_name="start")
        require_aware_datetime(end, field_name="end")
        if not start <= end <= self._clock.now():
            raise DataContractError("Schwab replay requires a closed historical window")
        provider = self._providers.get(VendorId.SCHWAB)
        if provider is None or not provider.is_configured():
            raise DataContractError("Schwab transaction history is unavailable")
        result = await provider.get_account_transactions(start=start, end=end, limit=1_000)
        if not result.value.coverage or any(row.truncated for row in result.value.coverage):
            raise DataContractError("Schwab transaction replay is truncated or unavailable")
        verified = tuple(row for row in result.value.transactions if row.is_internal_cash_movement)
        if len({row.transaction_key for row in verified}) != len(verified):
            raise DataContractError("Schwab internal cash evidence contains duplicate identities")
        count = self._repository.reclassify_saved_internal_cash(
            verified, apply=apply,
        )
        return {
            "mode": "APPLY" if apply else "PREVIEW",
            "verified_count": len(verified),
            "would_update_count": 0 if apply else count,
            "updated_count": count if apply else 0,
        }

    async def get_transactions(
        self, request: AccountGetTransactionsInput
    ) -> ToolEnvelope[AccountTransactionsDTO]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        as_of = request.end or self._clock.now()
        try:
            selected = request.providers or tuple(self._providers)
            unavailable: list[VendorId] = []
            sources: list[SourceReference] = []
            provider_warnings: dict[str, VendorId] = {}
            coverage_receipts: list[AccountActivityCoverageReceipt] = []
            for vendor in selected:
                provider = self._providers.get(vendor)
                if provider is None or not provider.is_configured():
                    unavailable.append(vendor)
                    continue
                result = await provider.get_account_transactions(
                    start=request.start, end=request.end, limit=request.limit
                )
                inserted = self._repository.append_many(result.value.transactions)
                inserted_keys = {
                    (item.account_ref, item.provider_transaction_id) for item in inserted
                }
                for coverage in result.value.coverage:
                    values = tuple(
                        item
                        for item in result.value.transactions
                        if item.account_ref == coverage.account_ref
                    )
                    inserted_count = sum(
                        (item.account_ref, item.provider_transaction_id) in inserted_keys
                        for item in values
                    )
                    snapshots = self._snapshots.list_account_history(
                        account_ref=coverage.account_ref,
                        start=coverage.effective_start,
                        end=coverage.effective_end,
                    )
                    gap_codes = set(coverage.gap_codes)
                    if coverage.effective_start > coverage.requested_start:
                        gap_codes.add("COVERAGE_WINDOW_CLAMPED")
                    if not snapshots:
                        gap_codes.add("ACCOUNT_SNAPSHOTS_UNAVAILABLE")
                    for code in gap_codes:
                        provider_warnings.setdefault(code, vendor)
                    status = (
                        AccountActivityCoverageStatus.INCOMPLETE
                        if gap_codes or coverage.unavailable_kinds or coverage.truncated
                        else AccountActivityCoverageStatus.COMPLETE
                    )
                    ordered_values = sorted(item.occurred_at for item in values)
                    ordered_snapshots = sorted(item.account_as_of for item in snapshots)
                    coverage_receipts.append(
                        AccountActivityCoverageReceipt(
                            receipt_id=self._ids.new(EntityIdPrefix.ACTIVITY_COVERAGE),
                            provider=vendor,
                            account_ref=coverage.account_ref,
                            requested_start=coverage.requested_start,
                            requested_end=coverage.requested_end,
                            effective_start=coverage.effective_start,
                            effective_end=coverage.effective_end,
                            earliest_event_at=ordered_values[0] if ordered_values else None,
                            latest_event_at=ordered_values[-1] if ordered_values else None,
                            event_count=len(values),
                            inserted_count=inserted_count,
                            duplicate_count=len(values) - inserted_count,
                            snapshot_count=len(snapshots),
                            earliest_snapshot_at=(
                                ordered_snapshots[0] if ordered_snapshots else None
                            ),
                            latest_snapshot_at=(
                                ordered_snapshots[-1] if ordered_snapshots else None
                            ),
                            mapping_version=coverage.mapping_version,
                            supported_kinds=coverage.supported_kinds,
                            unavailable_kinds=coverage.unavailable_kinds,
                            status=status,
                            gap_codes=tuple(sorted(gap_codes)),
                            fetched_at=result.meta.fetched_at,
                        )
                    )
                for code in result.meta.warnings:
                    provider_warnings.setdefault(code, vendor)
                sources.append(
                    SourceReference(
                        name=vendor.value,
                        role=SourceRole.PRIMARY,
                        retrieved_at=result.meta.fetched_at,
                    )
                )
            self._repository.append_coverage(tuple(coverage_receipts))
            values = self._repository.list(
                providers=request.providers,
                start=request.start,
                end=request.end,
                limit=request.limit,
            )
            unavailable_warnings = tuple(
                WarningInfo(
                    code=f"{vendor.value.upper()}_TRANSACTIONS_UNAVAILABLE",
                    message="Historical transactions are unavailable from this provider.",
                    details={},
                )
                for vendor in unavailable
            )
            upstream_warnings = tuple(
                WarningInfo(
                    code=code,
                    message=_PROVIDER_WARNING_MESSAGES.get(
                        code, "Account transaction provider warning."
                    ),
                    details={"provider": vendor.value},
                )
                for code, vendor in provider_warnings.items()
            )
            warnings = unavailable_warnings + upstream_warnings
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                freshness=Freshness.UNKNOWN,
                sources=tuple(sources),
                data=AccountTransactionsDTO(
                    transactions=tuple(AccountTransactionDTO.from_domain(item) for item in values),
                    unavailable_providers=tuple(unavailable),
                    coverage_receipts=tuple(
                        AccountActivityCoverageReceiptDTO.from_domain(item)
                        for item in coverage_receipts
                    ),
                ),
                degraded=bool(warnings),
                warnings=warnings,
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                errors=(error,),
            )

    def list_durable_transactions(
        self, request: AccountGetTransactionsInput, *, complete_history: bool = False
    ) -> ToolEnvelope[AccountTransactionsDTO]:
        """Read normalized durable transactions without contacting a broker."""
        result, _ = self._read_durable_transactions(request, complete_history=complete_history)
        return result

    def read_journal_ledger(
        self, request: TradeCycleQueryInput, *, historical_revisions: bool = False,
        include_cycles: bool = True,
        behavior: BehaviorSummaryQueryInput | None = None,
    ) -> tuple[
        ToolEnvelope[AccountTransactionsDTO],
        ToolEnvelope[TradeCycleProjectionDTO] | None,
        dict[str, tuple[str, ...]],
        ToolEnvelope[BehaviorSummaryDTO] | None,
    ]:
        """Use one scoped ledger read for Journal activity and its cycles."""
        activity, rows = self._read_durable_transactions(
            AccountGetTransactionsInput(providers=request.providers, end=request.end),
            complete_history=True,
            account_refs=request.account_refs,
            instrument_ids=request.instrument_ids,
        )
        cycles = self._trade_cycles_envelope(
            request, complete_history=True, transactions=rows,
            revision_cutoff=request.end if historical_revisions else None,
        ) if include_cycles else None
        options = {
            "account_refs": tuple(sorted({row.account_ref for row in rows or ()})),
            "instrument_ids": tuple(sorted({
                row.instrument_id for row in rows or () if row.instrument_id
            })),
        }
        if request.account_refs or request.instrument_ids or rows is None:
            try:
                accounts, instruments = self._repository.history_filter_options(
                    providers=request.providers, end=request.end,
                )
                options = {"account_refs": accounts, "instrument_ids": instruments}
            except Exception:  # noqa: BLE001 - scoped ledger facts remain available
                pass
        summary = None
        if behavior is not None:
            same_scope = (
                behavior.providers == request.providers
                and behavior.account_refs == request.account_refs
                and behavior.instrument_ids == request.instrument_ids
                and behavior.end == request.end
                and behavior.end is not None
                and behavior.end <= self._clock.now()
            )
            summary = self._behavior_summary(behavior, transactions=rows if same_scope else None)
        return activity, cycles, options, summary

    def _read_durable_transactions(
        self, request: AccountGetTransactionsInput, *, complete_history: bool,
        account_refs: tuple[str, ...] = (), instrument_ids: tuple[str, ...] = (),
    ) -> tuple[ToolEnvelope[AccountTransactionsDTO], tuple[AccountTransaction, ...] | None]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        as_of = request.end or self._clock.now()
        try:
            values = self._repository.list(
                providers=request.providers,
                account_refs=account_refs,
                instrument_ids=instrument_ids,
                start=request.start,
                end=request.end,
                limit=None if complete_history else request.limit,
            )
            result = ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=AccountTransactionsDTO(
                    transactions=tuple(AccountTransactionDTO.from_domain(item) for item in values),
                    unavailable_providers=(),
                ),
            )
            return result, values
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            result = ToolEnvelope[AccountTransactionsDTO].failure(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                errors=(error,),
            )
            return result, None

    def get_coverage(
        self, request: AccountGetActivityCoverageInput
    ) -> ToolEnvelope[AccountActivityCoverageDTO]:
        """Read durable activity/snapshot coverage without contacting a broker."""
        request_id = self._ids.new(EntityIdPrefix.REQ)
        now = self._clock.now()
        try:
            receipts = self._repository.list_coverage(
                providers=request.providers,
                account_refs=request.account_refs,
                limit=request.limit,
            )
            overall_status = (
                AccountActivityCoverageStatus.COMPLETE
                if receipts
                and all(
                    item.status is AccountActivityCoverageStatus.COMPLETE for item in receipts
                )
                else AccountActivityCoverageStatus.INCOMPLETE
            )
            warning = (
                WarningInfo(
                    code="ATTRIBUTION_COVERAGE_UNAVAILABLE",
                    message="No durable account-activity coverage receipt is available.",
                    details={},
                )
                if not receipts
                else WarningInfo(
                    code="ATTRIBUTION_COVERAGE_INCOMPLETE",
                    message="One or more account-activity coverage receipts are incomplete.",
                    details={},
                )
                if overall_status is AccountActivityCoverageStatus.INCOMPLETE
                else None
            )
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=now,
                fetched_at=now,
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=AccountActivityCoverageDTO(
                    receipts=tuple(
                        AccountActivityCoverageReceiptDTO.from_domain(item)
                        for item in receipts
                    ),
                    overall_status=overall_status,
                ),
                degraded=warning is not None,
                warnings=(warning,) if warning else (),
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=now,
                fetched_at=now,
                errors=(error,),
            )

    def get_performance_attribution(
        self, request: PerformanceAttributionInput
    ) -> ToolEnvelope[PerformanceAttributionDTO]:
        """Calculate native-currency attribution from durable activities/snapshots."""
        request_id = self._ids.new(EntityIdPrefix.REQ)
        now = self._clock.now()
        try:
            transactions = self._repository.list(
                providers=request.providers,
                start=None,
                end=request.end,
                limit=None,
            )
            coverage = self._repository.list_coverage(
                providers=request.providers,
                account_refs=request.account_refs,
                start=request.start,
                end=request.end,
                limit=None,
            )
            cash_coverage = coverage_by_account(coverage, now)
            latest_snapshots = tuple(
                item
                for item in self._snapshots.latest_accounts()
                if (not request.providers or item.provider in request.providers)
                and (not request.account_refs or item.account_ref in request.account_refs)
            )
            account_keys = {
                (item.provider, item.account_ref) for item in transactions
            } | {(item.provider, item.account_ref) for item in latest_snapshots}
            if request.account_refs:
                account_keys = {
                    item for item in account_keys if item[1] in request.account_refs
                }
            accounts = []
            all_warnings: set[str] = set()
            epoch = datetime.min.replace(tzinfo=UTC)
            for provider, account_ref in sorted(
                account_keys, key=lambda item: (item[0].value, item[1])
            ):
                history = self._snapshots.list_account_history(
                    account_ref=account_ref,
                    start=epoch,
                    end=request.end,
                )
                snapshot = next(
                    (
                        item
                        for item in reversed(history)
                        if item.provider is provider
                    ),
                    None,
                )
                account_transactions = tuple(
                    item
                    for item in transactions
                    if item.provider is provider and item.account_ref == account_ref
                )
                receipts = tuple(
                    item
                    for item in coverage
                    if item.provider is provider and item.account_ref == account_ref
                )
                covering = next(
                    (
                        item
                        for item in receipts
                        if item.effective_start <= request.start
                        and item.effective_end >= request.end
                    ),
                    None,
                )
                coverage_warnings: set[str] = set()
                if covering is None:
                    coverage_warnings.add("ATTRIBUTION_COVERAGE_UNAVAILABLE")
                elif covering.status is AccountActivityCoverageStatus.INCOMPLETE:
                    coverage_warnings.add("ATTRIBUTION_COVERAGE_INCOMPLETE")
                    coverage_warnings.update(covering.gap_codes)
                cash_spans = coverage_spans(
                    cash_coverage[provider, account_ref], RETURN_CASH_EVIDENCE_KINDS,
                )
                if covering_span(cash_spans, request.start, request.end) is None:
                    coverage_warnings.add(CASH_COVERAGE_WARNING)
                if snapshot is None:
                    coverage_warnings.add("VALUATION_SNAPSHOT_UNAVAILABLE")
                currencies = {item.currency for item in account_transactions}
                if snapshot is not None:
                    currencies.add(snapshot.base_currency)
                    currencies.update(item.currency for item in snapshot.positions)
                for currency in sorted(currencies):
                    account_result = self._attribution.calculate_account(
                        account_ref=account_ref,
                        provider=provider,
                        currency=currency,
                        transactions=account_transactions,
                        snapshot=snapshot,
                        start=request.start,
                        end=request.end,
                        method=request.cost_basis_method,
                        opening_history_verified=False,
                        coverage_warning_codes=tuple(sorted(coverage_warnings)),
                    )
                    accounts.append(account_result)
                    all_warnings.update(account_result.warning_codes)
            if not accounts:
                all_warnings.add("ATTRIBUTION_INPUTS_UNAVAILABLE")
            status = (
                AttributionStatus.INCOMPLETE
                if all_warnings
                else AttributionStatus.COMPLETE
            )
            attribution = PerformanceAttribution(
                start=request.start,
                end=request.end,
                cost_basis_method=request.cost_basis_method,
                accounts=tuple(accounts),
                status=status,
                warning_codes=tuple(sorted(all_warnings)),
            )
            warnings = tuple(
                WarningInfo(
                    code=code,
                    message=_ATTRIBUTION_WARNING_MESSAGES.get(
                        code, "Performance attribution is incomplete."
                    ),
                    details={},
                )
                for code in attribution.warning_codes
            )
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=request.end,
                fetched_at=now,
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=PerformanceAttributionDTO.from_domain(attribution),
                degraded=status is AttributionStatus.INCOMPLETE,
                warnings=warnings,
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=request.end,
                fetched_at=now,
                errors=(error,),
            )

    def review_fill_cycle(self, anchor: ProcessActivityAnchor) -> FillCycleReviewDTO:
        now = self._clock.now()
        return read_fill_cycle(
            anchor,
            self._repository,
            now,
            lambda scope: self._read_effective_cycles(scope, as_of=now, complete_history=True),
        )

    def _read_effective_cycles(
        self,
        request: TradeCycleQueryInput,
        *,
        as_of: datetime,
        complete_history: bool,
        transactions: tuple[AccountTransaction, ...] | None = None,
        revision_cutoff: datetime | None = None,
    ) -> TradeCycleOverrideProjection:
        if transactions is None:
            transactions = self._repository.list(
                providers=request.providers,
                account_refs=request.account_refs,
                instrument_ids=request.instrument_ids,
                start=None,
                end=request.end,
                limit=None,
            )
        earliest_by_account: dict[tuple[VendorId, str], datetime] = {}
        for item in transactions:
            key = (item.provider, item.account_ref)
            boundary = min(request.start, item.occurred_at) if request.start else item.occurred_at
            earliest_by_account[key] = min(earliest_by_account.get(key, boundary), boundary)
        coverage = self._repository.list_coverage(
            account_keys=tuple(sorted(earliest_by_account)),
            limit=500,
        )
        covered = set()
        for receipt in coverage:
            key = (receipt.provider, receipt.account_ref)
            earliest = earliest_by_account.get(key)
            if (
                earliest is not None
                and receipt.status is AccountActivityCoverageStatus.COMPLETE
                and receipt.effective_start <= earliest
                and receipt.effective_end >= as_of
            ):
                covered.add(key)
        coverage_complete = bool(earliest_by_account) and earliest_by_account.keys() <= covered
        coverage_status = (
            AccountActivityCoverageStatus.COMPLETE
            if coverage_complete
            else AccountActivityCoverageStatus.INCOMPLETE
        )
        coverage_warnings = () if coverage_complete else ("TRADE_CYCLE_COVERAGE_INCOMPLETE",)
        projection = self._trade_cycles.calculate(
            transactions=transactions,
            as_of=as_of,
            coverage_status=coverage_status,
            start=None if complete_history else request.start,
            limit=None if complete_history else request.limit,
            coverage_warning_codes=coverage_warnings,
        )
        now = self._clock.now()
        read_at = min(revision_cutoff, now) if revision_cutoff is not None else now
        latest = self._cycle_annotations(projection, request, as_of=read_at)
        return self._effective_cycles(
            self._classify_cycles(projection, latest=latest), as_of=read_at
        )

    def get_trade_cycles(
        self, request: TradeCycleQueryInput, *, complete_history: bool = False
    ) -> ToolEnvelope[TradeCycleProjectionDTO]:
        """Project long-only Trade Cycles from durable activities only."""
        return self._trade_cycles_envelope(request, complete_history=complete_history)

    def _trade_cycles_envelope(
        self,
        request: TradeCycleQueryInput,
        *,
        complete_history: bool,
        transactions: tuple[AccountTransaction, ...] | None = None,
        revision_cutoff: datetime | None = None,
    ) -> ToolEnvelope[TradeCycleProjectionDTO]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        as_of = request.end or self._clock.now()
        try:
            override_projection = self._read_effective_cycles(
                request, as_of=as_of, complete_history=complete_history, transactions=transactions,
                revision_cutoff=revision_cutoff,
            )
            projection = override_projection.algorithm_projection
            effective_projection = override_projection.effective_projection
            warnings = tuple(
                WarningInfo(
                    code=code,
                    message=_TRADE_CYCLE_WARNING_MESSAGES.get(
                        code, "Trade Cycle projection is incomplete."
                    ),
                    details={},
                )
                for code in effective_projection.warning_codes
            )
            data = TradeCycleProjectionDTO.from_domain(effective_projection).model_copy(
                update={
                    "algorithm_cycles": tuple(
                        TradeCycleDTO.from_domain(item) for item in projection.cycles
                    ),
                    "override_revisions": tuple(
                        TradeCycleOverrideRevisionDTO.from_domain(item).model_dump(mode="json")
                        for item in override_projection.applied_revisions
                    ),
                    "override_impacts": tuple(
                        TradeCycleOverrideImpactDTO.from_domain(item).model_dump(mode="json")
                        for item in override_projection.impacts
                    ),
                }
            )
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=data,
                degraded=bool(warnings),
                warnings=warnings,
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=as_of,
                fetched_at=self._clock.now(),
                errors=(error,),
            )

    def project_trade_cycles_for_override(
        self, request: TradeCycleQueryInput
    ) -> TradeCycleProjection:
        """Build the immutable algorithm projection used to validate a manual override."""

        transactions = self._repository.list(
            providers=request.providers,
            start=None,
            end=request.end,
            limit=None,
        )
        transactions = tuple(
            item
            for item in transactions
            if (not request.account_refs or item.account_ref in request.account_refs)
            and (not request.instrument_ids or item.instrument_id in request.instrument_ids)
        )
        projection = self._trade_cycles.calculate(
            transactions=transactions,
            as_of=request.end or self._clock.now(),
            coverage_status=AccountActivityCoverageStatus.INCOMPLETE,
            start=request.start,
            limit=request.limit,
            coverage_warning_codes=("TRADE_CYCLE_COVERAGE_INCOMPLETE",),
        )
        return self._classify_cycles(projection)

    def prepare_combined_transfer_free_return(
        self, request: CombinedReturnInput, *, cash_offset: int = 0,
    ) -> CombinedReturnBasis:
        accounts = resolve_saved_accounts(self._snapshots, request.accounts)
        require_distinct_real_accounts(accounts)
        now = self._clock.now()
        currencies = {account.base_currency for account in accounts}
        target = request.reference_currency
        end = min(account.account_as_of for account in accounts)
        start = datetime(end.astimezone(UTC).year, 1, 1, tzinfo=UTC)
        if any(a.account_as_of > now or a.fetched_at > now for a in accounts):
            raise DataContractError("Choose saved accounts visible at the read time")
        if (target is None and len(currencies) != 1) or (
            target is not None and not currencies <= REFERENCE_CURRENCIES
        ):
            raise DataContractError("Choose a reference currency for supported native currencies")
        selected = {(a.provider, a.account_ref): a for a in accounts}
        account_keys = tuple(selected)
        histories: dict[tuple[VendorId, str], list[AccountSnapshot]] = {
            key: [] for key in account_keys
        }
        for row in self._snapshots.list_account_histories(
            account_keys=account_keys, start=start, end=end,
        ):
            key = (row.provider, row.account_ref)
            account = selected[key]
            if row.fetched_at > now or (
                row.account_as_of == account.account_as_of
                and row.snapshot_id != account.snapshot_id
            ):
                continue
            if row.environment is not account.environment:
                raise DataContractError("Account environment changed in the window")
            histories[key].append(row)
        daily = self._daily_equity.list(
            account_refs=tuple(sorted({a.account_ref for a in accounts})),
            currencies=tuple(sorted(currencies)), start=start, end=end,
            source_snapshot_ids=tuple(
                row.snapshot_id for rows in histories.values() for row in rows
            ),
            include_superseded=True,
        ) if self._daily_equity is not None else None
        receipts = self._repository.list_coverage(
            account_keys=account_keys, start=start, end=end, limit=None,
        )
        activities = self._repository.list(
            providers=(), account_keys=account_keys, start=start, end=end, limit=None,
            kinds=RETURN_CASH_SCAN_KINDS,
        )
        basis = combined_transfer_free_basis(
            accounts, tuple(tuple(rows) for rows in histories.values()), daily, receipts,
            activities, now,
            start=start, end=end, reference_currency=target, cash_offset=cash_offset,
        )
        result = {
            **basis.result, "accounts": [a.model_dump(mode="json") for a in request.accounts],
            "currency": target or accounts[0].base_currency,
            "start": start, "end": end, "as_of": now,
            "execution_effect": False,
        }
        if target is not None:
            result["reference_currency"] = target
        return CombinedReturnBasis(result, basis.valuations)

    def _return_series_sources(self, request: PerformanceSeriesQueryInput) -> _ReturnSeriesSources:
        latest = tuple(
            item
            for item in self._snapshots.latest_accounts()
            if (not request.providers or item.provider in request.providers)
            and (not request.account_refs or item.account_ref in request.account_refs)
        )
        account_scopes = {(a.provider, a.environment, a.account_ref) for a in latest}
        account_refs = tuple(sorted({a.account_ref for a in latest}))
        account_keys = tuple(sorted({(a.provider, a.account_ref) for a in latest}))
        snapshots = tuple(
            source
            for source in self._snapshots.list_account_histories(
                account_keys=account_keys, start=request.start, end=request.end,
            )
            if (source.provider, source.environment, source.account_ref) in account_scopes
        )
        daily = (
            None
            if self._daily_equity is None
            else self._daily_equity.list(
                account_refs=request.account_refs or account_refs,
                start=request.start,
                end=request.end,
                include_superseded=True,
            )
        )
        receipts = (
            self._repository.list_coverage(
                providers=request.providers,
                account_refs=account_refs,
                limit=None,
                start=request.start,
                end=request.end,
            )
            if account_refs
            else ()
        )
        return _ReturnSeriesSources(
            identities=account_keys,
            snapshots=snapshots,
            daily=daily,
            receipts=receipts,
        )

    def read_return_evidence_series(
        self,
        request: PerformanceSeriesQueryInput,
        cash_activities: tuple[AccountTransaction, ...],
        *,
        transfer_free: bool,
    ) -> tuple[PerformanceSeriesDTO, ...]:
        """Verify valuation and cash sources using the same ledger rows shown in the evidence."""
        sources = self._return_series_sources(request)
        return build_return_series(
            self._performance_series,
            snapshots=sources.snapshots,
            daily=sources.daily,
            receipts=sources.receipts,
            activities=cash_activities,
            cycles=(),
            start=request.start,
            end=request.end,
            now=self._clock.now(),
            include_transfer_free_evidence=transfer_free,
        )

    def get_performance_series(
        self, request: PerformanceSeriesQueryInput,
    ) -> ToolEnvelope[PerformanceSeriesCollectionDTO]:
        """Calculate native-currency TWR/MWR/drawdown from durable facts only."""

        request_id = self._ids.new(EntityIdPrefix.REQ)
        try:
            sources = self._return_series_sources(request)
            cycle_transactions = self._repository.list(
                providers=request.providers,
                account_refs=request.account_refs,
                start=None,
                end=request.end,
                limit=None,
            )
            transactions = tuple(
                item for item in cycle_transactions if item.occurred_at >= request.start
            )
            now = self._clock.now()
            coverage_complete = bool(sources.identities) and all(
                any(
                    r.provider is provider
                    and r.account_ref == ref
                    and r.status is AccountActivityCoverageStatus.COMPLETE
                    and not r.gap_codes
                    and AccountTransactionKind.TRADE in r.supported_kinds
                    and r.effective_start <= request.start
                    and r.effective_end >= request.end
                    and r.fetched_at <= now
                    for r in sources.receipts
                )
                for provider, ref in sources.identities
            )
            cycle_projection = self._trade_cycles.calculate(
                transactions=cycle_transactions,
                as_of=request.end,
                coverage_status=(
                    AccountActivityCoverageStatus.COMPLETE
                    if coverage_complete
                    else AccountActivityCoverageStatus.INCOMPLETE
                ),
                start=request.start,
                limit=500,
                coverage_warning_codes=(
                    () if coverage_complete else ("TRADE_CYCLE_COVERAGE_INCOMPLETE",)
                ),
            )
            cycle_projection = self._classify_cycles(cycle_projection)
            effective_cycles = self._effective_cycles(cycle_projection)
            series = build_return_series(
                self._performance_series,
                snapshots=sources.snapshots,
                daily=sources.daily,
                receipts=sources.receipts,
                activities=transactions,
                cycles=effective_cycles.effective_projection.cycles,
                start=request.start,
                end=request.end,
                now=now,
            )
            warning_codes = {code for item in series for code in item.warning_codes}
            warning_codes.update(effective_cycles.effective_projection.warning_codes)
            if not series:
                warning_codes.add("PERFORMANCE_SERIES_INPUTS_UNAVAILABLE")
            warnings = tuple(
                WarningInfo(
                    code=code,
                    message=_PERFORMANCE_SERIES_WARNING_MESSAGES.get(
                        code, "Performance series is incomplete."
                    ),
                    details={},
                )
                for code in sorted(warning_codes)
            )
            return ToolEnvelope.success(
                request_id=request_id,
                market=None,
                as_of=request.end,
                fetched_at=self._clock.now(),
                freshness=Freshness.UNKNOWN,
                sources=(),
                data=PerformanceSeriesCollectionDTO(series=series),
                degraded=bool(warnings),
                warnings=warnings,
            )
        except Exception as exc:  # noqa: BLE001
            error = (
                to_error_info(exc, self._redactor)
                if isinstance(exc, TradingPartnerError)
                else to_error_info_from_exception(exc, self._redactor)
            )
            return ToolEnvelope.failure(
                request_id=request_id,
                market=None,
                as_of=request.end,
                fetched_at=self._clock.now(),
                errors=(error,),
            )
