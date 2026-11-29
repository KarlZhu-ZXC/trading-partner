"""Synthetic pair/calendar/source coverage; no provider or private note reads."""

from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import holding, snapshot

from application.dto.note_relative_strength import HeldPairRiskInput, NoteRelativeStrengthInput
from application.dto.provider_routing import ProviderResultMeta, RouterExecutionResult
from application.dto.tool_envelope import WarningInfo
from application.ports.market_session_calendar import MarketSession
from application.services.held_position_risk_service import HeldPositionRiskService
from application.services.note_relative_strength_service import NoteRelativeStrengthService
from domain.a_share.enums import BarInterval
from domain.a_share.models import AShareBar
from domain.common.enums import (
    AdjustmentMethod,
    AssetType,
    CacheDisposition,
    DataCategory,
    DataCriticality,
    Freshness,
    Market,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage
from domain.instruments.models import Instrument
from domain.market.models import MarketBar
from domain.portfolio.liquidity import ReportedDailyTurnover, ReportedOrderBook
from domain.technical.relative_strength import RelativeClose, compare_adjusted_closes
from domain.us_market.enums import USBarInterval
from domain.us_market.models import USBarSeries
from interfaces.console.note_relative_strength_api import router
from interfaces.console.portfolio_budget_api import router as portfolio_router

D = Decimal
NOW = datetime(2026, 10, 22, 22, tzinfo=UTC)
SUBJECT = Instrument(
    "equity:US:SYN",
    "SYN",
    "Synthetic note",
    Market.US,
    "NASDAQ",
    "USD",
    "America/New_York",
    AssetType.EQUITY,
)
BENCHMARK = Instrument(
    "etf:US:PAIR",
    "PAIR",
    "Synthetic pair",
    Market.US,
    "ARCA",
    "USD",
    "America/New_York",
    AssetType.ETF,
)


class SyntheticCalendar:
    """Synthetic schedule with a holiday and early close; never a production calendar."""

    def __init__(self, market=Market.US):
        zone = ZoneInfo("America/New_York" if market is Market.US else "Asia/Shanghai")
        start = date(2026, 6, 1)
        self.rows = tuple(
            MarketSession(
                day,
                datetime(
                    day.year,
                    day.month,
                    day.day,
                    13 if day == date(2026, 10, 15) else 16 if market is Market.US else 15,
                    tzinfo=zone,
                ),
            )
            for offset in range(150)
            if (day := start + timedelta(days=offset)).weekday() < 5 and day != date(2026, 10, 12)
        )

    def session_on_or_before(self, moment):
        zone = self.rows[0].close_at.tzinfo
        return next(
            row for row in reversed(self.rows) if row.session_date <= moment.astimezone(zone).date()
        )

    def previous_session(self, day):
        return next((row for row in reversed(self.rows) if row.session_date < day), None)


def service(*, market=Market.US, now=NOW, problem=None):
    subject, benchmark = SUBJECT, BENCHMARK
    if market is Market.A_SHARE:
        subject = replace(
            subject,
            instrument_id="equity:A_SHARE:600001",
            symbol="600001",
            market=market,
            currency="CNY",
            timezone="Asia/Shanghai",
            exchange="SSE",
        )
        benchmark = replace(
            benchmark,
            instrument_id="etf:A_SHARE:510001",
            symbol="510001",
            market=market,
            currency="CNY",
            timezone="Asia/Shanghai",
            exchange="SSE",
        )
    notes = Mock()
    notes.revision_by_id.return_value = SimpleNamespace(
        note_id="note_synthetic", observed_at=NOW - timedelta(days=3), coverage=NoteCoverage.FULL,
        related_provider_codes=(),
    )
    notes.get.return_value = SimpleNamespace(
        source="MOOMOO_NOTE", primary_instrument_id=subject.instrument_id
    )
    repo = Mock()
    repo.get_by_id.side_effect = {
        subject.instrument_id: subject,
        benchmark.instrument_id: benchmark,
    }.get
    repo.find_by_symbol.return_value = (subject, benchmark)
    repo.search_name.return_value = (benchmark,)

    @contextmanager
    def uow():
        yield SimpleNamespace(instruments=repo)

    calendar = SyntheticCalendar(market)
    calls = []

    async def bars(instrument, **kwargs):
        calls.append((instrument, kwargs))
        if problem == "failure" and instrument == benchmark:
            raise RuntimeError("Synthetic secret should not reach result")
        rows = tuple(
            row for row in calendar.rows if kwargs["start"] <= row.session_date <= kwargs["end"]
        )
        if problem == "gap" and instrument == benchmark:
            rows = rows[:-1]
        values = tuple(
            MarketBar(row.close_at, D(100 + i), D(100 + i), D(100 + i), D(100 + i), D(1))
            for i, row in enumerate(rows)
        )
        adjustment = kwargs["adjustment"]
        if market is Market.US:
            value = USBarSeries(
                instrument.instrument_id,
                USBarInterval.ONE_DAY,
                adjustment,
                kwargs["start"],
                kwargs["end"],
                values,
            )
        else:
            value = tuple(
                AShareBar(
                    row.timestamp.replace(hour=9, minute=30),
                    row.timestamp,
                    BarInterval.ONE_DAY,
                    row.open,
                    row.high,
                    row.low,
                    row.close,
                    1,
                    None,
                    adjustment,
                )
                for row in values
            )
        meta = ProviderResultMeta(
            VendorId.YFINANCE if market is Market.US else VendorId.EASTMONEY,
            DataCategory.MARKET_OHLCV,
            SourceRole.FALLBACK,
            kwargs["as_of"],
            kwargs["as_of"] + timedelta(seconds=1),
            Freshness.STALE,
            TradingSession.REGULAR,
            1,
            CacheDisposition.MISS,
            adjustment,
            None,
            ("SYNTHETIC_SOURCE_WARNING",),
        )
        if problem == "wrong_basis" and instrument == benchmark:
            meta = replace(meta, adjustment=AdjustmentMethod.NONE)
        return RouterExecutionResult(
            value,
            True,
            DataCriticality.CORE,
            meta,
            (),
            (
                WarningInfo(
                    code="SYNTHETIC_ROUTER_WARNING", message="Provider message is not copied"
                ),
            ),
            None,
        )

    provider = SimpleNamespace(get_bars=AsyncMock(side_effect=bars))
    clock = SimpleNamespace(now=Mock(return_value=now))
    instance = NoteRelativeStrengthService(
        notes,
        uow,
        clock,
        us_data_service=provider,
        a_share_data_service=provider,
        session_calendars={market: calendar},
    )
    body = NoteRelativeStrengthInput(
        instrument_id=subject.instrument_id, benchmark_id=benchmark.instrument_id, window=20
    )
    return instance, body, provider, notes, calendar, calls, clock


@pytest.mark.parametrize("window", [20, 60])
def test_complete_intervals_decimal_result_and_holiday_early_close(window):
    calendar = SyntheticCalendar()
    sessions = tuple(
        (row.session_date, row.close_at) for row in calendar.rows if row.close_at <= NOW
    )[-(window + 1) :]
    a = tuple(
        RelativeClose(day, close, D("10") if index == 0 else D("12"))
        for index, (day, close) in enumerate(sessions)
    )
    b = tuple(
        RelativeClose(day, close, D("20") if index == 0 else D("22"))
        for index, (day, close) in enumerate(sessions)
    )
    result = compare_adjusted_closes(a, b, sessions=sessions, window=window, as_of=NOW)
    assert result["status"] == "AVAILABLE"
    assert result["required_closes"] == window + 1
    assert result["difference_percentage_points"] == D("10.000000")
    assert result["subject"]["change_percent"] == D("20.000000")
    assert "2026-10-12" not in result["session_dates"]
    assert result["skipped_sessions"] == 0


@pytest.mark.parametrize(
    "problem",
    [
        "missing",
        "duplicate",
        "non_session",
        "bad_time",
        "zero",
        "negative",
        "nonfinite",
        "unordered",
    ],
)
def test_does_not_skip_fill_or_normalize_invalid_rows(problem):
    calendar = SyntheticCalendar()
    sessions = tuple(
        (row.session_date, row.close_at) for row in calendar.rows if row.close_at <= NOW
    )[-21:]
    rows = tuple(RelativeClose(day, close, D("100")) for day, close in sessions)
    bad = list(rows)
    if problem == "missing":
        del bad[3]
    elif problem == "duplicate":
        bad[3] = bad[2]
    elif problem == "non_session":
        bad[3] = replace(bad[3], session_date=date(2026, 10, 12))
    elif problem == "bad_time":
        bad[3] = replace(bad[3], close_at=bad[3].close_at + timedelta(minutes=1))
    elif problem == "zero":
        bad[3] = replace(bad[3], close=D(0))
    elif problem == "negative":
        bad[3] = replace(bad[3], close=D(-1))
    elif problem == "nonfinite":
        bad[3] = replace(bad[3], close=D("NaN"))
    else:
        bad[2], bad[3] = bad[3], bad[2]
    result = compare_adjusted_closes(rows, tuple(bad), sessions=sessions, window=20, as_of=NOW)
    assert result["status"] == "UNAVAILABLE"
    assert result["subject"]["change_percent"] == 0
    assert result["benchmark"]["change_percent"] is None
    assert result["difference_percentage_points"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("market", [Market.US, Market.A_SHARE])
async def test_fixed_asof_basis_source_provenance_and_local_search(market):
    instance, body, provider, _, _, calls, clock = service(market=market)
    choices = instance.instruments("revision_synthetic", "pair")
    assert [row["instrument_id"] for row in choices["items"]] == [body.benchmark_id]
    provider.get_bars.assert_not_called()
    clock.now.reset_mock()
    result = await instance.compare("revision_synthetic", body)
    assert result["status"] == "AVAILABLE"
    assert len(calls) == 2
    assert calls[0][1]["as_of"] == calls[1][1]["as_of"] == NOW
    clock.now.assert_called_once()
    assert result["subject"]["source_role"] == "fallback"
    assert result["subject"]["freshness"] == "stale"
    assert result["subject"]["source_warning_codes"] == [
        "SYNTHETIC_ROUTER_WARNING",
        "SYNTHETIC_SOURCE_WARNING",
    ]
    assert result["adjustment"] == (
        "split_and_dividend_adjusted" if market is Market.US else "forward_adjusted"
    )
    assert result["execution_effect"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("problem", ["failure", "gap", "wrong_basis"])
async def test_one_sided_failure_keeps_valid_source_and_no_pair_conclusion(problem):
    instance, body, *_ = service(problem=problem)
    result = await instance.compare("revision_synthetic", body)
    assert result["status"] == "UNAVAILABLE"
    assert result["subject"]["status"] == "AVAILABLE"
    assert result["benchmark"]["status"] == "UNAVAILABLE"
    assert result["difference_percentage_points"] is None
    assert len(result["session_closes"]) == 21
    assert all(row["subject_close"] is not None for row in result["session_closes"])
    assert "Synthetic secret" not in str(result)
    if problem == "gap":
        assert result["benchmark"]["missing_dates"] == ["2026-10-22"]
        assert result["end_date"] == "2026-10-22"
        assert result["session_closes"][-1]["benchmark_close"] is None
        assert result["session_closes"][-2]["benchmark_close"] is not None


@pytest.mark.asyncio
async def test_held_pair_reuses_verified_sources_and_requires_exact_snapshot_positions():
    relative, body, provider, notes, _, _, clock = service()
    missing_relative, *_ = service(problem="gap")
    saved = snapshot(
        account_as_of=NOW, fetched_at=NOW,
        positions=(holding(SUBJECT), holding(BENCHMARK)),
    )
    snapshots = SimpleNamespace(get_account=lambda key: saved if key == saved.snapshot_id else None)
    policies = SimpleNamespace(get_current=lambda: SimpleNamespace(
        policy_id="risk_policy_synthetic", version=2, created_at=NOW,
        is_system_default=False, correlation_max_absolute=D("0.85"),
    ))
    readers = iter((relative, missing_relative))

    async def read(*args):
        return await next(readers).compare_pair(*args)

    compare = AsyncMock(side_effect=read)
    held_pair = HeldPositionRiskService(snapshots, relative._instruments, clock, policies, compare)
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(held_position_risk=held_pair))
    app.include_router(portfolio_router)
    payload = HeldPairRiskInput(**body.model_dump(), snapshot_id=saved.snapshot_id).model_dump()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        path = "/api/portfolio/risk/held-pair"
        for invalid in ({"snapshot_id": "unknown"}, {"benchmark_id": body.instrument_id}):
            assert (await client.post(path, json=payload | invalid)).status_code == 409
        compare.assert_not_awaited()
        provider.get_bars.assert_not_called()
        response = await client.post(path, json=payload)
        assert response.headers["cache-control"] == "no-store"
        result = response.json()["data"]
        assert result["scope"] == payload and result["correlation"] == "1"
        assert result["aligned_observations"] == 20
        assert result["policy"]["above_limit"] is True and result["execution_effect"] is False
        incomplete = (await client.post(path, json=payload)).json()["data"]
        assert incomplete["correlation"] is None and incomplete["policy"]["above_limit"] is None
        assert incomplete["market_evidence"]["benchmark"]["missing_dates"] == ["2026-10-22"]
    notes.revision_by_id.assert_not_called()


@pytest.mark.asyncio
async def test_held_portfolio_weights_all_pairs_and_keeps_available_pairs_after_gap():
    relative, _, provider, notes, _, calls, clock = service()
    third = replace(SUBJECT, instrument_id="equity:US:THIRD", symbol="THIRD")
    instruments = {item.instrument_id: item for item in (SUBJECT, BENCHMARK, third)}
    read = provider.get_bars.side_effect
    missing = False

    async def adjusted(instrument, **kwargs):
        result = await read(instrument, **kwargs)
        price = D(100)
        rows = []
        for index, bar in enumerate(result.value.bars):
            if index:
                up = (index % 2 == 1) != (instrument == third)
                price *= D("1.1") if up else D("0.9")
            rows.append(replace(bar, open=price, high=price, low=price, close=price))
        if missing and instrument == third:
            rows.pop()
        return replace(result, value=replace(result.value, bars=tuple(rows)))

    provider.get_bars.side_effect = adjusted

    @contextmanager
    def uow():
        yield SimpleNamespace(instruments=SimpleNamespace(get_by_id=instruments.get))

    saved = snapshot(
        account_as_of=NOW, fetched_at=NOW,
        positions=tuple(
            replace(holding(item), market_value=D(value))
            for item, value in zip(instruments.values(), (100, 200, 300), strict=True)
        ),
    )
    other = snapshot(
        snapshot_id="snapshot_portfolio_other", account_ref="synthetic-other",
        provider=VendorId.MOOMOO, account_as_of=NOW - timedelta(days=1), fetched_at=NOW,
        positions=(replace(holding(SUBJECT), market_value=D(200)),),
    )
    snapshots = {row.snapshot_id: row for row in (saved, other)}
    service_for_portfolio = HeldPositionRiskService(
        SimpleNamespace(get_account=snapshots.get, get_accounts=lambda ids: {
            key: snapshots[key] for key in ids if key in snapshots
        }),
        uow, clock, SimpleNamespace(get_current=lambda: SimpleNamespace(
            version=2, created_at=NOW, is_system_default=False, correlation_max_absolute=D("0.85"),
        )), relative.compare_pair, read_group=relative.read_group,
    )
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(
        held_position_risk=service_for_portfolio,
    ))
    app.include_router(portfolio_router)
    path = "/api/portfolio/risk/held-portfolio"
    payload = {"snapshot_id": saved.snapshot_id, "market": "US", "window": 20}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post(path, json={**payload, "market": "A_SHARE"})).status_code == 409
        assert not calls
        response = await client.post(path, json=payload)
        assert response.headers["cache-control"] == "no-store"
        data = response.json()["data"]
        assert data["scope"] == payload and data["execution_effect"] is False
        assert len(calls) == 3 and len(data["pairs"]) == 3
        assert abs(D(data["weighted_correlation"]) - D(-7) / 11) < D("1e-26")
        assert D(data["above_limit_pair_weight_percent"]) == 100
        missing = True
        incomplete = (await client.post(path, json=payload)).json()["data"]
        assert incomplete["weighted_correlation"] is None
        assert incomplete["above_limit_pair_weight_percent"] is None
        assert abs(D(incomplete["evaluated_pair_weight_percent"]) - D(200) / 11) < D("1e-25")
        assert sum(pair["correlation"] is not None for pair in incomplete["pairs"]) == 1
        sources = {item["instrument_id"]: item for item in incomplete["market_evidence"]["sources"]}
        assert sources[third.instrument_id]["missing_dates"] == ["2026-10-22"]
        identities = [
            {"snapshot_id": row.snapshot_id, "account_ref": row.account_ref,
             "provider": row.provider.value, "environment": row.environment.value}
            for row in (saved, other)
        ]
        combined = {"accounts": identities, "market": "US", "window": 20}
        calls.clear()
        duplicate = {**combined, "accounts": [identities[0]] * 2}
        assert (await client.post(path, json=duplicate)).status_code == 409
        wrong = {**combined, "accounts": [identities[0], {**identities[1], "account_ref": "wrong"}]}
        assert (await client.post(path, json=wrong)).status_code == 409
        assert not calls
        missing = False
        data = (await client.post(path, json=combined)).json()["data"]
        assert len(calls) == 3 and len(data["pairs"]) == 3
        assert data["scope"] == combined and data["snapshot_as_of"] is None
        assert data["market_values"][SUBJECT.instrument_id] == "300"
        assert data["position_sources"][SUBJECT.instrument_id] == [
            {"snapshot_id": saved.snapshot_id, "market_value": "100"},
            {"snapshot_id": other.snapshot_id, "market_value": "200"},
        ]
        assert abs(D(data["weighted_correlation"]) - D(-3) / 7) < D("1e-26")
        snapshots[other.snapshot_id] = replace(other, positions=(
            replace(other.positions[0], market_value=None),
        ))
        incomplete = (await client.post(path, json=combined)).json()["data"]
        assert incomplete["market_values"][SUBJECT.instrument_id] is None
        assert incomplete["weighted_correlation"] is None
        assert all(pair["correlation"] is not None for pair in incomplete["pairs"])
        snapshots[other.snapshot_id] = replace(other, positions=(), degraded=True, warning_codes=())
        incomplete = (await client.post(path, json=combined)).json()["data"]
        assert incomplete["incomplete_position_snapshots"] == [other.snapshot_id]
        assert incomplete["evaluated_pair_weight_percent"] is None
        assert incomplete["weighted_correlation"] is None
        assert incomplete["above_limit_pair_weight_percent"] is None
        assert incomplete["pairs"] == response.json()["data"]["pairs"]
        snapshots[other.snapshot_id] = replace(
            other, positions=(), degraded=True, warning_codes=("MOOMOO_OPEN_ORDERS_UNAVAILABLE",),
        )
        complete = (await client.post(path, json=combined)).json()["data"]
        assert complete["incomplete_position_snapshots"] == []
        assert complete["weighted_correlation"] == response.json()["data"]["weighted_correlation"]
    notes.revision_by_id.assert_not_called()


