"""Independent alternatives retain one common baseline, exact money and unknown facts."""

from dataclasses import replace
from datetime import timedelta
from decimal import getcontext, localcontext
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import NOW, ONE, TWO, D, holding
from portfolio_budget_fixtures import snapshot as budget_snapshot

from application.dto.portfolio_opportunities import PortfolioOpportunityPreviewInput
from application.services.portfolio_opportunity_service import PortfolioOpportunityService
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.portfolio.opportunity_comparison import (
    OpportunityCandidate,
    calculate_opportunity_comparison,
)
from interfaces.console.portfolio_opportunity_api import router

THREE = replace(ONE, instrument_id="equity:US:ALT3", symbol="ALT3")


def snapshot(**changes):
    account = budget_snapshot(
        snapshot_id="snapshot_alternative_synthetic",
        account_ref="synthetic-alternative",
        positions=(holding(), holding(TWO, "20", "50"), holding(THREE, "2", "100")),
    )
    return replace(account, **changes)


def candidate(instrument=ONE, price="120"):
    return OpportunityCandidate(instrument, D(price))


def calculate(*candidates, account=None, allocation="1250"):
    return calculate_opportunity_comparison(
        account or snapshot(),
        D(allocation),
        candidates or (candidate(), candidate(TWO, "60")),
        now=NOW,
    )


def test_one_common_price_vector_and_independent_cash_conservation():
    account = snapshot()
    result = calculate()
    assert result["revalued_nav"] == D("10400")
    assert result["cash_alternative"]["residual_cash"] == D("1500")
    assert result["cash_alternative"]["unspent_allocation"] == D("1250")
    assert result["inputs"]["allocation"] == D("1250")
    baseline = {item["instrument_id"]: item for item in result["baseline_assets"]}
    assert baseline[ONE.instrument_id]["market_value"] == D("1200")
    assert baseline[TWO.instrument_id]["market_value"] == D("1200")
    assert baseline[THREE.instrument_id]["market_value"] == D("200")
    assert result["revalued_nav"] == account.net_assets + sum(
        row["market_value"] - row["saved_market_value"] for row in baseline.values()
    )
    for position in account.positions:
        assert baseline[position.instrument_id]["saved_market_value"] == position.market_value
    original_other = (
        account.net_assets - account.cash - sum(p.market_value for p in account.positions)
    )
    for item, shares in zip(result["alternatives"], (D("10"), D("20")), strict=True):
        assert item["quantity_added"] == shares
        assert item["allocated"] == D("1200")
        assert item["unspent_allocation"] == D("50")
        assert item["residual_cash"] == D("300")
        assert item["before"]["weight_percent"] == D("11.538462")
        assert item["after"]["weight_percent"] == D("23.076923")
        assert item["funding_status"] == "WITHIN_BOOK_CASH"
        assert item["allocated"] + item["unspent_allocation"] == result["inputs"]["allocation"]
        other_holdings = sum(
            v["market_value"] for k, v in baseline.items() if k != item["instrument_id"]
        )
        assert (
            item["after"]["market_value"] + other_holdings + item["residual_cash"] + original_other
            == result["revalued_nav"]
        )
    assert account == snapshot()  # No generated balance is written into the original facts.
    assert result["execution_effect"] is False


def test_zero_whole_share_is_a_cash_outcome_and_over_budget_is_independent():
    result = calculate(candidate(price="2000"), candidate(TWO, "60"), allocation="1750")
    one, two = result["alternatives"]
    assert one["quantity_added"] == one["allocated"] == D("0")
    assert one["unspent_allocation"] == D("1750") and one["residual_cash"] == D("1500")
    assert "ALLOCATION_BELOW_ONE_WHOLE_SHARE" in one["warning_codes"]
    assert two["quantity_added"] == D("29") and two["allocated"] == D("1740")
    assert two["residual_cash"] == D("-240")
    assert two["funding_status"] == "EXCEEDS_BOOK_CASH"
    assert "ALTERNATIVE_EXCEEDS_BOOK_CASH" in two["warning_codes"]


