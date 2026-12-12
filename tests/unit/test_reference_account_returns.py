from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal, localcontext
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from portfolio_budget_fixtures import snapshot
from sqlalchemy import text

from application.dto.performance import PerformanceSeriesQueryInput, ReturnWindowRequest
from application.dto.portfolio_budget import CombinedReturnInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.daily_equity_materialization_service import (
    DailyEquityMaterializationService,
)
from application.services.reference_return_service import ReferenceReturnService
from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.portfolio.enums import AccountActivityCoverageStatus, AccountTransactionKind
from domain.portfolio.models import (
    SCHWAB_BANK_SWEEP_MAPPING_VERSION,
    AccountActivityCoverageReceipt,
    AccountTransaction,
)
from domain.portfolio.published_fx import PublishedFx, PublishedFxCoverage
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.daily_equity_repository import SqlAlchemyDailyEquityRepository
from infrastructure.persistence.database import create_engine_from_url
from infrastructure.persistence.metadata import Base
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.portfolio_budget_api import router

D = Decimal
START = datetime(2025, 7, 1, 12, tzinfo=UTC)
MID = START + timedelta(days=180)
END = START + timedelta(days=365)


def setup_basis(tmp_path, *, transfer_count=1, native_currency="USD"):
    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'reference.db'}")
    Base.metadata.create_all(engine)
    accounts = SqlAlchemyAccountSnapshotRepository(engine)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    daily = SqlAlchemyDailyEquityRepository(engine)
    clock = SimpleNamespace(now=lambda: END + timedelta(days=5))
    materialize = DailyEquityMaterializationService(daily, clock=clock)
    for name, when, nav in (("start", START, "100"), ("middle", MID, "140"), ("end", END, "150")):
        s = snapshot(
            snapshot_id=name,
            account_ref="synthetic-fx",
            base_currency=native_currency,
            positions=(),
            account_as_of=when,
            fetched_at=when,
            net_assets=D(nav),
        )
        accounts.append_account(s)
        materialize.materialize(snapshots=(s,), mode="PERSIST")
    flow = AccountTransaction(
        "euro-transfer",
        "synthetic-fx",
        VendorId.SCHWAB,
        None,
        AccountTransactionKind.TRANSFER,
        None,
        None,
        None,
        None,
        "EUR",
        MID,
        cash_amount=D("20"),
    )
    additional_flows = tuple(
        replace(flow, provider_transaction_id=f"later-{i}", occurred_at=MID + timedelta(seconds=i))
        for i in range(1, transfer_count)
    )
    ledger.append_many((flow, *additional_flows))
    ledger.append_coverage(
        (
            AccountActivityCoverageReceipt(
                "cover",
                VendorId.SCHWAB,
                "synthetic-fx",
                START,
                END,
                START,
                END,
                MID,
                MID + timedelta(seconds=transfer_count - 1),
                transfer_count,
                transfer_count,
                0,
                3,
                START,
                END,
                "source",
                tuple(AccountTransactionKind),
                (),
                AccountActivityCoverageStatus.COMPLETE,
                (),
                clock.now(),
            ),
        )
    )
    returns = AccountTransactionCoordinator(
        {}, ledger, accounts, clock, Uuid7IdGenerator(), DefaultSecretRedactor(), daily_equity=daily
    )
    envelope = returns.get_performance_series(PerformanceSeriesQueryInput(start=START, end=END))
    native = next(r for r in envelope.data.series if r.currency == native_currency)
    assert native.twr is native.xirr is None
    window = native.covered_window
    assert window is not None
    calls = []
    rates = {}
    for index, (when, quote) in enumerate(((START, "2"), (MID, "2"), (END, "1.5")), 1):
        rates[when.date()] = PublishedFx(
            f"C/2025/{index}",
            f"https://publications.europa.eu/resource/cellar/00000000-1111-1111-1111-{index:012d}.0006.02/DOC_1",
            str(index) * 64,
            when.date() - timedelta(days=2),
            when.date() - timedelta(days=1),
            clock.now(),
            (("USD", D(quote)), ("HKD", D("8")), ("CNY", D("4"))),
        )

    async def read_rates(days):
        calls.append(days)
        return PublishedFxCoverage(
            {d: rates[d] for d in days if d in rates},
            {d: "ISSUE_UNVERIFIED" for d in days if d not in rates},
        )

    service = ReferenceReturnService(accounts, ledger, returns, read_rates)
    body = ReturnWindowRequest(
        provider="schwab",
        account_ref="synthetic-fx",
        currency=native_currency,
        opening_snapshot_id="start",
        closing_snapshot_id="end",
        window_id=window.window_id,
    )
    return engine, service, body, rates, calls, ledger, flow


@pytest.mark.asyncio
async def test_reference_window_revalues_each_cash_flow_and_source_and_keeps_native_records(
    tmp_path,
):
    engine, service, body, rates, calls, ledger, flow = setup_basis(tmp_path)
    with patch.object(ledger, "list", wraps=ledger.list) as read_cash:
        captured = service.prepare(body)
    read_cash.assert_called_once_with(
        providers=(VendorId.SCHWAB,), account_refs=(body.account_ref,),
        kinds=(AccountTransactionKind.TRANSFER, AccountTransactionKind.OTHER,
               AccountTransactionKind.CORPORATE_ACTION),
        start=START, end=END, limit=None,
    )
    result = await service.project(captured, "EUR")
    assert calls == [(START.date(), END.date(), MID.date())]
    assert [p["reference_amount"] for p in result["valuations"]] == [D(50), D(70), D(100)]
    assert (
        result["transfers"][0]["reference_amount"] == 20
        and result["transfers"][0]["status"] == "SAME_CURRENCY"
    )
    assert abs(result["twr"] - D(3) / D(7)) < D("1e-24") and result["maximum_drawdown"] == 0
    with localcontext() as ctx:
        ctx.prec = 50
        r = 1 + result["xirr"]
        assert abs(-D(50) - D(20) / r ** (D(180) / 365) + D(100) / r) < D("1e-8")
    assert result["execution_effect"] is False and result["coverage_receipt_ids"] == ("cover",)
    assert captured.window.xirr is None and captured.points[-1].equity_value == D(150)
    del rates[MID.date()]
    partial = await service.project(captured, "EUR")
    assert partial["twr"] is partial["maximum_drawdown"] is None
    assert (
        partial["xirr"] == result["xirr"]
        and partial["valuations"][1]["status"] == "ISSUE_UNVERIFIED"
    )
    rates[END.date()] = replace(rates[END.date()], published_on=END.date())
    assert (await service.project(captured, "EUR"))["xirr"] is None
    ledger.append_many(
        (replace(flow, provider_transaction_id="late", occurred_at=MID + timedelta(seconds=1)),)
    )
    with pytest.raises(DataContractError):
        service.prepare(body)
    assert len(calls) == 3
    engine.dispose()


