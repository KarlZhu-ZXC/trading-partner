"""Persistence port for immutable Trade Retro records."""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Protocol

from domain.retro.models import (
    TradeRetroExportReceipt,
    TradeRetroPlanSnapshot,
    TradeRetroReviewRevision,
    TradeRetroRun,
    TradeRetroRunHeader,
)


@dataclass(frozen=True, slots=True)
class AcceptedReviewActions:
    run_id: str
    review_id: str
    version: int
    period_start: datetime
    period_end: datetime
    created_at: datetime
    action_count: int


class TradeRetroRepository(Protocol):
    def append_plan_snapshot(self, value: TradeRetroPlanSnapshot) -> TradeRetroPlanSnapshot: ...

    def get_plan_snapshot_by_idempotency_key(self, key: str) -> TradeRetroPlanSnapshot | None: ...

    def get_plan_snapshot(self, snapshot_id: str) -> TradeRetroPlanSnapshot | None: ...

    def get_plan_snapshots(
        self, snapshot_ids: tuple[str, ...]
    ) -> dict[str, TradeRetroPlanSnapshot]: ...

    def latest_plan_snapshot_for_period(
        self, *, period_start: datetime, period_end: datetime
    ) -> TradeRetroPlanSnapshot | None: ...

    def append_run(self, value: TradeRetroRun) -> TradeRetroRun: ...

    def get_run(self, run_id: str) -> TradeRetroRun | None: ...

    def get_run_by_idempotency_key(self, key: str) -> TradeRetroRun | None: ...

    def list_runs(self, limit: int, offset: int = 0) -> tuple[TradeRetroRun, ...]: ...

    def list_run_headers(
        self, limit: int, *, decisions: tuple[tuple[str, str], ...], as_of: datetime,
    ) -> tuple[TradeRetroRunHeader, ...]: ...

    def list_accepted_reviews_by_period(
        self, start: date, end: date, *, cutoff: datetime,
    ) -> tuple[AcceptedReviewActions, ...]: ...

    def append_review(self, value: TradeRetroReviewRevision) -> TradeRetroReviewRevision: ...

    def get_review_by_idempotency_key(self, key: str) -> TradeRetroReviewRevision | None: ...

    def get_review_version(self, run_id: str, version: int) -> TradeRetroReviewRevision | None: ...

    def get_review(self, review_id: str) -> TradeRetroReviewRevision | None: ...

    def latest_review(self, run_id: str) -> TradeRetroReviewRevision | None: ...

    def list_reviews(
        self, run_id: str, *, limit: int = 100
    ) -> tuple[TradeRetroReviewRevision, ...]: ...

    def list_reviews_for_runs(
        self,
        run_ids: tuple[str, ...],
        *,
        limit_per_run: int = 100,
        as_of: datetime | None = None,
    ) -> dict[str, tuple[TradeRetroReviewRevision, ...]]: ...

    def append_export(self, value: TradeRetroExportReceipt) -> TradeRetroExportReceipt: ...

    def get_export_by_idempotency_key(self, key: str) -> TradeRetroExportReceipt | None: ...