def test_new_instruments_have_known_zero_only_on_complete_snapshot():
    result = calculate(
        candidate(TWO, "60"), candidate(THREE, "100"), account=snapshot(positions=())
    )
    assert all(item["before"]["quantity"] == D("0") for item in result["alternatives"])
    assert all(item["saved_market_value"] == D("0") for item in result["baseline_assets"])
    unavailable = calculate(account=snapshot(positions=(), provider=VendorId.MANUAL_CSV))
    assert unavailable["revalued_nav"] is None
    assert all(item["before"] is None for item in unavailable["alternatives"])


def test_unverified_report_without_matching_native_cash_preserves_only_hypothetical_inputs():
    account = snapshot(
        provider=VendorId.MOOMOO, warning_codes=("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",),
    )
    result = calculate(account=account)
    assert result["revalued_nav"] is result["account"]["cash"] is None
    assert result["cash_alternative"]["status"] == "UNKNOWN"
    for item in result["alternatives"]:
        assert item["allocated"] == D("1200")
        assert item["funding_status"] == "UNKNOWN"
        assert item["residual_cash"] is None


def test_missing_cash_preserves_math_but_never_claims_funding():
    result = calculate(account=snapshot(cash=None))
    assert result["revalued_nav"] == D("10400")
    assert result["cash_alternative"]["status"] == "UNKNOWN"
    for item in result["alternatives"]:
        assert item["quantity_added"] is not None
        assert item["funding_status"] == "UNKNOWN"
        assert item["residual_cash"] is None


@pytest.mark.parametrize("ambient_precision", [6, 28])
def test_sparse_exponents_retain_cents_and_added_shares(ambient_precision):
    position = replace(holding(), quantity=D("1E+120"), market_value=D("1E+120"))
    account = snapshot(positions=(position,), net_assets=D("2E+120"), cash=D("1E+120"))
    with localcontext() as ambient:
        ambient.prec = ambient_precision
        result = calculate(
            candidate(price="1"), candidate(TWO, "0.01"), account=account, allocation="1.01"
        )
        assert getcontext().prec == ambient_precision
    one, two = result["alternatives"]
    assert result["revalued_nav"] == D("2E+120")
    assert one["after"]["quantity"] == D("1" + "0" * 119 + "1")
    assert one["unspent_allocation"] == D("0.01")
    assert two["allocated"] == D("1.01")
    assert two["residual_cash"] == D("9" * 119 + "8.99")


def test_exact_decimal_budgets_do_not_round_to_extra_share():
    result = calculate(
        candidate(price="0.123456789012"), candidate(TWO, "1"), allocation="0.370370367035"
    )
    assert result["alternatives"][0]["quantity_added"] == D("2")
    assert result["alternatives"][0]["unspent_allocation"] == D("0.123456789011")


def test_a_share_unknown_units_keep_theoretical_amounts_and_tiny_positive_estimates():
    one = replace(
        ONE,
        instrument_id="equity:A_SHARE:600001",
        symbol="600001",
        market=Market.A_SHARE,
        currency="CNY",
        exchange="SSE",
        timezone="Asia/Shanghai",
    )
    two = replace(one, instrument_id="equity:A_SHARE:600002", symbol="600002")
    account = snapshot(base_currency="CNY", positions=())
    result = calculate(
        candidate(one, "3"),
        candidate(two, "1000000000000000"),
        account=account,
        allocation="0.000000000001",
    )
    for item in result["alternatives"]:
        assert item["status"] == "THEORETICAL_ONLY"
        assert item["quantity_added"] is None and item["after"]["quantity"] is None
        assert item["theoretical_quantity"] > D("0")
        assert item["allocated"] == D("0.000000000001")
        assert "ACTION_TRADE_UNIT_UNKNOWN" in item["warning_codes"]
    assert result["alternatives"][1]["theoretical_quantity"] == D("1E-27")


def test_missing_nav_preserves_independent_book_cash_and_hides_concentration():
    result = calculate(account=snapshot(net_assets=None), allocation="1750")
    assert result["status"] == "UNAVAILABLE" and result["revalued_nav"] is None
    assert "NET_ASSETS_UNAVAILABLE" in result["warning_codes"]
    assert len(result["alternatives"]) == 2  # Never silently omit an unavailable candidate.
    assert result["cash_alternative"]["residual_cash"] == D("1500")
    first, second = result["alternatives"]
    assert first["allocated"] == D("1680") and first["residual_cash"] == D("-180")
    assert second["allocated"] == D("1740") and second["residual_cash"] == D("-240")
    assert all(item["funding_status"] == "EXCEEDS_BOOK_CASH" for item in (first, second))
    assert all(item["before"] is item["after"] is None for item in (first, second))
    future = calculate(account=snapshot(net_assets=None, fetched_at=NOW + timedelta(seconds=1)))
    assert future["cash_alternative"]["residual_cash"] is None
    assert all(item["funding_status"] == "UNKNOWN" for item in future["alternatives"])


