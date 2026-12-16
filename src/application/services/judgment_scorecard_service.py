"""Deterministic Thesis Judgment Scorecard S1 orchestration."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import datetime
from typing import TypeVar

from application.dto.error_mapper import to_error_info_from_exception
from application.dto.judgment_scorecard import (
    JudgmentScorecardHistoryDTO,
    JudgmentScorecardHistoryInput,
    JudgmentScorecardRunDTO,
)
from application.dto.tool_envelope import ToolEnvelope, WarningInfo
from application.ports.catalyst_agenda_repository import CatalystAgendaRepository
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.judgment_scorecard_repository import JudgmentScorecardRepository
from application.ports.monitor_repository import MonitorRepository
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.ports.trade_retro_repository import TradeRetroRepository
from application.services._research_support import UowFactory
from application.services.evidence_cohorts import reviewed_impact_cohort
from application.services.plan_monitor_coverage import plan_monitor_coverage
from application.services.scorecard_catalysts import catalyst_outcome_calibration
from domain.common.enums import DecisionType, EvidenceStance, Freshness, InvalidationStatus
from domain.common.errors import DataContractError, IdempotencyConflict
from domain.common.ids import EntityIdPrefix
from domain.research.models import (
    Assumption,
    DecisionRecord,
    Evidence,
    EvidenceAssessment,
    InvalidationCondition,
    ThesisRevision,
)
from domain.retro.enums import TradeRetroStatus
from domain.scorecard.enums import ScorecardDimensionStatus, ScorecardStatus
from domain.scorecard.models import (
    JUDGMENT_SCORECARD_ALGORITHM_VERSION,
    JUDGMENT_SCORECARD_SCHEMA_VERSION,
    JudgmentScorecardRun,
    ScorecardDimension,
    ScorecardSourceRef,
    scorecard_input_fingerprint,
)
from domain.trade_plan.models import TradePlan

_ACTION_INTENTS = frozenset(
    {
        DecisionType.INITIATE_INTENT,
        DecisionType.ADD_INTENT,
        DecisionType.REDUCE_INTENT,
        DecisionType.EXIT_INTENT,
    }
)
_T = TypeVar("_T")

class JudgmentScorecardService:
    def __init__(
        self,
        repository: JudgmentScorecardRepository,
        catalyst_agenda_repository: CatalystAgendaRepository,
        research_uow_factory: UowFactory,
        monitor_repository: MonitorRepository,
        trade_retro_repository: TradeRetroRepository,
        clock: Clock,
        id_generator: IdGenerator,
        secret_redactor: SecretRedactor,
    ) -> None:
        self._repository = repository
        self._agendas = catalyst_agenda_repository
        self._uow_factory = research_uow_factory
        self._monitors = monitor_repository
        self._retros = trade_retro_repository
        self._clock = clock
        self._ids = id_generator
        self._redactor = secret_redactor

    def run(
        self, subject_id: str, thesis_id: str, idempotency_key: str
    ) -> ToolEnvelope[JudgmentScorecardRunDTO]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        generated_at = self._clock.now()
        try:
            existing = self._repository.get_by_idempotency_key(idempotency_key)
            if existing is not None:
                if existing.subject_id != subject_id or existing.thesis_id != thesis_id:
                    raise IdempotencyConflict("Judgment Scorecard idempotency key was reused")
                return self._success(
                    request_id,
                    existing.generated_at,
                    JudgmentScorecardRunDTO.from_domain(existing),
                    ("DUPLICATE_IDEMPOTENCY_KEY",),
                )
            with self._uow_factory() as uow:
                subject = uow.subjects.get(subject_id)
                thesis = uow.theses.get(thesis_id)
                if thesis.subject_id != subject_id:
                    raise DataContractError("thesis does not belong to subject")
                revision = uow.revisions.get(thesis.latest_revision_id)
                if revision.thesis_id != thesis_id or revision.subject_id != subject_id:
                    raise DataContractError("latest Thesis revision is outside requested scope")
                dimensions = self._dimensions(
                    uow,
                    subject_id=subject_id,
                    primary_instrument_id=getattr(subject, "primary_instrument_id", None),
                    thesis_id=thesis_id,
                    revision=revision,
                    as_of=generated_at,
                )
                fingerprint = scorecard_input_fingerprint(
                    {
                        "subject_id": subject_id,
                        "thesis_id": thesis_id,
                        "thesis_revision_id": revision.revision_id,
                        "thesis_revision_no": revision.revision_no,
                        "generated_at": generated_at.isoformat(),
                        "dimensions": [
                            {
                                "code": item.code,
                                "status": item.status.value,
                                "result_code": item.result_code,
                                "facts": item.facts,
                                "source_refs": [
                                    (ref.kind, ref.entity_id, ref.version)
                                    for ref in item.source_refs
                                ],
                            }
                            for item in dimensions
                        ],
                        "catalyst_agenda": {
                            "dimension_code": "CATALYST_OUTCOME_CALIBRATION",
                            "result_code": next(
                                item.result_code
                                for item in dimensions
                                if item.code == "CATALYST_OUTCOME_CALIBRATION"
                            ),
                            "status": next(
                                item.status.value
                                for item in dimensions
                                if item.code == "CATALYST_OUTCOME_CALIBRATION"
                            ),
                            "facts": next(
                                item.facts
                                for item in dimensions
                                if item.code == "CATALYST_OUTCOME_CALIBRATION"
                            ),
                            "source_refs": [
                                (ref.kind, ref.entity_id, ref.version)
                                for ref in next(
                                    item.source_refs
                                    for item in dimensions
                                    if item.code == "CATALYST_OUTCOME_CALIBRATION"
                                )
                            ],
                        },
                    }
                )
                status = self._overall_status(dimensions)
                warning_codes = self._warning_codes(status, dimensions)
                value = JudgmentScorecardRun(
                    scorecard_id=self._ids.new(EntityIdPrefix.SCORECARD),
                    subject_id=subject_id,
                    subject_title=subject.title,
                    thesis_id=thesis_id,
                    thesis_title=thesis.title,
                    thesis_revision_id=revision.revision_id,
                    thesis_revision_no=revision.revision_no,
                    generated_at=generated_at,
                    status=status,
                    dimensions=dimensions,
                    warning_codes=warning_codes,
                    input_fingerprint=fingerprint,
                    idempotency_key=idempotency_key,
                    algorithm_version=JUDGMENT_SCORECARD_ALGORITHM_VERSION,
                    schema_version=JUDGMENT_SCORECARD_SCHEMA_VERSION,
                )
            self._repository.append(value)
            return self._success(
                request_id,
                generated_at,
                JudgmentScorecardRunDTO.from_domain(value),
                tuple(WarningInfo(code=code, message=code) for code in warning_codes),
            )
        except Exception as exc:  # noqa: BLE001
            return self._failure(request_id, generated_at, exc)

    def history(
        self, request: JudgmentScorecardHistoryInput
    ) -> ToolEnvelope[JudgmentScorecardHistoryDTO]:
        request_id = self._ids.new(EntityIdPrefix.REQ)
        as_of = self._clock.now()
        try:
            values, total = self._repository.list(
                subject_id=request.subject_id,
                thesis_id=request.thesis_id,
                limit=request.limit,
                offset=request.offset,
                outcome=request.outcome,
            )
            data = JudgmentScorecardHistoryDTO(
                runs=tuple(JudgmentScorecardRunDTO.from_domain(item) for item in values),
                outcome_codes=self._repository.outcome_codes(
                    request.subject_id, request.thesis_id,
                ),
                total=total,
                has_more=request.offset + len(values) < total,
            )
            return self._success(request_id, as_of, data, ())
        except Exception as exc:  # noqa: BLE001
            return self._failure(request_id, as_of, exc)

    def _dimensions(
        self,
        uow: ResearchUnitOfWork,
        *,
        subject_id: str,
        primary_instrument_id: str | None,
        thesis_id: str,
        revision: ThesisRevision,
        as_of: datetime,
    ) -> tuple[ScorecardDimension, ...]:
        revision_id = revision.revision_id
        revision_no = revision.revision_no
        revision_ref = ScorecardSourceRef("THESIS_REVISION", revision_id, revision_no)
        assumptions = uow.assumptions.list_by_revision(thesis_id, revision_no)
        invalidations = uow.invalidations.list_by_revision(thesis_id, revision_no)
        assessments = tuple(
            item
            for item in uow.evidence_assessments.list_for_thesis(thesis_id, as_of=as_of)
            if item.thesis_revision_id == revision_id
        )
        latest_assessments = self._latest_assessments(assessments)
        evidence = uow.evidence.get_many(tuple(item.evidence_id for item in latest_assessments))
        decisions = uow.decisions.list_by_subject(subject_id, as_of=as_of)
        plan = uow.trade_plans.get_current_by_subject(subject_id)
        if plan is not None and plan.thesis_id != thesis_id:
            plan = None
        plan_versions = uow.trade_plans.list_versions(plan.plan_id) if plan is not None else ()

        impact = reviewed_impact_cohort(
            uow,
            subject_id,
            revision_id,
            as_of,
            {item.evidence_id for item in latest_assessments},
        )
        balance = self._evidence_balance(latest_assessments, evidence, revision_ref)
        balance = replace(
            balance,
            status=(
                ScorecardDimensionStatus.PARTIAL
                if impact["coverage"] != "COMPLETE" or impact["missing_sources"]
                else balance.status
            ),
            summary=balance.summary + " Assessment stance and reviewed Impact links are separate "
            "cohorts at the run cutoff; counts must not be added or treated as a quality score.",
            facts=balance.facts
            + (
                ("ASSESSMENT_DISTINCT_EVIDENCE_COUNT", str(len(latest_assessments))),
                ("COHORT_CUTOFF", as_of.isoformat()),
                ("IMPACT_COVERAGE", impact["coverage"]),
                *tuple(
                    (
                        "IMPACT_" + stance.upper() + "_LINK_COUNT",
                        str(impact.get("stances", {}).get(stance, "UNKNOWN")),
                    )
                    for stance in ("supports", "contradicts", "uncertain")
                ),
                *tuple(
                    (
                        "IMPACT_" + key.upper(),
                        str(impact[key]) if impact[key] is not None else "UNKNOWN",
                    )
                    for key in (
                        "link_count",
                        "source_count",
                        "overlap_with_assessments",
                        "missing_sources",
                    )
                ),
            ),
            limitation_codes=balance.limitation_codes
            + (("IMPACT_COHORT_INCOMPLETE",) if impact["coverage"] != "COMPLETE" else ())
            + (("IMPACT_SOURCE_UNAVAILABLE",) if impact["missing_sources"] else ())
            + (("IMPACT_REFS_TRUNCATED",) if len(impact["refs"]) > 40 else ()),
            source_refs=balance.source_refs
            + tuple(
                ScorecardSourceRef("EVIDENCE_IMPACT", ref["impact_id"], ref["version"])
                for ref in impact["refs"][:40]
            ),
        )
        return (
            self._revision_definition(revision, revision_ref, assumptions, invalidations),
            balance,
            self._evidence_recency(latest_assessments, evidence, revision_ref, as_of),
            self._assumption_outcome(assumptions, revision_ref),
            self._invalidation_outcome(invalidations, revision_ref),
            self._plan_monitor_coverage(plan, revision_ref),
            self._plan_before_action_intent(plan_versions, decisions, revision_ref),
            self._trade_retro_discipline(plan, revision_ref),
            catalyst_outcome_calibration(
                uow,
                self._agendas.list_visible(as_of=as_of),
                subject_id=subject_id,
                primary_instrument_id=primary_instrument_id,
                thesis_id=thesis_id,
                latest_assessments=latest_assessments,
                revision_ref=revision_ref,
                as_of=as_of,
            ),
        )

    @staticmethod
    def _latest_assessments(
        assessments: Iterable[EvidenceAssessment],
    ) -> tuple[EvidenceAssessment, ...]:
        latest: dict[str, EvidenceAssessment] = {}
        for item in assessments:
            current = latest.get(item.evidence_id)
            if current is None or item.assessed_at > current.assessed_at:
                latest[item.evidence_id] = item
        return tuple(sorted(latest.values(), key=lambda value: value.evidence_id))

    @staticmethod
    def _revision_definition(
        revision: ThesisRevision,
        revision_ref: ScorecardSourceRef,
        assumptions: tuple[Assumption, ...],
        invalidations: tuple[InvalidationCondition, ...],
    ) -> ScorecardDimension:
        statement = revision.statement
        rationale = revision.rationale
        has_definition = bool(statement.strip() and rationale.strip())
        limitations = () if has_definition else ("REVISION_DEFINITION_MISSING",)
        return ScorecardDimension(
            code="REVISION_DEFINITION_COVERAGE",
            status=(
                ScorecardDimensionStatus.EVALUATED
                if has_definition
                else ScorecardDimensionStatus.PARTIAL
            ),
            result_code="DEFINED" if has_definition else "INCOMPLETE",
            title="Thesis revision definition",
            summary=(
                "The exact Thesis revision has a statement and rationale."
                if has_definition
                else "The exact Thesis revision is missing a bounded statement or rationale."
            ),
            facts=(
                ("REVISION_NO", str(revision.revision_no)),
                ("ASSUMPTION_COUNT", str(len(assumptions))),
                ("INVALIDATION_COUNT", str(len(invalidations))),
            ),
            source_refs=(revision_ref,),
            limitation_codes=limitations,
        )

    @staticmethod
    def _evidence_balance(
        assessments: tuple[EvidenceAssessment, ...],
        evidence: tuple[Evidence, ...],
        revision_ref: ScorecardSourceRef,
    ) -> ScorecardDimension:
        if not assessments:
            return ScorecardDimension(
                code="REVISION_EVIDENCE_BALANCE",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_EXACT_REVISION_ASSESSMENTS",
                title="Evidence balance",
                summary="No evidence assessments are linked to this exact Thesis revision.",
                source_refs=(revision_ref,),
                limitation_codes=("NO_EXACT_REVISION_ASSESSMENTS",),
            )
        stances = {item.stance for item in assessments}
        has_support = EvidenceStance.SUPPORTS in stances
        has_contradict = EvidenceStance.CONTRADICTS in stances
        if has_support and has_contradict:
            result = "MIXED"
        elif has_support:
            result = "SUPPORTS"
        elif has_contradict:
            result = "CONTRADICTS"
        elif EvidenceStance.NEUTRAL in stances:
            result = "NEUTRAL"
        else:
            result = "UNCERTAIN"
        status = (
            ScorecardDimensionStatus.PARTIAL
            if result == "UNCERTAIN"
            else ScorecardDimensionStatus.EVALUATED
        )
        evidence_cap = 40
        capped_evidence = evidence[:evidence_cap]
        balance_limitations = ("EVIDENCE_REFS_TRUNCATED",) if len(evidence) > evidence_cap else ()
        return ScorecardDimension(
            code="REVISION_EVIDENCE_BALANCE",
            status=status,
            result_code=result,
            title="Evidence balance",
            summary=f"Latest assessments for this revision are {result.lower()}.",
            facts=(("ASSESSMENT_COUNT", str(len(assessments))),),
            source_refs=(
                revision_ref,
                *tuple(
                    ScorecardSourceRef("EVIDENCE", item.evidence_id) for item in capped_evidence
                ),
            ),
            limitation_codes=balance_limitations
            + (("UNCERTAIN_STANCE",) if result == "UNCERTAIN" else ()),
        )

    @staticmethod
    def _evidence_recency(
        assessments: tuple[EvidenceAssessment, ...],
        evidence: tuple[Evidence, ...],
        revision_ref: ScorecardSourceRef,
        as_of: datetime,
    ) -> ScorecardDimension:
        if not assessments:
            return ScorecardDimension(
                code="EVIDENCE_RECENCY",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_EXACT_REVISION_EVIDENCE",
                title="Evidence recency",
                summary="No assessed Evidence is available for this revision age calculation; "
                "reviewed Impact sources are a separate cohort.",
                source_refs=(revision_ref,),
                limitation_codes=("NO_EXACT_REVISION_EVIDENCE",),
            )
        evidence_cap = 10
        capped_assessments = assessments[:evidence_cap]
        capped_evidence = evidence[:evidence_cap]
        facts: list[tuple[str, str]] = []
        refs: list[ScorecardSourceRef] = [revision_ref]
        for index, (assessment, item) in enumerate(
            zip(capped_assessments, capped_evidence, strict=True), 1
        ):
            observed_at = item.observed_at
            age = max(0, int((as_of - observed_at).total_seconds()))
            facts.extend(
                (
                    (f"EVIDENCE_{index}_OBSERVED_AT", observed_at.isoformat()),
                    (f"EVIDENCE_{index}_ASSESSED_AT", assessment.assessed_at.isoformat()),
                    (f"EVIDENCE_{index}_AGE_SECONDS", str(age)),
                )
            )
            refs.append(ScorecardSourceRef("EVIDENCE", item.evidence_id))
        return ScorecardDimension(
            code="EVIDENCE_RECENCY",
            status=ScorecardDimensionStatus.EVALUATED,
            result_code="OBSERVED_AGE_REPORTED",
            title="Evidence recency",
            summary=(
                "Observed and assessed timestamps are reported without a subjective "
                "freshness threshold."
            ),
            facts=tuple(facts),
            source_refs=tuple(refs),
            limitation_codes=(
                ("EVIDENCE_RECENCY_TRUNCATED",) if len(assessments) > evidence_cap else ()
            ),
        )

    @staticmethod
    def _assumption_outcome(
        assumptions: tuple[Assumption, ...], revision_ref: ScorecardSourceRef
    ) -> ScorecardDimension:
        return ScorecardDimension(
            code="ASSUMPTION_OUTCOME",
            status=ScorecardDimensionStatus.NOT_EVALUATED,
            result_code="NO_ASSUMPTION_EVIDENCE_LINK",
            title="Assumption outcome",
            summary="Assumptions are present, but S0 has no assumption-to-evidence outcome link.",
            facts=(("ASSUMPTION_COUNT", str(len(assumptions))),),
            source_refs=(revision_ref,),
            limitation_codes=("ASSUMPTION_EVIDENCE_LINK_UNAVAILABLE",),
        )

    @staticmethod
    def _invalidation_outcome(
        invalidations: tuple[InvalidationCondition, ...], revision_ref: ScorecardSourceRef
    ) -> ScorecardDimension:
        triggered = tuple(
            item for item in invalidations if item.status is InvalidationStatus.TRIGGERED
        )
        checked = tuple(item for item in invalidations if item.last_checked_at is not None)
        if triggered:
            status = ScorecardDimensionStatus.EVALUATED
            result = "TRIGGERED"
            limitation_codes: tuple[str, ...] = ()
        elif checked:
            status = ScorecardDimensionStatus.PARTIAL
            result = "CURRENT_STATE_ONLY"
            limitation_codes = ("HISTORICAL_INVALIDATION_OUTCOME_UNAVAILABLE",)
        else:
            status = ScorecardDimensionStatus.NOT_EVALUATED
            result = "NEVER_CHECKED"
            limitation_codes = ("INVALIDATION_NEVER_CHECKED",)
        refs = (revision_ref,) + tuple(
            ScorecardSourceRef("INVALIDATION", item.invalidation_id) for item in invalidations
        )
        return ScorecardDimension(
            code="THESIS_INVALIDATION_OUTCOME",
            status=status,
            result_code=result,
            title="Thesis invalidation outcome",
            summary=(
                "At least one current invalidation condition is triggered."
                if triggered
                else (
                    "Only current invalidation state is available; historical outcome "
                    "is not inferred."
                )
                if checked
                else "No invalidation condition has a recorded check."
            ),
            facts=(("INVALIDATION_COUNT", str(len(invalidations))),),
            source_refs=refs,
            limitation_codes=limitation_codes,
        )

    def _plan_monitor_coverage(
        self, plan: TradePlan | None, revision_ref: ScorecardSourceRef
    ) -> ScorecardDimension:
        if plan is None:
            return ScorecardDimension(
                code="PLAN_MONITOR_COVERAGE",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_TRADE_PLAN",
                title="Trade Plan monitor coverage",
                summary="No current Trade Plan is available for this Research Subject.",
                source_refs=(revision_ref,),
                limitation_codes=("NO_TRADE_PLAN",),
            )
        coverage = plan_monitor_coverage(plan, self._monitors, as_of=self._clock.now())
        monitorable = tuple(c for c in coverage.conditions if c.state != "MANUAL")
        manual = tuple(c for c in coverage.conditions if c.state == "MANUAL")
        matched_codes = {c.condition_code for c in monitorable if c.configured}
        observed_codes = {c.condition_code for c in monitorable if c.observed}
        refs = [revision_ref, *coverage.source_refs]
        total = len(monitorable)
        limitations: tuple[str, ...]
        facts = (
            ("MONITORABLE_CONDITION_COUNT", str(total)),
            ("MATCHED_CONDITION_COUNT", str(len(matched_codes))),
            ("OBSERVED_CONDITION_COUNT", str(len(observed_codes))),
            ("MANUAL_CONDITION_COUNT", str(len(manual))),
            ("UNAVAILABLE_CONDITION_COUNT", str(sum(c.unavailable for c in monitorable))),
        )
        if total == 0:
            status = ScorecardDimensionStatus.NOT_EVALUATED
            result = "NO_MONITORABLE_CONDITIONS"
            limitations = ("NO_MONITORABLE_CONDITIONS",)
        elif (
            len(matched_codes) == total
            and len(observed_codes) == total
            and not manual
            and not coverage.unavailable
        ):
            status = ScorecardDimensionStatus.EVALUATED
            result = "COVERED"
            limitations = ()
        else:
            status = ScorecardDimensionStatus.PARTIAL
            result = "INCOMPLETE"
            limitations = ("MANUAL_OR_UNOBSERVED_CONDITIONS",)
        return ScorecardDimension(
            code="PLAN_MONITOR_COVERAGE",
            status=status,
            result_code=result,
            title="Trade Plan monitor coverage",
            summary=(
                "Exact Trade Plan conditions are compared with exact bound Monitor "
                "versions and latest observations."
            ),
            facts=facts,
            source_refs=tuple(refs),
            limitation_codes=limitations,
        )

    @staticmethod
    def _plan_before_action_intent(
        plan_versions: tuple[TradePlan, ...],
        decisions: tuple[DecisionRecord, ...],
        revision_ref: ScorecardSourceRef,
    ) -> ScorecardDimension:
        if not plan_versions:
            return ScorecardDimension(
                code="PLAN_BEFORE_ACTION_INTENT",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_TRADE_PLAN",
                title="Plan before action intent",
                summary="No Trade Plan exists for a before-intent ordering check.",
                source_refs=(revision_ref,),
                limitation_codes=("NO_TRADE_PLAN",),
            )
        action_decisions = tuple(
            item for item in decisions if item.decision_type in _ACTION_INTENTS
        )
        refs = (revision_ref,) + tuple(
            ScorecardSourceRef("TRADE_PLAN", plan.plan_id, plan.version) for plan in plan_versions
        )
        if not action_decisions:
            return ScorecardDimension(
                code="PLAN_BEFORE_ACTION_INTENT",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_ACTION_INTENT",
                title="Plan before action intent",
                summary="No action intent is recorded; this dimension does not infer an execution.",
                source_refs=refs,
                limitation_codes=("NO_ACTION_INTENT",),
            )

        def eligible(item: DecisionRecord) -> TradePlan | None:
            candidates = tuple(
                plan
                for plan in plan_versions
                if plan.status.value == "ACTIVE"
                and plan.created_at <= item.decided_at
                and plan.valid_from <= item.decided_at
                and (plan.valid_until is None or item.decided_at < plan.valid_until)
            )
            return max(candidates, key=lambda plan: plan.version) if candidates else None

        before = tuple(item for item in action_decisions if eligible(item) is not None)
        status = (
            ScorecardDimensionStatus.EVALUATED
            if len(before) == len(action_decisions)
            else ScorecardDimensionStatus.PARTIAL
        )
        result = (
            "INTENT_AFTER_PLAN"
            if status is ScorecardDimensionStatus.EVALUATED
            else "INTENT_ORDER_UNCLEAR"
        )
        return ScorecardDimension(
            code="PLAN_BEFORE_ACTION_INTENT",
            status=status,
            result_code=result,
            title="Plan before action intent",
            summary=(
                "Action intents are checked against the exact Trade Plan creation time; "
                "fills are not inferred."
            ),
            facts=(("ACTION_INTENT_COUNT", str(len(action_decisions))),),
            source_refs=refs
            + tuple(ScorecardSourceRef("DECISION", item.decision_id) for item in action_decisions),
            limitation_codes=(
                "EXECUTION_RECORD_NOT_EVALUATED",
                *(
                    ("ACTION_INTENT_NOT_PRECEDED_BY_ACTIVE_PLAN",)
                    if len(before) != len(action_decisions)
                    else ()
                ),
            ),
        )

    def _trade_retro_discipline(
        self, plan: TradePlan | None, revision_ref: ScorecardSourceRef
    ) -> ScorecardDimension:
        if plan is None:
            return ScorecardDimension(
                code="TRADE_RETRO_DISCIPLINE",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_TRADE_PLAN",
                title="Trade Retro discipline",
                summary="No Trade Plan exists for a plan-tagged retro finding check.",
                source_refs=(revision_ref,),
                limitation_codes=("NO_TRADE_PLAN",),
            )
        runs = self._retros.list_runs(limit=100)
        matching = tuple(
            run for run in runs if any(item.plan_id == plan.plan_id for item in run.findings)
        )
        refs = (revision_ref, ScorecardSourceRef("TRADE_PLAN", plan.plan_id, plan.version)) + tuple(
            ScorecardSourceRef("TRADE_RETRO", run.run_id) for run in matching
        )
        if not matching:
            return ScorecardDimension(
                code="TRADE_RETRO_DISCIPLINE",
                status=ScorecardDimensionStatus.NOT_EVALUATED,
                result_code="NO_PLAN_TAGGED_FINDINGS",
                title="Trade Retro discipline",
                summary=(
                    "No immutable Trade Retro finding is tagged to this Trade Plan; "
                    "this is not a pass."
                ),
                source_refs=refs,
                limitation_codes=("NO_PLAN_TAGGED_RETRO_FINDING",),
            )
        limitations: tuple[str, ...]
        if any(run.status is TradeRetroStatus.INCOMPLETE for run in matching):
            status = ScorecardDimensionStatus.PARTIAL
            result = "INCOMPLETE_RETRO"
            limitations = ("TRADE_RETRO_INCOMPLETE",)
        else:
            status = ScorecardDimensionStatus.EVALUATED
            result = "PLAN_TAGGED_FINDINGS_REUSED"
            limitations = tuple()
        return ScorecardDimension(
            code="TRADE_RETRO_DISCIPLINE",
            status=status,
            result_code=result,
            title="Trade Retro discipline",
            summary=(
                "Only immutable, plan-tagged Trade Retro findings are reused; no new "
                "execution judgment is inferred."
            ),
            facts=(("MATCHING_RETRO_RUN_COUNT", str(len(matching))),),
            source_refs=refs,
            limitation_codes=limitations,
        )

    @staticmethod
    def _overall_status(dimensions: tuple[ScorecardDimension, ...]) -> ScorecardStatus:
        statuses = {item.status for item in dimensions}
        if statuses == {ScorecardDimensionStatus.EVALUATED}:
            return ScorecardStatus.COMPLETE
        if statuses == {ScorecardDimensionStatus.NOT_EVALUATED}:
            return ScorecardStatus.NOT_EVALUATED
        return ScorecardStatus.PARTIAL

    @staticmethod
    def _warning_codes(
        status: ScorecardStatus, dimensions: tuple[ScorecardDimension, ...]
    ) -> tuple[str, ...]:
        codes: list[str] = []
        if status is ScorecardStatus.PARTIAL:
            codes.append("JUDGMENT_SCORECARD_PARTIAL")
        if status is ScorecardStatus.NOT_EVALUATED:
            codes.append("JUDGMENT_SCORECARD_NOT_EVALUATED")
        for item in dimensions:
            codes.extend(item.limitation_codes)
        return tuple(dict.fromkeys(codes))

    @staticmethod
    def _success(
        request_id: str,
        as_of: datetime,
        data: _T,
        warnings: tuple[WarningInfo | str, ...],
    ) -> ToolEnvelope[_T]:
        normalized = tuple(
            warning
            if isinstance(warning, WarningInfo)
            else WarningInfo(code=warning, message=warning)
            for warning in warnings
        )
        return ToolEnvelope.success(
            request_id=request_id,
            market=None,
            as_of=as_of,
            fetched_at=as_of,
            freshness=Freshness.FRESH,
            sources=(),
            data=data,
            degraded=bool(normalized),
            warnings=normalized,
        )

    def _failure(self, request_id: str, as_of: datetime, exc: BaseException) -> ToolEnvelope[_T]:
        error = to_error_info_from_exception(exc, self._redactor)
        return ToolEnvelope.failure(
            request_id=request_id,
            market=None,
            as_of=as_of,
            fetched_at=as_of,
            freshness=Freshness.UNKNOWN,
            sources=(),
            errors=(error,),
            degraded=True,
        )
