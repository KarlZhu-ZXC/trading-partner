from dataclasses import replace
from datetime import timedelta
from decimal import Decimal as D
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import NOW, ONE, TWO, holding, snapshot
from pydantic import ValidationError
from test_fill_cycle_review import BUY, receipt

from application.dto.portfolio_diagnostics import PortfolioDiagnosticsInput
from application.services.portfolio_diagnostics import PortfolioDiagnostics
from domain.common.errors import DataContractError
from domain.portfolio.enums import AccountTransactionKind as Kind
from interfaces.console.portfolio_budget_api import router


def request(book, **options):
    account = dict(snapshot_id=book.snapshot_id, account_ref=book.account_ref,
                   provider=book.provider, environment=book.environment)
    return PortfolioDiagnosticsInput(account=account, **options)


def disclosure(weight="50", **changes):
    at = NOW - timedelta(days=1)
    return dict(
        fund_id=TWO.instrument_id, basis="ISSUER_PHYSICAL_EQUITY",
        source_url="https://issuer.example/dated-list", effective_at=at,
        published_at=at, observed_at=at,
        components=[
            dict(instrument_id=ONE.instrument_id, weight_pct=weight),
            dict(instrument_id="equity:US:OTHER", weight_pct="50"),
        ],
    ) | changes


def service(book, prior=None, trades=(), receipts=()):
    snapshots, ledger = Mock(), Mock()
    snapshots.get_account.return_value = book
    snapshots.latest_accounts.return_value = (prior,) if prior else ()
    ledger.list.return_value = trades
    ledger.list_coverage.return_value = receipts
    return PortfolioDiagnostics(snapshots, ledger, NS(now=lambda: NOW))


def test_buy_gaps_disclose_missing_inputs_and_conflicts_without_provider_ids():
    from domain.portfolio.enums import AccountOpenOrderSide, AccountOpenOrderStatus
    from domain.portfolio.models import AccountOpenOrder

    order = AccountOpenOrder("private-id", ONE.instrument_id, AccountOpenOrderSide.BUY,
                             AccountOpenOrderStatus.UNKNOWN, D(3), D(0), None, NOW)
    book = snapshot(open_orders=(order,))
    gaps = service(book).read(request(book))["buy_gaps"]
    assert gaps["items"][0]["reasons"] == ["STATUS", "REMAINING", "LIMIT"]
    assert "private-id" not in str(gaps)
    book = replace(book, open_orders=(order, replace(order, quantity=D(2))))
    assert service(book).read(request(book))["buy_gaps"]["conflicts"] == 1


def test_cash_and_weighted_overlap_preserve_missing_coverage_and_identity():
    book = snapshot()
    read = service(book)
    inputs = dict(market_pct="-10", sector_pct="-20", sector=(ONE.instrument_id,))
    missing = read.read(request(book, **inputs))
    assert not missing["execution_effect"] and missing["cash_pct"] == 15
    assert missing["cash_on_hold"] is None and missing["comparison"] is None
    partial = missing["scenario"]
    assert not partial["components_complete"] and partial["change"] is None
    assert partial["market_change"] == -200 and partial["sector_change"] is None
    report = read.read(request(
        book, **inputs, funds=[disclosure()], turnover="100.09", cost_bps="5.25",
    ))["scenario"]
    assert report["market_change"] == -200 and report["sector_change"] == -270
    assert report["change"] == -470 and report["nav_change_pct"] == D("-4.7")
    assert report["adjustment_cost"] == D("0.05254725")
    overlap, = report["overlaps"]
    assert overlap["gross"] == 1500 and overlap["gross_nav_pct"] == D(15)
    assert overlap["legs"] == {ONE.instrument_id: 1000, TWO.instrument_id: 500}
    assert report["components_complete"] and len(report["component_sources"]) == 1
    limited = read.read(request(book, **inputs, funds=[disclosure("30")]))["scenario"]
    assert limited["change"] is None and limited["gaps"][0]["unknown_pct"] == 20
    assert limited["overlaps"][0]["gross"] == 1300
    with pytest.raises(DataContractError):
        read.read(request(replace(book, account_ref="wrong")))
    with pytest.raises(DataContractError):
        read.read(request(book, funds=[disclosure(observed_at=NOW + timedelta(microseconds=1))]))


@pytest.mark.parametrize("changes", [
    {"funds": [disclosure("60")]}, {"funds": [disclosure("0")]},
    {"funds": [disclosure(), disclosure()]}, {"funds": [disclosure(source_url="not-a-source")]},
    {"funds": [disclosure(basis="UNKNOWN")]}, {"funds": [disclosure(observed_at="2020-01-01")]},
    {"market_pct": 0.2}, {"market_pct": "NaN"}, {"turnover": "100"},
    {"sector_pct": "-5"}, {"cost_bps": "-1", "turnover": "0"},
])
def test_invalid_fund_or_scenario_data_is_rejected(changes):
    with pytest.raises(ValidationError):
        request(snapshot(), **changes)


