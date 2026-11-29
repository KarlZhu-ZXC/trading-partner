"""Simultaneous funding, identity and degradation gates using synthetic accounts."""

from dataclasses import replace
from datetime import timedelta
from decimal import getcontext, localcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import (
    NOW,
    ONE,
    TWO,
    D,
    buy,
    holding,
    payload,
    service_fixture,
    snapshot,
)

from application.dto.portfolio_budget import PortfolioBudgetPreviewInput
from domain.common.enums import Market, VendorId
from domain.common.errors import DataContractError
from domain.portfolio.budget_preview import calculate_budget_preview
from domain.portfolio.enums import AccountOpenOrderSide, AccountOpenOrderStatus, AccountPositionSide
from domain.portfolio.models import AccountOpenOrder
from interfaces.console.portfolio_budget_api import router


def calculate(*buys, account=None):
    return calculate_budget_preview(account or snapshot(), buys or (buy(),), now=NOW)


def test_combined_cash_deficit_and_one_joint_nav_preserve_all_assets():
    account = snapshot()
    result = calculate(buy(price="120"), buy(TWO, "60", "20"))
    assert result["revalued_nav"] == D("10400")
    assert result["total_allocated"] == D("2400")
    assert result["residual_cash"] == D("-900")
    assert result["funding_status"] == "EXCEEDS_BOOK_CASH"
    assert "COMBINED_BUYS_EXCEED_BOOK_CASH" in result["warning_codes"]
    # Each buy alone fits; their joint budget must not reuse cash twice.
    assert all(
        calculate(b)["funding_status"] == "WITHIN_BOOK_CASH"
        for b in (buy(price="120"), buy(TWO, "60", "20"))
    )
    other_assets = (
        account.net_assets - account.cash - sum(p.market_value for p in account.positions)
    )
    assert (
        other_assets
        + result["residual_cash"]
        + sum(row["after"]["market_value"] for row in result["assets"])
        == result["revalued_nav"]
    )
    assert result["assets"][0]["before"]["market_value"] == D("1200")
    assert result["assets"][1]["before"]["market_value"] == D("1200")
    assert result["execution_effect"] is False


