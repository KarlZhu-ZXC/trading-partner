from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import ONE
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool
from test_cycle_excursions import ENTRY, NOW, bar, session_opens, trade
from test_trade_cycle_overrides import _revision

from application.dto.account_transactions import CycleExcursionQuery
from application.dto.behavior import BehaviorSummaryQueryInput
from application.dto.investment_process import ProcessActivityAnchor
from application.ports.market_session_calendar import MarketSession
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.cycle_excursion_service import CycleExcursionService
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.errors import DataContractError, ProviderUnavailableError
from domain.portfolio.cycle_excursion import (
    NEW_YORK,
    CashDividendDeclaration,
    DailyExecutionPrices,
    ReportedCashDividend,
    ReportedShareSplit,
)
from domain.portfolio.enums import AccountActivityCoverageStatus
from domain.portfolio.enums import AccountTransactionKind as Kind
from domain.portfolio.enums import AccountTransactionSide as Side
from domain.portfolio.models import SCHWAB_TRADE_FEE_MAPPING_VERSION, AccountActivityCoverageReceipt
from domain.portfolio.trade_cycle_overrides import TradeCycleOverrideOperation
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.trade_cycle_override_repository import (
    SqlAlchemyTradeCycleOverrideRepository,
)
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.investment_process_api import router
from interfaces.shared.fill_cycle_page import fill_cycle_page

D = Decimal
BUY = trade(0, Side.BUY, "2", "100", "1")
ADD = trade(1, Side.BUY, "1", "110", ".5")
SELL = trade(2, Side.SELL, "3", "120", "1.5")


def receipt(name, first, last):
    return AccountActivityCoverageReceipt(
        name,
        BUY.provider,
        BUY.account_ref,
        first,
        last,
        first,
        last,
        None,
        None,
        0,
        0,
        0,
        0,
        None,
        None,
        "synthetic",
        tuple(Kind),
        (),
        AccountActivityCoverageStatus.COMPLETE,
        (),
        NOW,
    )


def setup(activities, receipts, *, clock=None, checkpoints=()):
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)
    repo = SqlAlchemyAccountTransactionRepository(engine)
    repo.append_many(activities)
    repo.append_coverage(receipts)
    service = AccountTransactionCoordinator(
        {},
        repo,
        SqlAlchemyAccountSnapshotRepository(engine),
        clock or SimpleNamespace(now=lambda: NOW),
        Uuid7IdGenerator(),
        DefaultSecretRedactor(),
        trade_cycle_overrides=SqlAlchemyTradeCycleOverrideRepository(engine),
        basis_checkpoints=checkpoints,
    )
    return service, engine


def anchor(fill=BUY):
    return ProcessActivityAnchor(
        kind="activity",
        provider=fill.provider,
        account_ref=fill.account_ref,
        provider_transaction_id=fill.provider_transaction_id,
    )


@pytest.mark.parametrize("continuous", [True, False])
def test_behavior_net_eligibility_matches_exact_review_without_losing_activity(continuous):
    receipts = [receipt("early", ENTRY, ADD.occurred_at)]
    if continuous:
        receipts.append(receipt("late", ADD.occurred_at, SELL.occurred_at))
    svc, engine = setup((BUY, ADD, SELL), tuple(receipts))
    try:
        reviewed = svc.review_fill_cycle(anchor())
        for instruments in ((), (BUY.instrument_id,)):
            query = BehaviorSummaryQueryInput(instrument_ids=instruments)
            summary = svc.get_behavior_summary(query)
            assert summary.ok and summary.data is not None
            assert summary.data.closed_active_trade_cycles.numerator == 1
            assert summary.data.win_rate.denominator == int(continuous)
            assert (reviewed.net_realized_pnl is not None) == continuous
            if not continuous:
                reasons = summary.data.win_rate.exclusion_reasons
                assert "CYCLE_FEE_RECEIPT_COVERAGE_MISSING" in reasons
    finally:
        engine.dispose()


