"""DecisionRecord repository port (Phase 1C C2b)."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from domain.research.models import DecisionRecord


class DecisionRecordRepository(Protocol):
    def playbook_uses(
        self, method: str, version: str, *, since: datetime, through: datetime,
    ) -> tuple[int, tuple[tuple[str, str, datetime, str], ...]]: ...

    def add(
        self,
        decision: DecisionRecord,
        *,
        idempotency_key: str,
        idempotency_payload_sha256: str,
    ) -> None: ...

    def get(self, decision_id: str) -> DecisionRecord: ...

    def get_by_idempotency_key(self, idempotency_key: str) -> DecisionRecord | None: ...

    def list_by_subjects(
        self, subject_ids: tuple[str, ...], *, as_of: datetime | None = None
    ) -> tuple[DecisionRecord, ...]: ...

    def list_by_subject(
        self, subject_id: str, *, as_of: datetime | None = None
    ) -> tuple[DecisionRecord, ...]: ...

    def list_for_behavior(
        self,
        *,
        subject_ids: tuple[str, ...],
        instrument_ids: tuple[str, ...],
        recorded_by: datetime,
    ) -> tuple[DecisionRecord, ...]: ...

    def list_for_note(
        self, revision_id: str, *, as_of: datetime, limit: int,
    ) -> tuple[DecisionRecord, ...]: ...

    def list_follow_ups(
        self, subject_id: str, decision_id: str, *, as_of: datetime, limit: int,
        offset: int = 0, recorded_from: datetime | None = None,
    ) -> tuple[DecisionRecord, ...]: ...

    def list_for_instrument(
        self, subject_id: str, instrument_id: str, *, as_of: datetime, limit: int
    ) -> tuple[DecisionRecord, ...]: ...

    def list_review_due(
        self,
        *,
        now: datetime,
        subject_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[DecisionRecord, ...]: ...
