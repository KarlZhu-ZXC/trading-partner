"""Synthetic note adjustment scenarios; no provider calls or durable writes."""

from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from application.services.note_position_preview_service import (
    NotePositionPreviewService,
    cited_position_sources,
)
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage
from domain.instruments.models import Instrument
from domain.portfolio.enums import AccountEnvironment, AccountPositionSide
from domain.portfolio.models import AccountPosition, AccountSnapshot
from domain.portfolio.position_preview import calculate_position_preview
from interfaces.console.note_position_api import router

D = Decimal
NOW = datetime(2026, 10, 22, tzinfo=UTC)
INSTRUMENT = Instrument(
    "equity:US:DEMO",
    "DEMO",
    "Synthetic",
    Market.US,
    "NASDAQ",
    "USD",
    "America/New_York",
    AssetType.EQUITY,
)


def snapshot(quantity="100", **overrides):
    position = (
        AccountPosition(
            INSTRUMENT.instrument_id,
            AccountPositionSide.LONG,
            D(quantity),
            D(quantity),
            None,
            None,
            D("100"),
            NOW,
            D(quantity) * 100,
            None,
            None,
            "USD",
        )
        if quantity != "0"
        else None
    )
    base = AccountSnapshot(
        "snapshot_demo",
        "synthetic",
        VendorId.SCHWAB,
        AccountEnvironment.REAL,
        "USD",
        NOW,
        NOW,
        D("30000"),
        None,
        D("100000"),
        None,
        (position,) if position else (),
        (),
        False,
        (),
    )
    return replace(base, **overrides)


def calculate(account=None, price="100", target="5", stress="80", instrument=INSTRUMENT):
    return calculate_position_preview(
        account or snapshot(),
        instrument,
        price=D(price),
        target_percent=D(target),
        stress_price=D(stress) if stress is not None else None,
        now=NOW,
    )


@pytest.mark.parametrize(
    ("quantity", "price", "target", "expected"),
    [
        ("0", "100", "5", ("100000", "50", "50", "25000", "0", "1000")),
        ("100", "100", "15", ("100000", "50", "150", "25000", "2000", "3000")),
        ("100", "100", "5", ("100000", "-50", "50", "35000", "2000", "1000")),
        ("100", "120", "20", ("102000", "70", "170", "21600", "4000", "6800")),
        ("100", "100", "10", ("100000", "0", "100", "30000", "2000", "2000")),
    ],
)
def test_selected_synthetic_examples_conserve_value(quantity, price, target, expected):
    account = snapshot(quantity)
    result = calculate(account, price, target)
    assert (
        result["revalued_nav"],
        result["delta_quantity"],
        result["after"]["quantity"],
        result["after"]["cash"],
        result["before"]["stress_loss"],
        result["after"]["stress_loss"],
    ) == tuple(map(D, expected))
    other = account.net_assets - account.cash - D(quantity) * 100
    assert (
        other + result["after"]["cash"] + result["after"]["market_value"] == result["revalued_nav"]
    )
    assert result["execution_effect"] is False


def test_optional_stress_zero_and_invalid_inputs():
    assert calculate(stress=None)["after"]["stress_loss"] is None
    assert calculate(stress="0")["after"]["stress_loss"] == D("5000")
    for arguments in (
        {"stress": "101"},
        {"stress": "-1"},
        {"price": "0"},
        {"target": "101"},
        {"price": "NaN"},
    ):
        with pytest.raises(DataContractError):
            calculate(**arguments)


def test_cash_limits_sellability_and_fractional_residual_are_not_clipped():
    result = calculate(snapshot(cash=D("1")), target="99")
    assert result["after"]["cash"] < 0
    assert result["delta_quantity"] == D("890")
    assert "EXCEEDS_BOOK_CASH_NO_FINANCING" in result["warning_codes"]
    account = snapshot("100.5")
    account = replace(account, positions=(replace(account.positions[0], sellable_quantity=D("2")),))
    result = calculate(account, target="0")
    assert result["after"]["quantity"] == D("0.5")
    assert "RESIDUAL_SHARES_NOT_LIQUIDATED" in result["warning_codes"]
    assert "EXCEEDS_SELLABLE_QUANTITY" in result["warning_codes"]
    account = replace(account, positions=(replace(account.positions[0], sellable_quantity=None),))
    assert "SELLABLE_QUANTITY_UNKNOWN" in calculate(account)["warning_codes"]


def test_unknown_a_share_unit_keeps_theoretical_only():
    instrument = replace(
        INSTRUMENT,
        instrument_id="equity:A_SHARE:688001",
        symbol="688001",
        market=Market.A_SHARE,
        currency="CNY",
        exchange="SSE",
    )
    result = calculate(snapshot("0", base_currency="CNY"), instrument=instrument)
    assert result["theoretical_delta_value"] == D("5000")
    assert result["delta_quantity"] is None
    assert result["after"]["quantity"] is None
    assert result["status"] == "THEORETICAL_ONLY"


