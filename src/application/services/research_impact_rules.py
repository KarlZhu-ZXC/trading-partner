"""Validation and append rules for evidence-to-Thesis impact links.

The candidate lifecycle owns proposal, review, and candidate status changes.  This
module only validates the references carried by an ``evidence_impact`` candidate
and appends the immutable impact version after the caller has authorized it.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, NoReturn

from application.dto.research_links import EvidenceImpactCandidatePayload, ResearchSourcePayload
from application.ports.id_generator import IdGenerator
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.services._research_reference_validation import (
    require_repository_value,
    resolve_candidate_source,
)
from domain.common.errors import DataContractError
from domain.common.ids import EntityIdPrefix
from domain.common.time import require_aware_datetime
from domain.research.evidence_impact import EvidenceImpact, ResearchSourceRef
from domain.research.source_locator import ResearchSourceLocator


def _fail(message: str, **details: object) -> NoReturn:
    raise DataContractError(message, details=details)


def _value(value: object) -> str:
    raw = getattr(value, "value", value)
    return str(raw)


def _subject(uow: ResearchUnitOfWork, subject_id: str) -> Any:
    return require_repository_value(
        lambda: uow.subjects.get(subject_id),
        "Research Subject does not exist",
        subject_id=subject_id,
    )


def _revision_and_thesis(
    uow: ResearchUnitOfWork,
    *,
    subject_id: str,
    revision_id: str | None,
    now: datetime,
) -> tuple[Any, Any]:
    if not revision_id:
        _fail("evidence impact requires thesis_revision_id", subject_id=subject_id)
    revision = require_repository_value(
        lambda: uow.revisions.get(revision_id),
        "thesis revision does not exist",
        thesis_revision_id=revision_id,
    )
    if revision.subject_id != subject_id:
        _fail(
            "thesis revision does not belong to Research Subject",
            thesis_revision_id=revision_id,
            subject_id=subject_id,
        )
    if revision.confirmed_at > now:
        _fail(
            "thesis revision is not visible at confirmation time",
            thesis_revision_id=revision_id,
            subject_id=subject_id,
        )
    thesis = require_repository_value(
        lambda: uow.theses.get(revision.thesis_id),
        "thesis does not exist",
        thesis_id=revision.thesis_id,
    )
    if thesis.subject_id != subject_id:
        _fail(
            "thesis does not belong to Research Subject",
            thesis_id=revision.thesis_id,
            subject_id=subject_id,
        )
    if (
        thesis.current_revision_no != revision.revision_no
        or thesis.latest_revision_id != revision.revision_id
    ):
        _fail(
            "evidence impact must target the current Thesis revision",
            thesis_id=revision.thesis_id,
            thesis_revision_id=revision_id,
            current_revision_no=thesis.current_revision_no,
            target_revision_no=revision.revision_no,
        )
    return revision, thesis


def _current_impact(
    uow: ResearchUnitOfWork,
    *,
    subject_id: str,
    impact_id: str | None,
    expected_version: int | None,
) -> Any:
    if not impact_id:
        _fail("evidence impact action requires impact_id", subject_id=subject_id)
    current = require_repository_value(
        lambda: uow.evidence_impacts.get(impact_id),
        "evidence impact does not exist",
        impact_id=impact_id,
    )
    if current.subject_id != subject_id:
        _fail(
            "evidence impact does not belong to Research Subject",
            impact_id=impact_id,
            subject_id=subject_id,
        )
    if expected_version is None or expected_version != current.version:
        _fail(
            "evidence impact expected_version does not match current version",
            impact_id=impact_id,
            expected_version=expected_version,
            current_version=current.version,
        )
    if _value(current.state).upper() != "ACTIVE":
        _fail(
            "only an ACTIVE evidence impact can be revised or retracted",
            impact_id=impact_id,
            state=_value(current.state),
        )
    return current


def _source_ref(
    payload_source: ResearchSourcePayload | None,
    *,
    subject_id: str,
    uow: ResearchUnitOfWork,
    now: datetime,
    verify_identity: bool = False,
) -> ResearchSourceRef:
    if payload_source is None:
        _fail("evidence impact requires an exact source reference", subject_id=subject_id)
    ref, snapshot = resolve_candidate_source(
        uow, subject_id, payload_source, now,
        invalid_reference_message="invalid evidence impact source reference",
    )
    if verify_identity and getattr(snapshot, "source", None) != ref:
        _fail("The reviewed source identity does not match its exact reference")
    return ref


def _source_location(
    uow: ResearchUnitOfWork,
    subject_id: str,
    payload: EvidenceImpactCandidatePayload,
    now: datetime,
    *,
    proposed_at: datetime | None,
) -> tuple[Any, ResearchSourceLocator | None, datetime | None]:
    """Resolve a located source at the user's frozen read cutoff, never at confirm time."""
    locator_payload = payload.source_locator
    reviewed_at = payload.source_reviewed_as_of
    if (locator_payload is None) != (reviewed_at is None):
        _fail("source locator and source review cutoff must be supplied together")
    if locator_payload is None:
        return _source_ref(payload.source, subject_id=subject_id, uow=uow, now=now), None, None
    assert reviewed_at is not None
    require_aware_datetime(reviewed_at, field_name="source_reviewed_as_of")
    if reviewed_at > now:
        _fail("source review cutoff must not be later than the current time")
    if proposed_at is not None:
        require_aware_datetime(proposed_at, field_name="candidate.proposed_at")
        if reviewed_at > proposed_at:
            _fail("source review cutoff must not be later than the candidate proposal")
    try:
        locator = locator_payload.to_domain()
        source = _source_ref(
            payload.source, subject_id=subject_id, uow=uow, now=reviewed_at,
            verify_identity=True,
        )
        location = uow.research_sources.read_location(
            subject_id, source, locator, as_of=reviewed_at
        )
        if location is None or location.locator != locator:
            _fail("The reviewed source location is unavailable or has changed")
    except Exception:  # noqa: BLE001 - keep source text and adapter diagnostics private
        raise DataContractError(
            "The reviewed source location is unavailable or has changed",
            details={"subject_id": subject_id},
        ) from None
    return source, locator, reviewed_at


