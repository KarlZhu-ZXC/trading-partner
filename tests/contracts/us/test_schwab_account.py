from __future__ import annotations

import inspect
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
from authlib.integrations.base_client.errors import OAuthError
from pydantic import ValidationError
from sqlalchemy import create_engine

from application.dto.account_transactions import AccountGetTransactionsInput
from application.dto.investment_process import ProcessActivityAnchor
from application.dto.portfolio import AccountGetSnapshotInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from bootstrap import build_application
from domain.common.enums import AppEnvironment, LogLevel, VendorId
from domain.common.errors import (
    DataContractError,
    ProviderAuthenticationError,
    ProviderUnavailableError,
)
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountPositionSide,
    AccountTransactionKind,
    AccountTransactionSide,
)
from infrastructure.config.settings import AppSettings
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.providers.account.schwab import (
    SchwabAccountAdapter,
    SchwabPyReadClient,
    SchwabReadClient,
)

_NOW = datetime(2026, 7, 18, 12, tzinfo=UTC)
_ACCOUNT_HASH = "encrypted-account-hash"


class _Client:
    def __init__(self) -> None:
        self.transaction_windows: list[tuple[datetime, datetime]] = []

    def account_numbers(self) -> object:
        return [
            {"accountNumber": "12345678", "hashValue": _ACCOUNT_HASH},
            {"accountNumber": "87654321", "hashValue": "not-selected"},
        ]

    def accounts_with_positions(self) -> object:
        return [
            {
                "securitiesAccount": {
                    "accountNumber": "12345678",
                    "currentBalances": {
                        "cashBalance": "1000.25",
                        "buyingPower": "2500",
                        "liquidationValue": "5300.50",
                        "marginBalance": "-400",
                    },
                    "positions": [
                        {
                            "longQuantity": "2",
                            "shortQuantity": "0",
                            "averageLongPrice": "100.50",
                            "marketValue": "250",
                            "longOpenProfitLoss": "49",
                            "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
                        },
                        {
                            "longQuantity": "0",
                            "shortQuantity": "1",
                            "averageShortPrice": "4.25",
                            "marketValue": "425",
                            "shortOpenProfitLoss": "25",
                            "instrument": {
                                "assetType": "OPTION",
                                "symbol": "NVDA  260619C00200000",
                            },
                        },
                    ],
                }
            }
        ]

    def orders(self, account_hash: str, start: datetime, end: datetime) -> object:
        assert account_hash == _ACCOUNT_HASH
        assert end - start == timedelta(days=60)
        return []

    def transactions(self, account_hash: str, start: datetime, end: datetime) -> object:
        assert account_hash == _ACCOUNT_HASH
        self.transaction_windows.append((start, end))
        return [
            {
                "activityId": 101,
                "orderId": "9007199254740993",
                "time": "2026-07-10T15:00:00Z",
                "type": "TRADE",
                "fees": {"commission": "1.25"},
                "transferItems": [
                    {
                        "amount": "2",
                        "price": "150",
                        "instruction": "BUY",
                        "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
                    }
                ],
            },
            {
                "activityId": "102",
                "time": "2026-07-11T15:00:00Z",
                "type": "TRADE",
                "transferItems": [
                    {
                        "amount": "-1",
                        "price": "151",
                        "positionEffect": "CLOSING",
                        "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
                    }
                ],
            },
        ]


def _adapter(
    id_generator: object, fixed_clock: object, client: _Client, *,
    account_hashes: tuple[str, ...] = (_ACCOUNT_HASH,),
) -> SchwabAccountAdapter:
    return SchwabAccountAdapter(
        id_generator,  # type: ignore[arg-type]
        enabled=True,
        client_id="client-id",
        client_secret="client-secret",
        redirect_uri="https://127.0.0.1:8182",
        token_path=Path("unused-in-injected-test.json"),
        account_hashes=account_hashes,
        clock=fixed_clock,  # type: ignore[arg-type]
        client_factory=lambda: client,
    )


