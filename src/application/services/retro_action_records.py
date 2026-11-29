"""Shared decoding and scope for owner-confirmed period review actions."""

from datetime import date

from application.dto.research_memory import JournalEntryDTO
from application.dto.trade_retro import (
    RETRO_ACTION_FOLLOW_UP_TAG,
    RetroActionDeadline,
    RetroActionFollowUp,
)
from domain.research.models import JournalEntry


def action_tag(review_id: str, action: int) -> str:
    return f"retro_action:{review_id}:{action}"


def matches_action_entry(entry: JournalEntry | JournalEntryDTO, scope: str) -> bool:
    return (
        entry.authored_by == entry.confirmed_by == "user" and entry.subject_id is None
        and RETRO_ACTION_FOLLOW_UP_TAG in entry.topic_tags and scope in entry.topic_tags
    )


def action_follow_up(
    entry: JournalEntry | JournalEntryDTO | None, scope: str,
) -> RetroActionFollowUp | None:
    if entry is None or not matches_action_entry(entry, scope):
        return None
    status = next(
        (tag.upper() for tag in entry.topic_tags if tag in {"applied", "revised", "resolved"}),
        None,
    )
    if status is None:
        return None
    return RetroActionFollowUp.model_validate({
        "journal_id": entry.journal_id,
        "created_at": entry.created_at,
        "status": status,
        "note": entry.body_markdown,
    })


def action_deadline(
    entry: JournalEntry | JournalEntryDTO | None, scope: str,
) -> RetroActionDeadline | None:
    if (
        entry is None or not matches_action_entry(entry, scope)
        or "deadline" not in entry.topic_tags
    ):
        return None
    try:
        value = entry.body_markdown
        due_on = None if value == "null" else date.fromisoformat(value)
    except ValueError:
        return None
    return RetroActionDeadline(
        journal_id=entry.journal_id, created_at=entry.created_at, due_on=due_on,
    )
