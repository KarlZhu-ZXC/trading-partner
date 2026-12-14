"""SQLAlchemy persistence for append-only external living notes."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache, partial
from heapq import nlargest
from itertools import groupby, islice
from operator import attrgetter, itemgetter

from sqlalchemy import Engine, Select, and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import Subquery

from application.ports.external_note_repository import (
    NoteDiscoverySeed,
    NoteHistoryMetadata,
    NoteProcessingFailure,
)
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind
from domain.external_note.models import (
    AttributedNoteBlock,
    ExternalNoteIdentity,
    ExternalNoteInterpretation,
    ExternalNoteRevision,
    ExternalNoteSyncReceipt,
)
from infrastructure.persistence.note_instrument_scope import (
    note_instrument_candidates,
    note_scope_candidates,
    stored_note_instrument,
)
from infrastructure.persistence.orm.operations import (
    ExternalNoteIdentityRow,
    ExternalNoteInterpretationRow,
    ExternalNoteRevisionRow,
    ExternalNoteSyncReceiptRow,
)
from infrastructure.persistence.read_snapshot import sqlite_read_generation


@dataclass(frozen=True)
class _BrowseIndex:
    generation: tuple[int, int]
    query_hash: bytes
    cutoff: datetime
    next_observation: datetime | None
    revision_ids: tuple[str, ...]
    fingerprint: str


class SqlAlchemyExternalNoteRepository:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def get(self, note_id: str) -> ExternalNoteIdentity | None:
        with Session(self._engine) as session:
            row = session.get(ExternalNoteIdentityRow, note_id)
            return _identity(row) if row is not None else None

    def get_by_source_id(self, source: str, external_id: str) -> ExternalNoteIdentity | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(ExternalNoteIdentityRow).where(
                    ExternalNoteIdentityRow.source == source,
                    ExternalNoteIdentityRow.external_id == external_id,
                )
            )
            return _identity(row) if row is not None else None

    def latest_revision(self, note_id: str) -> ExternalNoteRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(ExternalNoteRevisionRow)
                .where(ExternalNoteRevisionRow.note_id == note_id)
                .order_by(ExternalNoteRevisionRow.version.desc())
                .limit(1)
            )
            return _revision(row) if row is not None else None

    def revision_by_id(self, note_revision_id: str) -> ExternalNoteRevision | None:
        with Session(self._engine) as session:
            row = session.get(ExternalNoteRevisionRow, note_revision_id)
            return _revision(row) if row is not None else None

    def revision_metadata(self, note_revision_id: str) -> NoteHistoryMetadata | None:
        with Session(self._engine) as session:
            row = session.execute(_metadata_read().where(
                ExternalNoteRevisionRow.note_revision_id == note_revision_id,
            )).one_or_none()
            return _metadata(*row._tuple()) if row is not None else None

    def previous_revision(self, note_id: str, before_version: int) -> ExternalNoteRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(ExternalNoteRevisionRow)
                .where(
                    ExternalNoteRevisionRow.note_id == note_id,
                    ExternalNoteRevisionRow.version < before_version,
                )
                .order_by(ExternalNoteRevisionRow.version.desc())
                .limit(1)
            )
            return _revision(row) if row is not None else None

    def previous_revisions(
        self, before_versions: Mapping[str, int]
    ) -> dict[str, ExternalNoteRevision | None]:
        if not before_versions:
            return {}
        with Session(self._engine) as session:
            predecessors = (
                select(
                    ExternalNoteRevisionRow.note_id,
                    func.max(ExternalNoteRevisionRow.version).label("version"),
                )
                .where(or_(*(
                    and_(
                        ExternalNoteRevisionRow.note_id == note_id,
                        ExternalNoteRevisionRow.version < version,
                    )
                    for note_id, version in before_versions.items()
                )))
                .group_by(ExternalNoteRevisionRow.note_id)
                .subquery()
            )
            rows = session.scalars(select(ExternalNoteRevisionRow).where(
                ExternalNoteRevisionRow.note_id == predecessors.c.note_id,
                ExternalNoteRevisionRow.version == predecessors.c.version,
            ))
            result: dict[str, ExternalNoteRevision | None] = dict.fromkeys(before_versions)
            for row in rows:
                try:
                    result[row.note_id] = _revision(row)
                except Exception:  # noqa: BLE001 - one corrupt predecessor cannot hide other notes
                    del result[row.note_id]
            return result

    def revision_by_source_key(
        self, note_id: str, source_revision_key: str
    ) -> ExternalNoteRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(ExternalNoteRevisionRow).where(
                    ExternalNoteRevisionRow.note_id == note_id,
                    ExternalNoteRevisionRow.source_revision_key == source_revision_key,
                )
            )
            return _revision(row) if row is not None else None

    def append_identity(self, value: ExternalNoteIdentity) -> None:
        with Session(self._engine) as session, session.begin():
            session.add(
                ExternalNoteIdentityRow(
                    note_id=value.note_id,
                    source=value.source,
                    external_id=value.external_id,
                    title=value.title,
                    primary_instrument_id=value.primary_instrument_id,
                    created_at=value.created_at.isoformat(),
                    last_seen_at=value.last_seen_at.isoformat(),
                )
            )

    def update_identity(self, value: ExternalNoteIdentity) -> None:
        with Session(self._engine) as session, session.begin():
            row = session.get(ExternalNoteIdentityRow, value.note_id)
            if row is None:
                raise ValueError("external note identity not found")
            row.title = value.title
            row.primary_instrument_id = value.primary_instrument_id
            row.last_seen_at = value.last_seen_at.isoformat()

    def append_revision(self, value: ExternalNoteRevision) -> None:
        with Session(self._engine) as session, session.begin():
            session.add(
                ExternalNoteRevisionRow(
                    note_revision_id=value.note_revision_id,
                    note_id=value.note_id,
                    version=value.version,
                    content_sha256=value.content_sha256,
                    source_revision_key=value.source_revision_key,
                    title=value.title,
                    summary=value.summary,
                    full_body=value.full_body,
                    coverage=value.coverage.value,
                    source_timestamp=(
                        value.source_timestamp.isoformat()
                        if value.source_timestamp is not None
                        else None
                    ),
                    observed_at=value.observed_at.isoformat(),
                    visibility=value.visibility,
                    related_stock_ids=value.related_provider_stock_ids,
                    related_codes=value.related_provider_codes,
                    blocks_json=json.dumps(
                        [
                            {
                                "ordinal": item.ordinal,
                                "speaker_kind": item.speaker_kind.value,
                                "speaker_label": item.speaker_label,
                                "body": item.body,
                                "section_date": item.section_date,
                            }
                            for item in value.blocks
                        ],
                        ensure_ascii=False,
                        separators=(",", ":"),
                    ),
                )
            )

    def append_interpretation(self, value: ExternalNoteInterpretation) -> None:
        with Session(self._engine) as session, session.begin():
            row = session.scalar(
                select(ExternalNoteInterpretationRow).where(
                    ExternalNoteInterpretationRow.note_revision_id == value.note_revision_id
                )
            )
            if row is None:
                session.add(
                    ExternalNoteInterpretationRow(
                        interpretation_id=value.interpretation_id,
                        note_revision_id=value.note_revision_id,
                        status=value.status,
                        provider=value.provider,
                        model=value.model,
                        reasoning_effort=value.reasoning_effort,
                        schema_version=value.schema_version,
                        payload_json=value.payload_json,
                        error_code=value.error_code,
                        created_at=value.created_at.isoformat(),
                    )
                )
            else:
                row.status = value.status
                row.provider = value.provider
                row.model = value.model
                row.reasoning_effort = value.reasoning_effort
                row.schema_version = value.schema_version
                row.payload_json = value.payload_json
                row.error_code = value.error_code
                row.created_at = value.created_at.isoformat()

    def interpretation_for_revision(
        self, note_revision_id: str
    ) -> ExternalNoteInterpretation | None:
        return self.interpretations_for_revisions((note_revision_id,)).get(note_revision_id)

    def interpretations_for_revisions(
        self, note_revision_ids: tuple[str, ...]
    ) -> dict[str, ExternalNoteInterpretation]:
        if not note_revision_ids:
            return {}
        with Session(self._engine) as session:
            rows = session.scalars(
                select(ExternalNoteInterpretationRow).where(
                    ExternalNoteInterpretationRow.note_revision_id.in_(note_revision_ids)
                )
            )
            return {row.note_revision_id: _interpretation(row) for row in rows}

    def append_sync_receipt(self, value: ExternalNoteSyncReceipt) -> None:
        with Session(self._engine) as session, session.begin():
            session.add(
                ExternalNoteSyncReceiptRow(
                    receipt_id=value.receipt_id,
                    status=value.status.value,
                    cache_files_scanned=value.cache_files_scanned,
                    notes_seen=value.notes_seen,
                    identities_created=value.identities_created,
                    revisions_created=value.revisions_created,
                    unchanged_count=value.unchanged_count,
                    full_count=value.full_count,
                    summary_only_count=value.summary_only_count,
                    interpretations_created=value.interpretations_created,
                    warning_codes=value.warning_codes,
                    error_codes=value.error_codes,
                    started_at=value.started_at.isoformat(),
                    completed_at=value.completed_at.isoformat(),
                )
            )

    def activity_revisions(
        self, instrument_ids: tuple[str, ...], *, observed_through: datetime,
    ) -> tuple[tuple[str | None, ExternalNoteRevision], ...]:
        if not instrument_ids:
            return ()
        if len(instrument_ids) > 200:
            raise DataContractError("Activity note scope exceeds 200 instruments")
        identity, revision = ExternalNoteIdentityRow, ExternalNoteRevisionRow
        statement = (
            select(identity.primary_instrument_id, revision)
            .join_from(revision, identity, identity.note_id == revision.note_id)
            .where(identity.source == "MOOMOO_NOTE", note_scope_candidates(instrument_ids))
        )
        with Session(self._engine) as session:
            return tuple(
                (primary, _revision(row)) for primary, row in session.execute(statement)
                if datetime.fromisoformat(row.observed_at) <= observed_through
            )

    def list_revisions_for_instrument(
        self,
        instrument_id: str,
        *,
        observed_after: datetime | None = None,
        observed_through: datetime | None = None,
    ) -> tuple[ExternalNoteRevision, ...]:
        """Read candidate revisions for exact scope resolution by the caller."""
        statement = (
            select(ExternalNoteRevisionRow)
            .join(
                ExternalNoteIdentityRow,
                ExternalNoteIdentityRow.note_id == ExternalNoteRevisionRow.note_id,
            )
            .where(note_instrument_candidates(instrument_id))
        )
        with Session(self._engine) as session:
            revisions = []
            for row in session.scalars(statement):
                observed = datetime.fromisoformat(row.observed_at)
                if (observed_after is None or observed > observed_after) and (
                    observed_through is None or observed <= observed_through
                ):
                    revisions.append(_revision(row))
            revisions.sort(key=lambda item: (item.observed_at, item.note_revision_id))
            return tuple(revisions)

    def discovery_seeds(self, source: str) -> tuple[NoteDiscoverySeed, ...]:
        identity, revision = ExternalNoteIdentityRow, ExternalNoteRevisionRow
        latest = (
            select(revision.note_id, func.max(revision.version).label("version"))
            .join(identity, identity.note_id == revision.note_id)
            .where(identity.source == source)
            .group_by(revision.note_id)
            .subquery()
        )
        statement = (
            select(
                identity.external_id, revision.title, revision.summary, revision.source_timestamp,
                revision.related_stock_ids, revision.visibility, revision.coverage,
                revision.related_codes, identity.primary_instrument_id,
            )
            .join(revision, revision.note_id == identity.note_id)
            .join(latest, and_(
                revision.note_id == latest.c.note_id, revision.version == latest.c.version,
            ))
        )
        with Session(self._engine) as session:
            return tuple(
                NoteDiscoverySeed(
                    external_id, title, summary,
                    datetime.fromisoformat(timestamp) if timestamp else None,
                    stock_ids, visibility, NoteCoverage(coverage), codes, instrument_id,
                )
                for (
                    external_id, title, summary, timestamp, stock_ids, visibility, coverage,
                    codes, instrument_id,
                ) in session.execute(statement)
            )

    def list_latest(
        self, limit: int = 100
    ) -> tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision], ...]:
        return tuple(
            (identity, revision) for identity, revision in self.latest_for_identities(limit)
            if revision is not None
        )

    def latest_for_identities(
        self, limit: int,
    ) -> tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision | None], ...]:
        bounded = max(1, min(limit, 500))
        with Session(self._engine) as session:
            identities = _recent_identities(session, bounded)
            if not identities:
                return ()
            latest = _latest_note_versions(identities)
            revisions = {
                row.note_id: row
                for row in session.scalars(
                    select(ExternalNoteRevisionRow).where(
                        ExternalNoteRevisionRow.note_id == latest.c.note_id,
                        ExternalNoteRevisionRow.version == latest.c.version,
                    )
                )
            }
            # Preserve the existing identity-first bound and ordering, including
            # identities without revisions consuming a slot in that bound.
            return tuple(
                (_identity(row), _revision(revisions[row.note_id]) if row.note_id in revisions
                 else None)
                for row in identities
            )

    def latest_processing_failures(
        self, *, limit: int, as_of: datetime,
    ) -> tuple[tuple[NoteProcessingFailure, ...], bool]:
        bounded = max(1, min(limit, 500))
        revision, interpretation = ExternalNoteRevisionRow, ExternalNoteInterpretationRow
        with Session(self._engine) as session:
            identities = _recent_identities(session, bounded)
            if not identities:
                return (), False
            latest = _latest_note_versions(identities)
            by_id = {identity.note_id: identity for identity in identities}
            stmt = (
                select(
                    revision.note_id, revision.note_revision_id, revision.related_codes,
                    revision.observed_at, interpretation.created_at,
                )
                .join(latest, and_(revision.note_id == latest.c.note_id,
                                   revision.version == latest.c.version))
                .join(interpretation, interpretation.note_revision_id == revision.note_revision_id)
                .where(revision.coverage == "FULL", interpretation.status == "FAILED")
            )
            failures = {}
            binding = lru_cache(maxsize=bounded)(partial(stored_note_instrument, session))
            for note_id, revision_id, codes, observed, failed in session.execute(stmt):
                at = datetime.fromisoformat(failed)
                if at <= as_of and datetime.fromisoformat(observed) <= as_of:
                    identity = by_id[note_id]
                    instrument_id = binding(identity.source, identity.primary_instrument_id, codes)
                    failures[note_id] = NoteProcessingFailure(
                        revision_id, instrument_id, at,
                    )
            ordered = tuple(failures[key] for key in by_id if key in failures)
            return ordered, len(identities) == bounded

    def browse_latest(
        self, *, limit: int, offset: int, query: str, observed_through: datetime,
        snapshot: str | None = None,
    ) -> tuple[tuple[tuple[ExternalNoteIdentity, ExternalNoteRevision], ...], bool, str]:
        latest = select(
            ExternalNoteRevisionRow.note_id,
            func.max(ExternalNoteRevisionRow.version).label("version"),
        ).group_by(ExternalNoteRevisionRow.note_id).subquery()
        with Session(self._engine) as session:
            # Sort aware timestamps in Python: persisted ISO offsets need not match.
            # Read only the lightweight index; private bodies are loaded for one page.
            index = select(
                ExternalNoteRevisionRow.note_revision_id,
                ExternalNoteRevisionRow.observed_at,
                ExternalNoteRevisionRow.title,
                ExternalNoteIdentityRow.primary_instrument_id,
                ExternalNoteRevisionRow.related_codes,
            ).join(latest, and_(
                ExternalNoteRevisionRow.note_id == latest.c.note_id,
                ExternalNoteRevisionRow.version == latest.c.version,
            )).join(ExternalNoteIdentityRow,
                    ExternalNoteIdentityRow.note_id == ExternalNoteRevisionRow.note_id
            ).where(ExternalNoteIdentityRow.source == "MOOMOO_NOTE")
            index = index.order_by(ExternalNoteRevisionRow.note_revision_id)
            digest = hashlib.sha256()
            needle = query.strip().casefold()

            connection = session.connection()
            generation = sqlite_read_generation(connection)
            key = "note_search_index" if needle else "note_archive_index"
            cached: _BrowseIndex | None = connection.info.get(key) if generation else None
            query_hash = hashlib.sha256(needle.encode()).digest()
            if cached is not None and (
                cached.generation == generation and cached.query_hash == query_hash
                and cached.cutoff <= observed_through
                and (cached.next_observation is None or observed_through < cached.next_observation)
            ):
                ids = list(cached.revision_ids[offset:offset + limit])
                fingerprint = cached.fingerprint
                more = len(cached.revision_ids) > offset + limit
            else:
                future = None
                cache_rows: list[tuple[datetime, str]] | None = (
                    [] if generation is not None else None
                )

                def matches() -> Iterator[tuple[datetime, str]]:
                    nonlocal future, cache_rows
                    for row in session.execute(index.execution_options(yield_per=128)):
                        observed = datetime.fromisoformat(row.observed_at)
                        if observed > observed_through:
                            if future is None or observed < future:
                                future = observed
                            continue
                        if (not needle or needle in row.title.casefold()
                                or needle in (row.primary_instrument_id or "").casefold()
                                or any(needle in code.casefold() for code in row.related_codes)):
                            digest.update(row.note_revision_id.encode() + b"\0")
                            item = (observed, row.note_revision_id)
                            if cache_rows is not None:
                                if len(cache_rows) < 50_000:
                                    cache_rows.append(item)
                                else:
                                    cache_rows = None
                            yield item

                eligible = nlargest(offset + limit + 1, matches())
                fingerprint = digest.hexdigest()
                ids = [revision_id for _, revision_id in eligible[offset:offset + limit]]
                more = len(eligible) > offset + limit
                if generation is not None and cache_rows is not None:
                    connection.info[key] = _BrowseIndex(
                        generation, query_hash, observed_through, future,
                        tuple(item[1] for item in sorted(cache_rows, reverse=True)), fingerprint,
                    )
            if snapshot is not None and snapshot != fingerprint:
                raise DataContractError("Saved notes changed. Reload the first page.")
            if not ids:
                return (), False, fingerprint
            rows = session.execute(select(
                ExternalNoteIdentityRow, ExternalNoteRevisionRow,
            ).join(ExternalNoteRevisionRow,
                   ExternalNoteIdentityRow.note_id == ExternalNoteRevisionRow.note_id
            ).where(ExternalNoteRevisionRow.note_revision_id.in_(ids))).all()
            values = {revision.note_revision_id: (_identity(identity), _revision(revision))
                      for identity, revision in rows}
            return tuple(values[key] for key in ids), more, fingerprint

    def history_candidates(
        self, *, note_id: str, instrument_id: str | None, observed_through: datetime,
    ) -> Iterator[NoteHistoryMetadata]:
        match = ExternalNoteIdentityRow.note_id == note_id
        if instrument_id:
            match = or_(match, note_instrument_candidates(instrument_id))
        stmt = _metadata_read().where(match).order_by(ExternalNoteRevisionRow.note_revision_id)
        with Session(self._engine) as session:
            connection = session.connection()
            generation = sqlite_read_generation(connection)
            key = (generation, note_id, instrument_id)
            cached = connection.info.get("note_history_candidates")
            if generation and cached and cached[0] == key:
                for item in cached[1]:
                    if item.observed_at <= observed_through:
                        yield item
                return
            # One bounded candidate set per connection, with no private bodies.
            # Recheck time and exact instrument binding even on a hit.
            items: list[NoteHistoryMetadata] = []
            for row in session.execute(stmt.execution_options(yield_per=256)):
                item = _metadata(*row._tuple())
                if generation and len(items) <= 10_000:
                    items.append(item)
                if item.observed_at <= observed_through:
                    yield item
            if generation and len(items) <= 10_000:
                connection.info["note_history_candidates"] = (key, tuple(items))

    def history_metadata(
        self, *, note_id: str, instrument_id: str | None,
        observed_through: datetime, limit: int,
        include: Callable[[NoteHistoryMetadata], bool] | None = None,
    ) -> tuple[tuple[NoteHistoryMetadata, ...], bool]:
        identity = ExternalNoteIdentityRow
        condition = identity.note_id == note_id
        if instrument_id:
            condition = or_(condition, note_instrument_candidates(instrument_id))
        with Session(self._engine) as session:
            stmt = _metadata_read().where(condition)

            def matches() -> Iterator[NoteHistoryMetadata]:
                for row in session.execute(stmt.execution_options(yield_per=128)):
                    if datetime.fromisoformat(row.observed_at) <= observed_through:
                        item = _metadata(*row._tuple())
                        if include is None or include(item):
                            yield item

            items = nlargest(
                limit + 1, matches(), key=attrgetter("observed_at", "note_revision_id"),
            )
        return tuple(items[:limit]), len(items) > limit

    def visible_revision_ids(
        self, note_id: str, *, observed_through: datetime, limit: int,
    ) -> tuple[str, ...]:
        revision = ExternalNoteRevisionRow
        with Session(self._engine) as session:
            rows = session.execute(
                select(revision.note_revision_id, revision.observed_at)
                .where(revision.note_id == note_id).order_by(revision.version.desc())
                .execution_options(yield_per=64)
            )
            visible = (key for key, at in rows if datetime.fromisoformat(at) <= observed_through)
            return tuple(islice(visible, limit))

    def list_revisions(self, note_id: str, limit: int = 50) -> tuple[ExternalNoteRevision, ...]:
        bounded = max(1, min(limit, 200))
        with Session(self._engine) as session:
            rows = session.scalars(
                select(ExternalNoteRevisionRow)
                .where(ExternalNoteRevisionRow.note_id == note_id)
                .order_by(ExternalNoteRevisionRow.version.desc())
                .limit(bounded)
            ).all()
            return tuple(_revision(row) for row in rows)


def _recent_identities(session: Session, bounded: int) -> list[ExternalNoteIdentityRow]:
    # Stored ISO offsets vary. SQLite orders millisecond buckets; resolve
    # sub-millisecond instants before taking the identity-first limit.
    bucket = func.julianday(ExternalNoteIdentityRow.last_seen_at)
    statement = select(ExternalNoteIdentityRow, bucket).order_by(
        bucket.desc(), ExternalNoteIdentityRow.note_id,
    )
    identities: list[ExternalNoteIdentityRow] = []
    with session.execute(statement.execution_options(yield_per=128)) as rows:
        for _, tied in groupby(rows, key=itemgetter(1)):
            identities.extend(nlargest(
                bounded - len(identities), (row for row, _ in tied),
                key=lambda row: datetime.fromisoformat(row.last_seen_at),
            ))
            if len(identities) == bounded:
                break
    return identities


def _latest_note_versions(identities: list[ExternalNoteIdentityRow]) -> Subquery:
    row = ExternalNoteRevisionRow
    return (
        select(row.note_id, func.max(row.version).label("version"))
        .where(row.note_id.in_(identity.note_id for identity in identities))
        .group_by(row.note_id)
        .subquery()
    )


def _metadata_read() -> Select[
    tuple[str, str, int, str, str, str, str | None, tuple[str, ...], str | None]
]:
    revision, identity = ExternalNoteRevisionRow, ExternalNoteIdentityRow
    return select(
        revision.note_id, revision.note_revision_id, revision.version, revision.title,
        revision.coverage, revision.observed_at, revision.source_timestamp,
        revision.related_codes, identity.primary_instrument_id,
    ).join(identity, identity.note_id == revision.note_id).where(identity.source == "MOOMOO_NOTE")


def _metadata(
    note_id: str, revision_id: str, version: int, title: str, coverage: str,
    observed_at: str, source_timestamp: str | None,
    related_provider_codes: tuple[str, ...], current_instrument_id: str | None,
) -> NoteHistoryMetadata:
    return NoteHistoryMetadata(
        note_id, revision_id, version, title, NoteCoverage(coverage),
        datetime.fromisoformat(observed_at),
        datetime.fromisoformat(source_timestamp) if source_timestamp else None,
        related_provider_codes, current_instrument_id,
    )


def _identity(row: ExternalNoteIdentityRow) -> ExternalNoteIdentity:
    return ExternalNoteIdentity(
        note_id=row.note_id,
        source=row.source,
        external_id=row.external_id,
        title=row.title,
        primary_instrument_id=row.primary_instrument_id,
        created_at=datetime.fromisoformat(row.created_at),
        last_seen_at=datetime.fromisoformat(row.last_seen_at),
    )


def _revision(row: ExternalNoteRevisionRow) -> ExternalNoteRevision:
    blocks = json.loads(row.blocks_json)
    return ExternalNoteRevision(
        note_revision_id=row.note_revision_id,
        note_id=row.note_id,
        version=row.version,
        content_sha256=row.content_sha256,
        source_revision_key=row.source_revision_key,
        title=row.title,
        summary=row.summary,
        full_body=row.full_body,
        coverage=NoteCoverage(row.coverage),
        source_timestamp=(
            datetime.fromisoformat(row.source_timestamp)
            if row.source_timestamp is not None
            else None
        ),
        observed_at=datetime.fromisoformat(row.observed_at),
        visibility=row.visibility,
        related_provider_stock_ids=row.related_stock_ids,
        related_provider_codes=row.related_codes,
        blocks=tuple(
            AttributedNoteBlock(
                ordinal=int(item["ordinal"]),
                speaker_kind=NoteSpeakerKind(item["speaker_kind"]),
                speaker_label=str(item["speaker_label"]),
                body=str(item["body"]),
                section_date=(
                    str(item["section_date"]) if item.get("section_date") is not None else None
                ),
            )
            for item in blocks
        ),
    )


def _interpretation(row: ExternalNoteInterpretationRow) -> ExternalNoteInterpretation:
    return ExternalNoteInterpretation(
        interpretation_id=row.interpretation_id,
        note_revision_id=row.note_revision_id,
        status=row.status,
        provider=row.provider,
        model=row.model,
        reasoning_effort=row.reasoning_effort,
        schema_version=row.schema_version,
        payload_json=row.payload_json,
        error_code=row.error_code,
        created_at=datetime.fromisoformat(row.created_at),
    )


__all__ = ["SqlAlchemyExternalNoteRepository"]