# The Schwab SDK still uses Authlib's supported legacy HTTPX client fallback.
@pytest.mark.filterwarnings(
    r"ignore:^The httpx module is deprecated; please use httpx2 instead\.$:"
    "authlib.deprecate.AuthlibDeprecationWarning"
)
def test_schwab_runtime_never_starts_browser_oauth(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token_path = tmp_path / "token.json"
    called: list[tuple[object, ...]] = []

    def fake_client_from_token_file(*args: object, **_kwargs: object) -> object:
        called.append(args)
        return SimpleNamespace(session=object())

    monkeypatch.setattr("schwab.auth.client_from_token_file", fake_client_from_token_file)
    with pytest.raises(ProviderAuthenticationError, match="dedicated project OAuth setup"):
        SchwabPyReadClient(
            client_id="client-id",
            client_secret="client-secret",
            redirect_uri="https://127.0.0.1:8182",
            token_path=token_path,
        )
    assert called == []

    token_path.write_text("{}", encoding="utf-8")
    client = SchwabPyReadClient(
        client_id="client-id",
        client_secret="client-secret",
        redirect_uri="https://127.0.0.1:8182",
        token_path=token_path,
    )
    assert client is not None
    assert called == [(str(token_path), "client-id", "client-secret")]

    source = inspect.getsource(SchwabPyReadClient)
    assert "easy_client" not in source
    assert "client_from_login_flow" not in source


def test_schwab_read_http_failure_retains_safe_stage_and_status() -> None:
    class _Session:
        def request(self, *_args: object, **_kwargs: object) -> object:
            return SimpleNamespace(status_code=503)

    client = object.__new__(SchwabPyReadClient)
    client._client = SimpleNamespace(session=_Session())  # type: ignore[attr-defined]

    with pytest.raises(ProviderUnavailableError) as failure:
        client.accounts_with_positions()

    assert failure.value.details == {
        "vendor": "schwab",
        "operation": "account_snapshot",
        "error_type": "http_failure",
        "status_code": 503,
        "status_class": "5xx",
    }


def test_schwab_rejected_refresh_is_an_authorization_failure() -> None:
    class _Session:
        def request(self, *_args: object, **_kwargs: object) -> object:
            raise OAuthError("vendor_error", "{error: invalid_grant, detail: private text}")

    client = object.__new__(SchwabPyReadClient)
    client._client = SimpleNamespace(session=_Session())  # type: ignore[attr-defined]

    with pytest.raises(ProviderAuthenticationError) as failure:
        client.account_numbers()

    assert failure.value.details == {
        "vendor": "schwab", "operation": "account_numbers", "error_type": "oauth_rejected",
    }
    assert not failure.value.retryable and "private text" not in str(failure.value)


@pytest.mark.asyncio
async def test_schwab_snapshot_normalizes_selected_account_without_plain_identity(
    id_generator: object, fixed_clock: object
) -> None:
    result = await _adapter(id_generator, fixed_clock, _Client()).get_account_snapshots(as_of=_NOW)

    snapshot = result.value[0]
    assert snapshot.provider is VendorId.SCHWAB
    assert snapshot.cash == Decimal("1000.25")
    assert snapshot.net_assets == Decimal("5300.50")
    assert snapshot.margin_used == Decimal("400")
    assert snapshot.positions[0].instrument_id == "equity:US:NVDA"
    assert snapshot.positions[1].side is AccountPositionSide.SHORT
    assert snapshot.positions[1].instrument_id == "option:US:NVDA260619C00200000"
    assert snapshot.positions[1].market_value == Decimal("-425")
    assert snapshot.positions[0].market_price is None
    assert "BROKER_VALUATION_PRICE_DERIVED" in snapshot.warning_codes
    assert "PRICE_TIME_UNAVAILABLE" not in snapshot.warning_codes
    assert "12345678" not in repr(result)
    assert _ACCOUNT_HASH not in repr(result)


@pytest.mark.asyncio
async def test_schwab_snapshot_maps_raw_client_failure_to_typed_error(
    id_generator: object, fixed_clock: object
) -> None:
    class _BrokenClient(_Client):
        def account_numbers(self) -> object:
            raise AttributeError("raw client mismatch")

    adapter = _adapter(id_generator, fixed_clock, _BrokenClient())

    with pytest.raises(ProviderUnavailableError) as caught:
        await adapter.get_account_snapshots(as_of=_NOW)

    assert caught.value.code == "SCHWAB_ACCOUNT_SNAPSHOT_UNAVAILABLE"
    assert caught.value.details == {
        "vendor": "schwab",
        "operation": "account_snapshot",
    }


@pytest.mark.asyncio
async def test_schwab_cash_balance_never_falls_back_to_other_balance_fields(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    accounts = client.accounts_with_positions()
    balances = accounts[0]["securitiesAccount"]["currentBalances"]  # type: ignore[index]
    balances.pop("cashBalance")
    balances["totalCash"] = "999999"
    client.accounts_with_positions = lambda: accounts  # type: ignore[method-assign]

    result = await _adapter(id_generator, fixed_clock, client).get_account_snapshots(as_of=_NOW)

    assert result.value[0].cash is None
    assert "SCHWAB_CASH_BALANCE_UNAVAILABLE" in result.value[0].warning_codes


@pytest.mark.asyncio
async def test_schwab_unsupported_asset_is_explicitly_degraded_and_no_write_surface(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    accounts = client.accounts_with_positions()
    positions = accounts[0]["securitiesAccount"]["positions"]  # type: ignore[index]
    positions.append(
        {
            "longQuantity": "3",
            "instrument": {"assetType": "MUTUAL_FUND", "symbol": "SWPPX"},
        }
    )
    client.accounts_with_positions = lambda: accounts  # type: ignore[method-assign]

    result = await _adapter(id_generator, fixed_clock, client).get_account_snapshots(as_of=_NOW)
    source = inspect.getsource(SchwabPyReadClient)

    assert "SCHWAB_UNSUPPORTED_ASSET_TYPE" in result.value[0].warning_codes
    assert "SCHWAB_OPEN_ORDERS_NOT_INGESTED" not in result.value[0].warning_codes
    assert len(result.value[0].positions) == 2
    assert '"POST"' not in source and '"DELETE"' not in source
    assert not hasattr(SchwabReadClient, "place_order")


@pytest.mark.asyncio
@pytest.mark.parametrize("reported_fill", ["0.5", "0", None])
async def test_schwab_open_orders_are_ingested_without_order_write_surface(
    id_generator: object, fixed_clock: object, reported_fill: str | None
) -> None:
    client = _Client()
    client.orders = lambda *_args: [  # type: ignore[method-assign]
        {
            "orderId": 9001,
            "status": "WORKING",
            "orderType": "LIMIT",
            "orderStrategyType": "SINGLE",
            "quantity": "2",
            **({"filledQuantity": reported_fill} if reported_fill is not None else {}),
            "price": "149.25",
            "enteredTime": "2026-07-18T11:00:00Z",
            "orderLegCollection": [
                {
                    "instruction": "BUY",
                    "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
                }
            ],
        },
        {
            "orderId": 9003,
            "status": "WORKING",
            "orderType": "STOP_LIMIT",
            "orderStrategyType": "SINGLE",
            "quantity": "1",
            "filledQuantity": "0",
            "price": "149.25",
            "orderLegCollection": [
                {"instruction": "BUY", "instrument": {"assetType": "EQUITY", "symbol": "NVDA"}}
            ],
        },
        {"orderId": 9002, "status": "FILLED"},
    ]

    result = await _adapter(id_generator, fixed_clock, client).get_account_snapshots(as_of=_NOW)
    order = result.value[0].open_orders[0]

    assert order.provider_order_id == "9001"
    assert order.instrument_id == "equity:US:NVDA"
    assert order.quantity == Decimal("2")
    assert order.filled_quantity == Decimal(reported_fill or "0")
    assert order.observed_filled_quantity == (
        Decimal(reported_fill) if reported_fill is not None else None
    )
    assert order.limit_price == Decimal("149.25")
    assert order.single_limit_verified is True
    assert result.value[0].open_orders[1].single_limit_verified is False
    assert "SCHWAB_OPEN_ORDERS_NOT_INGESTED" not in result.meta.warnings


@pytest.mark.asyncio
async def test_schwab_collective_investment_etf_is_preserved(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    accounts = client.accounts_with_positions()
    positions = accounts[0]["securitiesAccount"]["positions"]  # type: ignore[index]
    positions.append(
        {
            "longQuantity": "3",
            "marketValue": "150",
            "instrument": {
                "assetType": "COLLECTIVE_INVESTMENT",
                "type": "EXCHANGE_TRADED_FUND",
                "symbol": "SCHB",
            },
        }
    )
    client.accounts_with_positions = lambda: accounts  # type: ignore[method-assign]

    result = await _adapter(id_generator, fixed_clock, client).get_account_snapshots(as_of=_NOW)

    assert result.value[0].positions[-1].instrument_id == "etf:US:SCHB"
    assert "SCHWAB_UNSUPPORTED_ASSET_TYPE" not in result.value[0].warning_codes


@pytest.mark.asyncio
async def test_schwab_transactions_use_instruction_and_page_vendor_windows(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 1, 1, tzinfo=UTC),
        end=_NOW,
        limit=10,
    )

    assert [item.side for item in result.value.transactions] == [
        AccountTransactionSide.SELL,
        AccountTransactionSide.BUY,
    ]
    assert result.value.transactions[1].fees == Decimal("1.25")
    assert result.value.transactions[0].fees is None
    assert result.value.transactions[0].provider_order_id is None
    assert result.value.transactions[1].provider_order_id == "9007199254740993"
    assert "SCHWAB_TRANSACTION_SIDE_INFERRED_FROM_SIGN" in result.meta.warnings
    assert "SCHWAB_TRANSACTION_SIDE_INFERRED_FROM_SIGN" not in result.value.coverage[0].gap_codes
    assert client.transaction_windows[0][0] == datetime(2026, 1, 1, tzinfo=UTC)
    assert client.transaction_windows[-1][1] == _NOW
    assert len(client.transaction_windows) == 4
    assert all(end - start <= timedelta(days=60) for start, end in client.transaction_windows)
    assert "SCHWAB_TRANSACTION_WINDOW_PAGED" in result.meta.warnings
    assert "101" not in repr(result) and _ACCOUNT_HASH not in repr(result)


@pytest.mark.asyncio
async def test_schwab_coverage_keeps_corporate_action_gaps_on_the_affected_account(
    id_generator, fixed_clock, secret_redactor,
) -> None:
    class TwoAccounts(_Client):
        def transactions(self, account_hash: str, start: datetime, end: datetime) -> object:
            buy, sell = super().transactions(_ACCOUNT_HASH, start, end)
            sell["transferItems"][0]["amount"] = "-2"
            sell["fees"] = {"commission": "0"}
            sell["netAmount"] = "302"
            if account_hash == _ACCOUNT_HASH:
                return [buy, sell]
            return [buy, sell, {
                "activityId": 103, "time": "2026-07-10T16:00:00Z", "type": "RECEIVE_AND_DELIVER",
                "transferItems": [{
                    "amount": "1", "instrument": {"assetType": "EQUITY", "symbol": "TEST"},
                }],
            }]

    fixed_clock.set(_NOW)
    adapter = _adapter(
        id_generator, fixed_clock, TwoAccounts(), account_hashes=(_ACCOUNT_HASH, "not-selected"),
    )
    start = datetime(2026, 7, 1, tzinfo=UTC)
    result = await adapter.get_account_transactions(start=start, end=_NOW, limit=10)
    action = next(
        row for row in result.value.transactions
        if row.kind is AccountTransactionKind.CORPORATE_ACTION
    )
    receipts = {row.account_ref: row for row in result.value.coverage}
    gap = "SCHWAB_CORPORATE_ACTION_DETAILS_PARTIAL"
    assert len(receipts) == 2
    assert receipts[action.account_ref].gap_codes == (gap,)
    clean = next(row for row in receipts.values() if row.account_ref != action.account_ref)
    assert not clean.gap_codes
    assert gap in result.meta.warnings

    engine = create_engine("sqlite+pysqlite:///:memory:")
    try:
        Base.metadata.create_all(engine)
        ledger = SqlAlchemyAccountTransactionRepository(engine)
        snapshots = SqlAlchemyAccountSnapshotRepository(engine)
        snapshot = (await adapter.get_account_snapshots(as_of=_NOW)).value[0]
        snapshots.append_account(snapshot)
        snapshots.append_account(
            replace(snapshot, snapshot_id="snapshot_other", account_ref=action.account_ref),
        )
        coordinator = AccountTransactionCoordinator(
            {VendorId.SCHWAB: adapter}, ledger, snapshots,
            fixed_clock, id_generator, secret_redactor,
        )
        imported = await coordinator.get_transactions(
            AccountGetTransactionsInput(providers=(VendorId.SCHWAB,), start=start, end=_NOW),
        )
        assert imported.ok and imported.degraded
        saved = {row.account_ref: row for row in ledger.list_coverage(limit=None)}
        assert saved[clean.account_ref].status is AccountActivityCoverageStatus.COMPLETE
        assert saved[action.account_ref].status is AccountActivityCoverageStatus.INCOMPLETE
        assert saved[action.account_ref].gap_codes == (gap,)

        for account_ref in (clean.account_ref, action.account_ref):
            entry = next(
                row for row in result.value.transactions
                if row.account_ref == account_ref and row.side is AccountTransactionSide.BUY
            )
            review = coordinator.review_fill_cycle(ProcessActivityAnchor(
                kind="activity", provider=VendorId.SCHWAB, account_ref=account_ref,
                provider_transaction_id=entry.provider_transaction_id,
            ))
            assert review.cycle_status == "CLOSED"
            if account_ref == clean.account_ref:
                assert review.net_realized_pnl == Decimal("0.75")
                assert review.cycle_return == Decimal("0.0025")
                assert [row.receipt_id for row in review.receipts] == [
                    saved[account_ref].receipt_id,
                ]
            else:
                assert review.net_realized_pnl is None and review.cycle_return is None
                assert review.coverage_gap is not None
    finally:
        engine.dispose()

    truncated = await adapter.get_account_transactions(start=start, end=_NOW, limit=1)
    assert all(
        row.truncated and "PROVIDER_RESULT_TRUNCATED" in row.gap_codes
        for row in truncated.value.coverage
    )


@pytest.mark.asyncio
async def test_schwab_trade_fees_preserve_explicit_zero_and_require_cash_reconciliation(
    id_generator, fixed_clock,
) -> None:
    client = _Client()
    security = {
        "amount": "-2", "price": "100", "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
    }
    charge = {"feeType": "SEC_FEE", "cost": "-0.03", "amount": "0",
              "instrument": {"assetType": "CURRENCY", "symbol": "CURRENCY_USD"}}
    examples = [
        {"fees": {"commission": "0"}, "transferItems": [security]},
        {"netAmount": "199.97", "transferItems": [charge, security]},
        {"netAmount": "199.98", "transferItems": [charge, security]},
        {"fees": {"commission": "0", "regulatory": "unknown"}, "transferItems": [security]},
        {"fees": {"commission": "1"}, "transferItems": [security, {**security, "amount": "-1"}]},
    ]
    client.transactions = lambda *_args: [  # type: ignore[method-assign]
        {"activityId": 300 + index, "time": f"2026-07-10T15:0{index}:00Z",
         "type": "TRADE", **row}
        for index, row in enumerate(examples)
    ]
    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 7, 10, tzinfo=UTC), end=datetime(2026, 7, 11, tzinfo=UTC), limit=10,
    )
    assert [row.fees for row in reversed(result.value.transactions)] == [
        Decimal(0), Decimal("0.03"), None, None, None, None,
    ]


@pytest.mark.asyncio
async def test_schwab_execution_time_uses_one_exact_order_leg(id_generator, fixed_clock) -> None:
    class DetailClient(_Client):
        calls = 0
        instrument = {"symbol": "NVDA", "assetType": "EQUITY"}
        legs = [{"legId": 1, "price": "150", "quantity": "2", "time": "2026-07-10T15:00:00.123Z"}]

        def get_order(self, account_hash: str, broker_order_id: str) -> object:
            assert account_hash == _ACCOUNT_HASH and broker_order_id == "9007199254740993"
            self.calls += 1
            return {
                "orderId": int(broker_order_id),
                "orderLegCollection": [{"legId": 1, "instruction": "BUY",
                                        "instrument": self.instrument}],
                "orderActivityCollection": [{"activityType": "EXECUTION", "executionType": "FILL",
                                             "executionLegs": self.legs}],
            }

    client = DetailClient()
    adapter = _adapter(id_generator, fixed_clock, client)
    batch = await adapter.get_account_transactions(start=None, end=_NOW, limit=10)
    fill = next(row for row in batch.value.transactions if row.provider_order_id)
    with pytest.raises(DataContractError, match="exact source order"):
        await adapter.read_execution_time(replace(fill, account_ref="another-account"))
    assert client.calls == 0
    proof = await adapter.read_execution_time(fill)
    assert proof.executed_at == fill.occurred_at + timedelta(milliseconds=123)
    assert proof.fractional_digits == 3

    etf_fill = replace(fill, instrument_id="etf:US:EXAMPLE")
    client.instrument = {"symbol": "EXAMPLE", "assetType": "COLLECTIVE_INVESTMENT",
                         "type": "EXCHANGE_TRADED_FUND"}
    assert await adapter.read_execution_time(etf_fill) == proof
    with pytest.raises(DataContractError, match="leg scope differs"):
        await adapter.read_execution_time(replace(etf_fill, instrument_id="equity:US:EXAMPLE"))

    client.legs = [*client.legs, {**client.legs[0], "time": "2026-07-10T15:00:00.124Z"}]
    with pytest.raises(DataContractError, match="No unique"):
        await adapter.read_execution_time(etf_fill)


@pytest.mark.asyncio
async def test_schwab_cash_journal_items_are_preserved_as_instrumentless_activities(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    client.transactions = lambda *_args: [  # type: ignore[method-assign]
        {
            "activityId": 103,
            "time": "2026-07-10T15:00:00Z",
            "type": "JOURNAL",
            "transferItems": [
                {
                    "amount": "1770",
                    "instrument": {
                        "assetType": "CURRENCY",
                        "symbol": "CURRENCY_USD",
                    },
                }
            ],
        }
    ]

    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 7, 10, tzinfo=UTC),
        end=datetime(2026, 7, 11, tzinfo=UTC),
        limit=10,
    )

    assert len(result.value.transactions) == 1
    activity = result.value.transactions[0]
    assert activity.instrument_id is None
    assert activity.kind is AccountTransactionKind.TRANSFER
    assert activity.cash_amount == Decimal("1770")
    assert activity.currency == "USD"
    assert "SCHWAB_TRANSACTION_ITEM_OMITTED" not in result.meta.warnings


