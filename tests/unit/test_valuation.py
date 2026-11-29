from contextlib import nullcontext
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, localcontext
from types import SimpleNamespace as NS

import pytest
from pydantic import ValidationError

from application.dto.valuation import (
    ValuationAssumptionsInput,
    ValuationCalculateInput,
    ValuationFilingComparisonInput,
    ValuationSourceInput,
)
from application.ports.market_session_calendar import MarketSession
from application.services.filing_trading_basis import read_filing_trading_basis
from application.services.split_price_comparison import compare_split_prices
from application.services.valuation_service import ValuationService
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError
from domain.market.models import MarketBar
from domain.portfolio.cycle_excursion import DailyExecutionPrices, ReportedShareSplit
from domain.valuation.filing_basis import ReportedSplit
from domain.valuation.models import INSURANCE_EX_AOCI_METHOD, calculate_eps_multiple

NOW = datetime(2026, 9, 14, tzinfo=UTC)


def assumptions(**changes):
    return ValuationAssumptionsInput(
        **dict(
            normalization_factor="1",
            normalization_step="0.2",
            pe_multiple="20",
            pe_step="5",
            business_model="operating_company",
            rationale="Synthetic normalized earnings assumption",
        )
        | changes
    )


def test_exact_reproducible_per_share_sensitivity_without_enterprise_value():
    with localcontext() as context:
        context.prec = 6
        result = calculate_eps_multiple(Decimal("2.5"), assumptions().to_domain())
    assert result == calculate_eps_multiple(Decimal("2.5"), assumptions().to_domain())
    assert result["per_share_value"] == "50.0000"
    assert result["sensitivity"][0]["per_share_value"] == "30.0000"
    assert result["sensitivity"][-1]["per_share_value"] == "75.0000"
    assert len(result["sensitivity"]) == 9
    assert result["enterprise_value"] is None and result["aggregate_equity_value"] is None


@pytest.mark.parametrize(
    "changes",
    [
        {"business_model": "bank"},
        {"business_model": "insurance"},
        {"business_model": "reit"},
        {"pe_step": "20"},
        {"normalization_step": "1"},
        {"rationale": " "},
        {"pe_multiple": "NaN"},
        {"normalization_factor": "Infinity"},
    ],
)
def test_unsupported_or_invalid_assumptions_fail(changes):
    with pytest.raises((ValidationError, DataContractError)):
        assumptions(**changes).to_domain()


def test_missing_assumptions_and_client_facts_rejected():
    with pytest.raises(ValidationError):
        ValuationAssumptionsInput(business_model="operating_company")
    with pytest.raises(ValidationError):
        ValuationCalculateInput(source_token="x", assumptions=assumptions(), eps_diluted="999")
    with pytest.raises(DataContractError):
        calculate_eps_multiple(Decimal("-1"), assumptions().to_domain())


def synthetic_service(**period_changes):
    period = NS(
        **(
            dict(
                period_start=date(2025, 1, 1),
                period_end=date(2025, 12, 31),
                filed_at=NOW - timedelta(days=150),
                accession="0000000000-26-000001",
                filing_form="10-K",
                currency="USD",
                line_items=(("eps_diluted", "2.5"),),
            )
            | period_changes
        )
    )
    result = NS(
        ok=True,
        data=NS(instrument_id="equity:US:SYNTH", income=[period], balance_sheet=[], cash_flow=[]),
        sources=[NS(name="sec_edgar")],
        request_id="req_synthetic",
        degraded=False,
        warnings=[],
    )
    calls = []

    async def get(request):
        calls.append(request)
        return result

    clock = NS(now=lambda: NOW)
    uow = NS(subjects=NS(get=lambda _: NS(primary_instrument_id="equity:US:SYNTH")))
    service = ValuationService(
        lambda: nullcontext(uow), NS(get_fundamental_statements=get), None, clock
    )
    return service, result, calls, clock


