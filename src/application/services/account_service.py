"""Read-only account refresh and durable snapshot queries."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, time

from application.dto.portfolio_budget import PortfolioBudgetAccountInput
from application.ports.account_provider import AccountProvider
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from domain.common.enums import DataCategory, VendorId
from domain.common.errors import (
    AccountSnapshotNotFound,
    DataContractError,
    ProviderNotConfigured,
    TradingPartnerError,
)
from domain.common.time import require_aware_datetime
from domain.portfolio.models import AccountSnapshot


def require_saved_account(
    account: PortfolioBudgetAccountInput, snapshot: AccountSnapshot | None,
) -> AccountSnapshot:
    if snapshot is None or (
        snapshot.snapshot_id, snapshot.provider, snapshot.environment, snapshot.account_ref,
    ) != (account.snapshot_id, account.provider, account.environment, account.account_ref):
        raise DataContractError("The exact saved account identity is unavailable")
    return snapshot


def resolve_saved_accounts(
    repository: AccountSnapshotRepository, accounts: tuple[PortfolioBudgetAccountInput, ...],
) -> tuple[AccountSnapshot, ...]:
    saved = repository.get_accounts(tuple(account.snapshot_id for account in accounts))
    return tuple(
        require_saved_account(account, saved.get(account.snapshot_id)) for account in accounts
    )


def saved_accounts_at_date(
    repository: AccountSnapshotRepository, through: date | None, now: datetime,
) -> tuple[AccountSnapshot, ...]:
    if through is None:
        return repository.latest_accounts()
    if through > now.astimezone(UTC).date():
        raise DataContractError("Choose today or an earlier UTC snapshot date")
    cutoff = min(now, datetime.combine(through, time.max, UTC))
    return repository.latest_accounts(visible_through=cutoff)


@dataclass(frozen=True, slots=True)
class AccountRefreshResult:
    snapshots: tuple[AccountSnapshot, ...]
    warning_codes: tuple[str, ...]

    @property
    def degraded(self) -> bool:
        return bool(self.warning_codes) or any(item.degraded for item in self.snapshots)


class AccountService:
    def __init__(
        self,
        providers: Mapping[VendorId, AccountProvider],
        repository: AccountSnapshotRepository,
        clock: Clock,
        *,
        default_order: tuple[VendorId, ...] = (
            VendorId.SCHWAB,
            VendorId.MOOMOO,
            VendorId.MANUAL_CSV,
        ),
    ) -> None:
        self._providers = dict(providers)
        self._repository = repository
        self._clock = clock
        self._default_order = default_order

    async def refresh(
        self,
        *,
        providers: tuple[VendorId, ...] = (),
        as_of: datetime | None = None,
    ) -> AccountRefreshResult:
        cutoff = as_of or self._clock.now()
        require_aware_datetime(cutoff, field_name="as_of")
        if cutoff > self._clock.now():
            raise DataContractError("as_of must not be in the future")
        selected = providers or self._default_order
        if len(selected) != len(set(selected)):
            raise DataContractError("providers must be unique")

        snapshots: list[AccountSnapshot] = []
        warnings: list[str] = []
        failures: list[TradingPartnerError] = []
        configured = 0
        for vendor in selected:
            adapter = self._providers.get(vendor)
            if adapter is None or not adapter.is_configured():
                warnings.append(f"{vendor.value.upper()}_NOT_CONFIGURED")
                continue
            configured += 1
            try:
                result = await adapter.get_account_snapshots(as_of=cutoff)
                if (
                    result.meta.vendor is not vendor
                    or result.meta.category is not DataCategory.ACCOUNT
                ):
                    raise DataContractError("account provider metadata does not match adapter")
                if not result.value:
                    warnings.append(f"{vendor.value.upper()}_NO_ACCOUNTS")
                for snapshot in result.value:
                    if snapshot.provider is not vendor:
                        raise DataContractError("account snapshot provider does not match adapter")
                    snapshots.append(self._repository.append_account(snapshot))
            except TradingPartnerError as exc:
                failures.append(exc)
                warnings.append(f"{vendor.value.upper()}_READ_FAILED")

        if not snapshots and failures:
            raise failures[0]
        if configured == 0:
            raise ProviderNotConfigured("No account provider is configured")
        return AccountRefreshResult(tuple(snapshots), tuple(dict.fromkeys(warnings)))

    def get_snapshots(self, snapshot_ids: tuple[str, ...] = ()) -> tuple[AccountSnapshot, ...]:
        if not snapshot_ids:
            latest = self._repository.latest_accounts()
            if not latest:
                raise AccountSnapshotNotFound("No durable account snapshot exists")
            return latest
        if len(snapshot_ids) != len(set(snapshot_ids)):
            raise DataContractError("account snapshot ids must be unique")
        saved = self._repository.get_accounts(snapshot_ids)
        resolved: list[AccountSnapshot] = []
        for snapshot_id in snapshot_ids:
            snapshot = saved.get(snapshot_id)
            if snapshot is None:
                raise AccountSnapshotNotFound(
                    "Account snapshot was not found", details={"snapshot_id": snapshot_id}
                )
            resolved.append(snapshot)
        return tuple(resolved)
