"""Personal records and note timelines use durable facts, never inferred judgments."""

from dataclasses import replace
from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine, event, text
from test_note_desk import NOTE, NOW, REV, revision
from test_note_relative_strength import BENCHMARK, SUBJECT

from application.services.journal_service import JournalService
from application.services.note_desk_service import NoteDeskService
from application.services.note_history_service import NoteHistoryService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import JournalEntryType
from domain.common.errors import DataContractError
from domain.common.ids import EntityIdPrefix
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteIdentity
from domain.research.models import JournalEntry
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor

STOCK = "equity:US:SYNM"


def test_history_applies_exact_revision_scope_before_its_limit(monkeypatch):
    engine = create_engine("sqlite://")
    try:
        Base.metadata.create_all(engine)
        notes = SqlAlchemyExternalNoteRepository(engine)
        clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()
        desk = NoteDeskService(
            notes, lambda: SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor),
            clock, redactor,
        )
        monkeypatch.setattr(NoteHistoryService, "REVISION_LIMIT", 2)
        for index, code in enumerate(("US.SYNM", "US.SYNM", "US.OTHER", "US.OTHER")):
            note_id = f"note-{index}"
            at = NOW - timedelta(days=4 - index)
            notes.append_identity(ExternalNoteIdentity(
                note_id, "MOOMOO_NOTE", note_id, "Synthetic", STOCK, at, NOW,
            ))
            notes.append_revision(replace(
                revision(), note_id=note_id, note_revision_id=f"revision-{index}",
                related_provider_codes=(code,), observed_at=at,
            ))
        history = desk.history("revision-0")
        assert [item["event_id"] for item in history["items"]] == ["revision-1", "revision-0"]
        assert not history["has_older_revisions"] and history["coverage"] == "COMPLETE"
        notes.append_revision(replace(
            revision(), note_id="note-3", note_revision_id="now-matches",
            version=2, source_revision_key="second", related_provider_codes=("US.SYNM",),
        ))
        history = desk.history("revision-0")
        assert [item["event_id"] for item in history["items"]] == ["now-matches", "revision-1"]
        assert history["has_older_revisions"] and history["coverage"] == "PARTIAL"
        older = desk.history("revision-0", cursor=history["next_cursor"])
        assert [item["event_id"] for item in older["items"]] == ["revision-0"]
        assert older["next_cursor"] is None
    finally:
        engine.dispose()


def test_only_owner_confirmed_global_notes_count_as_personal_conclusions():
    engine = create_engine("sqlite://")
    try:
        Base.metadata.create_all(engine)
        notes = SqlAlchemyExternalNoteRepository(engine)
        notes.append_identity(
            ExternalNoteIdentity(NOTE, "MOOMOO_NOTE", "synthetic", "Synthetic", None, NOW, NOW)
        )
        notes.append_revision(revision())
        clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

        def factory():
            return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

        desk = NoteDeskService(notes, factory, clock, redactor)

        def save(index, *, confirmer="user", kind=JournalEntryType.NOTE):
            clock.set(NOW + timedelta(seconds=index))
            entry = JournalEntry(
                journal_id=ids.new(EntityIdPrefix.JOURNAL), created_at=clock.now(),
                subject_id=None, entry_type=kind, title=f"Thought {index}",
                body_markdown="Synthetic thought", authored_by="user", confirmed_by=confirmer,
                instrument_ids=(), topic_tags=("personal_conclusion_v1",),
                related_entity_type="external_note_revision", related_entity_id=REV,
                supersedes_journal_id=None, schema_version=1,
            )
            with factory() as uow:
                uow.journal.add(entry, idempotency_key=f"note-kind-{index}",
                                idempotency_payload_sha256="a" * 64)
                uow.commit()
            return entry.journal_id

        owner = save(0)
        assert desk.inbox()["items"][0]["discussion"] is None
        discussions = [save(index, confirmer="external_agent") for index in range(1, 12)]
        discussions.append(save(12, kind=JournalEntryType.REFLECTION))
        latest_owner = save(13)
        assert desk.inbox()["items"][0]["discussion"]["journal_id"] == discussions[-1]
        statements = []
        def capture(conn, cursor, stmt, params, ctx, many):
            statements.append(stmt)
        event.listen(engine, "before_cursor_execute", capture)
        try:
            history = desk.history(REV)["items"]
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        assert any("journal_entries" in stmt for stmt in statements)
        assert all("body_markdown" not in stmt and "full_body" not in stmt for stmt in statements)
        assert {row["event_id"] for row in history if row["kind"] == "PERSONAL_CONCLUSION"} == {
            latest_owner, owner,
        }
        conclusions = desk.saved_conclusions(
            REV, decision_id=None, journal_id=None, private_content_authorized=False, text_offset=0,
        )
        assert conclusions["discussion_coverage"] == "COMPLETE"
        assert [row["journal_id"] for row in conclusions["discussion_history"]] == [
            latest_owner, owner,
        ]
        for journal_id in (discussions[0], discussions[-1]):
            with pytest.raises(DataContractError):
                desk.saved_conclusions(
                    REV, decision_id=None, journal_id=journal_id, private_content_authorized=True,
                    text_offset=0,
                )
    finally:
        engine.dispose()


