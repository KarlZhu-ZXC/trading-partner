from dataclasses import replace
from datetime import date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from test_fill_cycle_review import BUY, NOW, SELL, receipt, setup
from test_mcp_fill_cycle_review import conversation
from test_note_desk import revision

from application.services.activity_context import ActivityContext
from application.services.activity_review_service import ActivityReviewService
from domain.common.errors import DataContractError
from domain.portfolio.activity_review import product_reference
from domain.portfolio.enums import AccountTransactionKind as Kind
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from interfaces.agent.capability_gateway import create_agent_capability_gateway
from interfaces.mcp.server import create_capability_registry


def fill(base, minutes, ref, **extra):
    at = BUY.occurred_at + timedelta(minutes=minutes)
    return replace(base, provider_transaction_id=ref, occurred_at=at, **extra)


def review(rows):
    coordinator, engine = setup(rows, ())
    reader = ActivityReviewService(
        SqlAlchemyAccountTransactionRepository(engine), coordinator,
        SqlAlchemyAccountSnapshotRepository(engine), SimpleNamespace(now=lambda: NOW),
    )
    return reader, engine


def test_reentry_can_still_be_open_and_is_separate_from_order_splits_and_cash():
    reader, engine = review((
        BUY,
        fill(SELL, 390, "exit", quantity=BUY.quantity),
        fill(BUY, 460, "part1", provider_order_id="same"),
        fill(BUY, 462, "part2", provider_order_id="same"),
        fill(BUY, 463, "cash", instrument_id="etf:US:SGOV"),
        fill(BUY, 464, "other", account_ref="separate"),
    ))
    try:
        report = reader.read(days=7)
        assert report["current"]["fill_count"] == 6
        assert report["current"]["cash_fill_count"] == 1
        assert report["current"]["by_action"] == {"OPEN": 2, "CLOSE": 1, "REENTER": 1}
        reentry = next(a for a in report["actions"] if a["action"] == "REENTER")
        assert reentry["seconds_since_exit"] == 4200
        assert reentry["cycle_status"] == "OPEN"
        assert reentry["fill_count"] == 2
        assert report["verified_net_cycles"] == 0 and report["closed_cycles"] == 1
        assert report["questions"][0]["code"] == "REENTRY"
        assert "TRADE_WINDOW_UNVERIFIED" in report["warning_codes"]
    finally:
        engine.dispose()


def test_ambiguous_sequence_and_prior_opening_do_not_create_fictitious_decisions():
    reader, engine = review((
        BUY, fill(BUY, 1440, "first"), fill(BUY, 1440, "second"), SELL,
    ))
    try:
        report = reader.read(days=4)
        assert report["previous"]["fill_count"] == 1
        assert report["current"]["by_action"] == {"BUY": 2, "REDUCE": 1}
        assert report["current"]["ambiguous_count"] == 2
        empty = reader.read(days=1)
        assert not empty["actions"] and "TRADE_WINDOW_UNVERIFIED" in empty["warning_codes"]
    finally:
        engine.dispose()


def test_reference_labels_keep_source_identity_and_distinct_benchmarks():
    assert product_reference("equity:US:SOXS").product_type == "ETF"
    assert product_reference("option:US:SOXS") is None
    assert product_reference("etf:US:GDXU").product_type == "ETN"
    assert product_reference("etf:US:GDXU").benchmark != product_reference("etf:US:DUST").benchmark
    reader, engine = review((
        fill(BUY, 0, "one", instrument_id="etf:US:GDXU"),
        fill(BUY, 1, "two", instrument_id="etf:US:DUST"),
    ))
    try:
        assert reader.read()["questions"][0]["code"] == "OPPOSING_PRODUCTS"
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_discovered_review_is_read_only_and_cursor_delivers_remaining_rows():
    reader, engine = review((BUY, replace(SELL, quantity=BUY.quantity)))
    try:
        manager, container = conversation(None, SimpleNamespace(now=lambda: NOW))
        container.services.activity_review = reader
        gateway = create_agent_capability_gateway(create_capability_registry(container))
        assert any(d.operation == "activity_review" for d in gateway.search("最近操作", limit=3))
        exact = await manager.call_tool(
            "capability_discover", {"tool": "portfolio_get", "operation": "activity_review"}
        )
        assert exact["effect"] == "READ_DURABLE" and exact["call_tool"] == "capability_read"
        request = {"operation": "activity_review", "limit": 1}
        args = {"tool": "portfolio_get", "arguments": {"request": request}}
        first = await manager.call_tool("capability_read", args)
        assert first["ok"] and first["data"]["current"]["fill_count"] == 2
        request["cursor"] = first["data"]["next_cursor"]
        second = await manager.call_tool("capability_read", args)
        assert second["ok"] and second["data"]["actions"][0]["action"] == "OPEN"
        assert second["data"]["next_cursor"] is None
    finally:
        engine.dispose()


