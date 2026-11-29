"""Local account funding preview with exact identities and no provider dependencies."""

from collections.abc import Awaitable, Callable
from datetime import date, datetime
from typing import Any

from application.dto.portfolio_budget import (
    PortfolioBudgetBuyInput,
    PortfolioBudgetPreviewInput,
    PortfolioCombinedBudgetInput,
    PortfolioReferenceBudgetInput,
    PortfolioSelectedAccountsInput,
    PortfolioThemeExposureInput,
)
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from application.ports.instrument_repository import InstrumentRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.services.account_service import (
    require_saved_account,
    resolve_saved_accounts,
    saved_accounts_at_date,
)
from application.services.instrument_master_service import require_exact_local_instrument
from application.services.risk_policy_service import RiskPolicyService
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError, TradingPartnerError
from domain.common.values import parse_instrument_id
from domain.instruments.models import Instrument
from domain.portfolio.budget_policy import (
    compare_budget_policy,
    compare_combined_budget_policy,
    compare_selected_theme,
)
from domain.portfolio.budget_preview import (
    BudgetBuy,
    budget_account,
    budget_valuations,
    calculate_budget_preview,
)
from domain.portfolio.budget_valuation import budget_instrument_supported
from domain.portfolio.combined_budget import (
    CombinedBudgetBuy,
    calculate_combined_budget,
    require_distinct_real_accounts,
    selected_account_budget,
)
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.published_fx import (
    REFERENCE_CURRENCIES,
    PublishedFxCoverage,
    publication_day,
)
from domain.portfolio.reference_budget import project_reference_budget
from domain.portfolio.reference_fx import ReferenceFx
from domain.portfolio.reference_holdings import project_reference_holdings
from domain.risk.models import RiskPolicy


def _budget_buy(repository: InstrumentRepository, item: PortfolioBudgetBuyInput) -> BudgetBuy:
    instrument = require_exact_local_instrument(repository, item.instrument_id)
    return BudgetBuy(instrument, item.price, item.quantity)


def _candidate_instrument(instrument: Instrument) -> dict[str, str | int]:
    return {
        "instrument_id": instrument.instrument_id,
        "symbol": instrument.symbol,
        "name": instrument.name,
        "market": instrument.market.value,
        "currency": instrument.currency,
        "asset_type": instrument.asset_type.value,
        "metadata_version": instrument.metadata_version,
    }