@pytest.mark.asyncio
async def test_schwab_recognizes_only_confirmed_internal_cash_journals(
    id_generator: object, fixed_clock: object
) -> None:
    def cash_row(activity_id: int, description: str, amount: str, **changes: object) -> dict:
        return {
            "activityId": activity_id,
            "time": "2026-07-10T15:00:00Z",
            "type": "JOURNAL",
            "status": "VALID",
            "subAccount": "CASH",
            "description": description,
            "netAmount": amount,
            "transferItems": [
                {
                    "amount": amount,
                    "instrument": {"assetType": "CURRENCY", "symbol": "CURRENCY_USD"},
                }
            ],
            **changes,
        }

    client = _Client()
    client.transactions = lambda *_args: [  # type: ignore[method-assign]
        cash_row(201, "BANK SWEEP FR BROKERAGE", "50"),
        cash_row(202, "BROKERAGE SWEEP TO BANK", "-50"),
        cash_row(203, "BANK SWEEP TO BROKERAGE", "55"),
        cash_row(204, "BANK SWEEP FR BROKERAGE", "20", status="PENDING"),
        cash_row(205, "BANK SWEEP FR BROKERAGE", "20", netAmount="25"),
        cash_row(206, "BANK SWEEP FR BROKERAGE", "20", transferItems=[]),
        cash_row(207, "SWEEP TO OTHER ACCOUNT", "-20"),
        cash_row(208, "TRF FDS FRM TYPE 2", "70"),
        cash_row(209, "TRF FDS TO TYPE 1", "-70", subAccount="MARGIN"),
        cash_row(210, "TRF FDS FRM TYPE 2", "80"),
    ]
    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 7, 10, tzinfo=UTC),
        end=datetime(2026, 7, 11, tzinfo=UTC),
        limit=10,
    )
    internal = [row for row in result.value.transactions if row.is_internal_cash_movement]
    assert {row.cash_amount for row in internal} == {
        Decimal(amount) for amount in ("-70", "-50", "50", "70")
    }
    assert all(row.source_type == "JOURNAL" for row in internal)
    assert (
        sum(row.kind is AccountTransactionKind.TRANSFER for row in result.value.transactions) == 6
    )