@pytest.mark.asyncio
async def test_order_book_is_explicit_and_preserves_unknown_source_time():
    market_time = NOW - timedelta(hours=4)
    relative, _, _, _, _, _, clock = service(now=market_time)
    saved = snapshot(
        account_as_of=market_time,
        fetched_at=market_time,
        positions=(replace(holding(SUBJECT), quantity=D(200)),),
    )
    session = MarketSession(
        market_time.date(),
        market_time + timedelta(hours=2),
        market_time - timedelta(hours=4),
    )
    read_book = AsyncMock(
        return_value=ReportedOrderBook(
            SUBJECT.instrument_id,
            "USD",
            market_time,
            VendorId.MOOMOO,
            ((D("12.15"), D("30")), (D("12.10"), D("70"))),
            ((D("12.17"), D("80")), (D("12.20"), D("90"))),
        )
    )
    held = HeldPositionRiskService(
        SimpleNamespace(get_account=lambda _: saved),
        relative._instruments,
        clock,
        SimpleNamespace(get_current=lambda: SimpleNamespace(created_at=market_time)),
        relative.compare_pair,
        us_calendar=SimpleNamespace(session_at=lambda _: session),
        read_order_book=read_book,
    )
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(held_position_risk=held))
    app.include_router(portfolio_router)
    body = {"snapshot_id": saved.snapshot_id, "instrument_id": SUBJECT.instrument_id}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        route = "/api/portfolio/risk/held-order-book"
        response = await client.post(route, json=body)
        data = response.json()["data"]
        assert response.headers["cache-control"] == "no-store"
        assert data["scope"] == body and data["execution_effect"] is False
        assert data["book"]["bids"] == [["12.15", "30"], ["12.10", "70"]]
        assert data["book"]["asks"] == [["12.17", "80"], ["12.20", "90"]]
        assert data["book"]["spread"] == "0.02" and data["book"]["source_as_of"] is None
        assert "sale" not in data["book"]
        assert (await client.post(route, json=body | {"sell_quantity": "201"})).status_code == 409
        assert (await client.post(route, json=body | {"sell_quantity": 125})).status_code == 422
        read_book.assert_awaited_once_with(SUBJECT)

        requested = body | {"sell_quantity": "125.0"}
        scenario = (await client.post(route, json=requested)).json()["data"]
        assert scenario["scope"] == requested and scenario["execution_effect"] is False
        assert scenario["book"]["source_as_of"] is None
        sale = scenario["book"]["sale"]
        assert (D(sale["displayed_shares_used"]), D(sale["unpriced_shares"])) == (D(100), D(25))
        assert (D(sale["displayed_proceeds"]), D(sale["displayed_average_price"])) == (
            D("1211.5"),
            D("12.115"),
        )
        assert sale["levels"] == [["12.15", "30"], ["12.10", "70"]]
        assert D(sale["difference_per_share"]) == D("0.035")
        assert abs(D(sale["difference_basis_points"]) - D("0.035") * 10000 / D("12.15")) < D(
            "1e-26"
        )

        request = body | {"sell_quantity": "60"}
        sale = (await client.post(route, json=request)).json()["data"]["book"]["sale"]
        assert sale["levels"] == [["12.15", "30"], ["12.10", "30"]]
        assert (sale["displayed_average_price"], sale["unpriced_shares"]) == ("12.125", "0")
        read_book.return_value = replace(read_book.return_value, asks=((D("12.14"), D(80)),))
        crossed = (await client.post(route, json=request)).json()["data"]
        assert crossed["book"]["spread"] is None and "sale" not in crossed["book"]
        assert "uncrossed" in crossed["gap"]
        clock.now.return_value = session.close_at
        closed = (await client.post(route, json=body)).json()["data"]
        assert closed["book"] is None
        assert read_book.await_count == 4