def test_original_member_fee_adjusted_return_and_two_contiguous_source_receipts():
    other = replace(BUY, account_ref="another", price=D("999"))
    later = replace(trade(3, Side.BUY, "4", "50"), provider_transaction_id="separate-cycle")
    svc, engine = setup(
        (BUY, ADD, SELL, other, later),
        (
            receipt("part1", ENTRY, ADD.occurred_at),
            receipt("part2", ADD.occurred_at, SELL.occurred_at),
        ),
    )
    result = svc.review_fill_cycle(anchor(ADD))
    assert result.activity_ids == tuple(r.provider_transaction_id for r in (BUY, ADD, SELL))
    assert result.transaction.provider_transaction_id == ADD.provider_transaction_id
    assert len(result.fills) == 3 and all(f.account_ref == BUY.account_ref for f in result.fills)
    assert result.recorded_fees == D(3) and result.gross_realized_pnl == D(50)
    assert result.net_realized_pnl == D(47) and result.maximum_deployed_capital == D(310)
    assert result.cycle_return == D(47) / D(310)
    assert [r.receipt_id for r in result.receipts] == ["part1", "part2"]
    assert svc.review_fill_cycle(anchor(later)).cycle_return is None
    assert svc.review_fill_cycle(anchor(other)).cycle_status == "OPEN"
    with pytest.raises(DataContractError):
        svc.review_fill_cycle(anchor().model_copy(update={"account_ref": "absent"}))
    engine.dispose()


def test_rebased_cycle_withholds_fill_only_return_and_keeps_checkpoint_reference():
    checkpoint = PositionBasisCheckpoint(
        "synthetic-basis", BUY.provider, BUY.account_ref, BUY.instrument_id, BUY.currency,
        ADD.occurred_at, D(2), D(190), "BROKER_STATEMENT", "synthetic-statement",
    )
    sale = replace(SELL, quantity=D(2))
    svc, engine = setup(
        (BUY, sale), (receipt("complete", BUY.occurred_at, sale.occurred_at),),
        checkpoints=(checkpoint,),
    )
    try:
        result = svc.review_fill_cycle(anchor(sale))
        assert result.cycle_status == "CLOSED"
        assert len(result.fills) == 2 and result.recorded_fees == D("2.5")
        assert result.basis_checkpoint_ids == ("synthetic-basis",)
        assert "CYCLE_COST_BASIS_REBASED" in result.warning_codes
        assert result.gross_realized_pnl is result.net_realized_pnl is result.cycle_return is None
        assert result.maximum_deployed_capital is None
        page = fill_cycle_page(result, None, 1)
        assert page["basis_checkpoint_ids"] == ["synthetic-basis"]
        assert page["member_count"] == 2
    finally:
        engine.dispose()


def test_legacy_schwab_fee_defaults_do_not_support_net_return_until_evidence_is_replayed():
    trades = tuple(replace(row, source_type="TRADE") for row in (BUY, ADD, SELL))
    legacy = tuple(replace(row, fees=D(0), mapping_version="schwab_activity_v1") for row in trades)
    svc, engine = setup(legacy, (receipt("span", ENTRY, SELL.occurred_at),))
    before = svc.review_fill_cycle(anchor())
    assert before.gross_realized_pnl == D(50) and before.maximum_deployed_capital == D(310)
    assert before.net_realized_pnl is before.cycle_return is before.recorded_fees is None
    assert all(row.fees is None for row in before.fills)
    repo = SqlAlchemyAccountTransactionRepository(engine)
    assert repo.append_many(tuple(
        replace(row, mapping_version=SCHWAB_TRADE_FEE_MAPPING_VERSION) for row in trades
    )) == ()
    after = svc.review_fill_cycle(anchor())
    assert after.activity_ids == before.activity_ids and after.recorded_fees == D(3)
    assert after.net_realized_pnl == D(47) and after.cycle_return == D(47) / D(310)
    engine.dispose()


