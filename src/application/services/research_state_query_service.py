"""Read-only research state snapshots and open-question listings."""

from __future__ import annotations

import re
from typing import Any

from application.dto.research import (
    OpenQuestionDTO,
    OpenQuestionListDTO,
    ResearchStateDTO,
    ResearchSubjectDTO,
    SubjectUpdateCandidatePayload,
    ThesisRevisionDTO,
    parse_candidate_payload,
)
from application.dto.research_library import (
    ResearchLibraryDTO,
    ResearchLibraryEntryDTO,
    ResearchLibrarySummaryDTO,
)
from application.dto.tool_envelope import ToolEnvelope
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.ports.thesis_repository import ThesisBrowseSummary
from application.services._research_support import (
    UowFactory,
    build_research_state,
    envelope_failure,
    envelope_success,
)
from application.services.thesis_revision_definitions import read_thesis_revision_definitions
from domain.common.enums import CandidateKind, CandidateStatus
from domain.common.errors import DataContractError, ThesisNotFound, ThesisRevisionNotFound
from domain.common.ids import EntityIdPrefix
from domain.research.models import CandidateThesisRevision


class ResearchStateQueryService:
    def __init__(
        self,
        uow_factory: UowFactory,
        clock: Clock,
        id_generator: IdGenerator,
        secret_redactor: SecretRedactor,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_generator = id_generator
        self._redactor = secret_redactor

    def read_thesis_revision(self, subject_id: str, revision_id: str) -> ThesisRevisionDTO:
        with self._uow_factory() as uow:
            return self._read_thesis_revision(uow, subject_id, revision_id)

    def read_thesis_revision_detail(self, subject_id: str, revision_id: str) -> dict[str, Any]:
        with self._uow_factory() as uow:
            revision = self._read_thesis_revision(uow, subject_id, revision_id)
            detail = revision.model_dump(mode="json")
            detail.update(read_thesis_revision_definitions(uow, revision))
            if revision.supersedes_revision_no is not None:
                previous = uow.revisions.get_by_number(
                    revision.thesis_id, revision.supersedes_revision_no,
                )
                if (
                    previous is not None and previous.subject_id == subject_id
                    and previous.confirmed_at <= revision.confirmed_at
                ):
                    detail["previous_revision_id"] = previous.revision_id
            candidate = uow.candidates.confirmed_for_thesis_revision(revision_id)
            if candidate is not None and self._matches_confirmed_revision(candidate, revision):
                source = re.fullmatch(
                    r"Thesis draft based on Observation revision "
                    r"(external_note_revision_[0-9a-f-]{36}); "
                    r"user reviewed and proposed this candidate\.",
                    candidate.proposed_by_rationale,
                )
                if source and (instrument_id := uow.subjects.get(subject_id).primary_instrument_id):
                    detail["source_note"] = {
                        "revision_id": source[1], "instrument_id": instrument_id,
                        "candidate_id": candidate.candidate_id,
                    }
            return detail

    @staticmethod
    def _matches_confirmed_revision(
        candidate: CandidateThesisRevision, revision: ThesisRevisionDTO,
    ) -> bool:
        return (
            candidate.subject_id == revision.subject_id
            and candidate.thesis_id == (None if revision.revision_no == 1 else revision.thesis_id)
            and candidate.proposed_by == revision.proposed_by == "user"
            and candidate.proposed_at == revision.proposed_at
            and candidate.reviewed_at == revision.confirmed_at
            and candidate.reviewed_by == revision.confirmed_by
        )

    def _read_thesis_revision(
        self, uow: ResearchUnitOfWork, subject_id: str, revision_id: str,
    ) -> ThesisRevisionDTO:
        revision = uow.revisions.get(revision_id)
        if (
            revision.revision_id != revision_id or revision.subject_id != subject_id
            or revision.confirmed_at > self._clock.now()
            or uow.theses.get(revision.thesis_id).subject_id != subject_id
        ):
            raise DataContractError("The exact confirmed Thesis revision is unavailable")
        return ThesisRevisionDTO.from_domain(revision)

    def thesis_proposal_receipt(self, subject_id: str, key: str) -> dict[str, str] | None:
        with self._uow_factory() as uow:
            candidate = uow.candidates.get_by_idempotency_key(key)
            if (
                candidate is None
                or candidate.subject_id != subject_id
                or candidate.kind != CandidateKind.THESIS_REVISION
                or candidate.proposed_by != "user"
            ):
                return None
            receipt = {"candidate_id": candidate.candidate_id, "status": candidate.status.value}
            if candidate.status != CandidateStatus.CONFIRMED:
                return receipt
            revision_id = uow.candidates.confirmed_thesis_revision_id(candidate.candidate_id)
            if revision_id:
                try:
                    revision = self._read_thesis_revision(uow, subject_id, revision_id)
                except (DataContractError, ThesisNotFound, ThesisRevisionNotFound):
                    return receipt
                if self._matches_confirmed_revision(candidate, revision):
                    receipt["revision_id"] = revision.revision_id
            return receipt

    def subject_creation_receipt(self, key: str) -> dict[str, str | None] | None:
        with self._uow_factory() as uow:
            candidate = uow.candidates.get_by_idempotency_key(key)
            if (
                candidate is None or candidate.kind != CandidateKind.SUBJECT_STATUS_CHANGE
                or candidate.status != CandidateStatus.CONFIRMED or not candidate.subject_id
                or candidate.proposed_by != "user" or candidate.reviewed_by != "user"
            ):
                return None
            payload = parse_candidate_payload(candidate.payload_json)
            if not isinstance(payload, SubjectUpdateCandidatePayload) or payload.action != "create":
                return None
            return {"case_id": candidate.subject_id,
                    "primary_instrument_id": payload.primary_instrument_id}

    def browse_library(self) -> ToolEnvelope[ResearchLibraryDTO]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        try:
            entries = []
            with self._uow_factory() as uow:
                offset = 0
                while True:
                    subjects = uow.subjects.list(include_archived=True, limit=200, offset=offset)
                    by_subject: dict[str, list[ThesisBrowseSummary]] = {
                        row.subject_id: [] for row in subjects
                    }
                    available = True
                    try:
                        for row in uow.theses.browse_summaries(tuple(by_subject)):
                            by_subject[row.subject_id].append(row)
                    except Exception:  # noqa: BLE001 - preserve library metadata on summary failure
                        available = False
                    for subject in subjects:
                        summaries = by_subject[subject.subject_id]
                        search_fields = [
                            subject.title, subject.summary, subject.primary_instrument_id or "",
                            *subject.topic_tags,
                        ]
                        for summary in summaries:
                            search_fields.extend((
                                summary.title, summary.role, summary.status,
                                summary.statement or "", summary.rating or "",
                                summary.confidence_band or "",
                            ))
                        entries.append(ResearchLibraryEntryDTO(
                            subject=ResearchSubjectDTO.from_domain(subject),
                            summary=ResearchLibrarySummaryDTO(
                                thesis_count=len(summaries) if available else None,
                                search_text=" ".join(search_fields),
                                available=available and all(
                                    row.revision_available for row in summaries
                                ),
                            ),
                        ))
                    if len(subjects) < 200:
                        break
                    offset += len(subjects)
            return envelope_success(
                request_id=request_id, clock=self._clock,
                data=ResearchLibraryDTO(subjects=tuple(entries)),
            )
        except Exception as exc:  # noqa: BLE001
            return envelope_failure(
                request_id=request_id, clock=self._clock, redactor=self._redactor, exc=exc,
            )

    def get_state(
        self,
        subject_id: str,
        *,
        include_archived_theses: bool = False,
        include_watchlist: bool = True,
    ) -> ToolEnvelope[ResearchStateDTO]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        try:
            with self._uow_factory() as uow:
                data = build_research_state(
                    uow,
                    subject_id,
                    include_archived_theses=include_archived_theses,
                    include_watchlist=include_watchlist,
                )
                return envelope_success(
                    request_id=request_id,
                    clock=self._clock,
                    data=data,
                )
        except Exception as exc:  # noqa: BLE001
            return envelope_failure(
                request_id=request_id,
                clock=self._clock,
                redactor=self._redactor,
                exc=exc,
            )

    def list_open_questions(self, subject_id: str) -> ToolEnvelope[OpenQuestionListDTO]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        try:
            with self._uow_factory() as uow:
                uow.subjects.get(subject_id)
                items = uow.questions.list_by_subject(subject_id)
                data = OpenQuestionListDTO(items=OpenQuestionDTO.from_domain_list(items))
                return envelope_success(
                    request_id=request_id,
                    clock=self._clock,
                    data=data,
                )
        except Exception as exc:  # noqa: BLE001
            return envelope_failure(
                request_id=request_id,
                clock=self._clock,
                redactor=self._redactor,
                exc=exc,
            )
