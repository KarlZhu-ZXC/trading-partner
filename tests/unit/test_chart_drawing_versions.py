"""Self-contained drawing history, trusted snapshots and exact replay boundaries."""

from contextlib import nullcontext
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import create_engine

from application.dto.chart_drawings import (
    ChartPrepareInput,
    ChartSaveInput,
    ChartScope,
    DecisionChartQuery,
)
from application.dto.market import MarketBarDTO
from application.dto.technical import (
    SmartMoneyLiquidityDTO,
    SmartMoneyLiquidityEventDTO,
    TechnicalAnalysisDTO,
)
from application.dto.tool_envelope import SourceReference, ToolEnvelope, WarningInfo
from application.services.chart_adjusted_daily import (
    OPEND_FORWARD_ADJUSTED,
    load_adjusted_chart_daily,
)
from application.services.chart_drawing_service import ChartDrawingService
from application.services.chart_liquidity_session import read_liquidity_session
from application.services.journal_service import JournalService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import (
    AssetType,
    ConfirmationMode,
    DecisionType,
    Freshness,
    Market,
    ResearchSubjectStatus,
    ResearchSubjectType,
    SourceRole,
    ThesisRole,
    ThesisStatus,
)
from domain.common.errors import DataContractError, DuplicateIdempotencyKey, InputValidationError
from domain.common.ids import EntityIdPrefix
from domain.instruments.models import Instrument
from domain.market.models import MarketBar
from domain.portfolio.cycle_excursion import DailyExecutionPrices
from domain.research.models import RESEARCH_SCHEMA_VERSION, DecisionRecord, ResearchSubject, Thesis
from domain.technical.models import TechnicalAnalysis
from domain.trade_plan.enums import (
    TradePlanComparator,
    TradePlanConditionMode,
    TradePlanConditionPhase,
    TradePlanFactType,
    TradePlanStatus,
)
from domain.trade_plan.models import TradePlan, TradePlanCondition
from infrastructure.calendars.us_market_session_calendar import XnysMarketSessionCalendar
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from infrastructure.technical import TALibIndicatorEngine
from interfaces.console.chart_drawing_api import router

NOW = datetime(2026, 10, 23, 12, tzinfo=UTC)
INSTRUMENT = "equity:US:NVDA"


def snapshot(count=500, interval="1d", limitations=(), instrument_id=INSTRUMENT):
    bars = tuple(
        MarketBar(
            timestamp=NOW - timedelta(days=(count - index) * (7 if interval == "1w" else 1)),
            open=Decimal("100.12345678") + index % 12,
            high=Decimal("102.12345678") + index % 12,
            low=Decimal("98.12345678") + index % 12,
            close=Decimal("101.12345678") + index % 12,
            volume=Decimal("1000000"),
        )
        for index in range(count)
    )
    frame = TALibIndicatorEngine().analyze(bars, interval=interval)
    dto = TechnicalAnalysisDTO.from_domain(
        TechnicalAnalysis(
            instrument_id=instrument_id,
            market=Market.US,
            as_of=NOW,
            timeframes=(frame,),
            price_basis="split_and_dividend_adjusted_daily_close",
        ),
        bars=bars,
        bars_interval=interval,
    )
    if limitations:
        frame_dto = dto.timeframes[0]
        smc = frame_dto.smart_money.model_copy(update={"limitations": limitations})
        dto = dto.model_copy(
            update={"timeframes": (frame_dto.model_copy(update={"smart_money": smc}),)}
        )
    return ToolEnvelope.success(
        request_id="req_synthetic",
        market=Market.US,
        as_of=NOW,
        fetched_at=NOW,
        freshness=Freshness.FRESH,
        sources=(
            SourceReference(name="Synthetic source", role=SourceRole.PRIMARY, retrieved_at=NOW),
        ),
        data=dto,
        warnings=(WarningInfo(code="SYNTHETIC", message="Synthetic source caveat"),),
    )


