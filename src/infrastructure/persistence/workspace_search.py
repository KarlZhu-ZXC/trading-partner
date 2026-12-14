"""Bounded, read-only metadata search across saved Console sources."""

from collections.abc import Iterator
from datetime import datetime
from functools import cache
from heapq import nlargest
from typing import Any

from sqlalchemy import Engine, Select, false, func, or_, select
from sqlalchemy.orm import Session

from application.ports.workspace_search import WorkspaceKind, WorkspaceRecord
from domain.common.time import require_aware_datetime
from infrastructure.persistence.note_instrument_scope import (
    note_instrument_candidates,
    stored_note_instrument,
)
from infrastructure.persistence.orm import (
    AccountTransactionRow,
    DecisionRecordRow,
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
    InstrumentRow,
    JournalEntryRow,
    ResearchSubjectRow,
    TradePlanIdentityRow,
    TradePlanVersionRow,
)


def _instant(value: str) -> datetime:
    return require_aware_datetime(datetime.fromisoformat(value))


def _statement(
    kind: WorkspaceKind, query: str, instrument: str | None,
) -> Select[Any]:
    def match(*columns: Any) -> Any:
        if not query:
            return True
        # instr treats wildcard characters as literal search terms.
        return or_(false(), *(func.instr(func.lower(c), query.lower()) > 0 for c in columns))

    if kind == "note":
        n, owner = ExternalNoteRevisionRow, ExternalNoteIdentityRow
        statement: Select[Any] = (
            select(
                n.note_revision_id.label("ref"), n.title, n.observed_at.label("at"),
                n.source_timestamp, n.version, n.coverage.label("status"),
                n.related_codes, owner.primary_instrument_id.label("instrument"),
            ).join_from(n, owner, owner.note_id == n.note_id).where(
                owner.source == "MOOMOO_NOTE",
                match(n.title, n.summary, n.full_body, n.related_codes, n.note_revision_id,
                      owner.primary_instrument_id),
            )
        )
        return statement.where(note_instrument_candidates(instrument)) if instrument else statement
    if kind == "lesson":
        j = JournalEntryRow
        tags = func.json_each(j.topic_tags_json).table_valued("value")
        statement = select(
            j.journal_id.label("ref"), j.title, j.created_at.label("at"), j.topic_tags_json,
            j.supersedes_journal_id.label("previous"),
        ).where(
            j.subject_id.is_(None), j.entry_type == "note", j.authored_by == "user",
            j.confirmed_by == "user",
            select(tags.c.value).where(tags.c.value == "activity_reason_v1").exists(),
            match(j.title, j.body_markdown, j.journal_id),
        )
        if instrument:
            statement = statement.where(func.instr(j.title, instrument + " · ") == 1)
        return statement
    if kind == "instrument":
        i = InstrumentRow
        key: Any = i.instrument_id
        stmt: Select[Any] = select(
            key.label("ref"), key.label("instrument"), i.name.label("title"),
            i.updated_at.label("at"), i.currency,
        ).where(match(key, i.name, i.symbol))
    elif kind == "decision":
        d = DecisionRecordRow
        key = d.primary_instrument_id
        stmt = select(
            d.decision_id.label("ref"), key.label("instrument"), d.title,
            d.recorded_at.label("at"), d.decided_at.label("source_timestamp"),
            d.subject_id, d.decision_type.label("status"),
            d.supersedes_decision_id.label("previous"),
        ).where(match(key, d.title, d.rationale, d.decision_id))
    elif kind == "subject":
        s = ResearchSubjectRow
        key = s.primary_instrument_id
        stmt = select(
            s.subject_id.label("ref"), key.label("instrument"), s.title, s.status,
            s.updated_at.label("at"), s.subject_id,
        ).where(match(key, s.title, s.summary, s.subject_id, s.topic_tags_json))
    elif kind == "plan":
        p, identity = TradePlanVersionRow, TradePlanIdentityRow
        key = p.instrument_id
        stmt = select(
            p.plan_id.label("ref"), key.label("instrument"), p.version, p.status,
            p.created_at.label("at"), p.reference_price.label("price"),
            p.reference_price_at.label("source_timestamp"), p.currency, identity.subject_id,
            p.valid_until.label("valid_through"),
        ).join_from(p, identity, p.plan_id == identity.plan_id).where(
            match(key, p.plan_id, p.notes)
        )
    else:
        t = AccountTransactionRow
        key = t.instrument_id
        stmt = select(
            t.provider_transaction_id.label("ref"), key.label("instrument"), t.provider,
            t.account_ref, t.quantity, t.price, t.currency, t.side.label("status"),
            t.occurred_at.label("at"),
        ).where(
            t.kind == "trade",
            match(key, t.provider_transaction_id, t.account_ref, t.provider, t.currency),
        )
    return stmt.where(key == instrument) if instrument else stmt


