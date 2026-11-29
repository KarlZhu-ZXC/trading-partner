"""Explicit accounts share valuation assumptions, never each other's book cash."""

from dataclasses import replace
from datetime import timedelta
from decimal import Decimal, getcontext, localcontext

import pytest
from portfolio_budget_fixtures import NOW, ONE, TWO, buy, holding, snapshot
from test_budget_policy import policy

from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.portfolio.budget_policy import compare_combined_budget_policy
from domain.portfolio.budget_preview import calculate_budget_preview
from domain.portfolio.combined_budget import (
    COMBINED_BUDGET_ACCOUNT_LIMIT,
    CombinedBudgetBuy,
    calculate_combined_budget,
)
from domain.portfolio.enums import AccountEnvironment
from domain.portfolio.models import AccountFundsDetails, AccountNativeCash

D = Decimal
THREE = replace(ONE, instrument_id="equity:US:BUD3", symbol="BUD3", name="Synthetic Three")


def accounts():
    return (
        snapshot(snapshot_id="snapshot_a", account_ref="synthetic-a"),
        snapshot(
            snapshot_id="snapshot_b",
            account_ref="synthetic-b",
            cash=D("2500"),
            net_assets=D("5000"),
            positions=(holding(ONE, "5"), holding(THREE, "3")),
        ),
    )


def allocated(snapshot_id="snapshot_a", instrument=ONE, price="120", quantity="2"):
    return CombinedBudgetBuy(snapshot_id, buy(instrument, price, quantity))


def calculate(*buys, selected=None):
    return calculate_combined_budget(selected or accounts(), buys or (allocated(),), now=NOW)


def asset(result, instrument=ONE):
    return next(row for row in result["assets"] if row["instrument_id"] == instrument.instrument_id)


def test_global_assumed_price_revalues_hold_only_account_without_inventing_a_buy():
    first, second = accounts()
    result = calculate()
    first_result, held_result = result["accounts"]
    assert first_result["revalued_nav"] == D("10200")
    assert held_result["revalued_nav"] == D("5100")
    assert held_result["inputs"] == [] and held_result["total_allocated"] == D("0")
    assert held_result["residual_cash"] == second.cash
    held = asset(held_result)
    assert held["selected"] is False and held["assumed_price"] == D("120")
    assert held["valuation_basis"] == "ASSUMED_PRICE"
    assert held["before"] == held["after"]
    assert held["before"]["market_value"] == D("600")
    assert held["quantity_added"] == D("0") and held["trade_unit_basis"] == "UNCHANGED"
    total = asset(result)
    assert total["before"]["market_value"] == D("1800")
    assert total["after"]["market_value"] == D("2040")
    assert total["snapshot_ids"] == [first.snapshot_id, second.snapshot_id]
    assert result["revalued_nav"] == D("15300")
    assert result["total_allocated"] == D("240")
    assert result["original_cash"] == D("4000")
    assert result["residual_cash"] == D("3760")
    assert asset(result, THREE)["snapshot_ids"] == [second.snapshot_id]
    assert asset(result, THREE)["valuation_basis"] == "SNAPSHOT_VALUE"
    assert result["funding_status"] == "WITHIN_EACH_ACCOUNT_BOOK_CASH"
    assert result["basis"] == "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS"
    assert result["environment"] == "real" and result["execution_effect"] is False


def test_account_inputs_and_global_order_are_exact_and_zero_rows_require_proven_absence():
    buys = (allocated("snapshot_b", TWO, "60", "3"), allocated())
    result = calculate(*buys)
    assert [item["snapshot_id"] for item in result["inputs"]] == ["snapshot_b", "snapshot_a"]
    assert result["accounts"][0]["inputs"][0]["instrument_id"] == ONE.instrument_id
    assert result["accounts"][1]["inputs"][0]["instrument_id"] == TWO.instrument_id
    assert result["revalued_nav"] == D("15500")
    assert result["total_allocated"] == D("420")
    assert result["residual_cash"] == D("3580")
    absent = asset(result["accounts"][1], TWO)
    assert absent["before"]["market_value"] == absent["before"]["quantity"] == D("0")
    assert absent["after"]["market_value"] == D("180")
    assert absent["selected"] is True and absent["valuation_basis"] == "ASSUMED_PRICE"
    assert asset(result, TWO)["before"]["market_value"] == D("1200")
    assert asset(result, TWO)["after"]["market_value"] == D("1380")
    assert asset(result, ONE)["after"]["weight_percent"] == D("13.161290")