@pytest.fixture
def harness(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    journal = JournalService(factory, clock, ids, redactor)
    technical = SimpleNamespace(get_snapshot=AsyncMock(return_value=snapshot()))

    def create(liquidity_session=None, load_adjusted_daily=None):
        return ChartDrawingService(
            technical=technical,
            journal=journal,
            uow_factory=factory,
            clock=clock,
            secret_redactor=redactor,
            liquidity_session=liquidity_session,
            load_adjusted_daily=load_adjusted_daily,
        )

    subject = ResearchSubject(
        subject_id=ids.new(EntityIdPrefix.SUBJECT),
        subject_type=ResearchSubjectType.COMPANY,
        title="Synthetic chart subject",
        summary="Synthetic scope",
        status=ResearchSubjectStatus.ACTIVE,
        primary_instrument_id=INSTRUMENT,
        topic_tags=(),
        created_at=NOW,
        updated_at=NOW,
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
    yield create, technical, clock, factory, subject.subject_id
    engine.dispose()


@pytest.mark.asyncio
async def test_liquidity_session_reconciles_early_close_and_preserves_daily_cutoff(harness):
    create, technical, _, _, subject_id = harness
    calendar = XnysMarketSessionCalendar()
    close_at = datetime(2025, 11, 28, 18, tzinfo=UTC)
    session = calendar.session_at(close_at)
    assert session.open_at == datetime(2025, 11, 28, 14, 30, tzinfo=UTC)
    minutes = tuple(
        MarketBar(session.open_at + timedelta(minutes=index), Decimal("100"),
                  Decimal("101") if index in {12, 130} else Decimal("100"),
                  Decimal("100"), Decimal("100"), Decimal("1"))
        for index in range(1, 211)
    )
    daily = replace(minutes[-1], high=Decimal("101"), volume=Decimal("210"))
    evidence = DailyExecutionPrices(
        INSTRUMENT, NOW, (daily,), (), ("RequestHistoryKL", "RequestRehab"), "moomoo", minutes,
    )
    reader = AsyncMock(return_value=evidence)
    pre = tuple(
        replace(
            minutes[0], timestamp=session.open_at - timedelta(minutes=offset),
            high=Decimal("999") if offset == 1 else Decimal("101"),
            volume=Decimal("0") if offset == 1 else Decimal("1"),
        )
        for offset in range(329, -1, -1)
    )
    post = tuple(
        replace(minutes[0], timestamp=close_at + timedelta(minutes=index), high=Decimal("104"))
        for index in range(1, 241)
    )
    extended = AsyncMock(return_value=(NOW, (*pre, *minutes, *post)))
    overnight_open = datetime(2025, 11, 28, 1, tzinfo=UTC)
    night = tuple(
        replace(
            minutes[0], timestamp=overnight_open + timedelta(minutes=index),
            high=Decimal("105") if index == 240 else Decimal("100"),
        )
        for index in range(1, 481)
    )
    overnight = AsyncMock(return_value=(NOW, (*night, *pre, *minutes, *post)))
    highs = {1: "91", 11: "91", 209: "90"}
    adjusted_minutes = tuple(
        MarketBar(
            bar.timestamp, Decimal("87"), Decimal(highs.get(index, "88.1")), Decimal("86"),
            Decimal("90" if index == 209 else "87"), Decimal("0" if index == 1 else "1"),
        )
        for index, bar in enumerate(minutes)
    )
    adjusted = AsyncMock(return_value=(NOW, adjusted_minutes))
    instrument = Instrument(
        INSTRUMENT, "NVDA", "Synthetic stock", Market.US, "NASDAQ", "USD",
        "America/New_York", AssetType.EQUITY,
    )
    def instruments():
        return nullcontext(
            SimpleNamespace(instruments=SimpleNamespace(get_by_id=lambda _: instrument))
        )

    loader = AsyncMock()
    service = create(partial(
        read_liquidity_session, instruments=instruments, calendar=calendar, read_prices=reader,
        read_extended=extended, read_overnight=overnight, read_adjusted=adjusted,
    ), load_adjusted_daily=loader)
    envelope = snapshot()
    data = envelope.data
    frame = data.timeframes[0]
    at = close_at - timedelta(days=5)
    level = SmartMoneyLiquidityDTO(
        kind="equal_high", scope="swing", price=Decimal("88"), tolerance=Decimal("0.1"),
        first_swing_at=at - timedelta(days=1), second_swing_at=at, confirmed_at=at,
        status="swept",
        events=(SmartMoneyLiquidityEventDTO(
            kind="close_break", bar_at=close_at, open_price=Decimal("87"),
            extreme_price=Decimal("91"), close_price=Decimal("90"),
        ),),
    )
    frame = frame.model_copy(update={
        "smart_money": frame.smart_money.model_copy(update={"liquidity_levels": (level,)}),
    })
    bars = tuple(
        bar.model_copy(update={"timestamp": close_at}) if bar.timestamp.date() == close_at.date()
        else bar for bar in data.bars
    )
    technical.get_snapshot.return_value = envelope.model_copy(update={
        "data": data.model_copy(update={"timeframes": (frame,), "bars": bars}),
    })

    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(chart_drawings=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://console") as client:
        scope = {"instrument_id": INSTRUMENT, "subject_id": subject_id}
        prepared = (await client.post("/api/chart-drawings/prepare", json=scope)).json()["data"]
        request = {**scope, "preparation_id": prepared["preparation_id"],
                   "level_index": 0, "event_index": 0}
        url = "/api/chart-drawings/liquidity-session/read"
        hidden = await client.post(url, json={
            **request, "cutoff": (close_at - timedelta(minutes=1)).isoformat(),
        })
        assert hidden.status_code == 409
        assert (await client.post(url, json={**request, "subject_id": None})).status_code == 409
        reader.assert_not_awaited()
        overnight.assert_not_awaited()
        visible = await client.post(url, json={**request, "cutoff": close_at.isoformat()})
        assert visible.status_code == 200
        result = visible.json()["data"]
        assert result["price"] == "101"
        assert result["minute_count"] == 210
        assert result["minute_start_at"] == "2025-11-28T09:41:00-05:00"
        assert result["minute_end_at"] == "2025-11-28T09:42:00-05:00"
        assert result["session_close_at"] == "2025-11-28T13:00:00-05:00"
        assert result["source_reports"] == ["RequestHistoryKL", "RequestRehab"]
        assert "adjusted_trigger" not in result
        adjusted.assert_not_awaited()
        assert result["extended_hours"]["premarket"]["price"] == "101"
        assert result["extended_hours"]["premarket"]["traded_minute_count"] == 329
        night_result = result["extended_hours"]["overnight"]
        assert night_result["minute_count"] == 480 and night_result["price"] == "105"
        assert night_result["session_open_at"] == "2025-11-27T20:00:00-05:00"
        assert night_result["session_close_at"] == "2025-11-28T04:00:00-05:00"
        assert night_result["minute_start_at"] == "2025-11-27T23:59:00-05:00"
        assert night_result["minute_end_at"] == "2025-11-28T00:00:00-05:00"
        assert result["extended_hours"]["after_hours"] == {
            "status": "after_cutoff", "session_close_at": "2025-11-28T17:00:00-05:00",
        }
        both = (await client.post(url, json={
            **request, "cutoff": "2025-11-28T17:00:00-05:00",
        })).json()["data"]["extended_hours"]
        assert both["after_hours"]["price"] == "104"
        assert both["after_hours"]["minute_start_at"] == "2025-11-28T13:00:00-05:00"
        extended.return_value = (NOW, (*pre, *minutes, *post[1:]))
        overnight.return_value = (NOW, (*night, *pre[1:], *minutes, *post))
        incomplete = (await client.post(url, json=request)).json()["data"]
        assert incomplete["price"] == result["price"]
        assert incomplete["extended_hours"]["after_hours"] == {"status": "unavailable"}
        assert incomplete["extended_hours"]["overnight"] == {"status": "unavailable"}
        reader.return_value = replace(evidence, minute_bars=minutes[1:])
        missing = await client.post(url, json=request)
        assert missing.status_code == 409
        assert "Complete OpenD minutes" in missing.json()["detail"]

        reader.return_value = evidence
        adjusted_daily = MarketBarDTO.from_domain(MarketBar(
            close_at, Decimal("87"), Decimal("91"), Decimal("86"), Decimal("90"), Decimal("209"),
        ))
        technical.get_snapshot.return_value = envelope.model_copy(update={
            "sources": (SourceReference(name="moomoo", role=SourceRole.PRIMARY, retrieved_at=NOW),),
            "data": data.model_copy(update={
                "timeframes": (frame,), "price_basis": OPEND_FORWARD_ADJUSTED,
                "bars": tuple(adjusted_daily if bar.timestamp == close_at else bar for bar in bars),
            }),
        })
        adjusted_snapshot = (await client.post("/api/chart-drawings/prepare", json={
            **scope, "daily_source": "opend_forward_adjusted",
        })).json()["data"]
        assert technical.get_snapshot.await_args.kwargs["load_daily"] is loader
        adjusted_request = {**request, "preparation_id": adjusted_snapshot["preparation_id"]}
        trigger = (await client.post(url, json=adjusted_request)).json()["data"]["adjusted_trigger"]
        assert trigger["comparison"] == "gt" and trigger["boundary_price"] == "88.1"
        assert trigger["minute_end_at"] == "2025-11-28T09:42:00-05:00"
        adjusted.return_value = (NOW, adjusted_minutes[:-1])
        mismatch = (await client.post(url, json=adjusted_request)).json()["data"]
        assert mismatch["price"] == result["price"]
        assert mismatch["adjusted_trigger"] == {"status": "unreconciled"}
        versions = await client.get("/api/chart-drawings/versions", params=scope)
        assert versions.json()["data"]["items"] == []


@pytest.mark.asyncio
async def test_opend_daily_loader_uses_closed_sessions_and_rejects_gaps():
    instrument = Instrument(
        INSTRUMENT, "NVDA", "Synthetic stock", Market.US, "NASDAQ", "USD",
        "America/New_York", AssetType.EQUITY,
    )
    during_session = datetime(2025, 12, 1, 16, tzinfo=UTC)
    calendar = XnysMarketSessionCalendar()
    half_day_close = datetime(2025, 11, 28, 18, tzinfo=UTC)
    closes = (
        datetime(2025, 11, 25, 21, tzinfo=UTC),
        datetime(2025, 11, 26, 21, tzinfo=UTC),
        half_day_close,
    )
    bars = tuple(MarketBar(at, *(Decimal("100"),) * 5) for at in closes)
    reader = AsyncMock(return_value=(NOW, bars))
    _, result, basis = await load_adjusted_chart_daily(
        instrument, during_session, 3, calendar=calendar, read_daily=reader,
    )
    reader.assert_awaited_once_with(instrument, closes)
    assert result == bars and basis == OPEND_FORWARD_ADJUSTED
    reader.return_value = (NOW, (bars[0], bars[-1]))
    with pytest.raises(DataContractError, match="consecutive completed chart sessions"):
        await load_adjusted_chart_daily(
            instrument, during_session, 3, calendar=calendar, read_daily=reader,
        )


def request(prepared, **updates):
    point = {"timestamp": prepared["snapshot"]["bars"][10]["timestamp"], "value": "101.25000001"}
    values = dict(
        instrument_id=INSTRUMENT,
        preparation_id=prepared["preparation_id"],
        drawings=[{"tool": "horizontalStraightLine", "points": [point]}],
        confirmed=True,
        authorization_note="Preserve the synthetic level",
        idempotency_key="chart-test",
    )
    values.update(updates)
    return ChartSaveInput.model_validate(values)


@pytest.mark.asyncio
async def test_restart_replay_original_provenance_and_branch_clear(harness):
    create, technical, clock, factory, _ = harness
    service = create()
    prepared = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT))
    assert len(prepared["snapshot"]["bars"]) == 500
    first_request = request(prepared)
    first = service.save(first_request)
    clock.advance(3 * 3600)
    restarted = create()
    assert restarted.save(first_request) == first  # receipt before expired/missing token
    with pytest.raises(DuplicateIdempotencyKey):
        restarted.save(first_request.model_copy(update={"authorization_note": "changed"}))
    reopened = restarted.get_version(first["journal_id"], ChartScope(instrument_id=INSTRUMENT))
    assert reopened["snapshot"] == prepared["snapshot"]
    assert reopened["drawings"][0]["points"][0]["value"] == "101.25000001"
    assert technical.get_snapshot.await_count == 1
    second = restarted.save(
        request(
            reopened, drawings=[], parent_journal_id=first["journal_id"], idempotency_key="clear"
        )
    )
    third = restarted.save(
        request(reopened, parent_journal_id=first["journal_id"], idempotency_key="branch")
    )
    assert second["drawing_count"] == 0
    assert second["parent_journal_id"] == third["parent_journal_id"] == first["journal_id"]
    rows = restarted.list_versions(ChartScope(instrument_id=INSTRUMENT), limit=2)
    assert len(rows["items"]) == 2 and rows["has_more"]
    assert (
        len(
            restarted.list_versions(ChartScope(instrument_id=INSTRUMENT), limit=2, offset=2)[
                "items"
            ]
        )
        == 1
    )
    with factory() as uow:
        assert len(uow.journal.list(subject_id=None, as_of=None, limit=100, offset=0)) == 3


@pytest.mark.asyncio
async def test_exact_global_subject_and_parent_scope(harness):
    create, technical, _, _, subject_id = harness
    service = create()
    global_prepared = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT))
    global_saved = service.save(request(global_prepared))
    scoped = await service.prepare(
        ChartPrepareInput(instrument_id=INSTRUMENT, subject_id=subject_id)
    )
    with pytest.raises(InputValidationError):
        service.save(
            request(
                scoped,
                subject_id=subject_id,
                parent_journal_id=global_saved["journal_id"],
                idempotency_key="cross-parent",
            )
        )
    own = service.save(request(scoped, subject_id=subject_id, idempotency_key="scoped"))
    assert [
        x["journal_id"]
        for x in service.list_versions(ChartScope(instrument_id=INSTRUMENT))["items"]
    ] == [global_saved["journal_id"]]
    assert [
        x["journal_id"]
        for x in service.list_versions(ChartScope(instrument_id=INSTRUMENT, subject_id=subject_id))[
            "items"
        ]
    ] == [own["journal_id"]]
    with pytest.raises(InputValidationError):
        service.get_version(own["journal_id"], ChartScope(instrument_id=INSTRUMENT))
    with pytest.raises(InputValidationError):
        service.save(
            request(global_prepared, subject_id=subject_id, idempotency_key="scope-substitution")
        )
    assert technical.get_snapshot.await_count == 2


