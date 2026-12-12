"""Note-led history: immutable source metadata and explicit owner records only."""

import base64
import hashlib
import json
from collections.abc import Callable
from functools import lru_cache
from typing import Any

from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository, NoteHistoryMetadata
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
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
        self, notes: ExternalNoteRepository, uow: UowFactory, clock: Clock,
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

        rows, has_older = self._notes.history_metadata(
            note_id=anchor.note_id,
            instrument_id=instrument_id,
            observed_through=now,
            limit=self.REVISION_LIMIT,
            include=in_scope,
        )
        items = []
        full_revision_ids: list[str] = []
        for row in rows:
            row_instrument = binding(row.current_instrument_id, row.related_provider_codes)
            if row.coverage is NoteCoverage.FULL:
                full_revision_ids.append(row.note_revision_id)
            items.append({
                "kind": "NOTE_REVISION",
                "event_id": row.note_revision_id,
                "at": row.observed_at,
                "note_id": row.note_id,
                "note_revision_id": row.note_revision_id,
                "version": row.version,
                "title": self._display(row.title),
                "coverage": row.coverage.value,
                "source_timestamp": row.source_timestamp,
                "instrument_id": row_instrument,
            })
        journals_status = "AVAILABLE"
        try:
            with self._uow() as uow:
                journals = uow.journal.note_history_metadata(
                    tuple(full_revision_ids),
                    limit=self.JOURNAL_LIMIT + 1,
                    recorded_by=now,
                )
            journals_status = "PARTIAL" if len(journals) > self.JOURNAL_LIMIT else "AVAILABLE"
            for entry in journals[: self.JOURNAL_LIMIT]:
                if entry.created_at > now:
                    continue
                items.append(
                    {
                        "kind": ("PERSONAL_CONCLUSION" if entry.personal_conclusion
                                 else "SAVED_DISCUSSION"),
                        "event_id": entry.journal_id,
                        "journal_id": entry.journal_id,
                        "at": entry.created_at,
                        "note_revision_id": entry.related_entity_id,
                        "title": self._display(entry.title),
                        "confirmed_by": entry.confirmed_by,
                        "supersedes_journal_id": entry.supersedes_journal_id,
                    }
                )
        except Exception:  # noqa: BLE001 - source history stays readable on journal failure
            journals_status = "UNAVAILABLE"
        items.sort(key=lambda row: (row["at"], row["event_id"]), reverse=True)
        fingerprint = hashlib.sha256(
            json.dumps(
                [revision_id, instrument_id, has_older, journals_status, items],
                default=str,
                sort_keys=True,
            ).encode()
        ).hexdigest()
        offset = 0
        if cursor:
            try:
                token = json.loads(base64.urlsafe_b64decode(cursor))
                offset = token["offset"]
                if (
                    token["fingerprint"] != fingerprint
                    or type(offset) is not int
                    or not 0 <= offset < len(items)
                ):
                    raise ValueError("changed")
            except (ValueError, TypeError, KeyError):
                raise DataContractError("History changed; reload the first page") from None
        page = items[offset : offset + self.PAGE_SIZE]
        next_offset = offset + len(page)
        next_cursor = (
            base64.urlsafe_b64encode(
                json.dumps(
                    {
                        "fingerprint": fingerprint,
                        "offset": next_offset,
                    }
                ).encode()
            ).decode()
            if next_offset < len(items)
            else None
        )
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
            "window_end": items[offset - 1]["at"] if offset else now,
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
