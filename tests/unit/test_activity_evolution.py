import json
from collections import Counter
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event
from test_activity_review import BUY, NOW, SELL, fill, review
from test_fill_cycle_review import anchor

from application.dto.activity_reason import ActivityReasonInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_context import action_language
from application.services.activity_reason_service import ActivityReasonService
from application.services.activity_review_service import ActivityReviewService
from application.services.journal_service import JournalService
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor


def reason_reader(rows, url):
    engine = create_engine(url)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    ledger.append_many(rows)
    clock = SimpleNamespace(now=lambda: NOW)
    ids, redactor = Uuid7IdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    reader = ActivityReviewService(
        ledger,
        AccountTransactionCoordinator({}, ledger, snapshots, clock, ids, redactor),
        snapshots,
        clock,
        reasons=ActivityReasonService(
            ledger, factory, JournalService(factory, clock, ids, redactor), clock
        ),
    )
    return reader, engine


def reason(row, purpose, **extra):
    return ActivityReasonInput.model_validate(
        dict(
            anchor=anchor().model_copy(
                update={"provider_transaction_id": row["provider_transaction_id"]}
            ),
            request_id=f"activity-{uuid4()}",
            purpose=purpose,
            fingerprint=row["fingerprint"],
            expected_version_id=(row.get("reason") or {}).get("version_id"),
            confirmed_by="user",
            confirmation="save_activity_reason",
            authorization_note="Confirm this reason for the selected saved fill.",
            **extra,
        )
    )


def test_recall_freezes_each_fill_and_distinguishes_exit_from_same_side(migrated_sqlite_url):
    reader, engine = reason_reader(
        (
            BUY,
            fill(SELL, 20, "exit", quantity=BUY.quantity),
            fill(BUY, 1500, "again"),
            fill(BUY, 1510, "more"),
        ),
        migrated_sqlite_url,
    )
    try:

        def at(minutes):
            reader._clock.now = lambda: BUY.occurred_at + timedelta(minutes=minutes)
            return reader.read()["actions"]

        receipt = reader.reasons.save(reason(at(10)[0], "LONG_TERM"))
        reader.reasons.save(reason(at(25)[0], "CHANGED_VIEW"))
        reader.reasons.save(reason(at(1501)[0], "RETRY"))
        reader.reasons.save(reason(at(1520)[-1], "HEDGE"))
        more, again, *_ = at(1530)
        assert again["action"] == "REENTER" and not again["same_market_day_reentry"]
        assert again["previous_reason"]["version_id"] == receipt["version_id"]
        assert again["previous_reason"]["revised"] and not again["previous_reason"]["reminder"]
        assert again["prior_actions"][-1]["reason_at_fill"]["purpose"] == "CHANGED_VIEW"
        assert more["previous_reason"]["purpose"] == "RETRY"
        assert len(more["prior_actions"]) == 1
    finally:
        engine.dispose()


@pytest.mark.parametrize(
    ("text", "expected"),
    json.loads(
        (Path(__file__).resolve().parents[2] / "evals/activity-language.v1.json").read_text()
    ),
)
def test_sentence_cues_never_establish_motive(text, expected):
    actual = Counter(f"{term}:{mode}" for term, mode in action_language(text))
    assert actual == Counter(expected.split())


def test_newest_questions_have_exact_targets_and_statistics_separate_order_splits():
    rows = []
    for i in range(5):
        for n, base in enumerate((BUY, SELL, BUY)):
            rows.append(
                fill(
                    base,
                    i * 10 + n,
                    f"{i}-{n}",
                    quantity=BUY.quantity,
                    instrument_id=f"equity:US:DEMO{i}",
                )
            )
    rows.extend(fill(BUY, n, f"part{n}", provider_order_id="single") for n in range(12))
    reader, engine = review(tuple(rows))
    try:
        data = reader.read()
        assert [item["scope"][-1] for item in data["questions"]] == ["4", "3", "2"]
        assert data["top_instruments_by_fills"][0]["fills"] == 12
        assert data["by_operations"][0]["operations"] == 3
        assert Decimal(data["by_operations"][0]["gross"]) == 640
        assert data["by_operations"][0]["net_traded_quantity"] == "2"
        dates = data["actions"][0]["dates"]
        assert dates["new_york"][:10] == dates["market_date"] != dates["beijing"][:10]
        assert "review_key" not in str(reader.summary(data))
    finally:
        engine.dispose()