def test_saved_buy_overlap_is_account_local_and_does_not_reserve_cash():
    order = AccountOpenOrder(
        "working",
        ONE.instrument_id,
        AccountOpenOrderSide.BUY,
        AccountOpenOrderStatus.PARTIAL,
        D("4"),
        D("1"),
        D("99"),
        NOW,
        single_limit_verified=True,
    )
    account = snapshot(
        open_orders=(
            order,
            order,
            replace(order, provider_order_id="future", submitted_at=NOW + timedelta(seconds=1)),
            replace(
                order,
                provider_order_id="sell",
                instrument_id=TWO.instrument_id,
                side=AccountOpenOrderSide.SELL,
            ),
            replace(
                order,
                provider_order_id="filled",
                instrument_id=TWO.instrument_id,
                filled_quantity=order.quantity,
            ),
        )
    )
    buys = (buy(quantity="1"), buy(TWO, "50", "1"))
    result = calculate(*buys, account=account)
    assert result["observed_open_buy_instruments"] == [ONE.instrument_id]
    assert result["observed_open_buy_count"] == 1
    assert result["observed_open_buy_orders"] == [
        {
            "snapshot_id": account.snapshot_id,
            "provider_order_id": "working",
            "instrument_id": ONE.instrument_id,
            "quantity": D("4"),
            "filled_quantity": D("1"),
            "remaining_quantity": D("3"),
            "status": "partial",
            "limit_price": D("99"),
            "remaining_limit_notional": D("297"),
            "price_currency": "USD",
            "submitted_at": NOW,
        }
    ]
    assert result["residual_cash"] == calculate(*buys)["residual_cash"]
    other = replace(order, provider_order_id="other-buy", instrument_id=TWO.instrument_id)
    option = replace(
        order, provider_order_id="option-buy", instrument_id="option:US:BUD1261120C00100000",
    )
    extra = calculate(buys[0], account=replace(account, open_orders=(order, other, option)))
    assert extra["observed_open_buy_instruments"] == [ONE.instrument_id]
    assert extra["account_open_buy_summary"] == {
        "observed_count": 3, "priced_count": 2, "priced_limit_notional": D("594"),
    }
    assert extra["residual_cash"] == calculate(buys[0])["residual_cash"]
    untyped = replace(
        account, provider=VendorId.MOOMOO,
        open_orders=(replace(order, single_limit_verified=False),),
        warning_codes=("ASSET_TYPE_ASSUMED_EQUITY",),
    )
    untyped_result = calculate(*buys, account=untyped)
    assert untyped_result["observed_open_buy_orders"] == []
    assert untyped_result["account_open_buy_summary"] == {
        "observed_count": 1, "priced_count": 0, "priced_limit_notional": None,
    }
    moomoo = replace(untyped, open_orders=(order, replace(other, single_limit_verified=False)))
    moomoo_result = calculate(*buys, account=moomoo)
    assert moomoo_result["observed_open_buy_orders"] == result["observed_open_buy_orders"]
    assert moomoo_result["account_open_buy_summary"] == {
        "observed_count": 2, "priced_count": 1, "priced_limit_notional": D("297"),
    }
    assert moomoo_result["residual_cash"] == untyped_result["residual_cash"]
    old = replace(order, single_limit_verified=False)
    legacy = calculate(*buys, account=replace(account, open_orders=(old,)))
    assert legacy["observed_open_buy_orders"][0]["remaining_limit_notional"] is None
    assert legacy["account_open_buy_summary"]["priced_limit_notional"] is None
    assert not calculate(*buys, account=replace(account, fetched_at=NOW + timedelta(hours=1)))[
        "observed_open_buy_instruments"
    ]
    conflicting = replace(
        account, open_orders=(order, replace(order, side=AccountOpenOrderSide.SELL))
    )
    conflict_result = calculate(*buys, account=conflicting)
    assert not conflict_result["observed_open_buy_orders"]
    assert "MATCHING_OPEN_ORDER_RECORDS_CONFLICT" in conflict_result["warning_codes"]
    bounded = replace(
        account,
        open_orders=tuple(
            replace(order, provider_order_id=f"open-{i}", limit_price=None, submitted_at=None,
                    single_limit_verified=False)
            for i in range(23)
        ),
    )
    many = calculate(*buys, account=bounded)
    assert (many["observed_open_buy_count"], len(many["observed_open_buy_orders"])) == (23, 20)
    assert many["observed_open_buy_orders"][0]["limit_price"] is None
    assert many["observed_open_buy_orders"][0]["remaining_limit_notional"] is None
    assert many["observed_open_buy_orders"][0]["submitted_at"] is None
    for reported, remaining in ((True, D("4")), (False, None), (None, None)):
        pending = replace(
            order,
            status=AccountOpenOrderStatus.PENDING,
            filled_quantity=D("0"),
            filled_quantity_reported=reported,
            limit_price=D("0"),
            single_limit_verified=False,
        )
        result = calculate(*buys, account=replace(account, open_orders=(pending,)))
        detail = result["observed_open_buy_orders"][0]
        assert detail["filled_quantity"] == (D("0") if reported else None)
        assert detail["remaining_quantity"] == remaining
        assert detail["limit_price"] is None
    unknown_fill = replace(order, filled_quantity=D(0), filled_quantity_reported=None)
    assert calculate(*buys, account=replace(account, open_orders=(unknown_fill,)))[
        "observed_open_buy_orders"
    ][0]["remaining_limit_notional"] is None


