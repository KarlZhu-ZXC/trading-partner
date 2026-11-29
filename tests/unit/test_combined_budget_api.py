"""Exact account binding and read-only Console orchestration with synthetic facts."""

from copy import deepcopy
from dataclasses import replace
from datetime import timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import NOW, ONE, D, payload, service_fixture, snapshot
from sqlalchemy import create_engine
from test_budget_policy import policy

from application.dto.portfolio_budget import PortfolioCombinedBudgetInput
from domain.common.enums import Market, VendorId
from domain.common.errors import DataContractError, RiskPolicyNotFound
from domain.portfolio.models import AccountFundsDetails, AccountNativeCash
from domain.portfolio.published_fx import PublishedFx, PublishedFxCoverage, publication_day
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.metadata import Base
from interfaces.console.portfolio_budget_api import router


def combined_fixture():
    service, snapshots, instruments = service_fixture()
    first = snapshot()
    second = replace(first, snapshot_id="snapshot_budget_other", account_ref="synthetic-other")
    saved = {item.snapshot_id: item for item in (first, second)}
    snapshots.get_account.side_effect = saved.get
    snapshots.get_accounts.return_value = saved
    policies = Mock()
    policies.get_current.return_value = policy()
    service._risk_policies = policies
    body = {
        "accounts": [
            {
                "snapshot_id": item.snapshot_id,
                "provider": item.provider.value,
                "environment": item.environment.value,
                "account_ref": item.account_ref,
            }
            for item in (first, second)
        ],
        "items": [{**payload()["items"][0], "snapshot_id": first.snapshot_id, "price": "120"}],
    }
    return service, snapshots, instruments, policies, saved, body


def test_combined_service_uses_exact_snapshots_and_one_policy_for_every_comparison():
    service, snapshots, instruments, policies, _, body = combined_fixture()
    result = service.combined_preview(PortfolioCombinedBudgetInput.model_validate(body))
    snapshots.get_accounts.assert_called_once_with(
        tuple(item["snapshot_id"] for item in body["accounts"])
    )
    assert result["inputs"] == [
        {
            "snapshot_id": body["accounts"][0]["snapshot_id"],
            "instrument_id": ONE.instrument_id,
            "price": D("120"),
            "quantity": D("2"),
        }
    ]
    assert result["accounts"][1]["inputs"] == []
    assert result["accounts"][1]["revalued_nav"] == D("10200")
    policies.get_current.assert_called_once_with()
    comparisons = [
        result["policy_comparison"],
        *(a["policy_comparison"] for a in result["accounts"]),
    ]
    assert all(c["policy"]["version"] == 4 and c["as_of"] == NOW for c in comparisons)
    assert {c["rule_code"] for c in comparisons[0]["checks"]} == {
        "POSITION_CONCENTRATION",
        "GROSS_SECURITY_EXPOSURE",
    }
    assert all(
        any(c["rule_code"] == "BOOK_CASH_RATIO" for c in p["checks"]) for p in comparisons[1:]
    )
    assert "synthetic-private-policy-key" not in str(result)
    assert result["execution_effect"] is False
    snapshots.get_account.assert_not_called()
    instruments.instruments.upsert_instrument.assert_not_called()
    instruments.commit.assert_not_called()


@pytest.mark.parametrize(
    "field,value", [("provider", "moomoo"), ("environment", "manual"), ("account_ref", "other")]
)
def test_each_selected_account_identity_must_match_before_policy_read(field, value):
    service, _, _, policies, _, body = combined_fixture()
    body["accounts"][1][field] = value
    with pytest.raises(DataContractError):
        service.combined_preview(PortfolioCombinedBudgetInput.model_validate(body))
    policies.get_current.assert_not_called()


def test_unavailable_policy_keeps_usable_per_account_and_combined_budget():
    service, _, _, policies, _, body = combined_fixture()
    policies.get_current.side_effect = RiskPolicyNotFound("synthetic-unavailable")
    result = service.combined_preview(PortfolioCombinedBudgetInput.model_validate(body))
    assert result["revalued_nav"] == D("20400")
    assert all(a["revalued_nav"] == D("10200") for a in result["accounts"])
    assert result["policy_comparison"]["policy"] is None
    assert all(a["policy_comparison"]["policy"] is None for a in result["accounts"])
    policies.get_current.assert_called_once()


