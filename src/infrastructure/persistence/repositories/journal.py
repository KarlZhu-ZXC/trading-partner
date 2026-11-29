"""SQLAlchemy JournalEntry repository (append-only, session-bound)."""

from __future__ import annotations

from datetime import datetime
from heapq import nlargest

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql.elements import ColumnElement

from domain.common.enums import JournalEntryType
from domain.common.errors import InvalidResearchLink, ResearchMemoryNotFound
from domain.research.models import JournalEntry
from infrastructure.persistence.orm import JournalEntryRow
from infrastructure.persistence.repositories import append_only as _append_only  # noqa: F401
from infrastructure.persistence.repositories._mapping import (
    dt_from_db,
    dt_to_db,
)
from infrastructure.persistence.repositories._research_memory_validation import (
    require_idempotency_storage,
    require_instruments_exist,
    require_journal_page_bounds,
    require_same_subject_supersedes,
    require_subject_exists,
    require_visible_not_after,
)


def _global_note_scope(tag: str) -> tuple[ColumnElement[bool], ...]:
    tags = func.json_each(JournalEntryRow.topic_tags_json).table_valued("value")
    return (
        JournalEntryRow.subject_id.is_(None),
        JournalEntryRow.entry_type == JournalEntryType.NOTE.value,
        select(tags.c.value).where(tags.c.value == tag).exists(),
    )


def _to_domain(row: JournalEntryRow) -> JournalEntry:
    return JournalEntry(
        journal_id=row.journal_id,
        subject_id=row.subject_id,
        entry_type=JournalEntryType(row.entry_type),
        title=row.title,
        body_markdown=row.body_markdown,
        created_at=dt_from_db(row.created_at, field_name="created_at"),
        authored_by=row.authored_by,
        confirmed_by=row.confirmed_by,
        instrument_ids=tuple(row.instrument_ids_json),
        topic_tags=tuple(row.topic_tags_json),
        related_entity_type=row.related_entity_type,
        related_entity_id=row.related_entity_id,
        supersedes_journal_id=row.supersedes_journal_id,
        schema_version=row.schema_version,
    )


def _to_row(
    entry: JournalEntry,
    *,
    idempotency_key: str,
    idempotency_payload_sha256: str,
) -> JournalEntryRow:
    return JournalEntryRow(
        journal_id=entry.journal_id,
        subject_id=entry.subject_id,
        entry_type=entry.entry_type.value,
        title=entry.title,
        body_markdown=entry.body_markdown,
        created_at=dt_to_db(entry.created_at),
        authored_by=entry.authored_by,
        confirmed_by=entry.confirmed_by,
        instrument_ids_json=entry.instrument_ids,
        topic_tags_json=entry.topic_tags,
        related_entity_type=entry.related_entity_type,
        related_entity_id=entry.related_entity_id,
        supersedes_journal_id=entry.supersedes_journal_id,
        idempotency_key=idempotency_key,
        idempotency_payload_sha256=idempotency_payload_sha256,
        schema_version=entry.schema_version,
    )