def _candidates(
    session: Session, kind: WorkspaceKind, query: str, instrument: str | None, through: datetime,
    limit: int,
) -> Iterator[WorkspaceRecord]:
    @cache
    def binding(current: str | None, codes: tuple[str, ...]) -> str | None:
        return stored_note_instrument(session, "MOOMOO_NOTE", current, codes)

    superseded = set()
    if kind == "lesson":
        j = JournalEntryRow
        superseded = {
            prior for prior, recorded in session.execute(
                select(j.supersedes_journal_id, j.created_at).where(
                    j.supersedes_journal_id.is_not(None), j.subject_id.is_(None),
                )
            ) if _instant(recorded) <= through
        }

    stmt = _statement(kind, query, instrument).execution_options(yield_per=256)
    # SQLite orders millisecond buckets. Finish the entire boundary bucket
    # before exact offset-aware ranking. Non-SQLite instants sort first and
    # cannot by themselves justify truncation.
    boundary = None
    accepted = 0
    if kind == "note" and session.get_bind().dialect.name == "sqlite":
        bucket = func.julianday(ExternalNoteRevisionRow.observed_at)
        stmt = stmt.add_columns(bucket.label("bucket")).order_by(bucket.desc().nulls_first())
    for row in session.execute(stmt).mappings():
        if boundary is not None and row.get("bucket") != boundary:
            break
        at = _instant(row["at"])
        source = _instant(row["source_timestamp"]) if row.get("source_timestamp") else None
        if at > through or (source and source > through):
            continue
        target = row.get("instrument")
        status = row.get("status", "")
        tags: tuple[str, ...] = ()
        until = row.get("valid_through")
        if kind == "note":
            target = binding(target, row["related_codes"])
        elif kind == "lesson":
            # This title is generated by the dedicated activity_reason_v1 writer.
            target, separator, _ = row["title"].partition(" · ")
            if not separator:
                continue
            tags = row["topic_tags_json"]
            status = next((
                t.split(":")[-1].upper() for t in tags if t.startswith("feedback:lesson:")
            ), "RECORDED")
            if "purpose:withdrawn" in tags:
                status = "WITHDRAWN"
            if row["ref"] in superseded:
                status = "SUPERSEDED"
            until = next((
                t.split(":")[-1] for t in tags if t.startswith("feedback:valid_through:")
            ), None)
        if instrument and target != instrument:
            continue
        if row.get("bucket") is not None:
            accepted += 1
            if accepted == limit:
                boundary = row["bucket"]
        yield WorkspaceRecord(
            kind, row["ref"], target, at, row.get("title", ""), status=status,
            version=row.get("version"), subject_id=row.get("subject_id"),
            previous=row.get("previous"), source_at=source, provider=row.get("provider"),
            account_ref=row.get("account_ref"), quantity=row.get("quantity"),
            price=row.get("price"), currency=row.get("currency"),
            has_sentence="with_sentence" in tags, valid_through=until,
        )


class SqlAlchemyWorkspaceSearch:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def find(
        self, kind: WorkspaceKind, query: str, instrument_id: str | None,
        through: datetime, limit: int,
    ) -> tuple[WorkspaceRecord, ...]:
        with Session(self._engine) as session:
            return tuple(nlargest(
                limit, _candidates(session, kind, query, instrument_id, through, limit),
                key=lambda r: (r.at, r.ref, r.version or 0, r.provider or "", r.account_ref or ""),
            ))