@pytest.mark.asyncio
async def test_server_source_scope_expiry_and_no_calculation_network():
    service, result, calls, clock = synthetic_service()
    source = await service.prepare("s1")
    request = ValuationCalculateInput(
        source_token=source["source_token"], assumptions=assumptions()
    )
    assert service.calculate("s1", request)["per_share_value"] == "50.0000"
    assert len(calls) == 1
    with pytest.raises(DataContractError):
        service.calculate("s2", request)
    clock.now = lambda: NOW + timedelta(hours=2)
    with pytest.raises(DataContractError):
        service.calculate("s1", request)


@pytest.mark.asyncio
async def test_bank_book_uses_same_filing_common_share_facts_and_purpose_bound_token():
    service, response, calls, _ = synthetic_service(line_items=(("eps_diluted", "-2"),))
    filing = response.data.income[0]
    balance = NS(**(vars(filing) | {"line_items": (
        ("parent_stockholders_equity", "1000"),
        ("preferred_stock_carrying_amount", "100"),
        ("common_shares_outstanding", "100"),
        ("shares_outstanding", "999"),
    )}))
    response.data.balance_sheet = [balance]
    selected = await service.prepare("s1", ValuationSourceInput(purpose="bank_book"))
    request = ValuationCalculateInput(
        source_token=selected["source_token"], assumptions={
            "method": "bank_common_book_price_to_book_v1", "business_model": "bank",
            "common_share_basis_confirmed": True, "pb_multiple": "1.5", "pb_step": "0.5",
            "rationale": "Synthetic bank assumptions",
        },
    )
    result = service.calculate("s1", request)
    assert result["common_book_per_share"] == "9.0000"
    assert [case["per_share_value"] for case in result["sensitivity"]] == [
        "9.0000", "13.5000", "18.0000"
    ]
    with pytest.raises(DataContractError, match="selected valuation method"):
        service.calculate("s1", ValuationCalculateInput(
            source_token=selected["source_token"], assumptions=assumptions()
        ))
    assert len(calls) == 1
    balance.line_items = tuple(
        (key, value)
        for key, value in balance.line_items
        if key != "preferred_stock_carrying_amount"
    )
    with pytest.raises(DataContractError, match="missing preferred stock carrying amount"):
        await service.prepare("s1", ValuationSourceInput(purpose="bank_book"))
    balance.line_items += (
        ("preferred_stock_paid_in_capital", "100"),
        ("accumulated_other_comprehensive_income", "-25"),
    )
    insurer = await service.prepare("s1", ValuationSourceInput(purpose="insurance_book"))
    book = insurer["source"]["book_source"]
    assert book["accumulated_other_comprehensive_income"] == "-25"
    assert (
        book["preferred_stock_concept"] == "us-gaap:PreferredStockIncludingAdditionalPaidInCapital"
    )
    insurer_request = ValuationCalculateInput(
        source_token=insurer["source_token"],
        assumptions=request.assumptions.model_dump() | {
            "method": "insurance_common_book_price_to_book_v1", "business_model": "insurance",
        },
    )
    result = service.calculate("s1", insurer_request)
    assert result["method"] == "insurance_common_book_price_to_book_v1"
    assert result["common_book_per_share"] == "9.0000"
    with pytest.raises(DataContractError, match="selected valuation method"):
        service.calculate("s1", insurer_request.model_copy(update={
            "source_token": selected["source_token"],
        }))
    adjusted = ValuationCalculateInput(
        source_token=insurer["source_token"],
        assumptions=insurer_request.assumptions.model_dump() | {"method": INSURANCE_EX_AOCI_METHOD},
    )
    result = service.calculate("s1", adjusted)
    assert result["method"] == INSURANCE_EX_AOCI_METHOD
    assert result["common_book_per_share"] == "9.2500"
    assert result["per_share_value"] == "13.8750"
    assert result["source"]["book_source"]["accumulated_other_comprehensive_income"] == "-25"

    balance.line_items = tuple(
        (key, value) for key, value in balance.line_items
        if key != "accumulated_other_comprehensive_income"
    )
    source_without_aoci = await service.prepare(
        "s1", ValuationSourceInput(purpose="insurance_book"),
    )
    with pytest.raises(DataContractError, match="comprehensive income"):
        service.calculate("s1", adjusted.model_copy(update={
            "source_token": source_without_aoci["source_token"],
        }))