def test_pre_fill_context_excludes_newer_revisions_quotes_and_private_bodies():
    notes, links = MagicMock(), MagicMock()
    seed = revision()
    old = replace(
        seed, source_timestamp=BUY.occurred_at - timedelta(hours=2),
        observed_at=BUY.occurred_at - timedelta(hours=1),
        blocks=(replace(seed.blocks[0], body="合成私密内容，考虑减仓"),
                replace(seed.blocks[1], body="买入")),
    )
    after = replace(
        old, observed_at=BUY.occurred_at + timedelta(hours=1), version=2,
        blocks=(replace(seed.blocks[0], body="买入"),),
    )
    notes.activity_revisions.return_value = ((BUY.instrument_id, old), (BUY.instrument_id, after))
    links.list_for_activities.return_value = ()
    reader, engine = review((BUY,))
    reader.context = ActivityContext(notes, links, None, "Asia/Shanghai")
    try:
        result = reader.read()
        note = result["actions"][0]["prior_note"]
        assert note["version"] == 1 and note["owner_terms"] == ["REDUCE"]
        assert "合成私密内容" not in str(result)
        assert result["questions"][0]["code"] == "REVISIT_NOTE"
        assert not result["actions"][0]["annotations"]
        for phrase in (
            "计划卖出，但并没有卖出。", "今天卖出，后来没成交。", "昨天减仓失败。",
            "今天看了减仓信号。", "卖出条件达成了。", "卖出委托未成交。", "今天减仓了吗？",
        ):
            notes.activity_revisions.return_value = ((BUY.instrument_id, replace(
                old, blocks=(replace(seed.blocks[0], body=phrase),),
            )),)
            observed = reader.read()
            assert observed["actions"][0]["prior_note"]["owner_terms"] == []
            assert not observed["questions"] and phrase not in str(observed)
        notes.activity_revisions.return_value = ((BUY.instrument_id, old),)
        links.list_for_activities.side_effect = RuntimeError("private")
        assert not reader.read()["questions"]
        notes.activity_revisions.side_effect = RuntimeError("private")
        result = reader.read()
        assert "HISTORICAL_NOTES_UNAVAILABLE" in result["warning_codes"]
        assert result["current"]["fill_count"] == 1 and "private" not in str(result)
    finally:
        engine.dispose()


def test_summary_omits_exact_fill_keys_and_preserves_facts_on_source_failure(monkeypatch):
    reader, engine = review((BUY,))
    try:
        def fail(*args, **kwargs):
            raise RuntimeError("Synthetic source unavailable")

        monkeypatch.setattr(reader._ledger, "list_coverage", fail)
        result = reader.read()
        assert result["current"]["by_action"] == {"OPEN": 1}
        assert "RECEIPTS_UNAVAILABLE" in result["warning_codes"]
        monkeypatch.setattr(reader._coordinator, "activity_cycles", fail)
        digest = reader.summary(reader.read())
        assert "actions" not in digest and BUY.account_ref not in str(digest)
        assert BUY.provider_transaction_id not in str(digest)
        assert digest["recent_sequences"][0]["action"] == "BUY"
        assert "CYCLES_UNAVAILABLE" in digest["warning_codes"]
    finally:
        engine.dispose()


def test_activity_uses_one_receipt_read_for_both_opening_history_and_window(monkeypatch):
    opening = fill(BUY, -14400, "outside")
    reader, engine = review((opening, replace(SELL, quantity=BUY.quantity)))
    try:
        ledger = reader._ledger
        ledger.append_coverage((receipt("full", opening.occurred_at, NOW),))
        spy = Mock(wraps=ledger.list_coverage)
        monkeypatch.setattr(ledger, "list_coverage", spy)
        result = reader.read(days=4, detail=True)
        assert result["current"]["fill_count"] == 1
        assert result["verified_net_cycles"] == 1
        assert "TRADE_WINDOW_UNVERIFIED" not in result["warning_codes"]
        assert spy.call_count == 1
        spy.side_effect = RuntimeError("unavailable")
        result = reader.read(days=4)
        assert result["current"]["by_action"] == {"CLOSE": 1}
        assert result["verified_net_cycles"] == 0
        assert {"NET_RESULTS_PARTIAL", "RECEIPTS_UNAVAILABLE"} <= set(result["warning_codes"])
    finally:
        engine.dispose()


def test_activity_digest_does_not_inherit_new_private_detail_fields():
    reader, engine = review((BUY,))
    try:
        report = reader.read(detail=True)
        report["new_private_detail"] = BUY.account_ref
        report["actions"][0]["previous_reason"] = {
            "purpose": "HEDGE", "sentence": "private text", "label": "hedge"
        }
        digest = reader.summary(report)
        assert "new_private_detail" not in digest
        assert "private text" not in str(digest)
        assert digest["prior_reminders"][0]["previous_reason"]["purpose"] == "HEDGE"
    finally:
        engine.dispose()


