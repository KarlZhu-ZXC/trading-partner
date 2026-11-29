"""Phase 4B Unlinked Activity and append-only annotation contracts."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine

from application.dto.activity_annotations import ActivityAnnotationAppendInput
from application.services.activity_annotation_service import (
    ActivityAnnotationService,
    unlinked_activity_source_key,
)
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import (
    ActivityAnnotationVersionConflict,
    IdempotencyConflict,
    InputValidationError,
    InvalidResearchLink,
)
from domain.common.ids import EntityIdPrefix
from domain.common.values import build_instrument_id
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    TradeCycleClassification,
)
from domain.portfolio.models import AccountTransaction
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.activity_annotation_repository import (
    SqlAlchemyActivityAnnotationRepository,
)
from infrastructure.persistence.metadata import Base


class _Clock:
    def __init__(self) -> None:
        self.value = datetime(2026, 8, 21, 10, tzinfo=UTC)

    def now(self) -> datetime:
        return self.value


class _Ids:
    def __init__(self) -> None:
        self.value = 0

    def new(self, prefix: EntityIdPrefix) -> str:
        self.value += 1
        return f"{prefix.value}_00000000-0000-7000-8000-{self.value:012d}"


def _transaction(transaction_id: str = "tx-1") -> AccountTransaction:
    return AccountTransaction(
        provider_transaction_id=transaction_id,
        account_ref="acct-1",
        provider=VendorId.BROKER,
        instrument_id=build_instrument_id(AssetType.EQUITY, Market.US, "AAPL"),
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("2"),
        price=Decimal("100"),
        fees=Decimal("1"),
        currency="USD",
        occurred_at=datetime(2026, 8, 20, 15, tzinfo=UTC),
    )


def _service(
    *,
    transactions: tuple[AccountTransaction, ...] = (_transaction(),),
    research_uow_factory: object | None = None,
    broker_orders: object | None = None,
) -> tuple[ActivityAnnotationService, _Clock, SqlAlchemyAccountTransactionRepository]:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    transaction_repository = SqlAlchemyAccountTransactionRepository(engine)
    transaction_repository.append_many(transactions)
    clock = _Clock()
    ids = _Ids()
    service = ActivityAnnotationService(
        transaction_repository,
        SqlAlchemyActivityAnnotationRepository(engine),
        research_uow_factory,  # type: ignore[arg-type]
        clock,
        ids,
        None,
        broker_orders,  # type: ignore[arg-type]
    )
    return service, clock, transaction_repository


def _input(**updates: object) -> ActivityAnnotationAppendInput:
    values: dict[str, object] = {
        "provider": VendorId.BROKER,
        "account_ref": "acct-1",
        "provider_transaction_id": "tx-1",
        "status": "UNPLANNED",
        "note": "External terminal activity.",
        "actor": "user",
        "authorization_note": "User explicitly classified the activity.",
        "idempotency_key": "annotation-1",
    }
    values.update(updates)
    return ActivityAnnotationAppendInput(**values)


def test_unlinked_projection_is_stable_and_never_materializes_review_items() -> None:
    service, _clock, _transactions = _service()

    first = service.list_unlinked()
    second = service.list_unlinked()

    assert first.activities[0].source_key == unlinked_activity_source_key(
        VendorId.BROKER, "acct-1", "tx-1"
    )
    assert first.activities[0].review_item is None
    assert second.activities[0].review_item is None


def test_unlinked_limits_only_unreviewed_trades_in_the_exact_requested_scope() -> None:
    first = _transaction("oldest")
    later = first.occurred_at + timedelta(hours=1)
    rows = (
        first,
        replace(_transaction("reviewed"), occurred_at=later),
        replace(
            first,
            provider_transaction_id="cash",
            kind=AccountTransactionKind.TRANSFER,
            side=None,
            quantity=None,
            price=None,
            cash_amount=Decimal(1),
            occurred_at=later,
        ),
        replace(_transaction("oldest"), account_ref="other-account", occurred_at=later),
        replace(_transaction("oldest"), provider=VendorId.SCHWAB, occurred_at=later),
    )
    service, _, _ = _service(transactions=rows)
    service.append_revision(_input(provider_transaction_id="reviewed"))
    result = service.list_unlinked(providers=(first.provider,), account_refs=("acct-1",), limit=1)
    assert [a.transaction.provider_transaction_id for a in result.activities] == ["oldest"]
    assert result.activities[0].transaction.account_ref == "acct-1"
    assert result.activities[0].transaction.provider is first.provider
    assert result.observed_complete and not result.has_more


def test_unplanned_and_cash_management_are_append_only_revisions() -> None:
    service, _clock, _transactions = _service()

    first = service.append_revision(_input(classification="ACTIVE_TRADE"))
    cash = service.append_revision(
        _input(
            status="CASH_MANAGEMENT",
            classification="CASH_MANAGEMENT",
            note="SGOV cash sweep.",
            idempotency_key="annotation-2",
            expected_version=first.version,
        )
    )

    assert (first.status, first.version) == ("UNPLANNED", 1)
    assert (cash.status, cash.version) == ("CASH_MANAGEMENT", 2)
    assert first.classification is TradeCycleClassification.ACTIVE_TRADE
    assert cash.classification is TradeCycleClassification.CASH_MANAGEMENT
    assert service.list_revisions(
        provider=VendorId.BROKER,
        account_ref="acct-1",
        provider_transaction_id="tx-1",
    )[-1] == cash


def test_exact_activity_reads_cross_batches_and_ignore_unrelated_annotation_volume(monkeypatch):
    linked = _transaction()
    other_account = replace(linked, account_ref="other-account")
    unrelated = tuple(_transaction(f"unrelated-{index}") for index in range(501))
    service, clock, transactions = _service(transactions=(linked, other_account, *unrelated))

    def no_provider_scan(**_filters):
        pytest.fail("Exact activity annotation looked up the provider's entire ledger")

    monkeypatch.setattr(transactions, "list", no_provider_scan)
    first = service.append_revision(_input(note="First revision"))
    newest = service.append_revision(
        _input(note="Latest revision", idempotency_key="second", expected_version=first.version)
    )
    clock.value += timedelta(days=1)
    for index, row in enumerate(unrelated):
        service.append_revision(_input(
            provider_transaction_id=row.provider_transaction_id, idempotency_key=f"noise-{index}",
        ))
    assert newest not in service.list_annotations(limit=500)
    keys = tuple(row.transaction_key for row in (*unrelated[:201], other_account, linked, linked))
    scoped = service.annotations_for_activities(keys)
    assert len(scoped) == 202
    assert [row for row in scoped if row.provider_transaction_id == "tx-1"] == [newest]


def test_activity_can_link_exact_matching_order_intent() -> None:
    broker_orders = SimpleNamespace(
        get=lambda _order_id: SimpleNamespace(
            account_ref="acct-1", instrument_id="equity:US:AAPL"
        )
    )
    service, _clock, _transactions = _service(broker_orders=broker_orders)

    value = service.append_revision(
        _input(order_intent_id="broker_order_1", classification="ACTIVE_TRADE")
    )

    assert value.order_intent_id == "broker_order_1"
    assert service.list_annotations()[0].order_intent_id == "broker_order_1"


def test_annotation_rejects_unknown_transaction_and_stale_or_conflicting_idempotency() -> None:
    service, _clock, _transactions = _service()

    with pytest.raises(InputValidationError):
        service.append_revision(_input(provider_transaction_id="missing"))
    first = service.append_revision(_input())
    with pytest.raises(ActivityAnnotationVersionConflict):
        service.append_revision(_input(idempotency_key="annotation-2", expected_version=0))
    with pytest.raises(IdempotencyConflict):
        service.append_revision(_input(note="different payload"))
    assert first.version == 1


def test_linked_decision_and_plan_must_share_subject() -> None:
    class _Decisions:
        def get(self, _decision_id: str) -> object:
            return SimpleNamespace(subject_id="case_a", primary_instrument_id="equity:US:AAPL",
                                   recorded_at=_transaction().occurred_at)

    class _Plans:
        def get_version(self, _plan_id: str, _version: int) -> object:
            return SimpleNamespace(
                plan_id=_plan_id, version=_version, subject_id="case_b",
                instrument_id="equity:US:AAPL", created_at=_transaction().occurred_at,
                reference_price_at=_transaction().occurred_at,
            )

    class _Uow:
        decisions = _Decisions()
        trade_plans = _Plans()

        def __enter__(self) -> _Uow:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    service, _clock, _transactions = _service(research_uow_factory=lambda: _Uow())
    with pytest.raises(InvalidResearchLink):
        service.append_revision(
            _input(
                status="LINKED_DECISION_PLAN",
                decision_id="decision_a",
                trade_plan_id="trade_plan_a",
                trade_plan_version=1,
                subject_id="case_a",
            )
        )


def test_limit_or_failed_read_does_not_queue_and_annotation_removes_projection() -> None:
    transactions = (_transaction("tx-1"), _transaction("tx-2"))
    service, _clock, transaction_repository = _service(transactions=transactions)
    page = service.list_unlinked(limit=1)
    assert page.has_more is True
    original_list = transaction_repository.list
    transaction_repository.list = lambda **_kwargs: (_ for _ in ()).throw(  # type: ignore[method-assign]
        RuntimeError("provider read failed")
    )
    with pytest.raises(RuntimeError):
        service.list_unlinked(limit=1)
    transaction_repository.list = original_list  # type: ignore[method-assign]
    assert page.activities[0].review_item is None

    first_id = page.activities[0].provider_transaction_id
    service.append_revision(_input(provider_transaction_id=first_id))
    remaining = service.list_unlinked(limit=10)
    assert all(item.provider_transaction_id != first_id for item in remaining.activities)


@pytest.mark.parametrize("target", ["decision", "plan"])
@pytest.mark.parametrize("instrument", ["equity:US:AAPL", "equity:US:MSFT", None])
def test_activity_links_require_exact_instrument(target: str, instrument: str | None) -> None:
    class Uow:
        decisions = SimpleNamespace(get=lambda _: SimpleNamespace(
            subject_id="case_a", primary_instrument_id=instrument,
            recorded_at=_transaction().occurred_at,
        ))
        subjects = SimpleNamespace(get=lambda _: SimpleNamespace(primary_instrument_id=instrument))
        trade_plans = SimpleNamespace(get_version=lambda plan_id, version: SimpleNamespace(
            plan_id=plan_id, version=version, reference_price_at=_transaction().occurred_at,
            subject_id="case_a", instrument_id=instrument, created_at=_transaction().occurred_at,
        ))

        def __enter__(self) -> Uow:
            return self

        def __exit__(self, *_: object) -> None:
            pass

    service, _, transactions = _service(research_uow_factory=Uow)
    request = _input(
        status="LINKED_DECISION_PLAN", subject_id="case_a", expected_version=0,
        **({"decision_id": "decision_a"} if target == "decision" else {
            "trade_plan_id": "plan_a", "trade_plan_version": 1,
        }),
    )
    if instrument == "equity:US:AAPL":
        first = service.append_revision(request)
        assert service.append_revision(request) == first
        assert first.version == 1
    else:
        with pytest.raises(InvalidResearchLink):
            service.append_revision(request)
        assert service.list_annotations() == ()
    saved = transactions.list(providers=None, start=None, end=None, limit=10)
    assert saved[0].quantity == Decimal("2")


@pytest.mark.parametrize("late_source", ["decision", "plan", "reference_price", "activity"])
def test_research_link_requires_sources_visible_at_its_recording_time(late_source):
    now = _Clock().now()
    late = now + timedelta(microseconds=1)
    instrument = "equity:US:AAPL"

    class Uow:
        decisions = SimpleNamespace(get=lambda _: SimpleNamespace(
            subject_id="case_a", primary_instrument_id=instrument,
            recorded_at=late if late_source == "decision" else now,
        ))
        trade_plans = SimpleNamespace(get_version=lambda plan_id, version: SimpleNamespace(
            plan_id=plan_id, version=version,
            subject_id="case_a", instrument_id=instrument,
            created_at=late if late_source == "plan" else now,
            reference_price_at=late if late_source == "reference_price" else now,
        ))

        def __enter__(self) -> Uow:
            return self

        def __exit__(self, *_: object) -> None:
            pass

    fill = replace(_transaction(), occurred_at=late if late_source == "activity" else now)
    service, clock, _ = _service(transactions=(fill,), research_uow_factory=Uow)
    request = _input(status="LINKED_DECISION_PLAN", decision_id="decision_a",
                     trade_plan_id="plan_a", trade_plan_version=1, expected_version=0)
    with pytest.raises(InvalidResearchLink):
        service.append_revision(request)
    assert service.list_annotations() == ()
    clock.value = late
    assert service.append_revision(request).created_at == late