@pytest.mark.parametrize("invalid_mark", ["later", "negative_long"])
def test_historical_attribution_never_uses_a_later_or_inconsistent_mark(invalid_mark):
    mark = NOW - timedelta(microseconds=1)
    old = snapshot(
        snapshot_id="old", account_as_of=mark - timedelta(days=1),
        positions=(replace(holding(), market_price_at=mark - timedelta(days=1)),),
    )
    position = holding() if invalid_mark == "later" else replace(
        holding(), market_value=D("-1"), market_price_at=mark,
    )
    book = snapshot(positions=(position,), account_as_of=mark)
    result = service(book, old).read(request(book, market_pct="-10"))
    assert result["scenario"]["change"] is None
    assert not result["scenario"]["components_complete"]
    assert result["comparison"]["changes"] == [
        {"instrument_id": position.instrument_id, "unavailable": True},
    ]
    assert result["cash_pct"] == 15


def test_fx_assumptions_scale_only_foreign_holdings_and_never_rewrite_cash():
    book = snapshot(positions=(holding(), replace(holding(TWO), currency="EUR")), cash=None)
    read = service(book)
    assert read.read(request(book))["scenario"]["change"] is None
    result = read.read(request(book, market_pct="10", fx=[
        dict(currency="EUR", base_per_unit="1.25", shock_pct="-10"),
    ]))
    assert result["scenario"]["change"] == D("87.5")
    assert result["cash"] is result["cash_pct"] is None
    with pytest.raises(DataContractError):
        read.read(request(book, fx=[dict(currency="USD", base_per_unit="1", shock_pct="1")]))


def test_price_quantity_and_funding_bridge_requires_reconciled_trade_and_receipts():
    before = NOW - timedelta(days=1)
    old = snapshot(
        snapshot_id="old", positions=(replace(holding(), market_price_at=before),),
        fetched_at=before, account_as_of=before,
    )
    book = snapshot(positions=(holding(ONE, "12", "110"),), net_assets=D(11000))
    trade = replace(
        BUY, provider=book.provider, account_ref=book.account_ref, instrument_id=ONE.instrument_id,
        occurred_at=before + timedelta(hours=1), quantity=D(2), fees=D("0.075"),
    )
    cash = replace(
        trade, provider_transaction_id="deposit", instrument_id=None, side=None, price=None,
        quantity=None, fees=None, cash_amount=D(500), kind=Kind.TRANSFER,
    )
    proof = replace(
        receipt("covered", before, NOW), provider=book.provider, account_ref=book.account_ref,
        fetched_at=NOW,
    )
    def compare(rows, receipts):
        return service(book, old, rows, receipts).read(request(book))["comparison"]

    complete = compare((trade, cash), (proof,))
    assert complete["external_cash"] == 500 and complete["fees"] == D("0.075")
    item, = complete["changes"]
    assert item["weight_change_pp"] == 2 and item["price_pp"] == D("1.2")
    assert item["quantity_pp"] == 2 and item["nav_pp"] == D("-1.2")
    assert item["external_cash_pp"] == item["other_nav_pp"] == D("-0.6")
    for rows, receipts in (
        ((), ()), ((trade, cash), (replace(proof, fetched_at=NOW + timedelta(microseconds=1)),)),
        ((replace(trade, quantity=D(1)), cash), (proof,)),
        ((replace(trade, kind=Kind.CORPORATE_ACTION, side=None),), (proof,)),
    ):
        unknown, = compare(rows, receipts)["changes"]
        assert unknown["weight_change_pp"] == 2
        assert unknown["quantity_pp"] is unknown["price_pp"] is None
        assert unknown["gaps"]


@pytest.mark.asyncio
async def test_console_diagnostics_returns_exact_decimal_strings_without_writes():
    book = snapshot()
    app = FastAPI()
    app.include_router(router)
    app.state.container = NS(services=NS(portfolio_diagnostics=service(book)))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        payload = request(book, turnover="100.09", cost_bps="5.25").model_dump(mode="json")
        response = await client.post("/api/portfolio/diagnostics", json=payload)
        assert response.headers["cache-control"] == "no-store"
        value = response.json()["data"]
        assert value["scenario"]["adjustment_cost"] == "0.05254725"
        assert not value["execution_effect"] and value["account"] == payload["account"]
        payload["account"]["account_ref"] = "different"
        assert (await client.post("/api/portfolio/diagnostics", json=payload)).status_code == 409
