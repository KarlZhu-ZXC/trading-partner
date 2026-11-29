"""Read projection bounds, search parity, and exact full-state Console delivery."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event, update
from sqlalchemy.orm import Session

from application.services.research_state_query_service import ResearchStateQueryService
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.orm import ResearchSubjectRow, ThesisRevisionRow, ThesisRow
from infrastructure.persistence.repositories.thesis import SqlAlchemyThesisRepository
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from interfaces.console import api as console_api

AT = "2026-09-01T00:00:00+00:00"


@pytest.fixture
def library(tmp_path: Path, fixed_clock: Any, id_generator: Any, secret_redactor: Any):
    engine = create_engine(f"sqlite:///{tmp_path / 'library.db'}")
    Base.metadata.create_all(engine)

    def uow() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(engine, fixed_clock, id_generator, secret_redactor)

    service = ResearchStateQueryService(uow, fixed_clock, id_generator, secret_redactor)
    yield engine, service
    engine.dispose()


def seed(engine: Any, count: int) -> None:
    with Session(engine) as session, session.begin():
        for index in range(count):
            subject_id = f"case_synthetic_{index}"
            thesis_id = f"thesis_synthetic_{index}"
            session.add(ResearchSubjectRow(
                subject_id=subject_id, subject_type="theme", title=f"Synthetic {index}",
                summary="Library scope", status="archived" if index == 0 else "active",
                topic_tags_json=("searchable-tag",), created_at=AT, updated_at=AT,
                created_by="user", archived_at=AT if index == 0 else None,
                archived_reason="Synthetic archive" if index == 0 else None,
            ))
            session.add(ThesisRow(
                thesis_id=thesis_id, subject_id=subject_id, title="Archived thesis",
                role="bear", status="archived", current_revision_no=2,
                latest_revision_id=f"rev_synthetic_{index}_2", created_at=AT,
                updated_at=AT, archived_at=AT,
            ))
            for revision_no in (1, 2):
                session.add(ThesisRevisionRow(
                    revision_id=f"rev_synthetic_{index}_{revision_no}",
                    thesis_id=thesis_id, subject_id=subject_id, revision_no=revision_no,
                    supersedes_revision_no=1 if revision_no == 2 else None,
                    statement="Latest searchable judgment" if revision_no == 2 else "Old wording",
                    rationale="Synthetic rationale", confidence_band="high", rating="watch",
                    confirmation_mode="normal", proposed_by="user", confirmed_by="user",
                    proposed_at=AT, confirmed_at=AT, invalidation_check_note="Synthetic check",
                ))


@pytest.mark.parametrize(("count", "selects"), [(0, 1), (1, 2), (100, 2), (201, 4)])
def test_library_pages_all_subjects_and_batches_search_fields(
    library: Any, count: int, selects: int,
) -> None:
    engine, service = library
    seed(engine, count)
    statements: list[str] = []

    def observe(*args: Any) -> None:
        statements.append(args[2])

    event.listen(engine, "before_cursor_execute", observe)
    try:
        result = service.browse_library()
    finally:
        event.remove(engine, "before_cursor_execute", observe)
    assert result.ok and result.data is not None
    assert len(result.data.subjects) == count
    assert sum(sql.lstrip().upper().startswith("SELECT") for sql in statements) == selects
    assert all(
        sql.lstrip().upper().startswith("SELECT") or sql == "PRAGMA foreign_keys=ON"
        for sql in statements
    )
    for item in result.data.subjects:
        assert item.summary.thesis_count == 1
        assert item.summary.available
        for term in (
            item.subject.title, "Library scope", "searchable-tag", "Archived thesis",
            "bear", "archived", "Latest searchable judgment", "watch", "high",
        ):
            assert term in item.summary.search_text
        assert "Old wording" not in item.summary.search_text
        assert "Synthetic rationale" not in item.summary.search_text
        assert set(item.model_dump()) == {"subject", "summary"}
    if count:
        assert any(item.subject.status == "archived" for item in result.data.subjects)


def test_library_does_not_borrow_a_revision_from_another_subject(library: Any) -> None:
    engine, service = library
    seed(engine, 2)
    with engine.begin() as connection:
        connection.execute(update(ThesisRow).where(
            ThesisRow.thesis_id == "thesis_synthetic_0",
        ).values(latest_revision_id="rev_synthetic_1_2"))
    result = service.browse_library()
    assert result.ok and result.data is not None
    broken = next(
        item for item in result.data.subjects if item.subject.subject_id == "case_synthetic_0"
    )
    assert not broken.summary.available
    assert broken.summary.thesis_count == 1
    assert "Latest searchable judgment" not in broken.summary.search_text
    assert "Archived thesis" in broken.summary.search_text


def test_library_preserves_metadata_when_summaries_are_unavailable(
    library: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine, service = library
    seed(engine, 1)

    def fail(*_args: Any) -> None:
        raise RuntimeError("Synthetic summary failure")

    monkeypatch.setattr(SqlAlchemyThesisRepository, "browse_summaries", fail)
    result = service.browse_library()
    assert result.ok and result.data is not None
    item = result.data.subjects[0]
    assert item.subject.title == "Synthetic 0"
    assert not item.summary.available
    assert item.summary.thesis_count is None
    assert "searchable-tag" in item.summary.search_text


@pytest.mark.asyncio
async def test_console_library_reads_no_full_states_and_detail_preserves_exact_result(
    library: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine, service = library
    seed(engine, 2)
    calls: list[tuple[Any, ...]] = []
    full_state = {"ok": True, "data": {
        "pending_candidates": [{"candidate_id": f"candidate_{index}"} for index in range(600)],
    }}

    async def invoke(*args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append((*args[1:], kwargs))
        return full_state

    monkeypatch.setattr(console_api, "_invoke_capability", invoke)
    monkeypatch.setattr(console_api, "_container", lambda _request: SimpleNamespace(
        services=SimpleNamespace(research_state=service),
    ))
    response = await console_api.research(None, scope="library", subject_id=None)
    assert len(response["subjects"]) == 2
    assert calls == []
    detail = await console_api.research(None, scope="subject", subject_id="case_synthetic_1")
    assert detail["subjects"] == [{
        "subject": {"subject_id": "case_synthetic_1"}, "state": full_state,
    }]
    assert calls == [("research_get", {"request": {
        "operation": "state", "case_id": "case_synthetic_1",
        "include_archived_theses": True, "include_watchlist": True,
    }}, {"preserve_full_result": True})]
    with pytest.raises(HTTPException) as missing:
        await console_api.research(None, scope="subject", subject_id=None)
    assert missing.value.status_code == 422
