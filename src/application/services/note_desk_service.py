"""Moomoo-first durable reads: no model, archive lifecycle, or implicit write."""

import re
from collections.abc import Callable
from datetime import datetime
from typing import Any

from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.services._research_support import UowFactory
from application.services.note_history_service import NoteHistoryService, entry_kind
from application.services.note_instrument_scope import note_instrument_id
from application.services.note_portfolio_context import NotePortfolioContext
from application.services.note_position_preview_service import (
    NotePositionSource,
    cited_position_sources,
)
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind
from domain.external_note.models import ExternalNoteIdentity, ExternalNoteRevision
from domain.research.models import DecisionRecord, JournalEntry


def user_text(revision: ExternalNoteRevision) -> str:
    return "\n".join(
        " ".join(block.body.split())
        for block in revision.blocks
        if block.speaker_kind is NoteSpeakerKind.USER
    )


class NoteDeskService:
    def __init__(
        self,
        notes: ExternalNoteRepository,
        uow_factory: UowFactory,
        clock: Clock,
        redactor: SecretRedactor,
        portfolio_context: NotePortfolioContext | None = None,
        instruments: Callable[[], InstrumentUnitOfWork] | None = None,
    ):
        self._notes, self._uow, self._clock = notes, uow_factory, clock
        self._redactor = redactor
        self._portfolio_context = portfolio_context
        self._instruments = instruments

    def _display_text(self, value: str) -> str:
        return re.sub(
            r'https?://[^\s"<>]+',
            "[REDACTED_URL]",
            self._redactor.redact_text(value),
            flags=re.IGNORECASE,
        )

    def _metadata(
        self,
        identity: ExternalNoteIdentity,
        revision: ExternalNoteRevision,
        previous_read: tuple[ExternalNoteRevision | None, bool] | None = None,
    ) -> dict[str, Any]:
        if previous_read is None:
            try:
                previous = self._notes.previous_revision(revision.note_id, revision.version)
                previous_available = True
            except Exception:  # noqa: BLE001 - an unread predecessor is not a new note
                previous, previous_available = None, False
        else:
            previous, previous_available = previous_read
        if previous is not None and previous.observed_at > self._clock.now():
            previous, previous_available = None, False
        change = "CONTENT_UNAVAILABLE"
        if revision.coverage is NoteCoverage.FULL:
            if not previous_available:
                change = "PREVIOUS_CONTENT_UNAVAILABLE"
            elif previous is None:
                change = "NEW_USER_NOTE" if user_text(revision) else "NO_USER_TEXT"
            elif previous.coverage is NoteCoverage.FULL:
                change = (
                    "USER_TEXT_CHANGED"
                    if user_text(previous) != user_text(revision)
                    else "USER_TEXT_UNCHANGED"
                )
            else:
                change = "PREVIOUS_CONTENT_UNAVAILABLE"
        return {
            "note_id": revision.note_id,
            "note_revision_id": revision.note_revision_id,
            "version": revision.version,
            "title": self._display_text(revision.title),
            "source": identity.source,
            "instrument_id": note_instrument_id(
                identity.primary_instrument_id, revision.related_provider_codes, self._instruments,
            ),
            "related_provider_codes": tuple(
                self._display_text(code) for code in revision.related_provider_codes
            ),
            "coverage": revision.coverage.value,
            "observed_at": revision.observed_at,
            "source_timestamp": revision.source_timestamp,
            "change": "CACHED_TEXT_AVAILABLE"
            if revision.coverage is not NoteCoverage.FULL and revision.summary.strip()
            else change,
            "has_readable_content": bool(revision.blocks or revision.full_body or revision.summary),
            "previous_revision_id": previous.note_revision_id if previous else None,
            "requires_status_update": False,
        }

    def inbox(
        self, *, limit: int = 30, observed_after: datetime | None = None,
        archive_offset: int | None = None,
    ) -> dict[str, Any]:
        if observed_after is not None and observed_after.utcoffset() is None:
            raise DataContractError("observed_after must include a timezone")
        now = self._clock.now()
        fingerprint = None
        more = False
        if archive_offset is None:
            values = self._notes.latest_for_identities(limit=500)
        else:
            values, more, fingerprint = self._notes.browse_latest(
                limit=limit + int(observed_after is not None), offset=archive_offset,
                query="", observed_through=now,
            )
        eligible = [
            (identity, revision)
            for identity, revision in values[:500]
            if revision is not None and identity.source == "MOOMOO_NOTE"
            and revision.observed_at <= now
            and (observed_after is None or revision.observed_at > observed_after)
        ]
        eligible.sort(
            key=lambda value: (value[1].observed_at, value[1].note_revision_id), reverse=True
        )
        # An archive page with a lower date bound reads one extra row. The older
        # rows that follow a filtered result cannot match the same bound.
        if archive_offset is None:
            more = len(values) >= 500
        elif observed_after is not None:
            more = False
        visible = eligible[:limit]
        try:
            predecessors = self._notes.previous_revisions(
                {revision.note_id: revision.version for _, revision in visible}
            )
        except Exception:  # noqa: BLE001 - a failed batch is unknown, not a set of new notes
            predecessors = {}
        items = [
            self._metadata(
                identity,
                revision,
                (
                    predecessors.get(revision.note_id),
                    revision.note_id in predecessors,
                ),
            )
            for identity, revision in visible
        ]
        discussion_coverage = "COMPLETE"
        try:
            with self._uow() as uow:
                entries = uow.journal.list_related(
                    "external_note_revision",
                    tuple(revision.note_revision_id for _, revision in eligible),
                    limit=501,
                    recorded_by=now,
                    personal_conclusion=False,
                )
            discussion_coverage = "PARTIAL" if len(entries) > 500 else "COMPLETE"
            latest_discussions = {}
            for entry in entries[:500]:
                if entry.created_at <= now and entry.related_entity_id not in latest_discussions:
                    latest_discussions[entry.related_entity_id] = entry
            for row in items:
                matched = latest_discussions.get(row["note_revision_id"])
                row["discussion"] = (
                    {"journal_id": matched.journal_id, "created_at": matched.created_at}
                    if matched
                    else None
                )
        except Exception:  # noqa: BLE001 - never hide a note after an incomplete discussion read
            discussion_coverage = "UNAVAILABLE"
        return {
            "items": items,
            "as_of": now,
            "returned_count": min(len(eligible), limit),
            "has_more": len(eligible) > limit or more,
            **({"snapshot": fingerprint} if fingerprint is not None else {}),
            "coverage": "PARTIAL" if len(values) >= 500 else "COMPLETE",
            "basis": "LATEST_SYNCED_REVISIONS",
            "discussion_coverage": discussion_coverage,
            "execution_effect": False,
        }

    def browse(
        self, *, limit: int = 30, offset: int = 0, query: str = "", snapshot: str | None = None,
    ) -> dict[str, Any]:
        if not 1 <= limit <= 100 or offset < 0 or len(query) > 200:
            raise DataContractError("Invalid note browsing range")
        now = self._clock.now()
        values, has_more, fingerprint = self._notes.browse_latest(
            snapshot=snapshot,
            limit=limit,
            offset=offset,
            query=query,
            observed_through=now,
        )
        try:
            previous = self._notes.previous_revisions(
                {revision.note_id: revision.version for _, revision in values}
            )
        except Exception:  # noqa: BLE001 - unread predecessors must stay unknown
            previous = {}
        return {
            "items": [
                self._metadata(
                    identity,
                    revision,
                    (
                        previous.get(revision.note_id),
                        revision.note_id in previous,
                    ),
                )
                for identity, revision in values
            ],
            "offset": offset,
            "snapshot": fingerprint,
            "returned_count": len(values),
            "has_more": has_more,
            "as_of": now,
            "coverage": "COMPLETE",
            "basis": "LATEST_SYNCED_REVISIONS",
            "discussion_coverage": "NOT_LOADED",
            "execution_effect": False,
        }

    def history(self, revision_id: str, *, cursor: str | None = None) -> dict[str, Any]:
        return NoteHistoryService(
            self._notes, self._uow, self._clock, self._redactor, self._instruments,
        ).get(
            revision_id,
            cursor=cursor,
        )

    def conclusion_receipt(self, revision_id: str, request_id: str) -> dict[str, Any]:
        revision = self._notes.revision_by_id(revision_id)
        if revision is None or revision.observed_at > self._clock.now():
            raise DataContractError("Note revision is unavailable")
        with self._uow() as uow:
            entry = uow.journal.get_by_idempotency_key(request_id)
        if entry is None:
            return {"status": "NOT_FOUND", "note_revision_id": revision_id}
        if (
            entry_kind(entry) != "PERSONAL_CONCLUSION"
            or entry.related_entity_id != revision_id
            or entry.created_at > self._clock.now()
        ):
            raise DataContractError("Conclusion receipt does not match this note")
        return {
            "status": "RECORDED",
            "note_revision_id": revision_id,
            "journal_id": entry.journal_id,
            "created_at": entry.created_at,
            "title": self._display_text(entry.title),
            "formal_judgment_updated": False,
        }

    def saved_conclusions(
        self, revision_id: str, *, decision_id: str | None, journal_id: str | None,
        private_content_authorized: bool, text_offset: int,
    ) -> dict[str, Any]:
        if journal_id is not None:
            if not private_content_authorized:
                raise DataContractError("Explicit authorization is required to read private text")
            entry, cutoff = self._saved_conclusion(revision_id, decision_id, journal_id)
            return {
                **self._conclusion_scope(revision_id, decision_id, cutoff),
                "discussion_content": self._discussion_text(entry, text_offset, 6000),
            }
        _, revision, now = self._visible_note(revision_id)
        if revision.coverage is not NoteCoverage.FULL:
            raise DataContractError("Full note revision is unavailable")
        cutoff = now
        with self._uow() as uow:
            if decision_id is not None:
                cutoff = self._decision_note_cutoff(
                    uow.decisions.get(decision_id), decision_id, revision, now,
                )
            entries = uow.journal.list_related(
                "external_note_revision", (revision_id,), limit=11, recorded_by=cutoff,
                personal_conclusion=True,
            )
            return {
                **self._conclusion_scope(revision_id, decision_id, cutoff),
                "discussion_history": [self._discussion_summary(entry) for entry in entries[:10]],
                "discussion_coverage": "PARTIAL" if len(entries) > 10 else "COMPLETE",
            }

    def conclusion_position_source(
        self, revision_id: str, *, decision_id: str | None, journal_id: str, snapshot_id: str,
    ) -> tuple[NotePositionSource, datetime, datetime | None]:
        entry, cutoff = self._saved_conclusion(revision_id, decision_id, journal_id)
        for reference in self._conclusion_position_sources(entry):
            if reference.snapshot_id == snapshot_id:
                return reference, entry.created_at, cutoff if decision_id is not None else None
        raise DataContractError("This conclusion has no exact reference to the snapshot")

    def _saved_conclusion(
        self, revision_id: str, decision_id: str | None, journal_id: str,
    ) -> tuple[JournalEntry, datetime]:
        _, revision, now = self._visible_note(revision_id)
        if revision.coverage is not NoteCoverage.FULL:
            raise DataContractError("Full note revision is unavailable")
        cutoff = now
        with self._uow() as uow:
            if decision_id is not None:
                cutoff = self._decision_note_cutoff(
                    uow.decisions.get(decision_id), decision_id, revision, now,
                )
            entry = uow.journal.get(journal_id)
        if (
            entry.journal_id != journal_id
            or entry.related_entity_id != revision_id
            or entry_kind(entry) != "PERSONAL_CONCLUSION"
            or entry.created_at > cutoff
        ):
            raise DataContractError("Conclusion is outside this revision or cutoff")
        return entry, cutoff

    @staticmethod
    def _conclusion_scope(
        revision_id: str, decision_id: str | None, cutoff: datetime,
    ) -> dict[str, Any]:
        return {
            "note_revision_id": revision_id, "cutoff_decision_id": decision_id,
            "cutoff": cutoff if decision_id is not None else None,
        }

    @staticmethod
    def _decision_note_cutoff(
        decision: DecisionRecord, decision_id: str, revision: ExternalNoteRevision, now: datetime,
    ) -> datetime:
        cutoff = decision.decided_at
        if (
            decision.decision_id != decision_id
            or decision.external_note_revision_id != revision.note_revision_id
            or not revision.observed_at <= cutoff <= decision.recorded_at <= now
            or (revision.source_timestamp or revision.observed_at) > cutoff
        ):
            raise DataContractError("This revision is unavailable at the Decision cutoff")
        return cutoff

    def _discussion_summary(
        self, entry: JournalEntry, *, preview: bool = False,
    ) -> dict[str, Any]:
        return {
            "journal_id": entry.journal_id,
            "entry_kind": entry_kind(entry),
            "note_revision_id": entry.related_entity_id,
            "title": self._display_text(entry.title),
            "created_at": entry.created_at,
            "confirmed_by": entry.confirmed_by,
            "supersedes_journal_id": entry.supersedes_journal_id,
            "body_preview": self._display_text(entry.body_markdown)[:1000] if preview else None,
            "body_truncated": len(entry.body_markdown) > 1000,
        }

    def _discussion_text(
        self, entry: JournalEntry, text_offset: int, max_chars: int,
    ) -> dict[str, Any]:
        content = self._display_text(entry.body_markdown)
        if not 0 <= text_offset <= len(content) or not 1 <= max_chars <= 12000:
            raise DataContractError("Discussion text page is outside its bounds")
        end = min(len(content), text_offset + max_chars)
        position_sources = self._conclusion_position_sources(entry)
        return {
            "journal_id": entry.journal_id,
            "note_revision_id": entry.related_entity_id,
            "created_at": entry.created_at,
            "authored_by": entry.authored_by,
            "topic_tags": tuple(self._display_text(tag) for tag in entry.topic_tags),
            "text": content[text_offset:end],
            "text_offset": text_offset,
            "next_text_offset": end if end < len(content) else None,
            **({"position_sources": position_sources} if position_sources else {}),
        }

    @staticmethod
    def _conclusion_position_sources(entry: JournalEntry) -> tuple[NotePositionSource, ...]:
        if entry.related_entity_id and entry_kind(entry) == "PERSONAL_CONCLUSION":
            return cited_position_sources(entry.body_markdown, entry.related_entity_id)
        return ()

    def history_trades(
        self,
        revision_id: str,
        *,
        start: datetime,
        end: datetime,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        revision = self._notes.revision_by_id(revision_id)
        if revision is None or revision.observed_at > self._clock.now():
            raise DataContractError("Note revision is unavailable")
        identity = self._notes.get(revision.note_id)
        if identity is None or identity.source != "MOOMOO_NOTE":
            raise DataContractError("Note identity is unavailable")
        if self._portfolio_context is None:
            return {"status": "UNAVAILABLE", "items": [], "next_cursor": None}
        return self._portfolio_context.get(
            note_instrument_id(
                identity.primary_instrument_id, revision.related_provider_codes, self._instruments,
            ),
            now=self._clock.now(),
            cursor=cursor,
            transaction_start=start,
            transaction_end=end,
            transactions_only=True,
        )

    def _visible_note(
        self, revision_id: str,
    ) -> tuple[ExternalNoteIdentity, ExternalNoteRevision, datetime]:
        revision = self._notes.revision_by_id(revision_id)
        now = self._clock.now()
        if revision is None or revision.observed_at > now:
            raise DataContractError("Note revision is unavailable")
        identity = self._notes.get(revision.note_id)
        if identity is None or identity.source != "MOOMOO_NOTE":
            raise DataContractError("Moomoo note identity is unavailable")
        return identity, revision, now

    def _saved_account_context(
        self, instrument_id: str | None, now: datetime, cursor: str | None,
    ) -> dict[str, Any]:
        if self._portfolio_context is None:
            return {"status": "UNAVAILABLE", "items": [], "next_cursor": None}
        return self._portfolio_context.get(instrument_id, now=now, cursor=cursor)

    def account_context(self, revision_id: str, *, cursor: str | None = None) -> dict[str, Any]:
        identity, revision, now = self._visible_note(revision_id)
        instrument_id = note_instrument_id(
            identity.primary_instrument_id, revision.related_provider_codes, self._instruments,
        )
        return {
            "note_revision_id": revision.note_revision_id,
            "instrument_id": instrument_id,
            "portfolio_context": self._saved_account_context(instrument_id, now, cursor),
        }

    def note(
        self,
        note_revision_id: str,
        *,
        include_content: bool = False,
        private_content_authorized: bool = False,
        block_index: int = 0,
        text_offset: int = 0,
        max_chars: int = 6000,
        journal_id: str | None = None,
        context_cursor: str | None = None,
        include_discussions: bool = True,
        include_portfolio: bool = True,
        cutoff_decision_id: str | None = None,
    ) -> dict[str, Any]:
        if include_content and not private_content_authorized:
            raise DataContractError(
                "Explicit owner authorization is required to read private note text"
            )
        identity, revision, now = self._visible_note(note_revision_id)
        if cutoff_decision_id is None:
            result = self._metadata(identity, revision)
        else:
            with self._uow() as uow:
                cutoff = self._decision_note_cutoff(
                    uow.decisions.get(cutoff_decision_id), cutoff_decision_id, revision, now,
                )
            result = {
                "note_revision_id": revision.note_revision_id,
                "coverage": revision.coverage.value,
                "cutoff_decision_id": cutoff_decision_id,
                "cutoff": cutoff,
            }
        # Readability is independent of completeness. A list excerpt is original
        # cached text, but cannot certify a full source or its speaker attribution.
        blocks: list[dict[str, Any]] = (
            [
                {
                    "ordinal": b.ordinal,
                    "speaker_kind": b.speaker_kind.value,
                    "speaker_label": b.speaker_label,
                    "section_date": b.section_date,
                    "body": b.body,
                }
                for b in revision.blocks
            ]
            if revision.coverage is NoteCoverage.FULL
            else []
        )
        if not blocks:
            cached_text = (
                revision.full_body if revision.coverage is NoteCoverage.FULL else None
            ) or revision.summary
            if cached_text.strip():
                blocks = [
                    {
                        "ordinal": 0,
                        "speaker_kind": "UNATTRIBUTED",
                        "speaker_label": "Cached original text · attribution unverified",
                        "section_date": None,
                        "body": cached_text,
                    }
                ]
        result["blocks"] = [
            {
                "index": i,
                "ordinal": b["ordinal"],
                "speaker_kind": b["speaker_kind"],
                "speaker_label": self._display_text(b["speaker_label"]),
                "section_date": b["section_date"],
                "characters": len(self._display_text(b["body"])),
            }
            for i, b in enumerate(blocks)
            if block_index <= i < block_index + 10
        ]
        result["block_count"] = len(blocks)
        result["block_descriptors_have_more"] = block_index + 10 < len(blocks)
        result["content"] = None
        result["discussion_content"] = None
        if include_content and journal_id is None and blocks:
            if not 0 <= block_index < len(blocks) or text_offset < 0 or not 1 <= max_chars <= 12000:
                raise DataContractError("Note text page is outside its bounds")
            block = blocks[block_index]
            display_text = self._display_text(block["body"])
            if text_offset > len(display_text):
                raise DataContractError("Note text offset is outside this block")
            end = min(len(display_text), text_offset + max_chars)
            result["content"] = {
                "block_index": block_index,
                "speaker_kind": block["speaker_kind"],
                "speaker_label": self._display_text(block["speaker_label"]),
                "section_date": block["section_date"],
                "text": display_text[text_offset:end],
                "content_basis": "FULL_BODY"
                if revision.coverage is NoteCoverage.FULL
                else "CACHED_LIST_TEXT",
                "content_redacted": display_text != block["body"],
                "offset_basis": "REDACTED_DISPLAY_TEXT",
                "text_offset": text_offset,
                "next_text_offset": end if end < len(display_text) else None,
                "next_block_index": block_index + 1
                if end == len(display_text) and block_index + 1 < len(blocks)
                else None,
            }
        if cutoff_decision_id is not None:
            return result
        if journal_id is not None:
            with self._uow() as uow:
                journal = uow.journal.get(journal_id)
            linked = self._notes.revision_metadata(journal.related_entity_id or "")
            if (
                journal.related_entity_type != "external_note_revision"
                or linked is None
                or linked.note_id != revision.note_id
                or linked.observed_at > now
                or linked.coverage is not NoteCoverage.FULL
                or journal.created_at > now
            ):
                raise DataContractError("Discussion does not belong to this note")
            if include_content:
                result["discussion_content"] = self._discussion_text(
                    journal, text_offset, max_chars
                )
        if include_discussions:
            try:
                revisions = self._notes.visible_revision_ids(
                    revision.note_id, observed_through=now, limit=51,
                )
                ids = revisions[:50]
                with self._uow() as uow:
                    discussion = uow.journal.list_related(
                        "external_note_revision", ids, limit=51, recorded_by=now,
                    )
                preview = include_content and private_content_authorized and journal_id is None
                result["discussion_history"] = [
                    self._discussion_summary(j, preview=preview)
                    for j in discussion[:10]
                    if j.created_at <= now
                ]
                result["discussion_coverage"] = (
                    "PARTIAL" if len(discussion) > 10 or len(revisions) > 50 else "COMPLETE"
                )
            except Exception:  # noqa: BLE001 - history failure must not block reading source text
                result["discussion_history"] = []
                result["discussion_coverage"] = "UNAVAILABLE"
        result["recording_hint"] = (
            {
                "tool": "research_memory_append",
                "operation": "journal",
                "case_id": None,
                "related_entity_type": "external_note_revision",
                "related_entity_id": note_revision_id,
                "requires_explicit_user_request": True,
            }
            if revision.coverage is NoteCoverage.FULL
            else None
        )
        if include_portfolio and not include_content:
            result["portfolio_context"] = self._saved_account_context(
                result["instrument_id"], now, context_cursor,
            )
        result["formal_judgment_updated"] = False
        return result