@pytest.mark.asyncio
async def test_historical_cutoffs_keep_original_and_republished_split_bases_separate():
    # Values from the FY2024 and FY2025 SEC filings for the same FY2024 period.
    end = date(2024, 1, 28)
    service, response, calls, _ = synthetic_service(
        period_start=date(2023, 1, 30), period_end=end,
        filed_at=datetime(2024, 2, 22, tzinfo=UTC), accession="0001045810-24-000029",
        line_items=(("eps_diluted", "11.93"),),
    )
    original = response.data.income[0]
    later = NS(**(vars(original) | {
        "filed_at": datetime(2025, 2, 27, tzinfo=UTC),
        "accession": "0001045810-25-000023",
        "line_items": (("eps_diluted", "1.19"),),
    }))
    response.data.income = [
        NS(**(vars(later) | {"period_end": date(2025, 1, 26)})), later, original,
    ]
    response.data.balance_sheet = [
        NS(**(vars(filing) | {"line_items": (("shares_outstanding", shares),)}))
        for filing, shares in ((later, "24643000000"), (original, "2464000000"))
    ]
    comparison = await service.compare_filings("s1", ValuationFilingComparisonInput(
        period_end=end, earlier_through=date(2024, 2, 21), later_through=date(2025, 2, 26),
    ))
    assert comparison["share_basis"] == "UNVERIFIED"
    assert comparison["earlier"]["source"]["eps_diluted"] == "11.93"
    assert comparison["later"]["source"]["eps_diluted"] == "1.19"
    assert comparison["earlier"]["source"]["accession"] == original.accession
    assert comparison["later"]["source"]["accession"] == later.accession
    for through, filing, shares, value in (
        (date(2024, 2, 21), original, "2464000000", "238.6000"),
        (date(2025, 2, 26), later, "24643000000", "23.8000"),
    ):
        selected = await service.prepare("s1", ValuationSourceInput(
            period_end=end, filings_through=through,
        ))
        source = selected["source"]
        assert calls[-1].as_of == filing.filed_at
        assert source["filings_through"] == through.isoformat()
        assert source["accession"] == filing.accession and source["shares_outstanding"] == shares
        result = service.calculate("s1", ValuationCalculateInput(
            source_token=selected["source_token"], assumptions=assumptions(),
        ))
        assert result["per_share_value"] == value
    with pytest.raises(DataContractError, match="No eligible SEC annual filing"):
        await service.prepare("s1", ValuationSourceInput(
            period_end=end, filings_through=date(2024, 2, 20),
        ))


@pytest.mark.asyncio
async def test_filing_comparison_keeps_visible_report_when_other_cutoff_has_no_data():
    service, _, _, _ = synthetic_service(line_items=(("eps_diluted", "-2.50"),))
    result = await service.compare_filings("s1", ValuationFilingComparisonInput(
        period_end=date(2025, 12, 31),
        earlier_through=date(2026, 1, 1),
        later_through=date(2026, 9, 1),
    ))
    assert result["share_basis"] == "UNAVAILABLE"
    assert result["earlier"]["source"] is None
    assert result["later"]["source"]["eps_diluted"] == "-2.50"


