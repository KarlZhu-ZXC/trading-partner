"""Durable-only, exact-account allocation comparison; no provider or write dependency."""

from collections.abc import Callable
from typing import Any

from application.dto.portfolio_opportunities import PortfolioOpportunityPreviewInput
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.services.account_service import require_saved_account
from application.services.instrument_master_service import require_exact_local_instrument
from domain.portfolio.budget_valuation import BudgetValuation
from domain.portfolio.opportunity_comparison import calculate_opportunity_comparison


class PortfolioOpportunityService:
    def __init__(
        self,
        snapshots: AccountSnapshotRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        clock: Clock,
    ) -> None:
        self._snapshots = snapshots
        self._instruments = instruments
        self._clock = clock

    def preview(self, body: PortfolioOpportunityPreviewInput) -> dict[str, Any]:
        snapshot = require_saved_account(body, self._snapshots.get_account(body.snapshot_id))
        with self._instruments() as uow:
            candidates = tuple(
                BudgetValuation(
                    require_exact_local_instrument(uow.instruments, item.instrument_id), item.price,
                )
                for item in body.candidates
            )
        return calculate_opportunity_comparison(
            snapshot, body.allocation, candidates, now=self._clock.now()
        )
