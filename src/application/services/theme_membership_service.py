"""Read archived Theme membership versions from the Journal."""

from datetime import datetime
from hashlib import sha256
from typing import Any

from pydantic import ValidationError

from application.dto.theme_membership import (
    ThemeMembershipDocument,
)
from application.ports.clock import Clock
from application.services._research_support import UowFactory
from domain.common.enums import JournalEntryType, ResearchSubjectStatus, ResearchSubjectType
from domain.common.errors import DataContractError
from domain.research.models import JournalEntry

_TAG = "theme_membership_v1"
_HEADER = "# Theme membership\n\n```json\n"


def _scope(theme_id: str) -> str:
    return "theme-membership:" + sha256(theme_id.encode()).hexdigest()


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
    def __init__(self, uow: UowFactory, clock: Clock) -> None:
        self._uow, self._clock = uow, clock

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

    def read(self, theme_id: str, offset: int = 0) -> dict[str, Any]:
        with self._uow() as uow:
            subject = uow.subjects.get(theme_id)
            if subject.subject_type is not ResearchSubjectType.THEME:
                raise DataContractError("Select an exact Theme Research Subject")
            heads = uow.journal.list_tagged_notes(
                _TAG, scope_tag=_scope(theme_id), heads_only=True, limit=2,
            )
            entries = uow.journal.list_tagged_notes(
                _TAG, scope_tag=_scope(theme_id), limit=100, offset=offset,
            )
        if len(heads) > 1:
            raise DataContractError("This Theme has conflicting membership heads")
        return {
            "theme_subject_id": theme_id, "title": subject.title, "status": subject.status.value,
            "current": self._version(heads[0], theme_id) if heads else None,
            "items": [self._version(entry, theme_id) for entry in entries],
            "has_more": len(entries) == 100,
        }
