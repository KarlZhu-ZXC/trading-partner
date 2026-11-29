"""Read archived research through the compact MCP surface on migrated SQLite."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from mcp.types import TextContent
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine

from application.services.research_archive_service import ResearchArchiveService
from bootstrap import build_application
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import (
    AppEnvironment,
    LogLevel,
    ResearchReportType,
    ResearchSubjectStatus,
    ResearchSubjectType,
)
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, ResearchSubject
from infrastructure.config.settings import AppSettings
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.mcp.server import PUBLIC_TOOL_NAMES, create_mcp_server

NOW = datetime(2026, 7, 16, 12, 0, 0, tzinfo=UTC)
A_SHARE = "equity:A_SHARE:600519.SH"


def _enable_fk(engine: Engine) -> None:
    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: object, _record: object) -> None:
        cursor = dbapi_conn.cursor()  # type: ignore[attr-defined]
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


def _seed_report(database_url: str) -> str:
    eng = create_engine(database_url)
    _enable_fk(eng)
    clock = FixedClock(NOW)
    ids = SequentialIdGenerator()
    redactor = DefaultSecretRedactor()

    def factory() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(eng, clock, ids, redactor)

    archive = ResearchArchiveService(factory, clock, ids, redactor)

    subject = ResearchSubject(
        subject_id=ids.new(EntityIdPrefix.SUBJECT),
        subject_type=ResearchSubjectType.COMPANY,
        title="C5 dual-market subject",
        summary="A-share 茅台 + US NVDA research memory seed",
        status=ResearchSubjectStatus.ACTIVE,
        primary_instrument_id=A_SHARE,
        topic_tags=("a_share", "us", "c5"),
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
    report = archive.archive_report(
        subject_id=subject.subject_id,
        report_type=ResearchReportType.DEEP_DIVE,
        title="Dual-market deep dive",
        summary="Combined A-share and US structural view",
        content_markdown="# Dual market\n茅台 channels and NVIDIA compute demand.",
        as_of=NOW,
        created_by="codex",
        research_run_id=None,
        evidence_ids=(),
        thesis_revision_ids=(),
        supersedes_report_id=None,
        model_name=None,
        prompt_version=None,
    )
    assert report.ok and report.data is not None

    eng.dispose()
    return report.data.report_id


@pytest.mark.asyncio
async def test_c5_container_wires_services_and_reads_original_report(
    migrated_sqlite_url: str,
) -> None:
    original_report_id = _seed_report(migrated_sqlite_url)
    settings = AppSettings(
        _env_file=None,  # type: ignore[call-arg]
        app_name="c5-container",
        app_env=AppEnvironment.TEST,
        log_level=LogLevel.INFO,
        database_url=migrated_sqlite_url,
        mcp_server_name="c5-container",
        default_timezone="UTC",
        provider_timeout_seconds=5.0,
    )
    container = build_application(settings)
    try:
        assert container.services.research_archive is not None
        assert container.services.research_search is not None
        assert container.services.research_timeline is not None
        assert container.services.journal is not None
        assert container.services.decisions is not None

        server = create_mcp_server(container)
        tools = getattr(server, "_tool_manager", None)
        assert tools is not None
        listed = tools.list_tools()
        names = {t.name for t in listed}
        assert names == set(PUBLIC_TOOL_NAMES)
        assert "evidence_create" not in names

        for report_id, expected in ((original_report_id, True), (
            "report_00000000-0000-7000-8000-000000000099", False,
        )):
            result = await server.call_tool("capability_read", {
                "tool": "research_get",
                "arguments": {"request": {"operation": "report", "report_id": report_id}},
            })
            content, = result
            assert isinstance(content, TextContent)
            payload = json.loads(content.text)
            assert payload["ok"] is expected
            if expected:
                assert payload["data"]["report_id"] == report_id
                assert payload["data"]["content_markdown"] == (
                    "# Dual market\n茅台 channels and NVIDIA compute demand."
                )
            else:
                assert payload["errors"][0]["code"] == "RESEARCH_MEMORY_NOT_FOUND"

        health = container.services.health.check()
        assert health.ok is True
        assert health.data is not None
        assert "research_search" in health.data.components
        search_comp = health.data.components["research_search"]
        wire = getattr(search_comp.state, "value", search_comp.state)
        assert wire == "ok"
        assert search_comp.check_kind == "live_probe"
    finally:
        await container.aclose()
