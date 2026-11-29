"""Lean Phase 1I I1 domain, DTO, and persistence acceptance."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import event, text

from application.dto.portfolio import AccountSnapshotDTO, PortfolioSimulateAdditionInput
from domain.common.enums import VendorId
from domain.common.errors import DataContractError, PersistenceError
from domain.portfolio.budget_preview import budget_account
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountOpenOrderSide,
    AccountOpenOrderStatus,
    AccountPositionSide,
)
from domain.portfolio.models import (
    AccountFundsDetails,
    AccountNativeCash,
    AccountOpenOrder,
    AccountPosition,
    AccountSnapshot,
)
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.database import create_engine_from_url
from infrastructure.persistence.metadata import Base

FETCHED = datetime(2026, 7, 18, 12, tzinfo=UTC)
PRICE_AT = FETCHED - timedelta(minutes=3)


def _snapshot(snapshot_id: str = "snapshot_one") -> AccountSnapshot:
    return AccountSnapshot(
        snapshot_id=snapshot_id,
        account_ref="account_hash",
        provider=VendorId.MANUAL_CSV,
        environment=AccountEnvironment.MANUAL,
        base_currency="USD",
        account_as_of=FETCHED - timedelta(minutes=1),
        fetched_at=FETCHED,
        cash=Decimal("1000.00"),
        buying_power=None,
        net_assets=Decimal("1200.00"),
        margin_used=None,
        positions=(
            AccountPosition(
                instrument_id="equity:US:NVDA",
                side=AccountPositionSide.LONG,
                quantity=Decimal("2"),
                sellable_quantity=Decimal("2"),
                average_cost=Decimal("100"),
                diluted_cost=None,
                market_price=Decimal("110"),
                market_price_at=PRICE_AT,
                market_value=Decimal("220"),
                unrealized_pnl=Decimal("20"),
                realized_pnl=None,
                currency="USD",
            ),
        ),
        open_orders=(),
        degraded=False,
        warning_codes=(),
    )


def test_account_contract_separates_price_and_account_times() -> None:
    snapshot = _snapshot()
    assert snapshot.positions[0].market_price_at == PRICE_AT
    assert snapshot.account_as_of != snapshot.positions[0].market_price_at
    with pytest.raises(DataContractError):
        AccountPosition(
            "equity:US:NVDA",
            AccountPositionSide.LONG,
            Decimal(1),
            None,
            None,
            None,
            Decimal(100),
            None,
            None,
            None,
            None,
            "USD",
        )


def test_portfolio_dto_uses_decimal_and_never_implies_execution() -> None:
    wire = AccountSnapshotDTO.from_domain(_snapshot()).model_dump(mode="json")
    assert wire["cash"] == "1000.00"
    request = PortfolioSimulateAdditionInput(
        instrument_id="equity:US:NVDA",
        quantity=Decimal("1.5"),
        assumed_price=Decimal("125.25"),
        currency="USD",
    )
    assert request.quantity == Decimal("1.5")


def test_account_repository_is_append_only_and_fingerprint_idempotent(tmp_path) -> None:
    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'account.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountSnapshotRepository(engine)

    with engine.connect() as connection:
        assert connection.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
        assert connection.execute(text("PRAGMA journal_mode")).scalar_one() == "wal"
        assert connection.execute(text("PRAGMA synchronous")).scalar_one() == 1
        assert connection.execute(text("PRAGMA busy_timeout")).scalar_one() == 30_000
        assert connection.execute(text("PRAGMA wal_autocheckpoint")).scalar_one() == 1_000

    first = repository.append_account(_snapshot("snapshot_first"))
    replay = repository.append_account(_snapshot("snapshot_replayed"))

    assert replay.snapshot_id == first.snapshot_id
    assert repository.get_account(first.snapshot_id) == first
    assert repository.latest_accounts() == (first,)
    order = AccountOpenOrder(
        "order_synthetic", first.positions[0].instrument_id, AccountOpenOrderSide.BUY,
        AccountOpenOrderStatus.PENDING, Decimal("2"), Decimal(0), Decimal("20.25"), None,
        filled_quantity_reported=True,
    )
    legacy = replace(
        first, snapshot_id="snapshot_legacy_order", fetched_at=FETCHED + timedelta(seconds=1),
        open_orders=(order,),
    )
    repository.append_account(legacy)
    verified = replace(
        legacy, snapshot_id="snapshot_verified_order", fetched_at=FETCHED + timedelta(seconds=2),
        open_orders=(replace(order, single_limit_verified=True),),
    )
    repository.append_account(verified)
    assert repository.get_account(legacy.snapshot_id) == legacy
    assert repository.latest_accounts() == (verified,)
    engine.dispose()


def test_funds_migration_preserves_legacy_snapshot_and_exact_corrections(
    migrated_sqlite_url: str,
) -> None:
    root = Path(__file__).resolve().parents[2]
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "migrations"))
    config.attributes["database_url"] = migrated_sqlite_url
    engine = create_engine_from_url(migrated_sqlite_url)
    repo = SqlAlchemyAccountSnapshotRepository(engine)
    old = replace(_snapshot(), provider=VendorId.MOOMOO, environment=AccountEnvironment.REAL)
    try:
        repo.append_account(old)
        command.downgrade(config, "0075_research_source_locators")
        command.upgrade(config, "head")
        assert repo.get_account(old.snapshot_id) == old
        assert repo.append_account(replace(old, snapshot_id="snapshot_legacy_replay")) == old
        funds = AccountFundsDetails(Decimal("25.50"), (
            AccountNativeCash("USD", Decimal("1000"), Decimal("0"), None),
            AccountNativeCash("CNH", Decimal("-1.02"), None, Decimal("14.80")),
        ))
        enriched = replace(
            old, snapshot_id="snapshot_funds", fetched_at=FETCHED + timedelta(seconds=1),
            funds_details=funds,
        )
        repo.append_account(enriched)
        assert repo.latest_accounts() == (enriched,)
        assert repo.get_account(old.snapshot_id) == old
        reordered = replace(funds, native_cash=funds.native_cash[::-1])
        assert repo.append_account(replace(enriched, funds_details=reordered)) == enriched
        projected = budget_account(repo.latest_accounts()[0])
        assert projected["cash"] == old.cash
        assert projected["funds_details"]["native_cash"][0]["withdrawable_cash"] == Decimal(0)
        with pytest.raises(RuntimeError, match="observed funds details"):
            command.downgrade(config, "0075_research_source_locators")
        assert repo.get_account(enriched.snapshot_id) == enriched
    finally:
        engine.dispose()


def test_old_snapshot_receipt_and_same_instant_funding_corrections(tmp_path) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from domain.portfolio.enums import AccountOpenOrderSide, AccountOpenOrderStatus
    from domain.portfolio.models import AccountOpenOrder

    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'corrections.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountSnapshotRepository(engine)
    first = repository.append_account(_snapshot("snapshot_initial"))
    # A pre-upgrade receipt used the old content hash. Its full saved facts are still readable.
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE account_snapshots SET fingerprint=:legacy"), {"legacy": "a" * 64}
        )
    original_id = first.snapshot_id
    later = first.fetched_at + timedelta(minutes=1)
    assert (
        repository.append_account(
            replace(
                first,
                snapshot_id="snapshot_uncertain_retry",
                fetched_at=later,
                cash=Decimal("1000.000"),
            )
        ).snapshot_id
        == original_id
    )
    corrected = replace(
        first,
        snapshot_id="snapshot_cash",
        cash=Decimal("10"),
        buying_power=Decimal("3"),
        fetched_at=later,
    )
    assert repository.append_account(corrected) == corrected
    assert repository.latest_accounts() == (corrected,)
    order = AccountOpenOrder(
        "synthetic_order",
        first.positions[0].instrument_id,
        AccountOpenOrderSide.BUY,
        AccountOpenOrderStatus.PARTIAL,
        Decimal("4"),
        Decimal("1"),
        Decimal("10"),
        later,
        filled_quantity_reported=True,
    )
    changed_orders = replace(
        corrected, open_orders=(order,), fetched_at=later + timedelta(seconds=2)
    )
    barrier = Barrier(2)

    def save(number: int):
        barrier.wait(timeout=5)
        return repository.append_account(
            replace(changed_orders, snapshot_id=f"snapshot_race_{number}")
        )

    with ThreadPoolExecutor(2) as pool:
        receipts = list(pool.map(save, (1, 2)))
    assert receipts[0].snapshot_id == receipts[1].snapshot_id
    assert repository.latest_accounts() == (receipts[0],)
    # A true return to the original balances is a new observation after the correction.
    restored = replace(
        first, snapshot_id="snapshot_returned", fetched_at=later + timedelta(seconds=3)
    )
    assert repository.append_account(restored) == restored
    assert repository.latest_accounts() == (restored,)
    assert repository.get_account(original_id) == first
    assert (
        repository.append_account(replace(corrected, snapshot_id="snapshot_old_retry")) == corrected
    )
    queries: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def count_history_query(_connection, _cursor, statement, _parameters, _context, _many):
        queries.append(statement)

    assert repository.list_account_history(
        account_ref=first.account_ref,
        start=first.account_as_of,
        end=first.account_as_of,
    ) == (first, corrected, receipts[0], restored)
    assert 0 < len(queries) <= 2 and all(query.startswith("SELECT") for query in queries)
    queries.clear()
    selected = (restored, first, corrected, receipts[0])
    assert repository.get_accounts(tuple(item.snapshot_id for item in selected) + ("missing",)) == {
        item.snapshot_id: item for item in selected
    }
    assert len(queries) == 2 and all(query.startswith("SELECT") for query in queries)
    engine.dispose()


def test_latest_account_uses_aware_source_time_observation_time_and_arrival(tmp_path) -> None:
    from datetime import timezone

    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'times.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountSnapshotRepository(engine)
    first = _snapshot("snapshot_z")
    east = timezone(timedelta(hours=8))
    earlier = replace(
        first,
        snapshot_id="snapshot_previous",
        account_as_of=(first.account_as_of - timedelta(microseconds=1)).astimezone(east),
    )
    repository.append_account(earlier)
    repository.append_account(first)
    corrected = replace(first, snapshot_id="snapshot_a", cash=Decimal("123"))
    repository.append_account(corrected)
    assert repository.latest_accounts() == (corrected,)
    assert (
        repository.append_account(
            replace(
                first,
                snapshot_id="snapshot_delayed_replay",
                account_as_of=first.account_as_of.astimezone(east),
            )
        )
        == first
    )
    assert repository.latest_accounts() == (corrected,)
    engine.dispose()


def test_latest_accounts_preserves_provider_environment_and_account_identity(tmp_path) -> None:
    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'account-identities.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountSnapshotRepository(engine)
    identities = (
        (VendorId.SCHWAB, AccountEnvironment.REAL),
        (VendorId.MOOMOO, AccountEnvironment.REAL),
        (VendorId.SCHWAB, AccountEnvironment.MANUAL),
    )
    expected = []
    for index, (provider, environment) in enumerate(identities):
        newest = replace(
            _snapshot(f"snapshot_identity_{index}_newest"),
            provider=provider,
            environment=environment,
            account_as_of=FETCHED - timedelta(minutes=index + 1),
        )
        expected.append(repository.append_account(newest))
        # A later insert must not supersede a newer fact for the same identity.
        repository.append_account(
            replace(
                newest,
                snapshot_id=f"snapshot_identity_{index}_older",
                account_as_of=FETCHED - timedelta(days=1),
            )
        )
    first = repository.append_account(
        replace(_snapshot("snapshot_first_account"), account_ref="a_account")
    )
    last = repository.append_account(
        replace(_snapshot("snapshot_last_account"), account_ref="z_account")
    )

    assert repository.latest_accounts() == (first, *expected, last)
    engine.dispose()


def test_account_repository_reports_snapshot_id_conflict_safely(tmp_path) -> None:
    engine = create_engine_from_url(f"sqlite:///{tmp_path / 'account-conflict.db'}")
    Base.metadata.create_all(engine)
    repository = SqlAlchemyAccountSnapshotRepository(engine)
    first = replace(_snapshot("snapshot_same"), positions=())
    repository.append_account(first)

    with pytest.raises(PersistenceError) as exc_info:
        repository.append_account(
            replace(
                first,
                account_as_of=first.account_as_of - timedelta(minutes=1),
            )
        )

    error = exc_info.value
    assert error.message == "account snapshot id conflict"
    assert error.details == {
        "entity": "account_snapshot",
        "conflict_type": "snapshot_id",
    }
    assert error.retryable is True
    assert "account_hash" not in repr(error.details)
    engine.dispose()