@pytest.mark.asyncio
async def test_reference_holdings_binds_exact_accounts_and_uses_prior_visible_rates():
    service, _, instruments, _, saved, body = combined_fixture()
    first, second = saved.values()
    saved[second.snapshot_id] = replace(
        second, base_currency="CNY", net_assets=D("8000"),
        positions=tuple(replace(row, currency="CNY") for row in second.positions),
    )
    day = publication_day(NOW)
    prior_day = day - timedelta(days=1)
    notice = PublishedFx(
        "C/2026/1", "https://publications.europa.eu/synthetic", "a" * 64,
        prior_day, prior_day, NOW, (("USD", D("1")), ("CNY", D("8"))),
    )
    rates = AsyncMock(return_value=PublishedFxCoverage({day: notice}, {}))
    service._read_published_fx = rates
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    url = "/api/portfolio/budget/reference-holdings/USD"
    scope = {"accounts": body["accounts"]}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic") as client:
        assert (await client.post(url, json=body)).status_code == 422
        wrong = deepcopy(scope)
        wrong["accounts"][1]["account_ref"] = "wrong-account"
        assert (await client.post(url, json=wrong)).status_code == 409
        rates.assert_not_awaited()
        result = await client.post(url, json=scope)
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        data = result.json()["data"]
        assert D(data["reference_nav"]) == D("11000")
        assert D(data["reference_gross_security_value"]) == D("2250")
        assert data["accounts"][0]["rate"] is None
        assert data["accounts"][1]["rate"]["published_on"] == prior_day.isoformat()
        assert data["accounts"][1]["account"]["currency"] == "CNY"
        assert data["assets"][0]["snapshot_ids"] == [first.snapshot_id, second.snapshot_id]
        assert data["execution_effect"] is False
        rates.assert_awaited_once_with((day,))
        rates.return_value = PublishedFxCoverage({day: replace(notice, published_on=day)}, {})
        incomplete = (await client.post(url, json=scope)).json()["data"]
        assert incomplete["reference_nav"] is None and incomplete["assets"] == []
        assert incomplete["accounts"][0]["status"] == "SAME_CURRENCY"
        assert incomplete["accounts"][1]["native_assets"]
        rates.return_value = PublishedFxCoverage({day: notice}, {})
        saved[second.snapshot_id] = replace(
            saved[second.snapshot_id], positions=second.positions
        )
        mixed_positions = (await client.post(url, json=scope)).json()["data"]
        assert mixed_positions["status"] == "PARTIAL"
        assert D(mixed_positions["reference_nav"]) == D("11000")
        assert mixed_positions["reference_gross_security_value"] is None
        assert mixed_positions["assets"] == []
    instruments.instruments.get_by_id.assert_not_called()


@pytest.mark.asyncio
async def test_combined_api_strings_bounds_identity_and_safe_errors():
    service, _, _, _, saved, body = combined_fixture()
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    url = "/api/portfolio/budget/combined-preview"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic") as client:
        response = await client.post(url, json=body)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        data = response.json()["data"]
        assert data["revalued_nav"] == "20400"
        assert data["total_allocated"] == "240"
        assert data["accounts"][1]["inputs"] == []
        assert data["accounts"][1]["assets"][0]["valuation_basis"] == "ASSUMED_PRICE"
        assert data["account_as_of_min"] == data["account_as_of_max"]
        assert data["inputs"][0]["price"] == "120"
        saved_holdings = await client.post(url, json={**body, "items": []})
        assert saved_holdings.status_code == 200
        assert saved_holdings.json()["data"]["basis"] == "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS"
        assert saved_holdings.json()["data"]["revalued_nav"] == "20000"
        for invalid in (
            {**body, "accounts": body["accounts"][:1]},
            {**body, "accounts": body["accounts"] * 6},
            {**body, "items": [{**body["items"][0], "price": 120}]},
            {**body, "confirm": True},
        ):
            assert (await client.post(url, json=invalid)).status_code == 422
        wrong = deepcopy(body)
        wrong["accounts"][1]["account_ref"] = "incorrect"
        assert (await client.post(url, json=wrong)).status_code == 409
        duplicate = {**body, "accounts": [body["accounts"][0], body["accounts"][0]]}
        assert (await client.post(url, json=duplicate)).status_code == 409
        unknown_target = {**body, "items": [{**body["items"][0], "snapshot_id": "not-selected"}]}
        assert (await client.post(url, json=unknown_target)).status_code == 409
        saved.pop(body["accounts"][1]["snapshot_id"])
        response = await client.post(url, json=body)
        assert response.status_code == 409
        assert "synthetic-other" not in response.text
        service.combined_preview = Mock(side_effect=DataContractError("synthetic-private-detail"))
        response = await client.post(url, json=body)
        assert response.status_code == 409 and "synthetic-private-detail" not in response.text


