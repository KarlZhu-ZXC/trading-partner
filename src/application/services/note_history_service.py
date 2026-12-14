"""Note-led history: immutable source metadata and explicit owner records only."""

import base64
import hashlib
import json
from collections.abc import Callable
from datetime import datetime
from functools import lru_cache
from heapq import nlargest
from itertools import batched
from typing import Any

from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository, NoteHistoryMetadata
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.journal_repository import NoteJournalMetadata
from application.ports.secret_redactor import SecretRedactor
from application.services._research_support import UowFactory
from application.services.note_instrument_scope import note_instrument_id
from domain.common.enums import JournalEntryType
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage
from domain.research.memory_models import PERSONAL_CONCLUSION_TAG
from domain.research.models import JournalEntry


def entry_kind(entry: JournalEntry) -> str:
    if (
        PERSONAL_CONCLUSION_TAG in entry.topic_tags
        and entry.authored_by == entry.confirmed_by == "user"
        and entry.subject_id is None
        and entry.entry_type is JournalEntryType.NOTE
        and entry.related_entity_type == "external_note_revision"
    ):
        return "PERSONAL_CONCLUSION"
    return "SAVED_DISCUSSION"


class NoteHistoryService:
    PAGE_SIZE = 20
    REVISION_LIMIT = 1000
    JOURNAL_LIMIT = 1000

    def __init__(
        self,
        notes: ExternalNoteRepository,
        uow: UowFactory,
        clock: Clock,
        redactor: SecretRedactor,
        instruments: Callable[[], InstrumentUnitOfWork] | None = None,
    ):
        self._notes, self._uow, self._clock, self._redactor = notes, uow, clock, redactor
        self._instruments = instruments

    def get(self, revision_id: str, *, cursor: str | None = None) -> dict[str, Any]:
        now = self._clock.now()
        anchor = self._notes.revision_metadata(revision_id)
        if anchor is None or anchor.observed_at > now:
            raise DataContractError("Note revision is unavailable")

        @lru_cache(maxsize=256)
        def binding(current: str | None, codes: tuple[str, ...]) -> str | None:
            return note_instrument_id(current, codes, self._instruments)

        instrument_id = binding(anchor.current_instrument_id, anchor.related_provider_codes)

        def in_scope(row: NoteHistoryMetadata) -> bool:
            return row.note_id == anchor.note_id or (
                instrument_id is not None
                and binding(row.current_instrument_id, row.related_provider_codes) == instrument_id
            )

        boundary = None
        expected = None
        if cursor:
            try:
                at, event, expected = json.loads(base64.urlsafe_b64decode(cursor))
                moment = datetime.fromisoformat(at)
                if (
                    moment.tzinfo is None
                    or not isinstance(event, str)
                    or not isinstance(expected, str)
                ):
                    raise ValueError
                boundary = moment, event
            except (ValueError, TypeError, KeyError):
                raise DataContractError("History changed; reload the first page") from None

        # Stream the whole scope but retain only the best page from each source.
        # A recent conclusion can reference a very old revision, so do not cut
        # off the set of journal targets at the last displayed source date.
        digest = hashlib.sha256(json.dumps([revision_id, instrument_id]).encode())
        journal_digest = hashlib.sha256()
        size = min(self.PAGE_SIZE, self.REVISION_LIMIT, self.JOURNAL_LIMIT)
        sources: list[NoteHistoryMetadata] = []
        journals: list[NoteJournalMetadata] = []
        source_count = journal_count = 0
        journal_failed = False
        candidates = self._notes.history_candidates(
            note_id=anchor.note_id,
            instrument_id=instrument_id,
            observed_through=now,
        )
        for batch in batched(filter(in_scope, candidates), 500, strict=False):
            ids = tuple(row.note_revision_id for row in batch if row.coverage is NoteCoverage.FULL)
            for row in batch:
                # Immutable revision ID pins the source. The resolved binding
                # can change independently when a local mapping is corrected.
                digest.update(row.note_revision_id.encode() + b"\0")
                digest.update((binding(row.current_instrument_id, row.related_provider_codes)
                               or "").encode() + b"\0")
                if boundary is None or (row.observed_at, row.note_revision_id) < boundary:
                    sources.append(row)
                    source_count += 1
            sources = nlargest(size, sources, key=lambda r: (r.observed_at, r.note_revision_id))
            if journal_failed or not ids:
                continue
            try:
                with self._uow() as uow:
                    before = None
                    while True:
                        entries = uow.journal.note_history_metadata(
                            ids,
                            recorded_by=now,
                            limit=self.JOURNAL_LIMIT,
                            before=before,
                        )
                        for entry in entries:
                            journal_digest.update(repr(entry).encode())
                            if boundary is None or (entry.created_at, entry.journal_id) < boundary:
                                journals.append(entry)
                                journal_count += 1
                        journals = nlargest(
                            size, journals, key=lambda j: (j.created_at, j.journal_id)
                        )
                        if len(entries) < self.JOURNAL_LIMIT:
                            break
                        last = entries[-1]
                        point = (last.created_at, last.journal_id)
                        if before and point >= before:
                            raise DataContractError("Invalid journal ordering")
                        before = point
            except Exception:
                journals.clear()
                journal_count = 0
                journal_failed = True
        digest.update(b"unavailable" if journal_failed else journal_digest.digest())
        fingerprint = digest.hexdigest()
        if expected is not None and fingerprint != expected:
            raise DataContractError("History changed; reload the first page")

        has_older = source_count > self.REVISION_LIMIT
        journals_status = (
            "UNAVAILABLE"
            if journal_failed
            else ("PARTIAL" if journal_count > self.JOURNAL_LIMIT else "AVAILABLE")
        )
        items: list[dict[str, Any]] = []
        for row in sources:
            items.append(
                {
                    "kind": "NOTE_REVISION",
                    "event_id": row.note_revision_id,
                    "at": row.observed_at,
                    "note_id": row.note_id,
                    "note_revision_id": row.note_revision_id,
                    "version": row.version,
                    "title": self._display(row.title),
                    "coverage": row.coverage.value,
                    "source_timestamp": row.source_timestamp,
                    "instrument_id": binding(row.current_instrument_id, row.related_provider_codes),
                }
            )
        for entry in journals:
            items.append(
                {
                    "kind": "PERSONAL_CONCLUSION"
                    if entry.personal_conclusion
                    else "SAVED_DISCUSSION",
                    "event_id": entry.journal_id,
                    "journal_id": entry.journal_id,
                    "at": entry.created_at,
                    "note_revision_id": entry.related_entity_id,
                    "title": self._display(entry.title),
                    "confirmed_by": entry.confirmed_by,
                    "supersedes_journal_id": entry.supersedes_journal_id,
                }
            )
        page = nlargest(size, items, key=lambda item: (item["at"], item["event_id"]))
        next_cursor = None
        if source_count + journal_count > size:
            key = [page[-1]["at"].isoformat(), page[-1]["event_id"], fingerprint]
            next_cursor = base64.urlsafe_b64encode(json.dumps(key).encode()).decode()
        return {
            "note_revision_id": revision_id,
            "instrument_id": instrument_id,
            "scope": "INSTRUMENT" if instrument_id else "NOTE",
            "scope_basis": "REVISION_PROVIDER_CODE_AND_LOCAL_MAPPING",
            "items": page,
            "cursor": cursor,
            "next_cursor": next_cursor,
            "has_older_revisions": has_older,
            "journals_status": journals_status,
            "coverage": "PARTIAL" if has_older or journals_status != "AVAILABLE" else "COMPLETE",
            "window_start": page[-1]["at"] if page else None,
            "window_end": boundary[0] if boundary else now,
            "as_of": now,
            "execution_effect": False,
        }

    def _display(self, value: str) -> str:
        import re

        return re.sub(
            r'https?://[^\s"<>]+',
            "[REDACTED_URL]",
            self._redactor.redact_text(value),
            flags=re.IGNORECASE,
        )
