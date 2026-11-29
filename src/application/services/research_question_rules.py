"""Validation and application rules for versioned Research Questions.

Candidate lifecycle and transaction ownership stay in the caller.  These rules
keep the legacy version-1 question payload compatible while requiring an exact
optimistic version once metadata or links have been revised.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, NoReturn

from application.dto.research import OpenQuestionCandidatePayload
from application.dto.research_links import ResearchSourcePayload
from application.ports.id_generator import IdGenerator
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.services._research_reference_validation import (
    require_repository_value,
    resolve_candidate_source,
)
from domain.common.enums import OpenQuestionStatus
from domain.common.errors import DataContractError
from domain.common.ids import EntityIdPrefix
from domain.common.time import require_aware_datetime
from domain.research.evidence_impact import ResearchSourceRef
from domain.research.models import OpenQuestion
from domain.research.probability_calibration import (
    classify_forecast_answer,
    has_forecast_terms,
    parse_forecast,
)


def _fail(message: str, **details: object) -> NoReturn:
    raise DataContractError(message, details=details)


def _value(value: object) -> str:
    raw = getattr(value, "value", value)
    return str(raw)


def _question_version(question: Any) -> int:
    version = getattr(question, "version", 1)
    if type(version) is not int or version < 1:
        _fail("open question version is invalid", version=version)
    return version


def _field_supplied(payload: OpenQuestionCandidatePayload, field: str) -> bool:
    fields: object = getattr(payload, "model_fields_set", frozenset())
    return isinstance(fields, (set, frozenset)) and field in fields


def _stable_ids(values: tuple[str, ...], *, field: str) -> tuple[str, ...]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        if not isinstance(value, str) or not value.strip():
            _fail(f"{field} must contain non-blank IDs", field=field)
        normalized = value.strip()
        if normalized not in seen:
            seen.add(normalized)
            result.append(normalized)
    if not result:
        _fail(f"{field} must contain at least one ID", field=field)
    return tuple(result)


def _source_refs(
    uow: ResearchUnitOfWork,
    *,
    subject_id: str,
    payload_refs: tuple[ResearchSourcePayload, ...],
    now: datetime,
) -> tuple[ResearchSourceRef, ...]:
    return tuple(
        resolve_candidate_source(
            uow, subject_id, payload_ref, now,
            invalid_reference_message="invalid Research Question source reference",
        )[0]
        for payload_ref in payload_refs
    )


def _question_and_expected_version(
    uow: ResearchUnitOfWork,
    *,
    subject_id: str,
    payload: OpenQuestionCandidatePayload,
) -> tuple[Any, int]:
    question_id = payload.question_id
    if not question_id:
        _fail("open question action requires question_id", action=payload.action)
    question = require_repository_value(
        lambda: uow.questions.get(question_id),
        "open question does not exist",
        question_id=question_id,
    )
    if question.subject_id != subject_id:
        _fail(
            "open question does not belong to Research Subject",
            question_id=question_id,
            subject_id=subject_id,
        )
    current_version = _question_version(question)
    expected = payload.expected_version
    if expected is None:
        if current_version > 1:
            _fail(
                "open question version is required after the first revision",
                question_id=question_id,
                current_version=current_version,
            )
        expected = current_version
    elif expected != current_version:
        _fail(
            "open question expected_version does not match current version",
            question_id=question_id,
            expected_version=expected,
            current_version=current_version,
        )
    return question, expected


def _require_open(question: Any, *, action: str) -> None:
    if _value(question.status).lower() != OpenQuestionStatus.OPEN.value:
        _fail(
            f"open question {action} is only allowed from OPEN",
            question_id=question.question_id,
            status=_value(question.status),
        )


def _validate_decision_links(
    uow: ResearchUnitOfWork,
    *,
    question: Any,
    subject_id: str,
    decision_ids: tuple[str, ...],
    now: datetime,
) -> tuple[str, ...]:
    ids = _stable_ids(decision_ids, field="decision_ids")
    answered_at = question.answered_at
    if answered_at is None:
        _fail("answered open question must have answered_at", question_id=question.question_id)
    require_aware_datetime(answered_at, field_name="answered_at")
    for decision_id in ids:
        decision = require_repository_value(
            lambda: uow.decisions.get(decision_id),  # noqa: B023 - called immediately
            "Decision does not exist",
            decision_id=decision_id,
        )
        if decision.subject_id != subject_id:
            _fail(
                "Decision does not belong to Research Subject",
                decision_id=decision_id,
                subject_id=subject_id,
            )
        for field in ("decided_at", "recorded_at"):
            timestamp = require_aware_datetime(getattr(decision, field), field_name=field)
            if timestamp < answered_at or timestamp > now:
                _fail(
                    f"Decision {field} must fall between question answer and confirmation",
                    decision_id=decision_id,
                    field=field,
                )
    return ids


def _metadata_source_refs(
    uow: ResearchUnitOfWork,
    *,
    subject_id: str,
    payload: OpenQuestionCandidatePayload,
    now: datetime,
) -> tuple[ResearchSourceRef, ...]:
    return _source_refs(
        uow,
        subject_id=subject_id,
        payload_refs=payload.source_refs,
        now=now,
    )


def forecast_answer_evidence(
    uow: ResearchUnitOfWork, question: OpenQuestion, refs: tuple[ResearchSourceRef, ...],
    *, answered_at: datetime, required_at: datetime,
) -> tuple[str | None, list[dict[str, str | bool | None]]]:
    """Check the same dated evidence at answer confirmation and calibration read."""
    rows: list[dict[str, str | bool | None]] = []
    missing = dated = reaches_required_time = False
    for ref in refs:
        row: dict[str, str | bool | None] = {
            "kind": ref.kind, "source_id": ref.source_id,
            "monitor_id": ref.monitor_id, "rule_code": ref.rule_code,
        }
        rows.append(row)
        try:
            source = uow.research_sources.get(question.subject_id, ref, as_of=answered_at)
        except Exception:  # noqa: BLE001 - keep the evidence from other references readable
            source = None
        available = (
            source is not None and source.source == ref and source.recorded_at <= answered_at
            and (source.fact_at is None or source.fact_at <= answered_at)
        )
        row["available_at_answer"] = available
        if not available or source is None:
            missing = True
            continue
        row["fact_at"] = source.fact_at.isoformat() if source.fact_at else None
        row["recorded_at"] = source.recorded_at.isoformat()
        if source.fact_at is not None and question.asked_at < source.fact_at:
            dated = True
            reaches_required_time |= source.fact_at >= required_at
    if not refs:
        return "SOURCE_REQUIRED", rows
    if missing:
        return "SOURCE_UNAVAILABLE", rows
    if not dated:
        return "DATED_POST_FORECAST_EVIDENCE_REQUIRED", rows
    return (None if reaches_required_time else "SOURCE_TIME_TOO_EARLY"), rows


def prepare_question(
    uow: ResearchUnitOfWork,
    subject_id: str,
    payload: OpenQuestionCandidatePayload,
    now: datetime,
) -> OpenQuestionCandidatePayload:
    """Validate a proposal and pin legacy version-1 mutations to version 1."""

    validate_question(uow, subject_id, payload, now)
    if payload.action == "create" or payload.expected_version is not None:
        return payload
    # ``model_copy`` is used deliberately: this is a trusted internal pin after
    # all structural DTO validation has already completed.
    return payload.model_copy(update={"expected_version": 1})


def validate_question(
    uow: ResearchUnitOfWork,
    subject_id: str,
    payload: OpenQuestionCandidatePayload,
    now: datetime,
) -> None:
    """Validate a question candidate at proposal or confirmation time."""

    require_aware_datetime(now, field_name="now")
    require_repository_value(
        lambda: uow.subjects.get(subject_id),
        "Research Subject does not exist",
        subject_id=subject_id,
    )
    action = _value(payload.action).lower()
    if action == "create":
        text = (payload.text or "").strip()
        forecast = parse_forecast(text)
        if forecast is None and has_forecast_terms(text):
            _fail(
                "Check the event, probability (0–100%), UTC deadline and resolution rule "
                "in the probability question.",
                reason="INVALID_FORECAST_TERMS",
            )
        if forecast is not None and now >= forecast.deadline:
            _fail(
                "Confirm the probability question before its original observation window ends.",
                reason="RECORDED_AFTER_DEADLINE",
            )
        _metadata_source_refs(uow, subject_id=subject_id, payload=payload, now=now)
        if payload.due_at is not None:
            require_aware_datetime(payload.due_at, field_name="due_at")
        return

    question, _expected = _question_and_expected_version(
        uow,
        subject_id=subject_id,
        payload=payload,
    )
    if payload.due_at is not None:
        require_aware_datetime(payload.due_at, field_name="due_at")

    # Any explicitly carried source refs are resolved in this same transaction;
    # source content is never copied into a question or candidate.
    supplied_refs = _metadata_source_refs(
        uow,
        subject_id=subject_id,
        payload=payload,
        now=now,
    )

    if action == "update_research":
        _require_open(question, action=action)
        if not payload.evidence_requirements:
            _fail("update_research requires evidence_requirements")
        if payload.progress_note is None or not payload.progress_note.strip():
            _fail("update_research requires progress_note")
        del supplied_refs
        return

    if action == "answer":
        _require_open(question, action=action)
        answer_refs = (
            supplied_refs if _field_supplied(payload, "source_refs")
            else tuple(getattr(question, "source_refs", ()))
        )
        summary = (payload.answer_summary or "").strip()
        if summary.startswith("Forecast outcome v1:") and (
            forecast := parse_forecast(question.text)
        ):
            outcome, observed, reason, _ = classify_forecast_answer(
                summary, question.asked_at, now, forecast,
            )
            if reason == "INSUFFICIENT_EVIDENCE":
                if payload.criteria_met or now < forecast.deadline:
                    _fail("Record insufficient evidence after the original window ends, "
                          "without attesting that the criteria were met.",
                          reason=reason)
                return
            if reason:
                _fail(
                    "Enter an observation time within the original forecast window for occurrence, "
                    "or at or after its end for non-occurrence. The time must be later than the "
                    "question and no later than the answer.",
                    reason=reason,
                )
            assert observed is not None
            required_at = forecast.deadline if outcome == "DID_NOT_OCCUR" else observed
            reason, _ = forecast_answer_evidence(
                uow, question, answer_refs, answered_at=now, required_at=required_at,
            )
            if reason:
                _fail(
                    "Cite evidence available now with a fact time at or after the reported event "
                    "for occurrence, or at or after the original deadline for non-occurrence.",
                    reason=reason,
                )
        requirements = tuple(getattr(question, "evidence_requirements", ()))
        if requirements:
            if not payload.criteria_met:
                _fail(
                    "answer must set criteria_met when evidence requirements exist",
                    question_id=question.question_id,
                )
            if not answer_refs:
                _fail(
                    "answer requires at least one exact source reference",
                    question_id=question.question_id,
                )
        return

    if action == "link_decision":
        if _value(question.status).lower() != OpenQuestionStatus.ANSWERED.value:
            _fail(
                "link_decision is only allowed from ANSWERED",
                question_id=question.question_id,
                status=_value(question.status),
            )
        _validate_decision_links(
            uow,
            question=question,
            subject_id=subject_id,
            decision_ids=payload.decision_ids,
            now=now,
        )
        return

    if action in {"mark_stale", "close"}:
        # Repository transition guards intentionally remain authoritative for
        # these legacy actions; validation only pins subject/version here.
        return
    _fail("unsupported open question action", action=action)


def apply_question(
    uow: ResearchUnitOfWork,
    candidate: Any,
    payload: OpenQuestionCandidatePayload,
    reviewed_by: str,
    now: datetime,
    id_generator: IdGenerator,
) -> tuple[str, str | None]:
    """Apply one already-confirmed question candidate without changing its lifecycle."""

    subject_id = getattr(candidate, "subject_id", None)
    if not subject_id:
        _fail("open question candidate requires subject_id")
    require_aware_datetime(now, field_name="now")
    validate_question(uow, subject_id, payload, now)
    action = _value(payload.action).lower()

    if action == "create":
        source_refs = _metadata_source_refs(
            uow,
            subject_id=subject_id,
            payload=payload,
            now=now,
        )
        question_id = id_generator.new(EntityIdPrefix.REV)
        question = OpenQuestion(
            question_id=question_id,
            subject_id=subject_id,
            text=(payload.text or "").strip(),
            status=OpenQuestionStatus.OPEN,
            asked_at=now,
            answered_at=None,
            answer_summary=None,
            closed_without_answer_reason=None,
            proposed_by=candidate.proposed_by,
            version=1,
            evidence_requirements=payload.evidence_requirements,
            due_at=payload.due_at,
            progress_note=payload.progress_note,
            source_refs=source_refs,
            decision_ids=(),
        )
        uow.questions.add(question)
        return "open_question", question_id

    question, expected_version = _question_and_expected_version(
        uow,
        subject_id=subject_id,
        payload=payload,
    )
    question_id = question.question_id
    if action == "update_research":
        source_refs = _metadata_source_refs(
            uow,
            subject_id=subject_id,
            payload=payload,
            now=now,
        )
        uow.questions.update_research(
            question_id,
            evidence_requirements=payload.evidence_requirements,
            due_at=payload.due_at,
            progress_note=payload.progress_note,
            source_refs=source_refs,
            expected_version=expected_version,
        )
        return "open_question", question_id

    if action == "answer":
        if _field_supplied(payload, "source_refs"):
            source_refs = _metadata_source_refs(
                uow,
                subject_id=subject_id,
                payload=payload,
                now=now,
            )
        else:
            source_refs = tuple(getattr(question, "source_refs", ()))
        uow.questions.answer(
            question_id,
            answered_at=now,
            answer_summary=(payload.answer_summary or "").strip(),
            expected_version=expected_version,
            source_refs=source_refs,
        )
        return "open_question", question_id

    if action == "close":
        uow.questions.close_without_answer(
            question_id,
            closed_reason=(payload.closed_reason or "").strip(),
            expected_version=expected_version,
        )
        return "open_question", question_id

    if action == "mark_stale":
        uow.questions.mark_stale(question_id, expected_version=expected_version)
        return "open_question", question_id

    if action == "link_decision":
        decision_ids = _validate_decision_links(
            uow,
            question=question,
            subject_id=subject_id,
            decision_ids=payload.decision_ids,
            now=now,
        )
        # The repository receives the complete deduplicated tuple because its
        # append-only version replaces the JSON snapshot for the new version.
        # This preserves links from earlier link_decision candidates.
        decision_ids = _stable_ids(
            tuple(getattr(question, "decision_ids", ())) + decision_ids,
            field="decision_ids",
        )
        uow.questions.link_decisions(
            question_id,
            decision_ids=decision_ids,
            expected_version=expected_version,
        )
        return "open_question", question_id

    _fail("unsupported open question action", action=action)


__all__ = ["apply_question", "forecast_answer_evidence", "prepare_question", "validate_question"]
