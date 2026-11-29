"""Reviewed Theme membership stored as immutable, scoped Journal versions."""

from datetime import datetime
from hashlib import sha256
from typing import Any

from pydantic import ValidationError

from application.dto.theme_membership import (
    ThemeMembershipDocument,
    ThemeMembershipReceiptInput,
    ThemeMembershipSaveInput,
)
from application.ports.clock import Clock
from application.services._research_support import UowFactory
from application.services.journal_service import JournalService
from domain.common.enums import JournalEntryType, ResearchSubjectStatus, ResearchSubjectType
from domain.common.errors import DataContractError, IdempotencyConflict
from domain.research.models import JournalEntry

_TAG = "theme_membership_v1"
_HEADER = "# Theme membership\n\n```json\n"


def _scope(theme_id: str) -> str:
    return "theme-membership:" + sha256(theme_id.encode()).hexdigest()


def _slot(body: ThemeMembershipReceiptInput) -> str:
    identity = f"{_scope(body.theme_subject_id)}:{body.expected_version_id or 'initial'}"
    return "theme-membership:" + sha256(identity.encode()).hexdigest()


def _decode(entry: JournalEntry, now: datetime) -> ThemeMembershipDocument:
    if (
        entry.subject_id is not None or entry.entry_type is not JournalEntryType.NOTE
        or entry.authored_by != "user" or entry.confirmed_by != "user" or entry.created_at > now
        or _TAG not in entry.topic_tags or not entry.body_markdown.startswith(_HEADER)
        or not entry.body_markdown.endswith("\n```")
    ):
        raise DataContractError("The saved Theme membership version is unavailable")
    try:
        document = ThemeMembershipDocument.model_validate_json(entry.body_markdown[len(_HEADER):-4])
    except ValidationError:
        raise DataContractError("The saved Theme membership could not be decoded") from None
    if (
        _scope(document.theme_subject_id) not in entry.topic_tags
        or document.expected_version_id != entry.supersedes_journal_id
        or document.instrument_ids != entry.instrument_ids
    ):
        raise DataContractError("Stored Theme membership has conflicting source identity")
    return document


class ThemeMembershipService:
    def __init__(self, uow: UowFactory, journal: JournalService, clock: Clock) -> None:
        self._uow, self._journal, self._clock = uow, journal, clock

    def themes(self, offset: int = 0) -> dict[str, Any]:
        with self._uow() as uow:
            subjects = uow.subjects.list(
                subject_type=ResearchSubjectType.THEME, status=ResearchSubjectStatus.ACTIVE,
                limit=100, offset=offset,
            )
        return {
            "items": [{"theme_subject_id": row.subject_id, "title": row.title} for row in subjects],
            "has_more": len(subjects) == 100,
        }

    def _version(self, entry: JournalEntry, theme_id: str | None = None) -> dict[str, Any]:
        document = _decode(entry, self._clock.now())
        if theme_id is not None and document.theme_subject_id != theme_id:
            raise DataContractError("Theme membership belongs to a different Theme")
        return {
            "version_id": entry.journal_id, "created_at": entry.created_at,
            "theme_subject_id": document.theme_subject_id, "confirmed_by": entry.confirmed_by,
            "instrument_ids": document.instrument_ids,
            "expected_version_id": document.expected_version_id,
        }

    def version(self, version_id: str) -> dict[str, Any]:
        with self._uow() as uow:
            entry = uow.journal.get(version_id)
        return self._version(entry)

    def read(self, theme_id: str, offset: int = 0, *, history: bool = True) -> dict[str, Any]:
        with self._uow() as uow:
            subject = uow.subjects.get(theme_id)
            if subject.subject_type is not ResearchSubjectType.THEME:
                raise DataContractError("Select an exact Theme Research Subject")
            heads = uow.journal.list_tagged_notes(
                _TAG, scope_tag=_scope(theme_id), heads_only=True, limit=2,
            )
            entries = uow.journal.list_tagged_notes(
                _TAG, scope_tag=_scope(theme_id), limit=100, offset=offset,
            ) if history else ()
        if len(heads) > 1:
            raise DataContractError("This Theme has conflicting membership heads")
        return {
            "theme_subject_id": theme_id, "title": subject.title, "status": subject.status.value,
            "current": self._version(heads[0], theme_id) if heads else None,
            "items": [self._version(entry, theme_id) for entry in entries],
            "has_more": len(entries) == 100,
        }

    def _recorded(self, body: ThemeMembershipReceiptInput) -> JournalEntry | None:
        with self._uow() as uow:
            return uow.journal.get_by_idempotency_key(_slot(body))

    def receipt(self, body: ThemeMembershipReceiptInput) -> dict[str, Any]:
        entry = self._recorded(body)
        if entry is None:
            return {"status": "NOT_FOUND", "version": None}
        document = _decode(entry, self._clock.now())
        if document.request_id != body.request_id:
            return {"status": "CONFLICT", "version": None}
        return {"status": "RECORDED", "version": self._version(entry, body.theme_subject_id)}

    def save(self, body: ThemeMembershipSaveInput) -> dict[str, Any]:
        members = tuple(sorted(set(body.instrument_ids)))
        if len(members) != len(body.instrument_ids):
            raise DataContractError("Theme membership Instruments must be distinct")
        document = ThemeMembershipDocument(
            theme_subject_id=body.theme_subject_id, expected_version_id=body.expected_version_id,
            request_id=body.request_id, instrument_ids=members,
        )
        existing = self._recorded(body)
        if existing is not None:
            if _decode(existing, self._clock.now()) != document:
                raise IdempotencyConflict("The exact Theme predecessor already has a saved request")
            return self._version(existing, body.theme_subject_id)
        current = self.read(body.theme_subject_id, history=False)
        head = current["current"]
        if (
            current["status"] != ResearchSubjectStatus.ACTIVE.value
            or (head["version_id"] if head else None) != body.expected_version_id
        ):
            raise DataContractError("Review the current active Theme membership before saving")
        result = self._journal.append_theme_membership(
            body_markdown=_HEADER + document.model_dump_json() + "\n```",
            instrument_ids=members, scope_tag=_scope(body.theme_subject_id),
            parent_id=body.expected_version_id, slot_key=_slot(body),
        )
        if not result.ok or result.data is None:
            raise DataContractError("The exact Theme membership request could not be saved")
        return self.version(result.data.journal_id)
