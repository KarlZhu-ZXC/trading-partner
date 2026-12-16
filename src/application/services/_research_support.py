"""Shared helpers for Phase 1B research application services."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta

from application.dto.error_mapper import to_error_info, to_error_info_from_exception
from application.dto.research import (
    AssumptionDTO,
    CandidateRevisionDTO,
    InvalidationConditionDTO,
    OpenQuestionDTO,
    ResearchStateDTO,
    ResearchSubjectDTO,
    ThesisDTO,
    ThesisRevisionDTO,
    WatchlistItemDTO,
    candidate_payload_to_json,
    parse_candidate_payload,
    payloads_equal_json,
)
from application.dto.research_links import EvidenceImpactDTO
from application.dto.tool_envelope import (
    DUPLICATE_IDEMPOTENCY_KEY,
    ToolEnvelope,
    WarningInfo,
)
from application.dto.trade_plan import TradePlanDTO
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from domain.common.actor import ActorContext
from domain.common.enums import (
    CandidateKind,
    CandidateStatus,
    ConfirmationMode,
    Freshness,
    ThesisStatus,
)
from domain.common.errors import (
    ConfirmerMismatch,
    DuplicateIdempotencyKey,
    InputValidationError,
    TradingPartnerError,
    UnauthorizedReviewer,
)
from domain.common.ids import EntityIdPrefix
from domain.research.models import (
    Assumption,
    CandidateThesisRevision,
    DecisionRecord,
    InvalidationCondition,
    ThesisRevision,
)

UowFactory = Callable[[], ResearchUnitOfWork]

CANDIDATE_TTL = timedelta(days=7)

CONFIRM_REVIEWERS = frozenset({"user", "external_agent"})
CODEX_ACTOR = "codex"


def current_decisions(decisions: tuple[DecisionRecord, ...]) -> tuple[DecisionRecord, ...]:
    """Keep independent Decisions until a record explicitly supersedes them."""
    superseded = {
        item.supersedes_decision_id
        for item in decisions
        if item.supersedes_decision_id is not None
    }
    return tuple(item for item in decisions if item.decision_id not in superseded)


def normalize_idempotency_key(key: str) -> str:
    normalized = key.strip().lower()
    if not normalized or len(normalized) > 128:
        raise InputValidationError(
            "idempotency_key must be 1..128 characters after strip/lower",
            details={"length": len(normalized)},
        )
    return normalized


def require_confirm_reviewer(
    reviewed_by: str,
    *,
    action: str,
    actor_context: ActorContext | None = None,
) -> ActorContext:
    actor = reviewed_by.strip()
    if actor not in CONFIRM_REVIEWERS:
        raise UnauthorizedReviewer(
            f"{action} requires reviewed_by in {{user, external_agent}}; got {actor!r}",
            details={"reviewed_by": actor, "action": action},
        )
    context = actor_context or ActorContext.caller_asserted(
        actor, request_id=f"caller-asserted:{action}"
    )
    if context.actor_type.value != actor:
        raise ConfirmerMismatch(
            "confirmed_by does not match the transport actor",
            details={
                "confirmed_by": actor,
                "actor_type": context.actor_type.value,
                "assurance": context.assurance.value,
                "action": action,
            },
        )
    return context


def actor_audit_fields(context: ActorContext) -> dict[str, str]:
    """Stable, non-secret actor fields for append-only audit payloads."""
    fields = {
        "actor_type": context.actor_type.value,
        "actor_principal_id": context.principal_id,
        "actor_assurance": context.assurance.value,
        "submitted_via": context.submitted_via.value,
    }
    if context.authorization_note is not None:
        # Avoid secret-key redactors treating the word "authorization" as a
        # credential field while still value-redacting any actual secret patterns.
        fields["user_instruction"] = context.authorization_note.strip()
    return fields


def envelope_success[T](
    *,
    request_id: str,
    clock: Clock,
    data: T,
    warnings: tuple[WarningInfo, ...] = (),
) -> ToolEnvelope[T]:
    now = clock.now()
    return ToolEnvelope.success(
        request_id=request_id,
        market=None,
        as_of=now,
        fetched_at=now,
        freshness=Freshness.FRESH,
        sources=(),
        data=data,
        degraded=bool(warnings),
        warnings=warnings,
    )


class ResearchCall:
    """One request identity shared by the audit row and either outcome."""

    __slots__ = ("request_id", "_clock", "_redactor")

    def __init__(self, ids: IdGenerator, clock: Clock, redactor: SecretRedactor) -> None:
        self.request_id = ids.new(EntityIdPrefix.REQ)
        self._clock = clock
        self._redactor = redactor

    def success[T](self, data: T, *, warnings: tuple[WarningInfo, ...] = ()) -> ToolEnvelope[T]:
        return envelope_success(
            request_id=self.request_id, clock=self._clock, data=data, warnings=warnings,
        )

    def failure[T](self, exc: BaseException) -> ToolEnvelope[T]:
        now = self._clock.now()
        if isinstance(exc, TradingPartnerError):
            err = to_error_info(exc, self._redactor)
        else:
            err = to_error_info_from_exception(exc, self._redactor)
        return ToolEnvelope.failure(
            request_id=self.request_id, market=None, as_of=now, fetched_at=now,
            freshness=Freshness.UNKNOWN, sources=(), errors=(err,), degraded=True,
        )


class ResearchService:
    """Common ports only. Each operation owns its unit of work and commit boundary."""

    def __init__(
        self, uow_factory: UowFactory, clock: Clock,
        id_generator: IdGenerator, secret_redactor: SecretRedactor,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_generator = id_generator
        self._redactor = secret_redactor

    def _new_call(self) -> ResearchCall:
        return ResearchCall(self._id_generator, self._clock, self._redactor)


def build_research_state(
    uow: ResearchUnitOfWork,
    subject_id: str,
    *,
    include_archived_theses: bool = False,
    include_watchlist: bool = True,
) -> ResearchStateDTO:
    subject = uow.subjects.get(subject_id)
    theses = uow.theses.list_by_subject(subject_id)
    if not include_archived_theses:
        theses = tuple(t for t in theses if t.status != ThesisStatus.ARCHIVED)

    latest_revisions: list[ThesisRevision] = []
    assumptions: list[Assumption] = []
    invalidations: list[InvalidationCondition] = []
    for thesis in theses:
        rev = uow.revisions.get(thesis.latest_revision_id)
        latest_revisions.append(rev)
        assumptions.extend(
            uow.assumptions.list_by_revision(thesis.thesis_id, thesis.current_revision_no)
        )
        invalidations.extend(
            uow.invalidations.list_by_revision(thesis.thesis_id, thesis.current_revision_no)
        )

    questions = uow.questions.list_by_subject(subject_id)
    watchlist = (
        uow.watchlist.list(subject_id=subject_id, limit=500, offset=0) if include_watchlist else ()
    )
    pending = uow.candidates.list(
        subject_id=subject_id,
        status=CandidateStatus.PROPOSED,
        limit=500,
        offset=0,
    )
    current_plan = uow.trade_plans.get_current_by_subject(subject_id)
    plan_versions = (
        uow.trade_plans.list_versions(current_plan.plan_id) if current_plan is not None else ()
    )

    evidence_impacts = uow.evidence_impacts.list_by_subject(subject_id, limit=201)
    return ResearchStateDTO(
        subject=ResearchSubjectDTO.from_domain(subject),
        evidence_impacts=tuple(
            EvidenceImpactDTO.model_validate(row) for row in evidence_impacts[:200]
        ),
        evidence_impacts_has_more=len(evidence_impacts) > 200,
        theses=ThesisDTO.from_domain_list(theses),
        latest_revisions=ThesisRevisionDTO.from_domain_list(tuple(latest_revisions)),
        assumptions=AssumptionDTO.from_domain_list(tuple(assumptions)),
        invalidations=InvalidationConditionDTO.from_domain_list(tuple(invalidations)),
        open_questions=OpenQuestionDTO.from_domain_list(questions),
        watchlist_items=WatchlistItemDTO.from_domain_list(watchlist),
        pending_candidates=CandidateRevisionDTO.from_domain_list(pending),
        current_trade_plan=(
            TradePlanDTO.from_domain(current_plan) if current_plan is not None else None
        ),
        trade_plan_versions=TradePlanDTO.from_domain_list(plan_versions),
    )


def propose_candidate(
    *,
    uow: ResearchUnitOfWork,
    clock: Clock,
    id_generator: IdGenerator,
    kind: CandidateKind,
    subject_id: str | None,
    thesis_id: str | None,
    target_revision_no: int | None,
    payload_model: object,
    confirmation_mode: ConfirmationMode,
    proposed_by: str,
    proposed_by_rationale: str,
    idempotency_key: str,
    status: CandidateStatus = CandidateStatus.PROPOSED,
    reviewed_at: datetime | None = None,
    reviewed_by: str | None = None,
    review_note: str | None = None,
) -> tuple[CandidateThesisRevision, bool, WarningInfo | None]:
    """Insert a candidate or return existing on same-key/same-payload.

    Returns (candidate, is_duplicate, warning_or_none).
    """
    key = normalize_idempotency_key(idempotency_key)
    rationale = proposed_by_rationale.strip()
    if not rationale or len(rationale) > 4000:
        raise InputValidationError(
            "proposed_by_rationale must be 1..4000 characters",
            details={"length": len(rationale)},
        )
    actor = proposed_by.strip()
    if not actor:
        raise InputValidationError("proposed_by must be non-empty")

    payload_json = candidate_payload_to_json(payload_model)  # type: ignore[arg-type]
    # Ensure kind matches payload discriminator.
    parsed = parse_candidate_payload(payload_json)
    if parsed.kind != kind.value:
        raise InputValidationError(
            "CandidateKind must match payload.kind",
            details={"kind": kind.value, "payload_kind": parsed.kind},
        )

    existing = uow.candidates.get_by_idempotency_key(key)
    if existing is not None:
        if kind in {CandidateKind.EVIDENCE_IMPACT, CandidateKind.OPEN_QUESTION} and (
            existing.subject_id != subject_id
            or existing.kind != kind
            or existing.proposed_by != actor
            or existing.confirmation_mode != confirmation_mode
        ):
            raise DuplicateIdempotencyKey("Proposal key belongs to a different request or scope")
        if payloads_equal_json(existing.payload_json, payload_json):
            return existing, True, DUPLICATE_IDEMPOTENCY_KEY
        raise DuplicateIdempotencyKey(
            "idempotency_key already used with a different payload",
            details={
                "idempotency_key": key,
                "existing_candidate_id": existing.candidate_id,
            },
        )

    now = clock.now()
    candidate = CandidateThesisRevision(
        candidate_id=id_generator.new(EntityIdPrefix.RUN),
        subject_id=subject_id,
        thesis_id=thesis_id,
        target_revision_no=target_revision_no,
        payload_json=payload_json,
        kind=kind,
        confirmation_mode=confirmation_mode,
        status=status,
        proposed_at=now,
        expires_at=now + CANDIDATE_TTL,
        proposed_by=actor,
        proposed_by_rationale=rationale,
        reviewed_at=reviewed_at,
        reviewed_by=reviewed_by,
        review_note=review_note,
        rejection_reason=None,
        idempotency_key=key,
    )
    uow.candidates.add(candidate)
    return candidate, False, None


def candidate_to_dto(candidate: CandidateThesisRevision) -> CandidateRevisionDTO:
    return CandidateRevisionDTO.from_domain(candidate)