@pytest.mark.asyncio
async def test_schwab_dividend_description_uses_unique_exact_instrument_candidate(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    client.transactions = lambda *_args: [  # type: ignore[method-assign]
        {
            "activityId": 200,
            "time": "2026-07-01T15:00:00Z",
            "type": "TRADE",
            "transferItems": [{
                "amount": "10",
                "price": "160",
                "instruction": "BUY",
                "instrument": {"assetType": "EQUITY", "symbol": "SPG"},
            }],
        },
        {
            "activityId": 201,
            "time": "2026-07-10T15:00:00Z",
            "type": "DIVIDEND_OR_INTEREST",
            "description": "QUALIFIED DIVIDEND SPG",
            "netAmount": "12.50",
            "transferItems": [{
                "amount": "12.50",
                "instrument": {"assetType": "CURRENCY", "symbol": "CURRENCY_USD"},
            }],
        },
        {
            "activityId": 202,
            "time": "2026-07-11T15:00:00Z",
            "type": "DIVIDEND_OR_INTEREST",
            "description": "QUALIFIED DIVIDEND UNKNOWN",
            "netAmount": "1.00",
            "transferItems": [{
                "amount": "1.00",
                "instrument": {"assetType": "CURRENCY", "symbol": "CURRENCY_USD"},
            }],
        },
    ]

    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 7, 1, tzinfo=UTC),
        end=datetime(2026, 7, 12, tzinfo=UTC),
        limit=10,
    )

    dividends = [
        item
        for item in result.value.transactions
        if item.kind is AccountTransactionKind.DIVIDEND
    ]
    assert [item.instrument_id for item in dividends] == [None, "equity:US:SPG"]
    assert dividends[1].mapping_version == "schwab_activity_v2"
    assert "SCHWAB_DIVIDEND_INSTRUMENT_UNAVAILABLE" in result.meta.warnings


