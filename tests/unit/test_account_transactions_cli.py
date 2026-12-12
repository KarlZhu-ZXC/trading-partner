"""Tests for the operational durable account-transactions CLI."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from domain.common.enums import VendorId
from interfaces.cli import _lifecycle as lifecycle
from interfaces.cli import account_transactions as cli


class _Result:
    ok = True

    def model_dump(self, *, mode: str) -> dict[str, object]:
        assert mode == "json"
        return {"ok": True, "data": {"transactions": []}}


class _Coordinator:
    def __init__(self) -> None:
        self.request = None

    async def get_transactions(self, request: object) -> _Result:
        self.request = request
        return _Result()


class _Container:
    def __init__(self) -> None:
        self.services = SimpleNamespace(account_transactions=_Coordinator())
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True


async def test_cli_uses_et_day_window_and_both_providers(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    container = _Container()
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    code = await cli._run(["--date", "2026-07-21"])

    payload = json.loads(capsys.readouterr().out)
    request = container.services.account_transactions.request
    assert code == 0
    assert payload == {"ok": True, "data": {"transactions": []}}
    assert request is not None
    assert request.providers == (VendorId.SCHWAB, VendorId.MOOMOO)
    assert request.start.date() == date(2026, 7, 21)
    assert request.start.tzinfo is not None
    assert request.end.date() == date(2026, 7, 21)
    assert request.limit == 1_000
    assert container.closed is True


async def test_cli_honors_provider_filter(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    container = _Container()
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    code = await cli._run(
        ["--date", "2026-07-21", "--provider", "schwab", "--limit", "25"]
    )

    capsys.readouterr()
    request = container.services.account_transactions.request
    assert code == 0
    assert request is not None
    assert request.providers == (VendorId.SCHWAB,)
    assert request.limit == 25


async def test_cli_uses_explicit_cutoff_on_dst_transition_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    container = _Container()
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    assert await cli._run(["--date", "2026-11-01", "--end-at", "2026-11-01T21:15:00Z"]) == 0
    request = container.services.account_transactions.request
    assert request.start.astimezone(UTC) == datetime(2026, 11, 1, 4, tzinfo=UTC)
    assert request.end.astimezone(UTC) == datetime(2026, 11, 1, 21, 15, tzinfo=UTC)


@pytest.mark.parametrize("cutoff", ["2026-07-21T16:15:00", "2026-07-22T04:00:00Z"])
async def test_cli_rejects_cutoff_without_offset_or_outside_trade_date(
    cutoff: str, monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected_container() -> None:
        pytest.fail("invalid cutoff must be rejected before opening providers")

    monkeypatch.setattr(lifecycle, "build_default_application", unexpected_container)
    with pytest.raises(SystemExit) as exc:
        await cli._run(["--date", "2026-07-21", "--end-at", cutoff])
    assert exc.value.code == 2


async def test_cli_supports_a_share_local_trade_date(monkeypatch: pytest.MonkeyPatch) -> None:
    container = _Container()
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    assert await cli._run([
        "--date", "2026-07-21", "--timezone", "Asia/Shanghai", "--provider", "moomoo",
    ]) == 0

    request = container.services.account_transactions.request
    assert request.providers == (VendorId.MOOMOO,)
    assert request.start.astimezone(UTC) == datetime(2026, 7, 20, 16, tzinfo=UTC)
    assert request.end.astimezone(UTC) == datetime(2026, 7, 21, 15, 59, 59, 999999, tzinfo=UTC)


async def test_cli_supports_bounded_backfill_window(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    container = _Container()
    monkeypatch.setattr(lifecycle, "build_default_application", lambda: container)

    code = await cli._run(
        ["--start-date", "2026-01-01", "--end-date", "2026-07-31"]
    )

    capsys.readouterr()
    request = container.services.account_transactions.request
    assert code == 0
    assert request is not None
    assert request.start.date() == date(2026, 1, 1)
    assert request.end.date() == date(2026, 7, 31)