@pytest.mark.parametrize(
    "case, gap",
    [
        ("receipt_gap", "CYCLE_RECEIPT_COVERAGE_MISSING"),
        ("receipt_future", "CYCLE_RECEIPT_COVERAGE_MISSING"),
        ("receipt_kinds", "CYCLE_RECEIPT_COVERAGE_MISSING"),
        ("receipt_incomplete", "CYCLE_RECEIPT_COVERAGE_MISSING"),
        ("fee_coverage", "CYCLE_FEE_RECEIPT_COVERAGE_MISSING"),
        ("fee", "TRANSACTION_FEES_UNAVAILABLE"),
        ("action", "CYCLE_UNRESOLVED_SECURITY_ACTIVITY"),
        ("unidentified_shares", "CYCLE_UNRESOLVED_SECURITY_ACTIVITY"),
        ("extra_fee", "CYCLE_SEPARATE_FEE_UNALLOCATED"),
        ("same_time", "CYCLE_SAME_TIME_ORDER_UNKNOWN"),
        ("incomplete", "CYCLE_STILL_OPEN"),
    ],
)
def test_a_missing_input_withholds_only_the_supported_scope(case, gap):
    full = receipt("span", ENTRY, SELL.occurred_at)
    receipts = (full,)
    fills = (BUY, ADD, SELL)
    if case == "receipt_gap":
        receipts = (
            receipt("early", ENTRY, ADD.occurred_at - timedelta(microseconds=1)),
            receipt("late", ADD.occurred_at, SELL.occurred_at),
        )
    if case == "receipt_future":
        receipts = (replace(full, fetched_at=NOW + timedelta(microseconds=1)),)
    if case == "receipt_kinds":
        receipts = (replace(full, supported_kinds=(Kind.TRADE,)),)
    if case == "receipt_incomplete":
        receipts = (replace(
            full, status=AccountActivityCoverageStatus.INCOMPLETE,
            gap_codes=("SCHWAB_CORPORATE_ACTION_DETAILS_PARTIAL",),
        ),)
    if case == "fee_coverage":
        kinds = tuple(kind for kind in Kind if kind is not Kind.FEE)
        receipts = (
            replace(full, supported_kinds=kinds),
            receipt("fee-prefix", ENTRY, ADD.occurred_at),
        )
    if case == "fee":
        fills = (BUY, replace(ADD, fees=None), SELL)
    if case in ("action", "extra_fee", "unidentified_shares"):
        fills += (
            replace(
                ADD,
                provider_transaction_id="event",
                instrument_id=None,
                side=None,
                quantity=D(2) if case == "unidentified_shares" else None,
                price=None,
                cash_amount=D(0) if case == "unidentified_shares" else D(2),
                kind={"extra_fee": Kind.FEE, "action": Kind.CORPORATE_ACTION,
                      "unidentified_shares": Kind.OTHER}[case],
            ),
        )
    if case == "same_time":
        fills = (BUY, replace(ADD, occurred_at=ENTRY), SELL)
    if case == "incomplete":
        fills = (BUY, ADD)
    svc, engine = setup(fills, receipts)
    result = svc.review_fill_cycle(anchor())
    assert gap in result.warning_codes
    if case in {"action", "unidentified_shares"}:
        assert result.first_unresolved_security_activity is not None
        assert result.first_unresolved_security_activity.to_domain() == fills[-1]
    if case == "receipt_gap":
        assert result.coverage_gap is not None
        assert result.coverage_gap.start == ADD.occurred_at - timedelta(microseconds=1)
        assert result.coverage_gap.end == ADD.occurred_at
        assert result.coverage_diagnosis is not None
        assert result.coverage_diagnosis.reason == "TIME_WINDOW"
    if case == "receipt_incomplete":
        assert result.coverage_diagnosis is not None
        assert result.coverage_diagnosis.reason == "RECEIPT_INCOMPLETE"
        assert result.coverage_diagnosis.receipt_warning_codes == (
            "SCHWAB_CORPORATE_ACTION_DETAILS_PARTIAL",
        )
        assert not result.receipts
    if case == "receipt_kinds":
        assert result.coverage_diagnosis is not None
        assert result.coverage_diagnosis.activity_kinds_without_continuous_coverage == (
            Kind.CORPORATE_ACTION, Kind.OTHER, Kind.TRANSFER,
        )
    if case == "fee_coverage":
        assert result.coverage_gap is None
        assert result.fee_coverage_gap is not None
        assert result.fee_coverage_gap.start == ADD.occurred_at
        assert result.fee_coverage_gap.end == SELL.occurred_at
        page = fill_cycle_page(result, None, 1)
        assert page["fee_coverage_gap"] == result.fee_coverage_gap.model_dump(mode="json")
        assert "coverage_gap" not in page
        assert page["coverage_diagnosis"]["reason"] == "ACTIVITY_TYPES"
        assert page["coverage_diagnosis"]["activity_kinds_without_continuous_coverage"] == ["fee"]
    else:
        assert result.fee_coverage_gap is None
    assert result.cycle_return is result.net_realized_pnl is None
    assert (
        result.transaction.provider_transaction_id == BUY.provider_transaction_id and result.fills
    )
    if case == "fee":
        assert result.recorded_fees is None and result.gross_realized_pnl == D(50)
    else:
        assert result.recorded_fees is not None
    if case in {"fee", "fee_coverage", "extra_fee"}:
        assert result.gross_realized_pnl == D(50) and result.maximum_deployed_capital == D(310)
        assert [row.receipt_id for row in result.receipts] == ["span"]
    else:
        assert result.gross_realized_pnl is result.maximum_deployed_capital is None
    engine.dispose()


