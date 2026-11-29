"""Append-only persistence boundary for Observation review state."""

from __future__ import annotations

from typing import Protocol

from domain.external_note.enums import ExternalNoteReviewStatus
from domain.external_note.models import ExternalNoteReview, ExternalNoteReviewDraft


class ExternalNoteReviewRepository(Protocol):
    def append(
        self,
        value: ExternalNoteReview,
        *,
        expected_version: int,
    ) -> ExternalNoteReview: ...

    def latest(self, review_id: str) -> ExternalNoteReview | None: ...

    def latest_for_revision(self, note_revision_id: str) -> ExternalNoteReview | None: ...

    def latest_for_revisions(
        self, note_revision_ids: tuple[str, ...]
    ) -> dict[str, ExternalNoteReview]: ...

    def get_by_idempotency_key(self, idempotency_key: str) -> ExternalNoteReview | None: ...

    def list_latest(
        self,
        *,
        statuses: frozenset[ExternalNoteReviewStatus] | None = None,
        subject_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[ExternalNoteReview, ...]: ...

    def append_draft(self, value: ExternalNoteReviewDraft) -> ExternalNoteReviewDraft: ...

    def latest_draft(self, note_revision_id: str) -> ExternalNoteReviewDraft | None: ...

    def latest_successful_draft(
        self, note_revision_id: str
    ) -> ExternalNoteReviewDraft | None: ...