@pytest.mark.asyncio
async def test_schwab_trade_cash_legs_are_non_blocking_and_security_leg_is_preserved(
    id_generator: object, fixed_clock: object
) -> None:
    client = _Client()
    client.transactions = lambda *_args: [  # type: ignore[method-assign]
        {
            "activityId": 104,
            "time": "2026-07-10T15:00:00Z",
            "type": "TRADE",
            "transferItems": [
                {
                    "amount": "0.01",
                    "instrument": {
                        "assetType": "CURRENCY",
                        "symbol": "CURRENCY_USD",
                    },
                },
                {
                    "amount": "-30",
                    "price": "96.026",
                    "instrument": {
                        "assetType": "COLLECTIVE_INVESTMENT",
                        "type": "EXCHANGE_TRADED_FUND",
                        "symbol": "SOXL",
                    },
                },
            ],
        }
    ]

    result = await _adapter(id_generator, fixed_clock, client).get_account_transactions(
        start=datetime(2026, 7, 10, tzinfo=UTC),
        end=datetime(2026, 7, 11, tzinfo=UTC),
        limit=10,
    )

    assert len(result.value.transactions) == 1
    assert result.value.transactions[0].instrument_id == "etf:US:SOXL"
    assert result.value.transactions[0].side is AccountTransactionSide.SELL
    assert "SCHWAB_TRANSACTION_SIDE_INFERRED_FROM_SIGN" in result.meta.warnings
    assert "SCHWAB_TRANSACTION_ITEM_OMITTED" not in result.meta.warnings