@pytest.mark.parametrize(
    ("cash", "warnings", "basis", "funding"),
    [
        (
            "0",
            ("MOOMOO_CASH_MATCHES_NATIVE_FIELD",),
            "NATIVE_CURRENCY_CONFIRMED",
            "EXCEEDS_BOOK_CASH",
        ),
        (
            "0",
            ("MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE",),
            "MOOMOO_DISPLAY_CASH",
            "EXCEEDS_BOOK_CASH",
        ),
        ("0", (), "MOOMOO_DISPLAY_CASH", "EXCEEDS_BOOK_CASH"),
        (None, (), "UNAVAILABLE", "UNKNOWN"),
    ],
)
def test_budget_distinguishes_cash_basis_and_keeps_reported_credit_separate(
    cash, warnings, basis, funding
):
    account = snapshot(
        provider=VendorId.MOOMOO,
        cash=D(cash) if cash is not None else None,
        buying_power=D("10000"),
        margin_used=D("0"),
        warning_codes=warnings,
    )
    result = calculate(buy(quantity="1"), account=account)
    assert result["account"]["cash_basis"] == basis
    assert result["account"]["buying_power"] == D("10000")
    assert result["account"]["margin_used"] == D("0")
    assert result["funding_status"] == funding


def test_same_asset_buys_aggregate_once_and_other_holdings_stay_at_snapshot_value():
    result = calculate(buy(price="120", quantity="2"), buy(price="120.00", quantity="3"))
    assert result["revalued_nav"] == D("10200")
    assert result["total_allocated"] == D("600")
    assert len(result["assets"]) == 2
    selected, unchanged = result["assets"]
    assert selected["quantity_added"] == D("5")
    assert selected["after"]["quantity"] == D("15")
    assert unchanged["before"] == unchanged["after"]
    with pytest.raises(DataContractError):
        calculate(buy(price="100"), buy(price="101"))


def test_empty_covered_account_and_exact_decimal_cash():
    result = calculate(
        buy(price="0.123456789012", quantity="3"),
        account=snapshot(positions=(), cash=D("0.370370367036")),
    )
    assert result["total_allocated"] == D("0.370370367036")
    assert result["residual_cash"] == D("0")
    assert result["assets"][0]["before"]["quantity"] == D("0")


@pytest.mark.parametrize("ambient_precision", [6, 28])
def test_sparse_source_exponents_preserve_cents_and_added_shares(ambient_precision):
    position = replace(holding(), quantity=D("1E+120"), market_value=D("1E+120"))
    account = snapshot(net_assets=D("2E+120"), cash=D("1E+120"), positions=(position,))
    with localcontext() as ambient:
        ambient.prec = ambient_precision
        result = calculate(buy(price="1", quantity="1"), buy(TWO, "0.01", "1"), account=account)
        assert getcontext().prec == ambient_precision
    assert result["status"] == "CALCULATED"
    assert result["revalued_nav"] == D("2E+120")
    assert result["total_allocated"] == D("1.01")
    assert result["residual_cash"] == D("9" * 119 + "8.99")
    assert result["assets"][0]["after"]["quantity"] == D("1" + "0" * 119 + "1")
    assert result["assets"][0]["after"]["market_value"] == D("1" + "0" * 119 + "1")
    assert result["assets"][1]["after"]["market_value"] == D("0.01")
    with localcontext() as verification:
        verification.prec = 150
        assert result["residual_cash"] + result["total_allocated"] == account.cash
        assert (
            result["residual_cash"] + sum(row["after"]["market_value"] for row in result["assets"])
        ) == result["revalued_nav"]


