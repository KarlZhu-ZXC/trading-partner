"""Saved-record lookup. Text is matched locally; the reader returns only navigation metadata."""

from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

WorkspaceKind = Literal[
    "instrument", "note", "decision", "trade", "lesson", "subject", "plan",
]


@dataclass(frozen=True, slots=True)
class WorkspaceRecord:
    kind: WorkspaceKind
    ref: str
    instrument_id: str | None
    at: datetime
    title: str
    status: str = ""
    version: int | None = None
    subject_id: str | None = None
    previous: str | None = None
    source_at: datetime | None = None
    provider: str | None = None
    account_ref: str | None = None
    quantity: str | None = None
    price: str | None = None
    currency: str | None = None
    has_sentence: bool = False
    valid_through: str | None = None


class WorkspaceSearch(Protocol):
    def find(
        self, kind: WorkspaceKind, query: str, instrument_id: str | None,
        through: datetime, limit: int,
    ) -> tuple[WorkspaceRecord, ...]: ...
