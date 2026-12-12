"""Durable account/portfolio snapshot repository port."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from domain.common.enums import VendorId
from domain.portfolio.models import AccountSnapshot, PortfolioSnapshot


class AccountSnapshotRepository(Protocol):
    def append_account(self, snapshot: AccountSnapshot) -> AccountSnapshot: ...

    def get_account(self, snapshot_id: str) -> AccountSnapshot | None: ...

    def get_accounts(self, snapshot_ids: tuple[str, ...]) -> dict[str, AccountSnapshot]: ...

    def latest_accounts(
        self, *, visible_through: datetime | None = None, as_of: datetime | None = None,
        providers: tuple[VendorId, ...] = (), account_refs: tuple[str, ...] = (),
    ) -> tuple[AccountSnapshot, ...]: ...

    def list_account_history(
        self,
        *,
        account_ref: str,
        start: datetime,
        end: datetime,
        provider: VendorId | None = None,
    ) -> tuple[AccountSnapshot, ...]: ...

    def list_account_histories(
        self, *, account_keys: tuple[tuple[VendorId, str], ...], start: datetime, end: datetime,
    ) -> tuple[AccountSnapshot, ...]: ...

    def append_portfolio(self, snapshot: PortfolioSnapshot) -> PortfolioSnapshot: ...

    def find_matching_portfolio(self, snapshot: PortfolioSnapshot) -> PortfolioSnapshot | None: ...

    def get_portfolio(self, snapshot_id: str) -> PortfolioSnapshot | None: ...
