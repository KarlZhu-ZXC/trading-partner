"""Bound inbox SQL without changing identity limits or note/discussion visibility."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from application.services.external_note_review_service import ExternalNoteReviewService
from application.services.external_note_sync_service import ExternalNoteSyncService
from application.services.note_desk_service import NoteDeskService
from conftest import FixedClock, SequentialIdGenerator
from domain.external_note.enums import ExternalNoteReviewStatus, NoteCoverage
from domain.external_note.models import (
    ExternalNoteIdentity,
    ExternalNoteInterpretation,
    ExternalNoteReview,
    ExternalNoteRevision,
)
from infrastructure.persistence.external_note_repository import (
    SqlAlchemyExternalNoteRepository,
    _identity,
    _revision,
)
from infrastructure.persistence.external_note_review_repository import (
    SqlAlchemyExternalNoteReviewRepository,
)
from infrastructure.persistence.orm.operations import (
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
)
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.observation_api import _observation_inbox_payload

NOW = datetime(2026, 10, 1, tzinfo=UTC)


def fixture(repository, count, *, full_latest=False):
    for index in range(count):
        at = NOW - timedelta(seconds=index)
        identity = ExternalNoteIdentity(
            f"synthetic_{index}", "MOOMOO_NOTE", str(index), "Synthetic", None, at, at
        )
        repository.append_identity(identity)
        for version in (1, 3):
            full = version == 3 and full_latest
            repository.append_revision(
                ExternalNoteRevision(
                    f"synthetic_revision_{index}_{version}",
                    identity.note_id,
                    version,
                    str(version) * 64,
                    str(version),
                    "Synthetic",
                    "Synthetic",
                    "Synthetic original" if full else None,
                    NoteCoverage.FULL if full else NoteCoverage.SUMMARY_ONLY,
                    at,
                    at,
                    "PRIVATE",
                    (),
                    (),
                    (),
                )
            )
    # An identity without revisions still consumes an identity-first limit slot.
    repository.append_identity(
        ExternalNoteIdentity(
            "synthetic_empty",
            "MOOMOO_NOTE",
            "empty",
            "Empty",
            None,
            NOW + timedelta(seconds=1),
            NOW + timedelta(seconds=1),
        )
    )


def legacy_list_latest(engine, limit):
    with Session(engine) as session:
        identities = session.scalars(
            select(ExternalNoteIdentityRow)
            .order_by(ExternalNoteIdentityRow.last_seen_at.desc())
            .limit(max(1, min(limit, 500)))
        ).all()
        output = []
        for identity in identities:
            revision = session.scalar(
                select(ExternalNoteRevisionRow)
                .where(ExternalNoteRevisionRow.note_id == identity.note_id)
                .order_by(ExternalNoteRevisionRow.version.desc())
                .limit(1)
            )
            if revision is not None:
                output.append((_identity(identity), _revision(revision)))
        return tuple(output)


@pytest.mark.parametrize("limit", [1, 25, 500])
def test_latest_revision_batch_matches_full_legacy_result_with_two_selects(
    migrated_sqlite_url, limit
):
    engine = create_engine(migrated_sqlite_url)
    try:
        repository = SqlAlchemyExternalNoteRepository(engine)
        fixture(repository, 40)
        expected = legacy_list_latest(engine, limit)
        statements = []
        event.listen(
            engine,
            "before_cursor_execute",
            lambda c, cur, stmt, p, ctx, many: statements.append(stmt.lstrip().split()[0].upper()),
        )
        assert repository.list_latest(limit) == expected
        assert statements.count("SELECT") == 2
        assert not {"INSERT", "UPDATE", "DELETE"}.intersection(statements)
    finally:
        engine.dispose()


def test_latest_identity_limit_uses_exact_instants_across_offsets(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    try:
        notes = SqlAlchemyExternalNoteRepository(engine)
        fixture(notes, 3)
        with engine.begin() as conn:
            for index, value in enumerate((
                NOW.astimezone(timezone(timedelta(hours=8))),
                (NOW + timedelta(microseconds=1)).astimezone(timezone(timedelta(hours=-4))),
                NOW,
            )):
                conn.execute(
                    ExternalNoteIdentityRow.__table__.update()
                    .where(ExternalNoteIdentityRow.note_id == f"synthetic_{index}")
                    .values(last_seen_at=value.isoformat())
                )
        # The empty identity still consumes the first slot. Resolve ties by note ID.
        assert [i.note_id for i, _ in notes.list_latest(2)] == ["synthetic_1"]
        assert [i.note_id for i, _ in notes.list_latest(3)] == ["synthetic_1", "synthetic_0"]
    finally:
        engine.dispose()


def test_inbox_compares_only_visible_rows_but_keeps_full_discussion_coverage():
    notes, uow = MagicMock(), MagicMock()
    uow.__enter__.return_value = uow
    uow.journal.list_related.return_value = (MagicMock(created_at=NOW + timedelta(days=1)),) * 501
    identity = ExternalNoteIdentity("synthetic", "MOOMOO_NOTE", "id", "Synthetic", None, NOW, NOW)
    revision = ExternalNoteRevision(
        "revision_a",
        "synthetic",
        2,
        "a" * 64,
        "2",
        "Synthetic",
        "Synthetic",
        None,
        NoteCoverage.SUMMARY_ONLY,
        NOW,
        NOW,
        "PRIVATE",
        (),
        (),
        (),
    )
    notes.previous_revisions.return_value = {"synthetic": None}
    # Storage order differs from aware-time inbox order; same-time IDs break ties.
    values = [
        (
            identity,
            replace(
                revision,
                note_revision_id=f"revision_{index:02}",
                observed_at=NOW - timedelta(seconds=index),
            ),
        )
        for index in range(8)
    ]
    values.append(
        (
            identity,
            replace(revision, note_revision_id="future", observed_at=NOW + timedelta(days=1)),
        )
    )
    values.append((replace(identity, source="OTHER_SOURCE"), revision))
    notes.latest_for_identities.return_value = tuple(reversed(values))
    desk = NoteDeskService(notes, lambda: uow, FixedClock(NOW), DefaultSecretRedactor())
    result = desk.inbox(limit=2, observed_after=NOW - timedelta(seconds=6))
    assert [row["note_revision_id"] for row in result["items"]] == ["revision_00", "revision_01"]
    assert result["returned_count"] == 2 and result["has_more"]
    assert result["coverage"] == "COMPLETE" and result["discussion_coverage"] == "PARTIAL"
    notes.previous_revisions.assert_called_once_with({"synthetic": 2})
    notes.previous_revision.assert_not_called()
    assert uow.journal.list_related.call_args.args[1] == tuple(
        f"revision_{index:02}" for index in range(6)
    )
    assert all(row["discussion"] is None for row in result["items"])
    assert all(row["change"] == "CACHED_TEXT_AVAILABLE" for row in result["items"])
    assert all(row["has_readable_content"] for row in result["items"])
    uow.commit.assert_not_called()


def test_batch_predecessors_keep_per_note_version_bounds_and_independent_corruption(
    migrated_sqlite_url,
):
    from sqlalchemy import update

    engine = create_engine(migrated_sqlite_url)
    try:
        repository = SqlAlchemyExternalNoteRepository(engine)
        fixture(repository, 5)
        bounds = {"synthetic_0": 1, "synthetic_1": 3, "synthetic_2": 4, "absent": 9}
        expected = {key: repository.previous_revision(key, version)
                    for key, version in bounds.items()}
        assert repository.previous_revisions(bounds) == expected
        assert repository.previous_revisions({}) == {}
        # A malformed stored source is unavailable, never a new note or an older fallback.
        with engine.begin() as connection:
            connection.execute(update(ExternalNoteRevisionRow).where(
                ExternalNoteRevisionRow.note_revision_id == "synthetic_revision_1_1"
            ).values(blocks_json="not valid json"))
        result = repository.previous_revisions(bounds)
        assert "synthetic_1" not in result
        assert result == {key: value for key, value in expected.items() if key != "synthetic_1"}
    finally:
        engine.dispose()


@pytest.mark.parametrize("limit", [1, 30, 100])
def test_inbox_preserves_full_response_with_constant_four_selects(migrated_sqlite_url, limit):
    from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork

    engine = create_engine(migrated_sqlite_url)
    try:
        repository = SqlAlchemyExternalNoteRepository(engine)
        fixture(repository, 100)
        clock, redactor = FixedClock(NOW), DefaultSecretRedactor()
        def uow():
            return SqlAlchemyResearchUnitOfWork(engine, clock, SequentialIdGenerator(), redactor)

        legacy = MagicMock(wraps=repository)
        legacy.previous_revisions.side_effect = lambda bounds: {
            key: repository.previous_revision(key, version) for key, version in bounds.items()
        }
        expected = NoteDeskService(legacy, uow, clock, redactor).inbox(limit=limit)
        statements = []
        event.listen(engine, "before_cursor_execute", lambda c, cur, stmt, p, ctx, many:
                     statements.append(stmt.lstrip().split()[0].upper()))
        actual = NoteDeskService(repository, uow, clock, redactor).inbox(limit=limit)
        assert actual == expected
        assert statements.count("SELECT") == 4
        assert not {"INSERT", "UPDATE", "DELETE"}.intersection(statements)
    finally:
        engine.dispose()


def test_inbox_batch_distinguishes_absent_unreadable_and_future_predecessors():
    from domain.external_note.enums import NoteSpeakerKind
    from domain.external_note.models import AttributedNoteBlock

    notes, uow = MagicMock(), MagicMock()
    uow.__enter__.return_value = uow
    uow.journal.list_related.return_value = ()
    identity = ExternalNoteIdentity("note", "MOOMOO_NOTE", "id", "Synthetic", None, NOW, NOW)
    current = ExternalNoteRevision(
        "revision", "note", 3, "a" * 64, "3", "Synthetic", "Synthetic", "Owner text",
        NoteCoverage.FULL, NOW, NOW, "PRIVATE", (), (),
        (AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", "Owner text"),),
    )
    notes.latest_for_identities.return_value = ((identity, current),)
    service = NoteDeskService(notes, lambda: uow, FixedClock(NOW), DefaultSecretRedactor())
    for predecessors, change in (
        ({"note": None}, "NEW_USER_NOTE"),
        ({}, "PREVIOUS_CONTENT_UNAVAILABLE"),
        ({"note": replace(current, version=1, observed_at=NOW + timedelta(days=1))},
         "PREVIOUS_CONTENT_UNAVAILABLE"),
        ({"note": replace(current, version=1)}, "USER_TEXT_UNCHANGED"),
    ):
        notes.previous_revisions.return_value = predecessors
        assert service.inbox()["items"][0]["change"] == change
    notes.previous_revisions.side_effect = RuntimeError("synthetic private error")
    result = service.inbox()
    assert result["items"][0]["change"] == "PREVIOUS_CONTENT_UNAVAILABLE"
    assert "synthetic private error" not in str(result)
    notes.previous_revision.assert_not_called()
    uow.commit.assert_not_called()


def test_processing_failures_read_only_visible_latest_status_without_private_bodies(
    migrated_sqlite_url,
):
    engine = create_engine(migrated_sqlite_url)
    try:
        notes = SqlAlchemyExternalNoteRepository(engine)
        fixture(notes, 40, full_latest=True)
        for suffix, status, at in (
            ("0_3", "FAILED", NOW), ("1_1", "FAILED", NOW), ("1_3", "SUCCEEDED", NOW),
            ("2_3", "FAILED", NOW + timedelta(microseconds=1)),
        ):
            notes.append_interpretation(ExternalNoteInterpretation(
                f"interpretation_{suffix}", f"synthetic_revision_{suffix}", status,
                "test", "test", "test", "test", "{}", None, at,
            ))
        with engine.begin() as conn:
            conn.execute(ExternalNoteRevisionRow.__table__.update().values(blocks_json="unreadable"))
        statements = []
        event.listen(engine, "before_cursor_execute", lambda c, cur, stmt, p, ctx, many:
                     statements.append(stmt.lower()))
        failures, bounded = notes.latest_processing_failures(limit=500, as_of=NOW)
        assert not bounded and [(f.note_revision_id, f.failed_at) for f in failures] == [
            ("synthetic_revision_0_3", NOW),
        ]
        assert len(statements) == 2 and all(s.lstrip().startswith("select") for s in statements)
        private_columns = ("blocks_json", "full_body", "payload_json")
        assert all(column not in sql for sql in statements for column in private_columns)
        assert notes.latest_processing_failures(limit=1, as_of=NOW) == ((), True)
    finally:
        engine.dispose()


def test_journal_inbox_batches_exact_interpretations_and_review_revisions(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    try:
        notes = SqlAlchemyExternalNoteRepository(engine)
        reviews = SqlAlchemyExternalNoteReviewRepository(engine)
        fixture(notes, 40, full_latest=True)
        for version in (1, 3):
            notes.append_interpretation(ExternalNoteInterpretation(
                f"synthetic_interpretation_{version}", f"synthetic_revision_0_{version}",
                "SUCCEEDED", "test", "test", "test", "test", f'{{"version":{version}}}', None, NOW,
            ))
        pending = ExternalNoteReview(
            "external_note_review_synthetic", "synthetic_revision_0_3", "synthetic_0", 1,
            ExternalNoteReviewStatus.PENDING, None, None, None,
            "system", "Synthetic pending review", "synthetic_pending", NOW,
        )
        reviews.append(pending, expected_version=0)
        reviews.append(replace(
            pending, version=2, status=ExternalNoteReviewStatus.DEFERRED,
            due_at=NOW + timedelta(days=1), actor="user", idempotency_key="synthetic_deferred",
        ), expected_version=1)
        clock, ids = FixedClock(NOW), SequentialIdGenerator()
        provider = MagicMock()
        provider.capability.source_code = "MOOMOO_NOTE"
        note_service = ExternalNoteSyncService(provider, notes, clock, ids)
        note_service.source_capabilities = lambda: ()
        review_service = ExternalNoteReviewService(reviews, notes, MagicMock(), clock, ids)
        container = SimpleNamespace(
            services=SimpleNamespace(
                external_notes=note_service, external_note_reviews=review_service,
            ),
            settings=SimpleNamespace(observation_review_workflow_enabled=True),
        )
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(container=container)))
        statements = []
        event.listen(engine, "before_cursor_execute", lambda c, cur, stmt, p, ctx, many:
                     statements.append(stmt.lstrip().split()[0].upper()))
        rows = _observation_inbox_payload(request, limit=100)["external_notes"]
        assert len(rows) == 40 and statements == ["SELECT"] * 4
        assert rows[0]["interpretation"]["payload"] == {"version": 3}
        assert rows[0]["review"]["status"] == "DEFERRED" and rows[0]["review"]["version"] == 2
        assert rows[0]["revision"]["full_body"] == "Synthetic original"
        assert rows[1]["interpretation"] is None and rows[1]["review"] is None
        statements.clear()
        summaries = _observation_inbox_payload(request, limit=100, summary_only=True)[
            "external_notes"
        ]
        assert statements == ["SELECT"] * 3
        assert [row["identity"]["note_id"] for row in summaries] == [
            row["identity"]["note_id"] for row in rows
        ]
        assert summaries[0]["revision"]["note_revision_id"] == (
            rows[0]["revision"]["note_revision_id"]
        )
        assert set(summaries[0]["revision"]) == {
            "note_revision_id", "observed_at", "summary", "coverage",
        }
        assert set(summaries[0]["interpretation"]["payload"]) == {"material_change_summary"}
        assert "review" not in summaries[0]
    finally:
        engine.dispose()


def test_browse_reaches_older_notes_and_searches_latest_titles_without_loading_all_bodies(
    migrated_sqlite_url,
):
    from sqlalchemy import update

    engine = create_engine(migrated_sqlite_url)
    try:
        repository = SqlAlchemyExternalNoteRepository(engine)
        fixture(repository, 505)
        with engine.begin() as connection:
            connection.execute(update(ExternalNoteRevisionRow).where(
                ExternalNoteRevisionRow.note_revision_id == "synthetic_revision_504_3"
            ).values(title="Older 100% Thinking", related_codes=("NYMEX.CLmain",)))
            connection.execute(update(ExternalNoteIdentityRow).where(
                ExternalNoteIdentityRow.note_id == "synthetic_504"
            ).values(primary_instrument_id="equity:US:SYNM"))
            # Corrupt an off-page body: metadata search must not deserialize it.
            connection.execute(update(ExternalNoteRevisionRow).where(
                ExternalNoteRevisionRow.note_revision_id == "synthetic_revision_0_3"
            ).values(blocks_json="unreadable"))
        page, more, snapshot = repository.browse_latest(
            limit=30, offset=480, query="", observed_through=NOW,
        )
        assert len(page) == 25 and not more
        assert page[-1][1].note_revision_id == "synthetic_revision_504_3"
        for query in ("100%", "THINKING", "us:synm", "clmain", "nymeX.CLMAIN"):
            found, more, _ = repository.browse_latest(
                limit=30, offset=0, query=query, observed_through=NOW,
            )
            assert [revision.note_revision_id for _, revision in found] == [
                "synthetic_revision_504_3",
            ]
            assert not more
        desk = NoteDeskService(repository, MagicMock(), FixedClock(NOW), DefaultSecretRedactor())
        (match,) = desk.browse(query="clmain")["items"]
        assert match["related_provider_codes"] == ("NYMEX.CLmain",)
        assert repository.browse_latest(
            limit=30, offset=510, query="", observed_through=NOW,
        ) == ((), False, snapshot)
    finally:
        engine.dispose()


def test_archive_snapshot_rejects_shifted_pages_and_only_reads_revision_ids(migrated_sqlite_url):
    from domain.common.errors import DataContractError

    engine = create_engine(migrated_sqlite_url)
    try:
        repo = SqlAlchemyExternalNoteRepository(engine)
        fixture(repo, 3)
        desk = NoteDeskService(repo, MagicMock(), FixedClock(NOW), DefaultSecretRedactor())
        first = desk.browse(limit=1)
        next_page = desk.browse(limit=1, offset=1, snapshot=first["snapshot"])
        assert next_page["items"][0]["note_id"] == "synthetic_1"
        original = repo.latest_revision("synthetic_2")
        repo.append_revision(replace(original, version=4, source_revision_key="4",
                                     observed_at=NOW, note_revision_id="top_revision"))
        with pytest.raises(DataContractError, match="Reload the first page"):
            desk.browse(limit=1, offset=1, snapshot=first["snapshot"])
        assert desk.browse(limit=1)["items"][0]["note_revision_id"] == "top_revision"

        statements = []
        event.listen(engine, "before_cursor_execute",
                     lambda conn, cur, stmt, params, ctx, many: statements.append(stmt))
        assert repo.visible_revision_ids("synthetic_2", observed_through=NOW, limit=2) == (
            "top_revision", "synthetic_revision_2_3",
        )
        assert len(statements) == 1
        assert all(field not in statements[0] for field in ("full_body", "blocks_json", "summary"))
    finally:
        engine.dispose()


def test_archive_cache_respects_future_observations_and_external_commit(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    other = create_engine(migrated_sqlite_url)
    try:
        repo = SqlAlchemyExternalNoteRepository(engine)
        fixture(repo, 3)
        now = NOW
        def page(when):
            return repo.browse_latest(limit=3, offset=0, query="", observed_through=when)
        original = repo.latest_revision("synthetic_2")
        later = now + timedelta(microseconds=1)
        SqlAlchemyExternalNoteRepository(other).append_revision(replace(
            original, note_revision_id="future", version=4, observed_at=later,
            source_revision_key="future",
        ))
        before = page(now)
        assert page(now) == before
        after = page(later)
        assert after[2] != before[2] and after[0][0][1].note_revision_id == "future"
        assert page(now) == before
        SqlAlchemyExternalNoteRepository(other).append_revision(replace(
            original, note_revision_id="changed", version=5, observed_at=now,
            source_revision_key="5",
        ))
        assert page(now)[2] != before[2]
    finally:
        engine.dispose()
        other.dispose()