@pytest.mark.asyncio
async def test_held_liquidity_uses_reported_amounts_and_rejects_incomplete_sessions():
    relative, _, _, _, calendar, _, clock = service()
    saved = snapshot(account_as_of=NOW, fetched_at=NOW, positions=(holding(SUBJECT),))
    snapshots = SimpleNamespace(get_account=lambda key: saved if key == saved.snapshot_id else None)
    policies = SimpleNamespace(get_current=lambda: SimpleNamespace(
        policy_id="risk_policy_synthetic", version=2, created_at=NOW,
        is_system_default=False, liquidity_participation_max_percent=D("10"),
    ))
    incomplete = False

    async def turnover(instrument, sessions):
        assert instrument == SUBJECT
        assert len(sessions) == 20 and sessions[-1].close_at <= NOW
        rows = tuple((session.close_at, D(10000)) for session in sessions)
        return ReportedDailyTurnover(
            instrument.instrument_id, "USD", NOW, VendorId.MOOMOO, rows[1:] if incomplete else rows,
        )

    held = HeldPositionRiskService(
        snapshots, relative._instruments, clock, policies, relative.compare_pair,
        us_calendar=calendar, read_turnover=turnover,
    )
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(held_position_risk=held))
    app.include_router(portfolio_router)
    body = {"snapshot_id": saved.snapshot_id, "instrument_id": SUBJECT.instrument_id}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        route = "/api/portfolio/risk/held-liquidity"
        response = await client.post(route, json=body)
        assert response.headers["cache-control"] == "no-store"
        result = response.json()["data"]
        assert result["scope"] == body and result["average_daily_turnover"] == "10000"
        assert result["participation_percent"] == "10" and result["above_limit"] is False
        assert len(result["market_evidence"]["sessions"]) == 20
        incomplete = True
        result = (await client.post(route, json=body)).json()["data"]
        assert result["market_value"] == "1000"
        assert result["participation_percent"] is None and result["above_limit"] is None


