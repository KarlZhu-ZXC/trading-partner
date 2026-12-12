"""Ordered spot hypotheses preserve immutable sources and financial boundaries."""

from dataclasses import replace
from datetime import timedelta
from decimal import getcontext, localcontext
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from test_note_position_preview import INSTRUMENT, NOW, D, service, snapshot

from domain.common.enums import Market, VendorId
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.models import AccountFundsDetails, AccountNativeCash
from domain.portfolio.position_preview import calculate_position_preview
from domain.portfolio.staged_position_preview import (
    PositionStage,
    calculate_staged_position_preview,
)
from interfaces.console.note_position_api import router


def stage(price="100", target="15", stress=None, condition=""):
    return PositionStage(D(price), D(target), D(stress) if stress is not None else None, condition)


def calculate(*stages, account=None, instrument=INSTRUMENT):
    return calculate_staged_position_preview(
        account or snapshot(), instrument, stages=stages, now=NOW
    )


@pytest.mark.parametrize(("currency", "expected_cash"), [("USD", D(0)), ("HKD", None)])
def test_unverified_report_preserves_only_matching_cash_in_previews(currency, expected_cash):
    account = snapshot(
        provider=VendorId.MOOMOO, warning_codes=("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",),
        funds_details=AccountFundsDetails(None, (AccountNativeCash(currency, D(0), None, None),)),
    )
    single = calculate_position_preview(
        account, INSTRUMENT, price=D(100), target_percent=D(15), stress_price=None, now=NOW,
    )
    staged = calculate(stage(), stage("120", "5"), account=account)
    for result in (single, staged):
        assert result["status"] == "UNAVAILABLE"
        assert result["account"]["quantity"] == D(100)
        assert result["account"]["cash"] == expected_cash
        assert result["account"]["net_assets"] is None
        assert "NET_ASSETS_UNAVAILABLE" in result["warning_codes"]
    assert single["delta_quantity"] is None
    assert all(row["delta_quantity"] is None for row in staged["stages"])
    assert account.cash == D(30000) and account.net_assets == D(100000)


def test_ordered_prices_revalue_and_conserve_cash_nav_without_replacing_snapshot():
    account = snapshot()
    result = calculate(stage(), stage("120", "5", "0"), stage("80", "0"), account=account)
    assert result["status"] == "CALCULATED"
    assert result["account"]["net_assets"] == D(100000)
    assert result["account"]["cash"] == D(30000)
    assert result["account"]["quantity"] == D(100)
    assert [row["revalued_nav"] for row in result["stages"]] == list(
        map(D, [100000, 103000, 101280])
    )
    assert [row["delta_quantity"] for row in result["stages"]] == list(map(D, [50, -107, -43]))
    assert result["final_quantity"] == 0
    assert result["final_cash"] == D(41280)
    assert result["total_delta_value"] == D(-11280)
    for index, row in enumerate(result["stages"]):
        assert row["before"]["cash"] - row["delta_value"] == row["after"]["cash"]
        assert row["after"]["remaining_value"] + row["after"]["market_value"] == row["revalued_nav"]
        assert account.cash - row["total_delta_value"] == row["after"]["cash"]
        if index:
            previous = result["stages"][index - 1]["after"]
            assert row["before"]["quantity"] == previous["quantity"]
            assert row["before"]["cash"] == previous["cash"]
    assert result["stages"][0]["after"]["stress_loss"] is None
    assert result["stages"][1]["after"]["stress_loss"] == D(5160)
    assert account == snapshot()
    assert result["execution_effect"] is False