def validate_impact(
    uow: ResearchUnitOfWork,
    subject_id: str,
    payload: EvidenceImpactCandidatePayload,
    now: datetime,
    *,
    proposed_at: datetime | None = None,
) -> None:
    """Validate an evidence-impact candidate without mutating the UoW."""

    require_aware_datetime(now, field_name="now")
    _subject(uow, subject_id)
    action = _value(payload.action).lower()
    if action not in {"create", "revise", "retract"}:
        _fail("unsupported evidence impact action", action=action)

    if action == "create":
        if payload.impact_id is not None:
            _fail("create evidence impact must not set impact_id")
        if payload.expected_version is not None:
            _fail("create evidence impact must not set expected_version")
    elif action in {"revise", "retract"}:
        _current_impact(
            uow,
            subject_id=subject_id,
            impact_id=payload.impact_id,
            expected_version=payload.expected_version,
        )

    # A retract copies the previous target and source.  It must remain possible
    # after source retention or visibility changes, so no new source/target is
    # resolved on this path.
    if action == "retract":
        return

    revision, _thesis = _revision_and_thesis(
        uow,
        subject_id=subject_id,
        revision_id=payload.thesis_revision_id,
        now=now,
    )
    assumption_id = payload.assumption_id
    if assumption_id is not None:
        assumption = require_repository_value(
            lambda: uow.assumptions.get(assumption_id),
            "assumption does not exist",
            assumption_id=assumption_id,
        )
        if (
            assumption.subject_id != subject_id
            or assumption.thesis_id != revision.thesis_id
            or assumption.revision_no != revision.revision_no
        ):
            _fail(
                "assumption does not belong to the targeted Thesis revision",
                assumption_id=payload.assumption_id,
                thesis_revision_id=revision.revision_id,
            )
        if _value(assumption.status).lower() not in {"accepted", "active"}:
            _fail(
                "evidence impact assumption must be active",
                assumption_id=payload.assumption_id,
                status=_value(assumption.status),
            )
    _source_location(uow, subject_id, payload, now, proposed_at=proposed_at)