@pytest.mark.asyncio
async def test_before_close_excludes_unfinished_session_and_bad_calendar_never_calls_provider():
    instance, body, provider, _, calendar, calls, _ = service(now=NOW - timedelta(hours=3))
    result = await instance.compare("revision_synthetic", body)
    assert result["end_date"] == "2026-10-21"
    assert all(kwargs["end"] == date(2026, 10, 21) for _, kwargs in calls)
    provider.get_bars.reset_mock()
    calendar.previous_session = lambda day: None
    result = await instance.compare("revision_synthetic", body)
    assert "EXCHANGE_CALENDAR_UNAVAILABLE" in result["warning_codes"]
    provider.get_bars.assert_not_called()


@pytest.mark.asyncio
async def test_exact_revision_pair_and_full_coverage_rejected_before_sources():
    instance, body, provider, notes, *_ = service()
    for invalid in (
        body.model_copy(update={"benchmark_id": body.instrument_id}),
        body.model_copy(update={"benchmark_id": "equity:A_SHARE:600001"}),
        body.model_copy(update={"instrument_id": "equity:US:OTHER"}),
    ):
        with pytest.raises(DataContractError):
            await instance.compare("revision_synthetic", invalid)
    notes.revision_by_id.return_value.coverage = NoteCoverage.SUMMARY_ONLY
    with pytest.raises(DataContractError):
        await instance.compare("revision_synthetic", body)
    provider.get_bars.assert_not_called()