@pytest.mark.asyncio
async def test_trading_basis_requires_exchange_session_and_matching_split_units():
    instrument = NS(instrument_id="equity:US:TEST", market=Market.US, currency="USD")
    days = (date(2024, 6, 6), date(2024, 6, 7), date(2024, 6, 10))
    sessions = tuple(
        MarketSession(day, datetime(day.year, day.month, day.day, 20, tzinfo=UTC))
        for day in days
    )
    calendar = NS(
        session_on_or_before=lambda _: sessions[1],
        previous_session=lambda _: sessions[0],
        next_session=lambda day: sessions[days.index(day) + 1],
    )
    shares_after = 10

    async def prices(item, closes, minute_days):
        assert item is instrument and closes == tuple(session.close_at for session in sessions)
        assert minute_days == ()
        bars = tuple(
            MarketBar(at, *([Decimal(value)] * 4), Decimal(100))
            for at, value in zip(closes, ("120", "125", "13"), strict=True)
        )
        return DailyExecutionPrices(
            instrument.instrument_id, NOW, bars, (days[-1],),
            ("RequestHistoryKL", "RequestRehab"), "moomoo",
            reported_splits=(ReportedShareSplit(days[-1], 1, shares_after),),
        )

    async def read():
        return await read_filing_trading_basis(
            instrument.instrument_id, ReportedSplit(10, 1, days[1], days[1]), NOW,
            instruments=lambda: nullcontext(NS(instruments=NS(get_by_id=lambda _: instrument))),
            calendar=calendar, read_prices=prices,
        )

    result = await read()
    assert result and result["first_post_split_session"] == "2024-06-10"
    assert result["pre_split_close_as_traded"] == "125"
    assert result["pre_split_close_on_new_basis"] == "12.5"
    assert result["post_split_close_as_traded"] == "13"
    shares_after = 5
    assert await read() is None


@pytest.mark.asyncio
async def test_two_splits_apply_once_and_source_disagreement_withholds_conversion():
    instrument = NS(
        instrument_id="equity:US:TEST", market=Market.US, currency="USD",
        asset_type=AssetType.EQUITY,
    )
    start, first, second, end = (
        date.fromisoformat(d) for d in ("2021-07-19", "2021-07-20", "2024-06-10", "2024-06-11")
    )
    splits = (ReportedShareSplit(first, 1, 4), ReportedShareSplit(second, 1, 10))

    def session(moment):
        day = moment.date()
        return MarketSession(day, datetime(day.year, day.month, day.day, 20, tzinfo=UTC))

    async def prices(item, closes):
        assert item is instrument
        assert [at.date() for at in closes] == [start, end]
        bars = tuple(
            MarketBar(at, *([Decimal(value)] * 4), Decimal(100))
            for at, value in zip(closes, ("751.19", "121"), strict=True)
        )
        return DailyExecutionPrices(
            instrument.instrument_id, NOW, bars, (first, second),
            ("RequestHistoryKL", "RequestRehab"), "moomoo", reported_splits=splits,
        )

    observed = ((first, Decimal("4.0000")), (second, Decimal("10.0000")))

    async def factors(item, from_day, to_day):
        assert item is instrument and (from_day, to_day) == (start, end)
        return observed, NOW

    async def read():
        return await compare_split_prices(
            instrument.instrument_id, start, end, NOW,
            instruments=lambda: nullcontext(NS(instruments=NS(get_by_id=lambda _: instrument))),
            calendar=NS(session_at=session), read_prices=prices, read_factors=factors,
        )

    result = await read()
    assert result["status"] == "COMPARABLE"
    assert (result["cumulative_new_shares"], result["cumulative_old_shares"]) == ("40", "1")
    assert result["close_on_end_share_basis"] == "18.77975"
    observed = observed[:-1]
    gap = await read()
    assert gap["status"] == "SOURCE_DISAGREEMENT"
    assert gap["cumulative_new_shares"] is gap["close_on_end_share_basis"] is None
    assert gap["original_close"] == "751.19"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"filed_at": NOW + timedelta(days=1)},
        {"period_start": date(2025, 10, 1)},
        {"currency": "JPY"},
        {"accession": None},
        {"line_items": ()},
        {"line_items": (("eps_diluted", "-1"),)},
    ],
)
async def test_source_gaps_do_not_autofill(changes):
    service, *_ = synthetic_service(**changes)
    with pytest.raises(DataContractError):
        await service.prepare("s1")


