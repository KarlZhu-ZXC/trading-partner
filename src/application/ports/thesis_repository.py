"""Thesis repository port."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.common.enums import ThesisRole, ThesisStatus
from domain.research.models import Thesis


@dataclass(frozen=True, slots=True)
class ThesisBrowseSummary:
    subject_id: str
    title: str
    role: str
    status: str
    statement: str | None
    rating: str | None
    confidence_band: str | None
    revision_available: bool


class ThesisRepository(Protocol):
    def get(self, thesis_id: str) -> Thesis: ...

    def list_by_subject(self, subject_id: str) -> tuple[Thesis, ...]: ...

    def list_by_subjects(self, subject_ids: tuple[str, ...]) -> dict[str, tuple[Thesis, ...]]: ...

    def browse_summaries(self, subject_ids: tuple[str, ...]) -> tuple[ThesisBrowseSummary, ...]:
        """Read only titles/classifications and exact latest revision search fields."""
        ...

    def add(self, thesis: Thesis) -> None: ...

    def update_status(
        self,
        thesis_id: str,
        *,
        new_status: ThesisStatus,
        archived_at: datetime | None,
    ) -> None: ...

    def update_metadata(
        self,
        thesis_id: str,
        *,
        title: str,
        role: ThesisRole,
        parent_thesis_id: str | None,
        rival_thesis_ids: tuple[str, ...],
    ) -> None: ...

    def advance_current_revision(
        self,
        thesis_id: str,
        *,
        new_revision_no: int,
        new_latest_revision_id: str,
    ) -> None: ...
