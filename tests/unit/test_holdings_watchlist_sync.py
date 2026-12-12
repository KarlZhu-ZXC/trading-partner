"""Synthetic reconciliation guards; no owner account data."""

from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest

from application.services.holdings_watchlist_sync_service import HoldingsWatchlistSyncService
from domain.common.enums import VendorId
from domain.watchlist.enums import WatchlistSource


def portfolio(*accounts, warnings=(), ok=True):
    return NS(ok=ok, data=NS(snapshots=accounts), warnings=[NS(code=w) for w in warnings])


def account(ref, *ids, warnings=()):
    return NS(
        provider=VendorId.SCHWAB,
        account_ref=ref,
        warning_codes=warnings,
        positions=[NS(instrument_id=i, quantity=Decimal("1")) for i in ids],
    )


class Watchlist:
    source = WatchlistSource.MOOMOO

    def __init__(self, *ids):
        self.items = {i: NS(instrument_id=i, membership_id=i) for i in ids}
        self.writes = []
        self.degraded = False
        self.has_more = False
        self.fail_add = False
        self.ignore_add = False

    async def get_items(self, request):
        assert request.group_name == "Fixture holdings"
        assert request.refresh
        return NS(
            ok=True,
            degraded=self.degraded,
            data=NS(
                items=list(self.items.values()),
                has_more=self.has_more,
                group=NS(writable=True, group_type="CUSTOM"),
            ),
        )

    async def add(self, request):
        self.writes.append(("add", request.instrument_id, request.idempotency_key))
        if not self.fail_add and not self.ignore_add:
            self.items[request.instrument_id] = NS(
                instrument_id=request.instrument_id, membership_id=request.instrument_id
            )
        return NS(ok=not self.fail_add)

    async def remove(self, request):
        self.writes.append(("remove", request.membership_id, request.idempotency_key))
        del self.items[request.membership_id]
        return NS(ok=True)


async def run(watchlist, facts, previous=None):
    return await HoldingsWatchlistSyncService(watchlist, "Fixture holdings").reconcile(
        facts, previous_accounts=previous or set(), run_key="fixture-session"
    )


@pytest.mark.asyncio
async def test_union_deduplicates_and_reconciles_then_noops():
    w = Watchlist("equity:US:OLD")
    facts = portfolio(
        account("a", "equity:US:AAA", "etf:US:BBB"),
        account("b", "etf:US:BBB"),
        warnings=("BROKER_VALUATION_PRICE_DERIVED",),
    )
    assert await run(w, facts) == ()
    assert set(w.items) == {"equity:US:AAA", "etf:US:BBB"}
    assert [x[0] for x in w.writes] == ["add", "add", "remove"]
    w.writes.clear()
    assert await run(w, facts) == ()
    assert w.writes == []


@pytest.mark.asyncio
async def test_omitted_zero_quantity_row_allows_reconciliation():
    w = Watchlist("equity:US:CLOSED")
    warning = "MOOMOO_ZERO_QUANTITY_POSITION_OMITTED"
    moomoo = account("a", "equity:US:HELD", warnings=(warning,))
    moomoo.provider = VendorId.MOOMOO
    facts = portfolio(moomoo, warnings=(warning,))

    assert await run(w, facts, {("moomoo", "a")}) == ()
    assert set(w.items) == {"equity:US:HELD"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "warning", ["SCHWAB_READ_FAILED", "MOOMOO_NO_ACCOUNTS", "NEW_UNKNOWN_WARNING"]
)
async def test_partial_accounts_never_remove(warning):
    w = Watchlist("equity:US:OLD")
    assert await run(w, portfolio(account("a"), warnings=(warning,)))
    assert w.writes == []


@pytest.mark.asyncio
async def test_missing_previous_account_blocks_false_clearance():
    w = Watchlist("equity:US:OLD")
    assert await run(w, portfolio(account("a")), {("schwab", "a"), ("schwab", "b")})
    assert w.writes == []
    assert (
        await run(w, portfolio(account("a"), account("b")), {("schwab", "a"), ("schwab", "b")})
        == ()
    )
    assert not w.items


@pytest.mark.asyncio
@pytest.mark.parametrize("attribute", ["degraded", "has_more"])
async def test_stale_or_truncated_group_blocks_writes(attribute):
    w = Watchlist("equity:US:OLD")
    setattr(w, attribute, True)
    assert await run(w, portfolio(account("a", "equity:US:AAA")))
    assert w.writes == []


@pytest.mark.asyncio
async def test_failed_add_stops_before_removal_and_keeps_key_on_retry():
    w = Watchlist("equity:US:OLD")
    w.fail_add = True
    facts = portfolio(account("a", "equity:US:AAA"))
    assert await run(w, facts) == ("HOLDINGS_WATCHLIST_ADD_FAILED",)
    assert await run(w, facts) == ("HOLDINGS_WATCHLIST_ADD_FAILED",)
    assert w.writes[0] == w.writes[1]
    assert "equity:US:OLD" in w.items


@pytest.mark.asyncio
async def test_post_write_verification_detects_false_success():
    w = Watchlist()
    w.ignore_add = True
    assert await run(w, portfolio(account("a", "equity:US:AAA"))) == (
        "HOLDINGS_WATCHLIST_VERIFY_FAILED",
    )


@pytest.mark.asyncio
async def test_unknown_instrument_blocks_mutation():
    w = Watchlist("equity:US:OLD")
    assert await run(w, portfolio(account("a", "option:US:AAA"))) == (
        "HOLDINGS_WATCHLIST_UNSUPPORTED_INSTRUMENT",
    )
    assert w.writes == []


@pytest.mark.asyncio
async def test_market_symbol_identity_ignores_equity_etf_provider_classification():
    w = Watchlist("equity:US:AAA")
    assert await run(w, portfolio(account("a", "etf:US:AAA"))) == ()
    assert w.writes == []


@pytest.mark.asyncio
async def test_post_market_records_failure_and_continues_independent_sync():
    from datetime import UTC, datetime

    from test_post_market_sync import _service

    service, repo, calls = _service(
        now=datetime(2026, 7, 17, 21, tzinfo=UTC),
        close_at=datetime(2026, 7, 17, 20, tzinfo=UTC),
    )

    async def reconcile(*args, **kwargs):
        calls.append("holdings")
        return ("HOLDINGS_WATCHLIST_ACCOUNTS_INCOMPLETE",)

    service._holdings_watchlist = NS(reconcile=AsyncMock(side_effect=reconcile))
    result = await service.run_if_due()
    assert calls == ["portfolio", "holdings", "watchlist"]
    assert result.run_status.value == "PARTIAL"
    assert "HOLDINGS_WATCHLIST_ACCOUNTS_INCOMPLETE" in repo.value.error_codes
