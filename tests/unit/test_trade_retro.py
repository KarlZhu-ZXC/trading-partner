from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine

from application.dto.trade_retro import (
    RetroActionDeadlineInput,
    RetroActionFollowUpInput,
    RetroActionReference,
    RetroReviewReference,
    TradeRetroFindingReviewInput,
    TradeRetroHistoryInput,
    TradeRetroReviewInput,
)
from application.services.journal_service import JournalService
from application.services.trade_retro_service import (
    TradeRetroService,
    _llm_failure_warning_code,
)
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import ResearchSubjectStatus, VendorId
from domain.common.errors import DataContractError, ProviderUnavailableError
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import AccountActivityCoverageReceipt, AccountTransaction
from domain.trade_plan.enums import TradePlanStatus
from infrastructure.artifacts.trade_retro import ObsidianTradeRetroExporter
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.persistence.trade_retro_repository import SqlAlchemyTradeRetroRepository
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.cli import _lifecycle as lifecycle
from interfaces.cli import trade_retro as trade_retro_cli
from interfaces.cli.trade_retro import _markdown_section, _weekly_windows
from interfaces.console.research_links_api import router

NOW = datetime(2026, 8, 9, 8, tzinfo=UTC)


def test_trade_retro_llm_failure_warning_preserves_safe_typed_code() -> None:
    assert (
        _llm_failure_warning_code(ProviderUnavailableError("safe"))
        == "TRADE_RETRO_LLM_PROVIDER_UNAVAILABLE_ERROR"
    )
    assert _llm_failure_warning_code(RuntimeError("unsafe")) == (
        "TRADE_RETRO_LLM_UNEXPECTED_ERROR"
    )


class _CliEnvelope:
    def __init__(self, *, ok: bool = True, run_id: str | None = None) -> None:
        self.ok = ok
        self.data = (
            SimpleNamespace(run_id=run_id, status="COMPLETE", warning_codes=()) if run_id else None
        )

    def model_dump(self, *, mode: str) -> dict[str, object]:
        assert mode == "json"
        return {"ok": self.ok, "run_id": self.data.run_id if self.data else None}


class _CliRetroService:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []

    def scheduled_run_status(self, key: str, start: datetime, end: datetime) -> str:
        assert key.startswith("retro-run-") and (end - start).days == 5
        return "MISSING"

    def history(self, request: TradeRetroHistoryInput) -> _CliEnvelope:
        self.calls.append(("history", request))
        return _CliEnvelope()

    def export(self, **kwargs: object) -> _CliEnvelope:
        self.calls.append(("export", kwargs))
        return _CliEnvelope()

    def prepare(self, **kwargs: object) -> _CliEnvelope:
        self.calls.append(("prepare", kwargs))
        return _CliEnvelope()

    async def run(self, **kwargs: object) -> _CliEnvelope:
        self.calls.append(("run", kwargs))
        return _CliEnvelope(run_id="retro_1")

    def import_legacy_markdown(self, **kwargs: object) -> _CliEnvelope:
        self.calls.append(("import", kwargs))
        return _CliEnvelope()


