"""Private synthetic workspace across immutable note, trade, plan and decision identities."""

from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import holding, snapshot
from sqlalchemy.orm import Session
from test_activity_evolution import reason, reason_reader
from test_activity_review import BUY, NOW, fill, review
from test_research_changes import revision

from application.services.workspace_service import WorkspaceService
from domain.common.errors import DataContractError
from domain.external_note.models import ExternalNoteIdentity
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
from infrastructure.persistence.orm import (
    DecisionRecordRow,
    ResearchSubjectRow,
    ThesisRow,
    TradePlanIdentityRow,
    TradePlanVersionRow,
)
from infrastructure.persistence.workspace_search import SqlAlchemyWorkspaceSearch
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.workspace_api import router


def workspace(reader, engine):
    return WorkspaceService(
        SqlAlchemyWorkspaceSearch(engine), reader._snapshots, reader._clock,
        DefaultSecretRedactor(),
    )


def test_all_record_kinds_exact_scope_missing_values_and_stable_paging():
    reader, engine = review((
        *(fill(BUY, i, f"id-{i}", price=None) for i in range(10)),
        fill(BUY, 3, "id-3", account_ref="another"),
    ))
    service = workspace(reader, engine)
    try:
        notes = SqlAlchemyExternalNoteRepository(engine)
        notes.append_identity(ExternalNoteIdentity(
            "n1", "MOOMOO_NOTE", "e1", "Synthetic", BUY.instrument_id,
            NOW - timedelta(days=4), NOW,
        ))
        notes.append_revision(revision(1, full_body="特征_% 私人合成内容", observed_at=NOW))
        notes.append_revision(revision(2, source_timestamp=NOW + timedelta(microseconds=1)))
        notes.append_revision(revision(3, related_provider_codes=("US.UNRELATED",)))
        reader._snapshots.append_account(snapshot(
            account_ref=BUY.account_ref, provider=BUY.provider, account_as_of=NOW, fetched_at=NOW,
            positions=(replace(holding(), instrument_id=BUY.instrument_id, average_cost=None),),
        ))
        result = service.read(instrument_id=BUY.instrument_id)
        assert result["unavailable"] == []
        record, = result["holdings"]
        assert record["average_cost"] is None and record["weight_pct"] == "10"
        groups = result["groups"]
        assert groups["subject"]["items"] == []
        assert [n.ref for n in groups["note"]["items"]] == ["r1"]
        assert "私人合成内容" not in str(result)
        assert service.read(query="特征_%")["groups"]["note"]["items"][0].ref == "r1"
        assert not service.read(query="特征__")["groups"]["note"]["items"]
        chart = service.read(instrument_id=BUY.instrument_id, chart_through=BUY.occurred_at)
        assert set(chart["groups"]) == {"trade", "note", "decision"}
        assert len(chart["groups"]["trade"]["items"]) == 1 and not chart["holdings"]
        assert not chart["groups"]["note"]["items"]
        with pytest.raises(DataContractError):
            service.read(query="id", chart_through=NOW)
        trades = groups["trade"]
        parts = dict(
            instrument_id=BUY.instrument_id, kind="trade", offset=8, boundary=trades["next"],
        )
        last = service.read(**parts)["groups"]["trade"]
        items = trades["items"] + last["items"]
        assert len({(x.ref, x.account_ref) for x in items}) == 11 and last["next"] is None
        assert all(x.quantity == str(BUY.quantity) for x in items)
        assert all(x.price is None for x in items if x.account_ref == BUY.account_ref)
        assert [x.price for x in items if x.account_ref == "another"] == [str(BUY.price)]
        reader._ledger.append_many((fill(BUY, 11, "new"),))
        with pytest.raises(DataContractError):
            service.read(**parts)
        with pytest.raises(DataContractError):
            service.read(query="   ")
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_workspace_read_is_private_and_does_not_mix_instrument_matches(migrated_sqlite_url):
    reader, engine = reason_reader((BUY,), migrated_sqlite_url)
    service = workspace(reader, engine)
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(workspace=service))
    try:
        row = reader.read()["actions"][0]
        saved = reader.reasons.save(reason(
            row, "RETRY", lesson="ADOPTED", applicability="ACCOUNT", sentence="合成回顾 private",
            valid_through="2025-01-01",
        ))
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/workspace/read", json={"query": "合成回顾"})
            assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
            assert "private" not in response.text
            lesson, = response.json()["data"]["groups"]["lesson"]["items"]
            assert lesson["status"] == "EXPIRED" and lesson["ref"] == saved["version_id"]
            assert lesson["instrument_id"] == BUY.instrument_id
            assert (await client.get("/api/workspace/read")).status_code == 405
            assert (await client.post("/api/workspace/read", json={"query": ""})).status_code == 409
            reader.reasons.save(reason(reader.read()["actions"][0], "WITHDRAWN"))
            old, = service.read(query="合成回顾")["groups"]["lesson"]["items"]
            assert old.status == "SUPERSEDED"
    finally:
        engine.dispose()