def apply_impact(
    uow: ResearchUnitOfWork,
    candidate: Any,
    payload: EvidenceImpactCandidatePayload,
    reviewed_by: str,
    now: datetime,
    id_generator: IdGenerator,
) -> tuple[str, str | None]:
    """Append the immutable evidence-impact version for a confirmed candidate.

    Candidate status and transaction commits remain the caller's responsibility.
    """

    subject_id = getattr(candidate, "subject_id", None)
    if not subject_id:
        _fail("evidence impact candidate requires subject_id")
    require_aware_datetime(now, field_name="now")
    candidate_proposed_at = getattr(candidate, "proposed_at", None)
    if payload.source_locator is not None and candidate_proposed_at is None:
        _fail("located evidence impact requires the candidate proposal time")
    validate_impact(uow, subject_id, payload, now, proposed_at=candidate_proposed_at)

    action = _value(payload.action).lower()
    current = (
        _current_impact(
            uow,
            subject_id=subject_id,
            impact_id=payload.impact_id,
            expected_version=payload.expected_version,
        )
        if action in {"revise", "retract"}
        else None
    )

    if action == "retract":
        assert current is not None
        candidate_thesis_id = getattr(candidate, "thesis_id", None)
        if candidate_thesis_id is not None and candidate_thesis_id != current.thesis_id:
            _fail(
                "evidence impact candidate Thesis does not match the prior impact",
                impact_id=current.impact_id,
            )
        impact_id = current.impact_id
        version = current.version + 1
        value = EvidenceImpact(
            impact_id=impact_id,
            version=version,
            subject_id=subject_id,
            thesis_id=current.thesis_id,
            thesis_revision_id=current.thesis_revision_id,
            assumption_id=current.assumption_id,
            source=current.source,
            source_locator=getattr(current, "source_locator", None),
            source_reviewed_as_of=getattr(current, "source_reviewed_as_of", None),
            stance=current.stance,
            rationale=payload.rationale,
            state="RETRACTED",
            confirmed_at=now,
            confirmed_by=reviewed_by,
            candidate_id=candidate.candidate_id,
        )
        uow.evidence_impacts.append(value, expected_version=current.version)
        return "evidence_impact", impact_id

    revision, thesis = _revision_and_thesis(
        uow,
        subject_id=subject_id,
        revision_id=payload.thesis_revision_id,
        now=now,
    )
    candidate_thesis_id = getattr(candidate, "thesis_id", None)
    candidate_revision_no = getattr(candidate, "target_revision_no", None)
    if candidate_thesis_id is not None and candidate_thesis_id != thesis.thesis_id:
        _fail(
            "evidence impact candidate Thesis does not match its target revision",
            thesis_id=thesis.thesis_id,
        )
    if candidate_revision_no is not None and candidate_revision_no != revision.revision_no:
        _fail(
            "evidence impact candidate revision does not match its target revision",
            thesis_revision_id=revision.revision_id,
        )
    if payload.assumption_id is None:
        _fail("evidence impact requires assumption_id")
    # The exact source/location was checked above in this same UoW. Persist only
    # its immutable reference, locator and cutoff, never the source content.
    assert payload.source is not None
    source = payload.source.to_domain()
    locator = payload.source_locator.to_domain() if payload.source_locator is not None else None
    impact_id = (
        current.impact_id
        if current is not None
        else id_generator.new(EntityIdPrefix.EVIDENCE_IMPACT)
    )
    version = current.version + 1 if current is not None else 1
    value = EvidenceImpact(
        impact_id=impact_id,
        version=version,
        subject_id=subject_id,
        thesis_id=thesis.thesis_id,
        thesis_revision_id=revision.revision_id,
        assumption_id=payload.assumption_id,
        source=source,
        source_locator=locator,
        source_reviewed_as_of=payload.source_reviewed_as_of,
        stance=str(payload.stance),
        rationale=payload.rationale,
        state="ACTIVE",
        confirmed_at=now,
        confirmed_by=reviewed_by,
        candidate_id=candidate.candidate_id,
    )
    uow.evidence_impacts.append(
        value,
        expected_version=current.version if current is not None else None,
    )
    return "evidence_impact", impact_id


__all__ = ["apply_impact", "validate_impact"]