@pytest.mark.asyncio
async def test_geometry_cutoff_expiry_and_request_trust(harness):
    create, technical, clock, _, _ = harness
    service = create()
    prepared = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT))
    valid = request(prepared)
    raw = valid.model_dump(mode="json")
    for change in (
        {"confirmed": False},
        {"confirmed": 1},
        {"snapshot": prepared["snapshot"]},
        {"drawings": [{"tool": "tpZone", "points": raw["drawings"][0]["points"]}]},
        {"drawings": [{"tool": "segment", "points": raw["drawings"][0]["points"]}]},
        {
            "drawings": [
                {
                    "tool": "horizontalStraightLine",
                    "points": [{"timestamp": NOW.isoformat(), "value": "NaN"}],
                }
            ]
        },
    ):
        with pytest.raises(ValidationError):
            ChartSaveInput.model_validate({**raw, **change})
    outside = ChartSaveInput.model_validate(
        {
            **raw,
            "drawings": [
                {
                    "tool": "horizontalStraightLine",
                    "points": [{"timestamp": NOW.isoformat(), "value": "10"}],
                }
            ],
        }
    )
    with pytest.raises(InputValidationError, match="visible source bar"):
        service.save(outside)
    technical.get_snapshot.return_value = snapshot(
        limitations=("SMC_FUTURES_DATE_LABEL_CONFIRMATION_TIME_UNKNOWN",)
    )
    future = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT))
    with pytest.raises(InputValidationError, match="cutoff"):
        service.save(request(future, cutoff=future["snapshot"]["bars"][20]["timestamp"]))
    clock.advance(7201)
    with pytest.raises(InputValidationError, match="expired"):
        service.save(valid)