def test_saved_holdings_use_four_selected_snapshots_without_a_hypothetical_buy():
    first, second = accounts()
    third = replace(first, snapshot_id="snapshot_c", account_ref="synthetic-c")
    fourth = replace(second, snapshot_id="snapshot_d", account_ref="synthetic-d")
    selected = (first, second, third, fourth)
    result = calculate_combined_budget(selected, (), now=NOW)
    assert result["basis"] == "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS"
    assert result["revalued_nav"] == D("30000")
    assert result["original_cash"] == result["residual_cash"] == D("8000")
    assert result["inputs"] == [] and result["total_allocated"] == D("0")
    assert asset(result)["snapshot_ids"] == [item.snapshot_id for item in selected]
    assert asset(result)["before"] == asset(result)["after"]
    assert asset(result)["before"]["market_value"] == D("3000")
    assert all(row["valuation_basis"] == "SNAPSHOT_VALUE" for row in result["assets"])
    incomplete = calculate_combined_budget(
        (*selected[:3], replace(fourth, warning_codes=("POSITION_COVERAGE_UNPROVEN",))),
        (),
        now=NOW,
    )
    assert incomplete["status"] == "UNAVAILABLE" and incomplete["assets"] == []
    assert incomplete["accounts"][0]["assets"]


@pytest.mark.parametrize(
    "scenario",
    [
        "same_snapshot",
        "same_account",
        "currency",
        "manual",
        "unselected_buy",
        "one_account",
        "too_many_accounts",
        "four_buys",
        "different_price",
        "different_identity",
    ],
)
def test_invalid_account_scope_or_global_price_is_rejected(scenario):
    first, second = accounts()
    selected = (first, second)
    buys = (allocated(),)
    if scenario == "same_snapshot":
        selected = (first, replace(second, snapshot_id=first.snapshot_id))
    elif scenario == "same_account":
        selected = (
            first,
            replace(first, snapshot_id="snapshot_later", fetched_at=NOW + timedelta(seconds=1)),
        )
    elif scenario == "currency":
        selected = (first, replace(second, base_currency="CNY"))
    elif scenario == "manual":
        selected = (first, replace(second, environment=AccountEnvironment.MANUAL))
    elif scenario == "unselected_buy":
        buys = (allocated("snapshot_unselected"),)
    elif scenario == "one_account":
        selected = (first,)
    elif scenario == "too_many_accounts":
        selected = tuple(
            replace(first, snapshot_id=f"snapshot_{i}", account_ref=f"account_{i}")
            for i in range(COMBINED_BUDGET_ACCOUNT_LIMIT + 1)
        )
    elif scenario == "four_buys":
        buys *= 4
    elif scenario == "different_price":
        buys = (allocated(), allocated("snapshot_b", price="121"))
    else:
        buys = (allocated(), allocated("snapshot_b", replace(ONE, name="Different identity")))
    with pytest.raises(DataContractError):
        calculate_combined_budget(selected, buys, now=NOW)


def test_matching_account_reference_at_different_brokers_is_not_duplicate_identity():
    first, second = accounts()
    second = replace(second, account_ref=first.account_ref, provider=VendorId.MOOMOO)
    assert calculate(selected=(first, second))["status"] == "CALCULATED"


@pytest.mark.parametrize("unknown_second_cash", [False, True])
def test_account_deficit_is_not_offset_by_other_account_cash_or_hidden_by_missing_cash(
    unknown_second_cash,
):
    first, second = accounts()
    first = replace(first, cash=D("100"))
    second = replace(second, cash=None if unknown_second_cash else D("5000"))
    result = calculate(selected=(first, second))
    assert result["accounts"][0]["residual_cash"] == D("-140")
    assert result["funding_status"] == "ACCOUNT_DEFICIT"
    assert result["status"] == ("UNKNOWN" if unknown_second_cash else "CALCULATED")
    assert result["residual_cash"] == (None if unknown_second_cash else D("4860"))
    assert result["original_cash"] == (None if unknown_second_cash else D("5100"))
    assert result["assets"] and result["revalued_nav"] == D("15300")