@pytest.mark.parametrize("ambient_precision", [6, 28])
def test_large_valid_price_preserves_book_cash_cents_across_sale_and_repurchase(
    ambient_precision,
):
    price = D("9999999999999999")
    quantity = D("10000000000000")
    value = D("99999999999999990000000000000")
    nav = D("99999999999999990000000030000.01")
    cash = D("30000.01")
    base = snapshot()
    account = replace(
        base,
        cash=cash,
        net_assets=nav,
        positions=(
            replace(
                base.positions[0],
                quantity=quantity,
                sellable_quantity=quantity,
                market_price=price,
                market_value=value,
            ),
        ),
    )
    # Exercise the same bounded decimal contract as the HTTP entry point.
    from interfaces.console.note_position_api import StagedPositionPreviewRequest

    StagedPositionPreviewRequest.model_validate(
        {
            "snapshot_id": account.snapshot_id,
            "instrument_id": INSTRUMENT.instrument_id,
            "stages": [
                {"price": str(price), "target_percent": "0"},
                {"price": str(price), "target_percent": "100"},
            ],
        }
    )
    with localcontext() as ambient:
        ambient.prec = ambient_precision
        single = calculate_position_preview(
            account,
            INSTRUMENT,
            price=price,
            target_percent=D(0),
            stress_price=D(0),
            now=NOW,
        )
        result = calculate(stage(str(price), "0"), stage(str(price), "100"), account=account)
        assert getcontext().prec == ambient_precision
    assert single["revalued_nav"] == nav
    assert single["after"]["cash"] == nav
    assert single["before"]["stress_loss"] == value
    assert result["stages"][0]["after"]["cash"] == nav
    assert result["stages"][1]["revalued_nav"] == nav
    assert result["stages"][1]["delta_quantity"] == quantity
    assert result["final_quantity"] == quantity
    assert result["final_cash"] == cash
    assert result["total_delta_value"] == 0


def test_sparse_source_exponents_preserve_cents_when_values_cancel():
    base = snapshot()
    account = replace(
        base,
        net_assets=D("1E+80"),
        cash=D("0.01"),
        positions=(
            replace(
                base.positions[0],
                quantity=D("1E+64"),
                market_value=D("1E+80"),
                sellable_quantity=D("1E+64"),
            ),
        ),
    )
    result = calculate(
        stage("1000000000000000", "0"), stage("1000000000000000", "100"), account=account
    )
    assert result["final_cash"] == D("0.01")
    assert result["final_quantity"] == D("1E+64")
    assert result["total_delta_value"] == 0


def test_cash_unknown_and_deficits_never_assume_funding_or_clip_targets():
    result = calculate(stage(), stage("120", "20"), account=snapshot(cash=None))
    assert result["status"] == "CALCULATED"
    assert result["final_cash"] is None
    assert result["total_delta_value"] is not None
    for row in result["stages"]:
        assert row["before"]["cash"] is row["after"]["cash"] is row["cash_deficit"] is None
        assert "CASH_AND_FUNDING_UNKNOWN" in row["warning_codes"]
    result = calculate(stage(), stage("120", "20"), account=snapshot(cash=D(1)))
    assert result["stages"][0]["after"]["quantity"] == D(150)
    assert result["stages"][0]["cash_deficit"] == D(4999)
    assert all("EXCEEDS_BOOK_CASH_NO_FINANCING" in row["warning_codes"] for row in result["stages"])


def test_hypothetical_buys_never_increase_original_settled_sellable_budget():
    result = calculate(stage(), stage("100", "0"), stage("100", "5"))
    first, second, third = result["stages"]
    assert first["original_sellable_remaining"] == D(100)
    assert second["delta_quantity"] == D(-150)
    assert second["original_sellable_remaining"] == 0
    assert "EXCEEDS_SELLABLE_QUANTITY" in second["warning_codes"]
    assert third["original_sellable_remaining"] == 0
    empty = calculate(stage(), stage("100", "0"), account=snapshot("0"))
    assert "EXCEEDS_SELLABLE_QUANTITY" in empty["stages"][1]["warning_codes"]
    account = snapshot()
    account = replace(account, positions=(replace(account.positions[0], sellable_quantity=None),))
    assert (
        "SELLABLE_QUANTITY_UNKNOWN"
        in calculate(stage("100", "0"), account=account)["stages"][0]["warning_codes"]
    )


