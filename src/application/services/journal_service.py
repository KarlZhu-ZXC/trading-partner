"""JournalService — confirmed Journal append + structured search (Phase 1C C4b2).

Not registered as a public MCP tool in this slice (C5). Host must only call
append after the user explicitly requests a durable journal entry.
"""

from __future__ import annotations

import hashlib
from datetime import datetime

from application.dto.playbook import PlaybookSaveInput, PlaybookSnapshot, PlaybookVersion
from application.dto.research_memory import (
    JournalEntryDTO,
    JournalSearchPageDTO,
    ResearchSearchQuery,
)
from application.dto.tool_envelope import DUPLICATE_IDEMPOTENCY_KEY, ToolEnvelope
from application.dto.trade_retro import RETRO_ACTION_FOLLOW_UP_TAG
from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.id_generator import IdGenerator
from application.ports.secret_redactor import SecretRedactor
from application.services._research_memory_write_support import (
    audit_summary,
    compute_journal_idempotency_payload_sha256,
    prepare_topic_tags,
    redact_required_text,
    schema_version,
    stable_dedupe_strs,
    validate_journal_related_entity,
    validate_journal_supersedes,
)
from application.services._research_support import (
    UowFactory,
    envelope_failure,
    envelope_success,
    normalize_idempotency_key,
    require_confirm_reviewer,
)
from application.services.playbook_versions import PLAYBOOK_HEADER, decode_playbook, read_playbook
from domain.common.enums import JournalEntryType, ResearchSearchEntityType
from domain.common.errors import DataContractError, DuplicateIdempotencyKey, InputValidationError
from domain.common.ids import EntityIdPrefix
from domain.common.time import require_aware_datetime
from domain.research.models import JournalEntry