def test_daily_and_adjacent_snapshots_never_invent_zeros_or_future_visibility():
    from dataclasses import replace

    from portfolio_budget_fixtures import holding, snapshot

    reader, engine = review((BUY,))
    try:
        reader._clock.now = lambda: BUY.occurred_at + timedelta(hours=2)
        position = replace(holding(), instrument_id=BUY.instrument_id)

        def sample(minutes, positions, **kwargs):
            at = BUY.occurred_at + timedelta(minutes=minutes)
            return snapshot(
                snapshot_id="synthetic" + str(minutes),
                account_ref=BUY.account_ref,
                provider=BUY.provider,
                positions=positions,
                account_as_of=at,
                fetched_at=at,
                **kwargs,
            )

        reader._snapshots.append_account(sample(-2, ()))
        reader._snapshots.append_account(sample(1, (position,)))
        data = reader.read(days=1, detail=True)
        assert data["daily"]["unanswered"] == 1
        check = data["actions"][0]["comparison"]
        assert check["before"]["quantity"] == "0"
        portfolio = data["actions"][0]["portfolio_change"]
        assert Decimal(portfolio["before"]["gross_pct"]) == 0
        assert Decimal(portfolio["after"]["gross_pct"]) == 10
        assert Decimal(portfolio["after"]["weight_pct"]) == 10
        assert Decimal(check["after"]["weight_pct"]) == 10
        reader._snapshots.append_account(sample(-1, (), degraded=True))
        assert reader.read(detail=True)["actions"][0]["comparison"]["before"]["quantity"] is None
        assert "portfolio_change" not in reader.read(detail=True)["actions"][0]
        assert "comparison" not in reader.read()["actions"][0]
    finally:
        engine.dispose()


def test_portfolio_snapshots_separate_signed_holdings_and_unknown_valuations(monkeypatch):
    from unittest.mock import Mock

    from application.services import activity_snapshots

    combine = Mock(wraps=activity_snapshots._portfolio)
    monkeypatch.setattr(activity_snapshots, "_portfolio", combine)
    from dataclasses import replace

    from portfolio_budget_fixtures import holding, snapshot

    from domain.portfolio.enums import AccountPositionSide

    reader, engine = review((BUY, fill(BUY, 1, "again")))
    try:
        def save(account, minutes, *positions):
            at = BUY.occurred_at + timedelta(minutes=minutes)
            reader._snapshots.append_account(snapshot(
                snapshot_id=f"saved-{account}-{minutes}", account_ref=account,
                provider=BUY.provider, account_as_of=at, fetched_at=at, positions=positions,
            ))

        short = replace(
            holding(), instrument_id=BUY.instrument_id, side=AccountPositionSide.SHORT,
            market_value=Decimal("-1000"),
        )
        other = replace(holding(), instrument_id=BUY.instrument_id)
        for minute in (-10, 10):
            save(BUY.account_ref, minute, short)
            save("second", minute, other)
        result = reader.read(detail=True)
        assert combine.call_count == 2
        for row in result["actions"]:
            own = row["comparison"]["after"]
            assert Decimal(own["quantity"]) == -10 and Decimal(own["weight_pct"]) == -10
            combined = row["portfolio_change"]["after"]
            assert Decimal(combined["weight_pct"]) == Decimal(combined["gross_pct"]) == 10
            assert Decimal(combined["net_pct"]) == 0
        save("second", 5, replace(other, market_value=None))
        for row in reader.read(detail=True)["actions"]:
            assert "portfolio_change" not in row
            assert row["comparison"]["after"]["quantity"] == "-10"
    finally:
        engine.dispose()