def test_unknown_a_share_action_unit_stops_all_dependent_stages():
    instrument = replace(
        INSTRUMENT,
        instrument_id="equity:A_SHARE:688001",
        market=Market.A_SHARE,
        currency="CNY",
        symbol="688001",
        exchange="SSE",
    )
    result = calculate(
        stage("100", "0"),
        stage("100", "5"),
        stage("100", "10"),
        account=snapshot("0", base_currency="CNY"),
        instrument=instrument,
    )
    assert [row["status"] for row in result["stages"]] == [
        "CALCULATED",
        "THEORETICAL_ONLY",
        "UNAVAILABLE",
    ]
    assert result["stages"][1]["theoretical_delta_value"] == D(5000)
    assert result["stages"][1]["delta_quantity"] is None
    assert result["stages"][2]["before"] is None
    assert result["stages"][2]["warning_codes"] == ["PREVIOUS_STAGE_UNAVAILABLE"]
    assert result["final_quantity"] is result["final_cash"] is result["total_delta_value"] is None


@pytest.mark.parametrize(
    "change,warning",
    [
        ({"net_assets": None}, "NET_ASSETS_UNAVAILABLE"),
        ({"base_currency": "CNY"}, "CURRENCY_MISMATCH_NO_FX"),
        ({"provider": VendorId.MANUAL_CSV}, "POSITION_COVERAGE_UNKNOWN"),
        (
            {"account_as_of": NOW + timedelta(days=1), "fetched_at": NOW + timedelta(days=1)},
            "ACCOUNT_SNAPSHOT_IN_FUTURE",
        ),
    ],
)
def test_source_blockers_apply_before_any_stage(change, warning):
    result = calculate(stage(), stage(), account=snapshot(**change))
    assert result["status"] == "UNAVAILABLE"
    assert warning in result["warning_codes"]
    assert all(row["before"] is row["after"] is None for row in result["stages"])


def test_short_missing_value_invalid_ranges_and_stage_count_are_rejected():
    account = snapshot()
    for change in ({"side": AccountPositionSide.SHORT}, {"market_value": None}):
        result = calculate(
            stage(), account=replace(account, positions=(replace(account.positions[0], **change),))
        )
        assert result["status"] == "UNAVAILABLE"
    for inputs in [
        (),
        (stage(),) * 4,
        (stage("0"),),
        (stage(target="101"),),
        (stage(stress="101"),),
        (stage("NaN"),),
        (stage(condition="x" * 1001),),
    ]:
        with pytest.raises(DataContractError):
            calculate(*inputs)


def test_exact_note_mapping_and_selected_snapshot_are_reused_without_writes():
    subject, notes, accounts = service()
    kwargs = {
        "snapshot_id": "snapshot_demo",
        "instrument_id": INSTRUMENT.instrument_id,
        "stages": (stage(), stage("120", "5")),
    }
    result = subject.staged_preview("revision_demo", **kwargs)
    assert result["note_revision_id"] == "revision_demo"
    accounts.get_account.assert_called_once_with("snapshot_demo")
    accounts.append_account.assert_not_called()
    with pytest.raises(DataContractError):
        subject.staged_preview("revision_demo", **{**kwargs, "instrument_id": "equity:US:OTHER"})
    notes.revision_by_id.return_value.coverage = NoteCoverage.SUMMARY_ONLY
    with pytest.raises(DataContractError):
        subject.staged_preview("revision_demo", **kwargs)


@pytest.mark.asyncio
async def test_console_stage_contract_is_bounded_exact_decimal_and_no_store():
    subject, _, accounts = service()
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(note_position_preview=subject))
    body = {
        "snapshot_id": "snapshot_demo",
        "instrument_id": INSTRUMENT.instrument_id,
        "stages": [
            {
                "price": "100",
                "target_percent": "15",
                "stress_price": "0",
                "condition": "Synthetic user condition",
            }
        ],
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        route = "/api/note-desk/revision_demo/staged-position-preview"
        response = await client.post(route, json=body)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["stages"][0]["after"]["cash"] == "25000"
        for invalid in [
            [],
            body["stages"] * 4,
            [{**body["stages"][0], "price": 100}],
            [{**body["stages"][0], "condition": "x" * 1001}],
            [{**body["stages"][0], "confirmed": True}],
        ]:
            assert (await client.post(route, json={**body, "stages": invalid})).status_code == 422
        assert (
            await client.post(
                route, json={**body, "stages": [{**body["stages"][0], "stress_price": "101"}]}
            )
        ).status_code == 409
    accounts.append_account.assert_not_called()