def test_single_account_window_remains_readable_until_new_projection_is_visible(tmp_path):
    engine, service, body, _, calls, _, _ = setup_basis(tmp_path)
    try:
        coordinator = service._returns
        daily = coordinator._daily_equity
        current = daily.get_by_source_snapshot(source_snapshot_id=body.closing_snapshot_id)
        cutoff = coordinator._clock.now()
        with engine.begin() as connection:
            connection.execute(
                text("DELETE FROM daily_equity_snapshots WHERE source_snapshot_id = :id"),
                {"id": body.closing_snapshot_id},
            )
        daily.append(replace(current, daily_equity_snapshot_id="previous-algorithm",
                             algorithm_version="daily_equity_v1", materialized_at=cutoff))
        baseline = service.transfer_page(body, 0)
        next_read = cutoff + timedelta(microseconds=1)
        daily.append(replace(current, materialized_at=next_read,
                             warning_codes=("EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED",)))
        assert service.transfer_page(body, 0) == baseline
        with (
            patch.object(coordinator._clock, "now", return_value=next_read),
            pytest.raises(DataContractError, match="window has changed"),
        ):
            service.transfer_page(body, 0)
        assert calls == []
    finally:
        engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind, source_type, currency, quantity, amount",
    [
        (AccountTransactionKind.OTHER, "CASH_RECEIPT", "HKD", None, D(10)),
        (AccountTransactionKind.OTHER, "CASH_RECEIPT", "HKD", D(2), D(0)),
        (AccountTransactionKind.TRANSFER, "CASH_RECEIPT", "USD", D(2), D(0)),
        (AccountTransactionKind.CORPORATE_ACTION, "RECEIVE_AND_DELIVER", "USD", D(2), D(0)),
    ],
)
async def test_unclassified_activity_invalidates_old_window_and_withholds_returns(
    tmp_path, kind, source_type, currency, quantity, amount,
):
    engine, service, body, _, _, ledger, flow = setup_basis(tmp_path)
    try:
        assert (await service.project(service.prepare(body), "EUR"))["xirr"] is not None
        ledger.append_many((
            replace(
                flow, provider_transaction_id="unknown-receipt", kind=kind,
                source_type=source_type, currency=currency,
                occurred_at=START + timedelta(days=1), quantity=quantity, cash_amount=amount,
            ),
        ))
        with pytest.raises(DataContractError, match="window has changed"):
            service.prepare(body)
        result = service._returns.get_performance_series(
            PerformanceSeriesQueryInput(start=START, end=END)
        )
        native = next(row for row in result.data.series if row.currency == "USD")
        window = native.covered_window
        assert window and window.xirr is window.twr is None
        assert window.external_flow_ids == (flow.provider_transaction_id,)
        assert native.points[1].external_flow_ids == (flow.provider_transaction_id,)
        assert native.points[1].net_external_cash_flow_since_previous is None
        daily = DailyEquityMaterializationService(
            service._returns._daily_equity, activity_repository=ledger,
            clock=service._returns._clock,
        ).history()
        middle = next(row for row in daily if row.source_snapshot_id == "middle")
        assert middle.net_external_cash_flow_since_previous is None
        assert middle.cash_flow_basis == "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"
        request = body.model_copy(update={"window_id": window.window_id})
        current = service.prepare(request)
        evidence = next(row for row in service.transfer_page(request, 0, True)["transfers"]
                        if row["provider_transaction_id"] == "unknown-receipt")
        if quantity is not None:
            assert evidence["classification"] == "UNVERIFIED_SECURITY"
            assert evidence["quantity"] == "2" and evidence["cash_amount"] == "0"
        else:
            assert evidence["classification"] == "UNVERIFIED" and "quantity" not in evidence
        projected = await service.project(current, "EUR")
        assert all(row["reference_amount"] is not None for row in projected["valuations"])
        assert [row["source_id"] for row in projected["transfers"]] == [
            flow.provider_transaction_id,
        ]
        assert projected["twr"] is projected["xirr"] is projected["maximum_drawdown"] is None
        assert "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED" in projected["warning_codes"]
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_transfer_free_cash_evidence_revalidates_its_own_window(tmp_path):
    engine, service, body, _, calls, ledger, flow = setup_basis(tmp_path)
    accounts = service._snapshots
    opening = accounts.get_account("start")
    close_at = START + timedelta(days=20)
    early_close = replace(
        opening, snapshot_id="early-close", account_as_of=close_at, fetched_at=close_at,
        net_assets=D("105"),
    )
    accounts.append_account(early_close)
    returns = service._returns
    DailyEquityMaterializationService(returns._daily_equity, clock=returns._clock).materialize(
        snapshots=(early_close,), mode="PERSIST",
    )
    sweep = replace(
        flow, provider_transaction_id="short-window-sweep", kind=AccountTransactionKind.OTHER,
        currency="USD", source_type="JOURNAL", mapping_version=SCHWAB_BANK_SWEEP_MAPPING_VERSION,
        occurred_at=START + timedelta(days=1),
    )
    ledger.append_many((sweep,))
    envelope = returns.get_performance_series(PerformanceSeriesQueryInput(start=START, end=END))
    window = next(s.covered_window for s in envelope.data.series if s.currency == "USD")
    subperiod = window.transfer_free_return
    assert subperiod and subperiod.twr == D(".05") and subperiod.window_id != window.window_id
    request = body.model_copy(update={
        "closing_snapshot_id": "early-close", "window_id": subperiod.window_id,
    }).model_dump(mode="json")
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(reference_returns=service))
    path = "/api/portfolio/performance/transfer-evidence"
    params = {"transfer_free": "true", "include_cash_context": "true"}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://local.test"
    ) as client:
        reply = await client.post(path, params=params, json=request)
        assert reply.status_code == 200
        rows = reply.json()["data"]["transfers"]
        assert [(row["provider_transaction_id"], row["classification"]) for row in rows] == [
            (sweep.provider_transaction_id, "INTERNAL_MOVEMENT"),
        ]
        ledger.append_many((replace(
            sweep, provider_transaction_id="late-cash-action",
            kind=AccountTransactionKind.CORPORATE_ACTION,
        ),))
        assert (await client.post(path, params=params, json=request)).status_code == 409
    assert calls == []
    engine.dispose()


