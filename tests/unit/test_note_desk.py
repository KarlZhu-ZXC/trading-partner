from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, text
from test_investment_process import decision

from application.services.journal_service import JournalService
from application.services.note_desk_service import NoteDeskService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import JournalEntryType
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind
from domain.external_note.models import (
    AttributedNoteBlock,
    ExternalNoteIdentity,
    ExternalNoteRevision,
)
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.agent.capability_gateway import (
    AgentCapabilityAccessDeniedError,
    AgentCapabilityGateway,
)
from interfaces.console.note_position_api import router as position_router
from interfaces.console.research_links_api import router
from interfaces.mcp.tools.view_review import build_view_review_adapters

NOW = datetime(2026, 10, 10, tzinfo=UTC)
SUFFIX = "00000000-0000-7000-8000-000000000099"
NOTE = f"external_note_{SUFFIX}"
REV = f"external_note_revision_{SUFFIX}"


def revision():
    return ExternalNoteRevision(
        note_revision_id=REV,
        note_id=NOTE,
        version=1,
        content_sha256="a" * 64,
        source_revision_key="synthetic",
        title="Synthetic note",
        summary="Private summary",
        full_body="My uncertain thinking\nQuoted opinion",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="PRIVATE",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=(
            AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", "My uncertain thinking"),
            AttributedNoteBlock(
                1, NoteSpeakerKind.NAMED_PERSON, "Quoted speaker", "Quoted opinion"
            ),
        ),
    )


def setup():
    notes, uow = MagicMock(), MagicMock()
    r = revision()
    identity = ExternalNoteIdentity(
        NOTE, "MOOMOO_NOTE", "synthetic", "Synthetic note", None, NOW, NOW
    )
    notes.revision_by_id.return_value = r
    notes.get.return_value = identity
    notes.latest_for_identities.return_value = ((identity, r),)
    notes.previous_revision.return_value = None
    notes.previous_revisions.side_effect = lambda versions: {
        note_id: notes.previous_revision.return_value for note_id in versions
    }
    notes.visible_revision_ids.return_value = (r.note_revision_id,)
    notes.revision_metadata.return_value = r
    uow.__enter__.return_value = uow
    uow.journal.list_related.return_value = ()
    return notes, uow, NoteDeskService(notes, lambda: uow, FixedClock(NOW), DefaultSecretRedactor())


def test_note_read_does_not_require_model_or_subject_and_keeps_speakers_separate():
    notes, uow, service = setup()
    result = service.inbox()
    assert result["items"][0]["requires_status_update"] is False
    assert "Private summary" not in str(result) and "My uncertain thinking" not in str(result)
    assert service.note(REV)["content"] is None
    with pytest.raises(DataContractError):
        service.note(REV, include_content=True)
    page = service.note(REV, include_content=True, private_content_authorized=True, max_chars=4)
    assert page["content"]["text"] == "My u" and page["content"]["next_text_offset"] == 4
    quote = service.note(REV, include_content=True, private_content_authorized=True, block_index=1)
    assert quote["content"]["speaker_kind"] == "NAMED_PERSON"
    notes.interpretation_for_revision.assert_not_called()
    uow.subjects.get.assert_not_called()
    uow.commit.assert_not_called()


def test_summary_only_and_bounded_histories_never_claim_complete_content():
    from dataclasses import replace

    notes, _, service = setup()
    notes.revision_by_id.return_value = replace(
        revision(), coverage=NoteCoverage.SUMMARY_ONLY, full_body=None, blocks=()
    )
    result = service.note(REV, include_content=True, private_content_authorized=True)
    assert result["content"]["text"] == "Private summary"
    assert result["content"]["content_basis"] == "CACHED_LIST_TEXT"
    assert result["content"]["speaker_kind"] == "UNATTRIBUTED"
    assert result["coverage"] == "SUMMARY_ONLY"
    assert service.note(REV)["content"] is None
    assert result["recording_hint"] is None
    identity, _ = notes.latest_for_identities.return_value[0]
    notes.latest_for_identities.return_value += ((identity, None),) * 499
    inbox = service.inbox()
    assert inbox["coverage"] == "PARTIAL" and inbox["has_more"]
    assert inbox["returned_count"] == 1


