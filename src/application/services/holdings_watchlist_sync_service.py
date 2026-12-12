"""Opt-in, account-to-Moomoo membership reconciliation; never trades."""

from __future__ import annotations

from hashlib import sha256

from application.dto.portfolio import AccountSnapshotsDTO
from application.dto.tool_envelope import ToolEnvelope
from application.dto.watchlist_hub import (
    WatchlistAddInput,
    WatchlistGetItemsInput,
    WatchlistRemoveInput,
)
from application.services.watchlist_hub_service import WatchlistHubService
from domain.common.enums import AssetType, Market
from domain.common.values import parse_instrument_id
from domain.watchlist.enums import WatchlistSource

# These preserve the complete set of nonzero holdings. Unknown warnings block
# reconciliation rather than treating an incomplete account as an empty account.
_HOLDINGS_SAFE_WARNINGS = {
    "ACCOUNT_AS_OF_FETCH_TIME",
    "BROKER_VALUATION_PRICE_DERIVED",
    "ASSET_TYPE_ASSUMED_EQUITY",
    "PRICE_TIME_IS_FETCH_TIME",
    "MOOMOO_CASH_MATCHES_NATIVE_FIELD",
    "MOOMOO_ZERO_QUANTITY_POSITION_OMITTED",
}


def _security_key(instrument_id: str) -> tuple[Market, str]:
    asset, market, symbol = parse_instrument_id(instrument_id)
    if asset not in {AssetType.EQUITY, AssetType.ETF} or market not in {
        Market.US,
        Market.A_SHARE,
    }:
        raise ValueError("unsupported holdings watchlist instrument")
    if market is Market.A_SHARE and not symbol.endswith((".SH", ".SZ")):
        raise ValueError("unsupported A-share identity")
    return market, symbol


class HoldingsWatchlistSyncService:
    """A configured group is the owner's persistent, narrowly scoped opt-in."""

    def __init__(self, watchlist: WatchlistHubService, group_name: str) -> None:
        self._watchlist = watchlist
        self._group = group_name

    async def reconcile(
        self,
        portfolio: ToolEnvelope[AccountSnapshotsDTO],
        *,
        previous_accounts: set[tuple[str, str]],
        run_key: str,
    ) -> tuple[str, ...]:
        """Return safe error codes for the existing post-market receipt."""
        if self._watchlist.source is not WatchlistSource.MOOMOO:
            return ("HOLDINGS_WATCHLIST_REQUIRES_MOOMOO",)
        if not portfolio.ok or portfolio.data is None or not portfolio.data.snapshots:
            return ("HOLDINGS_WATCHLIST_ACCOUNTS_INCOMPLETE",)
        snapshots = portfolio.data.snapshots
        warnings = {w.code for w in portfolio.warnings}
        warnings.update(code for s in snapshots for code in s.warning_codes)
        # Unconfigured optional sources are not failures. Missing previously seen
        # accounts are still caught below, including a now-disabled provider.
        unsafe = {
            w
            for w in warnings
            if w not in _HOLDINGS_SAFE_WARNINGS and not w.endswith("_NOT_CONFIGURED")
        }
        current_accounts = {(s.provider.value, s.account_ref) for s in snapshots}
        if unsafe or not previous_accounts.issubset(current_accounts):
            return ("HOLDINGS_WATCHLIST_ACCOUNTS_INCOMPLETE",)
        desired: dict[tuple[Market, str], str] = {}
        try:
            for snapshot in snapshots:
                for position in snapshot.positions:
                    if position.quantity != 0:
                        desired[_security_key(position.instrument_id)] = position.instrument_id
        except ValueError:
            return ("HOLDINGS_WATCHLIST_UNSUPPORTED_INSTRUMENT",)

        # Always refresh the exact group. A stale fallback must never drive writes.
        current = await self._watchlist.get_items(
            WatchlistGetItemsInput(
                group_name=self._group,
                refresh=True,
                limit=500,
            )
        )
        if not current.ok or current.data is None or current.degraded:
            return ("HOLDINGS_WATCHLIST_GROUP_UNAVAILABLE",)
        data = current.data
        if data.has_more or not data.group.writable or data.group.group_type != "CUSTOM":
            return ("HOLDINGS_WATCHLIST_GROUP_UNSAFE",)
        try:
            existing = {
                _security_key(item.instrument_id): item
                for item in data.items
                if item.instrument_id is not None
            }
        except ValueError:
            return ("HOLDINGS_WATCHLIST_UNSUPPORTED_MEMBER",)
        if any(item.instrument_id is None for item in data.items):
            return ("HOLDINGS_WATCHLIST_UNSUPPORTED_MEMBER",)

        def key(action: str, security: tuple[Market, str]) -> str:
            digest = sha256(f"{run_key}|{self._group}|{action}|{security}".encode()).hexdigest()
            return f"holdings-watchlist:{digest}"

        for security in sorted(desired.keys() - existing.keys()):
            result = await self._watchlist.add(
                WatchlistAddInput(
                    group_name=self._group,
                    instrument_id=desired[security],
                    confirmed_by="user",
                    idempotency_key=key("add", security),
                )
            )
            if not result.ok:
                return ("HOLDINGS_WATCHLIST_ADD_FAILED",)
        for security in sorted(existing.keys() - desired.keys()):
            result = await self._watchlist.remove(
                WatchlistRemoveInput(
                    membership_id=existing[security].membership_id,
                    confirmed_by="user",
                    idempotency_key=key("remove", security),
                )
            )
            if not result.ok:
                return ("HOLDINGS_WATCHLIST_REMOVE_FAILED",)
        verified = await self._watchlist.get_items(
            WatchlistGetItemsInput(
                group_name=self._group,
                refresh=True,
                limit=500,
            )
        )
        if not verified.ok or verified.data is None or verified.degraded or verified.data.has_more:
            return ("HOLDINGS_WATCHLIST_VERIFY_FAILED",)
        try:
            actual = {
                _security_key(item.instrument_id)
                for item in verified.data.items
                if item.instrument_id is not None
            }
        except ValueError:
            return ("HOLDINGS_WATCHLIST_VERIFY_FAILED",)
        if actual != set(desired) or len(verified.data.items) != len(desired):
            return ("HOLDINGS_WATCHLIST_VERIFY_FAILED",)
        return ()
