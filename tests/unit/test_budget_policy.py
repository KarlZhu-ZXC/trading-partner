"""Saved policy thresholds use exact budget values and explicit limited coverage."""

from dataclasses import replace
from datetime import timedelta
from decimal import ROUND_DOWN, Decimal, getcontext, localcontext
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import (
    NOW,
    ONE,
    TWO,
    buy,
    holding,
    payload,
    service_fixture,
    snapshot,
)
from sqlalchemy import create_engine

from application.dto.portfolio_budget import PortfolioBudgetPreviewInput
from application.services.risk_policy_service import RiskPolicyService
from domain.common.enums import Market
from domain.common.errors import (
    DataContractError,
    PersistenceError,
    RiskPolicyNotFound,
    TradingPartnerError,
)
from domain.portfolio.budget_policy import compare_budget_policy
from domain.portfolio.budget_preview import calculate_budget_preview
from domain.portfolio.enums import AccountPositionSide
from domain.risk.enums import RiskConfirmer
from domain.risk.models import RiskPolicy
from infrastructure.persistence.orm import RiskPolicyRow
from infrastructure.persistence.risk_policy_repository import SqlAlchemyRiskPolicyRepository
from interfaces.console.portfolio_budget_api import router

D = Decimal


def policy(**changes):
    return replace(
        RiskPolicy(
            policy_id="risk_policy_00000000-0000-7000-8000-000000000001",
            version=4,
            single_position_max_percent=D("50"),
            gross_exposure_max_percent=D("25"),
            minimum_cash_percent=D("10"),
            margin_usage_max_percent=D("0"),
            max_account_age_seconds=86400,
            max_price_age_seconds=86400,
            is_system_default=False,
            confirmed_by=RiskConfirmer.USER,
            created_at=NOW - timedelta(days=1),
            idempotency_key="synthetic-private-policy-key",
        ),
        **changes,
    )


def comparison(*buys, account=None, saved_policy=None):
    account = account or snapshot()
    buys = buys or (buy(),)
    budget = calculate_budget_preview(account, buys, now=NOW)
    return budget, compare_budget_policy(
        account,
        budget,
        instrument_ids=tuple(
            dict.fromkeys(
                (
                    *(b.instrument.instrument_id for b in buys),
                    *(p.instrument_id for p in account.positions),
                )
            )
        ),
        policy=saved_policy,
        now=NOW,
    )


def row(result, code, instrument_id=None):
    return next(
        item
        for item in result["checks"]
        if item["rule_code"] == code and item["instrument_id"] == instrument_id
    )


@pytest.mark.asyncio
async def test_theme_exposure_combines_gross_value_with_exact_sources_and_currency_gaps():
    first = snapshot(positions=(
        replace(holding(ONE), market_value=D(60)),
        replace(holding(TWO), market_value=D(40)),
    ))
    second = snapshot(snapshot_id="snapshot_theme_second", account_ref="theme-second", positions=(
        replace(holding(ONE), market_value=D(-20), side=AccountPositionSide.SHORT),
        replace(holding(TWO), market_value=D(80)),
        replace(holding(ONE), instrument_id="equity:A_SHARE:600000", currency="CNY",
                market_value=None),
    ))
    service, snapshots, _ = service_fixture()
    saved = {item.snapshot_id: item for item in (first, second)}
    snapshots.get_accounts.return_value = saved
    service._risk_policies = SimpleNamespace(get_current=lambda: policy())
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    accounts = [
        {"snapshot_id": item.snapshot_id, "account_ref": item.account_ref,
         "provider": item.provider.value, "environment": item.environment.value}
        for item in (first, second)
    ]
    request = {"accounts": accounts, "instrument_ids": [ONE.instrument_id]}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        path = "/api/portfolio/risk/theme-exposure"
        response = await client.post(path, json=request)
        assert response.headers["cache-control"] == "no-store"
        result = response.json()["data"]
        by_currency = {row["currency"]: row for row in result["groups"]}
        usd, cny = by_currency["USD"], by_currency["CNY"]
        assert (usd["selected_value"], usd["denominator_value"]) == ("80", "200")
        assert usd["value_percent"] == "40.000000" and usd["status"] == "WITHIN_THRESHOLD"
        assert [row["snapshot_id"] for row in usd["members"]] == result["snapshot_ids"]
        assert usd["members"][1]["market_value"] == "-20"
        assert cny["denominator_value"] is None and cny["status"] == "NOT_EVALUATED"
        assert cny["missing_value_instrument_ids"] == ["equity:A_SHARE:600000"]
        assert result["execution_effect"] is False
        invalid = request | {"accounts": [accounts[0], accounts[0]]}
        assert (await client.post(path, json=invalid)).status_code == 409