def test_rebound_note_keeps_its_original_symbol_and_finds_other_historical_matches(
    migrated_sqlite_url,
):
    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    old = replace(revision(), related_provider_codes=(f"US.{SUBJECT.symbol}",))
    new = replace(
        old, note_revision_id="new-binding", version=2, source_revision_key="new-binding",
        related_provider_codes=(f"US.{BENCHMARK.symbol}",),
    )
    other = replace(old, note_id="other-note", note_revision_id="old-other-note")
    try:
        for note_id in (NOTE, other.note_id):
            notes.append_identity(ExternalNoteIdentity(
                note_id, "MOOMOO_NOTE", note_id, "Test", BENCHMARK.instrument_id, NOW, NOW,
            ))
        for value in (old, new, other):
            notes.append_revision(value)
        uow = MagicMock()
        uow.__enter__.return_value = uow
        uow.instruments.find_by_symbol.return_value = (SUBJECT,)
        desk = NoteDeskService(
            notes, lambda: uow, FixedClock(NOW), DefaultSecretRedactor(), instruments=lambda: uow,
        )
        assert desk.note(REV)["instrument_id"] == SUBJECT.instrument_id
        assert desk.account_context(REV)["instrument_id"] == SUBJECT.instrument_id
        assert desk.note(new.note_revision_id)["instrument_id"] == BENCHMARK.instrument_id
        history = desk.history(REV)
        assert history["instrument_id"] == SUBJECT.instrument_id
        assert {row["event_id"]: row["instrument_id"] for row in history["items"]} == {
            REV: SUBJECT.instrument_id,
            other.note_revision_id: SUBJECT.instrument_id,
            new.note_revision_id: BENCHMARK.instrument_id,
        }
        uow.instruments.find_by_symbol.return_value = (SUBJECT, replace(
            SUBJECT, instrument_id=f"etf:US:{SUBJECT.symbol}", asset_type=BENCHMARK.asset_type,
        ))
        assert desk.note(REV)["instrument_id"] is None
        assert desk.history(REV)["scope"] == "NOTE"
    finally:
        engine.dispose()


