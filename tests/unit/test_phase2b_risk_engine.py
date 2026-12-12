"""Focused Phase 2B risk policy and deterministic evaluation coverage."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest

from application.dto.risk import RiskCheckInput, RiskPolicyUpdateInput
from application.dto.tool_envelope import ErrorInfo, ToolEnvelope
from application.services.risk_engine_service import RiskEngineService
from application.services.risk_policy_service import RiskPolicyService
from domain.common.enums import Freshness, VendorId
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountOpenOrderSide,
    AccountOpenOrderStatus,
    AccountPositionSide,
)
from domain.portfolio.models import AccountOpenOrder, AccountPosition, AccountSnapshot
from domain.risk.enums import RiskCheckStatus, RiskConfirmer, RiskOverallStatus
from domain.risk.models import RiskPolicy
from interfaces.mcp.server import PUBLIC_TOOL_NAMES
from mcp_helpers import routed_mcp_server

NOW = datetime(2026, 7, 20, 12, tzinfo=UTC)


def _policy(*, system_default: bool = True) -> RiskPolicy:
    return RiskPolicy(
        policy_id="risk_policy_00000000-0000-7000-8000-000000000001",
        version=1,
        single_position_max_percent=Decimal("20"),
        gross_exposure_max_percent=Decimal("120"),
        minimum_cash_percent=Decimal("5"),
        margin_usage_max_percent=Decimal("25"),
        max_account_age_seconds=3600,
        max_price_age_seconds=900,
        is_system_default=system_default,
        confirmed_by=(RiskConfirmer.SYSTEM_DEFAULT if system_default else RiskConfirmer.USER),
        created_at=NOW,
        idempotency_key="default" if system_default else "confirmed",
    )


def _position(symbol: str, value: str, *, price_time: datetime | None = NOW) -> AccountPosition:
    return AccountPosition(
        instrument_id=f"equity:US:{symbol}",
        side=AccountPositionSide.LONG,
        quantity=Decimal("1"),
        sellable_quantity=Decimal("1"),
        average_cost=None,
        diluted_cost=None,
        market_price=Decimal(value) if price_time is not None else None,
        market_price_at=price_time,
        market_value=Decimal(value),
        unrealized_pnl=None,
        realized_pnl=None,
        currency="USD",
    )


def _account(
    *positions: AccountPosition,
    currency: str = "USD",
    cash: Decimal = Decimal("100"),
) -> AccountSnapshot:
    return AccountSnapshot(
        snapshot_id="snapshot_00000000-0000-7000-8000-000000000001",
        account_ref="acct_test",
        provider=VendorId.MANUAL_CSV,
        environment=AccountEnvironment.REAL,
        base_currency=currency,
        account_as_of=NOW - timedelta(minutes=5),
        fetched_at=NOW,
        cash=cash,
        buying_power=Decimal("100"),
        net_assets=Decimal("1000"),
        margin_used=Decimal("0"),
        positions=tuple(positions),
        open_orders=(),
        degraded=False,
        warning_codes=(),
    )


class _Accounts:
    def __init__(self, snapshots: tuple[AccountSnapshot, ...]) -> None:
        self.snapshots = snapshots

    def get_snapshots(self, _ids: tuple[str, ...]) -> tuple[AccountSnapshot, ...]:
        return self.snapshots

    async def refresh(self, **_kwargs: object) -> None:
        raise AssertionError("durable risk checks must not refresh account providers")


class _Policies:
    def __init__(self, policy: RiskPolicy) -> None:
        self.policy = policy

    def get_current(self) -> RiskPolicy:
        return self.policy


@pytest.mark.asyncio
async def test_risk_check_reports_breach_and_unconfirmed_default() -> None:
    account = _account(_position("NVDA", "250"), _position("MSFT", "250"))
    service = RiskEngineService(_Accounts((account,)), _Policies(_policy()))  # type: ignore[arg-type]

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    concentration = [
        item for item in result.checks if item.rule_code == "SINGLE_POSITION_CONCENTRATION"
    ]
    assert {item.status for item in concentration} == {RiskCheckStatus.BREACH}
    assert result.overall_status is RiskOverallStatus.BREACH
    assert "RISK_POLICY_DEFAULT_UNCONFIRMED" in result.data_quality_codes
    assert result.execution_effect is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("known_market_value", "gross_status", "overall"),
    [
        ("250", RiskCheckStatus.NOT_EVALUATED, RiskOverallStatus.INCOMPLETE),
        ("1200", RiskCheckStatus.NOT_EVALUATED, RiskOverallStatus.INCOMPLETE),
        ("1250", RiskCheckStatus.BREACH, RiskOverallStatus.BREACH),
    ],
)
async def test_partial_position_valuations_cannot_establish_exact_exposure(
    known_market_value: str, gross_status: RiskCheckStatus, overall: RiskOverallStatus
) -> None:
    account = _account(
        _position("NVDA", known_market_value),
        replace(_position("MSFT", "100", price_time=None), market_value=None),
    )
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    concentrations = [c for c in result.checks if c.rule_code == "SINGLE_POSITION_CONCENTRATION"]
    assert {c.scope for c in concentrations} == {"equity:US:NVDA/USD", "equity:US:MSFT/USD"}
    assert all(
        c.actual is None and c.status is RiskCheckStatus.NOT_EVALUATED for c in concentrations
    )
    gross = next(c for c in result.checks if c.rule_code == "GROSS_EXPOSURE_TO_NAV")
    assert (gross.status, gross.actual) == (gross_status, None)
    assert "MISSING_MARKET_VALUE" in result.data_quality_codes
    assert result.overall_status is overall


@pytest.mark.asyncio
async def test_missing_local_valuation_preserves_other_currency_concentration() -> None:
    account = _account(
        _position("NVDA", "250"),
        replace(
            _position("ALT", "100", price_time=None),
            instrument_id="equity:A_SHARE:600000", currency="CNY", market_value=None,
        ),
    )
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    by_scope = {c.scope: c for c in result.checks if c.rule_code == "SINGLE_POSITION_CONCENTRATION"}
    assert by_scope["equity:A_SHARE:600000/CNY"].actual is None
    usd = by_scope["equity:US:NVDA/USD"]
    assert (usd.status, usd.actual) == (RiskCheckStatus.BREACH, Decimal("100"))
    gross = next(c for c in result.checks if c.rule_code == "GROSS_EXPOSURE_TO_NAV")
    assert gross.status is RiskCheckStatus.NOT_EVALUATED
    assert "FX_CONVERSION_UNAVAILABLE" in result.data_quality_codes


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("instrument", "status", "price", "filled_reported", "warning"),
    [
        ("equity:US:MSFT", AccountOpenOrderStatus.PENDING, None, True,
         "OPEN_ORDER_PRICE_UNAVAILABLE"),
        ("equity:US:MSFT", AccountOpenOrderStatus.PENDING, Decimal(0), True,
         "OPEN_ORDER_PRICE_UNAVAILABLE"),
        ("equity:US:MSFT", AccountOpenOrderStatus.UNKNOWN, Decimal(1), True,
         "OPEN_ORDER_STATUS_UNKNOWN"),
        ("equity:US:MSFT", AccountOpenOrderStatus.PENDING, Decimal(1), None,
         "OPEN_ORDER_FILL_QUANTITY_UNAVAILABLE"),
        ("equity:US:MSFT", AccountOpenOrderStatus.PENDING, Decimal(1), False,
         "OPEN_ORDER_FILL_QUANTITY_UNAVAILABLE"),
        ("cfd:OTC:XAUUSD", AccountOpenOrderStatus.PENDING, Decimal(1), True,
         "OPEN_ORDER_CURRENCY_UNAVAILABLE"),
    ],
)
async def test_unvalued_buy_withholds_affected_concentration_and_total(
    instrument, status, price, filled_reported, warning
) -> None:
    order = AccountOpenOrder(
        "open-buy", instrument, AccountOpenOrderSide.BUY, status, Decimal(4), Decimal(0),
        price, NOW, filled_quantity_reported=filled_reported,
    )
    account = replace(_account(_position("NVDA", "250")), open_orders=(order,))
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    checks = {c.rule_code: c for c in result.checks}
    coverage = checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"]
    assert (coverage.status, coverage.actual, coverage.limit) == (
        RiskCheckStatus.NOT_EVALUATED, 0, 1,
    )
    assert warning in result.data_quality_codes
    (evidence,) = result.buy_order_valuations
    assert evidence.provider_order_id == order.provider_order_id and warning in evidence.reasons
    assert evidence.value is None and evidence.snapshot_id == account.snapshot_id
    concentrations = [c for c in result.checks if c.rule_code == "SINGLE_POSITION_CONCENTRATION"]
    assert any(c.scope == "equity:US:NVDA/USD" for c in concentrations)
    assert all(
        c.actual is None and c.status is RiskCheckStatus.NOT_EVALUATED for c in concentrations
    )
    gross = checks["GROSS_EXPOSURE_TO_NAV"]
    assert (gross.status, gross.actual) == (RiskCheckStatus.NOT_EVALUATED, None)
    assert result.overall_status is RiskOverallStatus.INCOMPLETE


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("warning", "known_value", "gross_status"),
    [
        ("MOOMOO_OPEN_ORDERS_UNAVAILABLE", "100", RiskCheckStatus.NOT_EVALUATED),
        ("SCHWAB_COMPLEX_OPEN_ORDER_NOT_INGESTED", "1250", RiskCheckStatus.BREACH),
        ("SCHWAB_OPEN_ORDERS_NOT_INGESTED", "1200", RiskCheckStatus.NOT_EVALUATED),
    ],
)
async def test_order_inventory_gap_preserves_only_provable_exposure(
    warning, known_value, gross_status,
):
    account = replace(_account(_position("NVDA", known_value)), warning_codes=(warning,))
    service = RiskEngineService(_Accounts((account,)), _Policies(_policy(system_default=False)))
    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)
    checks = {item.rule_code: item for item in result.checks}
    unknown = (
        "OPEN_BUY_ORDERS_PRESENT", "OPEN_SELL_ORDERS_PRESENT", "SINGLE_POSITION_CONCENTRATION",
    )
    for rule in unknown:
        assert checks[rule].status is RiskCheckStatus.NOT_EVALUATED and checks[rule].actual is None
    coverage = checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"]
    assert coverage.status is RiskCheckStatus.NOT_EVALUATED and coverage.limit is None
    assert checks["GROSS_EXPOSURE_TO_NAV"].status is gross_status
    assert checks["GROSS_EXPOSURE_TO_NAV"].actual is None
    assert checks["MINIMUM_CASH_PERCENT"].status is RiskCheckStatus.PASS


@pytest.mark.asyncio
async def test_duplicate_order_rows_count_once_and_conflicts_preserve_independent_checks():
    order = AccountOpenOrder(
        "same-id", "equity:US:MSFT", AccountOpenOrderSide.BUY, AccountOpenOrderStatus.PENDING,
        Decimal(10), Decimal(0), Decimal(10), NOW, filled_quantity_reported=True,
    )

    async def evaluate(*orders):
        account = replace(_account(_position("NVDA", "100")), open_orders=orders)
        service = RiskEngineService(_Accounts((account,)), _Policies(_policy()))
        result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)
        return {item.rule_code: item for item in result.checks}, result.data_quality_codes

    checks, _ = await evaluate(order, order)
    assert checks["OPEN_BUY_ORDERS_PRESENT"].actual == 1
    assert checks["GROSS_EXPOSURE_TO_NAV"].actual == Decimal(20)
    checks, warnings = await evaluate(order, replace(order, quantity=Decimal(2)))
    assert "OPEN_ORDER_RECORDS_CONFLICT" in warnings
    assert checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"].status is RiskCheckStatus.NOT_EVALUATED
    assert checks["OPEN_SELL_ORDERS_PRESENT"].status is RiskCheckStatus.PASS
    assert checks["GROSS_EXPOSURE_TO_NAV"].actual is None
    checks, warnings = await evaluate(replace(order, submitted_at=NOW + timedelta(microseconds=1)))
    assert "OPEN_ORDER_AFTER_SNAPSHOT" in warnings
    assert checks["GROSS_EXPOSURE_TO_NAV"].actual is None
    sell = replace(order, side=AccountOpenOrderSide.SELL)
    checks, _ = await evaluate(sell, replace(sell, quantity=Decimal(2)))
    assert checks["OPEN_SELL_ORDERS_PRESENT"].status is RiskCheckStatus.NOT_EVALUATED
    assert checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"].status is RiskCheckStatus.PASS
    assert checks["GROSS_EXPOSURE_TO_NAV"].actual == Decimal(10)


@pytest.mark.asyncio
@pytest.mark.parametrize(("instrument", "verified", "warning"), [
    ("equity:US:MSFT", False, "OPEN_ORDER_TYPE_UNVERIFIED"),
    ("option:US:MSFT261218C00500000", True, "OPEN_ORDER_NOTIONAL_BASIS_UNAVAILABLE"),
    ("etf:US:DEMO", True, None),
])
async def test_broker_order_value_requires_verified_share_units_and_limit(
    instrument, verified, warning,
):
    order = AccountOpenOrder(
        "order-id", instrument, AccountOpenOrderSide.BUY, AccountOpenOrderStatus.PARTIAL,
        Decimal(4), Decimal(1), Decimal(5), NOW, single_limit_verified=verified,
    )
    account = replace(_account(_position("NVDA", "100")), provider=VendorId.SCHWAB,
                      open_orders=(order,))
    result, _ = await RiskEngineService(_Accounts((account,)), _Policies(_policy())).check(
        RiskCheckInput(), effective_as_of=NOW,
    )
    checks = {item.rule_code: item for item in result.checks}
    assert checks["OPEN_BUY_ORDERS_PRESENT"].actual == 1
    if warning is None:
        assert checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"].status is RiskCheckStatus.PASS
        assert checks["GROSS_EXPOSURE_TO_NAV"].actual == Decimal("11.5")
    else:
        assert warning in result.data_quality_codes
        assert checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"].status is RiskCheckStatus.NOT_EVALUATED
        assert checks["GROSS_EXPOSURE_TO_NAV"].actual is None


@pytest.mark.asyncio
async def test_partial_broker_positions_cannot_establish_a_concentration_or_gross_pass():
    account = replace(
        _account(_position("NVDA", "100")), provider=VendorId.SCHWAB, degraded=True,
        warning_codes=("SCHWAB_UNSUPPORTED_ASSET_TYPE",),
    )
    result, _ = await RiskEngineService(_Accounts((account,)), _Policies(_policy())).check(
        RiskCheckInput(), effective_as_of=NOW,
    )
    checks = {item.rule_code: item for item in result.checks}
    assert checks["SINGLE_POSITION_CONCENTRATION"].status is RiskCheckStatus.NOT_EVALUATED
    assert checks["GROSS_EXPOSURE_TO_NAV"].status is RiskCheckStatus.NOT_EVALUATED
    assert checks["MINIMUM_CASH_PERCENT"].status is RiskCheckStatus.PASS
    assert "POSITION_COVERAGE_UNKNOWN" in result.data_quality_codes


@pytest.mark.asyncio
async def test_unverified_funds_withhold_nav_ratios_independently_of_concentration():
    account = replace(
        _account(_position("NVDA", "250")), provider=VendorId.MOOMOO,
        warning_codes=("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",),
    )
    service = RiskEngineService(_Accounts((account,)), _Policies(_policy()))
    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)
    checks = {item.rule_code: item for item in result.checks}
    for rule in ("MINIMUM_CASH_PERCENT", "MARGIN_USAGE_PERCENT", "GROSS_EXPOSURE_TO_NAV"):
        assert checks[rule].status is RiskCheckStatus.NOT_EVALUATED and checks[rule].actual is None
    assert checks["SINGLE_POSITION_CONCENTRATION"].status is RiskCheckStatus.BREACH


@pytest.mark.asyncio
@pytest.mark.parametrize("micros", [0, 1])
async def test_account_and_price_age_keep_exact_threshold(micros):
    price_at = NOW - timedelta(seconds=900, microseconds=micros)
    account = replace(
        _account(_position("NVDA", "100", price_time=price_at)),
        account_as_of=NOW - timedelta(seconds=3600, microseconds=micros),
        warning_codes=("SCHWAB_OPEN_ORDER_TIME_UNAVAILABLE",),
    )
    result, _ = await RiskEngineService(_Accounts((account,)), _Policies(_policy())).check(
        RiskCheckInput(), effective_as_of=NOW,
    )
    checks = {item.rule_code: item for item in result.checks}
    for rule, seconds in (("ACCOUNT_AGE", 3600), ("PRICE_AGE", 900)):
        assert checks[rule].actual == seconds + Decimal(micros).scaleb(-6)
        assert checks[rule].status is (RiskCheckStatus.BREACH if micros else RiskCheckStatus.PASS)
    assert checks["OPEN_BUY_ORDER_VALUATION_COVERAGE"].status is RiskCheckStatus.PASS


@pytest.mark.asyncio
async def test_missing_price_time_is_incomplete_not_pass() -> None:
    account = _account(
        _position("NVDA", "100", price_time=None),
        _position("MSFT", "100"),
        _position("AAPL", "100"),
        _position("AMZN", "100"),
        _position("GOOG", "100"),
    )
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    price_check = next(item for item in result.checks if item.rule_code == "PRICE_AGE")
    assert price_check.status is RiskCheckStatus.NOT_EVALUATED
    assert result.overall_status is RiskOverallStatus.INCOMPLETE
    assert "PRICE_TIME_UNAVAILABLE" in result.data_quality_codes


@pytest.mark.asyncio
async def test_negative_cash_ratio_is_a_breach_not_a_contract_error() -> None:
    account = _account(_position("TTWO", "250"), cash=Decimal("-185.25"))
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    cash_check = next(item for item in result.checks if item.rule_code == "MINIMUM_CASH_PERCENT")
    assert cash_check.actual == Decimal("-18.52500")
    assert cash_check.status is RiskCheckStatus.BREACH
    assert result.overall_status is RiskOverallStatus.BREACH


@pytest.mark.asyncio
async def test_unavailable_margin_usage_is_incomplete_not_a_false_breach() -> None:
    account = _account(_position("TTWO", "250"))
    account = replace(
        account,
        margin_used=None,
        warning_codes=("MOOMOO_MARGIN_USAGE_UNAVAILABLE",),
    )
    service = RiskEngineService(
        _Accounts((account,)), _Policies(_policy(system_default=False))  # type: ignore[arg-type]
    )

    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)

    margin_check = next(item for item in result.checks if item.rule_code == "MARGIN_USAGE_PERCENT")
    assert margin_check.actual is None
    assert margin_check.status is RiskCheckStatus.NOT_EVALUATED
    assert "ACCOUNT_NAV_OR_MARGIN_UNAVAILABLE" in result.data_quality_codes


def test_policy_update_is_versioned_and_idempotent(fixed_clock, id_generator) -> None:
    class Repository:
        current = _policy()

        def get_current(self) -> RiskPolicy:
            return self.current

        def get_by_idempotency_key(self, key: str) -> RiskPolicy | None:
            return self.current if self.current.idempotency_key == key else None

        def append(self, policy: RiskPolicy) -> RiskPolicy:
            self.current = policy
            return policy

    repository = Repository()
    service = RiskPolicyService(repository, fixed_clock, id_generator)
    request = RiskPolicyUpdateInput(
        single_position_max_percent=Decimal("15"),
        gross_exposure_max_percent=Decimal("100"),
        minimum_cash_percent=Decimal("10"),
        margin_usage_max_percent=Decimal("20"),
        max_account_age_seconds=1800,
        max_price_age_seconds=600,
        expected_version=1,
        confirmed_by="user",
        idempotency_key="confirm-risk-v2",
    )

    first = service.update(request)
    replay = service.update(request)

    assert first.version == 2
    assert first.is_system_default is False
    assert first.confirmed_by is RiskConfirmer.USER
    assert replay == first


@pytest.mark.asyncio
async def test_compact_risk_handlers_validate_and_delegate() -> None:
    envelope = ToolEnvelope.failure(
        request_id="req_risk",
        market=None,
        as_of=NOW,
        fetched_at=NOW,
        freshness=Freshness.UNKNOWN,
        errors=(
            ErrorInfo(code="STUB", message="stub", retryable=False, details={}),
        ),
    )
    container = MagicMock()
    container.settings.mcp_server_name = "risk-test"
    coordinator = MagicMock()
    coordinator.get_policy.return_value = envelope
    coordinator.update_policy.return_value = envelope
    coordinator.check = AsyncMock(return_value=envelope)
    container.services.risk = coordinator
    manager = routed_mcp_server(container)._tool_manager

    assert {tool.name for tool in manager.list_tools()} == set(PUBLIC_TOOL_NAMES)
    await manager.call_tool("portfolio_risk_get", {"request": {"operation": "policy"}})
    await manager.call_tool(
        "risk_policy_update",
        {
            "single_position_max_percent": "15",
            "gross_exposure_max_percent": "100",
            "minimum_cash_percent": "10",
            "margin_usage_max_percent": "20",
            "max_account_age_seconds": 1800,
            "max_price_age_seconds": 600,
            "expected_version": 1,
            "confirmed_by": "user",
            "idempotency_key": "risk-v2",
        },
    )
    await manager.call_tool(
        "portfolio_risk_get",
        {"request": {"operation": "check", "refresh_accounts": False}},
    )

    assert isinstance(coordinator.update_policy.call_args.args[0], RiskPolicyUpdateInput)
    assert isinstance(coordinator.check.await_args.args[0], RiskCheckInput)

@pytest.mark.asyncio
async def test_buy_ledger_separates_verified_value_from_unknown_remainder():
    known = AccountOpenOrder(
        "verified", "equity:US:NVDA", AccountOpenOrderSide.BUY, AccountOpenOrderStatus.PENDING,
        Decimal(4), Decimal(1), Decimal(11), NOW, True, True,
    )
    unknown = replace(known, provider_order_id="unknown", limit_price=None,
                      single_limit_verified=False)
    account = replace(_account(_position("NVDA", "250")), open_orders=(known, unknown))
    service = RiskEngineService(_Accounts((account,)), _Policies(_policy(system_default=False)))
    result, _ = await service.check(RiskCheckInput(), effective_as_of=NOW)
    evidence = {row.provider_order_id: row for row in result.buy_order_valuations}
    assert evidence["verified"].value == Decimal(33) and not evidence["verified"].reasons
    assert evidence["unknown"].value is None
    assert "OPEN_ORDER_PRICE_UNAVAILABLE" in evidence["unknown"].reasons
    assert next(c for c in result.checks if c.rule_code == "GROSS_EXPOSURE_TO_NAV").actual is None