@pytest.mark.parametrize(
    "change,warning",
    [
        ({"net_assets": None}, "NET_ASSETS_UNAVAILABLE"),
        ({"base_currency": "CNY"}, "CURRENCY_MISMATCH_NO_FX"),
        ({"warning_codes": ("SCHWAB_UNSUPPORTED_ASSET_TYPE",)}, "POSITION_COVERAGE_UNKNOWN"),
        ({"provider": VendorId.MANUAL_CSV}, "POSITION_COVERAGE_UNKNOWN"),
    ],
)
def test_incompatible_or_incomplete_facts_never_become_zero(change, warning):
    result = calculate(snapshot(**change))
    assert result["status"] == "UNAVAILABLE"
    assert result["delta_quantity"] is None
    assert warning in result["warning_codes"]


def test_missing_cash_is_independent_but_missing_value_and_short_block():
    result = calculate(snapshot(cash=None))
    assert result["after"]["quantity"] == 50
    assert result["after"]["cash"] is None
    for change in ({"market_value": None}, {"side": AccountPositionSide.SHORT}):
        account = snapshot()
        result = calculate(replace(account, positions=(replace(account.positions[0], **change),)))
        assert result["delta_quantity"] is None


def test_stale_and_unknown_orders_are_disclosed_without_extra_cash_reservation():
    result = calculate(
        snapshot(
            account_as_of=NOW - timedelta(days=3), warning_codes=("SCHWAB_OPEN_ORDERS_UNAVAILABLE",)
        )
    )
    assert result["after"]["cash"] == 35000
    assert "ACCOUNT_SNAPSHOT_OLDER_THAN_24H" in result["warning_codes"]
    assert "OPEN_ORDER_COVERAGE_UNKNOWN" in result["warning_codes"]


def service():
    notes = Mock()
    notes.revision_by_id.return_value = SimpleNamespace(
        note_id="note_demo", coverage=NoteCoverage.FULL, observed_at=NOW, related_provider_codes=(),
    )
    notes.get.return_value = SimpleNamespace(
        source="MOOMOO_NOTE", primary_instrument_id=INSTRUMENT.instrument_id
    )
    accounts = Mock()
    accounts.latest_accounts.return_value = (snapshot(),)
    accounts.get_account.return_value = snapshot()
    uow = Mock()
    uow.__enter__ = Mock(return_value=uow)
    uow.__exit__ = Mock(return_value=None)
    uow.instruments.get_by_id.return_value = INSTRUMENT
    return (
        NotePositionPreviewService(notes, accounts, lambda: uow, SimpleNamespace(now=lambda: NOW)),
        notes,
        accounts,
    )


def test_exact_revision_mapping_and_snapshot_are_read_only():
    subject, notes, accounts = service()
    context = subject.context("revision_demo")
    assert context["accounts"][0]["quantity"] == 100
    result = subject.preview(
        "revision_demo",
        snapshot_id="snapshot_demo",
        instrument_id=INSTRUMENT.instrument_id,
        price=D(100),
        target_percent=D(5),
        stress_price=None,
    )
    assert result["note_revision_id"] == "revision_demo"
    accounts.get_account.assert_called_once_with("snapshot_demo")
    accounts.append_account.assert_not_called()
    with pytest.raises(DataContractError):
        subject.preview(
            "revision_demo",
            snapshot_id="snapshot_demo",
            instrument_id="equity:US:OTHER",
            price=D(100),
            target_percent=D(5),
            stress_price=None,
        )
    notes.revision_by_id.return_value.coverage = NoteCoverage.SUMMARY_ONLY
    with pytest.raises(DataContractError):
        subject.context("revision_demo")
    notes.revision_by_id.return_value = None
    with pytest.raises(DataContractError):
        subject.context("missing")


