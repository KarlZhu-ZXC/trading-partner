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
from application.dto.workflow import (
    WorkflowRunDTO,
    WorkflowSynthesisContractDTO,
)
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
from domain.workflow.enums import WorkflowRunStatus, WorkflowType
from domain.workflow.models import WorkflowRun, WorkflowStepReceipt
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.orm import AccountTransactionRow
from infrastructure.persistence.workflow_run_repository import (
    SqlAlchemyWorkflowRunRepository,
)

NOW = datetime(2026, 7, 18, 12, tzinfo=UTC)


def _step(*, ok: bool = True, degraded: bool = False) -> WorkflowStepReceipt:
    return WorkflowStepReceipt(
        ordinal=1,
        step_name="market_context",
        tool_name="market_get_context",
        required=True,
        ok=ok,
        degraded=degraded,
        request_id="req_1",
        as_of=NOW,
        source_names=("yfinance",) if ok else (),
        warning_codes=("DELAYED",) if degraded else (),
        error_codes=() if ok else ("PROVIDER_UNAVAILABLE",),
    )


def _run(status: WorkflowRunStatus = WorkflowRunStatus.SUCCEEDED) -> WorkflowRun:
    return WorkflowRun(
        run_id="run_1",
        workflow_type=WorkflowType.US_MARKET_REVIEW,
        subject_id=None,
        instrument_id=None,
        requested_as_of=NOW,
        started_at=NOW,
        completed_at=NOW,
        status=status,
        steps=(_step(),),
    )


def test_workflow_status_is_derived_and_dto_keeps_synthesis_boundary() -> None:
    with pytest.raises(DataContractError, match="status"):
        _run(WorkflowRunStatus.PARTIAL)

    dto = WorkflowRunDTO.from_domain(
        _run(),
        fact_data=({"proxy_count": 3},),
        synthesis_contract=WorkflowSynthesisContractDTO(
            required_sections=("bull_case", "bear_case", "risk_critique"),
            candidate_update_tools=("research_judgment_propose",),
            prohibited_outputs=("orders", "position_sizing"),
        ),
    )
    assert dto.facts[0].data == {"proxy_count": 3}
    assert dto.execution_effect is False


def test_workflow_repository_round_trips_receipts() -> None:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyWorkflowRunRepository(engine)

    started = replace(
        _run(),
        completed_at=None,
        status=WorkflowRunStatus.STARTED,
        steps=(),
    )
    claim = repository.claim(
        started,
        idempotency_key="workflow-1",
        request_payload_sha256="a" * 64,
        heartbeat_at=NOW,
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    assert claim.claimed
    repository.mark_running(
        started.run_id,
        heartbeat_at=NOW,
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    repository.complete(
        _run(),
        fact_data=({"proxy_count": 3},),
        missing_capabilities=(),
    )
    restored = repository.get("run_1")

    assert restored == _run()
    replay = repository.get_by_idempotency_key("workflow-1")
    assert replay is not None and replay.fact_data == ({"proxy_count": 3},)
    duplicate = repository.claim(
        started,
        idempotency_key="workflow-1",
        request_payload_sha256="a" * 64,
        heartbeat_at=NOW,
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    assert duplicate.claimed is False
    engine.dispose()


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
