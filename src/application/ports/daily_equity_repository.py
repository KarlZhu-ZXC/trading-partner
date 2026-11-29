"""Persistence ports for Journal activation and Daily Equity projections."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.common.enums import VendorId
from domain.performance.daily_equity import (
    DailyEquityMaterializationWriteResult,
    DailyEquitySnapshot,
    JournalActivation,
)
from domain.portfolio.enums import AccountEnvironment


@dataclass(frozen=True, slots=True)
class EquitySourceIdentity:
    snapshot_id: str
    provider: VendorId
    environment: AccountEnvironment
    account_ref: str
    currency: str
    as_of: datetime
    fetched_at: datetime


class JournalActivationRepository(Protocol):
    def get_activation(self) -> JournalActivation | None: ...

    def activate(self, value: JournalActivation) -> JournalActivation: ...


class DailyEquityRepository(Protocol):
    def append(self, value: DailyEquitySnapshot) -> DailyEquitySnapshot: ...

    def append_many(
        self,
        values: tuple[DailyEquitySnapshot, ...],
    ) -> DailyEquityMaterializationWriteResult: ...

    def get(self, daily_equity_snapshot_id: str) -> DailyEquitySnapshot | None: ...

    def get_by_source_snapshot(
        self,
        *,
        source_snapshot_id: str,
        algorithm_version: str | None = None,
    ) -> DailyEquitySnapshot | None: ...

    def source_identities(
        self, snapshot_ids: tuple[str, ...]
    ) -> dict[str, EquitySourceIdentity]: ...

    def list(
        self,
        *,
        account_refs: tuple[str, ...] = (),
        currencies: tuple[str, ...] = (),
        source_snapshot_ids: tuple[str, ...] | None = None,
        include_superseded: bool = False,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int | None = None,
    ) -> tuple[DailyEquitySnapshot, ...]: ...


# Explicit aliases make the contract discoverable without introducing a
# second implementation or a second source of truth.
DailyEquitySnapshotRepository = DailyEquityRepository