def test_future_split_does_not_change_a_read_and_effective_split_withholds_old_profit():
    clock = SimpleNamespace(now=lambda: NOW)
    svc, engine = setup((BUY, ADD, SELL), (receipt("r", ENTRY, SELL.occurred_at),), clock=clock)
    initial = svc.review_fill_cycle(anchor())
    root = initial.cycle_id
    assert root and initial.net_realized_pnl == D(47)
    revision = _revision(
        operation=TradeCycleOverrideOperation.SPLIT,
        root=root,
        version=1,
        cycle_ids=(root,),
        split_groups=(
            (BUY.provider_transaction_id, ADD.provider_transaction_id),
            (SELL.provider_transaction_id,),
        ),
    )
    amended_at = NOW + timedelta(seconds=1)
    SqlAlchemyTradeCycleOverrideRepository(engine).append(
        replace(revision, created_at=amended_at), expected_version=0
    )
    assert svc.review_fill_cycle(anchor()).cycle_id == root
    clock.now = lambda: amended_at
    adjusted = svc.review_fill_cycle(anchor())
    assert adjusted.cycle_id != root and adjusted.activity_ids == (
        BUY.provider_transaction_id,
        ADD.provider_transaction_id,
    )
    assert "CYCLE_MANUAL_CHANGE_REQUIRES_RECOMPUTE" in adjusted.warning_codes
    assert adjusted.cycle_return is adjusted.net_realized_pnl is None
    engine.dispose()