def test_concentration_security_denominator_differs_from_nav_and_crossing_is_local():
    budget, result = comparison(saved_policy=policy())
    concentration = row(result, "POSITION_CONCENTRATION", ONE.instrument_id)
    assert concentration["basis"] == "GROSS_SECURITY_VALUE"
    assert concentration["before"] == {
        "value_percent": D("50.000000"),
        "denominator_value": D("2000"),
        "status": "WITHIN_THRESHOLD",
    }
    assert concentration["after"] == {
        "value_percent": D("66.666667"),
        "denominator_value": D("3000"),
        "status": "BREACH",
    }
    assert budget["assets"][0]["before"]["weight_percent"] == D("10")
    for code, before, after in (
        ("GROSS_SECURITY_EXPOSURE", D("20"), D("30")),
        ("BOOK_CASH_RATIO", D("15"), D("5")),
    ):
        check = row(result, code)
        assert check["basis"] == "REVALUED_NAV"
        assert check["before"]["value_percent"] == before
        assert check["after"]["value_percent"] == after
        assert check["before"]["status"] == "WITHIN_THRESHOLD"
        assert check["after"]["status"] == "BREACH"
        assert check["before"]["denominator_value"] == budget["revalued_nav"]
        assert check["after"]["denominator_value"] == budget["revalued_nav"]
    assert result["status"] == "COMPARED"  # Coverage, never an overall risk pass.
    assert result["execution_effect"] is False
    assert result["policy"]["version"] == 4
    assert "idempotency_key" not in result["policy"]
    assert "RISK_POLICY_NOT_EVALUATED" not in budget["warning_codes"]
    assert "FULL_PORTFOLIO_RISK_NOT_EVALUATED" in result["warning_codes"]
    assert "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON" in result["warning_codes"]


def test_exact_equal_thresholds_remain_within_and_negative_cash_is_breach():
    _, result = comparison(
        saved_policy=policy(
            gross_exposure_max_percent=D("30"),
            minimum_cash_percent=D("5"),
        )
    )
    assert (
        row(result, "POSITION_CONCENTRATION", ONE.instrument_id)["before"]["status"]
        == "WITHIN_THRESHOLD"
    )
    assert row(result, "GROSS_SECURITY_EXPOSURE")["after"]["status"] == "WITHIN_THRESHOLD"
    assert row(result, "BOOK_CASH_RATIO")["after"]["status"] == "WITHIN_THRESHOLD"
    budget, result = comparison(
        buy(quantity="20"), saved_policy=policy(minimum_cash_percent=D("0"))
    )
    assert budget["residual_cash"] == D("-500")
    assert row(result, "BOOK_CASH_RATIO")["after"]["value_percent"] == D("-5")
    assert row(result, "BOOK_CASH_RATIO")["after"]["status"] == "BREACH"


@pytest.mark.parametrize("precision", [6, 28])
def test_tiny_unrounded_breaches_survive_sparse_large_values_and_ambient_context(precision):
    positions = (
        replace(holding(), quantity=D("1E+120"), market_value=D("1E+120")),
        replace(holding(TWO), quantity=D("1E+120"), market_value=D("1E+120")),
    )
    account = snapshot(net_assets=D("4E+120"), cash=D("2E+120"), positions=positions)
    thresholds = policy(gross_exposure_max_percent=D("50"), minimum_cash_percent=D("50"))
    with localcontext() as ambient:
        ambient.prec = precision
        ambient.rounding = ROUND_DOWN
        ambient.clear_flags()
        before = ambient.copy()
        _, result = comparison(
            buy(price="1", quantity="1"), account=account, saved_policy=thresholds
        )
        assert getcontext().prec == before.prec
        assert getcontext().rounding == before.rounding
        assert getcontext().flags == before.flags
    for check in (
        row(result, "POSITION_CONCENTRATION", ONE.instrument_id),
        row(result, "GROSS_SECURITY_EXPOSURE"),
        row(result, "BOOK_CASH_RATIO"),
    ):
        assert check["before"]["value_percent"] == check["after"]["value_percent"] == D("50")
        assert check["before"]["status"] == "WITHIN_THRESHOLD"
        assert check["after"]["status"] == "BREACH"