def test_optional_reason_metadata_private_prose_and_exact_retry(migrated_sqlite_url):
    from domain.common.errors import DataContractError

    reader, engine = reason_reader((BUY,), migrated_sqlite_url)
    try:
        row = reader.read()["actions"][0]
        request = reason(
            row,
            "LONG_TERM",
            sentence="synthetic sentence",
            process="SOUND",
            role="CORE",
            lesson="ADOPTED",
            applicability="ACCOUNT",
            view_change="FORMED",
            adherence="FOLLOWED",
            valid_through="2026-12-31",
        )
        saved = reader.reasons.save(request)
        assert reader.reasons.save(request) == saved
        with pytest.raises(DataContractError):
            reader.reasons.save(request.model_copy(update={"sentence": "different"}))
        assert saved["role"] == "CORE" and saved["process"] == "SOUND"
        assert reader.reasons.detail(saved["version_id"])["sentence"] == "synthetic sentence"
        statements = []
        event.listen(
            engine, "before_cursor_execute",
            lambda conn, cursor, sql, params, ctx, many: statements.append(sql.lower()),
        )
        report = reader.read(detail=True)
        assert "synthetic sentence" not in str(report)
        assert report["actions"][0]["reason"]["version_id"] == saved["version_id"]
        journal_reads = [sql for sql in statements if "journal_entries" in sql]
        assert journal_reads and all("body_markdown" not in sql for sql in journal_reads)
    finally:
        engine.dispose()


def test_repeated_active_experiences_expire_withdraw_and_retain_their_history(migrated_sqlite_url):
    rows = (BUY, fill(BUY, 5, "a"), fill(BUY, 20, "b"), fill(BUY, 40, "c"))
    reader, engine = reason_reader(rows, migrated_sqlite_url)
    try:

        def at(minutes):
            reader._clock.now = lambda: BUY.occurred_at + timedelta(minutes=minutes)
            return reader.read(detail=True)

        for minute in (10, 30):
            row = at(minute)["actions"][0]
            reader.reasons.save(
                reason(
                    row,
                    "TACTICAL",
                    sentence="Synthetic tactic",
                    lesson="ADOPTED",
                    applicability="ACCOUNT",
                    valid_through="2026-11-02",
                )
            )
        result = at(60)
        assert result["playbook_candidates"][0]["count"] == 2
        assert len(result["actions"][0]["similar"]) == 2
        assert not at(1500)["playbook_candidates"]
        assert not at(1500)["actions"][0]["similar"]
        reader.reasons.save(reason(at(1501)["actions"][1], "WITHDRAWN"))
        after = at(1502)
        assert len(after["actions"][1]["feedback_history"]) == 2
        assert not after["playbook_candidates"]
    finally:
        engine.dispose()


def test_cohorts_do_not_merge_replaced_accounts_with_the_same_currency():
    prior = fill(BUY, -7 * 1440, "prior", account_ref="prior_only")
    reader, engine = review((BUY, prior))
    try:
        data = reader.read(detail=True)
        stats = data["studies"]
        assert stats["current"]["accounts"] == stats["previous"]["accounts"] == 1
        new, old = stats["cohorts"]
        assert new["previous"] is None and old["current"] is None
        assert old["account_ref"] == "prior_only" and not old["sample_keys"]
        assert new["sample_keys"] == [data["actions"][0]["review_key"]]
        assert new["current"]["process"] == {"UNKNOWN": 1}
    finally:
        engine.dispose()


def test_reentry_cohorts_path_process_cash_and_multiple_accounts():
    from test_fill_cycle_review import receipt

    from domain.portfolio.activity_review import product_reference

    reader, engine = review(
        (
            BUY,
            fill(BUY, 10, "up", price=Decimal("110")),
            fill(BUY, 20, "down", price=Decimal("90")),
            fill(SELL, 30, "trim"),
            fill(SELL, 35, "out"),
            fill(BUY, 45, "again"),
            fill(SELL, 65, "done", quantity=BUY.quantity),
            fill(BUY, 70, "cash", instrument_id="etf:US:SGOV", cash_amount=Decimal("-211")),
            fill(BUY, 80, "alternate", account_ref="other"),
        )
    )
    try:
        reader._ledger.append_coverage((receipt("all", BUY.occurred_at, NOW),))
        data = reader.read(detail=True)
        stats = data["studies"]
        assert stats["paths"]["ADD_UP"] == stats["paths"]["ADD_DOWN"] == 1
        assert stats["paths"]["STAGED_EXIT"] == 1
        assert stats["reentries"] == [dict(gap="UNDER_1H", result="WIN", reason="UNKNOWN", count=1)]
        assert stats["accounts"][0]["accounts"] == 2
        assert sum(item["count"] for item in stats["cycle_process"]) == 2
        assert {r["adherence"] for r in stats["cycle_process"]} == {"UNKNOWN"}

        def rate(ops, rows, *_):
            for op, row in zip(ops, rows, strict=True):
                adherence = "DEVIATED" if op.action == "ADD" else "FOLLOWED"
                row["reason"] = {
                    "purpose": "TACTICAL", "process": "SOUND", "adherence": adherence,
                }

        reader.context = SimpleNamespace(enrich=rate, judgments=lambda *_: [])
        joint = reader.read(detail=True)["studies"]["cycle_process"]
        assert sum(row["count"] for row in joint) == 2
        assert {(row["rating"], row["adherence"]) for row in joint} == {
            ("SOUND", "VARIED"),
            ("SOUND", "FOLLOWED"),
        }
        assert stats["weeks"][0]["trend"]["groups"] == 8
        assert stats["months"][0]["by_action"]["REENTER"] == 1
        assert stats["funds"][1]["outflow"] == "211"
        assert stats["funds"][0]["missing"] == 8
        assert product_reference("etf:US:UPRO").daily_multiple == 3
        assert product_reference("etf:US:SPXU").source_url.endswith("/spxu")
        assert "studies" not in reader.summary(data)
    finally:
        engine.dispose()


