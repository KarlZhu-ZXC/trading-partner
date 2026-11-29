"""LIFO ownership, exact original costs and durable reviewed sleeve revisions."""

from contextlib import nullcontext
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal as D
from types import SimpleNamespace as NS

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from application.dto.position_sleeves import SleevePreviewInput, SleeveSaveInput, SleeveSourceInput
from application.services.journal_service import JournalService
from application.services.position_sleeve_service import PositionSleeveService
from conftest import FixedClock, SequentialIdGenerator
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.enums import AssetType, JournalEntryType, Market, VendorId
from domain.common.errors import DataContractError, IdempotencyConflict
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountEnvironment,
    AccountPositionSide,
)
from domain.portfolio.enums import (
    AccountTransactionKind as Kind,
)
from domain.portfolio.enums import (
    AccountTransactionSide as Side,
)
from domain.portfolio.models import (
    AccountActivityCoverageReceipt,
    AccountPosition,
    AccountSnapshot,
    AccountTransaction,
)
from domain.portfolio.sleeves import Sleeve, SleeveTransfer, project_sleeves
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.orm import InstrumentRow, JournalEntryRow
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.position_sleeve_api import router

START = datetime(2026, 11, 1, tzinfo=UTC)
NOW = START + timedelta(days=5)
ASSET = "equity:US:SYNTH"


def trade(identity, day, side, quantity, price, **changes):
    return AccountTransaction(
        **{
            "provider_transaction_id": identity,
            "account_ref": "synthetic-account",
            "provider": VendorId.SCHWAB,
            "instrument_id": ASSET,
            "kind": Kind.TRADE,
            "side": side,
            "quantity": D(quantity),
            "price": D(price),
            "fees": D(quantity),
            "currency": "USD",
            "occurred_at": START + timedelta(days=day),
        }
        | changes
    )


def activities():
    return (
        trade("older", 0, Side.BUY, "10", "100"),
        trade("newer", 1, Side.BUY, "10", "200"),
        trade("sale", 3, Side.SELL, "5", "250"),
    )


def transfer(quantity="8"):
    return SleeveTransfer(
        Sleeve.UNASSIGNED, Sleeve.TACTICAL, D(quantity), START + timedelta(days=2)
    )


def test_lifo_sell_and_internal_move_retain_original_costs_and_ownership():
    report = project_sleeves(
        activities(), (transfer(),), end=NOW, expected_quantity=D(15), basis_verified=True
    )
    rows = {row["sleeve"]: row for row in report["sleeves"]}
    assert report["policy"] == "recorded_lifo_sleeves_v1" and report["reconciled"]
    assert report["transfers"][0]["pieces"] == [
        {"lot_source_id": "newer", "quantity": D(8), "cost_basis": D(1608)},
    ]
    assert rows["TACTICAL"]["quantity"] == 3
    assert rows["TACTICAL"]["cost_basis"] == 603
    assert rows["TACTICAL"]["realized_pnl_after_fees"] == 240
    assert rows["UNASSIGNED"]["cost_basis"] == 1412
    assert sum(row["quantity"] for row in rows.values()) == 15
    assert report["sale_batches"] == [{
        "occurred_at": activities()[-1].occurred_at,
        "sale_source_ids": ["sale"],
        "pieces": [
            {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": D(5),
             "cost_basis": D(1005)},
        ],
        "realized_by_sleeve": [{"sleeve": "TACTICAL", "realized_pnl_before_fees": D(250),
                                "realized_pnl_after_fees": D(240)}],
    }]
    # A role transfer carries book cost, with no realized gain or sale.
    before_sale = project_sleeves(
        activities()[:2], (transfer(),), end=NOW, expected_quantity=D(20), basis_verified=True
    )
    assert sum(row["cost_basis"] for row in before_sale["sleeves"]) == 3020
    assert all(row["realized_pnl_after_fees"] == 0 for row in before_sale["sleeves"])