def test_schwab_settings_redact_credentials_hashes_and_token_path(
    tmp_path: Path,
) -> None:
    common = dict(
        _env_file=None,
        app_name="schwab-test",
        app_env=AppEnvironment.TEST,
        log_level=LogLevel.INFO,
        database_url="sqlite:///data/test.db",
        mcp_server_name="schwab-test",
        default_timezone="UTC",
        provider_timeout_seconds=5,
        holdings_sources=("SCHWAB",),
        schwab_client_id="client-id",
        schwab_client_secret="client-secret",
        schwab_account_hashes=_ACCOUNT_HASH,
    )
    settings = AppSettings(**common)  # type: ignore[arg-type]
    redacted = settings.redacted_dict()

    assert redacted["schwab_client_id"] == "***REDACTED***"
    assert redacted["schwab_client_secret"] == "***REDACTED***"
    assert redacted["schwab_account_hashes"] == "***REDACTED***"
    assert redacted["schwab_token_path"] == "***REDACTED***"
    with pytest.raises(ValidationError, match="data/secrets"):
        AppSettings(**common, schwab_token_path=tmp_path / "token.json")  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_schwab_is_wired_through_existing_tools_without_inventory_growth(
    test_settings: AppSettings,
) -> None:
    container = build_application(test_settings)
    try:
        envelope = await container.services.portfolio.get_account_snapshot(
            AccountGetSnapshotInput(providers=(VendorId.SCHWAB,))
        )
    finally:
        await container.aclose()

    assert envelope.ok is False
    assert envelope.errors[0].code == "PROVIDER_NOT_CONFIGURED"