def test_long_policy_coefficients_cannot_be_rounded_before_comparison():
    thresholds = policy(single_position_max_percent=D("49." + "9" * 120))
    with localcontext() as ambient:
        ambient.prec = 6
        _, result = comparison(saved_policy=thresholds)
    concentration = row(result, "POSITION_CONCENTRATION", ONE.instrument_id)
    assert concentration["before"]["value_percent"] == D("50")
    assert concentration["before"]["status"] == "BREACH"
    assert concentration["limit_percent"] == thresholds.single_position_max_percent


def test_missing_cash_preserves_asset_checks_and_zero_security_denominator_stays_unknown():
    _, result = comparison(account=snapshot(cash=None), saved_policy=policy())
    assert result["status"] == "PARTIAL"
    assert row(result, "GROSS_SECURITY_EXPOSURE")["before"]["status"] == "WITHIN_THRESHOLD"
    assert row(result, "BOOK_CASH_RATIO")["before"] == {
        "value_percent": None,
        "denominator_value": D("10000"),
        "status": "NOT_EVALUATED",
    }
    _, empty = comparison(account=snapshot(positions=(), cash=D("0")), saved_policy=policy())
    concentration = row(empty, "POSITION_CONCENTRATION", ONE.instrument_id)
    assert concentration["before"] == {
        "value_percent": None,
        "denominator_value": D("0"),
        "status": "NOT_EVALUATED",
    }
    assert concentration["after"]["status"] == "BREACH"
    assert row(empty, "GROSS_SECURITY_EXPOSURE")["before"]["value_percent"] == D("0")
    assert row(empty, "GROSS_SECURITY_EXPOSURE")["before"]["status"] == "WITHIN_THRESHOLD"
    assert row(empty, "BOOK_CASH_RATIO")["before"]["value_percent"] == D("0")


@pytest.mark.parametrize(
    "saved_policy,warning",
    [
        (None, "RISK_POLICY_UNAVAILABLE"),
        (policy(created_at=NOW + timedelta(seconds=1)), "RISK_POLICY_IN_FUTURE"),
    ],
)
def test_unavailable_policy_preserves_descriptive_values_without_threshold_verdict(
    saved_policy, warning
):
    budget, result = comparison(saved_policy=saved_policy)
    assert result["status"] == "UNAVAILABLE" and result["policy"] is None
    assert warning in result["warning_codes"]
    assert budget["total_allocated"] == D("1000")
    for check in result["checks"]:
        assert check["limit_percent"] is None
        assert check["before"]["status"] == check["after"]["status"] == "NOT_EVALUATED"
        assert check["before"]["value_percent"] is not None
        assert check["after"]["denominator_value"] is not None


def test_default_disclosed_and_blocked_budget_has_no_invented_values():
    saved = policy(is_system_default=True, confirmed_by=RiskConfirmer.SYSTEM_DEFAULT)
    _, result = comparison(saved_policy=saved)
    assert result["status"] == "COMPARED"
    assert result["policy"]["confirmed_by"] == "system_default"
    assert "RISK_POLICY_DEFAULT_UNCONFIRMED" in result["warning_codes"]
    budget, blocked = comparison(account=snapshot(net_assets=None), saved_policy=saved)
    assert budget["assets"] == [] and blocked["status"] == "UNAVAILABLE"
    assert {r["instrument_id"] for r in blocked["checks"] if r["instrument_id"]} == {
        ONE.instrument_id,
        TWO.instrument_id,
    }
    assert len(blocked["checks"]) == 4
    for check in blocked["checks"]:
        assert (
            check["before"]
            == check["after"]
            == {
                "value_percent": None,
                "denominator_value": None,
                "status": "NOT_EVALUATED",
            }
        )