class _CliContainer:
    def __init__(self, service: _CliRetroService) -> None:
        self.behavior_requests: list[Any] = []
        self.services = SimpleNamespace(
            trade_retro=service,
            review_items=SimpleNamespace(list_open=lambda **_kwargs: ()),
            account_transactions=SimpleNamespace(
                get_trade_cycles=lambda _request: SimpleNamespace(
                    ok=True, data=SimpleNamespace(cycles=())
                )
            ),
            behavior_reviews=SimpleNamespace(
                run=lambda request: (
                    self.behavior_requests.append(request)
                    or SimpleNamespace(
                        status="COMPLETE", warning_codes=("SYNTHETIC_WARNING",),
                        model_dump=lambda **_kwargs: {"status": "COMPLETE"}
                    )
                )
            ),
        )
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        (["history", "--run-id", "retro_1"], "history"),
        (["export", "--run-id", "retro_1", "--idempotency-key", "export-1"], "export"),
        (
            [
                "prepare",
                "--start",
                "2026-08-03",
                "--end",
                "2026-08-08",
                "--idempotency-key",
                "prepare-1",
            ],
            "prepare",
        ),
        (
            [
                "run",
                "--start",
                "2026-08-03",
                "--end",
                "2026-08-08",
                "--idempotency-key",
                "run-1",
                "--no-llm",
                "--export-obsidian",
            ],
            "run",
        ),
    ],
)
async def test_trade_retro_cli_routes_primary_commands(
    argv: list[str],
    expected: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    service = _CliRetroService()
    container = _CliContainer(service)
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    assert await trade_retro_cli.run(argv) == 0
    assert service.calls[0][0] == expected
    if expected == "run":
        assert service.calls[1][0] == "export"
    assert json.loads(capsys.readouterr().out)["ok"] is True
    assert container.closed


@pytest.mark.asyncio
async def test_trade_retro_weekly_runs_exports_and_prepares_next_window(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    service = _CliRetroService()
    container = _CliContainer(service)
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)
    monkeypatch.setattr(
        trade_retro_cli,
        "_weekly_windows",
        lambda: (
            datetime(2026, 8, 3, tzinfo=UTC),
            datetime(2026, 8, 8, tzinfo=UTC),
            datetime(2026, 8, 10, tzinfo=UTC),
            datetime(2026, 8, 15, tzinfo=UTC),
        ),
    )

    receipt = trade_retro_cli.ReviewReceipt()
    assert await trade_retro_cli.run(
        ["weekly", "--no-llm", "--export-obsidian"], receipt=receipt
    ) == 0
    assert receipt.warnings
    assert [name for name, _ in service.calls] == ["run", "export", "prepare"]
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["previous_scheduled_run"]["status"] == "MISSING"
    assert payload["previous_scheduled_run"]["week_label"] == "2026-W31"
    assert payload["export"]["ok"] is True
    assert payload["behavior_review"]["status"] == "COMPLETE"
    assert payload["schedule"] == {
        "review": {
            "iso_year": 2026,
            "iso_week": 32,
            "week_label": "2026-W32",
            "start": "2026-08-03T00:00:00+00:00",
            "end": "2026-08-08T00:00:00+00:00",
        },
        "next_snapshot": {
            "iso_year": 2026,
            "iso_week": 33,
            "week_label": "2026-W33",
            "start": "2026-08-10T00:00:00+00:00",
            "end": "2026-08-15T00:00:00+00:00",
        },
    }
    review = container.behavior_requests[0]
    assert review.period_end - review.period_start == timedelta(days=7)


@pytest.mark.asyncio
async def test_trade_retro_weekly_accepts_explicit_rerun_idempotency_key(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    service = _CliRetroService()
    container = _CliContainer(service)
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)
    monkeypatch.setattr(
        trade_retro_cli,
        "_weekly_windows",
        lambda: (
            datetime(2026, 8, 3, tzinfo=UTC),
            datetime(2026, 8, 8, tzinfo=UTC),
            datetime(2026, 8, 10, tzinfo=UTC),
            datetime(2026, 8, 15, tzinfo=UTC),
        ),
    )

    assert (
        await trade_retro_cli.run(
            [
                "weekly",
                "--idempotency-key",
                "retro-rerun-test",
                "--export-obsidian",
            ]
        )
        == 0
    )
    assert service.calls[0][1]["idempotency_key"] == "retro-rerun-test"
    assert service.calls[1][1]["idempotency_key"] == "retro-rerun-test-obsidian"
    assert service.calls[2][1]["idempotency_key"] == "retro-rerun-test-plan"
    assert container.behavior_requests[0].idempotency_key == "retro-rerun-test-behavior"
    assert json.loads(capsys.readouterr().out)["ok"] is True


@pytest.mark.asyncio
async def test_trade_retro_import_markdown_routes_bounded_section(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path = tmp_path / "Week31.md"
    path.write_text("# Week\n\n## 2. Retro\nlegacy\n", encoding="utf-8")
    service = _CliRetroService()
    container = _CliContainer(service)
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    result = await trade_retro_cli.run(
        [
            "import-markdown",
            "--path",
            str(path),
            "--start",
            "2026-07-27",
            "--end",
            "2026-08-01",
            "--idempotency-key",
            "legacy-1",
        ]
    )

    assert result == 0
    assert service.calls[0][0] == "import"
    assert service.calls[0][1]["summary_markdown"] == "## 2. Retro\nlegacy"


def test_weekly_windows_close_after_friday_and_prepare_next_week() -> None:
    review_start, review_end, prepare_start, prepare_end = _weekly_windows(NOW)

    assert review_start == datetime(2026, 8, 3, tzinfo=UTC)
    assert review_end == datetime(2026, 8, 8, tzinfo=UTC)
    assert prepare_start == datetime(2026, 8, 10, tzinfo=UTC)
    assert prepare_end == datetime(2026, 8, 15, tzinfo=UTC)

    before_close = _weekly_windows(datetime(2026, 8, 7, 23, 59, tzinfo=UTC))
    assert before_close[:2] == (
        datetime(2026, 7, 27, tzinfo=UTC),
        datetime(2026, 8, 1, tzinfo=UTC),
    )


def test_weekly_windows_identify_august_31_as_iso_week_36() -> None:
    review_start, review_end, prepare_start, prepare_end = _weekly_windows(
        datetime(2026, 8, 29, 10, tzinfo=UTC)
    )

    assert trade_retro_cli._week_window_payload(review_start, review_end) == {
        "iso_year": 2026,
        "iso_week": 35,
        "week_label": "2026-W35",
        "start": "2026-08-24T00:00:00+00:00",
        "end": "2026-08-29T00:00:00+00:00",
    }
    assert trade_retro_cli._week_window_payload(prepare_start, prepare_end) == {
        "iso_year": 2026,
        "iso_week": 36,
        "week_label": "2026-W36",
        "start": "2026-08-31T00:00:00+00:00",
        "end": "2026-09-05T00:00:00+00:00",
    }


def test_markdown_section_extracts_only_retro(tmp_path) -> None:
    path = tmp_path / "Week32.md"
    path.write_text(
        "# Week32\n\n"
        "## 1. Plan\nkeep out\n\n"
        "## 2. Retro\n\nlegacy body\n\n"
        "## 3. Actions\nkeep out\n",
        encoding="utf-8",
    )

    assert _markdown_section(path) == "## 2. Retro\n\nlegacy body"


def test_trade_retro_cli_rejects_invalid_periods_and_markdown(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="supplied together"):
        trade_retro_cli._period("2026-08-03", None)
    with pytest.raises(ValueError, match="non-empty"):
        trade_retro_cli._period("2026-08-08", "2026-08-03")

    text = tmp_path / "retro.txt"
    text.write_text("## 2. Retro\nlegacy", encoding="utf-8")
    with pytest.raises(ValueError, match="Markdown file"):
        _markdown_section(text)

    missing = tmp_path / "missing.md"
    missing.write_text("# Week", encoding="utf-8")
    with pytest.raises(ValueError, match="section was not found"):
        _markdown_section(missing)

    oversized = tmp_path / "oversized.md"
    oversized.write_text("## 2. Retro\n" + ("x" * 50_001), encoding="utf-8")
    with pytest.raises(ValueError, match="exceeds 50000"):
        _markdown_section(oversized)


def test_trade_retro_default_period_is_previous_complete_week() -> None:
    start, end = trade_retro_cli._period(None, None)

    assert end - start == timedelta(days=7)
    assert start.weekday() == 0
    assert end.weekday() == 0


class _Transactions:
    def __init__(self, trade: AccountTransaction, receipt: AccountActivityCoverageReceipt) -> None:
        self.trade = trade
        self.receipt = receipt

    def list(self, **_kwargs: object) -> tuple[AccountTransaction, ...]:
        return (self.trade,)

    def list_coverage(self, **_kwargs: object) -> tuple[AccountActivityCoverageReceipt, ...]:
        return (self.receipt,)


class _ResearchUow:
    def __init__(self) -> None:
        subject = SimpleNamespace(
            subject_id="case_00000000-0000-7000-8000-000000000001",
            title="NVDA",
        )
        plan = SimpleNamespace(
            plan_id="trade_plan_00000000-0000-7000-8000-000000000002",
            version=1,
            thesis_id="thesis_00000000-0000-7000-8000-000000000003",
            instrument_id="equity:US:NVDA",
            status=TradePlanStatus.ACTIVE,
            stop_price=Decimal("90"),
            max_position_percent=Decimal("10"),
            conditions=(),
        )
        self.subjects = SimpleNamespace(
            list=lambda **kwargs: (
                (subject,) if kwargs.get("status") is ResearchSubjectStatus.ACTIVE else ()
            )
        )
        self.trade_plans = SimpleNamespace(get_current_by_subject=lambda _subject_id: plan)
        self.decisions = SimpleNamespace(list_by_subject=lambda *_args, **_kwargs: ())

    def __enter__(self) -> _ResearchUow:
        return self

    def __exit__(self, *_args: object) -> None:
        return None


@pytest.mark.asyncio
async def test_retro_reentry_uses_market_date_and_same_account(migrated_sqlite_url) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyTradeRetroRepository(engine)
    sold_at = datetime(2026, 8, 3, 23, 55, tzinfo=UTC)
    sell = AccountTransaction(
        provider_transaction_id="sell", account_ref="primary", provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA", kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.SELL, quantity=Decimal(1), price=Decimal(100),
        fees=Decimal(0), currency="USD", occurred_at=sold_at,
    )
    buy = replace(sell, provider_transaction_id="same-day", side=AccountTransactionSide.BUY,
                  occurred_at=sold_at + timedelta(minutes=10))
    rows = (
        sell, buy,
        replace(buy, provider_transaction_id="other-account", account_ref="other",
                occurred_at=sold_at + timedelta(minutes=1)),
        replace(buy, provider_transaction_id="same-time", occurred_at=sold_at),
        replace(buy, provider_transaction_id="next-day", occurred_at=sold_at + timedelta(hours=5)),
        replace(buy, provider_transaction_id="other-currency", currency="HKD"),
    )
    service = TradeRetroService(
        repository, SimpleNamespace(list=lambda **_: rows, list_coverage=lambda **_: ()),
        _ResearchUow, SimpleNamespace(), FixedClock(sold_at + timedelta(days=2)),
        SequentialIdGenerator(), DefaultSecretRedactor(),
    )
    window = {"start": sold_at - timedelta(hours=1), "end": sold_at + timedelta(days=1)}
    result = await service.run(**window, idempotency_key="new-run", use_llm=False)
    assert result.ok and result.data is not None
    finding, = (item for item in result.data.findings if item.code == "SAME_DAY_REENTRY")
    assert finding.transaction_ids == ("same-day",)
    original = repository.get_run(result.data.run_id)
    legacy = replace(
        original, run_id="retro_00000000-0000-7000-8000-000000000099",
        idempotency_key="legacy-run", algorithm_version="trade-retro-v1", findings=(),
    )
    repository.append_run(legacy)
    recovered = await service.run(**window, idempotency_key="legacy-run", use_llm=False)
    assert recovered.ok and recovered.data.run_id == legacy.run_id
    assert recovered.data.algorithm_version == "trade-retro-v1" and not recovered.data.findings
    engine.dispose()


@pytest.mark.asyncio
async def test_trade_retro_uses_pretrade_snapshot_and_preserves_obsidian_text(
    tmp_path, migrated_sqlite_url,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    start = NOW + timedelta(days=1)
    end = start + timedelta(days=7)
    trade = AccountTransaction(
        provider_transaction_id="trade-1",
        account_ref="account-1",
        provider=VendorId.SCHWAB,
        instrument_id="equity:US:NVDA",
        kind=AccountTransactionKind.TRADE,
        side=AccountTransactionSide.BUY,
        quantity=Decimal("2"),
        price=Decimal("100"),
        fees=Decimal("0"),
        currency="USD",
        occurred_at=start + timedelta(days=1),
    )
    receipt = AccountActivityCoverageReceipt(
        receipt_id="activity_coverage_00000000-0000-7000-8000-000000000004",
        provider=VendorId.SCHWAB,
        account_ref="account-1",
        requested_start=start,
        requested_end=end,
        effective_start=start,
        effective_end=end,
        earliest_event_at=trade.occurred_at,
        latest_event_at=trade.occurred_at,
        event_count=1,
        inserted_count=1,
        duplicate_count=0,
        snapshot_count=0,
        earliest_snapshot_at=None,
        latest_snapshot_at=None,
        mapping_version="test-v1",
        supported_kinds=(AccountTransactionKind.TRADE,),
        unavailable_kinds=(),
        status=AccountActivityCoverageStatus.COMPLETE,
        gap_codes=(),
        fetched_at=NOW,
    )
    root = tmp_path / "journal"
    root.mkdir()
    target = root / f"Week{start.isocalendar().week}.md"
    target.write_text("# Handwritten week\n\nKeep me.\n", encoding="utf-8")
    clock = FixedClock(NOW)
    service = TradeRetroService(
        SqlAlchemyTradeRetroRepository(engine),
        _Transactions(trade, receipt),  # type: ignore[arg-type]
        lambda: _ResearchUow(),  # type: ignore[arg-type,return-value]
        ObsidianTradeRetroExporter(root),
        clock,
        SequentialIdGenerator(),
        DefaultSecretRedactor(),
    )

    prepared = service.prepare(start=start, end=end, idempotency_key="prepare-1")
    assert prepared.ok and prepared.data is not None
    prepare_conflict = service.prepare(
        start=start + timedelta(days=7),
        end=end + timedelta(days=7),
        idempotency_key="prepare-1",
    )
    assert not prepare_conflict.ok
    assert prepare_conflict.errors[0].code == "IDEMPOTENCY_CONFLICT"
    clock.set(end + timedelta(hours=1))
    retro = await service.run(
        start=start,
        end=end,
        idempotency_key="run-1",
        use_llm=False,
    )

    assert retro.ok and retro.data is not None
    assert retro.data.status == "COMPLETE"
    assert retro.data.plan_snapshot_id == prepared.data.snapshot_id
    assert [item.code for item in retro.data.findings] == ["ACTION_RECORD_MISMATCH"]
    run_conflict = await service.run(
        start=start,
        end=end,
        idempotency_key="run-1",
        use_llm=True,
    )
    assert not run_conflict.ok
    assert run_conflict.errors[0].code == "IDEMPOTENCY_CONFLICT"
    exported = service.export(run_id=retro.data.run_id, idempotency_key="export-1")
    assert exported.ok and exported.data is not None
    written = target.read_text(encoding="utf-8")
    assert "Keep me." in written
    assert "<!-- trading-partner:retro:start" in written
    assert retro.data.run_id in written
    history = service.history(TradeRetroHistoryInput())
    assert history.ok and history.data is not None
    assert history.data.runs[0].run_id == retro.data.run_id
    assert history.data.runs[0].subject_ids == ("case_00000000-0000-7000-8000-000000000001",)
    finding_key = retro.data.findings[0].finding_key

    clock.set(end + timedelta(hours=2))
    first_review = service.review(
        TradeRetroReviewInput(
            run_id=retro.data.run_id,
            expected_version=0,
            status="DISPUTED",
            note_markdown="这笔成交有口头计划，但没有在系统中留下事前记录。",
            action_items=("下次成交前先确认 Decision Record。",),
            finding_reviews=(
                TradeRetroFindingReviewInput(
                    finding_key=finding_key,
                    status="DISPUTED",
                    note="Finding 正确指出系统证据缺口，但不代表交易没有理由。",
                ),
            ),
            confirmed_by="user",
            authorization_note="User reviewed the retro in the local Console.",
            idempotency_key="review-1",
        )
    )
    assert first_review.ok and first_review.data is not None
    assert first_review.data.version == 1
    assert first_review.data.status == "DISPUTED"

    second_review = service.review(
        TradeRetroReviewInput(
            run_id=retro.data.run_id,
            expected_version=1,
            status="RESOLVED",
            note_markdown="已建立下一次交易前的记录动作。",
            action_items=("成交前确认 Trade Plan 与 Decision Record。",),
            finding_reviews=(
                TradeRetroFindingReviewInput(
                    finding_key=finding_key,
                    status="RESOLVED",
                    note="流程修正已记录。",
                ),
            ),
            confirmed_by="user",
            authorization_note="User saved the follow-up review in the local Console.",
            idempotency_key="review-2",
        )
    )
    assert second_review.ok and second_review.data is not None
    assert second_review.data.version == 2
    original = first_review.data
    assert service.review_by_id(original.review_id, original.created_at).model_dump() == (
        original.model_dump(exclude={"idempotency_key"})
    )
    with pytest.raises(DataContractError):
        service.review_by_id(original.review_id, original.created_at - timedelta(microseconds=1))
    assert service.review_version(
        original.run_id, original.version, original.review_id, original.created_at,
    ).model_dump() == original.model_dump(exclude={"idempotency_key"})
    with pytest.raises(DataContractError):
        service.review_version(
            original.run_id, original.version, second_review.data.review_id, original.created_at,
        )
    with pytest.raises(DataContractError):
        service.review_version(
            original.run_id, original.version, original.review_id,
            original.created_at - timedelta(microseconds=1),
        )

    stale = service.review(
        TradeRetroReviewInput(
            run_id=retro.data.run_id,
            expected_version=1,
            status="OPEN",
            confirmed_by="user",
            authorization_note="Stale browser tab.",
            idempotency_key="review-stale",
        )
    )
    assert not stale.ok
    assert stale.errors[0].code == "TRADE_RETRO_REVIEW_VERSION_CONFLICT"

    history = service.history(TradeRetroHistoryInput(run_id=retro.data.run_id))
    assert history.ok and history.data is not None
    restored = history.data.runs[0]
    assert restored.latest_review is not None
    assert restored.latest_review.version == 2
    assert [item.version for item in restored.review_history] == [2, 1]

    reviewed_export = service.export(
        run_id=retro.data.run_id,
        idempotency_key="export-review-2",
    )
    assert reviewed_export.ok and reviewed_export.data is not None
    assert reviewed_export.data.review_version == 2
    written = target.read_text(encoding="utf-8")
    assert "人工复核 · v2 · RESOLVED" in written
    assert "成交前确认 Trade Plan 与 Decision Record。" in written
    assert "Keep me." in written

    accepted = service.review(
        TradeRetroReviewInput(
            run_id=retro.data.run_id, expected_version=2, status="ACCEPTED",
            action_items=("Inspect original evidence", "Record the decision cutoff"),
            confirmed_by="user", authorization_note="Synthetic exact review.",
            idempotency_key="review-accepted",
        )
    ).data
    assert accepted is not None
    ids, redactor = SequentialIdGenerator(start=1000), DefaultSecretRedactor()

    def uow():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    service._research_uow_factory = uow
    service._journal = JournalService(uow, clock, ids, redactor)
    source = RetroActionReference(
        run_id=accepted.run_id, review_id=accepted.review_id, version=accepted.version, action=1,
    )
    accepted_at = clock.now()
    clock.set(accepted_at - timedelta(microseconds=1))
    legacy = service._journal.append_retro_action_follow_up(
        scope=f"retro_action:{accepted.review_id}:1", status="resolved",
        note="Imported action predating review acceptance.", idempotency_key="legacy-action",
    )
    assert legacy.ok and legacy.data
    clock.set(accepted_at)
    hidden = service.action_follow_ups(source, "legacy-action")
    assert hidden["items"] == () and hidden["receipt"] is None
    with pytest.raises(DataContractError):
        service.action_follow_ups(source, before=legacy.data.journal_id)
    review_scope = RetroReviewReference.model_validate(source.model_dump(exclude={"action"}))
    initial_summary = service.action_summary(review_scope)
    assert initial_summary["counts"]["UNRECORDED"] == 2
    assert initial_summary["counts"]["RESOLVED"] == initial_summary["counts"]["UNAVAILABLE"] == 0
    applied = RetroActionFollowUpInput(
        source=source, status="APPLIED", note="Checked the original evidence.",
        confirmed=True, idempotency_key="console-retro-action-00000000-0000-4000-8000-000000000001",
    )
    first = service.save_action_follow_up(applied)
    assert service.save_action_follow_up(applied) == first
    with pytest.raises(DataContractError):
        service.save_action_follow_up(applied.model_copy(update={"status": "REVISED"}))
    clock.set(clock.now() + timedelta(seconds=1))
    resolved = service.save_action_follow_up(applied.model_copy(update={
        "status": "RESOLVED", "note": "The second check confirmed completion.",
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000002",
    }))
    history = service.action_follow_ups(source, applied.idempotency_key)
    assert history["items"] == (resolved, first) and history["receipt"] == first
    cutoff = first.created_at.astimezone(timezone(timedelta(hours=-4)))
    original = service.action_follow_ups(source, through=cutoff)
    assert original["as_of"] == cutoff and original["items"] == (first,)
    with pytest.raises(DataContractError):
        service.action_follow_ups(source, through=cutoff, before=resolved.journal_id)
    sibling = service.action_follow_ups(
        source.model_copy(update={"action": 2}), applied.idempotency_key,
    )
    assert sibling["items"] == () and sibling["receipt"] is None
    summary = service.action_summary(review_scope)
    assert summary["total"] == 2 and summary["due_count"] is None
    assert summary["counts"]["RESOLVED"] == 1
    assert [row["status"] for row in summary["actions"]] == ["RESOLVED", "UNRECORDED"]
    clock.set(clock.now() + timedelta(seconds=1))
    service.save_action_follow_up(applied.model_copy(update={
        "status": "REVISED", "note": "The same action requires a new check.",
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000003",
    }))
    summary = service.action_summary(review_scope)
    assert summary["counts"]["RESOLVED"] == 0 and summary["counts"]["REVISED"] == 1
    today = clock.now().date()
    first_due = RetroActionDeadlineInput(
        source=source, operation="DEADLINE", due_on=today, confirmed=True,
        idempotency_key="console-retro-action-00000000-0000-4000-8000-000000000004",
    )
    deadline = service.save_action_follow_up(first_due)
    assert service.save_action_follow_up(first_due) == deadline
    assert service.action_follow_ups(source, first_due.idempotency_key)["receipt"] == deadline
    assert service.action_follow_ups(source, through=cutoff)["deadline"] is None
    incomplete = service.action_summary(review_scope)
    assert incomplete["due_count"] is None and incomplete["known_due_count"] == 1
    assert incomplete["known_open_due_count"] == 1 and incomplete["unknown_due_date_count"] == 1
    app = FastAPI()
    app.state.container = SimpleNamespace(services=SimpleNamespace(trade_retro=service))
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/retro/action-summary", params={
            **review_scope.model_dump(), "through": cutoff.isoformat(),
        })
    assert response.status_code == 200
    historical = response.json()["data"]
    assert datetime.fromisoformat(historical["as_of"]) == cutoff
    assert historical["counts"]["APPLIED"] == 1 and historical["counts"]["RESOLVED"] == 0
    assert historical["actions"][0]["due_on"] is None
    service.save_action_follow_up(first_due.model_copy(update={
        "source": source.model_copy(update={"action": 2}), "due_on": today + timedelta(days=1),
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000005",
    }))
    assert service.action_summary(review_scope)["due_count"] == 1
    clock.set(clock.now() + timedelta(seconds=1))
    service.save_action_follow_up(first_due.model_copy(update={
        "due_on": None,
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000006",
    }))
    cleared = service.action_summary(review_scope)
    assert cleared["due_count"] is None and cleared["known_due_count"] == 0
    assert cleared["counts"]["REVISED"] == 1 and cleared["unknown_due_date_count"] == 1
    assert service.review_version(
        source.run_id, source.version, source.review_id, clock.now(),
    ).model_dump() == accepted.model_dump(exclude={"idempotency_key"})

    whole_review = service.review(TradeRetroReviewInput(
        run_id=source.run_id, expected_version=source.version, status="RESOLVED",
        confirmed_by="user", authorization_note="Synthetic whole-review closure.",
        idempotency_key="whole-review-resolved",
    ))
    assert whole_review.ok
    older_run = service.import_legacy_markdown(
        start=start - timedelta(days=7), end=start, generated_at=clock.now(),
        summary_markdown="Older synthetic review.", idempotency_key="older-run",
    ).data
    assert older_run is not None
    older_review = service.review(TradeRetroReviewInput(
        run_id=older_run.run_id, expected_version=0, status="ACCEPTED",
        action_items=("Check the prior period.",), confirmed_by="user",
        authorization_note="Synthetic older accepted review.", idempotency_key="older-accepted",
    )).data
    assert older_review is not None
    service.save_action_follow_up(first_due.model_copy(update={
        "source": RetroActionReference(
            run_id=older_run.run_id, review_id=older_review.review_id,
            version=older_review.version, action=1,
        ),
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000007",
    }))
    combined = service.action_period_summary(start.date(), end.date())
    assert [row["source"].review_id for row in combined["runs"]] == [
        accepted.review_id, older_review.review_id,
    ]
    assert combined["total"] == 3 and combined["counts"]["REVISED"] == 1
    assert combined["known_due_count"] == combined["known_open_due_count"] == 1
    assert combined["unknown_due_date_count"] == 1 and not combined["has_more"]
    recent = service.action_period_summary(end.date(), end.date())
    assert recent["total"] == 2 and recent["known_due_count"] == 0

    def add_review(index: int) -> str:
        extra = service.import_legacy_markdown(
            start=start, end=end, generated_at=clock.now(),
            summary_markdown=f"Additional synthetic period review {index}.",
            idempotency_key=f"action-pagination-run-{index}",
        )
        assert extra.ok and extra.data is not None, [item.code for item in extra.errors]
        result = service.review(TradeRetroReviewInput(
            run_id=extra.data.run_id, expected_version=0, status="ACCEPTED",
            confirmed_by="user", authorization_note="Synthetic review for pagination.",
            action_items=("Review this action.",), idempotency_key=f"accepted-{index}",
        ))
        assert result.ok
        return extra.data.run_id

    for index in range(49):
        add_review(index)
    first_period_page = service.action_period_summary(start.date(), end.date())
    assert first_period_page["has_more"] and len(first_period_page["runs"]) == 50
    clock.set(clock.now() + timedelta(microseconds=1))
    fresh = add_review(49)
    next_period_page = service.action_period_summary(
        start.date(), end.date(), offset=50, through=first_period_page["as_of"],
    )
    assert not next_period_page["has_more"] and next_period_page["offset"] == 50
    pages = first_period_page["runs"] + next_period_page["runs"]
    run_ids = {item["source"].run_id for item in pages}
    assert len(run_ids) == 51 and fresh not in run_ids and older_run.run_id in run_ids
    assert first_period_page["total_runs"] == next_period_page["total_runs"] == 51
    assert first_period_page["total"] == next_period_page["total"] == 52
    assert first_period_page["counts"] == next_period_page["counts"]
    assert first_period_page["known_due_count"] == next_period_page["known_due_count"] == 1

    # Include ties in the first two pages and an append between reads.
    added = [service.save_action_follow_up(applied.model_copy(update={
        "note": f"Follow-up {index}",
        "idempotency_key": f"console-retro-action-00000000-0000-4000-8000-{index:012d}",
    })) for index in range(10, 50)]
    page = service.action_follow_ups(source)
    first_cursor = page["next_before"]
    assert first_cursor == page["items"][-1].journal_id
    seen = list(page["items"])
    clock.set(clock.now() + timedelta(seconds=1))
    newest = service.save_action_follow_up(applied.model_copy(update={
        "idempotency_key": "console-retro-action-00000000-0000-4000-8000-000000000050",
    }))
    while page["next_before"]:
        page = service.action_follow_ups(
            source, applied.idempotency_key, before=page["next_before"],
        )
        assert page["receipt"] == first
        seen.extend(page["items"])
    assert len(seen) == 43 and seen[-2:] == [resolved, first]
    assert [item.journal_id for item in seen[:40]] == sorted(
        (item.journal_id for item in added), reverse=True,
    )
    assert service.action_follow_ups(source)["items"][0] == newest
    with pytest.raises(DataContractError):
        service.action_follow_ups(source.model_copy(update={"action": 2}), before=first_cursor)


def test_trade_retro_imports_legacy_markdown_without_inventing_findings(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy-retro.db'}")
    Base.metadata.create_all(engine)
    root = tmp_path / "journal"
    root.mkdir()
    service = TradeRetroService(
        SqlAlchemyTradeRetroRepository(engine),
        SimpleNamespace(),  # type: ignore[arg-type]
        lambda: _ResearchUow(),  # type: ignore[arg-type,return-value]
        ObsidianTradeRetroExporter(root),
        FixedClock(NOW),
        SequentialIdGenerator(),
        DefaultSecretRedactor(),
    )
    start = datetime(2026, 8, 3, tzinfo=UTC)
    end = datetime(2026, 8, 10, tzinfo=UTC)

    imported = service.import_legacy_markdown(
        start=start,
        end=end,
        generated_at=NOW,
        summary_markdown="## 2. Retro\n\n旧周记复盘原文。",
        idempotency_key="retro-week",
    )

    assert imported.ok and imported.data is not None
    assert imported.data.status == "INCOMPLETE"
    assert imported.data.findings == ()
    assert imported.data.algorithm_version == "trade-retro-legacy-markdown-import-v1"
    assert imported.data.warning_codes == (
        "IMPORTED_LEGACY_MARKDOWN_RETRO",
        "LEGACY_RETRO_FINDINGS_NOT_STRUCTURED",
        "TRANSACTION_COVERAGE_NOT_REVALIDATED",
    )
    duplicate = service.import_legacy_markdown(
        start=start,
        end=end,
        generated_at=NOW,
        summary_markdown="## 2. Retro\n\n旧周记复盘原文。",
        idempotency_key="retro-week",
    )
    assert duplicate.ok and duplicate.data is not None
    assert duplicate.data.run_id == imported.data.run_id
    assert tuple(item.code for item in duplicate.warnings) == ("DUPLICATE_IDEMPOTENCY_KEY",)
    conflict = service.import_legacy_markdown(
        start=start,
        end=end,
        generated_at=NOW,
        summary_markdown="different historical content",
        idempotency_key="retro-week",
    )
    assert not conflict.ok
    assert conflict.errors[0].code == "IDEMPOTENCY_CONFLICT"
