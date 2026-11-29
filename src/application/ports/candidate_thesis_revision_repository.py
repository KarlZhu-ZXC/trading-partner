"""CandidateThesisRevision repository port."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from domain.common.enums import CandidateKind, CandidateStatus, ConfirmationMode
from domain.research.models import CandidateThesisRevision


class CandidateThesisRevisionRepository(Protocol):
    def get(self, candidate_id: str) -> CandidateThesisRevision: ...

    def confirmed_for_thesis_revision(self, revision_id: str) -> CandidateThesisRevision | None: ...

    def confirmed_thesis_revision_id(self, candidate_id: str) -> str | None: ...

    def confirmed_question_changes(
        self, subject_id: str, *, through: datetime, limit: int, after: datetime | None = None,
        question_id: str | None = None,
        before_version: int | None = None,
    ) -> tuple[CandidateThesisRevision, ...]: ...

    def confirmed_question_creations(
        self, subject_id: str, question_ids: tuple[str, ...], *, through: datetime,
    ) -> dict[str, CandidateThesisRevision]: ...

    def get_by_idempotency_key(self, idempotency_key: str) -> CandidateThesisRevision | None:
        """Return the candidate for a normalized idempotency key, or None."""
        ...

    def list(
        self,
        *,
        subject_id: str | None = None,
        kind: CandidateKind | None = None,
        status: CandidateStatus | None = None,
        confirmation_mode: ConfirmationMode | None = None,
        proposed_by: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[CandidateThesisRevision, ...]: ...

    def add(self, candidate: CandidateThesisRevision) -> None: ...

    def update_status(
        self,
        candidate_id: str,
        *,
        new_status: CandidateStatus,
        reviewed_at: datetime | None,
        reviewed_by: str | None,
        review_note: str | None,
        rejection_reason: str | None,
    ) -> None: ...

    def expire_due(self, *, now: datetime, limit: int = 200) -> tuple[str, ...]: ...