@pytest.mark.parametrize(
    "change,code",
    [
        ({"net_assets": None}, "NET_ASSETS_UNAVAILABLE"),
        ({"warning_codes": ("UNREVIEWED_WARNING",)}, "POSITION_COVERAGE_UNKNOWN"),
        ({"degraded": True}, "POSITION_COVERAGE_UNKNOWN"),
        ({"provider": VendorId.MANUAL_CSV}, "POSITION_COVERAGE_UNKNOWN"),
        (
            {"positions": (replace(holding(), market_value=None),)},
            "POSITION_MARKET_VALUE_UNAVAILABLE",
        ),
        ({"positions": (replace(holding(), currency="EUR"),)}, "CURRENCY_MISMATCH_NO_FX"),
        (
            {"positions": (replace(holding(), side=AccountPositionSide.SHORT),)},
            "SHORT_POSITION_OUT_OF_SCOPE",
        ),
        ({"fetched_at": NOW + timedelta(seconds=1)}, "ACCOUNT_SNAPSHOT_IN_FUTURE"),
        (
            {"positions": (replace(holding(), market_price_at=NOW + timedelta(seconds=1)),)},
            "ACCOUNT_SNAPSHOT_IN_FUTURE",
        ),
        ({"net_assets": D("0")}, "REVALUED_NAV_OR_MARKET_VALUE_INVALID"),
    ],
)
def test_unknown_or_incompatible_facts_never_report_budget_available(change, code):
    result = calculate(account=snapshot(**change))
    assert result["status"] == "UNAVAILABLE"
    assert result["funding_status"] == "UNKNOWN"
    assert result["residual_cash"] is None
    assert result["assets"] == []
    assert code in result["warning_codes"]


def test_missing_cash_keeps_concentrations_but_funding_unknown():
    result = calculate(account=snapshot(cash=None))
    assert result["status"] == result["funding_status"] == "UNKNOWN"
    assert result["assets"] and result["total_allocated"] == D("1000")
    assert result["residual_cash"] is None


def test_assumed_equity_mapping_cannot_prove_etf_absence():
    result = calculate(
        buy(TWO),
        account=snapshot(positions=(holding(),), warning_codes=("ASSET_TYPE_ASSUMED_EQUITY",)),
    )
    assert result["funding_status"] == "UNKNOWN"
    assert "POSITION_COVERAGE_UNKNOWN" in result["warning_codes"]


def test_a_share_units_remain_theoretical_and_us_fractional_buys_reject():
    cn = replace(
        ONE,
        instrument_id="equity:A_SHARE:600001",
        symbol="600001",
        market=Market.A_SHARE,
        currency="CNY",
    )
    result = calculate(buy(cn, quantity="1.5"), account=snapshot(base_currency="CNY", positions=()))
    assert result["status"] == "THEORETICAL_ONLY"
    assert result["assets"][0]["trade_unit_basis"] == "A_SHARE_ACTION_UNIT_UNKNOWN"
    for price, quantity in (("1", "0.5"), ("NaN", "1"), ("1e99", "1"), ("-1", "1"), ("1", "0")):
        with pytest.raises(DataContractError):
            buy(price=price, quantity=quantity)
    with pytest.raises(DataContractError):
        calculate_budget_preview(snapshot(), (), now=NOW)
    with pytest.raises(DataContractError):
        calculate(buy(), buy(), buy(), buy())


def test_service_reads_exact_identity_local_catalog_and_never_writes():
    service, snapshots, uow = service_fixture()
    assert service.context()["accounts"][0]["snapshot_id"] == "snapshot_budget_synthetic"
    assert len(service.instruments("BUD", Market.US)["items"]) == 2
    result = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    assert result["inputs"][0]["quantity"] == D("2")
    snapshots.append_account.assert_not_called()
    uow.instruments.upsert_instrument.assert_not_called()
    for change in ({"environment": "manual"}, {"account_ref": "other"}, {"provider": "moomoo"}):
        with pytest.raises(DataContractError):
            service.preview(PortfolioBudgetPreviewInput.model_validate(payload(**change)))
    snapshots.get_account.return_value = snapshot(snapshot_id="different-snapshot")
    with pytest.raises(DataContractError, match="exact saved account identity"):
        service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    snapshots.get_account.return_value = snapshot()
    uow.instruments.get_by_id.side_effect = lambda _: TWO
    with pytest.raises(DataContractError, match="exact local instrument"):
        service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))