@pytest.mark.asyncio
async def test_covered_transfer_evidence_reads_beyond_preview_without_fx(tmp_path):
    engine, service, body, _, calls, ledger, flow = setup_basis(
        tmp_path, transfer_count=21, native_currency="JPY"
    )
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(reference_returns=service))
    path = "/api/portfolio/performance/transfer-evidence"
    payload = body.model_dump(mode="json")
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://local.test"
    ) as client:
        first = await client.post(path, json=payload)
        last = await client.post(path, params={"offset": 20}, json=payload)
        assert first.status_code == last.status_code == 200
        assert last.headers["cache-control"] == "no-store"
        assert len(first.json()["data"]["transfers"]) == 20
        data = last.json()["data"]
        assert data["window_id"] == body.window_id and data["offset"] == 20
        assert [
            (row["provider_transaction_id"], row["source_type"], row["mapping_version"])
            for row in data["transfers"]
        ] == [("later-20", flow.source_type, flow.mapping_version)]
        reference = await client.post(
            "/api/portfolio/performance/reference-currency/CNY", json=payload
        )
        assert reference.status_code == 422
        ledger.append_many((
            replace(
                flow, provider_transaction_id="sweep", kind=AccountTransactionKind.OTHER,
                currency="USD", source_type="JOURNAL",
                mapping_version=SCHWAB_BANK_SWEEP_MAPPING_VERSION,
                occurred_at=MID + timedelta(seconds=21),
            ),
            replace(
                flow, provider_transaction_id="unknown", kind=AccountTransactionKind.OTHER,
                source_type="CASH_RECEIPT", occurred_at=MID + timedelta(seconds=22),
            ),
            replace(
                flow, provider_transaction_id="cash-action",
                kind=AccountTransactionKind.CORPORATE_ACTION,
                cash_amount=D("1.25"), occurred_at=MID + timedelta(seconds=23),
            ),
            replace(
                flow, provider_transaction_id="zero-cash-action",
                kind=AccountTransactionKind.CORPORATE_ACTION,
                cash_amount=D(0), occurred_at=MID + timedelta(seconds=24),
            ),
        ))
        stale = await client.post(path, params={"offset": 20}, json=payload)
        assert stale.status_code == 409
        current = service._returns.get_performance_series(
            PerformanceSeriesQueryInput(start=START, end=END)
        )
        window = next(
            series.covered_window for series in current.data.series if series.currency == "JPY"
        )
        assert window is not None and window.window_id != body.window_id
        reply = await client.post(
            path, params={"offset": 20, "include_cash_context": "true"},
            json={**payload, "window_id": window.window_id},
        )
        assert reply.status_code == 200 and reply.headers["cache-control"] == "no-store"
        evidence = reply.json()["data"]
        assert evidence["total"] == 24
        assert [
            (row["provider_transaction_id"], row["classification"]) for row in evidence["transfers"]
        ] == [
            ("later-20", "EXTERNAL_TRANSFER"),
            ("sweep", "INTERNAL_MOVEMENT"),
            ("unknown", "UNVERIFIED"),
            ("cash-action", "CASH_CORPORATE_ACTION"),
        ]
        assert evidence["transfers"][-1]["cash_amount"] == "1.25"
        assert not calls
    engine.dispose()


async def test_transfer_evidence_version_changes_when_original_source_is_corrected(tmp_path):
    engine, service, body, _, _, ledger, flow = setup_basis(tmp_path)

    def refresh():
        result = service._returns.get_performance_series(
            PerformanceSeriesQueryInput(start=START, end=END)
        )
        window = next(row.covered_window for row in result.data.series if row.currency == "USD")
        assert window is not None
        return body.model_copy(update={"window_id": window.window_id})

    try:
        with engine.begin() as connection:
            connection.execute(text(
                "UPDATE account_transactions SET mapping_version = 'verified_cash_v2' "
                "WHERE provider_transaction_id = :id"
            ), {"id": flow.provider_transaction_id})
        with pytest.raises(DataContractError, match="window has changed"):
            service.transfer_page(body, 0)
        current = refresh()
        page = service.transfer_page(current, 0)
        assert page["transfers"][0]["mapping_version"] == "verified_cash_v2"

        ledger.append_many((replace(
            flow, provider_transaction_id="security", kind=AccountTransactionKind.CORPORATE_ACTION,
            source_type="RECEIVE_AND_DELIVER", cash_amount=D(0), quantity=D(2),
            instrument_id="equity:US:AAA", occurred_at=MID + timedelta(seconds=1),
        ),))
        current = refresh()
        with engine.begin() as connection:
            connection.execute(text(
                "UPDATE account_transactions SET instrument_id = 'equity:US:BBB' "
                "WHERE provider_transaction_id = 'security'"
            ))
        with pytest.raises(DataContractError, match="window has changed"):
            service.transfer_page(current, 0, include_cash_context=True)
        evidence = service.transfer_page(refresh(), 0, include_cash_context=True)["transfers"][-1]
        assert (evidence["instrument_id"], evidence["quantity"], evidence["cash_amount"]) == (
            "equity:US:BBB", "2", "0",
        )
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_http_rejects_other_account_and_unsubmitted_amounts_before_public_reads(tmp_path):
    engine, service, body, _, calls, _, _ = setup_basis(tmp_path)
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(reference_returns=service))
    path = "/api/portfolio/performance/reference-currency/CNY"
    payload = body.model_dump(mode="json")
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://local.test"
    ) as client:
        assert (
            await client.post(path, json={**payload, "account_ref": "other"})
        ).status_code == 409
        assert (
            await client.post(path, json={**payload, "closing_snapshot_id": "middle"})
        ).status_code == 409
        assert (await client.post(path, json={**payload, "cash_amount": "42"})).status_code == 422
        assert (await client.post(path.replace("CNY", "CNH"), json=payload)).status_code == 422
        assert not calls
        reply = await client.post(path, json=payload)
        assert reply.status_code == 200 and reply.headers["cache-control"] == "no-store"
        data = reply.json()["data"]
        assert data["window_id"] == body.window_id and data["target_currency"] == "CNY"
        assert (
            data["transfers"][0]["source_currency"] == "EUR"
            and data["transfers"][0]["reference_amount"] == "80"
        )
    engine.dispose()


