from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, event, insert, select, text
from sqlalchemy.orm import Session

from application.dto.account_transactions import AccountGetTransactionsInput
from application.dto.provider_routing import ProviderResultMeta, ProviderSuccess
from application.services.account_transaction_coordinator import (
    AccountTransactionCoordinator,
)
from domain.common.enums import (
    CacheDisposition,
    DataCategory,
    Freshness,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import DataContractError
from domain.portfolio.enums import AccountTransactionKind, AccountTransactionSide
from domain.portfolio.models import AccountActivityBatch, AccountTransaction
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.orm import AccountTransactionRow

NOW = datetime(2026, 7, 18, 12, tzinfo=UTC)


def test_account_transaction_repository_is_idempotent_and_filtered() -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    transaction = AccountTransaction(
        provider_transaction_id="txn_hash_1",
        account_ref="account_hash_1",
        provider=VendorId.MOOMOO,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("2"),
        price=Decimal("100.25"),
        fees=Decimal(0),
        currency="USD",
        occurred_at=NOW,
    )

    assert repository.append_many((transaction,)) == (transaction,)
    assert repository.append_many((transaction,)) == ()
    assert repository.list(providers=(VendorId.MOOMOO,), start=NOW, end=NOW, limit=10) == (
        transaction,
    )
    enriched = replace(transaction, provider_order_id="broker-order-source")
    assert repository.append_many((replace(enriched, price=Decimal("100.26")),)) == ()
    assert repository.get_many((transaction.transaction_key,)) == (transaction,)
    assert repository.append_many((enriched, enriched)) == ()
    assert repository.get_many((transaction.transaction_key,)) == (enriched,)
    assert repository.append_many((transaction,)) == ()
    with pytest.raises(DataContractError, match="Conflicting source order"):
        repository.append_many((replace(enriched, provider_order_id="different-order"),))
    assert repository.get_many((transaction.transaction_key,)) == (enriched,)
    engine.dispose()


def test_account_transaction_repository_enriches_exact_missing_instrument_identity() -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    dividend = AccountTransaction(
        provider_transaction_id="dividend-1",
        account_ref="account_hash_1",
        provider=VendorId.SCHWAB,
        instrument_id=None,
        kind=AccountTransactionKind.DIVIDEND,
        side=None,
        quantity=None,
        price=None,
        fees=Decimal(0),
        currency="USD",
        occurred_at=NOW,
        cash_amount=Decimal("12.50"),
        source_type="DIVIDEND_OR_INTEREST",
        mapping_version="schwab_activity_v1",
    )
    enriched = replace(
        dividend,
        instrument_id="equity:US:SPG",
        mapping_version="schwab_activity_v2",
    )

    assert repository.append_many((dividend,)) == (dividend,)
    assert repository.append_many((enriched,)) == ()
    restored = repository.list(
        providers=(VendorId.SCHWAB,), start=NOW, end=NOW, limit=10
    )[0]
    assert restored.instrument_id == "equity:US:SPG"
    assert restored.mapping_version == "schwab_activity_v2"
    engine.dispose()


@pytest.mark.parametrize("version", ["schwab_activity_v1", "account_activity_v1"])
def test_schwab_legacy_fees_stay_unknown_until_the_exact_fill_has_fee_evidence(version) -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    trade = AccountTransaction(
        provider_transaction_id="legacy-fill", account_ref="account_hash_1",
        provider=VendorId.SCHWAB, instrument_id="equity:US:META",
        kind=AccountTransactionKind.TRADE, side=AccountTransactionSide.BUY,
        quantity=Decimal(3), price=Decimal(100), fees=Decimal(0), currency="USD", occurred_at=NOW,
        source_type="TRADE" if version == "schwab_activity_v1" else "legacy",
        mapping_version=version,
    )
    repository.append_many((trade,))
    assert repository.get_many((trade.transaction_key,)) == (replace(trade, fees=None),)
    proof = replace(trade, mapping_version="schwab_trade_fees_v1", provider_order_id="source-order")
    repository.append_many((replace(proof, fees=None), replace(proof, price=Decimal(101))))
    assert repository.get_many((trade.transaction_key,)) == (
        replace(trade, fees=None, provider_order_id="source-order"),
    )
    replay = replace(proof, source_type="TRADE", cash_amount=Decimal(-300)) if (
        version == "account_activity_v1"
    ) else proof
    repository.append_many((replay, replay, trade, replace(replay, fees=Decimal("1"))))
    assert repository.get_many((trade.transaction_key,)) == (proof,)
    engine.dispose()


def test_account_transaction_repository_filters_by_instant_across_utc_offsets() -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    transaction = AccountTransaction(
        provider_transaction_id="txn_after_midnight_utc",
        account_ref="account_hash_1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:META",
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("3"),
        price=Decimal("542.89"),
        fees=Decimal(0),
        currency="USD",
        occurred_at=datetime(2026, 7, 30, 2, 17, 37, tzinfo=UTC),
        source_type="TRADE",
        mapping_version="schwab_trade_fees_v1",
    )
    repository.append_many((transaction,))
    et = ZoneInfo("America/New_York")

    result = repository.list(
        providers=(VendorId.SCHWAB,),
        start=datetime(2026, 7, 29, 0, tzinfo=et),
        end=datetime(2026, 7, 29, 23, 59, 59, tzinfo=et),
        limit=10,
    )

    assert result == (transaction,)
    engine.dispose()


@pytest.mark.parametrize("limit", [7, None])
def test_ledger_read_preserves_order_without_retaining_orm_rows(limit: int | None) -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    with engine.begin() as connection:
        connection.execute(insert(AccountTransactionRow), [
            {
                "provider": "schwab", "account_ref": f"synthetic_{index % 2}",
                "provider_transaction_id": f"synthetic_{index:04d}",
                "instrument_id": "equity:US:SYNM", "kind": "trade", "side": "buy",
                "quantity": "1", "price": "100", "fees": "0", "currency": "USD",
                "occurred_at": (NOW - timedelta(microseconds=index % 11)).astimezone(
                    ZoneInfo("Asia/Shanghai") if index % 2 else UTC
                ).isoformat(),
                "source_type": "SYNTHETIC", "mapping_version": "synthetic_v1",
            } for index in range(3000)
        ])
    with Session(engine) as session:
        reference = [
            repository._hydrate(row) for row in session.scalars(select(AccountTransactionRow))
        ]
    reference.sort(key=lambda item: item.provider_transaction_id)
    reference.sort(key=lambda item: item.occurred_at, reverse=True)
    hydrated_orm = []

    def loaded(session: Session, instance: object) -> None:
        if isinstance(instance, AccountTransactionRow):
            hydrated_orm.append(len(session.identity_map))

    event.listen(Session, "loaded_as_persistent", loaded)
    try:
        result = repository.list(providers=(), start=None, end=NOW, limit=limit)
    finally:
        event.remove(Session, "loaded_as_persistent", loaded)
    assert result == tuple(reference if limit is None else reference[:limit])
    assert not hydrated_orm

    # An out-of-window row must not affect a scoped ledger read.
    with engine.begin() as connection:
        connection.execute(text(
            "UPDATE account_transactions SET price='invalid', occurred_at=:future "
            "WHERE provider_transaction_id='synthetic_2999'"
        ), {"future": (NOW + timedelta(days=1)).isoformat()})
    assert repository.list(providers=(), start=None, end=NOW, limit=limit) == tuple(
        item for item in result if item.provider_transaction_id != "synthetic_2999"
    )
    engine.dispose()


@pytest.mark.asyncio
async def test_account_transaction_coordinator_propagates_provider_warnings(
    id_generator: object,
    fixed_clock: object,
    secret_redactor: object,
) -> None:
    class _WarningProvider:
        def is_configured(self) -> bool:
            return True

        async def get_account_transactions(
            self, **_kwargs: object
        ) -> ProviderSuccess[AccountActivityBatch]:
            return ProviderSuccess(
                AccountActivityBatch((), ()),
                ProviderResultMeta(
                    vendor=VendorId.SCHWAB,
                    category=DataCategory.ACCOUNT,
                    role=SourceRole.PRIMARY,
                    as_of=NOW,
                    fetched_at=NOW,
                    freshness=Freshness.UNKNOWN,
                    session=TradingSession.UNKNOWN,
                    latency_ms=None,
                    cache_disposition=CacheDisposition.MISS,
                    adjustment=None,
                    data_delay_seconds=None,
                    warnings=("SCHWAB_TRANSACTION_ITEM_OMITTED",),
                ),
            )

    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountTransactionRepository(engine)
    snapshot_repository = SqlAlchemyAccountSnapshotRepository(engine)
    coordinator = AccountTransactionCoordinator(
        {VendorId.SCHWAB: _WarningProvider()},  # type: ignore[dict-item]
        repository,
        snapshot_repository,
        fixed_clock,  # type: ignore[arg-type]
        id_generator,  # type: ignore[arg-type]
        secret_redactor,  # type: ignore[arg-type]
    )

    result = await coordinator.get_transactions(
        AccountGetTransactionsInput(providers=(VendorId.SCHWAB,), end=NOW)
    )

    assert result.ok and result.degraded
    assert [warning.code for warning in result.warnings] == [
        "SCHWAB_TRANSACTION_ITEM_OMITTED"
    ]
    engine.dispose()