@pytest.mark.asyncio
async def test_snapshot_preserves_explicit_zero_and_flags_unusable_quantities(
    id_generator, fixed_clock,
):
    from domain.portfolio.position_preview import positions_complete

    class Ambiguous(_Client):
        def accounts_with_positions(self):
            rows = super().accounts_with_positions()
            first, second = rows[0]["securitiesAccount"]["positions"]
            first.update(averageLongPrice=0, averagePrice=42)
            second.update(shortQuantity="bad")
            return rows

        def orders(self, *args):
            return [{
                "orderId": 123, "status": "WORKING", "quantity": 0, "filledQuantity": 0,
                "orderType": "LIMIT", "orderStrategyType": "SINGLE", "price": "20",
                "orderLegCollection": [{
                    "quantity": 12, "instruction": "BUY",
                    "instrument": {"assetType": "EQUITY", "symbol": "NVDA"},
                }],
            }]

    adapter = _adapter(id_generator, fixed_clock, Ambiguous())
    book, = (await adapter.get_account_snapshots(as_of=_NOW)).value
    assert book.positions[0].average_cost == 0 and not book.open_orders
    assert "SCHWAB_INVALID_OPEN_ORDER_QUANTITY" in book.warning_codes
    assert "SCHWAB_POSITION_QUANTITY_UNAVAILABLE" in book.warning_codes
    assert not positions_complete(book)