def test_unverified_opening_costs_and_missing_fees_stay_unknown():
    report = project_sleeves(activities(), (transfer(),), end=NOW, expected_quantity=D(15))
    assert report["reconciled"] and not report["basis_verified"]
    assert all(row["cost_basis"] is None for row in report["sleeves"])
    assert report["transfers"][0]["pieces"][0]["cost_basis"] is None
    assert report["sale_batches"][0]["pieces"][0]["cost_basis"] is None
    assert report["sale_batches"][0]["realized_by_sleeve"] == [{
        "sleeve": "TACTICAL", "realized_pnl_before_fees": None, "realized_pnl_after_fees": None,
    }]
    rows = (activities()[0], replace(activities()[1], fees=None), activities()[2])
    report = project_sleeves(
        rows, (transfer(),), end=NOW, expected_quantity=D(15), basis_verified=True
    )
    tactical = report["sleeves"][1]
    assert tactical["purchase_cost"] == 600 and tactical["cost_basis"] is None
    assert tactical["realized_pnl_before_fees"] == 250
    assert tactical["realized_pnl_after_fees"] is None
    assert report["sale_batches"][0]["realized_by_sleeve"] == [{
        "sleeve": "TACTICAL", "realized_pnl_before_fees": D(250), "realized_pnl_after_fees": None,
    }]