class SqlAlchemyJournalRepository:
    """Append-only repository: no update/delete methods by design."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def add(
        self,
        entry: JournalEntry,
        *,
        idempotency_key: str,
        idempotency_payload_sha256: str,
    ) -> None:
        require_idempotency_storage(
            idempotency_key=idempotency_key,
            idempotency_payload_sha256=idempotency_payload_sha256,
        )
        if entry.subject_id is not None:
            require_subject_exists(self._session, entry.subject_id)
        require_instruments_exist(self._session, entry.instrument_ids)
        # related entity pair: domain-only; no string-based cross-table resolution
        if entry.supersedes_journal_id is not None:
            old = self._session.get(JournalEntryRow, entry.supersedes_journal_id)
            if old is None:
                raise InvalidResearchLink(
                    "superseded journal entry does not exist",
                    details={
                        "entity_type": "journal",
                        "supersedes_journal_id": entry.supersedes_journal_id,
                    },
                )
            require_same_subject_supersedes(
                new_subject_id=entry.subject_id,
                old_subject_id=old.subject_id,
                entity_type="journal",
                supersedes_id=entry.supersedes_journal_id,
            )
            require_visible_not_after(
                old_visible_at=dt_from_db(old.created_at, field_name="created_at"),
                new_visible_at=entry.created_at,
                entity_type="journal",
                supersedes_id=entry.supersedes_journal_id,
            )
        self._session.add(
            _to_row(
                entry,
                idempotency_key=idempotency_key,
                idempotency_payload_sha256=idempotency_payload_sha256,
            )
        )
        self._session.flush()

    def get(self, journal_id: str) -> JournalEntry:
        row = self._session.get(JournalEntryRow, journal_id)
        if row is None:
            raise ResearchMemoryNotFound(
                "JournalEntry not found",
                details={"entity_type": "journal", "journal_id": journal_id},
            )
        return _to_domain(row)

    def get_by_idempotency_key(self, idempotency_key: str) -> JournalEntry | None:
        stmt = select(JournalEntryRow).where(JournalEntryRow.idempotency_key == idempotency_key)
        row = self._session.scalars(stmt).first()
        if row is None:
            return None
        return _to_domain(row)

    def list_related(
        self,
        entity_type: str,
        entity_ids: tuple[str, ...],
        *,
        limit: int = 50,
        recorded_by: datetime | None = None,
        tag: str | None = None,
        authored_by: str | None = None,
    ) -> tuple[JournalEntry, ...]:
        if not entity_ids:
            return ()
        scope: list[ColumnElement[bool]] = [
            JournalEntryRow.related_entity_type == entity_type,
            JournalEntryRow.related_entity_id.in_(entity_ids),
        ]
        if tag is not None:
            tags = func.json_each(JournalEntryRow.topic_tags_json).table_valued("value")
            scope.append(select(tags.c.value).where(tags.c.value == tag).exists())
        if authored_by is not None:
            scope.append(JournalEntryRow.authored_by == authored_by)
        if recorded_by is not None:
            return self._recorded_page(tuple(scope), recorded_by, limit=limit, offset=0)
        stmt = (
            select(JournalEntryRow).where(*scope)
            .order_by(JournalEntryRow.created_at.desc(), JournalEntryRow.journal_id)
            .limit(limit)
        )
        return tuple(_to_domain(row) for row in self._session.scalars(stmt).all())

    def list_tagged_notes(
        self, tag: str, *, scope_tag: str | None = None, heads_only: bool = False,
        limit: int = 100, offset: int = 0, recorded_by: datetime | None = None,
        recorded_from: datetime | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[JournalEntry, ...]:
        require_journal_page_bounds(limit=limit, offset=offset)
        scope = list(_global_note_scope(tag))
        if scope_tag is not None:
            scoped = func.json_each(JournalEntryRow.topic_tags_json).table_valued("value")
            scope.append(select(scoped.c.value).where(scoped.c.value == scope_tag).exists())
        if heads_only:
            child = aliased(JournalEntryRow)
            child_tags = func.json_each(child.topic_tags_json).table_valued("value")
            scope.append(~select(child.journal_id).where(
                child.supersedes_journal_id == JournalEntryRow.journal_id,
                select(child_tags.c.value).where(child_tags.c.value == tag).exists(),
            ).exists())
        if recorded_by is not None or recorded_from is not None:
            return self._recorded_page(tuple(scope), recorded_by, limit=limit, offset=offset,
                                       before=before, recorded_from=recorded_from)
        stmt = (
            select(JournalEntryRow).where(*scope)
            .order_by(JournalEntryRow.created_at.desc(), JournalEntryRow.journal_id.desc())
            .offset(offset).limit(limit)
        )
        return tuple(_to_domain(row) for row in self._session.scalars(stmt).all())

    def latest_tagged_notes_by_scope(
        self, tag: str, scope_tags: tuple[str, ...], *, recorded_by: datetime,
    ) -> dict[str, JournalEntry]:
        if not scope_tags:
            return {}
        scopes = func.json_each(JournalEntryRow.topic_tags_json).table_valued(
            "value", joins_implicitly=True,
        )
        metadata = select(
            scopes.c.value, JournalEntryRow.journal_id, JournalEntryRow.created_at,
        ).where(*_global_note_scope(tag), scopes.c.value.in_(scope_tags))
        latest: dict[str, tuple[datetime, str]] = {}
        matches = self._session.execute(metadata.execution_options(yield_per=256))
        for scope, entry_id, raw_at in matches:
            at = dt_from_db(raw_at, field_name="journal.created_at")
            rank = (at, entry_id)
            if at <= recorded_by and (scope not in latest or rank > latest[scope]):
                latest[scope] = rank
        if not latest:
            return {}
        ids = {entry_id for _, entry_id in latest.values()}
        rows = self._session.scalars(
            select(JournalEntryRow).where(JournalEntryRow.journal_id.in_(ids))
        )
        by_id = {row.journal_id: _to_domain(row) for row in rows}
        return {scope: by_id[entry_id] for scope, (_, entry_id) in latest.items()}

    def list_chart_versions(
        self,
        *,
        instrument_id: str,
        subject_id: str | None,
        limit: int,
        offset: int,
        recorded_by: datetime | None = None,
    ) -> tuple[JournalEntry, ...]:
        """Exact scope, including global-only None; filtering precedes pagination."""
        require_journal_page_bounds(limit=limit, offset=offset)
        tags = func.json_each(JournalEntryRow.topic_tags_json).table_valued("value")
        instruments = func.json_each(JournalEntryRow.instrument_ids_json).table_valued("value")
        scope = (
            JournalEntryRow.subject_id == subject_id,
            JournalEntryRow.entry_type == JournalEntryType.NOTE.value,
            select(tags.c.value).where(tags.c.value == "chart_drawings_v1").exists(),
            select(instruments.c.value).where(instruments.c.value == instrument_id).exists(),
        )
        if recorded_by is not None:
            return self._recorded_page(scope, recorded_by, limit=limit, offset=offset)
        stmt = (
            select(JournalEntryRow)
            .where(*scope)
            .order_by(JournalEntryRow.created_at.desc(), JournalEntryRow.journal_id.desc())
            .offset(offset)
            .limit(limit)
        )
        return tuple(_to_domain(row) for row in self._session.scalars(stmt).all())

    def _recorded_page(
        self, scope: tuple[ColumnElement[bool], ...], cutoff: datetime | None,
        *, limit: int, offset: int, recorded_from: datetime | None = None,
        before: tuple[datetime, str] | None = None,
    ) -> tuple[JournalEntry, ...]:
        # Parse exact instants before pagination. ISO offsets and microseconds
        # prevent using SQLite's string order or date functions here.
        metadata = select(JournalEntryRow.journal_id, JournalEntryRow.created_at).where(*scope)
        metadata_rows = self._session.execute(metadata.execution_options(yield_per=256))
        instants = (
            (dt_from_db(saved, field_name="journal.created_at"), journal_id)
            for journal_id, saved in metadata_rows
        )
        page = nlargest(offset + limit, (
            item for item in instants
            if (cutoff is None or item[0] <= cutoff)
            and (recorded_from is None or recorded_from <= item[0])
            and (before is None or item < before)
        ))[offset:]
        if not page:
            return ()
        ids = [journal_id for _, journal_id in page]
        rows = self._session.scalars(
            select(JournalEntryRow).where(JournalEntryRow.journal_id.in_(ids))
        )
        by_id = {row.journal_id: row for row in rows}
        return tuple(_to_domain(by_id[journal_id]) for journal_id in ids)

    def list(
        self,
        *,
        subject_id: str | None,
        as_of: datetime | None,
        limit: int,
        offset: int,
    ) -> tuple[JournalEntry, ...]:
        require_journal_page_bounds(limit=limit, offset=offset)
        stmt = select(JournalEntryRow)
        if subject_id is not None:
            stmt = stmt.where(JournalEntryRow.subject_id == subject_id)
        if as_of is not None:
            stmt = stmt.where(JournalEntryRow.created_at <= dt_to_db(as_of))
        stmt = stmt.order_by(
            JournalEntryRow.created_at.desc(),
            JournalEntryRow.journal_id.asc(),
        )
        stmt = stmt.offset(offset).limit(limit)
        return tuple(_to_domain(row) for row in self._session.scalars(stmt).all())