def test_candidate_currency_and_type_fail_closed_duplicates_fail_validation():
    for incompatible, code in (
        (replace(TWO, currency="EUR"), "CURRENCY_MISMATCH_NO_FX"),
        (
            replace(TWO, instrument_id=f"option:US:{TWO.symbol}", asset_type=AssetType.OPTION),
            "INSTRUMENT_OUT_OF_SCOPE",
        ),
    ):
        result = calculate(candidate(), candidate(incompatible))
        assert result["status"] == "UNAVAILABLE" and code in result["warning_codes"]
        first, second = result["alternatives"]
        assert first["allocated"] == D("1200") and first["residual_cash"] == D("300")
        assert second["allocated"] is second["residual_cash"] is None
        assert code in second["warning_codes"]
    with pytest.raises(DataContractError):
        calculate(candidate(), candidate(price="110"))


def service_fixture():
    snapshots = Mock()
    snapshots.get_account.side_effect = lambda key: (
        snapshot() if key == "snapshot_alternative_synthetic" else None
    )
    uow = MagicMock()
    uow.__enter__.return_value = uow
    uow.instruments.get_by_id.side_effect = {ONE.instrument_id: ONE, TWO.instrument_id: TWO}.get
    return (
        PortfolioOpportunityService(snapshots, lambda: uow, SimpleNamespace(now=lambda: NOW)),
        snapshots,
        uow,
    )


def payload(**changes):
    return {
        "snapshot_id": "snapshot_alternative_synthetic",
        "provider": "schwab",
        "environment": "real",
        "account_ref": "synthetic-alternative",
        "allocation": "1250",
        "candidates": [
            {"instrument_id": ONE.instrument_id, "price": "120"},
            {"instrument_id": TWO.instrument_id, "price": "60"},
        ],
        **changes,
    }


def test_service_exact_account_and_local_identity_only_no_writes():
    service, snapshots, uow = service_fixture()
    assert service.preview(PortfolioOpportunityPreviewInput.model_validate(payload()))[
        "revalued_nav"
    ] == D("10400")
    snapshots.append_account.assert_not_called()
    uow.instruments.upsert_instrument.assert_not_called()
    for key, value in (
        ("snapshot_id", "missing"),
        ("provider", "moomoo"),
        ("environment", "manual"),
        ("account_ref", "other"),
    ):
        with pytest.raises(DataContractError):
            service.preview(
                PortfolioOpportunityPreviewInput.model_validate(payload(**{key: value}))
            )
    uow.instruments.get_by_id.side_effect = lambda _: ONE
    with pytest.raises(DataContractError):
        service.preview(PortfolioOpportunityPreviewInput.model_validate(payload()))


@pytest.mark.asyncio
async def test_api_strict_inputs_decimal_strings_private_response_and_generic_errors():
    service, _, _ = service_fixture()
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_opportunities=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic") as client:
        reply = await client.post("/api/portfolio/opportunities/preview", json=payload())
        assert reply.status_code == 200 and reply.headers["cache-control"] == "no-store"
        assert reply.json()["data"]["revalued_nav"] == "10400"
        assert reply.json()["data"]["baseline_assets"][0]["saved_market_value"] == "1000"
        assert reply.json()["data"]["alternatives"][0]["residual_cash"] == "300"
        for change in (
            {"allocation": 1250},
            {"allocation": "NaN"},
            {"candidates": []},
            {"rationale": "private text must not be accepted"},
        ):
            reply = await client.post(
                "/api/portfolio/opportunities/preview", json=payload(**change)
            )
            assert reply.status_code == 422
        reply = await client.post(
            "/api/portfolio/opportunities/preview", json=payload(account_ref="wrong")
        )
        assert reply.status_code == 409
        assert "wrong" not in reply.text