class PortfolioBudgetService:
    def __init__(
        self,
        snapshots: AccountSnapshotRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        clock: Clock,
        *,
        risk_policies: RiskPolicyService | None = None,
        read_fx: Callable[[], Awaitable[ReferenceFx]] | None = None,
        read_published_fx: (
            Callable[[tuple[date, ...]], Awaitable[PublishedFxCoverage]] | None
        ) = None,
        read_theme_membership: Callable[[str], dict[str, Any]] | None = None,
    ) -> None:
        self._snapshots = snapshots
        self._instruments = instruments
        self._clock = clock
        self._risk_policies = risk_policies
        self._read_fx = read_fx
        self._read_published_fx = read_published_fx
        self._read_theme_membership = read_theme_membership

    def context(
        self, through: date | None = None, include_holdings: bool = False,
    ) -> dict[str, Any]:
        now = self._clock.now()
        snapshots = saved_accounts_at_date(self._snapshots, through, now)
        accounts = [budget_account(s) for s in snapshots]
        if include_holdings:
            self._add_held_candidates(accounts, snapshots, now)
        return {
            "accounts": accounts,
            "as_of": now,
            "execution_effect": False,
            **({"through": through} if through is not None else {}),
        }

    def _add_held_candidates(
        self, accounts: list[dict[str, Any]], snapshots: tuple[AccountSnapshot, ...], now: datetime,
    ) -> None:
        scopes = []
        for snapshot in snapshots:
            ids = dict.fromkeys(
                row.instrument_id for row in snapshot.positions
                if row.side is AccountPositionSide.LONG
                and row.currency.upper() == snapshot.base_currency.upper()
                and parse_instrument_id(row.instrument_id)[0] in {AssetType.EQUITY, AssetType.ETF}
            )
            scopes.append(ids if max(snapshot.account_as_of, snapshot.fetched_at) <= now else {})
        try:
            with self._instruments() as uow:
                catalog = {
                    identity: item
                    for identity in dict.fromkeys(identity for ids in scopes for identity in ids)
                    if (item := uow.instruments.get_by_id(identity)) is not None
                    and item.instrument_id == identity and budget_instrument_supported(item)
                }
        except TradingPartnerError:
            for account in accounts:
                account["held_instruments"] = None
            return
        for account, ids in zip(accounts, scopes, strict=True):
            account["held_instruments"] = [
                _candidate_instrument(catalog[identity]) for identity in ids
                if identity in catalog and catalog[identity].currency.upper()
                == account["currency"].upper()
            ]

    async def reference_amounts(self, budget: dict[str, Any], target: str) -> dict[str, Any]:
        currency = budget["account"]["currency"]
        if (
            self._read_fx is None
            or currency not in {"USD", "CNY", "EUR", "HKD"}
            or currency == target
        ):
            raise DataContractError("Choose a different supported display currency")
        rates = await self._read_fx()
        return {
            "account": budget["account"],
            "inputs": budget["inputs"],
            "execution_effect": False,
            "currency": target,
            "rate_date": rates.rate_date,
            "observed_at": rates.observed_at,
            "usd_per_eur": rates.usd_per_eur,
            "cny_per_eur": rates.cny_per_eur,
            "hkd_per_eur": rates.hkd_per_eur,
            "amounts": {key: rates.convert(budget[key], currency, target)
                        for key in ("total_allocated", "residual_cash", "revalued_nav")},
        }

    def instruments(self, query: str, market: Market) -> dict[str, Any]:
        query = query.strip()
        if not query or len(query) > 80 or market not in {Market.US, Market.A_SHARE}:
            raise DataContractError("Provide a bounded local stock/ETF query")
        with self._instruments() as uow:
            found = (
                *uow.instruments.find_by_symbol(market, query.upper()),
                *uow.instruments.search_name(market, query, limit=20),
            )
        unique = {
            item.instrument_id: item
            for item in found
            if item.asset_type in {AssetType.EQUITY, AssetType.ETF} and item.market is market
        }
        return {
            "items": [_candidate_instrument(i) for i in list(unique.values())[:20]],
            "basis": "LOCAL_INSTRUMENT_MASTER_ONLY",
            "limit": 20,
        }

    def preview(self, body: PortfolioBudgetPreviewInput) -> dict[str, Any]:
        snapshot = require_saved_account(body, self._snapshots.get_account(body.snapshot_id))
        with self._instruments() as uow:
            buys = tuple(_budget_buy(uow.instruments, item) for item in body.items)
        now = self._clock.now()
        result = calculate_budget_preview(snapshot, buys, now=now)
        cutoff = snapshot.account_as_of if body.policy_at_snapshot else None
        policy = self._current_policy(as_of=cutoff)
        comparison = compare_budget_policy(
            snapshot,
            result,
            instrument_ids=tuple(
                dict.fromkeys(
                    (
                        *(buy.instrument.instrument_id for buy in buys),
                        *(position.instrument_id for position in snapshot.positions),
                    )
                )
            ),
            policy=policy,
            now=now,
        )
        if cutoff is not None:
            result["policy_cutoff"] = cutoff
        self._attach_comparison(result, comparison)
        return result

    def selected_accounts(
        self, body: PortfolioSelectedAccountsInput
    ) -> tuple[AccountSnapshot, ...]:
        selected = resolve_saved_accounts(self._snapshots, body.accounts)
        require_distinct_real_accounts(selected)
        return selected

    def theme_exposure(self, body: PortfolioThemeExposureInput) -> dict[str, Any]:
        snapshots = resolve_saved_accounts(self._snapshots, body.accounts)
        if len(snapshots) > 1:
            require_distinct_real_accounts(snapshots)
        instrument_ids = body.instrument_ids
        version = None
        if body.theme_version_id is not None:
            if self._read_theme_membership is None:
                raise DataContractError("Saved Theme membership is unavailable")
            version = self._read_theme_membership(body.theme_version_id)
            held = {p.instrument_id for s in snapshots for p in s.positions}
            instrument_ids = tuple(key for key in version["instrument_ids"] if key in held)
            version["unheld_instrument_ids"] = tuple(
                key for key in version["instrument_ids"] if key not in held
            )
        result = compare_selected_theme(
            snapshots, instrument_ids, policy=self._current_policy(), now=self._clock.now(),
        )
        if version is not None:
            result["theme_membership"] = version
        result["accounts"] = [
            {"snapshot_id": s.snapshot_id, "provider": s.provider.value,
             "account_ref": s.account_ref, "environment": s.environment.value,
             "account_as_of": s.account_as_of, "fetched_at": s.fetched_at}
            for s in snapshots
        ]
        return result

    async def reference_holdings(
        self, snapshots: tuple[AccountSnapshot, ...], target: str
    ) -> dict[str, Any]:
        now = self._clock.now()
        rates = await self._published_rates(snapshots, target, now)
        return project_reference_holdings(snapshots, target, rates, now=now)

    async def _published_rates(
        self, snapshots: tuple[AccountSnapshot, ...], target: str, now: datetime,
    ) -> PublishedFxCoverage:
        if target not in REFERENCE_CURRENCIES:
            raise DataContractError("Unsupported reference currency")
        days = tuple(sorted({
            publication_day(snapshot.account_as_of)
            for snapshot in snapshots
            if snapshot.base_currency.upper() in REFERENCE_CURRENCIES - {target}
            and snapshot.account_as_of <= now and snapshot.fetched_at <= now
        }))
        unavailable = PublishedFxCoverage({}, dict.fromkeys(days, "CATALOG_UNAVAILABLE"))
        if not days or self._read_published_fx is None:
            return unavailable
        try:
            return await self._read_published_fx(days)
        except TradingPartnerError:
            return unavailable

    def _resolve_buys(
        self, body: PortfolioCombinedBudgetInput | PortfolioReferenceBudgetInput,
    ) -> tuple[CombinedBudgetBuy, ...]:
        if not body.items:
            return ()
        with self._instruments() as uow:
            return tuple(
                CombinedBudgetBuy(item.snapshot_id, _budget_buy(uow.instruments, item))
                for item in body.items
            )

    def prepare_reference_budget(
        self, body: PortfolioReferenceBudgetInput,
    ) -> tuple[tuple[AccountSnapshot, ...], list[dict[str, Any]], datetime]:
        snapshots = self.selected_accounts(body)
        currencies = {s.snapshot_id: s.base_currency.upper() for s in snapshots}
        buys = self._resolve_buys(body)
        if any(currencies.get(item.snapshot_id) != item.buy.instrument.currency.upper()
               for item in buys):
            raise DataContractError("Every buy must use its selected account's native currency")
        valuations = budget_valuations(tuple(item.buy for item in buys))
        now = self._clock.now()
        policy = self._current_policy()
        accounts = []
        for snapshot in snapshots:
            local = tuple(item.buy for item in buys if item.snapshot_id == snapshot.snapshot_id)
            prices = tuple(
                value for value in valuations
                if value.instrument.currency.upper() == snapshot.base_currency.upper()
            )
            result = selected_account_budget(snapshot, local, prices, now)
            ids = tuple(dict.fromkeys(
                [value.instrument.instrument_id for value in prices]
                + [position.instrument_id for position in snapshot.positions]
            ))
            self._attach_comparison(result, compare_budget_policy(
                snapshot, result, instrument_ids=ids, policy=policy, now=now,
            ))
            accounts.append(result)
        return snapshots, accounts, now

    async def reference_budget(
        self,
        prepared: tuple[tuple[AccountSnapshot, ...], list[dict[str, Any]], datetime],
        target: str,
    ) -> dict[str, Any]:
        snapshots, accounts, now = prepared
        rates = await self._published_rates(snapshots, target, now)
        return project_reference_budget(snapshots, accounts, target, rates, now=now)

    def combined_preview(self, body: PortfolioCombinedBudgetInput) -> dict[str, Any]:
        snapshots = self.selected_accounts(body)
        buys = self._resolve_buys(body)
        now = self._clock.now()
        result = calculate_combined_budget(snapshots, buys, now=now)
        # Bind every account and aggregate comparison to the same saved version.
        policy = self._current_policy()
        instrument_ids = tuple(
            dict.fromkeys(
                (
                    *(buy.buy.instrument.instrument_id for buy in buys),
                    *(p.instrument_id for snapshot in snapshots for p in snapshot.positions),
                )
            )
        )
        for snapshot, account_result in zip(snapshots, result["accounts"], strict=True):
            account_ids = tuple(
                dict.fromkeys(
                    (
                        *(buy.buy.instrument.instrument_id for buy in buys),
                        *(p.instrument_id for p in snapshot.positions),
                    )
                )
            )
            self._attach_comparison(
                account_result,
                compare_budget_policy(
                    snapshot,
                    account_result,
                    instrument_ids=account_ids,
                    policy=policy,
                    now=now,
                ),
            )
        self._attach_comparison(
            result,
            compare_combined_budget_policy(
                result, instrument_ids=instrument_ids, policy=policy, now=now
            ),
        )
        return result

    def _current_policy(self, *, as_of: datetime | None = None) -> RiskPolicy | None:
        policy = None
        if self._risk_policies is not None:
            try:
                policy = (
                    self._risk_policies.get_current(as_of=as_of) if as_of is not None
                    else self._risk_policies.get_current()
                )
            except TradingPartnerError as error:
                if error.code not in {
                    "RISK_POLICY_NOT_FOUND",
                    "DATA_CONTRACT_ERROR",
                    "PERSISTENCE_ERROR",
                }:
                    raise
                # Known absence or malformed persisted policy does not erase the
                # usable budget. Unrelated failures remain real errors.
                policy = None
        return policy

    @staticmethod
    def _attach_comparison(result: dict[str, Any], comparison: dict[str, Any]) -> None:
        result["policy_comparison"] = comparison
        result["warning_codes"] = list(
            dict.fromkeys(
                (
                    *result["warning_codes"],
                    *comparison["warning_codes"],
                )
            )
        )