@pytest.mark.asyncio
async def test_api_decimal_strings_identity_errors_and_no_store():
    service, snapshots, _ = service_fixture()
    snapshots.latest_accounts.return_value = (
        snapshot(positions=(holding(), replace(holding(TWO), currency="EUR"))),
    )
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic") as client:
        context = await client.get("/api/portfolio/budget/context")
        assert context.status_code == 200
        assert context.headers["cache-control"] == "no-store"
        assert context.json()["data"]["accounts"][0]["cash"] == "1500"
        assert "held_instruments" not in context.json()["data"]["accounts"][0]
        with_holdings = await client.get(
            "/api/portfolio/budget/context", params={"include_holdings": "true"},
        )
        held = with_holdings.json()["data"]["accounts"][0]["held_instruments"]
        assert [item["instrument_id"] for item in held] == [ONE.instrument_id]
        search = await client.get(
            "/api/portfolio/budget/instruments", params={"query": "BUD", "market": "US"}
        )
        assert search.status_code == 200 and len(search.json()["data"]["items"]) == 2
        result = await client.post("/api/portfolio/budget/preview", json=payload())
        assert result.status_code == 200
        assert result.json()["data"]["total_allocated"] == "200"
        invalid = await client.post(
            "/api/portfolio/budget/preview", json=payload(environment="manual")
        )
        assert invalid.status_code == 409
        for items in (
            [],
            [{"instrument_id": ONE.instrument_id, "price": 100, "quantity": "1"}],
            [{"instrument_id": ONE.instrument_id, "price": "NaN", "quantity": "1"}],
        ):
            invalid = await client.post("/api/portfolio/budget/preview", json=payload(items=items))
            assert invalid.status_code == 422


@pytest.mark.asyncio
async def test_reference_currency_uses_only_public_rates_and_keeps_missing_cash_unknown():
    from application.ports.http_transport import HttpResponse
    from infrastructure.providers.cross_asset.ecb_reference_rates import EcbReferenceReader

    body = b"""<e:Envelope xmlns:e="http://www.gesmes.org/xml/2002-08-01"
      xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><Cube>
      <Cube time="2026-10-23"><Cube currency="USD" rate="1.25"/>
      <Cube currency="CNY" rate="8"/></Cube>
      </Cube></e:Envelope>"""
    transport = AsyncMock()
    transport.send.return_value = HttpResponse(200, {}, body)
    clock = SimpleNamespace(now=lambda: NOW)
    service, snapshots, _ = service_fixture()
    service._read_fx = EcbReferenceReader(transport, clock, 5).read
    snapshots.get_account.return_value = snapshot(cash=None)
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        path = "/api/portfolio/budget/reference-currency/CNY"
        response = await client.post(path, json=payload())
        assert response.status_code == 200
        result = response.json()["data"]
        assert result["amounts"]["total_allocated"] == "1280.00"
        assert result["amounts"]["residual_cash"] is None
        assert result["rate_date"] == "2026-10-23" and result["execution_effect"] is False
        request = transport.send.await_args.args[0]
        assert request.params == {} and request.body is None and request.method == "GET"
        hkd_path = path.replace("CNY", "HKD")
        assert (await client.post(hkd_path, json=payload())).status_code == 409
        transport.send.return_value = HttpResponse(
            200,
            {},
            body.replace(
                b'<Cube currency="CNY"', b'<Cube currency="HKD" rate="10"/><Cube currency="CNY"'
            ),
        )
        hkd = await client.post(hkd_path, json=payload())
        assert hkd.status_code == 200
        assert hkd.json()["data"]["amounts"]["total_allocated"] == "1600.00"
        transport.send.return_value = HttpResponse(
            200, {}, body.replace(b"2026-10-23", b"2025-10-23")
        )
        assert (await client.post(path, json=payload())).status_code == 409