def test_repeated_pages_check_generation_and_do_not_rebuild_history(monkeypatch):
    from domain.common.errors import DataContractError
    from interfaces.shared.activity_page import ActivityPages

    reader, engine = review((BUY, fill(BUY, 1, "other")))
    pages = ActivityPages()
    try:
        reads = []
        original = reader.read

        def track(**kwargs):
            reads.append(1)
            return original(**kwargs)

        monkeypatch.setattr(reader, "read", track)

        def fetch(cursor=None):
            return pages.read(reader, through=None, days=7, cursor=cursor, limit=1)

        first = fetch()
        pages.read(reader, through=None, days=30, cursor=None, limit=1)
        second = fetch(first["next_cursor"])
        assert len(reads) == 2 and second["actions"][0]["action"] == "OPEN"
        reader._ledger.append_many((fill(BUY, 2, "inserted"),))
        with pytest.raises(DataContractError):
            fetch(first["next_cursor"])
        assert len(reads) == 3
        assert fetch()["actions"][0]["provider_transaction_id"] == "inserted"
    finally:
        engine.dispose()


def test_visible_note_index_excludes_future_source_and_parses_once(monkeypatch):
    from dataclasses import replace
    from unittest.mock import MagicMock

    from test_note_desk import revision

    from application.services.activity_context import ActivityContext

    reader, engine = review(tuple(fill(BUY, m, str(m)) for m in range(100)))
    notes, links = MagicMock(), MagicMock()
    seed = revision()
    early = replace(seed, observed_at=BUY.occurred_at, source_timestamp=BUY.occurred_at)
    future = replace(
        seed,
        version=2,
        note_revision_id="future",
        observed_at=BUY.occurred_at,
        source_timestamp=NOW,
    )
    notes.activity_revisions.return_value = (
        (BUY.instrument_id, future), (BUY.instrument_id, early),
    )
    links.list_for_activities.return_value = ()
    reader.context = ActivityContext(notes, links, None, "Asia/Shanghai")
    cue = MagicMock(wraps=reader.context._cue)
    monkeypatch.setattr(reader.context, "_cue", cue)
    try:
        actions = reader.read()["actions"]
        assert len(actions) == 100 and all(row["prior_note"]["version"] == 1 for row in actions)
        assert cue.call_count == 1
        notes.activity_revisions.assert_called_once_with((BUY.instrument_id,), observed_through=NOW)
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_console_feedback_version_has_a_private_exact_read_and_historical_window(
    migrated_sqlite_url,
):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from interfaces.console.activity_review_api import router

    reader, engine = reason_reader((BUY,), migrated_sqlite_url)
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(activity_review=reader))
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            first = await client.get("/api/activity-review")
            assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
            row = first.json()["actions"][0]
            why = reason(row, "TACTICAL", role="TACTICAL", sentence="synthetic only")
            saved = await client.post(
                "/api/activity-review/reasons", json=why.model_dump(mode="json")
            )
            assert saved.status_code == 200
            assert "synthetic only" not in (await client.get("/api/activity-review")).text
            from application.services.activity_reason_service import _digest

            digest = _digest(
                why.request_id, why.fingerprint, why.purpose, why.expected_version_id, why.details()
            )
            receipt = await client.get("/api/activity-review/receipts/" + digest)
            assert receipt.status_code == 200 and receipt.headers["cache-control"] == "no-store"
            assert receipt.json()["version_id"] == saved.json()["version_id"]
            assert receipt.json()["digest"] == digest and "synthetic only" not in receipt.text
            for missing in ("a" * 64, "invalid"):
                not_found = await client.get("/api/activity-review/receipts/" + missing)
                assert not_found.status_code == 404
            path = "/api/activity-review/reasons/" + saved.json()["version_id"]
            detail = await client.get(path)
            assert detail.headers["cache-control"] == "no-store"
            assert detail.json()["sentence"] == "synthetic only"
            historical = (await client.get("/api/activity-review?through=2026-11-02")).json()
            assert "fingerprint" not in historical["actions"][0]
            assert historical["actions"][0]["reason"] is None
            assert (await client.get("/api/activity-review?through=2026-11-09")).status_code == 422
    finally:
        engine.dispose()