@pytest.mark.asyncio
async def test_saved_snapshot_requires_the_exact_conclusion_reference_and_saved_account():
    subject, _, accounts = service()
    opening = NOW.isoformat()
    marker = f"笔记版本：revision_demo；标的：{INSTRUMENT.instrument_id}"
    a1 = (
        f"A1 仓位调整预览（个人可编辑记录）\n{marker}\n"
        "账户：synthetic / schwab / USD；环境：real\n"
        f"快照：snapshot_demo；账户截至：{opening}；读取时间：{opening}"
    )
    a3 = (
        f"A3 顺序分阶段仓位假设（个人可编辑记录，未执行）\n{marker}\n"
        "原始账户：schwab / 环境：real / synthetic / USD\n"
        f"原始快照：snapshot_demo；截至：{opening}；读取时间：{opening}；持仓覆盖：COMPLETE"
    )
    references = cited_position_sources(a1 + "\n\n" + a3, "revision_demo")
    assert len(references) == 1
    assert cited_position_sources(a1, "other_revision") == ()
    assert cited_position_sources(a1 + "\n\n" + a3.replace("/ USD", "/ EUR"), "revision_demo") == ()
    desk = Mock()
    desk.conclusion_position_source.side_effect = (
        (references[0], NOW, NOW),
        DataContractError("Unrelated snapshot"),
        (references[0], NOW, NOW),
    )
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(
        note_desk=desk, note_position_preview=subject,
    ))
    path = "/api/note-desk/revision_demo/conclusion-snapshot"
    params = {"journal_id": "journal_demo", "snapshot_id": "snapshot_demo",
              "cutoff_decision_id": "decision_demo"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(path, params=params)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["account"]["quantity"] == "100"
        assert "discussion_content" not in response.json()["data"]
        desk.conclusion_position_source.assert_called_once_with(
            "revision_demo", decision_id="decision_demo", journal_id="journal_demo",
            snapshot_id="snapshot_demo",
        )
        unrelated = await client.get(path, params={**params, "snapshot_id": "other"})
        assert unrelated.status_code == 409
        accounts.get_account.return_value = replace(snapshot(), account_ref="different")
        assert (await client.get(path, params=params)).status_code == 409
        accounts.get_account.return_value = snapshot()
        with pytest.raises(DataContractError):
            subject.saved_source(
                "revision_demo", references[0], saved_at=NOW - timedelta(seconds=1),
            )
    accounts.latest_accounts.assert_not_called()


@pytest.mark.asyncio
async def test_console_contract_decimal_strings_no_store_and_no_side_effects():
    subject, _, accounts = service()
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(note_position_preview=subject))
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    context = await client.get("/api/note-desk/revision_demo/position-context")
    assert context.status_code == 200
    assert context.json()["data"]["accounts"][0]["net_assets"] == "100000"
    cutoff = (NOW - timedelta(days=1)).date()
    older = replace(snapshot(), snapshot_id="snapshot_older", account_as_of=NOW - timedelta(days=1),
                    fetched_at=NOW - timedelta(days=1))
    accounts.latest_accounts.return_value = (older,)
    historical = await client.get(
        "/api/note-desk/revision_demo/position-context", params={"through": cutoff.isoformat()},
    )
    assert historical.status_code == 200 and historical.headers["cache-control"] == "no-store"
    assert historical.json()["data"]["through"] == cutoff.isoformat()
    assert historical.json()["data"]["accounts"][0]["snapshot_id"] == older.snapshot_id
    accounts.latest_accounts.assert_called_with(
        visible_through=datetime.combine(cutoff, time.max, UTC),
    )
    future = await client.get(
        "/api/note-desk/revision_demo/position-context",
        params={"through": (NOW + timedelta(days=1)).date().isoformat()},
    )
    assert future.status_code == 409
    body = {
        "snapshot_id": "snapshot_demo",
        "instrument_id": INSTRUMENT.instrument_id,
        "price": "100",
        "target_percent": "5",
        "stress_price": None,
    }
    response = await client.post("/api/note-desk/revision_demo/position-preview", json=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["data"]["after"]["cash"] == "35000"
    assert (
        await client.post(
            "/api/note-desk/revision_demo/position-preview", json={**body, "price": 100.1}
        )
    ).status_code == 422
    assert (
        await client.post(
            "/api/note-desk/revision_demo/position-preview", json={**body, "stress_price": "101"}
        )
    ).status_code == 409
    accounts.append_account.assert_not_called()


def test_orders_options_and_other_accounts_do_not_change_spot_arithmetic():
    from domain.portfolio.enums import AccountOpenOrderSide, AccountOpenOrderStatus
    from domain.portfolio.models import AccountOpenOrder

    account = snapshot()
    option = replace(
        account.positions[0],
        instrument_id="option:US:DEMO_CALL",
        quantity=D(1),
        market_value=D(1000),
    )
    order = AccountOpenOrder(
        "synthetic-order",
        INSTRUMENT.instrument_id,
        AccountOpenOrderSide.BUY,
        AccountOpenOrderStatus.PENDING,
        D(20),
        D(0),
        D(100),
        NOW,
    )
    account = replace(account, positions=(*account.positions, option), open_orders=(order,))
    result = calculate(account)
    assert result["after"]["cash"] == D(35000)
    assert result["after"]["stress_loss"] == D(1000)
    assert "OPEN_ORDERS_NOT_ASSUMED_FILLED" in result["warning_codes"]
    assert "OPTIONS_EXCLUDED_FROM_SPOT_SCENARIO" in result["warning_codes"]
    subject, _, accounts = service()
    accounts.get_account.return_value = account
    accounts.latest_accounts.return_value = (
        account,
        replace(account, account_ref="another", snapshot_id="snapshot_other"),
    )
    result = subject.preview(
        "revision_demo",
        snapshot_id="snapshot_demo",
        instrument_id=INSTRUMENT.instrument_id,
        price=D(100),
        target_percent=D(5),
        stress_price=D(80),
    )
    assert result["after"]["quantity"] == D(50)
    assert "OTHER_ACCOUNT_POSITIONS_EXCLUDED" in result["warning_codes"]


def test_position_context_uses_original_symbol_after_note_is_rebound():
    subject, notes, _ = service()
    notes.get.return_value.primary_instrument_id = "equity:US:NEW"
    notes.revision_by_id.return_value.related_provider_codes = (f"US.{INSTRUMENT.symbol}",)
    uow = subject._instruments()
    uow.instruments.find_by_symbol.return_value = (INSTRUMENT,)
    assert subject.context("revision_demo")["instrument_id"] == INSTRUMENT.instrument_id
    uow.instruments.find_by_symbol.return_value = ()
    with pytest.raises(DataContractError):
        subject.context("revision_demo")


def test_missing_mapping_snapshot_future_and_unknown_absence():
    subject, notes, accounts = service()
    notes.get.return_value.primary_instrument_id = None
    with pytest.raises(DataContractError):
        subject.context("revision_demo")
    subject, _, accounts = service()
    accounts.get_account.return_value = None
    with pytest.raises(DataContractError):
        subject.preview(
            "revision_demo",
            snapshot_id="missing",
            instrument_id=INSTRUMENT.instrument_id,
            price=D(100),
            target_percent=D(5),
            stress_price=None,
        )
    result = calculate(snapshot("0", warning_codes=("POSITIONS_INCOMPLETE",)))
    assert result["account"]["quantity"] is None
    assert result["delta_quantity"] is None
    result = calculate(
        snapshot(account_as_of=NOW + timedelta(days=1), fetched_at=NOW + timedelta(days=1))
    )
    assert result["status"] == "UNAVAILABLE"


def test_unknown_snapshot_degradation_fails_closed_but_known_caveats_keep_coverage():
    unknown = calculate(snapshot("0", degraded=True))
    assert unknown["status"] == "UNAVAILABLE" and unknown["account"]["quantity"] is None
    for code in ("NEW_MAPPING_PARTIAL", "UNRECOGNIZED_PROVIDER_WARNING"):
        result = calculate(snapshot(degraded=True, warning_codes=(code,)))
        assert result["status"] == "UNAVAILABLE"
        assert "POSITION_COVERAGE_UNKNOWN" in result["warning_codes"]
    result = calculate(
        snapshot(
            provider=VendorId.MOOMOO,
            degraded=True,
            warning_codes=(
                "MOOMOO_ZERO_QUANTITY_POSITION_OMITTED",
                "ASSET_TYPE_ASSUMED_EQUITY",
                "PRICE_TIME_IS_FETCH_TIME",
            ),
        )
    )
    assert result["status"] == "CALCULATED"


def test_assumed_equity_mapping_cannot_prove_etf_absence():
    instrument = replace(INSTRUMENT, instrument_id="etf:US:DEMO", asset_type=AssetType.ETF)
    account = snapshot(provider=VendorId.MOOMOO, warning_codes=("ASSET_TYPE_ASSUMED_EQUITY",))
    result = calculate(account, instrument=instrument)
    assert result["account"]["quantity"] is None
    assert result["account"]["positions_coverage"] == "UNKNOWN"
    assert result["status"] == "UNAVAILABLE"
    # An exact mapped ETF position is retained; no symbol-based fallback is used.
    exact = replace(
        account, positions=(replace(account.positions[0], instrument_id=instrument.instrument_id),)
    )
    assert calculate(exact, instrument=instrument)["after"]["quantity"] == D(50)


@pytest.mark.parametrize(
    "other_identity",
    [
        {"provider": VendorId.MOOMOO},
        {"environment": AccountEnvironment.MANUAL},
    ],
)
def test_other_account_identity_includes_provider_and_environment(other_identity):
    subject, _, accounts = service()
    first = snapshot()
    accounts.latest_accounts.return_value = (
        first,
        replace(first, snapshot_id="snapshot_other", **other_identity),
    )
    result = subject.preview(
        "revision_demo",
        snapshot_id="snapshot_demo",
        instrument_id=INSTRUMENT.instrument_id,
        price=D(100),
        target_percent=D(5),
        stress_price=None,
    )
    assert "OTHER_ACCOUNT_POSITIONS_EXCLUDED" in result["warning_codes"]