@pytest.mark.asyncio
async def test_route_accepts_only_a_read_of_the_exact_source_identity():
    svc, engine = setup((BUY, ADD, SELL), (receipt("r", ENTRY, SELL.occurred_at),))
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(account_transactions=svc))
    body = anchor().model_dump(mode="json")
    path = "/api/investment-process/fill-cycle/read"
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://local.test"
    ) as client:
        assert (await client.post(path, json={**body, "fees": "0"})).status_code == 422
        assert (await client.post(path, json={**body, "account_ref": "wrong"})).status_code == 409
        response = await client.post(path, json=body)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        result = response.json()["data"]
        assert (
            result["anchor"] == body
            and result["net_realized_pnl"] == "47.0"
            and result["execution_effect"] is False
        )
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("fees_known", [True, False])
async def test_excursion_read_reuses_verified_cycle_and_preserves_every_source_receipt(fees_known):
    sale = trade(2, Side.SELL, "2", "104")
    if not fees_known:
        sale = replace(sale, fees=None)
    boundary = ENTRY + timedelta(days=1)
    coordinator, engine = setup((BUY, sale), (receipt("part1", ENTRY, boundary),))
    selected = coordinator.review_fill_cycle(anchor())
    repo = SqlAlchemyAccountTransactionRepository(engine)
    uow = MagicMock()
    uow.__enter__.return_value.instruments.get_by_id.return_value = ONE
    bars = tuple(bar(day, "110", "95", "103") for day in range(3))
    sessions = [
        MarketSession(b.timestamp.date(), b.timestamp, open_at=opened)
        for b, opened in zip(bars, session_opens(bars), strict=True)
    ]
    calendar = MagicMock()
    calendar.session_at.return_value = sessions[0]
    calendar.next_session.side_effect = lambda day: next(
        session for session in sessions if session.session_date > day
    )
    prices = DailyExecutionPrices(ONE.instrument_id, NOW, bars, ())
    read = AsyncMock(return_value=prices)
    finer = AsyncMock(side_effect=ProviderUnavailableError("OpenD is unavailable"))
    service = CycleExcursionService(
        coordinator, repo, lambda: uow, calendar, SimpleNamespace(now=lambda: NOW), read,
        finer_prices=finer,
    )
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(cycle_excursions=service))
    app.include_router(router)
    scope = dict(
        cycle_id=selected.cycle_id, account_ref=BUY.account_ref, provider="schwab",
        instrument_id=ONE.instrument_id, closed_at=sale.occurred_at.isoformat(),
        activity_ids=list(selected.activity_ids),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

        async def fetch(body=scope):
            response = await client.post("/api/journal/cycles/excursions/read", json=body)
            assert response.headers["cache-control"] == "no-store"
            return response.json()

        assert (await fetch(scope | {"account_ref": "other"}))["status"] == "UNAVAILABLE"
        missing = await fetch(scope | {"allow_pre_fee": True})
        assert missing["status"] == "UNAVAILABLE" and "data" not in missing
        assert "CYCLE_RECEIPT_COVERAGE_MISSING" in missing["evidence"]["ledger_warning_codes"]
        assert missing["evidence"]["coverage_gap"] == {
            "start": boundary.isoformat(), "end": sale.occurred_at.isoformat(),
        }
        finer.assert_not_awaited()
        read.assert_not_awaited()

        repo.append_coverage((receipt("part2", boundary, sale.occurred_at),))
        if not fees_known:
            legacy_read = await fetch()
            assert "allow_pre_fee" not in legacy_read["scope"]
            assert legacy_read["status"] == "UNAVAILABLE"
            read.assert_not_awaited()
        result = await fetch(scope | {"allow_pre_fee": True})
        assert result["scope"]["allow_pre_fee"] is True
        if fees_known:
            assert D(result["data"]["net_realized"]) == D(6)
            assert result["data"]["algorithm_version"] == "cycle_excursions_v2"
        else:
            assert result["data"]["net_realized"] is None
            assert D(result["data"]["gross_realized"]) == D(8)
            assert result["data"]["fee_basis"] == "EXCLUDES_FEES"
            assert D(result["data"]["adverse"]["observed"]) == D(10)
            assert D(result["data"]["favorable"]["observed"]) == D(20)
        assert result["data"]["execution_effect"] is False
        assert result["data"]["coverage_receipt_ids"] == ["part1", "part2"]
        assert result["data"]["minute_fallbacks"] == [
            {"date": session.session_date.isoformat(), "reason": "MINUTES_UNAVAILABLE"}
            for session in (sessions[0], sessions[-1])
        ]
        finer.assert_awaited_once_with(
            ONE, tuple(bar.timestamp for bar in bars),
            (sessions[0].session_date, sessions[-1].session_date),
        )
        assert read.await_args.args == (
            ONE, sessions[0].session_date, sessions[-1].session_date, NOW,
        )

        read.return_value = replace(
            prices, corporate_action_dates=(sessions[1].session_date,),
            source="moomoo", source_reports=("RequestRehab",),
            reported_splits=(ReportedShareSplit(sessions[1].session_date, 1, 10),),
        )
        result = await fetch(scope | {"allow_pre_fee": True})
        assert result["status"] == "UNAVAILABLE" and "data" not in result
        evidence = result["evidence"]
        assert evidence["corporate_action_dates"] == [sessions[1].session_date.isoformat()]
        assert evidence["source"] == "moomoo" and evidence["source_reports"] == ["RequestRehab"]
        assert evidence["reported_splits"] == [{
            "effective_date": sessions[1].session_date.isoformat(),
            "shares_before": 1,
            "shares_after": 10,
        }]

        read.return_value = replace(prices, bars=bars[1:])
        result = await fetch(scope | {"allow_pre_fee": True})
        assert result["status"] == "UNAVAILABLE" and "data" not in result

        read.reset_mock()
        finer.reset_mock()
        repo.append_many((replace(
            BUY, provider_transaction_id="saved-dividend", occurred_at=boundary,
            kind=Kind.DIVIDEND, side=None, quantity=None, price=None, cash_amount=Decimal("1"),
        ),))
        result = await fetch(scope | {"allow_pre_fee": True})
        assert result["status"] == "UNAVAILABLE" and "data" not in result
        assert result["evidence"]["ledger_activity"]["provider_transaction_id"] == "saved-dividend"
        read.assert_not_awaited()
        finer.assert_not_awaited()

        action = replace(
            BUY, provider_transaction_id="saved-share-movement", occurred_at=boundary,
            kind=Kind.CORPORATE_ACTION, side=None, price=None, quantity=D(18),
            source_type="RECEIVE_AND_DELIVER", cash_amount=D(0),
        )
        repo.append_many((replace(
            action, provider_transaction_id="later-action",
            occurred_at=boundary + timedelta(hours=1),
        ), action))
        result = await fetch(scope | {"allow_pre_fee": True})
        assert result["status"] == "UNAVAILABLE" and "data" not in result
        saved = result["evidence"]["first_unresolved_security_activity"]
        assert saved["provider_transaction_id"] == "saved-share-movement"
        assert D(saved["quantity"]) == 18 and D(saved["cash_amount"]) == 0
        read.assert_not_awaited()
        finer.assert_not_awaited()
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("exit_day", [1, 2, 4])
async def test_dividend_excursion_reconciles_each_credit_and_eligible_shares(exit_day):
    multiple = exit_day == 4
    sale = trade(exit_day, Side.SELL, "3" if multiple else "2", "104")
    paid = ENTRY + timedelta(days=5 if multiple else 3)
    now = NOW + timedelta(days=3) if multiple else NOW
    payment = replace(
        BUY,
        provider_transaction_id="paid-dividend",
        occurred_at=paid,
        kind=Kind.DIVIDEND,
        side=None,
        quantity=None,
        price=None,
        fees=D(0),
        cash_amount=D(1),
        source_type="DIVIDEND_OR_INTEREST",
        mapping_version="schwab_activity_v2",
    )
    later_payment = replace(
        payment, provider_transaction_id="later-paid-dividend",
        occurred_at=paid + timedelta(days=1), cash_amount=D("2.25"),
    )
    middle = trade(2, Side.BUY, "1", "104")
    activities = (BUY, middle, sale, payment, later_payment) if multiple else (BUY, sale, payment)
    coordinator, engine = setup(
        activities, (receipt("trade", ENTRY, sale.occurred_at),),
        clock=SimpleNamespace(now=lambda: now),
    )
    repo = SqlAlchemyAccountTransactionRepository(engine)
    selected = coordinator.review_fill_cycle(anchor())
    uow = MagicMock()
    uow.__enter__.return_value.instruments.get_by_id.return_value = ONE
    bars = (bar(0, "101", "99", "100"), bar(1, "110", "90", "102"), bar(2, "105", "103", "104"))
    if multiple:
        bars += (bar(3, "111", "91", "103"), bar(4, "105", "103", "104"))
    bars = bars[:exit_day + 1]
    sessions = tuple(
        MarketSession(b.timestamp.date(), b.timestamp, open_at=opened)
        for b, opened in zip(bars, session_opens(bars), strict=True)
    )
    calendar = MagicMock()
    calendar.session_at.return_value = sessions[0]
    calendar.next_session.side_effect = lambda day: next(
        s for s in sessions if s.session_date > day
    )
    ex_day = sessions[1].session_date
    prices = DailyExecutionPrices(
        ONE.instrument_id,
        now,
        bars,
        (ex_day,),
        source="moomoo",
        reported_cash_dividends=(ReportedCashDividend(ex_day, D("0.50")),),
        cash_only_action_dates=(ex_day,),
    )
    declaration = CashDividendDeclaration(ex_day, paid.date(), D("0.50"), now)
    declarations = (declaration,)
    if multiple:
        next_ex = sessions[3].session_date
        prices = replace(
            prices,
            corporate_action_dates=(ex_day, next_ex),
            cash_only_action_dates=(ex_day, next_ex),
            reported_cash_dividends=(
                *prices.reported_cash_dividends, ReportedCashDividend(next_ex, D("0.75")),
            ),
        )
        declarations += (
            CashDividendDeclaration(next_ex, later_payment.occurred_at.date(), D("0.75"), now),
        )
    read_declaration = AsyncMock(return_value=declarations)
    service = CycleExcursionService(
        coordinator,
        repo,
        lambda: uow,
        calendar,
        SimpleNamespace(now=lambda: now),
        AsyncMock(return_value=prices),
        dividend_declarations=read_declaration,
    )
    scope = CycleExcursionQuery(
        cycle_id=selected.cycle_id,
        account_ref=BUY.account_ref,
        provider="schwab",
        instrument_id=ONE.instrument_id,
        closed_at=sale.occurred_at,
        activity_ids=selected.activity_ids,
    )
    path = service.prepare(scope)
    with pytest.raises(DataContractError, match="through payment") as missing:
        await service.read(path)
    gap = missing.value.details["coverage_gap"]
    last_payment = declarations[-1].payment_date + timedelta(days=1)
    assert gap["start"] == sale.occurred_at
    assert gap["end"].date() == last_payment and gap["end"].tzinfo == NEW_YORK
    assert missing.value.details["coverage_diagnosis"]["reason"] == "TIME_WINDOW"
    if multiple:
        repo.append_coverage((replace(
            receipt("partial-dividend", sale.occurred_at, now), fetched_at=now,
            supported_kinds=tuple(kind for kind in Kind if kind is not Kind.DIVIDEND),
            unavailable_kinds=(Kind.DIVIDEND,), gap_codes=("DIVIDEND_ACTIVITY_UNAVAILABLE",),
            status=AccountActivityCoverageStatus.INCOMPLETE,
        ),))
        with pytest.raises(DataContractError, match="through payment") as blocked:
            await service.read(path)
        assert blocked.value.details["coverage_gap"] == gap
        assert blocked.value.details["coverage_diagnosis"] == {
            "reason": "ACTIVITY_TYPES", "receipt_warning_codes": ("DIVIDEND_ACTIVITY_UNAVAILABLE",),
            "activity_kinds_without_continuous_coverage": (Kind.DIVIDEND,),
        }
    repo.append_coverage((replace(receipt("dividend", sale.occurred_at, now), fetched_at=now),))
    repo.append_many((replace(
        BUY, provider_transaction_id="next-cycle-fill",
        occurred_at=sale.occurred_at + timedelta(minutes=1),
    ),))
    result = await service.read(path)
    expected_version = {
        1: "cycle_excursions_v6", 2: "cycle_excursions_v4", 4: "cycle_excursions_v5",
    }[exit_day]
    assert result["algorithm_version"] == expected_version
    assert result["net_realized"] == (D(5) if multiple else D(6))
    assert result["net_including_verified_dividend"] == (D("8.25") if multiple else D(7))
    if exit_day == 1:
        assert result["adverse"] == {"observed": D(1), "upper_bound": D(20), "exact": False}
        assert result["favorable"] == {"observed": D(8), "upper_bound": D(20), "exact": False}
    else:
        loss, gain = (D("29.75"), D("30.25")) if multiple else (D(20), D(20))
        assert result["adverse"] == {"observed": loss, "upper_bound": loss, "exact": True}
        assert result["favorable"] == {"observed": gain, "upper_bound": gain, "exact": True}
    credits = result["verified_cash_dividends"] if multiple else (result["verified_cash_dividend"],)
    first_credit, *other_credits = credits
    assert first_credit["coverage_receipt_ids"] == ("trade", "dividend")
    assert first_credit["provider_transaction_id"] == "paid-dividend"
    assert first_credit["eligible_shares"] == D(2)
    assert first_credit.get("ex_date_fill_count", 0) == int(exit_day == 1)
    assert first_credit["paid_at"] > sale.occurred_at
    if multiple:
        (second_credit,) = other_credits
        assert second_credit["provider_transaction_id"] == "later-paid-dividend"
        assert second_credit["eligible_shares"] == D(3)
        assert second_credit["cash_amount"] == D("2.25")

    read_declaration.return_value = (
        *declarations[:-1], replace(declarations[-1], per_share=D("0.51")),
    )
    with pytest.raises(DataContractError, match="reports do not agree"):
        await service.read(path)
    read_declaration.return_value = declarations
    repo.append_many((replace(
        payment, provider_transaction_id="unidentified-shares", instrument_id=None,
        kind=Kind.OTHER, quantity=D(2), cash_amount=D(0),
        occurred_at=sale.occurred_at + timedelta(minutes=1),
    ),))
    with pytest.raises(DataContractError, match="unambiguous cash dividend"):
        await service.read(path)
    repo.append_many((replace(
        BUY, provider_transaction_id="late-recorded-fill",
        occurred_at=ENTRY + timedelta(minutes=1),
    ),))
    with pytest.raises(DataContractError, match="Saved fills changed"):
        await service.read(path)
    engine.dispose()
