"""Append-only Trade Plan repository protocol."""

from datetime import datetime
from typing import Protocol

from application.dto.investment_process import ProcessPlanVersionDTO
from domain.trade_plan.models import TradePlan


class TradePlanRepository(Protocol):
    def get_current(self, plan_id: str) -> TradePlan | None: ...

    def get_current_by_subject(self, subject_id: str) -> TradePlan | None: ...

    def get_current_by_subjects(self, subject_ids: tuple[str, ...]) -> dict[str, TradePlan]: ...

    def get_version(self, plan_id: str, version: int) -> TradePlan | None: ...

    def list_versions(self, plan_id: str) -> tuple[TradePlan, ...]: ...

    def count_versions_in_period(
        self, plan_ids: tuple[str, ...], *, start: datetime, end: datetime, as_of: datetime
    ) -> int: ...

    def version_notes(
        self, subject_id: str, plan_id: str, *, after_version: int, limit: int,
        as_of: datetime | None = None,
    ) -> tuple[ProcessPlanVersionDTO, ...]: ...

    def get_by_idempotency_key(self, key: str) -> TradePlan | None: ...

    def append(self, plan: TradePlan) -> TradePlan: ...
