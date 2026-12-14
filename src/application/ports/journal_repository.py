"""JournalEntry repository port (Phase 1C C2b)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.research.models import JournalEntry


@dataclass(frozen=True)
class NoteJournalMetadata:
    journal_id: str
    created_at: datetime
    related_entity_id: str
    title: str
    confirmed_by: str
    supersedes_journal_id: str | None
    personal_conclusion: bool


@dataclass(frozen=True, slots=True)
class TaggedNoteMetadata:
    """Global note history without titles, private prose or idempotency material."""

    journal_id: str
    subject_id: str | None
    created_at: datetime
    authored_by: str
    confirmed_by: str
    topic_tags: tuple[str, ...]


class JournalRepository(Protocol):
    def note_history_metadata(
        self, revision_ids: tuple[str, ...], *, recorded_by: datetime, limit: int,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[NoteJournalMetadata, ...]: ...

    def add(
        self,
        entry: JournalEntry,
        *,
        idempotency_key: str,
        idempotency_payload_sha256: str,
    ) -> None: ...

    def get(self, journal_id: str) -> JournalEntry: ...

    def get_by_idempotency_key(self, idempotency_key: str) -> JournalEntry | None: ...

    def list_tagged_notes(
        self, tag: str, *, scope_tag: str | None = None, heads_only: bool = False,
        limit: int = 100, offset: int = 0, recorded_by: datetime | None = None,
        recorded_from: datetime | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[JournalEntry, ...]: ...

    def tagged_note_metadata(
        self, tag: str, *, recorded_by: datetime,
    ) -> tuple[TaggedNoteMetadata, ...]: ...

    def latest_tagged_notes_by_scope(
        self, tag: str, scope_tags: tuple[str, ...], *, recorded_by: datetime,
    ) -> dict[str, JournalEntry]: ...

    def list_related(
        self,
        entity_type: str,
        entity_ids: tuple[str, ...],
        *,
        limit: int = 50,
        recorded_by: datetime | None = None,
        tag: str | None = None,
        authored_by: str | None = None,
        personal_conclusion: bool | None = None,
    ) -> tuple[JournalEntry, ...]: ...

    def list_chart_versions(
        self,
        *,
        instrument_id: str,
        subject_id: str | None,
        limit: int,
        offset: int,
        recorded_by: datetime | None = None,
    ) -> tuple[JournalEntry, ...]: ...

    def list(
        self,
        *,
        subject_id: str | None,
        as_of: datetime | None,
        limit: int,
        offset: int,
    ) -> tuple[JournalEntry, ...]: ...