@pytest.mark.asyncio
async def test_current_only_fallback_is_not_a_sec_fact():
    service, result, *_ = synthetic_service()
    result.sources = [NS(name="yfinance")]
    with pytest.raises(DataContractError):
        await service.prepare("s1")


@pytest.mark.asyncio
@pytest.mark.parametrize(("capex_lines", "concept"), [
    (
        (("capital_expenditure", "50"), ("productive_asset_purchases", "60")),
        "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment",
    ),
    (
        (("productive_asset_purchases", "50"),),
        "us-gaap:PaymentsToAcquireProductiveAssets",
    ),
])
async def test_dcf_uses_same_filing_cash_and_year_end_shares_with_terminal_sensitivity(
    capex_lines, concept,
):
    service, response, _, _ = synthetic_service()
    period = response.data.income[0]
    response.data.cash_flow = [
        NS(
            **(
                vars(period)
                | {"line_items": (("operating_cash_flow", "150"), *capex_lines)}
            )
        )
    ]
    response.data.balance_sheet = [
        NS(**(vars(period) | {"line_items": (("shares_outstanding", "100"),)}))
    ]
    accepted = await service.prepare("case_synthetic")
    body = dict(
        source_token=accepted["source_token"],
        assumptions=dict(
            method="operating_cash_less_capex_per_share_dcf_v1",
            business_model="operating_company",
            equity_cash_flow_assumptions_confirmed=True,
            rationale="Stable single-class scenario",
            growth_percent="0",
            discount_percent="10",
            terminal_percent="0",
        ),
    )
    result = service.calculate("case_synthetic", ValuationCalculateInput.model_validate(body))
    assert result["cash_source"]["capital_expenditure_concept"] == concept
    assert result["per_share_value"] == "10.0000"  # $1 perpetuity at 10%, including terminal value.
    assert result["annual_cash_per_share"] == ["1.0000"] * 5
    assert len(result["sensitivity"]) == 9
    response.data.cash_flow[0].accession = "another-filing"
    unmatched = await service.prepare("case_synthetic")
    assert unmatched["cash_source"] is None
    with pytest.raises(DataContractError):
        service.calculate(
            "case_synthetic",
            ValuationCalculateInput.model_validate(
                body | {"source_token": unmatched["source_token"]}
            ),
        )


@pytest.mark.asyncio
async def test_insurance_uses_exhibit_only_when_preferred_stock_facts_are_absent():
    service, response, _, _ = synthetic_service()
    annual = response.data.income[0]
    evidence_url = "https://www.sec.gov/Archives/edgar/data/123/000000000026000001/exhibit.htm"
    calls = []

    async def evidence(*args):
        calls.append(args)
        return evidence_url

    service._read_preferred_absence = evidence
    balance = NS(**vars(annual))
    response.data.balance_sheet = [balance]
    balance.line_items = (
        ("parent_stockholders_equity", Decimal(1000)),
        ("common_shares_outstanding", Decimal(100)),
        ("accumulated_other_comprehensive_income", Decimal(-25)),
    )
    args = ValuationSourceInput(purpose="insurance_book")
    result = await service.prepare("s1", args)
    book = result["source"]["book_source"]
    assert book["preferred_stock_carrying_amount"] == "0"
    assert book["preferred_stock_evidence_url"] == evidence_url
    assert calls == [("equity:US:SYNTH", annual.accession, annual.period_end,
                      Decimal(1000), Decimal(100))]
    balance.line_items += (("preferred_shares_outstanding", Decimal(1)),)
    with pytest.raises(DataContractError, match="missing preferred stock carrying amount"):
        await service.prepare("s1", args)
    assert len(calls) == 1