def test_unchanged_option_values_and_all_existing_assets_are_in_gross_denominator():
    option = replace(holding(TWO), instrument_id="option:US:SYNTH", market_value=D("500"))
    _, result = comparison(account=snapshot(positions=(holding(), option)), saved_policy=policy())
    option_check = row(result, "POSITION_CONCENTRATION", "option:US:SYNTH")
    assert option_check["before"]["denominator_value"] == D("1500")
    assert option_check["after"]["denominator_value"] == D("2500")
    assert row(result, "GROSS_SECURITY_EXPOSURE")["after"]["value_percent"] == D("25")


def test_service_reads_policy_once_only_after_explicit_valid_budget_and_keeps_known_absence():
    service, snapshots, uow = service_fixture()
    policies = Mock()
    policies.get_current.return_value = policy()
    service._risk_policies = policies
    service.context()
    service.instruments("BUD", Market.US)
    policies.get_current.assert_not_called()
    with pytest.raises(DataContractError):
        service.preview(PortfolioBudgetPreviewInput.model_validate(payload(account_ref="wrong")))
    policies.get_current.assert_not_called()
    result = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    assert result["policy_comparison"]["status"] == "COMPARED"
    policies.get_current.assert_called_once_with()
    for failure in (
        RiskPolicyNotFound("private missing context"),
        DataContractError("private malformed"),
        PersistenceError("private storage failure"),
    ):
        policies.get_current.side_effect = failure
        result = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
        assert result["total_allocated"] == D("200")
        assert result["policy_comparison"]["status"] == "UNAVAILABLE"
        assert "private" not in str(result["policy_comparison"])
    for failure in (
        RuntimeError("unexpected bug"),
        TradingPartnerError("other failure", code="OTHER"),
        DataContractError("unrelated contract", code="UNRELATED_CONTRACT"),
    ):
        policies.get_current.side_effect = failure
        with pytest.raises(type(failure)):
            service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    policies.update.assert_not_called()
    snapshots.append_account.assert_not_called()
    uow.instruments.upsert_instrument.assert_not_called()