def test_personal_record_and_cross_note_history_preserve_scope_privacy_and_recovery(
    migrated_sqlite_url,
    monkeypatch,
):
    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    def seed(note_id, instrument, source="MOOMOO_NOTE"):
        notes.append_identity(
            ExternalNoteIdentity(
                note_id,
                source,
                note_id,
                "Synthetic",
                instrument,
                NOW,
                NOW,
            )
        )

    try:
        seed(NOTE, STOCK)
        seed("synthetic_other_note", STOCK)
        seed("synthetic_unrelated", "equity:US:OTHER")
        seed("synthetic_other_source", STOCK, "OTHER_SOURCE")
        first = replace(revision(), observed_at=NOW - timedelta(days=5))
        notes.append_revision(first)
        notes.append_revision(
            replace(
                first,
                note_revision_id="synthetic_later",
                version=2,
                source_revision_key="v2",
                observed_at=NOW - timedelta(days=3),
            )
        )
        for identity, revision_id, at in (
            ("synthetic_other_note", "synthetic_other_revision", NOW - timedelta(days=2)),
            ("synthetic_unrelated", "synthetic_unrelated_revision", NOW - timedelta(days=1)),
            ("synthetic_other_source", "synthetic_other_source_revision", NOW),
            (NOTE, "synthetic_future", NOW + timedelta(days=1)),
        ):
            notes.append_revision(
                replace(
                    first,
                    note_id=identity,
                    note_revision_id=revision_id,
                    version=3,
                    source_revision_key=revision_id,
                    observed_at=at,
                )
            )
        journal = JournalService(factory, clock, ids, redactor, external_notes=notes)
        args = dict(
            subject_id=None,
            entry_type=JournalEntryType.NOTE,
            title="Personal conclusion",
            body_markdown="Synthetic uncertainty; https://synthetic.invalid/private",
            authored_by="user",
            confirmed_by="user",
            instrument_ids=(),
            topic_tags=("personal_conclusion_v1",),
            related_entity_type="external_note_revision",
            related_entity_id=REV,
            supersedes_journal_id=None,
            idempotency_key="synthetic-save",
        )
        saved = journal.append(**args)
        assert saved.ok
        assert journal.append(**args).data.journal_id == saved.data.journal_id
        assert not journal.append(**{**args, "body_markdown": "Changed request"}).ok
        desk = NoteDeskService(notes, factory, clock, redactor)
        receipt = desk.conclusion_receipt(REV, "synthetic-save")
        assert receipt["journal_id"] == saved.data.journal_id
        assert receipt["formal_judgment_updated"] is False
        assert "body" not in str(receipt)
        assert desk.conclusion_receipt(REV, "absent")["status"] == "NOT_FOUND"
        with pytest.raises(DataContractError):
            desk.conclusion_receipt("synthetic_other_revision", "synthetic-save")
        monkeypatch.setattr(NoteHistoryService, "PAGE_SIZE", 2)
        monkeypatch.setattr(NoteHistoryService, "JOURNAL_LIMIT", 2)
        page = desk.history(REV)
        assert page["scope"] == "INSTRUMENT"
        assert page["items"][0]["kind"] == "PERSONAL_CONCLUSION"
        assert "Synthetic uncertainty" not in str(page) and "My uncertain thinking" not in str(page)
        assert page["window_end"] == NOW
        cursor = page["next_cursor"]
        older = desk.history(REV, cursor=cursor)
        ids_seen = [row["event_id"] for row in page["items"] + older["items"]]
        assert ids_seen == [
            saved.data.journal_id,
            "synthetic_other_revision",
            "synthetic_later",
            REV,
        ]
        assert older["next_cursor"] is None
        content = desk.note(
            REV,
            journal_id=saved.data.journal_id,
            include_content=True,
            private_content_authorized=True,
        )
        assert "synthetic.invalid" not in content["discussion_content"]["text"]
        assert content["discussion_history"][0]["entry_kind"] == "PERSONAL_CONCLUSION"
        journal.append(**{**args, "idempotency_key": "new-save", "title": "Later thought"})
        with pytest.raises(DataContractError, match="History changed"):
            desk.history(REV, cursor=cursor)
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT count(*) FROM investment_cases")) == 0
            assert connection.scalar(text("SELECT count(*) FROM decision_records")) == 0
        # An unmapped note scopes to itself, not every unmapped note.
        notes.update_identity(replace(notes.get(NOTE), primary_instrument_id=None))
        assert desk.history(REV)["scope"] == "NOTE"
        assert all(
            row["event_id"] != "synthetic_other_revision" for row in desk.history(REV)["items"]
        )
    finally:
        engine.dispose()


def test_history_metadata_keeps_unreadable_bodies_and_reports_bounded_and_failed_sources(
    migrated_sqlite_url,
    monkeypatch,
):
    from infrastructure.persistence.repositories.journal import SqlAlchemyJournalRepository

    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()
    try:
        notes.append_identity(
            ExternalNoteIdentity(NOTE, "MOOMOO_NOTE", "synthetic", "T", STOCK, NOW, NOW)
        )
        notes.append_revision(revision())
        notes.append_revision(
            replace(
                revision(),
                version=2,
                note_revision_id="older",
                source_revision_key="older",
                observed_at=NOW - timedelta(days=2),
                coverage=NoteCoverage.SUMMARY_ONLY,
                blocks=(),
                full_body=None,
            )
        )
        with engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE external_note_revisions SET blocks_json = 'broken' "
                    "WHERE note_revision_id = 'older'"
                )
            )
        rows, more = notes.history_metadata(
            note_id=NOTE, instrument_id=STOCK, observed_through=NOW, limit=1
        )
        assert len(rows) == 1 and more
        # The investment process uses the same metadata projection for one
        # exact revision; decoding its deliberately broken private body would fail.
        assert notes.revision_metadata("older").coverage is NoteCoverage.SUMMARY_ONLY
        assert notes.revision_metadata("missing") is None

        def unavailable(*args, **kwargs):
            raise RuntimeError("Synthetic private details")

        monkeypatch.setattr(SqlAlchemyJournalRepository, "note_history_metadata", unavailable)
        desk = NoteDeskService(
            notes,
            lambda: SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor),
            clock,
            redactor,
        )
        result = desk.history("older")
        assert result["journals_status"] == "UNAVAILABLE" and result["coverage"] == "PARTIAL"
        assert len(result["items"]) == 2 and "Synthetic private details" not in str(result)
    finally:
        engine.dispose()