@pytest.mark.asyncio
async def test_combined_return_uses_only_valuations_after_a_reporting_currency_change(tmp_path):
    engine, service, _, _, _, ledger, flow = setup_basis(tmp_path)
    coordinator = service._returns
    materialize = DailyEquityMaterializationService(
        coordinator._daily_equity, clock=coordinator._clock,
    )
    dates = tuple(datetime(2026, 5, day, tzinfo=UTC) for day in (4, 5, 6, 7))
    template = ledger.list_coverage(providers=(VendorId.SCHWAB,), limit=None)[0]
    choices = []
    for provider in (VendorId.SCHWAB, VendorId.MOOMOO):
        account = f"currency-change-{provider.value}"
        ledger.append_coverage((replace(
            template, receipt_id=account, provider=provider, account_ref=account,
        ),))
        for index, at in enumerate(dates):
            saved = snapshot(
                snapshot_id=f"{account}-{index}", account_ref=account, provider=provider,
                account_as_of=at, fetched_at=at, positions=(), net_assets=D(100 + 10 * index),
                base_currency="HKD" if provider is VendorId.MOOMOO and index == 1 else "USD",
            )
            service._snapshots.append_account(saved)
            materialize.materialize(snapshots=(saved,), mode="PERSIST")
        choices.append({"provider": provider.value, "account_ref": account, "environment": "real",
                        "snapshot_id": f"{account}-3"})
    ledger.append_many((replace(
        flow, provider=VendorId.MOOMOO, account_ref=choices[1]["account_ref"],
        provider_transaction_id="pre-change-transfer", currency="HKD", occurred_at=dates[0],
    ),))
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(
        services=SimpleNamespace(account_transactions=coordinator, reference_returns=service),
    )
    path = "/api/portfolio/performance/combined-transfer-free"
    paging = "/api/portfolio/performance/combined-cash-evidence"
    order = {"accounts": choices}
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://local.test",
        ) as client:
            reply = await client.post(path, json=order)
            assert reply.status_code == 200
            result = reply.json()["data"]
            assert result["reporting_currency_boundaries"] == {choices[1]["snapshot_id"]: {
                "snapshot_id": "currency-change-moomoo-1", "at": dates[1].isoformat(),
                "previous_currency": "HKD", "selected_currency": "USD",
            }}
            assert result["common_valuation_count"] == 2
            window = result["window"]
            assert [row["at"] for row in window["valuations"]] == [d.isoformat() for d in dates[2:]]
            assert (D(window["opening_equity"]), D(window["closing_equity"])) == (240, 260)
            assert D(window["twr"]).quantize(D("0.000001")) == D("0.083333")
            request = {**order, "evidence_id": result["blocking_cash_id"], "offset": 0}
            page = (await client.post(paging, json=request)).json()["data"]
            assert page["items"][0]["currency"] == "HKD"
            assert page["items"][0]["interrupted_intervals"] == []

            revised_at = dates[2] + timedelta(hours=1)
            service._snapshots.append_account(snapshot(
                snapshot_id="late-hkd-source", account_ref=choices[1]["account_ref"],
                provider=VendorId.MOOMOO, base_currency="HKD", positions=(),
                account_as_of=revised_at, fetched_at=revised_at, net_assets=D(100),
            ))
            assert (await client.post(paging, json=request)).status_code == 409
            revised = (await client.post(path, json=order)).json()["data"]
            assert revised["common_valuation_count"] == 1 and revised["window"] is None
            assert revised["blocking_cash"] == result["blocking_cash"]
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_combined_return_keeps_verified_zero_equity_and_withholds_twr(tmp_path):
    engine, service, _, rates, _, ledger, _ = setup_basis(tmp_path)
    try:
        coordinator = service._returns
        materialize = DailyEquityMaterializationService(
            coordinator._daily_equity, clock=coordinator._clock,
        )
        receipt = ledger.list_coverage(providers=(VendorId.SCHWAB,), limit=None)[0]
        dates = tuple(datetime(2026, 5, day, tzinfo=UTC) for day in (4, 5, 6))
        choices = []
        for account, values in (("combined-a", (100, -50, 120)), ("combined-b", (100, 50, 130))):
            ledger.append_coverage((replace(receipt, receipt_id=account, account_ref=account),))
            for at, value in zip(dates, values, strict=True):
                source = snapshot(
                    snapshot_id=f"{account}-{at.day}", account_ref=account, positions=(),
                    account_as_of=at, fetched_at=at, net_assets=D(value),
                )
                service._snapshots.append_account(source)
                materialize.materialize(snapshots=(source,), mode="PERSIST")
            choices.append({"provider": "schwab", "account_ref": account, "environment": "real",
                            "snapshot_id": f"{account}-{dates[-1].day}"})
        rate = next(iter(rates.values()))
        for at in dates:
            day = at.date()
            rates[day] = replace(
                rate, sha256=f"{at.day:064x}", rate_date=day - timedelta(days=2),
                published_on=day - timedelta(days=1),
            )
        for currency in (None, "EUR"):
            request = CombinedReturnInput.model_validate({
                "accounts": choices, "reference_currency": currency,
            })
            result = await service.combined(
                coordinator.prepare_combined_transfer_free_return(request)
            )
            window = result["window"]
            points = window["valuations" if currency is None else "fx_valuations"]
            assert window["twr"] is None
            assert [point["at"] for point in points] == list(dates)
            assert points[1]["equity"] == 0
            assert points[1]["gaps"] == ["NONPOSITIVE_COMBINED_EQUITY"]
            assert result["gaps"] == {"NONPOSITIVE_COMBINED_EQUITY": 1}

        gap_at = dates[1] + timedelta(hours=12)
        for account in ("combined-a", "combined-b"):
            service._snapshots.append_account(snapshot(
                snapshot_id=f"{account}-unverified", account_ref=account, positions=(),
                account_as_of=gap_at, fetched_at=gap_at, net_assets=D(100),
            ))
        request = CombinedReturnInput.model_validate({"accounts": choices})
        result = await service.combined(coordinator.prepare_combined_transfer_free_return(request))
        assert result["gaps"]["UNVERIFIED_COMMON_VALUATION"] == 1
        assert result["window"]["period_end"] == dates[1]
        assert [point["at"] for point in result["window"]["valuations"]] == list(dates[:2])
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_combined_return_reads_only_the_selected_provider_account_pairs(tmp_path):
    engine, service, _, _, _, ledger, flow = setup_basis(tmp_path)
    try:
        coordinator = service._returns
        materialize = DailyEquityMaterializationService(
            coordinator._daily_equity, clock=coordinator._clock,
        )
        receipt = ledger.list_coverage(limit=None)[0]
        opening = datetime(2026, 5, 4, tzinfo=UTC)
        closing = opening + timedelta(days=2)
        choices = []
        for provider, account in ((VendorId.SCHWAB, "first"), (VendorId.MOOMOO, "second")):
            ledger.append_coverage((replace(
                receipt, receipt_id=account, provider=provider, account_ref=account,
            ),))
            for at, amount in ((opening, D(100)), (closing, D(110))):
                saved = snapshot(
                    snapshot_id=f"{account}-{at.day}", provider=provider, account_ref=account,
                    positions=(), account_as_of=at, fetched_at=at, net_assets=amount,
                    warning_codes=("ACCOUNT_AS_OF_FETCH_TIME",)
                    if provider is VendorId.SCHWAB and at == closing else (),
                )
                service._snapshots.append_account(saved)
                materialize.materialize(snapshots=(saved,), mode="PERSIST")
            choices.append({"provider": provider, "account_ref": account, "environment": "real",
                            "snapshot_id": saved.snapshot_id})
        unrelated = replace(
            flow, provider_transaction_id="unselected", account_ref="second",
            occurred_at=opening + timedelta(days=1),
        )
        ledger.append_many((unrelated,))
        ledger.append_coverage((replace(receipt, receipt_id="unselected", account_ref="second"),))
        unrelated_snapshot = snapshot(
            snapshot_id="unselected-snapshot", provider=VendorId.SCHWAB, account_ref="second",
            account_as_of=opening, fetched_at=opening, net_assets=D(999), positions=(),
        )
        service._snapshots.append_account(unrelated_snapshot)
        materialize.materialize(snapshots=(unrelated_snapshot,), mode="PERSIST")
        with engine.begin() as connection:
            # All source types are scoped before decoding unrelated account data.
            connection.execute(text("UPDATE account_snapshots SET warning_codes_json = 'invalid' "
                                    "WHERE snapshot_id = 'unselected-snapshot'"))
            connection.execute(text("UPDATE daily_equity_snapshots SET equity_value = 'invalid' "
                                    "WHERE source_snapshot_id = 'unselected-snapshot'"))
            connection.execute(text("UPDATE account_transactions SET cash_amount = 'invalid' "
                                    "WHERE provider_transaction_id = 'unselected'"))
            connection.execute(text("UPDATE account_activity_coverage_receipts "
                                    "SET supported_kinds_json = 'invalid' "
                                    "WHERE receipt_id = 'unselected'"))
        request = CombinedReturnInput.model_validate({"accounts": choices})
        baseline = await service.combined(
            coordinator.prepare_combined_transfer_free_return(request)
        )
        assert baseline["window"]["twr"] == D("0.1")
        assert baseline["blocking_cash_total"] == 0
        assert [
            [account["valuation_uses_fetch_time"] for account in point["accounts"]]
            for point in baseline["window"]["valuations"]
        ] == [[False, True], [True, True]]

        daily = coordinator._daily_equity
        old_projection = daily.get_by_source_snapshot(source_snapshot_id=choices[0]["snapshot_id"])
        cutoff = coordinator._clock.now()
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM daily_equity_snapshots "
                                    "WHERE source_snapshot_id = :source"),
                               {"source": old_projection.source_snapshot_id})
        daily.append(replace(old_projection, daily_equity_snapshot_id="legacy-projection",
                             algorithm_version="daily_equity_v1", materialized_at=cutoff))
        next_read = cutoff + timedelta(microseconds=1)
        daily.append(replace(old_projection, materialized_at=next_read,
                             warning_codes=("EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED",)))
        historical = await service.combined(
            coordinator.prepare_combined_transfer_free_return(request)
        )
        assert historical == baseline
        with patch.object(coordinator._clock, "now", return_value=next_read):
            current = await service.combined(
                coordinator.prepare_combined_transfer_free_return(request)
            )
        assert current["window"] is None
        assert current["gaps"] == {"UNVERIFIED_COMMON_VALUATION": 1}

        ledger.append_many((replace(unrelated, provider=VendorId.MOOMOO),))
        result = await service.combined(coordinator.prepare_combined_transfer_free_return(request))
        assert result["window"] is None
        assert [row["provider_transaction_id"] for row in result["blocking_cash"]] == ["unselected"]
        assert result["blocking_cash"][0]["account_snapshot_id"] == choices[1]["snapshot_id"]
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_combined_return_uses_common_equity_and_does_not_net_unlinked_transfers(tmp_path):
    engine, service, _, rates, calls, ledger, flow = setup_basis(tmp_path)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    daily = SqlAlchemyDailyEquityRepository(engine)
    now = END + timedelta(days=5)
    materialize = DailyEquityMaterializationService(daily, clock=SimpleNamespace(now=lambda: now))
    accounts = ("synthetic-fx", "synthetic-second", "synthetic-euro")
    days = tuple(datetime(2026, month, 5, tzinfo=UTC) for month in (1, 2, 3, 4))
    choices = []
    for index, account in enumerate(accounts):
        values = (100, 105, 110, 120) if index == 0 else (200, 210, 220, 243)
        currency = "EUR" if index == 2 else "USD"
        for index, (at, nav) in enumerate(zip(days, values, strict=True)):
            saved = snapshot(
                snapshot_id=f"{account}-{index}", account_ref=account,
                account_as_of=at, fetched_at=at, net_assets=D(nav), positions=(),
                base_currency=currency,
            )
            snapshots.append_account(saved)
            materialize.materialize(snapshots=(saved,), mode="PERSIST")
        choices.append({"provider": "schwab", "account_ref": account, "environment": "real",
                        "snapshot_id": f"{account}-3"})
        interior = days[1] + timedelta(days=10)
        snapshots.append_account(snapshot(
            snapshot_id=f"{account}-unverified", account_ref=account,
            account_as_of=interior, fetched_at=interior, net_assets=D(130), positions=(),
            base_currency=currency,
        ))
    template = ledger.list_coverage(providers=(VendorId.SCHWAB,), limit=None)[0]
    snapshots.append_account(snapshot(
        snapshot_id="synthetic-second-duplicate", account_ref=accounts[1],
        account_as_of=interior, fetched_at=interior + timedelta(seconds=1),
        net_assets=D(131), positions=(),
    ))
    for account in accounts:
        if account != template.account_ref:
            ledger.append_coverage((replace(template, receipt_id=f"cover-{account}",
                                            account_ref=account),))
    transfer_at = days[1] + timedelta(days=2)
    ledger.append_many(tuple(
        replace(flow, provider_transaction_id=f"unlinked-{i}", account_ref=account, currency="USD",
                occurred_at=transfer_at, cash_amount=D(amount))
        for i, (account, amount) in enumerate(zip(accounts[:2], (20, -20), strict=True))
    ))
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(
        services=SimpleNamespace(account_transactions=service._returns, reference_returns=service),
    )
    path = "/api/portfolio/performance/combined-transfer-free"
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://local.test",
        ) as client:
            response = await client.post(path, json={"accounts": choices[:2]})
            assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
            result = response.json()["data"]
            assert "requested_activity_coverage_gaps" not in result
            assert result["gaps"] == {
                "TRANSFER_OR_UNVERIFIED_ACTIVITY": 1, "UNVERIFIED_COMMON_VALUATION": 1,
            }
            assert result["first_common_valuation_gaps"] == {
                choices[0]["snapshot_id"]: {
                    "at": interior.isoformat(), "candidate_count": 1,
                    "candidate_snapshot_id": "synthetic-fx-unverified",
                    "reason": "DAILY_EQUITY_NOT_VISIBLE",
                },
                choices[1]["snapshot_id"]: {
                    "at": interior.isoformat(), "candidate_count": 2,
                    "candidate_snapshot_id": None,
                    "reason": "MULTIPLE_SNAPSHOTS",
                },
            }
            assert result["blocking_cash_total"] == 2
            assert {row["provider_transaction_id"]: (row["account_snapshot_id"], row["cash_amount"])
                    for row in result["blocking_cash"]} == {
                "unlinked-0": (choices[0]["snapshot_id"], "20"),
                "unlinked-1": (choices[1]["snapshot_id"], "-20"),
            }
            for row in result["blocking_cash"]:
                comparison = row["counterpart_search"]
                assert comparison["candidate_count"] == 1
                (other,) = comparison["candidates"]
                assert other["account_snapshot_id"] != row["account_snapshot_id"]
                assert D(other["cash_amount"]) == -D(row["cash_amount"])
            window = result["window"]
            assert window["period_start"] == days[2].isoformat()
            assert window["valuation_count"] == 2
            assert (D(window["opening_equity"]), D(window["closing_equity"])) == (330, 363)
            assert D(window["twr"]) == D("0.1")
            assert [
                [(value["source_id"], D(value["source_amount"])) for value in point["accounts"]]
                for point in window["valuations"]
            ] == [[("synthetic-fx-2", 110), ("synthetic-second-2", 220)],
                  [("synthetic-fx-3", 120), ("synthetic-second-3", 243)]]
            assert [row["coverage_receipt_ids"] for row in window["sources"]] == [
                ["cover"], ["cover-synthetic-second"],
            ]
            ledger.append_many((replace(
                flow, provider_transaction_id="before-common-valuations", account_ref=accounts[0],
                occurred_at=days[0] - timedelta(days=1), cash_amount=D(33),
            ),))
            outside = (await client.post(path, json={"accounts": choices[:2]})).json()["data"]
            assert outside["window"] == window and outside["gaps"] == result["gaps"]
            assert outside["blocking_cash_total"] == 3
            earlier = outside["blocking_cash"][-1]
            assert earlier["provider_transaction_id"] == "before-common-valuations"
            assert earlier["interrupted_intervals"] == []
            result = outside
            paging = "/api/portfolio/performance/combined-cash-evidence"
            scope = {"accounts": choices[:2]}
            initial = {**scope, "evidence_id": result["blocking_cash_id"], "offset": 0}
            page = (await client.post(paging, json=initial)).json()["data"]
            assert page["items"] == result["blocking_cash"] and page["total"] == 3
            ledger.append_many(tuple(replace(
                flow, provider_transaction_id=f"internal-{index:02d}",
                kind=AccountTransactionKind.OTHER, source_type="JOURNAL", currency="USD",
                mapping_version=SCHWAB_BANK_SWEEP_MAPPING_VERSION,
                occurred_at=days[2] + timedelta(seconds=index),
            ) for index in range(21)))
            with_internal = (await client.post(path, json=scope)).json()["data"]
            assert with_internal["window"] == window and with_internal["gaps"] == result["gaps"]
            assert with_internal["blocking_cash"] == result["blocking_cash"]
            assert with_internal["internal_cash_total"] == 21
            assert (await client.post(paging, json=initial)).status_code == 409
            internal_page = (await client.post(paging, json={
                **initial, "evidence_id": with_internal["blocking_cash_id"],
                "offset": 20, "internal_movements": True,
            })).json()["data"]
            assert [row["provider_transaction_id"] for row in internal_page["items"]] == [
                "internal-00",
            ]
            result = with_internal
            initial["evidence_id"] = result["blocking_cash_id"]
            switched_currency = await client.post(paging, json={
                **initial, "reference_currency": "EUR",
            })
            assert switched_currency.status_code == 409
            ledger.append_coverage((replace(
                template, receipt_id="cover-replacement", requested_end=END + timedelta(days=1),
                effective_end=END + timedelta(days=1),
                fetched_at=END + timedelta(days=1),
            ),))
            revised = (await client.post(path, json=scope)).json()["data"]
            assert revised["blocking_cash"] == result["blocking_cash"]
            assert revised["window"]["sources"][0]["coverage_receipt_ids"] == ["cover-replacement"]
            assert revised["window"]["twr"] == window["twr"]
            assert (await client.post(paging, json=initial)).status_code == 409
            window = revised["window"]
            ledger.append_many(tuple(
                replace(flow, provider_transaction_id=f"cash-page-{index}",
                        account_ref=accounts[0], occurred_at=transfer_at, cash_amount=D(1))
                for index in range(20)
            ))
            assert (await client.post(paging, json={
                **initial, "evidence_id": revised["blocking_cash_id"],
            })).status_code == 409
            updated = (await client.post(path, json=scope)).json()["data"]
            assert updated["window"] == window
            second = (await client.post(paging, json={
                **scope, "evidence_id": updated["blocking_cash_id"], "offset": 20,
            })).json()["data"]
            items = updated["blocking_cash"] + second["items"]
            assert len({row["provider_transaction_id"] for row in items}) == second["total"] == 23
            assert all(row["interrupted_intervals"] == [
                {"start": days[1].isoformat(), "end": days[2].isoformat()},
            ] for row in items[:-1])
            assert items[-1]["interrupted_intervals"] == []
            correction = snapshot(
                snapshot_id="later-correction", account_ref=accounts[0], positions=(),
                account_as_of=days[-1], fetched_at=days[-1] + timedelta(microseconds=1),
                net_assets=D(150),
            )
            snapshots.append_account(correction)
            materialize.materialize(snapshots=(correction,), mode="PERSIST")
            rechecked = (await client.post(path, json=scope)).json()["data"]
            assert rechecked["window"] == updated["window"]
            assert rechecked["blocking_cash_id"] == updated["blocking_cash_id"]
            corrected = (await client.post(path, json={"accounts": [
                {**choices[0], "snapshot_id": correction.snapshot_id}, choices[1],
            ]})).json()["data"]
            assert D(corrected["window"]["closing_equity"]) == 393
            source = corrected["window"]["sources"][0]
            assert source["closing_snapshot_id"] == correction.snapshot_id
            assert corrected["blocking_cash_id"] != updated["blocking_cash_id"]
            clock = service._returns._clock
            with patch.object(clock, "now", return_value=datetime(2027, 1, 2, tzinfo=UTC)):
                historical = await client.post(path, json=scope)
                assert historical.status_code == 200
                assert historical.json()["data"] == {
                    **updated, "as_of": "2027-01-02T00:00:00+00:00",
                }
                old_page = await client.post(paging, json={
                    **scope, "evidence_id": updated["blocking_cash_id"], "offset": 20,
                })
                assert old_page.status_code == 200 and old_page.json()["data"] == second
            duplicate = await client.post(path, json={"accounts": [choices[0], choices[0]]})
            assert duplicate.status_code == 409
            assert not calls
            mixed = {"accounts": [choices[0], choices[2]]}
            assert (await client.post(path, json=mixed)).status_code == 409
            payload = {**mixed, "reference_currency": "EUR"}
            rate_template = next(iter(rates.values()))
            for index, at in enumerate(days[2:]):
                day = at.date()
                rates[day] = replace(
                    rate_template, sha256=str(index + 7) * 64, rate_date=day - timedelta(days=1),
                    published_on=day - timedelta(days=1),
                    units_per_eur=(("USD", D(2 if index == 0 else 3)),),
                )
            reference = (await client.post(path, json=payload)).json()["data"]
            window = reference["window"]
            assert reference["reference_currency"] == "EUR"
            assert calls == [tuple(at.date() for at in days[2:])]
            assert (window["opening_equity"], window["closing_equity"]) == ("275", "283")
            assert abs(D(window["twr"]) - (D(283) / 275 - 1)) < D("1e-27")
            assert [v["rate_version"] for v in window["fx_valuations"]] == ["7" * 64, "8" * 64]
            opening = window["fx_valuations"][0]["accounts"]
            assert [
                (value["source_currency"], D(value["source_amount"]), D(value["reference_amount"]))
                for value in opening
            ] == [("USD", 110, 55), ("EUR", 220, 220)]
            assert [value["rate_version"] for value in opening] == ["7" * 64, None]
            closing_day = days[-1].date()
            rates[closing_day] = replace(rates[closing_day], published_on=closing_day)
            window = (await client.post(path, json=payload)).json()["data"]["window"]
            assert window["period_start"] == days[2].isoformat()
            assert window["twr"] is window["closing_equity"] is None
            assert window["fx_valuations"][-1]["gaps"] == ["PUBLICATION_UNAVAILABLE"]
            closing = window["fx_valuations"][-1]["accounts"]
            assert [value["status"] for value in closing] == [
                "PUBLICATION_UNAVAILABLE", "SAME_CURRENCY",
            ]
            assert closing[0]["reference_amount"] is None
            assert D(closing[1]["reference_amount"]) == 243
            security_transfer = replace(
                flow, provider_transaction_id="unresolved-security",
                quantity=D(2), cash_amount=D(0), occurred_at=days[2] + timedelta(days=1),
            )
            ledger.append_many((security_transfer, replace(
                security_transfer, provider_transaction_id="unresolved-no-quantity",
                instrument_id="equity:US:SYNTH", quantity=None, cash_amount=None,
            )))
            security = (await client.post(path, json=scope)).json()["data"]
            assert security["window"]["period_end"] == days[1].isoformat()
            evidence = next(
                row for row in security["blocking_cash"]
                if row["provider_transaction_id"] == "unresolved-security"
            )
            assert evidence["quantity"] == "2" and evidence["cash_amount"] == "0"
            assert evidence["kind"] == "transfer" and evidence["unresolved_security"] is True
            unpriced = next(
                row for row in security["blocking_cash"]
                if row["provider_transaction_id"] == "unresolved-no-quantity"
            )
            assert unpriced["unresolved_security"] is True and unpriced["cash_amount"] is None
            assert unpriced["instrument_id"] == "equity:US:SYNTH" and "quantity" not in unpriced
            ledger.append_many((replace(
                flow, provider_transaction_id="transfer-without-coverage",
                account_ref=accounts[2], currency="EUR", occurred_at=transfer_at,
            ),))
            # Use a fourth account with no coverage at all, but with synchronized valuations.
            uncovered = "synthetic-uncovered"
            for at in days:
                saved = snapshot(
                    snapshot_id=f"{uncovered}-{at.month}", account_ref=uncovered, positions=(),
                    base_currency="EUR", account_as_of=at, fetched_at=at, net_assets=D(100),
                )
                snapshots.append_account(saved)
                materialize.materialize(snapshots=(saved,), mode="PERSIST")
            uncovered_scope = {
                **payload, "accounts": [choices[2], {
                    "snapshot_id": f"{uncovered}-{days[-1].month}", "provider": "schwab",
                    "environment": "real", "account_ref": uncovered,
                }],
            }
            blocked = (await client.post(path, json=uncovered_scope)).json()["data"]
            assert blocked["window"] is None
            assert blocked["gaps"]["ACTIVITY_COVERAGE_GAP"] == 3
            assert blocked["requested_activity_coverage_gaps"] == {
                f"{uncovered}-{days[-1].month}": {
                    "start": "2026-01-01T00:00:00+00:00",
                    "end": days[-1].isoformat(),
                    "reason": "TIME_WINDOW",
                    "receipt_warning_codes": [],
                },
            }
            assert blocked["gaps"]["TRANSFER_OR_UNVERIFIED_ACTIVITY"] == 1
            assert blocked["first_activity_coverage_gaps"] == {
                f"{uncovered}-{days[-1].month}": {
                    "start": days[0].isoformat(), "end": days[1].isoformat(),
                    "reason": "TIME_WINDOW", "receipt_warning_codes": [],
                },
            }
            assert [row["provider_transaction_id"] for row in blocked["blocking_cash"]] == [
                "transfer-without-coverage",
            ]
            covered_through = days[0] + timedelta(days=1)
            ledger.append_coverage((replace(
                ledger.list_coverage(providers=(VendorId.SCHWAB,), limit=None)[0],
                receipt_id="cover-first-day", account_ref=uncovered,
                requested_start=days[0], effective_start=days[0],
                requested_end=covered_through, effective_end=covered_through,
            ),))
            partial = (await client.post(path, json=uncovered_scope)).json()["data"]
            assert partial["first_activity_coverage_gaps"][f"{uncovered}-{days[-1].month}"] == {
                "start": covered_through.isoformat(), "end": days[1].isoformat(),
                "reason": "TIME_WINDOW", "receipt_warning_codes": [],
            }
            assert partial["gaps"] == blocked["gaps"] and partial["window"] is None
            assert (await client.post(paging, json={
                **uncovered_scope, "evidence_id": blocked["blocking_cash_id"], "offset": 0,
            })).status_code == 409
            gap_account = f"{uncovered}-{days[-1].month}"
            receipt = replace(
                template, receipt_id="missing-activity-types", account_ref=uncovered,
                supported_kinds=(AccountTransactionKind.TRANSFER,),
            )
            ledger.append_coverage((receipt,))
            kinds = (await client.post(path, json=uncovered_scope)).json()["data"]
            assert kinds["first_activity_coverage_gaps"][gap_account]["reason"] == "ACTIVITY_TYPES"
            assert kinds["first_activity_coverage_gaps"][gap_account][
                "activity_kinds_without_continuous_coverage"
            ] == ["corporate_action", "other"]
            assert set(kinds["first_activity_coverage_gaps"]) == {gap_account}
            assert kinds["blocking_cash_id"] == partial["blocking_cash_id"]
            ledger.append_coverage((replace(
                template, receipt_id="other-activity-types", account_ref=uncovered,
                supported_kinds=(
                    AccountTransactionKind.OTHER, AccountTransactionKind.CORPORATE_ACTION,
                ),
            ),))
            split = (await client.post(path, json=uncovered_scope)).json()["data"]
            split_gap = split["first_activity_coverage_gaps"][gap_account]
            assert split_gap["reason"] == "SPLIT_ACTIVITY_TYPES"
            assert split["window"] is None
            assert split["blocking_cash_id"] == partial["blocking_cash_id"]
            ledger.append_coverage((replace(
                template, receipt_id="incomplete-activities", account_ref=uncovered,
                status=AccountActivityCoverageStatus.INCOMPLETE, gap_codes=("SYNTHETIC_TRUNCATED",),
            ),))
            incomplete = (await client.post(path, json=uncovered_scope)).json()["data"]
            assert incomplete["first_activity_coverage_gaps"][gap_account] == {
                "start": covered_through.isoformat(), "end": days[1].isoformat(),
                "reason": "RECEIPT_INCOMPLETE", "receipt_warning_codes": ["SYNTHETIC_TRUNCATED"],
            }
            assert incomplete["blocking_cash_id"] == partial["blocking_cash_id"]
            ledger.append_many((replace(
                flow, provider_transaction_id="transfer-at-valuation",
                account_ref=accounts[2], currency="EUR", occurred_at=days[1],
            ),))
            at_boundary = (await client.post(path, json=uncovered_scope)).json()["data"]
            boundary_row = next(row for row in at_boundary["blocking_cash"]
                                if row["provider_transaction_id"] == "transfer-at-valuation")
            assert boundary_row["interrupted_intervals"] == [
                {"start": days[0].isoformat(), "end": days[1].isoformat()},
                {"start": days[1].isoformat(), "end": days[2].isoformat()},
            ]

            # Equal and opposite legs on opposite sides of a common valuation do
            # not establish a single movement or cancel that valuation's cash gap.
            withdrawal_at = days[2] - timedelta(hours=1)
            deposit_at = days[2] + timedelta(hours=1)
            ledger.append_many((
                replace(flow, provider_transaction_id="staggered-withdrawal",
                        account_ref=accounts[0], occurred_at=withdrawal_at, cash_amount=D(-30)),
                replace(flow, provider_transaction_id="staggered-deposit",
                        account_ref=accounts[1], occurred_at=deposit_at, cash_amount=D(30)),
            ))
            staggered = (await client.post(path, json=scope)).json()["data"]
            assert staggered["window"]["period_end"] == days[1].isoformat()
            assert D(staggered["window"]["twr"]) == D("0.05")
            staggered_pages = staggered["blocking_cash"] + (await client.post(paging, json={
                **scope, "evidence_id": staggered["blocking_cash_id"], "offset": 20,
            })).json()["data"]["items"]
            legs = {row["provider_transaction_id"]: row for row in staggered_pages}
            assert {
                key: (
                    legs[key]["account_snapshot_id"],
                    datetime.fromisoformat(legs[key]["occurred_at"]),
                    D(legs[key]["cash_amount"]),
                )
                for key in ("staggered-withdrawal", "staggered-deposit")
            } == {
                "staggered-withdrawal": (choices[0]["snapshot_id"], withdrawal_at, D(-30)),
                "staggered-deposit": (choices[1]["snapshot_id"], deposit_at, D(30)),
            }
            assert legs["staggered-withdrawal"]["interrupted_intervals"] == [
                {"start": days[1].isoformat(), "end": days[2].isoformat()},
            ]
            assert legs["staggered-deposit"]["interrupted_intervals"] == [
                {"start": days[2].isoformat(), "end": days[3].isoformat()},
            ]
            ledger.append_many((replace(
                flow, provider_transaction_id="undetermined-delivery", account_ref=accounts[0],
                kind=AccountTransactionKind.CORPORATE_ACTION, source_type="RECEIVE_AND_DELIVER",
                instrument_id="equity:US:SYNTH", quantity=D(2), cash_amount=D(0),
                occurred_at=days[0] + timedelta(hours=1),
            ),))
            interrupted = (await client.post(path, json=scope)).json()["data"]
            assert interrupted["window"] is None
            assert (await client.post(paging, json={
                **scope, "evidence_id": staggered["blocking_cash_id"], "offset": 20,
            })).status_code == 409
            page = (await client.post(paging, json={
                **scope, "evidence_id": interrupted["blocking_cash_id"], "offset": 20,
            })).json()["data"]["items"]
            delivery = next(row for row in page
                            if row["provider_transaction_id"] == "undetermined-delivery")
            assert delivery["unresolved_security"] is True
            assert delivery["instrument_id"] == "equity:US:SYNTH"
            assert D(delivery["quantity"]) == 2 and D(delivery["cash_amount"]) == 0
            assert delivery["interrupted_intervals"] == [
                {"start": days[0].isoformat(), "end": days[1].isoformat()},
            ]
    finally:
        engine.dispose()