@pytest.mark.asyncio
async def test_weekly_snapshot_and_oversize_fail_without_truncating(harness):
    create, technical, _, _, _ = harness
    technical.get_snapshot.return_value = snapshot(count=143, interval="1w")
    service = create()
    prepared = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT, interval="1w"))
    saved = service.save(request(prepared))
    assert saved["interval"] == "1w"
    assert (
        len(
            service.get_version(saved["journal_id"], ChartScope(instrument_id=INSTRUMENT))[
                "snapshot"
            ]["bars"]
        )
        == 143
    )
    huge = technical.get_snapshot.return_value.model_copy(
        update={"warnings": (WarningInfo(code="SYNTHETIC", message="x" * 200000),)}
    )
    technical.get_snapshot.return_value = huge
    with pytest.raises(InputValidationError, match="not truncated"):
        await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT, interval="1w"))


@pytest.mark.asyncio
async def test_console_explicit_save_and_local_reads(harness):
    create, technical, _, _, _ = harness
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(chart_drawings=create()))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        empty = await client.get(
            "/api/chart-drawings/versions", params={"instrument_id": INSTRUMENT}
        )
        assert empty.status_code == 200 and empty.json()["data"]["items"] == []
        assert technical.get_snapshot.await_count == 0
        prepared = (
            await client.post("/api/chart-drawings/prepare", json={"instrument_id": INSTRUMENT})
        ).json()["data"]
        invalid = request(prepared).model_dump(mode="json")
        invalid["confirmed"] = False
        assert (await client.post("/api/chart-drawings/versions", json=invalid)).status_code == 422
        saved = await client.post(
            "/api/chart-drawings/versions", json=request(prepared).model_dump(mode="json")
        )
        assert saved.status_code == 200
        journal_id = saved.json()["data"]["journal_id"]
        read = await client.get(
            f"/api/chart-drawings/versions/{journal_id}", params={"instrument_id": INSTRUMENT}
        )
        assert (
            read.status_code == 200
            and read.json()["data"]["snapshot"]["sources"][0]["name"] == "Synthetic source"
        )
        assert technical.get_snapshot.await_count == 1