@pytest.mark.asyncio
async def test_policy_comparison_api_keeps_decimal_strings_and_omits_private_key():
    service, _, _ = service_fixture()
    service._risk_policies = Mock(get_current=Mock(return_value=policy()))
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(portfolio_budget=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic") as client:
        response = await client.post("/api/portfolio/budget/preview", json=payload())
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    comparison = response.json()["data"]["policy_comparison"]
    assert comparison["checks"][0]["limit_percent"] == "50"
    assert comparison["checks"][0]["before"]["denominator_value"] == "2000"
    assert comparison["checks"][0]["before"]["value_percent"] == "50.000000"
    assert "idempotency_key" not in response.text
    assert "synthetic-private-policy-key" not in response.text


@pytest.mark.parametrize(
    "is_default,confirmer",
    [
        (True, RiskConfirmer.USER),
        (False, RiskConfirmer.SYSTEM_DEFAULT),
    ],
)
def test_inconsistent_policy_provenance_is_not_a_threshold_authority(is_default, confirmer):
    _, result = comparison(
        saved_policy=policy(
            is_system_default=is_default,
            confirmed_by=confirmer,
        )
    )
    assert result["policy"] is None and result["status"] == "UNAVAILABLE"
    assert "RISK_POLICY_UNAVAILABLE" in result["warning_codes"]
    assert all(check["limit_percent"] is None for check in result["checks"])


def test_current_policy_created_after_snapshot_is_explicitly_applied_now():
    old = NOW - timedelta(days=2)
    _, result = comparison(
        account=snapshot(account_as_of=old, fetched_at=old),
        saved_policy=policy(created_at=NOW),
    )
    assert result["as_of"] == NOW and result["policy"]["created_at"] == NOW
    assert result["status"] == "COMPARED"


def test_real_sqlalchemy_policy_read_failure_is_sanitized_and_budget_survives():
    # Disposable empty SQLite intentionally lacks the policy table. The real
    # SQLAlchemy read failure must cross infrastructure as a typed safe error.
    engine = create_engine("sqlite+pysqlite:///:memory:")
    repository = SqlAlchemyRiskPolicyRepository(engine)
    try:
        with pytest.raises(PersistenceError) as failure:
            repository.get_current()
        assert failure.value.code == "PERSISTENCE_ERROR"
        assert "SELECT" not in str(failure.value)
        assert "no such table" not in str(failure.value)
        service, snapshots, uow = service_fixture()
        service._risk_policies = RiskPolicyService(repository, Mock(), Mock())
        result = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
        assert result["total_allocated"] == D("200")
        assert result["policy_comparison"]["status"] == "UNAVAILABLE"
        assert "RISK_POLICY_UNAVAILABLE" in result["warning_codes"]
        snapshots.append_account.assert_not_called()
        uow.instruments.upsert_instrument.assert_not_called()
    finally:
        engine.dispose()


@pytest.fixture
def persisted_policy_repository():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    RiskPolicyRow.__table__.create(engine)
    repository = SqlAlchemyRiskPolicyRepository(engine)
    repository.append(policy())
    try:
        yield engine, repository
    finally:
        engine.dispose()


def test_budget_can_compare_the_policy_saved_at_the_snapshot(persisted_policy_repository):
    _, repository = persisted_policy_repository
    earlier = policy()
    repository.append(policy(
        policy_id="risk_policy_00000000-0000-7000-8000-000000000002",
        version=5,
        created_at=earlier.created_at + timedelta(microseconds=1),
        idempotency_key="synthetic-next-policy",
    ))
    service, snapshots, _ = service_fixture()
    service._risk_policies = RiskPolicyService(repository, Mock(), Mock())
    snapshots.get_account.return_value = snapshot(account_as_of=earlier.created_at)

    current = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    request = PortfolioBudgetPreviewInput.model_validate(payload(policy_at_snapshot=True))
    historical = service.preview(request)
    assert current["policy_comparison"]["policy"]["version"] == 5
    assert historical["policy_comparison"]["policy"]["version"] == 4
    assert historical["policy_cutoff"] == earlier.created_at

    snapshots.get_account.return_value = snapshot(
        account_as_of=earlier.created_at - timedelta(days=1),
    )
    unavailable = service.preview(request)
    assert unavailable["policy_comparison"]["status"] == "UNAVAILABLE"
    assert unavailable["policy_comparison"]["policy"] is None
    for field in ("total_allocated", "revalued_nav", "residual_cash"):
        assert current[field] == historical[field] == unavailable[field]


@pytest.mark.parametrize(
    "field,value",
    [
        ("created_at", "synthetic-private-invalid-date"),
        ("single_position_max_percent", "synthetic-private-invalid-decimal"),
        ("created_at", b"synthetic-private-invalid-date"),
    ],
)
def test_real_malformed_policy_rows_cannot_erase_a_usable_budget(
    persisted_policy_repository,
    field,
    value,
):
    engine, repository = persisted_policy_repository
    # SQLite accepts these values despite column affinity and numeric CAST
    # checks; exercise the real persisted row, not a mocked decode exception.
    with engine.begin() as connection:
        connection.execute(RiskPolicyRow.__table__.update().values({field: value}))
    with pytest.raises(PersistenceError) as failure:
        repository.get_current()
    assert failure.value.code == "PERSISTENCE_ERROR"
    assert "synthetic-private" not in str(failure.value)
    assert not failure.value.details
    service, snapshots, uow = service_fixture()
    service._risk_policies = RiskPolicyService(repository, Mock(), Mock())
    result = service.preview(PortfolioBudgetPreviewInput.model_validate(payload()))
    assert result["total_allocated"] == D("200")
    assert result["policy_comparison"]["status"] == "UNAVAILABLE"
    assert result["policy_comparison"]["policy"] is None
    assert "synthetic-private" not in str(result["policy_comparison"])
    snapshots.append_account.assert_not_called()
    uow.instruments.upsert_instrument.assert_not_called()


def test_unrelated_policy_decoder_programming_errors_still_propagate(
    persisted_policy_repository,
    monkeypatch,
):
    _, repository = persisted_policy_repository

    def broken_decoder(_):
        raise RuntimeError("synthetic programming failure")

    monkeypatch.setattr(
        "infrastructure.persistence.risk_policy_repository._to_domain",
        broken_decoder,
    )
    with pytest.raises(RuntimeError, match="synthetic programming failure"):
        repository.get_current()