class JournalService:
    def __init__(
        self,
        uow_factory: UowFactory,
        clock: Clock,
        id_generator: IdGenerator,
        secret_redactor: SecretRedactor,
        external_notes: ExternalNoteRepository | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._external_notes = external_notes
        self._clock = clock
        self._id_generator = id_generator
        self._redactor = secret_redactor

    def playbook_versions(
        self, *, offset: int = 0, cutoff: datetime | None = None,
    ) -> dict[str, object]:
        as_of = self._playbook_as_of(cutoff)
        with self._uow_factory() as uow:
            entries = uow.journal.list_tagged_notes(
                "playbook_v1", limit=100, offset=offset, recorded_by=as_of,
            )
            has_more = len(entries) == 100 and bool(
                uow.journal.list_tagged_notes(
                    "playbook_v1", limit=1, offset=offset + 100, recorded_by=as_of,
                )
            )
        versions = [decode_playbook(entry, as_of) for entry in entries]
        return {
            "as_of": as_of.isoformat(), "offset": offset, "has_more": has_more,
            "unavailable_count": sum(version is None for version in versions),
            "items": [version.model_dump(mode="json") for version in versions if version],
        }

    def playbook_uses(self, version_id: str, cutoff: datetime) -> dict[str, object]:
        through = self._playbook_as_of(cutoff)
        with self._uow_factory() as uow:
            version = read_playbook(uow, version_id, through)
            count, recent = uow.decisions.playbook_uses(
                version.snapshot.method_code, version_id, since=version.created_at, through=through,
            )
        return {
            "version_id": version_id, "count": count,
            "recent": [
                {"decision_id": key, "subject_id": subject, "decided_at": at.isoformat(),
                 "decision_type": kind} for key, subject, at, kind in recent
            ],
        }

    def playbook_receipt(self, request_id: str) -> PlaybookVersion | None:
        with self._uow_factory() as uow:
            entry = uow.journal.get_by_idempotency_key(request_id)
        return decode_playbook(entry, self._clock.now()) if entry else None

    def playbook_version(
        self, version_id: str, cutoff: datetime | None = None,
    ) -> PlaybookVersion:
        as_of = self._playbook_as_of(cutoff)
        with self._uow_factory() as uow:
            return read_playbook(uow, version_id, as_of)

    def _playbook_as_of(self, cutoff: datetime | None) -> datetime:
        now = self._clock.now()
        as_of = require_aware_datetime(cutoff, field_name="cutoff") if cutoff else now
        if as_of > now:
            raise DataContractError("Playbook cutoff must be visible at this read")
        return as_of

    def save_playbook(self, request: PlaybookSaveInput) -> PlaybookVersion:
        now = self._clock.now()
        with self._uow_factory() as uow:
            parent = (
                read_playbook(uow, request.supersedes_version_id, now)
                if request.supersedes_version_id else None
            )
        code = parent.snapshot.method_code if parent else (
            "playbook:" + hashlib.sha256(request.idempotency_key.encode()).hexdigest()
        )
        snapshot = PlaybookSnapshot(
            applicability=request.applicability, rules=request.rules, status=request.status,
            method_code=code, authorization_note=request.authorization_note,
        )
        saved = self.append(
            subject_id=None, entry_type=JournalEntryType.NOTE, title=request.title,
            body_markdown=PLAYBOOK_HEADER + snapshot.model_dump_json(indent=2) + "\n```",
            authored_by="user", confirmed_by="user", instrument_ids=request.instrument_ids,
            topic_tags=("playbook_v1",), related_entity_type=None, related_entity_id=None,
            supersedes_journal_id=request.supersedes_version_id,
            idempotency_key=request.idempotency_key,
        )
        if not saved.ok or saved.data is None:
            raise DataContractError("Playbook version could not be saved with this exact request")
        with self._uow_factory() as uow:
            return read_playbook(uow, saved.data.journal_id, self._clock.now())

    def append(
        self,
        *,
        subject_id: str | None,
        entry_type: JournalEntryType,
        title: str,
        body_markdown: str,
        authored_by: str,
        confirmed_by: str,
        instrument_ids: tuple[str, ...],
        topic_tags: tuple[str, ...],
        related_entity_type: str | None,
        related_entity_id: str | None,
        supersedes_journal_id: str | None,
        idempotency_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        return self._append(
            subject_id=subject_id,
            entry_type=entry_type,
            title=title,
            body_markdown=body_markdown,
            authored_by=authored_by,
            confirmed_by=confirmed_by,
            instrument_ids=instrument_ids,
            topic_tags=topic_tags,
            related_entity_type=related_entity_type,
            related_entity_id=related_entity_id,
            supersedes_journal_id=supersedes_journal_id,
            idempotency_key=idempotency_key,
            allow_chart_version=False,
            allow_catalyst_impact=False,
            allow_valuation=False,
        )

    def append_chart_version(
        self,
        *,
        subject_id: str | None,
        title: str,
        body_markdown: str,
        instrument_id: str,
        parent_journal_id: str | None,
        idempotency_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        """Internal trusted-capture write path; never exposed by a capability DTO."""
        return self._append(
            subject_id=subject_id,
            entry_type=JournalEntryType.NOTE,
            title=title,
            body_markdown=body_markdown,
            authored_by="user",
            confirmed_by="user",
            instrument_ids=(instrument_id,),
            topic_tags=("chart_drawings_v1",),
            related_entity_type=None,
            related_entity_id=None,
            supersedes_journal_id=parent_journal_id,
            idempotency_key=idempotency_key,
            allow_chart_version=True,
            allow_catalyst_impact=False,
            allow_valuation=False,
        )

    def append_catalyst_impact(
        self,
        *,
        subject_id: str | None,
        body_markdown: str,
        instrument_ids: tuple[str, ...],
        idempotency_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        """Internal exact-event review path; not exposed by generic Journal inputs."""
        return self._append(
            subject_id=subject_id,
            entry_type=JournalEntryType.NOTE,
            title="Catalyst outcome impact review",
            body_markdown=body_markdown,
            authored_by="user",
            confirmed_by="user",
            instrument_ids=instrument_ids,
            topic_tags=("catalyst_impact_v1",),
            related_entity_type=None,
            related_entity_id=None,
            supersedes_journal_id=None,
            idempotency_key=idempotency_key,
            allow_chart_version=False,
            allow_catalyst_impact=True,
            allow_valuation=False,
        )

    def append_valuation(
        self,
        *,
        subject_id: str,
        body_markdown: str,
        instrument_id: str,
        supersedes_journal_id: str | None,
        idempotency_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        """Internal validated valuation write; no caller-supplied facts via generic Journal."""
        return self._append(
            subject_id=subject_id,
            entry_type=JournalEntryType.NOTE,
            title="Valuation assumption snapshot",
            body_markdown=body_markdown,
            authored_by="user",
            confirmed_by="user",
            instrument_ids=(instrument_id,),
            topic_tags=("valuation_v1",),
            related_entity_type=None,
            related_entity_id=None,
            supersedes_journal_id=supersedes_journal_id,
            idempotency_key=idempotency_key,
            allow_chart_version=False,
            allow_catalyst_impact=False,
            allow_valuation=True,
        )

    def append_sleeve_ledger(
        self, *, body_markdown: str, instrument_id: str, scope_tag: str, account_tag: str,
        parent_id: str | None, slot_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        return self._append(
            subject_id=None, entry_type=JournalEntryType.NOTE, title="Position sleeve ledger",
            body_markdown=body_markdown, authored_by="user", confirmed_by="user",
            instrument_ids=(instrument_id,),
            topic_tags=("sleeve_ledger_v1", scope_tag, account_tag),
            related_entity_type=None, related_entity_id=None, supersedes_journal_id=parent_id,
            idempotency_key=slot_key, allow_chart_version=False, allow_catalyst_impact=False,
            allow_valuation=False, allow_sleeves=True,
        )

    def append_theme_membership(
        self, *, body_markdown: str, instrument_ids: tuple[str, ...],
        scope_tag: str, parent_id: str | None, slot_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        return self._append(
            subject_id=None, entry_type=JournalEntryType.NOTE, title="Theme membership",
            body_markdown=body_markdown, authored_by="user", confirmed_by="user",
            instrument_ids=instrument_ids, topic_tags=("theme_membership_v1", scope_tag),
            related_entity_type=None, related_entity_id=None, supersedes_journal_id=parent_id,
            idempotency_key=slot_key, allow_chart_version=False, allow_catalyst_impact=False,
            allow_valuation=False, allow_theme_membership=True,
        )

    def append_activity_reason(
        self, *, title: str, body: str, tags: tuple[str, ...], parent: str | None, slot: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        return self._append(
            subject_id=None, entry_type=JournalEntryType.NOTE, title=title, body_markdown=body,
            authored_by="user", confirmed_by="user", instrument_ids=(), topic_tags=tags,
            related_entity_type=None, related_entity_id=None, supersedes_journal_id=parent,
            idempotency_key=slot, allow_chart_version=False, allow_catalyst_impact=False,
            allow_valuation=False, allow_activity_reason=True,
        )

    def append_retro_action_follow_up(
        self, *, scope: str, status: str, note: str, idempotency_key: str,
    ) -> ToolEnvelope[JournalEntryDTO]:
        return self._append(
            subject_id=None, entry_type=JournalEntryType.NOTE,
            title="Period review action follow-up",
            body_markdown=note, authored_by="user", confirmed_by="user", instrument_ids=(),
            topic_tags=(RETRO_ACTION_FOLLOW_UP_TAG, scope, status.lower()),
            related_entity_type=None, related_entity_id=None, supersedes_journal_id=None,
            idempotency_key=idempotency_key, allow_chart_version=False, allow_catalyst_impact=False,
            allow_valuation=False, allow_retro_action=True,
        )

    def _append(
        self,
        *,
        subject_id: str | None,
        entry_type: JournalEntryType,
        title: str,
        body_markdown: str,
        authored_by: str,
        confirmed_by: str,
        instrument_ids: tuple[str, ...],
        topic_tags: tuple[str, ...],
        related_entity_type: str | None,
        related_entity_id: str | None,
        supersedes_journal_id: str | None,
        idempotency_key: str,
        allow_chart_version: bool,
        allow_catalyst_impact: bool,
        allow_valuation: bool,
        allow_sleeves: bool = False,
        allow_theme_membership: bool = False,
        allow_retro_action: bool = False,
        allow_activity_reason: bool = False,
    ) -> ToolEnvelope[JournalEntryDTO]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        try:
            require_confirm_reviewer(confirmed_by, action="journal_append")
            confirmer = confirmed_by.strip()
            author = authored_by.strip()
            if not author:
                raise InputValidationError(
                    "authored_by must be non-blank",
                    details={"field": "authored_by"},
                )

            subject_id_n: str | None
            if subject_id is None:
                subject_id_n = None
            else:
                subject_id_n = subject_id.strip()
                if not subject_id_n:
                    raise InputValidationError(
                        "subject_id must be non-blank when provided",
                        details={"field": "subject_id"},
                    )

            title_r = redact_required_text(title, self._redactor, field="title")
            body_r = redact_required_text(body_markdown, self._redactor, field="body_markdown")
            instruments = stable_dedupe_strs(instrument_ids)
            tags = prepare_topic_tags(topic_tags, self._redactor)
            if "chart_drawings_v1" in tags and not allow_chart_version:
                raise InputValidationError(
                    "Chart drawing versions require the dedicated trusted snapshot workflow."
                )

            if "catalyst_impact_v1" in tags and not allow_catalyst_impact:
                raise InputValidationError(
                    "Catalyst impact notes require the dedicated exact-event review workflow."
                )

            if "valuation_v1" in tags and not allow_valuation:
                raise InputValidationError(
                    "Valuation versions require the dedicated validated valuation workflow."
                )

            if "sleeve_ledger_v1" in tags and not allow_sleeves:
                raise InputValidationError(
                    "Sleeve ledger versions require their dedicated reviewed source workflow."
                )

            if "theme_membership_v1" in tags and not allow_theme_membership:
                raise InputValidationError(
                    "Theme membership versions require their dedicated confirmation workflow."
                )

            if "activity_reason_v1" in tags and not allow_activity_reason:
                raise InputValidationError("Activity reasons require saved-fill confirmation.")

            if RETRO_ACTION_FOLLOW_UP_TAG in tags and not allow_retro_action:
                raise InputValidationError(
                    "Period review action records require the exact action follow-up workflow."
                )

            rel_type = related_entity_type.strip() if related_entity_type is not None else None
            rel_id = related_entity_id.strip() if related_entity_id is not None else None
            if rel_type is not None and not rel_type:
                raise InputValidationError(
                    "related_entity_type must be non-blank when provided",
                    details={"field": "related_entity_type"},
                )
            if rel_id is not None and not rel_id:
                raise InputValidationError(
                    "related_entity_id must be non-blank when provided",
                    details={"field": "related_entity_id"},
                )

            supersedes = (
                supersedes_journal_id.strip() if supersedes_journal_id is not None else None
            )
            if supersedes is not None and not supersedes:
                raise InputValidationError(
                    "supersedes_journal_id must be non-blank when provided",
                    details={"field": "supersedes_journal_id"},
                )

            key = normalize_idempotency_key(idempotency_key)
            payload_sha = compute_journal_idempotency_payload_sha256(
                subject_id=subject_id_n,
                entry_type=entry_type,
                title=title_r,
                body_markdown=body_r,
                authored_by=author,
                confirmed_by=confirmer,
                instrument_ids=instruments,
                topic_tags=tags,
                related_entity_type=rel_type,
                related_entity_id=rel_id,
                supersedes_journal_id=supersedes,
            )

            with self._uow_factory() as uow:
                existing = uow.journal.get_by_idempotency_key(key)
                if existing is not None:
                    existing_sha = compute_journal_idempotency_payload_sha256(
                        subject_id=existing.subject_id,
                        entry_type=existing.entry_type,
                        title=existing.title,
                        body_markdown=existing.body_markdown,
                        authored_by=existing.authored_by,
                        confirmed_by=existing.confirmed_by,
                        instrument_ids=existing.instrument_ids,
                        topic_tags=existing.topic_tags,
                        related_entity_type=existing.related_entity_type,
                        related_entity_id=existing.related_entity_id,
                        supersedes_journal_id=existing.supersedes_journal_id,
                    )
                    if existing_sha != payload_sha:
                        raise DuplicateIdempotencyKey(
                            "idempotency_key already used with a different payload",
                            details={
                                "idempotency_key": key,
                                "existing_journal_id": existing.journal_id,
                            },
                        )
                    # Same key + same payload: return existing; no re-index/audit.
                    return envelope_success(
                        request_id=request_id,
                        clock=self._clock,
                        data=JournalEntryDTO.from_domain(existing),
                        warnings=(DUPLICATE_IDEMPOTENCY_KEY,),
                        degraded=True,
                    )

                if subject_id_n is not None:
                    uow.subjects.get(subject_id_n)

                created_at = self._clock.now()
                validate_journal_related_entity(
                    uow,
                    subject_id=subject_id_n,
                    created_at=created_at,
                    related_entity_type=rel_type,
                    related_entity_id=rel_id,
                    external_notes=self._external_notes,
                )
                validate_journal_supersedes(
                    uow,
                    subject_id=subject_id_n,
                    created_at=created_at,
                    supersedes_journal_id=supersedes,
                )

                journal_id = self._id_generator.new(EntityIdPrefix.JOURNAL)
                entry = JournalEntry(
                    journal_id=journal_id,
                    subject_id=subject_id_n,
                    entry_type=entry_type,
                    title=title_r,
                    body_markdown=body_r,
                    created_at=created_at,
                    authored_by=author,
                    confirmed_by=confirmer,
                    instrument_ids=instruments,
                    topic_tags=tags,
                    related_entity_type=rel_type,
                    related_entity_id=rel_id,
                    supersedes_journal_id=supersedes,
                    schema_version=schema_version(),
                )
                # Frozen order: business → Search → Audit → commit.
                uow.journal.add(
                    entry,
                    idempotency_key=key,
                    idempotency_payload_sha256=payload_sha,
                )
                uow.search_index.index(ResearchSearchEntityType.JOURNAL, journal_id)
                linked: list[str] = []
                if rel_id is not None:
                    linked.append(rel_id)
                if supersedes is not None:
                    linked.append(supersedes)
                uow.audit.append(
                    "phase1c.journal.appended",
                    audit_summary(
                        action="append",
                        entity_type="journal",
                        entity_id=journal_id,
                        subject_id=subject_id_n,
                        actor=author,
                        confirmed_by=confirmer,
                        content_sha256=payload_sha,
                        linked_entity_ids=tuple(linked),
                        idempotency_key=key,
                    ),
                    request_id=request_id,
                )
                uow.commit()
                return envelope_success(
                    request_id=request_id,
                    clock=self._clock,
                    data=JournalEntryDTO.from_domain(entry),
                )
        except Exception as exc:  # noqa: BLE001
            return envelope_failure(
                request_id=request_id,
                clock=self._clock,
                redactor=self._redactor,
                exc=exc,
            )

    def search(
        self,
        *,
        text: str | None,
        subject_id: str | None,
        instrument_id: str | None,
        entry_types: tuple[JournalEntryType, ...],
        as_of: datetime | None,
        limit: int,
        offset: int,
    ) -> ToolEnvelope[JournalSearchPageDTO]:
        request_id = self._id_generator.new(EntityIdPrefix.REQ)
        try:
            # Caller must supply a real filter; forced JOURNAL entity type is not one.
            text_filter = text is not None and bool(text.strip())
            case_filter = subject_id is not None and bool(subject_id.strip())
            instrument_filter = instrument_id is not None and bool(instrument_id.strip())
            types_filter = len(entry_types) > 0
            as_of_filter = as_of is not None
            if not any(
                (
                    text_filter,
                    case_filter,
                    instrument_filter,
                    types_filter,
                    as_of_filter,
                )
            ):
                raise InputValidationError(
                    "journal search requires at least one effective filter "
                    "(non-blank text, subject_id, instrument_id, entry_types, or as_of)",
                    details={
                        "field": "filters",
                        "rule": "at_least_one_effective_filter",
                    },
                )

            # Structured filter on journal_entry_types then hydrate in hit order.
            query = ResearchSearchQuery(
                text=text,
                subject_id=subject_id,
                instrument_id=instrument_id,
                entity_types=(ResearchSearchEntityType.JOURNAL,),
                journal_entry_types=entry_types,
                as_of=as_of,
                include_superseded=False,
                limit=limit,
                offset=offset,
            )
            with self._uow_factory() as uow:
                page = uow.search_index.search(query)
                items = tuple(
                    JournalEntryDTO.from_domain(uow.journal.get(hit.entity_id))
                    for hit in page.items
                )
                return envelope_success(
                    request_id=request_id,
                    clock=self._clock,
                    data=JournalSearchPageDTO(
                        items=items,
                        total=page.total,
                        limit=page.limit,
                        offset=page.offset,
                        has_more=page.has_more,
                    ),
                )
        except Exception as exc:  # noqa: BLE001
            return envelope_failure(
                request_id=request_id,
                clock=self._clock,
                redactor=self._redactor,
                exc=exc,
            )