def test_discussion_is_linked_to_exact_note_without_creating_research_state(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    notes.append_identity(
        ExternalNoteIdentity(NOTE, "MOOMOO_NOTE", "synthetic", "Synthetic", None, NOW, NOW)
    )
    notes.append_revision(revision())
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    service = JournalService(factory, clock, ids, redactor, external_notes=notes)
    args = dict(
        subject_id=None,
        entry_type=JournalEntryType.NOTE,
        title="Explicit conversation result",
        body_markdown="Retain this uncertainty; no formal plan yet.",
        authored_by="codex",
        confirmed_by="user",
        instrument_ids=(),
        topic_tags=(),
        related_entity_type="external_note_revision",
        related_entity_id=REV,
        supersedes_journal_id=None,
        idempotency_key="note-discussion-synthetic",
    )
    first = service.append(**args)
    assert first.ok, first.errors
    assert service.append(**args).data.journal_id == first.data.journal_id
    assert not service.append(**{**args, "body_markdown": "Different"}).ok
    desk = NoteDeskService(notes, factory, clock, redactor)
    assert desk.inbox()["items"][0]["discussion"]["journal_id"] == first.data.journal_id
    assert desk.note(REV)["discussion_history"][0]["body_preview"] is None
    restored = desk.note(
        REV,
        journal_id=first.data.journal_id,
        include_content=True,
        private_content_authorized=True,
        max_chars=4,
    )
    assert restored["discussion_content"]["text"] == "Reta"
    assert restored["discussion_content"]["next_text_offset"] == 4
    assert restored["discussion_content"]["authored_by"] == "codex"
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM investment_cases")) == 0
        assert connection.scalar(text("SELECT count(*) FROM decision_records")) == 0
    engine.dispose()


@pytest.mark.asyncio
async def test_saved_conclusions_filter_exact_revision_and_cutoff_before_the_limit(
    migrated_sqlite_url,
):
    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    notes.append_identity(
        ExternalNoteIdentity(NOTE, "MOOMOO_NOTE", "synthetic", "Synthetic", None, NOW, NOW)
    )
    notes.append_revision(revision())
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()
    cutoff = NOW + timedelta(seconds=1)
    original = decision(external_note_revision_id=REV, decided_at=cutoff, recorded_at=cutoff)
    decisions = {original.decision_id: original}

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    @contextmanager
    def read_uow():
        with factory() as uow:
            yield SimpleNamespace(journal=uow.journal, decisions=decisions)

    service = JournalService(factory, clock, ids, redactor, external_notes=notes)

    def save(index, *, tags=("personal_conclusion_v1",)):
        result = service.append(
            subject_id=None, entry_type=JournalEntryType.NOTE,
            title=f"Synthetic {index}", body_markdown=(
                f"Position scenario {index}\n\n"
                "A3 顺序分阶段仓位假设（个人可编辑记录，未执行）\n"
                f"笔记版本：{REV}；标的：equity:US:AAPL\n"
                "原始账户：schwab / 环境：real / synthetic / USD\n"
                f"原始快照：snapshot-{index}；截至：{NOW.isoformat()}；"
                f"读取时间：{NOW.isoformat()}；持仓覆盖：COMPLETE"
            ),
            authored_by="user", confirmed_by="user", instrument_ids=(), topic_tags=tags,
            related_entity_type="external_note_revision", related_entity_id=REV,
            supersedes_journal_id=None, idempotency_key=f"conclusion-cutoff-{index}",
        )
        assert result.ok, result.errors
        return result.data.journal_id

    clock.set(cutoff)
    early = save(0)
    discussion = save(1, tags=())
    clock.set(cutoff + timedelta(microseconds=1))
    later = [save(index) for index in range(2, 14)]
    desk = NoteDeskService(notes, read_uow, clock, redactor)

    def read(decision_id, journal_id=None, authorize=False):
        return desk.saved_conclusions(
            REV, decision_id=decision_id, journal_id=journal_id,
            private_content_authorized=authorize, text_offset=0,
        )

    current = read(None)
    assert current["discussion_coverage"] == "PARTIAL"
    assert {row["journal_id"] for row in current["discussion_history"]}.issubset(later)
    historical = read(original.decision_id)
    assert historical["discussion_coverage"] == "COMPLETE"
    assert historical["cutoff"] == cutoff
    assert [row["journal_id"] for row in historical["discussion_history"]] == [early]
    assert historical["discussion_history"][0]["body_preview"] is None
    def historical_passage(authorize=True):
        return desk.note(REV, include_content=True, private_content_authorized=authorize,
                         cutoff_decision_id=original.decision_id)

    passage = historical_passage()
    assert passage["cutoff"] == cutoff and passage["cutoff_decision_id"] == original.decision_id
    assert passage["content"]["text"] == desk.note(
        REV, include_content=True, private_content_authorized=True,
    )["content"]["text"]
    assert "portfolio_context" not in passage and "discussion_history" not in passage
    with pytest.raises(DataContractError):
        historical_passage(False)
    app = FastAPI()
    app.include_router(router)
    app.include_router(position_router)
    position = MagicMock()
    position.saved_source.return_value = {"snapshot_id": "snapshot-0"}
    app.state.container = SimpleNamespace(services=SimpleNamespace(
        note_desk=desk, note_position_preview=position,
    ))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        params = {"cutoff_decision_id": original.decision_id, "include_content": "true"}
        response = await client.get(f"/api/note-desk/{REV}", params=params)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["content"]["text"] == passage["content"]["text"]
        response = await client.get(f"/api/note-desk/{REV}", params={
            **params, "include_content": "false",
        })
        assert response.status_code == 422
        snapshot_params = {
            "cutoff_decision_id": original.decision_id, "journal_id": early,
            "snapshot_id": "snapshot-0",
        }
        path = f"/api/note-desk/{REV}/conclusion-snapshot"
        response = await client.get(path, params=snapshot_params)
        assert response.status_code == 200
        assert response.json()["data"]["account"]["snapshot_id"] == "snapshot-0"
        assert "Position scenario 0" not in response.text
        position.saved_source.assert_called_once()
        assert (await client.get(path, params={
            **snapshot_params, "journal_id": later[0], "snapshot_id": "snapshot-2",
        })).status_code == 409
        position.saved_source.assert_called_once()
    assert read(original.decision_id, early, True)["discussion_content"]["text"].startswith(
        "Position scenario 0\n"
    )
    for rejected in (later[0], discussion):
        with pytest.raises(DataContractError):
            read(original.decision_id, rejected, True)
    with pytest.raises(DataContractError):
        read(original.decision_id, early)
    decisions[original.decision_id] = decision(decided_at=cutoff, recorded_at=cutoff)
    with pytest.raises(DataContractError):
        read(original.decision_id)
    with pytest.raises(DataContractError):
        historical_passage()
    engine.dispose()


@pytest.mark.asyncio
async def test_notes_sync_is_isolated_from_models_and_broker_refresh():
    container = MagicMock()
    container.context.clock = FixedClock(NOW)
    container.context.id_generator = SequentialIdGenerator()
    from dataclasses import dataclass

    @dataclass
    class Receipt:
        status: str = "SUCCEEDED"

    container.services.external_notes.sync = AsyncMock(return_value=Receipt())
    result = await build_view_review_adapters(container).notes_sync()
    assert result["ok"]
    container.services.external_notes.sync.assert_awaited_once_with(
        analyze=False, source_code="MOOMOO_NOTE"
    )
    container.services.accounts.refresh.assert_not_called()


@pytest.mark.asyncio
async def test_built_in_agent_cannot_bypass_private_text_authorization():
    gateway = object.__new__(AgentCapabilityGateway)
    with pytest.raises(AgentCapabilityAccessDeniedError):
        await gateway.read(
            "view_get",
            "note",
            {"request": {"include_content": True, "private_content_authorized": True}},
        )


def test_owner_change_detection_ignores_quoted_changes_and_redacts_before_paging():
    from dataclasses import replace

    notes, _, service = setup()
    old = revision()
    changed_quote = replace(
        old,
        version=2,
        blocks=(
            old.blocks[0],
            AttributedNoteBlock(
                1, NoteSpeakerKind.NAMED_PERSON, "Quoted speaker", "Different quote"
            ),
        ),
    )
    notes.previous_revision.return_value = old
    notes.latest_for_identities.return_value = ((notes.get.return_value, changed_quote),)
    assert service.inbox()["items"][0]["change"] == "USER_TEXT_UNCHANGED"
    changed_owner = replace(
        changed_quote,
        blocks=(AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", "api_key=fixture"),),
    )
    notes.revision_by_id.return_value = changed_owner
    notes.latest_for_identities.return_value = ((notes.get.return_value, changed_owner),)
    assert service.inbox()["items"][0]["change"] == "USER_TEXT_CHANGED"
    page = service.note(REV, include_content=True, private_content_authorized=True)
    assert "fixture" not in page["content"]["text"]
    assert page["content"]["content_redacted"]
    notes.previous_revision.side_effect = RuntimeError("private provider detail")
    notes.previous_revisions.side_effect = RuntimeError("private provider detail")
    assert service.inbox()["items"][0]["change"] == "PREVIOUS_CONTENT_UNAVAILABLE"


@pytest.mark.parametrize("max_bytes", [15360, 1500])
def test_mcp_note_pages_survive_compaction_without_losing_cursor_text(max_bytes):
    from dataclasses import replace

    from interfaces.shared.result_compaction import compact_tool_result, encode_result

    notes, _, service = setup()
    body = "观察" * 3000
    notes.revision_by_id.return_value = replace(
        revision(), blocks=(AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", body),)
    )
    container = MagicMock()
    container.context.clock = FixedClock(NOW)
    container.context.id_generator = SequentialIdGenerator()
    container.services.note_desk = service
    adapter = build_view_review_adapters(container)
    chunks = []
    offset = 0
    while True:
        result = adapter.note_read(
            REV, include_content=True, private_content_authorized=True, text_offset=offset
        )
        compact = compact_tool_result(
            result, capability="view_get", operation="note", max_bytes=max_bytes
        )
        assert len(encode_result(compact)) <= max_bytes
        content = compact["data"]["content"]
        chunks.append(content["text"])
        if content["next_text_offset"] is None:
            break
        offset = content["next_text_offset"]
    assert "".join(chunks) == body


def test_current_view_reports_absence_without_a_tool_failure():
    subject_id = "case_00000000-0000-7000-8000-000000000001"
    container = MagicMock()
    container.context.clock = FixedClock(NOW)
    container.context.id_generator = SequentialIdGenerator()
    container.services.view_reviews.current.return_value = None
    result = build_view_review_adapters(container).current_view_get(subject_id)
    assert result["ok"] and result["errors"] == []
    assert result["data"] == {"subject_id": subject_id, "status": "NO_CONFIRMED_VIEW"}
    view = {"subject_id": subject_id, "decision": {"decision_id": "decision_synthetic"}}
    container.services.view_reviews.current.return_value = view
    assert build_view_review_adapters(container).current_view_get(subject_id)["data"] == view


def test_discussion_read_failure_does_not_block_note_or_claim_no_prior_discussion():
    _, uow, service = setup()
    uow.journal.list_related.side_effect = RuntimeError("private database details")
    assert service.inbox()["discussion_coverage"] == "UNAVAILABLE"
    data = service.note(REV, include_content=True, private_content_authorized=True)
    assert data["content"]["text"] == "My uncertain thinking"
    assert data["discussion_coverage"] == "UNAVAILABLE"
    assert "private database" not in str(data)


@pytest.mark.parametrize("mismatch", ["note", "coverage", "source_time", "journal_time", "type"])
def test_saved_discussion_must_belong_to_same_visible_full_note(mismatch):
    from dataclasses import replace
    from datetime import timedelta
    from types import SimpleNamespace

    notes, uow, service = setup()
    linked_id = "external_note_revision_00000000-0000-7000-8000-000000000098"
    linked = replace(revision(), note_revision_id=linked_id)
    if mismatch == "note":
        linked = replace(linked, note_id="external_note_other")
    elif mismatch == "coverage":
        linked = replace(linked, coverage=NoteCoverage.SUMMARY_ONLY, full_body=None, blocks=())
    elif mismatch == "source_time":
        linked = replace(linked, observed_at=NOW + timedelta(days=1))
    notes.revision_metadata.return_value = linked
    notes.revision_by_id.side_effect = lambda key: revision() if key == REV else linked
    uow.journal.get.return_value = SimpleNamespace(
        related_entity_type="decision" if mismatch == "type" else "external_note_revision",
        related_entity_id=linked_id,
        created_at=NOW + timedelta(days=1) if mismatch == "journal_time" else NOW,
        body_markdown="Must never display this mismatched discussion",
    )
    with pytest.raises(DataContractError, match="Discussion does not belong"):
        service.note(
            REV,
            journal_id="journal_synthetic",
            include_content=True,
            private_content_authorized=True,
        )
    uow.commit.assert_not_called()


@pytest.mark.parametrize("authored_by", ["user", "agent", "codex"])
def test_saved_discussion_pages_redact_before_slicing_and_keep_original_revision(authored_by):
    from dataclasses import replace
    from types import SimpleNamespace

    notes, uow, service = setup()
    linked_id = "external_note_revision_00000000-0000-7000-8000-000000000098"
    linked = replace(revision(), note_revision_id=linked_id)
    notes.revision_metadata.return_value = linked
    notes.revision_by_id.side_effect = lambda key: revision() if key == REV else linked
    uow.journal.get.return_value = SimpleNamespace(
        related_entity_type="external_note_revision",
        related_entity_id=linked_id,
        created_at=NOW,
        body_markdown="Saved source https://synthetic.invalid/private End",
        journal_id="journal_synthetic",
        title="Saved discussion",
        confirmed_by="user",
        authored_by=authored_by,
        topic_tags=(),
        supersedes_journal_id=None,
    )
    with pytest.raises(DataContractError, match="Explicit owner authorization"):
        service.note(REV, journal_id="journal_synthetic", include_content=True)
    uow.journal.get.assert_not_called()
    metadata = service.note(REV, journal_id="journal_synthetic")
    assert metadata["discussion_content"] is None
    uow.journal.list_related.return_value = (uow.journal.get.return_value,)
    chunks, offset = [], 0
    while True:
        result = service.note(
            REV,
            journal_id="journal_synthetic",
            include_content=True,
            private_content_authorized=True,
            text_offset=offset,
            max_chars=7,
        )
        page = result["discussion_content"]
        assert result["content"] is None
        assert result["discussion_history"][0]["body_preview"] is None
        assert page["journal_id"] == "journal_synthetic"
        assert page["note_revision_id"] == linked_id
        assert page["authored_by"] == authored_by
        assert page["text_offset"] == offset
        chunks.append(page["text"])
        if page["next_text_offset"] is None:
            break
        offset = page["next_text_offset"]
    assert "".join(chunks) == "Saved source [REDACTED_URL] End"
    uow.commit.assert_not_called()


def test_note_reads_can_skip_history_and_history_reads_can_skip_portfolio():
    notes, uow, service = setup()
    context = MagicMock()
    service._portfolio_context = context
    context.get.return_value = {"items": [], "status": "AVAILABLE", "next_cursor": "next"}
    baseline = service.note(REV, include_discussions=False, context_cursor="first")
    projection = service.account_context(REV, cursor="first")
    assert projection == {key: baseline[key] for key in (
        "note_revision_id", "instrument_id", "portfolio_context",
    )}
    service.note(
        REV, include_content=True, private_content_authorized=True, include_discussions=False
    )
    notes.visible_revision_ids.assert_not_called()
    uow.journal.list_related.assert_not_called()
    assert context.get.call_count == 2
    assert [call.kwargs for call in context.get.call_args_list] == [
        {"now": NOW, "cursor": "first"}, {"now": NOW, "cursor": "first"},
    ]
    context.reset_mock()
    result = service.note(REV, include_discussions=True, include_portfolio=False)
    assert result["discussion_history"] == []
    assert "portfolio_context" not in result
    context.get.assert_not_called()
    notes.visible_revision_ids.assert_called_once()