def test_public_journal_cannot_forge_trusted_chart_version_tag(harness):
    create, _, _, _, _ = harness
    from domain.common.enums import JournalEntryType

    # The public append path must reject the reserved tag even after normalization;
    # private chart saving is covered end-to-end by the restart test above.
    journal = create()._journal
    result = journal.append(
        subject_id=None,
        entry_type=JournalEntryType.NOTE,
        title="Synthetic forged chart",
        body_markdown='{"snapshot":{"sources":[{"name":"forged"}]}}',
        authored_by="user",
        confirmed_by="user",
        instrument_ids=(INSTRUMENT,),
        topic_tags=(" CHART_DRAWINGS_V1 ",),
        related_entity_type=None,
        related_entity_id=None,
        supersedes_journal_id=None,
        idempotency_key="forged-chart",
    )
    assert not result.ok
    assert "dedicated trusted snapshot" in result.errors[0].message
    assert create().list_versions(ChartScope(instrument_id=INSTRUMENT))["items"] == []


@pytest.mark.asyncio
async def test_decision_archive_filters_before_paging_and_never_stages_or_fetches(
    harness, monkeypatch
):
    create, technical, clock, factory, subject_id = harness
    service = create()
    prepared = await service.prepare(
        ChartPrepareInput(subject_id=subject_id, instrument_id=INSTRUMENT)
    )
    before = service.save(request(prepared, subject_id=subject_id))
    observed = "etf:US:SPY"
    technical.get_snapshot.return_value = snapshot(instrument_id=observed)
    observed_prep = await service.prepare(ChartPrepareInput(instrument_id=observed))
    observed_before = service.save(request(
        observed_prep, instrument_id=observed, idempotency_key="observed-before",
    ))
    technical.get_snapshot.return_value = snapshot()
    thesis_id = "thesis_00000000-0000-7000-8000-000000000008"
    condition = TradePlanCondition(
        "observe-price", TradePlanConditionPhase.REVIEW, TradePlanConditionMode.MONITORABLE,
        "Observe the other Instrument", "INFO", fact_type=TradePlanFactType.PRICE,
        metric_key="close", comparator=TradePlanComparator.GTE, threshold=Decimal("100"),
        unit="USD", instrument_id=observed, max_fact_age_seconds=86400,
    )
    plan = TradePlan(
        "trade_plan_00000000-0000-7000-8000-000000000009", 1, subject_id, thesis_id,
        INSTRUMENT, TradePlanStatus.ACTIVE, NOW, None, "USD", Decimal("102"), NOW,
        Decimal("5"), Decimal("10"), Decimal("1"), None, (condition,),
        "Synthetic observation plan", "user", NOW, "archived-chart-plan",
    )
    decision = DecisionRecord(
        decision_id="decision_00000000-0000-7000-8000-000000000003",
        subject_id=subject_id,
        decision_type=DecisionType.NO_ACTION,
        title="Synthetic Decision",
        rationale="Historical scope",
        decided_at=NOW,
        recorded_at=NOW,
        decided_by="user",
        confirmation_mode=ConfirmationMode.NORMAL,
        primary_instrument_id=INSTRUMENT,
        thesis_revision_ids=(),
        evidence_ids=(),
        report_ids=(),
        supersedes_decision_id=None,
        position_context_snapshot_id=None,
        schema_version=1,
        trade_plan_id=plan.plan_id,
        trade_plan_version=plan.version,
    )
    with factory() as uow:
        uow.theses.add(Thesis(
            thesis_id, subject_id, "Synthetic", ThesisRole.PRIMARY, ThesisStatus.ACTIVE, 1,
            "rev_00000000-0000-7000-8000-000000000008", None, (), NOW, NOW, None,
        ))
        uow.trade_plans.append(plan)
        uow.decisions.add(
            decision, idempotency_key="archived-chart-decision", idempotency_payload_sha256="a" * 64
        )
        uow.commit()
    clock.set(NOW + timedelta(microseconds=1))
    later_instrument = "equity:US:OTHER"
    with factory() as uow:
        uow.trade_plans.append(replace(
            plan, version=2, conditions=(replace(condition, instrument_id=later_instrument),),
            created_at=clock.now(), idempotency_key="archived-chart-plan-later",
        ))
        uow.commit()
    observed_after = service.save(request(
        observed_prep, instrument_id=observed, idempotency_key="observed-after",
    ))
    after = service.save(request(prepared, subject_id=subject_id, idempotency_key="later-chart"))
    global_prep = await service.prepare(ChartPrepareInput(instrument_id=INSTRUMENT))
    global_chart = service.save(request(global_prep, idempotency_key="instrument-chart"))
    monkeypatch.setattr(
        service, "_stage", lambda *_: pytest.fail("Archive staged an editable chart")
    )
    calls = technical.get_snapshot.await_count
    query = DecisionChartQuery(
        subject_id=subject_id,
        instrument_id=INSTRUMENT,
        decision_id=decision.decision_id,
        window="cutoff",
    )
    with factory() as uow:
        page = uow.journal.list_chart_versions(
            instrument_id=INSTRUMENT, subject_id=subject_id, limit=1, offset=0, recorded_by=NOW
        )
        assert [item.journal_id for item in page] == [before["journal_id"]]
    assert service.decision_archive(query)["items"] == [before]
    full = query.model_copy(update={"window": "followup"})
    assert service.decision_archive(full)["items"] == [after, before]
    pinned = full.model_copy(update={"through": NOW})
    assert service.decision_archive(pinned)["items"] == [before]
    assert service.decision_archive(pinned.model_copy(update={"offset": 1}))["items"] == []
    with pytest.raises(InputValidationError):
        service.decision_archive(pinned.model_copy(update={"journal_id": after["journal_id"]}))
    with pytest.raises(InputValidationError):
        service.decision_archive(pinned.model_copy(update={"through": NOW + timedelta(days=1)}))
    stable_at = clock.now()
    for index in range(9):
        service.save(request(prepared, subject_id=subject_id, idempotency_key=f"page-{index}"))
    stable = full.model_copy(update={"through": stable_at})
    first_page = service.decision_archive(stable)
    assert first_page["has_more"] and len(first_page["items"]) == 10
    clock.set(stable_at + timedelta(microseconds=1))
    service.save(request(prepared, subject_id=subject_id, idempotency_key="arrived-between-pages"))
    assert service.decision_archive(stable)["items"] == first_page["items"]
    assert service.decision_archive(stable.model_copy(update={"offset": 10}))["items"] == [before]
    original = service.decision_archive(
        query.model_copy(update={"journal_id": before["journal_id"]})
    )["version"]
    assert (
        original["snapshot"] == prepared["snapshot"]
        and original["price_basis"] == before["price_basis"]
    )
    assert "preparation_id" not in original
    for updates in (
        {"journal_id": after["journal_id"]},
        {"library": "instrument", "journal_id": before["journal_id"]},
        {"subject_id": "other"},
        {"instrument_id": "equity:US:OTHER"},
    ):
        with pytest.raises(InputValidationError):
            service.decision_archive(query.model_copy(update=updates))
    assert service.decision_archive(full.model_copy(update={"library": "instrument"}))["items"] == [
        global_chart
    ]
    observation_query = query.model_copy(
        update={"instrument_id": observed, "library": "instrument"}
    )
    assert service.decision_archive(observation_query)["items"] == [observed_before]
    observation_full = observation_query.model_copy(update={"window": "followup"})
    assert service.decision_archive(observation_full)["items"] == [
        observed_after, observed_before,
    ]
    for updates in (
        {"library": "subject"}, {"instrument_id": later_instrument, "window": "followup"},
        {"journal_id": observed_after["journal_id"]}, {"journal_id": global_chart["journal_id"]},
    ):
        with pytest.raises(InputValidationError):
            service.decision_archive(observation_query.model_copy(update=updates))
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(chart_drawings=service))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/chart-drawings/decision-archive/read", json=query.model_dump(mode="json")
        )
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["items"] == [before]
        response = await client.post(
            "/api/chart-drawings/decision-archive/read",
            json=observation_query.model_copy(update={"journal_id": observed_before["journal_id"]})
            .model_dump(mode="json"),
        )
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        version = response.json()["data"]["version"]
        assert version["snapshot"] == observed_prep["snapshot"]
        assert "preparation_id" not in version
    assert technical.get_snapshot.await_count == calls