@pytest.mark.asyncio
async def test_reference_budget_keeps_native_buy_and_deficit_when_fx_is_missing():
    service, _, instruments, policies, saved, body = combined_fixture()
    first, second = saved.values()
    china = replace(
        ONE, instrument_id="equity:A_SHARE:600001.SH", symbol="600001.SH",
        market=Market.A_SHARE, exchange="SSE", currency="CNY", timezone="Asia/Shanghai",
    )
    instruments.instruments.get_by_id.side_effect = {
        ONE.instrument_id: ONE, china.instrument_id: china,
    }.get
    saved[second.snapshot_id] = replace(
        second, base_currency="CNY", net_assets=D("8000"), cash=D("4000"), positions=(),
    )
    body["items"][0]["quantity"] = "20"
    body["items"].append({
        "snapshot_id": second.snapshot_id, "instrument_id": china.instrument_id,
        "price": "8", "quantity": "100",
    })
    day = publication_day(NOW)
    prior = day - timedelta(days=1)
    notice = PublishedFx(
        "C/2026/1", "https://publications.europa.eu/synthetic", "a" * 64,
        prior, prior, NOW, (("USD", D("1")), ("CNY", D("8"))),
    )
    rates = AsyncMock(return_value=PublishedFxCoverage({day: notice}, {}))
    service._read_published_fx = rates
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    url = "/api/portfolio/budget/reference-budget/USD"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(url, json=body)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        data = response.json()["data"]
        usd, cny = data["accounts"]
        assert data["execution_effect"] is False
        assert D(data["reference_total_allocated"]) == D("2500")
        assert D(data["reference_revalued_nav"]) == D("11200")
        assert usd["native"]["funding_status"] == "EXCEEDS_BOOK_CASH"
        assert D(usd["native"]["residual_cash"]) == D("-900")
        assert D(cny["native"]["residual_cash"]) == D("3200")
        assert cny["native"]["status"] == "THEORETICAL_ONLY"
        assert {row["instrument_id"] for row in cny["native"]["assets"]} == {china.instrument_id}
        assert cny["rate"]["document"] == notice.document
        policies.get_current.assert_called_once()
        rates.assert_awaited_once_with((day,))

        rates.return_value = PublishedFxCoverage({}, {day: "NO_RECENT_PRIOR_ISSUE"})
        missing = (await client.post(url, json=body)).json()["data"]
        assert missing["reference_total_allocated"] is None
        assert missing["accounts"][0]["native"]["funding_status"] == "EXCEEDS_BOOK_CASH"
        assert missing["accounts"][1]["native"] == cny["native"]
        assert missing["accounts"][1]["fx_status"] == "NO_RECENT_PRIOR_ISSUE"
        body["items"].pop()
        hold_only = (await client.post(url, json=body)).json()["data"]
        assert D(hold_only["reference_total_allocated"]) == D("2400")
        assert hold_only["reference_revalued_nav"] is None

        rates.return_value = PublishedFxCoverage({day: notice}, {})
        first = replace(
            first, provider=VendorId.MOOMOO,
            warning_codes=("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",),
            funds_details=AccountFundsDetails(
                None, (AccountNativeCash("USD", D("300"), None, None),),
            ),
        )
        saved[first.snapshot_id] = first
        body["accounts"][0]["provider"] = "moomoo"
        native = (await client.post(url, json=body)).json()["data"]
        usd = native["accounts"][0]["native"]
        assert usd["account"]["cash_basis"] == "NATIVE_CURRENCY_CONFIRMED"
        assert D(usd["residual_cash"]) == D("-2100")
        assert usd["funding_status"] == "EXCEEDS_BOOK_CASH"
        assert usd["revalued_nav"] is native["reference_revalued_nav"] is None
        assert usd["policy_comparison"]["status"] == "UNAVAILABLE"

        rates.reset_mock()
        body["items"][0]["snapshot_id"] = second.snapshot_id
        assert (await client.post(url, json=body)).status_code == 409
        rates.assert_not_called()



@pytest.mark.asyncio
async def test_budget_context_reads_only_snapshot_versions_visible_by_the_utc_cutoff(tmp_path):
    service, _, _, _, _, _ = combined_fixture()
    engine = create_engine(f"sqlite:///{tmp_path / 'budget-history.db'}")
    Base.metadata.create_all(engine)
    service._snapshots = repository = SqlAlchemyAccountSnapshotRepository(engine)
    prior_day = NOW - timedelta(hours=2)
    first = snapshot(account_as_of=prior_day, fetched_at=prior_day)
    historical = replace(
        first, snapshot_id="snapshot_historical_hkd", provider=VendorId.MOOMOO,
        base_currency="HKD", account_as_of=prior_day.astimezone(timezone(timedelta(hours=8))),
        positions=(),
    )
    corrected = replace(
        historical, snapshot_id="snapshot_late_correction", cash=D("700"),
        fetched_at=NOW + timedelta(seconds=1),
    )
    newer = replace(
        corrected, snapshot_id="snapshot_current_usd", base_currency="USD",
        account_as_of=NOW, fetched_at=NOW + timedelta(seconds=2),
    )
    for value in (first, historical, corrected, newer):
        repository.append_account(value)
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    url = "/api/portfolio/budget/context"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        prior = await client.get(url, params={"through": str(prior_day.date())})
        assert prior.status_code == 200 and prior.headers["cache-control"] == "no-store"
        data = prior.json()["data"]
        assert data["through"] == str(prior_day.date())
        assert {(a["snapshot_id"], a["currency"]) for a in data["accounts"]} == {
            (first.snapshot_id, "USD"), (historical.snapshot_id, "HKD"),
        }
        current = (await client.get(url)).json()["data"]
        assert {a["snapshot_id"] for a in current["accounts"]} == {
            first.snapshot_id, newer.snapshot_id,
        }
        future = await client.get(url, params={"through": str(NOW.date() + timedelta(days=1))})
        assert future.status_code == 409
    engine.dispose()
