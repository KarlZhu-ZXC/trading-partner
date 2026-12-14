"""Durable append-only external note storage boundary."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.external_note.enums import NoteCoverage
from domain.external_note.models import (
    ExternalNoteIdentity,
    ExternalNoteInterpretation,
    ExternalNoteRevision,
    ExternalNoteSyncReceipt,
)


@dataclass(frozen=True)
class NoteHistoryMetadata:
    note_id: str
    note_revision_id: str
    version: int
    title: str
    coverage: NoteCoverage
    observed_at: datetime
    source_timestamp: datetime | None
    related_provider_codes: tuple[str, ...] = ()
    current_instrument_id: str | None = None


@dataclass(frozen=True, slots=True)
class NoteProcessingFailure:
    note_revision_id: str
    instrument_id: str | None
    failed_at: datetime


@dataclass(frozen=True, slots=True)
class NoteDiscoverySeed:
    external_id: str
    title: str
    summary: str
    source_timestamp: datetime | None
    related_stock_ids: tuple[str, ...]
    visibility: str
    coverage: NoteCoverage
    related_codes: tuple[str, ...]
    primary_instrument_id: str | None


class ExternalNoteRepository(Protocol):
    def get(self, note_id: str) -> ExternalNoteIdentity | None: ...

    def get_by_source_id(self, source: str, external_id: str) -> ExternalNoteIdentity | None: ...

    def latest_revision(self, note_id: str) -> ExternalNoteRevision | None: ...

    def revision_by_id(self, note_revision_id: str) -> ExternalNoteRevision | None: ...

    def revision_metadata(self, note_revision_id: str) -> NoteHistoryMetadata | None:
        """Read immutable Moomoo revision metadata without loading private content."""
        ...

    def previous_revision(
        self, note_id: str, before_version: int
    ) -> ExternalNoteRevision | None: ...

    def previous_revisions(
        self, before_versions: Mapping[str, int]
    ) -> dict[str, ExternalNoteRevision | None]:
        """One predecessor per note; None means absent, an omitted key means unreadable."""
        ...

    def revision_by_source_key(
        self, note_id: str, source_revision_key: str
    ) -> ExternalNoteRevision | None: ...

    def append_identity(self, value: ExternalNoteIdentity) -> None: ...

    def update_identity(self, value: ExternalNoteIdentity) -> None: ...

    def append_revision(self, value: ExternalNoteRevision) -> None: ...

    def append_interpretation(self, value: ExternalNoteInterpretation) -> None: ...

    def interpretation_for_revision(
        self, note_revision_id: str
    ) -> ExternalNoteInterpretation | None: ...

    def interpretations_for_revisions(
        self, note_revision_ids: tuple[str, ...]
    ) -> dict[str, ExternalNoteInterpretation]: ...

    def latest_processing_failures(
        self, *, limit: int, as_of: datetime,
    ) -> tuple[tuple[NoteProcessingFailure, ...], bool]:
        """Visible failures of latest FULL revisions and whether the identity scan hit its limit."""
        ...

    def append_sync_receipt(self, value: ExternalNoteSyncReceipt) -> None: ...

    def discovery_seeds(self, source: str) -> tuple[NoteDiscoverySeed, ...]:
        """Read latest list metadata without loading editor text or interpretations."""
        ...

    def activity_revisions(
        self, instrument_ids: tuple[str, ...], *, observed_through: datetime,
    ) -> tuple[tuple[str | None, ExternalNoteRevision], ...]:
        """Moomoo candidates with current identity binding, subject to exact revision resolution."""
        ...

    def list_revisions_for_instrument(
        self,
        instrument_id: str,
        *,
        observed_after: datetime | None = None,
        observed_through: datetime | None = None,
    ) -> tuple[ExternalNoteRevision, ...]:
        """Candidates selected by current identity or historical provider code."""
        ...

    def list_latest(
        self, limit: int = 100
    ) -> tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision], ...]: ...

    def latest_for_identities(
        self, limit: int,
    ) -> tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision | None], ...]:
        """Include empty identities so bounded readers can disclose the full scan count."""
        ...

    def browse_latest(
        self, *, limit: int, offset: int, query: str, observed_through: datetime,
        snapshot: str | None = None,
    ) -> tuple[tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision], ...], bool, str]:
        """Page all saved Moomoo identities by latest revision time, without a 500-note cap."""
        ...

    def history_candidates(
        self, *, note_id: str, instrument_id: str | None, observed_through: datetime,
    ) -> Iterator[NoteHistoryMetadata]:
        """Yield metadata only, in deterministic revision order."""
        ...

    def history_metadata(
        self, *, note_id: str, instrument_id: str | None,
        observed_through: datetime, limit: int,
        include: Callable[[NoteHistoryMetadata], bool] | None = None,
    ) -> tuple[tuple[NoteHistoryMetadata, ...], bool]:
        """Apply revision scope before counting the bound and its overflow row."""
        ...

    def visible_revision_ids(
        self, note_id: str, *, observed_through: datetime, limit: int,
    ) -> tuple[str, ...]: ...

    def list_revisions(self, note_id: str, limit: int = 50) -> tuple[ExternalNoteRevision, ...]: ...