def test_same_instant_transfers_follow_sale_and_keep_partial_lot_costs():
    older, newer, sale = activities()
    sale = replace(sale, quantity=D(9), fees=D(18))
    # The sale consumes both pieces of the newer lot up to its quantity. The
    # later-in-input transfers then act on the remaining share of that lot.
    first_move = SleeveTransfer(Sleeve.UNASSIGNED, Sleeve.LONG_TERM, D(1), sale.occurred_at)
    second_move = SleeveTransfer(Sleeve.LONG_TERM, Sleeve.TACTICAL, D(1), sale.occurred_at)
    report = project_sleeves(
        (older, newer, sale), (transfer(), first_move, second_move),
        end=NOW, expected_quantity=D(11), basis_verified=True,
    )

    assert report["reconciled"] and report["basis_verified"]
    batch, = report["sale_batches"]
    assert batch["pieces"] == [
        {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": D(8), "cost_basis": D(1608)},
        {"lot_source_id": "newer", "sleeve": "UNASSIGNED", "quantity": D(1), "cost_basis": D(201)},
    ]
    assert [move["pieces"] for move in report["transfers"][1:]] == [
        [{"lot_source_id": "newer", "quantity": D(1), "cost_basis": D(201)}],
    ] * 2
    rows = {row["sleeve"]: row for row in report["sleeves"]}
    assert {
        role: (row["quantity"], row["cost_basis"], row["realized_pnl_after_fees"])
        for role, row in rows.items()
    } == {"LONG_TERM": (0, 0, 0), "TACTICAL": (1, 201, 376), "UNASSIGNED": (10, 1010, 47)}


def test_missing_lots_and_insufficient_role_shares_prevent_reconciled_saves():
    report = project_sleeves(
        activities()[2:], (), end=NOW, expected_quantity=D(15), basis_verified=True
    )
    assert not report["reconciled"] and not report["basis_verified"]
    assert "OPENING_LOTS_MISSING" in report["warning_codes"]
    with pytest.raises(DataContractError, match="insufficient"):
        project_sleeves(activities(), (transfer("21"),), end=NOW, expected_quantity=D(15))


@pytest.mark.parametrize(("kind", "instrument_id"), [
    (Kind.TRANSFER, ASSET), (Kind.TRANSFER, None), (Kind.OTHER, None),
])
def test_unresolved_activity_before_first_buy_prevents_a_reconciled_save(
    harness, kind, instrument_id,
):
    service, _, _, _, transactions, *_ = harness
    cash = replace(
        activities()[0], provider_transaction_id="cash-only", kind=Kind.OTHER,
        side=None, instrument_id=None, quantity=None, cash_amount=D(100),
        occurred_at=START - timedelta(seconds=2),
    )
    transactions.append_many((
        cash,
        replace(
            cash, provider_transaction_id="opening-activity", kind=kind,
            instrument_id=instrument_id, quantity=D(10), cash_amount=D(0),
            occurred_at=START - timedelta(seconds=1),
        ),
    ))
    prepared = preview(service)
    projection = prepared["projection"]
    assert projection["quantity"] == projection["expected_quantity"] == D(15)
    assert "UNSUPPORTED_POSITION_EVENT" in projection["warning_codes"]
    assert projection["first_unsupported_event"] == {
        "activity_id": "opening-activity",
        "kind": kind.value,
        "occurred_at": START - timedelta(seconds=1),
        "instrument_id": instrument_id,
        "quantity": D(10),
    }
    assert not projection["reconciled"]
    with pytest.raises(DataContractError, match="does not reconcile"):
        service.save(save_body(prepared))


def test_checkpoint_preserves_aggregate_basis_without_inventing_old_lot_order_or_gross_cost():
    checkpoint = PositionBasisCheckpoint(
        "synthetic-opening",
        VendorId.SCHWAB,
        "synthetic-account",
        ASSET,
        "USD",
        START,
        D(10),
        D(1010),
        "owner_statement",
        "Synthetic verified statement",
    )
    rows = (activities()[1], trade("sale", 3, Side.SELL, "15", "250"))
    report = project_sleeves(
        rows, (), end=NOW, expected_quantity=D(5), checkpoint=checkpoint, basis_verified=True
    )
    assert "OPENING_BASIS_IS_AGGREGATE_LOT" in report["warning_codes"]
    held = report["sleeves"][2]
    assert held["cost_basis"] == 505 and held["purchase_cost"] is None
    assert held["realized_pnl_before_fees"] is None
    assert held["realized_pnl_after_fees"] == 1220

    position_import = trade("position-import", 0, Side.BUY, "10", "101")
    unchanged = project_sleeves(
        (position_import, *rows), (), end=NOW, expected_quantity=D(5), basis_verified=True,
        checkpoint=replace(checkpoint, replaces_activity_id=rows[1].provider_transaction_id),
    )
    assert unchanged == report


@pytest.fixture
def harness(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    with Session(engine) as session, session.begin():
        session.add(
            InstrumentRow(
                instrument_id=ASSET,
                symbol="SYNTH",
                name="Synthetic equity",
                market="US",
                exchange="NASDAQ",
                currency="USD",
                timezone="America/New_York",
                asset_type="equity",
                is_active=1,
                listing_status="active",
                country="US",
                mic="XNAS",
                metadata_version=1,
                created_at=NOW.isoformat(),
                updated_at=NOW.isoformat(),
            )
        )
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    transactions = SqlAlchemyAccountTransactionRepository(engine)
    position = AccountPosition(
        ASSET,
        AccountPositionSide.LONG,
        D(15),
        D(15),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        "USD",
    )
    snapshot = AccountSnapshot(
        "synthetic-snapshot",
        "synthetic-account",
        VendorId.SCHWAB,
        AccountEnvironment.REAL,
        "USD",
        NOW,
        NOW,
        None,
        None,
        None,
        None,
        (position,),
        (),
        False,
        (),
    )
    snapshots.append_account(snapshot)
    transactions.append_many(
        (*activities(), trade("unrelated", 0, Side.BUY, "90", "1", account_ref="another-account"))
    )
    transactions.append_coverage(
        (
            AccountActivityCoverageReceipt(
                "synthetic-coverage",
                VendorId.SCHWAB,
                snapshot.account_ref,
                START,
                NOW,
                START,
                NOW,
                START,
                START + timedelta(days=3),
                3,
                3,
                0,
                0,
                None,
                None,
                "account_activity_v1",
                (Kind.TRADE, Kind.TRANSFER, Kind.CORPORATE_ACTION, Kind.OTHER),
                (),
                AccountActivityCoverageStatus.COMPLETE,
                (),
                NOW,
            ),
        )
    )
    instrument = NS(asset_type=AssetType.EQUITY, market=Market.US, currency="USD")

    def instruments():
        return nullcontext(NS(instruments=NS(get_by_id=lambda _: instrument)))

    journal = JournalService(factory, clock, ids, redactor)
    service = PositionSleeveService(
        snapshots, transactions, instruments, factory, journal, clock, redactor
    )
    yield service, journal, engine, clock, transactions, snapshots, snapshot
    engine.dispose()


def preview(service, **changes):
    selection = SleeveSourceInput(
        snapshot_id=changes.get("snapshot_id", "synthetic-snapshot"), instrument_id=ASSET,
    )
    return service.preview(
        SleevePreviewInput.model_validate(
            {
                **selection.model_dump(),
                "source_fingerprint": service.read(selection)["source"]["fingerprint"],
                "transfers": [
                    {
                        "from_sleeve": "UNASSIGNED",
                        "to_sleeve": "TACTICAL",
                        "quantity": "8",
                        "effective_at": (START + timedelta(days=2)).isoformat(),
                    }
                ],
                "opening_position_zero": True,
            }
            | changes
        )
    )


def save_body(prepared, number=1):
    return SleeveSaveInput.model_validate(
        {
            "preview_token": prepared["preview_token"],
            "slot_key": prepared["slot_key"],
            "request_id": f"console-sleeve-00000000-0000-4000-8000-{number:012d}",
            "confirmed": True,
            "authorization_note": "Reviewed exact synthetic LIFO ownership.",
        }
    )


def test_exact_receipt_recovers_after_expiry_and_versions_keep_prior_costs(harness):
    service, _, engine, clock, *_ = harness
    read = service.read(SleeveSourceInput(snapshot_id="synthetic-snapshot", instrument_id=ASSET))
    assert not read["source_projection"]["basis_verified"]
    first_preview = preview(service)
    assert first_preview["source"]["activity_count"] == 3
    first_body = save_body(first_preview).model_copy(
        update={"authorization_note": "Reviewed api_key=synthetic-sensitive-value."}
    )
    first = service.save(first_body)
    assert "synthetic-sensitive-value" not in first["document"]["authorization_note"]
    assert first["document"]["projection"]["sale_batches"][0]["pieces"] == [
        {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": "5", "cost_basis": "1005"},
    ]
    clock.advance(3600)
    assert service.save(first_body) == first
    with pytest.raises(IdempotencyConflict):
        service.save(first_body.model_copy(update={"authorization_note": "Changed reason"}))
    second_preview = preview(service, expected_version_id=first["version_id"], transfers=[])
    second = service.save(save_body(second_preview, 2))
    assert second["document"]["expected_version_id"] == first["version_id"]
    history = service.history(first["document"]["scope_hash"])
    assert len(history["items"]) == 2
    assert history["items"][1] == first
    cutoff = datetime.fromisoformat(first["created_at"])
    pinned = service.history(first["document"]["scope_hash"], as_of=cutoff)
    assert pinned["as_of"] == cutoff and pinned["items"] == [first]
    current = service.read(SleeveSourceInput(snapshot_id="synthetic-snapshot", instrument_id=ASSET))
    assert current["latest_version"] == second
    with Session(engine) as session:
        assert len(session.scalars(select(JournalEntryRow)).all()) == 2


def test_concurrent_predecessor_slot_and_source_changes_reject_stale_request(harness):
    service, _, _, _, transactions, *_ = harness
    a, b = preview(service), preview(service)
    first = service.save(save_body(a))
    with pytest.raises(DataContractError):
        service.save(save_body(b, 2))
    assert service.receipt(b["slot_key"], save_body(b, 2).request_id)["status"] == "CONFLICT"
    next_preview = preview(service, expected_version_id=first["version_id"])
    transactions.append_many((trade("late-saved", 4, Side.BUY, "1", "1"),))
    with pytest.raises(DataContractError, match="facts changed"):
        service.save(save_body(next_preview, 3))
    assert len(service.history(first["document"]["scope_hash"])["items"]) == 1


def test_later_snapshot_rolls_forward_saved_lifo_transfers(harness):
    service, _, _, clock, transactions, snapshots, snapshot = harness
    first = service.save(save_body(preview(service)))
    clock.advance(3 * 86400)
    transactions.append_many((
        trade("later-buy", 6, Side.BUY, "2", "225"),
        trade("later-sale", 7, Side.SELL, "3", "275"),
    ))
    prior_receipt, = transactions.list_coverage(account_refs=(snapshot.account_ref,), limit=None)
    transactions.append_coverage((replace(
        prior_receipt,
        receipt_id="synthetic-follow-on-coverage",
        requested_start=NOW,
        effective_start=NOW,
        requested_end=clock.now(),
        effective_end=clock.now(),
        earliest_event_at=START + timedelta(days=6),
        latest_event_at=START + timedelta(days=7),
        event_count=2,
        inserted_count=2,
        fetched_at=clock.now(),
    ),))
    later = replace(
        snapshot,
        snapshot_id="synthetic-roll-forward",
        account_as_of=clock.now(),
        fetched_at=clock.now(),
        positions=(replace(snapshot.positions[0], quantity=D(14)),),
    )
    snapshots.append_account(later)
    refreshed = service.read(SleeveSourceInput(snapshot_id=later.snapshot_id, instrument_id=ASSET))
    assert refreshed["latest_version"] == first
    next_preview = preview(
        service, snapshot_id=later.snapshot_id, expected_version_id=first["version_id"],
        transfers=first["document"]["transfers"],
    )
    projection = next_preview["projection"]
    assert projection["reconciled"] and projection["basis_verified"]
    assert projection["sale_batches"][-1]["pieces"] == [
        {"lot_source_id": "later-buy", "sleeve": "UNASSIGNED", "quantity": D(2),
         "cost_basis": D(452)},
        {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": D(1), "cost_basis": D(201)},
    ]
    roles = {row["sleeve"]: row for row in projection["sleeves"]}
    assert roles["TACTICAL"]["realized_pnl_after_fees"] == D(313)
    assert roles["UNASSIGNED"]["realized_pnl_after_fees"] == D(96)
    second = service.save(save_body(next_preview, 2))
    assert second["document"]["projection"]["sale_batches"][-1]["realized_by_sleeve"] == [
        {"sleeve": "UNASSIGNED", "realized_pnl_before_fees": "100",
         "realized_pnl_after_fees": "96"},
        {"sleeve": "TACTICAL", "realized_pnl_before_fees": "75", "realized_pnl_after_fees": "73"},
    ]
    assert second["document"]["expected_version_id"] == first["version_id"]
    assert service.history(first["document"]["scope_hash"])["items"] == [second, first]


@pytest.mark.asyncio
async def test_preview_requires_current_opening_evidence_after_a_backfill(harness):
    service, _, _, _, transactions, _, snapshot = harness
    saved = service.save(save_body(preview(service)))
    source = saved["document"]["source"]
    transactions.append_many((
        trade("backfilled-buy", -2, Side.BUY, "2", "90"),
        trade("backfilled-sale", -1, Side.SELL, "2", "95"),
    ))
    receipt, = transactions.list_coverage(account_refs=(snapshot.account_ref,), limit=None)
    transactions.append_coverage((replace(
        receipt, receipt_id="backfilled-window", requested_start=START - timedelta(days=2),
        effective_start=START - timedelta(days=2), earliest_event_at=START - timedelta(days=2),
        event_count=5, inserted_count=5,
    ),))
    app = FastAPI()
    app.state.container = NS(services=NS(position_sleeves=service))
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test",
    ) as client:
        path = "/api/portfolio/sleeves"
        selection = {"snapshot_id": snapshot.snapshot_id, "instrument_id": ASSET}
        draft = selection | {
            "opening_position_zero": True, "expected_version_id": saved["version_id"],
            "transfers": saved["document"]["transfers"],
        }
        assert (await client.post(path + "/preview", json=draft)).status_code == 409
        stale = await client.post(path + "/preview", json=draft | {
            "source_fingerprint": source["fingerprint"],
        })
        assert stale.status_code == 409
        fresh = (await client.post(path + "/read", json=selection)).json()["data"]["source"]
        assert fresh["source_start"] != source["source_start"] and fresh["coverage_complete"]
        prepared = await client.post(path + "/preview", json=draft | {
            "source_fingerprint": fresh["fingerprint"],
        })
        assert prepared.status_code == 200
        assert prepared.json()["data"]["projection"]["basis_verified"]
    assert service.history(source["scope_hash"])["items"] == [saved]


def test_saved_version_keeps_lot_evidence_when_sale_amounts_exceed_body_limit(harness, monkeypatch):
    service, *_ = harness
    prepared = preview(service)
    sale = prepared["projection"]["sale_batches"][0]
    # Inflate only the added detail to exercise the same limit as a long sale history.
    sale["realized_by_sleeve"][0]["realized_pnl_after_fees"] = D("1" * 4000)
    monkeypatch.setattr("application.services.position_sleeve_service.JOURNAL_BODY_MAX", 4000)
    saved = service.save(save_body(prepared))["document"]["projection"]["sale_batches"][0]
    assert saved["pieces"] == [
        {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": "5"},
    ]
    assert "realized_by_sleeve" not in saved
    assert "realized_by_sleeve" in sale


def test_generic_journal_cannot_forge_reserved_sleeve_records(harness):
    _, journal, engine, *_ = harness
    result = journal.append(
        subject_id=None,
        entry_type=JournalEntryType.NOTE,
        title="Forged",
        body_markdown="Synthetic",
        authored_by="user",
        confirmed_by="user",
        instrument_ids=(),
        topic_tags=("sleeve_ledger_v1",),
        related_entity_type=None,
        related_entity_id=None,
        supersedes_journal_id=None,
        idempotency_key="forged-sleeve",
    )
    assert not result.ok
    with Session(engine) as session:
        assert not session.scalars(select(JournalEntryRow)).all()


def test_closed_position_retains_saved_sleeve_book_in_context(harness):
    service, _, _, clock, transactions, snapshots, snapshot = harness
    earlier = NOW - timedelta(days=1)
    snapshots.append_account(replace(
        snapshot, snapshot_id="before-sleeve", positions=(),
        account_as_of=earlier, fetched_at=earlier,
    ))
    saved = service.save(save_body(preview(service)))
    clock.advance(86400)
    end = clock.now()
    transactions.append_many((trade("close", 5, Side.SELL, "15", "300"),))
    snapshots.append_account(
        replace(
            snapshot, snapshot_id="closed-snapshot", positions=(), account_as_of=end, fetched_at=end
        )
    )
    context = service.context()
    assert len(context["items"]) == 1 and context["items"][0]["quantity"] == 0
    assert service.context(earlier.date())["items"] == []
    historical = service.context(NOW.date())["items"]
    assert [item["snapshot_id"] for item in historical] == [snapshot.snapshot_id]
    read = service.read(SleeveSourceInput(snapshot_id="closed-snapshot", instrument_id=ASSET))
    assert read["latest_version"] == saved and read["source_projection"]["reconciled"]
    clock.advance(86400)
    snapshots.append_account(replace(
        snapshot, snapshot_id="short-snapshot", account_as_of=clock.now(), fetched_at=clock.now(),
        positions=(replace(snapshot.positions[0], side=AccountPositionSide.SHORT),),
    ))
    assert service.context()["items"] == []


@pytest.mark.asyncio
async def test_console_reads_and_confirmation_gated_save_use_exact_service(harness):
    service, _, _, _, transactions, *_ = harness
    app = FastAPI()
    app.state.container = NS(services=NS(position_sleeves=service))
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        read = await client.post(
            "/api/portfolio/sleeves/read",
            json={
                "snapshot_id": "synthetic-snapshot",
                "instrument_id": ASSET,
            },
        )
        assert read.status_code == 200 and read.headers["cache-control"] == "no-store"
        assert read.json()["data"]["source"]["quantity"] == "15"
        body = save_body(preview(service)).model_dump(mode="json")
        assert (
            await client.post("/api/portfolio/sleeves/versions", json=body | {"confirmed": False})
        ).status_code == 422
        saved = await client.post("/api/portfolio/sleeves/versions", json=body)
        assert saved.status_code == 200
        source = saved.json()["data"]["document"]["source"]
        exact = {key: source[key] for key in ("snapshot_id", "scope_hash", "fingerprint")}
        exact |= {"instrument_id": ASSET, "source_id": "newer", "role": "buy"}
        path = "/api/portfolio/sleeves/source-item"
        fill = await client.post(path, json=exact)
        assert fill.status_code == 200 and fill.headers["cache-control"] == "no-store"
        assert fill.json()["data"]["facts"]["price"] == "200"
        assert (await client.post(path, json=exact | {"source_id": "unrelated"})).status_code == 409
        transactions.append_many((trade("late-saved", 4, Side.BUY, "1", "1"),))
        assert (await client.post(path, json=exact)).status_code == 409
        receipt = await client.get(
            f"/api/portfolio/sleeves/receipts/{body['slot_key'][7:]}/{body['request_id']}"
        )
        assert receipt.json()["data"]["version"] == saved.json()["data"]
        service._checkpoints = (PositionBasisCheckpoint(
            "synthetic-checkpoint", VendorId.SCHWAB, "synthetic-account", ASSET, "USD",
            START, D(10), D(1010), "owner_statement", "Synthetic statement",
        ),)
        anchored = await client.post(
            "/api/portfolio/sleeves/read",
            json={"snapshot_id": "synthetic-snapshot", "instrument_id": ASSET},
        )
        checkpoint = await client.post(path, json=exact | {
            "fingerprint": anchored.json()["data"]["source"]["fingerprint"],
            "source_id": "synthetic-checkpoint", "role": "checkpoint",
        })
        assert checkpoint.json()["data"]["facts"]["total_cost_basis"] == "1010"


@pytest.mark.asyncio
async def test_historical_choices_and_exact_activity_coverage_gap(harness):
    service, _, _, clock, transactions, snapshots, snapshot = harness
    clock.advance(86400)
    later = replace(
        snapshot, snapshot_id="synthetic-later-snapshot",
        account_as_of=clock.now(), fetched_at=clock.now(),
    )
    snapshots.append_account(later)
    receipt, = transactions.list_coverage(account_refs=(snapshot.account_ref,), limit=None)
    transactions.append_coverage((replace(
        receipt, receipt_id="synthetic-partial-kinds", requested_end=clock.now(),
        effective_end=clock.now(), fetched_at=clock.now(),
        supported_kinds=(Kind.TRADE, Kind.TRANSFER, Kind.CORPORATE_ACTION),
    ),))
    app = FastAPI()
    app.state.container = NS(services=NS(position_sleeves=service))
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test",
    ) as client:
        base = "/api/portfolio/sleeves"
        choices = (await client.get(base + "/context", params={"through": NOW.date()})).json()
        assert choices["data"]["items"][0]["snapshot_id"] == snapshot.snapshot_id
        old = (await client.post(base + "/read", json={
            "snapshot_id": snapshot.snapshot_id, "instrument_id": ASSET,
        })).json()["data"]
        assert old["source"]["coverage_complete"] and old["first_coverage_gap"] is None
        current = (await client.post(base + "/read", json={
            "snapshot_id": later.snapshot_id, "instrument_id": ASSET,
        })).json()["data"]
        assert not current["source"]["coverage_complete"]
        assert {
            key: datetime.fromisoformat(value)
            for key, value in current["first_coverage_gap"].items()
        } == {"start": NOW, "end": later.account_as_of}
        assert current["source_projection"]["reconciled"]
        assert not current["source_projection"]["basis_verified"]
        prepared = preview(service, snapshot_id=later.snapshot_id)
        projection = prepared["projection"]
        assert projection["reconciled"] and not projection["basis_verified"]
        stored = service.save(save_body(prepared))["document"]["projection"]
        assert all(row["cost_basis"] is None for row in stored["sleeves"])
        assert all(row["realized_pnl_after_fees"] is None for row in stored["sleeves"])
        assert sum(D(row["quantity"]) for row in stored["sleeves"]) == D(15)


def test_tied_purchase_lots_only_block_when_a_partial_selection_is_required():
    buys = (
        trade("first", 0, Side.BUY, "10", "100"),
        trade("second", 0, Side.BUY, "10", "110"),
    )
    partial = project_sleeves(
        buys, (transfer("8"),), end=NOW, expected_quantity=D(20), basis_verified=True,
    )
    assert not partial["reconciled"] and not partial["basis_verified"]
    assert partial["fill_order_gap"]["purchase_at"] == START
    assert partial["open_lots"] == [] and partial["transfers"] == []
    assert all(row["quantity"] is None and row["cost_basis"] is None for row in partial["sleeves"])

    complete = project_sleeves(
        buys, (transfer("20"),), end=NOW, expected_quantity=D(20), basis_verified=True,
    )
    assert complete["reconciled"] and complete["basis_verified"]
    pieces = complete["transfers"][0]["pieces"]
    assert {piece["lot_source_id"]: piece["cost_basis"] for piece in pieces} == {
        "first": D("1010"), "second": D("1110"),
    }


def test_tied_sales_only_block_different_economics_across_sleeves():
    rows = (*activities(), trade("second-sale", 3, Side.SELL, "1", "260"))
    ambiguous = project_sleeves(
        rows, (transfer("3"),), end=NOW, expected_quantity=D(14), basis_verified=True,
    )
    assert not ambiguous["reconciled"]
    assert not ambiguous["sale_batches"]
    assert ambiguous["fill_order_gap"] == {
        "at": START + timedelta(days=3), "reason": "TIED_SALES_CROSS_SLEEVES",
    }
    same_sleeve = project_sleeves(
        rows, (transfer("8"),), end=NOW, expected_quantity=D(14), basis_verified=True,
    )
    assert same_sleeve["reconciled"]
    assert same_sleeve["sleeves"][1]["realized_pnl_after_fees"] == D("298")
    assert same_sleeve["sale_batches"] == [{
        "occurred_at": START + timedelta(days=3),
        "sale_source_ids": ["sale", "second-sale"],
        "pieces": [
            {"lot_source_id": "newer", "sleeve": "TACTICAL", "quantity": D(6),
             "cost_basis": D(1206)},
        ],
        "realized_by_sleeve": [{"sleeve": "TACTICAL", "realized_pnl_before_fees": D(310),
                                "realized_pnl_after_fees": D(298)}],
    }]

    same_rates = project_sleeves(
        (*rows[:-1], replace(rows[-1], price=D(250))), (transfer("3"),),
        end=NOW, expected_quantity=D(14), basis_verified=True,
    )
    assert same_rates["reconciled"]
    assert same_rates["sleeves"][1]["realized_pnl_after_fees"] == D("144")


def test_tied_fill_ambiguity_cannot_be_saved_as_owner_confirmed(harness):
    service, _, engine, _, ledger, snapshots, snapshot = harness
    ledger.append_many((trade("second-sale", 3, Side.SELL, "1", "260"),))
    adjusted = snapshots.append_account(replace(
        snapshot, snapshot_id="tied-sales-snapshot",
        positions=(replace(snapshot.positions[0], quantity=D(14), sellable_quantity=D(14)),),
    ))
    prepared = preview(service, snapshot_id=adjusted.snapshot_id, transfers=[{
        "from_sleeve": "UNASSIGNED", "to_sleeve": "TACTICAL", "quantity": "3",
        "effective_at": (START + timedelta(days=2)).isoformat(),
    }])
    assert prepared["projection"]["fill_order_gap"]["reason"] == "TIED_SALES_CROSS_SLEEVES"
    with pytest.raises(DataContractError, match="does not reconcile"):
        service.save(save_body(prepared))
    with Session(engine) as session:
        assert not session.scalars(select(JournalEntryRow)).all()