@pytest.mark.parametrize(
    ("account", "instrument", "verified"),
    [(BUY.account_ref, None, 0), ("another", None, 1), (BUY.account_ref, "equity:US:ALT", 1)],
)
def test_cycle_checks_keep_unassigned_fees_within_account(account, instrument, verified):
    fee = replace(
        BUY, provider_transaction_id="fee", account_ref=account, instrument_id=instrument,
        kind=Kind.FEE, side=None, price=None, quantity=None, cash_amount=Decimal("-1"),
    )
    reader, engine = review((BUY, replace(SELL, quantity=BUY.quantity), fee))
    try:
        reader._ledger.append_coverage((receipt("full", BUY.occurred_at, NOW),))
        result = reader.read()
        assert result["verified_net_cycles"] == verified
        assert result["closed_cycles"] == 1
    finally:
        engine.dispose()


def test_signed_activity_totals_keep_the_full_recorded_decimal():
    amount = Decimal("0.12345678901234567890123456789")
    reader, engine = review((
        replace(SELL, quantity=amount, cash_amount=amount.copy_negate()),
    ))
    try:
        result = reader.read(detail=True)
        assert Decimal(result["by_operations"][0]["net_traded_quantity"]) == amount.copy_negate()
        assert Decimal(result["studies"]["funds"][0]["outflow"]) == amount
    finally:
        engine.dispose()


def test_new_york_fall_back_keeps_both_occurrences_and_validates_prior_window():
    first = datetime.fromisoformat("2026-11-01T01:30:00-04:00")
    second = datetime.fromisoformat("2026-11-01T01:30:00-05:00")
    reader, engine = review((
        replace(BUY, occurred_at=first),
        replace(BUY, occurred_at=second, provider_transaction_id="second"),
    ))
    try:
        data = reader.read(through=first.date(), days=1, detail=True)
        assert data["daily"]["today"]["fill_count"] == 2
        assert data["window_start"].endswith("-04:00")
        assert data["window_end"].endswith("-05:00")
        with pytest.raises(DataContractError):
            reader.read(through=date.min, days=1)
    finally:
        engine.dispose()


def test_large_console_window_preserves_navigation_with_a_small_first_response():
    import json

    from interfaces.console.activity_review_api import _response

    reader, engine = review(tuple(
        fill(BUY, i, f"buy-{i}", instrument_id=f"equity:US:TEST{i % 10}") for i in range(1000)
    ))
    container = SimpleNamespace(services=SimpleNamespace(activity_review=reader))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(container=container)))
    try:
        full = _response(request, 7, None, "review", None, 0, None).body
        page = _response(request, 7, None, "review", 12, 0, None).body
        report, first = json.loads(full), json.loads(page)
        assert first["active_count"] == 1000 and "navigation" not in first
        assert first["actions"] == report["actions"][:12] and first["studies"] == report["studies"]
        assert len(page) * 50 < len(full)
        later = _response(request, 7, None, "review", 12, 996, first["page_version"]).body
        assert json.loads(later)["actions"] == report["actions"][996:]
        assert len(later) < len(page)
    finally:
        engine.dispose()


def test_clock_advance_and_corrections_reuse_only_exact_activity_prefix(monkeypatch):
    from application.services.trade_cycle_calculator import _Cycle

    future = fill(SELL, 30, "exit", quantity=BUY.quantity)
    later = fill(BUY, 60, "reenter")
    reader, engine = review((BUY, future))
    recorded = []
    original = _Cycle.record_trade

    def count(cycle, event):
        recorded.append(event.provider_transaction_id)
        return original(cycle, event)

    monkeypatch.setattr(_Cycle, "record_trade", count)
    try:
        reader._clock.now = lambda: BUY.occurred_at + timedelta(minutes=10)
        first = reader.read()
        assert first["current"]["by_action"] == {"OPEN": 1}
        assert reader.read() == first and recorded == [BUY.provider_transaction_id]
        reader._clock.now = lambda: future.occurred_at
        assert reader.read()["closed_cycles"] == 1
        assert recorded == [BUY.provider_transaction_id, "exit"]
        reader._ledger.append_many((later,))
        reader._clock.now = lambda: later.occurred_at
        assert reader.read()["actions"][0]["action"] == "REENTER"
        assert recorded[-1] == "reenter" and len(recorded) == 3
        backfill = fill(BUY, 15, "earlier")
        reader._ledger.append_many((backfill,))
        changed = reader.read(detail=True)
        assert changed["actions"][0]["action"] == "ADD" and not changed["closed_cycles"]
        assert recorded[-4:] == [BUY.provider_transaction_id, "earlier", "exit", "reenter"]
        cold, other = review((BUY, future, later, backfill))
        try:
            cold._clock = reader._clock
            assert cold.read(detail=True) == changed
        finally:
            other.dispose()
        reader._clock.now = lambda: BUY.occurred_at + timedelta(minutes=10)
        assert reader.read() == first
    finally:
        engine.dispose()