def test_postdated_examples_cannot_push_visible_history_out_of_the_shortlist(migrated_sqlite_url):
    rows = (BUY, *(fill(BUY, i * 3, f"add-{i}") for i in range(1, 6)))
    reader, engine = reason_reader(rows, migrated_sqlite_url)
    try:
        reader._clock.now = lambda: BUY.occurred_at + timedelta(minutes=4)
        prior = reader.reasons.save(reason(reader.read()["actions"][0], "NEW_SIGNAL"))
        reader._clock.now = lambda: NOW
        for row in reader.read()["actions"][1:4]:
            reader.reasons.save(reason(row, "HEDGE"))
        latest = reader.read(detail=True)["actions"][0]
        assert [item["version_id"] for item in latest["similar"]] == [prior["version_id"]]
    finally:
        engine.dispose()


def test_judgment_compare_only_resolves_explicit_visible_predecessors():
    from unittest.mock import MagicMock

    from test_decision_replay import EXTRA_EVIDENCE_ID, OTHER_SUBJECT_ID, _decision

    from application.services.activity_context import ActivityContext

    prior = _decision(primary_instrument_id=BUY.instrument_id)
    stamp = prior.recorded_at + timedelta(days=2)
    current = _decision(
        decision_id=prior.decision_id[:-1] + "2", primary_instrument_id=BUY.instrument_id,
        rationale="never expose me", recorded_at=stamp, decided_at=stamp,
        evidence_ids=(EXTRA_EVIDENCE_ID,), supersedes_decision_id=prior.decision_id,
    )
    factory = MagicMock()
    source = factory.return_value.__enter__.return_value.decisions
    context = ActivityContext(MagicMock(), MagicMock(), None, "Asia/Shanghai", factory)
    source.list_for_behavior.return_value = (prior, current)
    entry, = context.judgments((BUY.instrument_id,), stamp, stamp)
    assert entry["change"]["rationale_changed"] and "never expose me" not in str(entry)
    assert entry["change"]["evidence_added"] == entry["change"]["evidence_removed"] == 1
    for invalid in (
        _decision(subject_id=OTHER_SUBJECT_ID, primary_instrument_id=BUY.instrument_id),
        _decision(
            recorded_at=stamp + timedelta(microseconds=1), primary_instrument_id=BUY.instrument_id,
        ),
    ):
        source.list_for_behavior.return_value = (invalid, current)
        entry, = context.judgments((BUY.instrument_id,), stamp, stamp)
        assert entry["change"] is None