@pytest.mark.asyncio
async def test_api_decimal_strings_no_store_and_closed_input_schema():
    instance, body, _, notes, _, calls, _ = service()
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(note_relative_strength=instance))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/note-desk/revision_synthetic/relative-strength", json=body.model_dump()
        )
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        data = response.json()["data"]
        assert data["subject"]["change_percent"] == "20.000000"
        assert data["difference_percentage_points"] == "0.000000"
        observed_at = NOW - timedelta(days=3, hours=5)
        notes.revision_by_id.return_value.observed_at = observed_at
        notes.revision_by_id.return_value.related_provider_codes = (f"US.{SUBJECT.symbol}",)
        notes.get.return_value.primary_instrument_id = BENCHMARK.instrument_id
        with instance._instruments() as uow:
            uow.instruments.find_by_symbol.return_value = (SUBJECT,)
        historical = await client.post(
            "/api/note-desk/revision_synthetic/relative-strength",
            params={"at_note_observation": "true"}, json=body.model_dump(),
        )
        assert historical.status_code == 200
        older = historical.json()["data"]
        assert older["window_anchor"] == "NOTE_OBSERVED_AT"
        assert older["as_of"] == observed_at.isoformat()
        assert older["end_date"] == "2026-10-16"  # The note's Monday session was still open.
        assert older["status"] == "AVAILABLE" and older["required_closes"] == 21
        closes = older["session_closes"]
        assert [row["session_date"] for row in closes] == older["session_dates"]
        assert closes[-1]["close_at"] == older["end_close_at"]
        assert closes[0]["subject_close"] == older["subject"]["start_close"]
        assert all(call[1]["as_of"] == observed_at for call in calls[-2:])
        for payload in [
            body.model_dump() | {"window": 21},
            body.model_dump() | {"window": "20"},
            body.model_dump() | {"as_of": NOW.isoformat()},
        ]:
            assert (
                await client.post(
                    "/api/note-desk/revision_synthetic/relative-strength", json=payload
                )
            ).status_code == 422
