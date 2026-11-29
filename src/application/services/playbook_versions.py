"""Decode exact owner-reviewed Journal versions for library and Decision reads."""

from datetime import datetime

from pydantic import ValidationError

from application.dto.playbook import PlaybookSnapshot, PlaybookVersion
from application.ports.research_unit_of_work import ResearchUnitOfWork
from domain.common.enums import JournalEntryType
from domain.common.errors import DataContractError
from domain.research.models import JournalEntry

PLAYBOOK_HEADER = "# Playbook version\n\n```json\n"


def decode_playbook(entry: JournalEntry, as_of: datetime) -> PlaybookVersion | None:
    if (
        entry.subject_id is not None or entry.entry_type is not JournalEntryType.NOTE
        or entry.authored_by != "user" or entry.confirmed_by != "user"
        or entry.created_at > as_of or "playbook_v1" not in entry.topic_tags
        or not entry.body_markdown.startswith(PLAYBOOK_HEADER)
        or not entry.body_markdown.endswith("\n```")
    ):
        return None
    try:
        snapshot = PlaybookSnapshot.model_validate_json(
            entry.body_markdown[len(PLAYBOOK_HEADER):-4]
        )
    except ValidationError:
        return None
    return PlaybookVersion(
        version_id=entry.journal_id, supersedes_version_id=entry.supersedes_journal_id,
        created_at=entry.created_at, title=entry.title,
        instrument_ids=entry.instrument_ids, snapshot=snapshot,
    )


def read_playbook(
    uow: ResearchUnitOfWork, version_id: str, as_of: datetime,
) -> PlaybookVersion:
    version = decode_playbook(uow.journal.get(version_id), as_of)
    if version is None:
        raise DataContractError("The exact owner-reviewed Playbook version is unavailable")
    return version


def validate_playbook_decision(
    uow: ResearchUnitOfWork, method_code: str | None, version_id: str | None,
    instrument_id: str | None, decided_at: datetime,
) -> None:
    if method_code is None or not method_code.startswith("playbook:"):
        return
    if not version_id:
        raise DataContractError("A Playbook method requires its exact saved version")
    version = read_playbook(uow, version_id, decided_at)
    if (
        version.snapshot.method_code != method_code or version.snapshot.status != "ACTIVE"
        or version.instrument_ids and instrument_id not in version.instrument_ids
    ):
        raise DataContractError("Playbook method, status or Instrument scope does not match")