@pytest.mark.asyncio
async def test_console_activity_pages_pin_scope_and_reject_changed_history(migrated_sqlite_url):
    from unittest.mock import Mock

    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from interfaces.console.activity_review_api import router

    rows = (BUY, fill(BUY, 5, "extra"), fill(BUY, 6, "cash", instrument_id="etf:US:SGOV"))
    reader, engine = reason_reader(rows, migrated_sqlite_url)
    reader.read = Mock(wraps=reader.read)
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(activity_review=reader))
    base = "/api/activity-review?"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            first = await client.get(base + "page_size=1")
            assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
            data = first.json()
            first_row, = data["actions"]
            assert data["cash_count"] == 1 and data["active_count"] == 2
            assert "navigation" not in data
            assert "playbook_candidates" not in data and "judgments" not in data
            link = base + "page_version=" + data["page_version"] + "&"
            later = link + "page_size=1&offset=1"
            second = (await client.get(later)).json()
            row, = second["actions"]
            lookup = "/api/activity-review/position/" + row["review_key"]
            position = lookup + "?page_version=" + data["page_version"]
            assert (await client.get(position)).json()["index"] == 1
            assert (await client.get(lookup)).status_code == 422
            assert "studies" not in second
            cash, = (await client.get(link + "view=cash")).json()["actions"]
            assert cash["cash_management"]
            timeline = (await client.get(link + "view=timeline")).json()
            assert [a["review_key"] for a in timeline["actions"]] == [
                first_row["review_key"], row["review_key"],
            ]
            assert "first_fill" not in str(timeline)
            assert reader.read.call_count == 1
            assert (await client.get(later + "&days=8")).status_code == 409
            assert (await client.get(base + "page_size=1&offset=1")).status_code == 422
            assert (await client.get(base + "page_size=51")).status_code == 422
            assert (await client.get(link + "page_size=1&offset=2")).status_code == 409
            candidates = (await client.get(base + "view=candidates")).json()
            assert candidates == {"playbook_candidates": []}
            why = reason(row, "TACTICAL", role="TACTICAL", sentence="synthetic only")
            saved = await client.post(
                "/api/activity-review/reasons", json=why.model_dump(mode="json"),
            )
            assert saved.status_code == 200
            assert (await client.get(later)).status_code == 409
            assert (await client.get(position)).status_code == 409
            updated = (await client.get(base + "page_size=1")).json()
            assert updated["page_version"] != data["page_version"]
    finally:
        engine.dispose()


def test_plan_disagreement_does_not_claim_an_unverified_deviation():
    reader, engine = review((BUY, fill(BUY, 4, "part2"), fill(BUY, 9, "part3")))

    def add_context(ops, actions, hints, warnings, through):
        for i, row in enumerate(actions):
            row["reason"] = {"adherence": "FOLLOWED", "purpose": "TACTICAL"}
            if i != 2:
                row["plan_links"] = dict(linked=0, unplanned=int(i == 0), versions=0, late=0)

    reader.context = SimpleNamespace(enrich=add_context, judgments=lambda *_: [])
    try:
        report = reader.read(detail=True)
        assert report["studies"]["review_plan_count"] == 1
        assert report["studies"]["review_plan_keys"] == [report["actions"][0]["review_key"]]
        assert not any(r.get("check_plan_links") for r in report["actions"][1:])
    finally:
        engine.dispose()


def test_note_associations_batch_visible_moomoo_identity_and_exact_historical_codes(
    migrated_sqlite_url,
):
    from contextlib import nullcontext
    from unittest.mock import Mock

    from sqlalchemy import create_engine, event
    from test_research_changes import BEFORE, BENCHMARK, SUBJECT, revision
    from test_research_changes import NOW as seen

    from application.services.activity_context import ActivityContext
    from domain.external_note.models import ExternalNoteIdentity
    from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository

    engine = create_engine(migrated_sqlite_url)
    notes = SqlAlchemyExternalNoteRepository(engine)
    try:
        original, current = SUBJECT.instrument_id, BENCHMARK.instrument_id
        for i in range(25):
            note_id = f"n{i}"
            notes.append_identity(ExternalNoteIdentity(
                note_id, "LOCAL" if i == 0 else "MOOMOO_NOTE", f"e{i}",
                "Synthetic", current, BEFORE, seen,
            ))
            notes.append_revision(revision(
                1, note_id=note_id, note_revision_id=f"past-{i}",
                related_provider_codes=(f"US.{SUBJECT.symbol}",),
            ))
        notes.append_revision(revision(2, related_provider_codes=(f"US.{BENCHMARK.symbol}",)))
        notes.append_revision(revision(3, observed_at=seen + timedelta(microseconds=1)))
        instruments = SimpleNamespace(find_by_symbol=lambda *_: (SUBJECT,))
        context = ActivityContext(
            notes, Mock(), lambda: nullcontext(SimpleNamespace(instruments=instruments)),
            "Asia/Shanghai",
        )
        reads = Mock()
        event.listen(engine, "before_cursor_execute", reads)
        warnings = []
        index = context._note_index((original, current), seen, warnings)
        assert len(index[original][1]) == 24 and [r.version for r in index[current][1]] == [2]
        assert not warnings and reads.call_count == 1
        instruments.find_by_symbol = lambda *_: (SUBJECT, BENCHMARK)
        assert not context._note_index((original,), seen, warnings)[original][1]
    finally:
        engine.dispose()