def test_known_deficit_survives_unavailable_nav_while_single_account_contract_stays_unchanged():
    first, second = accounts()
    first = replace(first, net_assets=None, cash=D("100"))
    single = calculate_budget_preview(first, (buy(price="120", quantity="2"),), now=NOW)
    assert single["funding_status"] == "UNKNOWN" and single["residual_cash"] is None
    combined = calculate(selected=(first, second))
    assert combined["status"] == "UNAVAILABLE" and combined["assets"] == []
    assert combined["revalued_nav"] is None and combined["funding_status"] == "ACCOUNT_DEFICIT"
    assert combined["accounts"][0]["total_allocated"] == D("240")
    assert combined["accounts"][0]["residual_cash"] == D("-140")
    assert combined["accounts"][1]["assets"]
    assert combined["total_allocated"] == D("240")


def test_unverified_moomoo_report_uses_only_cash_in_the_exact_native_currency():
    first, second = accounts()
    first = replace(
        first, provider=VendorId.MOOMOO,
        warning_codes=("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED",),
        funds_details=AccountFundsDetails(None, (
            AccountNativeCash("USD", D("0"), None, None),
            AccountNativeCash("HKD", D("5000"), None, None),
        )),
    )
    single = calculate_budget_preview(first, (buy(price="120", quantity="2"),), now=NOW)
    result = calculate(selected=(first, second))
    assert result["accounts"][0]["account"]["cash"] == single["account"]["cash"] == D("0")
    assert result["accounts"][0]["residual_cash"] == single["residual_cash"] == D("-240")
    assert result["original_cash"] == second.cash
    assert result["funding_status"] == "ACCOUNT_DEFICIT"
    assert result["revalued_nav"] is single["revalued_nav"] is None


def test_future_account_time_cannot_supply_a_cash_verdict_or_partial_aggregate():
    first, second = accounts()
    future = NOW + timedelta(seconds=1)
    first = replace(first, cash=D("100"), account_as_of=future, fetched_at=future)
    result = calculate(selected=(first, second))
    assert result["status"] == "UNAVAILABLE"
    assert result["funding_status"] == "UNKNOWN"
    assert result["accounts"][0]["residual_cash"] is None
    assert result["total_allocated"] is None and result["original_cash"] is None
    assert result["assets"] == [] and result["revalued_nav"] is None


def test_hold_only_coverage_and_missing_etf_identity_cannot_be_assumed_zero():
    first, second = accounts()
    second = replace(second, warning_codes=("ASSET_TYPE_ASSUMED_EQUITY",))
    result = calculate(allocated(instrument=TWO, price="60"), selected=(first, second))
    assert result["status"] == "UNAVAILABLE" and result["assets"] == []
    assert result["accounts"][0]["assets"]
    assert result["accounts"][1]["assets"] == []
    assert "POSITION_COVERAGE_UNKNOWN" in result["accounts"][1]["warning_codes"]
    assert result["accounts"][1]["total_allocated"] == D("0")
    second = replace(second, warning_codes=(), positions=(replace(holding(), market_value=None),))
    result = calculate(selected=(first, second))
    assert result["revalued_nav"] is None and result["assets"] == []
    assert "POSITION_MARKET_VALUE_UNAVAILABLE" in result["warning_codes"]


def test_snapshot_time_ranges_and_non_simultaneous_warning_remain_explicit():
    first, second = accounts()
    first = replace(
        first, account_as_of=NOW - timedelta(hours=3), fetched_at=NOW - timedelta(hours=2)
    )
    second = replace(second, account_as_of=NOW - timedelta(hours=1))
    result = calculate(selected=(first, second))
    assert result["account_as_of_min"] == first.account_as_of
    assert result["account_as_of_max"] == second.account_as_of
    assert result["fetched_at_min"] == first.fetched_at
    assert result["fetched_at_max"] == second.fetched_at
    assert result["as_of"] == NOW
    assert "ACCOUNT_SNAPSHOT_TIMES_DIFFER" in result["warning_codes"]
    assert "CASH_NOT_TRANSFERRED_BETWEEN_ACCOUNTS" in result["warning_codes"]


