"""JournalEntry repository port (Phase 1C C2b)."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from domain.research.models import JournalEntry


class JournalRepository(Protocol):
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