def test_workspace_preserves_decision_and_plan_versions_and_keeps_search_text_private():
    reader, engine = review(())
    service = workspace(reader, engine)
    try:
        at = NOW.isoformat()
        with Session(engine) as db, db.begin():
            db.add(ResearchSubjectRow(
                subject_id="case_one", subject_type="equity", title="Subject", summary="范围词",
                status="active", primary_instrument_id=BUY.instrument_id, created_by="user",
                created_at=at, updated_at=at,
            ))
            db.add(DecisionRecordRow(
                decision_id="decision_one", subject_id="case_one", title="Decision",
                rationale="范围词", decided_at=at, recorded_at=at, decided_by="user",
                primary_instrument_id=BUY.instrument_id, decision_type="watch",
                confirmation_mode="normal", idempotency_key="test",
                idempotency_payload_sha256="a" * 64,
            ))
            db.add(ThesisRow(
                thesis_id="thesis_one", subject_id="case_one", title="Thesis", role="primary",
                status="active", current_revision_no=1, latest_revision_id="revision_one",
                created_at=at, updated_at=at,
            ))
            db.add(TradePlanIdentityRow(plan_id="plan_one", subject_id="case_one", created_at=at))
            for i in (1, 2):
                db.add(TradePlanVersionRow(
                    plan_id="plan_one", version=i, thesis_id="thesis_one",
                    instrument_id=BUY.instrument_id, status="ACTIVE", valid_from=at, currency="USD",
                    reference_price="10.00125", reference_price_at=at, target_position_percent="2",
                    max_position_percent="3", risk_budget_percent="1", notes="范围词",
                    confirmed_by="user", created_at=at, idempotency_key=f"key{i}",
                ))
        found = service.read(query="范围词")
        assert not found["unavailable"] and "范围词" not in str(found)
        groups = found["groups"]
        assert groups["subject"]["items"][0].ref == "case_one"
        assert groups["decision"]["items"][0].subject_id == "case_one"
        assert [(p.version, p.price) for p in groups["plan"]["items"]] == [
            (2, "10.00125"), (1, "10.00125"),
        ]
        assert all(
            not group["items"]
            for group in service.read(instrument_id="equity:US:OTHER")["groups"].values()
        )
    finally:
        engine.dispose()


def test_workspace_market_search_preserves_etf_coverage_and_exact_absence():
    from unittest.mock import Mock

    book = snapshot(degraded=True, warning_codes=("ASSET_TYPE_ASSUMED_EQUITY",))
    repo = Mock()
    repo.latest_accounts.return_value = (book,)
    search = Mock()
    search.find.return_value = ()
    service = WorkspaceService(
        search, repo, SimpleNamespace(now=lambda: book.fetched_at), DefaultSecretRedactor(),
    )
    first, second = service.read(query=":us:")["holdings"]
    assert first["instrument_id"] == "equity:US:BUD1" and first["quantity"] == "10"
    assert second["instrument_id"] == "etf:US:BUD2" and second["quantity"] == "20"
    assert second["complete"] and second["weight_pct"] == "10"
    absent, = service.read(instrument_id="etf:US:BUD1")["holdings"]
    assert absent["quantity"] is None and not absent["complete"]
    empty, = service.read(instrument_id="equity:US:EMPTY")["holdings"]
    assert empty["complete"] and empty["quantity"] == "0"


@pytest.mark.asyncio
async def test_saved_plan_read_never_substitutes_current_or_reveals_write_metadata():
    from decimal import Decimal
    from unittest.mock import MagicMock

    from test_plan_workflow import plan_fixture

    from application.services.plan_workflow_query_service import PlanWorkflowQueryService
    from conftest import FixedClock

    plan = replace(
        plan_fixture(), version=1, notes="Historical memo password=synthetic-private",
        reference_price=Decimal("100.00000000000001"),
    )
    uow = MagicMock()
    uow.__enter__.return_value = uow
    uow.trade_plans.get_version.return_value = plan
    clock = FixedClock(plan.reference_price_at)
    workflow = PlanWorkflowQueryService(lambda: uow, MagicMock(), clock)
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(
        services=SimpleNamespace(plan_workflow=workflow),
        context=SimpleNamespace(secret_redactor=DefaultSecretRedactor()),
    )
    scope = {
        "plan_id": plan.plan_id, "subject_id": plan.subject_id, "version": 1,
        "instrument_id": plan.instrument_id, "created_at": plan.created_at.isoformat(),
        "reference_price_at": plan.reference_price_at.isoformat(),
    }
    route = "/api/workspace/plan/read"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(route, json=scope)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        data = response.json()["data"]
        assert data["reference_price"] == "100.00000000000001"
        assert data["version"] == 1 and "Historical memo" in data["notes"]
        assert data["execution_effect"] is False
        assert "synthetic-private" not in response.text and "idempotency_key" not in data
        for mismatch in (
            {"subject_id": "other"}, {"version": 2}, {"instrument_id": "equity:US:OTHER"},
            {"created_at": (plan.created_at + timedelta(microseconds=1)).isoformat()},
            {"reference_price_at": plan.created_at.isoformat()},
        ):
            failed = await client.post(route, json=scope | mismatch)
            assert failed.status_code == 409 and "Historical memo" not in failed.text
        clock.set(plan.reference_price_at - timedelta(microseconds=1))
        assert (await client.post(route, json=scope)).status_code == 409
    uow.trade_plans.get_current_by_subject.assert_not_called()
    uow.commit.assert_not_called()