@pytest.mark.parametrize("precision", [6, 28])
def test_combined_exact_aggregation_and_policy_breach_survive_sparse_exponents(precision):
    first, second = accounts()
    first = replace(
        first,
        positions=(replace(holding(), quantity=D("1E+120"), market_value=D("1E+120")),),
        net_assets=D("2E+120"),
        cash=D("1E+120"),
    )
    second = replace(
        second,
        positions=(replace(holding(TWO), quantity=D("1E+120"), market_value=D("1E+120")),),
        net_assets=D("2E+120"),
        cash=D("1E+120"),
    )
    saved = policy(gross_exposure_max_percent=D("50"))
    with localcontext() as ambient:
        ambient.prec = precision
        ambient.clear_flags()
        initial = ambient.copy()
        result = calculate(
            allocated(price="1", quantity="1"),
            allocated("snapshot_b", THREE, "0.01", "1"),
            selected=(first, second),
        )
        compared = compare_combined_budget_policy(
            result,
            instrument_ids=tuple(row["instrument_id"] for row in result["assets"]),
            policy=saved,
            now=NOW,
        )
        assert getcontext().prec == initial.prec and getcontext().flags == initial.flags
    assert result["revalued_nav"] == D("4E+120")
    assert result["total_allocated"] == D("1.01")
    assert asset(result, THREE)["after"]["market_value"] == D("0.01")
    with localcontext() as verify:
        verify.prec = 300
        assert result["residual_cash"] + result["total_allocated"] == result["original_cash"]
        assert asset(result)["after"]["market_value"] - D("1E+120") == D("1")
    for check in compared["checks"]:
        if (
            check["rule_code"] == "GROSS_SECURITY_EXPOSURE"
            or check["instrument_id"] == ONE.instrument_id
        ):
            assert check["after"]["value_percent"] == D("50")
            assert check["after"]["status"] == "BREACH"


def test_combined_policy_shares_exact_policy_metadata_but_never_tests_pooled_cash():
    first, second = accounts()
    result = calculate(selected=(replace(first, cash=None), second))
    compared = compare_combined_budget_policy(
        result,
        instrument_ids=tuple(row["instrument_id"] for row in result["assets"]),
        policy=policy(),
        now=NOW,
    )
    assert compared["scope"] == "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS"
    assert compared["status"] == "COMPARED"  # Missing cash cannot erase complete security data.
    assert {row["rule_code"] for row in compared["checks"]} == {
        "POSITION_CONCENTRATION",
        "GROSS_SECURITY_EXPOSURE",
    }
    assert compared["policy"]["version"] == 4 and "idempotency_key" not in compared["policy"]
    assert "BOOK_CASH_POLICY_NOT_APPLIED_TO_COMBINED_BALANCE" in compared["warning_codes"]
    missing = compare_combined_budget_policy(
        result,
        instrument_ids=tuple(row["instrument_id"] for row in result["assets"]),
        policy=None,
        now=NOW,
    )
    assert missing["status"] == "UNAVAILABLE" and missing["policy"] is None
    assert all(row["after"]["status"] == "NOT_EVALUATED" for row in missing["checks"])


def test_three_selected_accounts_include_hold_only_empty_account_without_a_fake_trade():
    first, second = accounts()
    third = snapshot(
        snapshot_id="snapshot_c",
        account_ref="synthetic-c",
        positions=(),
        cash=None,
    )
    result = calculate(selected=(first, second, third))
    empty = result["accounts"][2]
    assert empty["inputs"] == [] and empty["total_allocated"] == D("0")
    assert empty["assets"][0]["selected"] is False
    assert empty["assets"][0]["valuation_basis"] == "ASSUMED_PRICE"
    assert empty["assets"][0]["before"]["market_value"] == D("0")
    assert result["status"] == "UNKNOWN" and result["funding_status"] == "UNKNOWN"
    assert result["revalued_nav"] == D("25300")
    assert asset(result)["snapshot_ids"] == ["snapshot_a", "snapshot_b", "snapshot_c"]
