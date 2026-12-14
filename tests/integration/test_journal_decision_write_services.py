"""Phase 1C C4b2 integration: JournalService + DecisionRecordService end-to-end."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine, event, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from application.dto.playbook import PlaybookSaveInput
from application.dto.tool_envelope import DUPLICATE_IDEMPOTENCY_KEY
from application.services.decision_record_service import DecisionRecordService
from application.services.evidence_service import EvidenceService
from application.services.journal_service import JournalService
from application.services.research_archive_service import ResearchArchiveService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import (
    ConfirmationMode,
    DecisionType,
    EvidenceOrigin,
    EvidenceQuality,
    EvidenceType,
    JournalEntryType,
    ReliabilityLevel,
    ResearchEventType,
    ResearchReportType,
    ResearchSubjectStatus,
    ResearchSubjectType,
)
from domain.common.errors import DataContractError
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, ResearchSubject
from infrastructure.persistence.orm import (
    DecisionRecordRow,
    JournalEntryRow,
    SystemAuditLogRow,
)
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.playbook_api import router as playbook_router

NOW = datetime(2026, 7, 16, 12, 0, 0, tzinfo=UTC)
EARLIER = NOW - timedelta(hours=2)
A_SHARE = "equity:A_SHARE:600519.SH"
US = "equity:US:NVDA"


def _playbook_request(number: int = 1, **changes) -> PlaybookSaveInput:
    return PlaybookSaveInput.model_validate({
        "title": "Synthetic reusable process",
        "applicability": "Review a dated company release before choosing an action.",
        "rules": [
            "Read the original release.", "Write the condition that would invalidate the view.",
        ],
        "confirmed": True, "authorization_note": "Reviewed this exact synthetic rule version.",
        "idempotency_key": f"console-playbook-00000000-0000-4000-8000-{number:012d}",
    } | changes)


def _playbook_decision(subject_id, clock, version, **changes):
    return {
        "subject_id": subject_id, "decision_type": DecisionType.NO_ACTION,
        "title": "Synthetic process review",
        "rationale": "The owner reviewed the exact saved rules.",
        "decided_at": clock.now(), "decided_by": "user",
        "confirmation_mode": ConfirmationMode.NORMAL,
        "primary_instrument_id": US,
        "thesis_revision_ids": (), "evidence_ids": (), "report_ids": (),
        "supersedes_decision_id": None, "position_context_snapshot_id": None,
        "strategy_code": version.snapshot.method_code, "strategy_version": version.version_id,
        "idempotency_key": "synthetic-playbook-decision-" + subject_id,
    } | changes


def _enable_fk(engine: Engine) -> None:
    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: object, _record: object) -> None:
        cursor = dbapi_conn.cursor()  # type: ignore[attr-defined]
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


@pytest.fixture
def harness(migrated_sqlite_url: str):  # type: ignore[no-untyped-def]
    eng = create_engine(migrated_sqlite_url)
    _enable_fk(eng)
    clock = FixedClock(NOW)
    ids = SequentialIdGenerator()
    redactor = DefaultSecretRedactor()

    def factory() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(eng, clock, ids, redactor)

    yield (
        JournalService(factory, clock, ids, redactor),
        DecisionRecordService(factory, clock, ids, redactor),
        EvidenceService(factory, clock, ids, redactor),
        ResearchArchiveService(factory, clock, ids, redactor),
        factory,
        clock,
        ids,
        eng,
    )
    eng.dispose()


def _seed_case(factory, ids, clock) -> str:  # type: ignore[no-untyped-def]
    subject = ResearchSubject(
        subject_id=ids.new(EntityIdPrefix.SUBJECT),
        subject_type=ResearchSubjectType.COMPANY,
        title="Integration case",
        summary="C4b2 flow",
        status=ResearchSubjectStatus.ACTIVE,
        primary_instrument_id=US,
        topic_tags=("integration",),
        created_at=clock.now(),
        updated_at=clock.now(),
        created_by="user",
        archived_at=None,
        archived_reason=None,
        linked_subject_ids=(),
        evidence_ids=(),
        report_ids=(),
        event_ids=(),
        decision_ids=(),
        schema_version=RESEARCH_SCHEMA_VERSION,
    )
    with factory() as uow:
        uow.subjects.add(subject)
        uow.commit()
    return subject.subject_id


def test_full_journal_decision_pipeline(harness) -> None:  # type: ignore[no-untyped-def]
    journal, decision, evidence, archive, factory, clock, ids, eng = harness
    subject_id = _seed_case(factory, ids, clock)

    ev = evidence.record_evidence(
        evidence_type=EvidenceType.A_SHARE_ANNOUNCEMENT,
        origin=EvidenceOrigin.EXTERNAL_FACT,
        title="茅台公告",
        summary="业绩",
        content_text="详情",
        structured_data_json=None,
        source_name="eastmoney",
        source_vendor="eastmoney",
        source_record_id="x1",
        source_url=None,
        published_at=EARLIER,
        effective_from=None,
        effective_to=None,
        instrument_ids=(A_SHARE, US),
        topic_tags=("a股",),
        quality=EvidenceQuality.PRIMARY,
        reliability=ReliabilityLevel.HIGH,
        confidence=Decimal("0.8"),
        supersedes_evidence_id=None,
        recorded_by="provider:eastmoney",
        subject_ids=(subject_id,),
        observed_at=EARLIER,
    )
    assert ev.ok and ev.data

    rep = archive.archive_report(
        subject_id=subject_id,
        report_type=ResearchReportType.AD_HOC,
        title="报告",
        summary="总结",
        content_markdown="正文",
        as_of=EARLIER,
        created_by="codex",
        research_run_id=None,
        evidence_ids=(ev.data.evidence_id,),
        thesis_revision_ids=(),
        supersedes_report_id=None,
        model_name=None,
        prompt_version=None,
    )
    assert rep.ok and rep.data

    event = archive.record_event(
        subject_id=subject_id,
        event_type=ResearchEventType.COMPANY,
        title="事件",
        summary="发生",
        occurred_at=EARLIER,
        published_at=None,
        instrument_ids=(A_SHARE,),
        evidence_ids=(ev.data.evidence_id,),
        report_ids=(rep.data.report_id,),
        related_entity_type=None,
        related_entity_id=None,
        source_name="news",
        recorded_by="user",
    )
    assert event.ok and event.data

    j_note = journal.append(
        subject_id=subject_id,
        entry_type=JournalEntryType.NOTE,
        title="研究备注 uniquejournalphrase",
        body_markdown="与证据相关 uniquejournalphrase",
        authored_by="codex",
        confirmed_by="user",
        instrument_ids=(A_SHARE, US),
        topic_tags=("复盘",),
        related_entity_type="event",
        related_entity_id=event.data.event_id,
        supersedes_journal_id=None,
        idempotency_key="  J-INT-1  ",
    )
    assert j_note.ok and j_note.data is not None
    assert j_note.data.related_entity_type == "event"

    dec = decision.append(
        subject_id=subject_id,
        decision_type=DecisionType.HOLD,
        title="维持观察",
        rationale="证据与报告支持 HOLD 意图，不产生订单",
        decided_at=EARLIER,
        decided_by="external_agent",
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        primary_instrument_id=A_SHARE,
        thesis_revision_ids=(),
        evidence_ids=(ev.data.evidence_id,),
        report_ids=(rep.data.report_id,),
        supersedes_decision_id=None,
        position_context_snapshot_id=None,
        idempotency_key="  D-INT-1  ",
    )
    assert dec.ok and dec.data is not None
    assert dec.data.execution_effect is False
    assert dec.data.primary_instrument_id == A_SHARE

    with factory() as uow:
        subject = uow.subjects.get(subject_id)
        assert dec.data.decision_id in subject.decision_ids
        assert subject.updated_at == dec.data.recorded_at

    # Idempotent retries after clock advance
    clock.advance(100)
    j_dup = journal.append(
        subject_id=subject_id,
        entry_type=JournalEntryType.NOTE,
        title="研究备注 uniquejournalphrase",
        body_markdown="与证据相关 uniquejournalphrase",
        authored_by="codex",
        confirmed_by="user",
        instrument_ids=(A_SHARE, US),
        topic_tags=("复盘",),
        related_entity_type="event",
        related_entity_id=event.data.event_id,
        supersedes_journal_id=None,
        idempotency_key="  J-INT-1  ",
    )
    assert j_dup.ok and j_dup.degraded
    assert DUPLICATE_IDEMPOTENCY_KEY in j_dup.warnings
    assert j_dup.data is not None
    assert j_dup.data.journal_id == j_note.data.journal_id
    assert j_dup.data.created_at == j_note.data.created_at

    d_dup = decision.append(
        subject_id=subject_id,
        decision_type=DecisionType.HOLD,
        title="维持观察",
        rationale="证据与报告支持 HOLD 意图，不产生订单",
        decided_at=EARLIER,
        decided_by="external_agent",
        confirmation_mode=ConfirmationMode.STRICT_REVIEW,
        primary_instrument_id=A_SHARE,
        thesis_revision_ids=(),
        evidence_ids=(ev.data.evidence_id,),
        report_ids=(rep.data.report_id,),
        supersedes_decision_id=None,
        position_context_snapshot_id=None,
        idempotency_key="  D-INT-1  ",
    )
    assert d_dup.ok and d_dup.degraded
    assert d_dup.data is not None
    assert d_dup.data.decision_id == dec.data.decision_id

    # Journal search via structured type filter + text
    page = journal.search(
        text="uniquejournalphrase",
        subject_id=subject_id,
        instrument_id=None,
        entry_types=(JournalEntryType.NOTE,),
        as_of=None,
        limit=10,
        offset=0,
    )
    assert page.ok and page.data is not None
    assert page.data.total >= 1
    assert any(i.journal_id == j_note.data.journal_id for i in page.data.items)

    with Session(eng) as session:
        assert len(session.scalars(select(JournalEntryRow)).all()) == 1
        assert len(session.scalars(select(DecisionRecordRow)).all()) == 1
        audits = session.scalars(select(SystemAuditLogRow)).all()
        joined = "\n".join(a.payload_json for a in audits)
        assert "不产生订单" not in joined  # rationale not audited
        assert "与证据相关" not in joined  # journal body not audited
        j_audits = [a for a in audits if a.event_type == "phase1c.journal.appended"]
        d_audits = [a for a in audits if a.event_type == "phase1c.decision.recorded"]
        assert len(j_audits) == 1
        assert len(d_audits) == 1
        assert json.loads(j_audits[0].payload_json)["idempotency_key"] == "j-int-1"
        assert json.loads(d_audits[0].payload_json)["idempotency_key"] == "d-int-1"


def test_global_journal_and_supersede_chain(harness) -> None:  # type: ignore[no-untyped-def]
    journal, _decision, _ev, _ar, factory, clock, ids, _eng = harness
    g1 = journal.append(
        subject_id=None,
        entry_type=JournalEntryType.REFLECTION,
        title="global one",
        body_markdown="global body one",
        authored_by="user",
        confirmed_by="user",
        instrument_ids=(),
        topic_tags=(),
        related_entity_type=None,
        related_entity_id=None,
        supersedes_journal_id=None,
        idempotency_key="g1",
    )
    assert g1.ok and g1.data
    clock.advance(5)
    g2 = journal.append(
        subject_id=None,
        entry_type=JournalEntryType.REFLECTION,
        title="global two",
        body_markdown="global body two",
        authored_by="user",
        confirmed_by="user",
        instrument_ids=(),
        topic_tags=(),
        related_entity_type="journal",
        related_entity_id=g1.data.journal_id,
        supersedes_journal_id=g1.data.journal_id,
        idempotency_key="g2",
    )
    assert g2.ok and g2.data is not None
    assert g2.data.supersedes_journal_id == g1.data.journal_id

    page = journal.search(
        text="global body",
        subject_id=None,
        instrument_id=None,
        entry_types=(JournalEntryType.REFLECTION,),
        as_of=None,
        limit=10,
        offset=0,
    )
    assert page.ok and page.data is not None
    # default include_superseded=False → only successor visible
    assert page.data.total == 1
    assert page.data.items[0].journal_id == g2.data.journal_id


@pytest.mark.asyncio
async def test_playbook_versions_reuse_journal_and_pin_cross_subject_decisions(harness):
    journal, decisions, _, _, factory, clock, ids, engine = harness
    first_subject = _seed_case(factory, ids, clock)
    other_subject = _seed_case(factory, ids, clock)
    request = _playbook_request()
    original = journal.save_playbook(request)
    assert journal.save_playbook(request) == original
    assert journal.playbook_receipt(request.idempotency_key) == original
    assert journal.playbook_versions()["items"][0]["version_id"] == original.version_id
    for subject_id in (first_subject, other_subject):
        result = decisions.append(**_playbook_decision(subject_id, clock, original))
        assert result.ok and result.data.strategy_version == original.version_id
    clock.advance(60)
    revised = journal.save_playbook(_playbook_request(
        2, supersedes_version_id=original.version_id,
        rules=["Inspect the dated original and its counterevidence."],
    ))
    assert revised.snapshot.method_code == original.snapshot.method_code
    assert revised.supersedes_version_id == original.version_id
    next_decision = decisions.append(**_playbook_decision(
        first_subject, clock, revised, idempotency_key="synthetic-revised-playbook-decision",
        rationale="Applied the revised rule after reviewing contrary evidence.",
    ))
    assert next_decision.ok and next_decision.data.strategy_version == revised.version_id
    original_uses = journal.playbook_uses(original.version_id, clock.now())
    assert original_uses["count"] == 2
    assert all("rationale" not in x for x in original_uses["recent"])
    assert journal.playbook_uses(revised.version_id, clock.now())["count"] == 1
    with factory() as uow:
        assert uow.decisions.get(result.data.decision_id).strategy_version == original.version_id
        pinned_revised = uow.decisions.get(next_decision.data.decision_id)
        assert journal.playbook_version(pinned_revised.strategy_version, clock.now()) == revised
        assert pinned_revised.rationale == next_decision.data.rationale
    assert journal.playbook_version(original.version_id, NOW) == original
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(journal=journal))
    app.include_router(playbook_router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test",
    ) as client:
        response = await client.post("/api/playbook/versions", json=request.model_dump(mode="json"))
        assert response.status_code == 200 and response.json()["data"]["version_id"]
        assert response.json()["request_id"] == request.idempotency_key
        response = await client.get("/api/playbook/receipts/" + request.idempotency_key)
        assert response.json() == {
            "request_id": request.idempotency_key, "data": original.model_dump(mode="json"),
        }
        response = await client.get("/api/playbook/versions")
        assert response.json()["data"]["items"]
        pinned = await client.get("/api/playbook/versions", params={"cutoff": NOW.isoformat()})
        assert pinned.headers["cache-control"] == "no-store"
        assert [item["version_id"] for item in pinned.json()["data"]["items"]] == [
            original.version_id
        ]
        page = await client.get(
            "/api/playbook/versions",
            params={"cutoff": pinned.json()["data"]["as_of"], "offset": 1},
        )
        assert page.json()["data"]["items"] == []
        assert (await client.get("/api/playbook/versions", params={"offset": 1})).json()["data"][
            "items"
        ][0]["version_id"] == original.version_id
        response = await client.get(
            "/api/playbook/versions/" + original.version_id, params={"cutoff": NOW.isoformat()},
        )
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
    with factory() as uow:
        assert uow.decisions.get(result.data.decision_id).strategy_version == original.version_id
    with pytest.raises(DataContractError):
        journal.save_playbook(_playbook_request(2, title="A conflicting request"))
    with Session(engine) as session:
        assert len(session.scalars(select(JournalEntryRow)).all()) == 2
        assert len(session.scalars(select(DecisionRecordRow)).all()) == 3


def test_playbook_full_page_requires_another_version_visible_at_its_cutoff(harness):
    journal, _, _, _, _, clock, _, _ = harness
    versions = [journal.save_playbook(_playbook_request(number)) for number in range(1, 101)]
    first = journal.playbook_versions()
    assert len(first["items"]) == 100 and not first["has_more"]

    cutoff = clock.now()
    clock.advance(1)
    journal.save_playbook(_playbook_request(101, supersedes_version_id=versions[0].version_id))
    assert journal.playbook_versions(cutoff=cutoff) == first
    assert journal.playbook_versions()["has_more"]
    second = journal.playbook_versions(offset=100)
    assert [item["version_id"] for item in second["items"]] == [versions[0].version_id]
    assert not second["has_more"]


@pytest.mark.parametrize("invalid", [
    "missing_version", "wrong_method", "wrong_instrument", "future_version", "retired",
])
def test_playbook_decision_rejects_unavailable_or_mismatched_exact_versions(harness, invalid):
    journal, decisions, _, _, factory, clock, ids, engine = harness
    subject_id = _seed_case(factory, ids, clock)
    version = journal.save_playbook(_playbook_request(
        status="RETIRED" if invalid == "retired" else "ACTIVE", instrument_ids=[US],
    ))
    changes = {
        "missing_version": {"strategy_version": None},
        "wrong_method": {"strategy_code": "playbook:" + "f" * 64},
        "wrong_instrument": {"primary_instrument_id": A_SHARE},
        "future_version": {"decided_at": EARLIER},
        "retired": {},
    }[invalid]
    assert not decisions.append(**_playbook_decision(subject_id, clock, version, **changes)).ok
    with Session(engine) as session:
        assert not session.scalars(select(DecisionRecordRow)).first()
