"""Historical correlation and turnover for positions in a saved account snapshot."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, localcontext
from itertools import combinations
from typing import Any

from application.dto.note_relative_strength import (
    HeldCombinedPortfolioRiskInput,
    HeldLiquidityInput,
    HeldOrderBookInput,
    HeldPairRiskInput,
    HeldPortfolioRiskInput,
)
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSession, MarketSessionCalendar
from application.services.account_cash_flow_coverage import sum_ledger_amounts
from application.services.account_service import resolve_saved_accounts
from application.services.note_relative_strength_service import (
    AdjustedCloseGroup,
    AdjustedClosePair,
    last_complete_sessions,
)
from application.services.portfolio_risk_calculator import (
    ALGORITHM_VERSION,
    PortfolioRiskCalculator,
)
from application.services.risk_policy_service import RiskPolicyService
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError, RiskPolicyNotFound, TradingPartnerError
from domain.common.values import parse_instrument_id
from domain.instruments.models import Instrument
from domain.portfolio.combined_budget import require_distinct_real_accounts
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.liquidity import (
    LIQUIDITY_SESSIONS,
    ReportedDailyTurnover,
    ReportedOrderBook,
    displayed_sale,
)
from domain.portfolio.models import AccountPosition, AccountSnapshot
from domain.portfolio.position_preview import positions_complete
from domain.risk.models import RiskPolicy


@dataclass(frozen=True, slots=True)
class HeldPairScope:
    body: HeldPairRiskInput
    snapshot_as_of: datetime
    as_of: datetime
    first: Instrument
    second: Instrument
    policy: RiskPolicy | None


@dataclass(frozen=True, slots=True)
class HeldPortfolioScope:
    body: HeldPortfolioRiskInput | HeldCombinedPortfolioRiskInput
    snapshots: tuple[AccountSnapshot, ...]
    as_of: datetime
    market: Market
    currency: str
    instruments: tuple[Instrument, ...]
    market_values: dict[str, Decimal | None]
    position_sources: dict[str, list[tuple[str, AccountPosition]]]
    excluded: tuple[tuple[str, AccountPosition], ...]
    policy: RiskPolicy | None


@dataclass(frozen=True, slots=True)
class HeldLiquidityScope:
    body: HeldLiquidityInput
    snapshot_as_of: datetime
    as_of: datetime
    instrument: Instrument
    market_value: Decimal | None
    policy: RiskPolicy | None


class HeldPositionRiskService:
    def __init__(
        self,
        snapshots: AccountSnapshotRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        clock: Clock,
        policies: RiskPolicyService,
        read_pair: Callable[
            [Instrument, Instrument, int, datetime], Awaitable[AdjustedClosePair]
        ],
        *,
        read_group: Callable[
            [tuple[Instrument, ...], Market, int, datetime], Awaitable[AdjustedCloseGroup]
        ] | None = None,
        us_calendar: MarketSessionCalendar | None = None,
        read_turnover: Callable[
            [Instrument, tuple[MarketSession, ...]], Awaitable[ReportedDailyTurnover]
        ] | None = None,
        read_order_book: Callable[[Instrument], Awaitable[ReportedOrderBook]] | None = None,
    ) -> None:
        self._snapshots, self._instruments, self._clock = snapshots, instruments, clock
        self._policies, self._read_pair = policies, read_pair
        self._read_group = read_group
        self._us_calendar, self._read_turnover = us_calendar, read_turnover
        self._read_order_book = read_order_book
        self._calculator = PortfolioRiskCalculator()

    def _snapshot(self, snapshot_id: str, now: datetime) -> AccountSnapshot:
        snapshot = self._snapshots.get_account(snapshot_id)
        if (
            snapshot is None or snapshot.snapshot_id != snapshot_id
            or max(snapshot.account_as_of, snapshot.fetched_at) > now
        ):
            raise DataContractError("The exact saved account snapshot is unavailable")
        return snapshot

    def _policy(self, now: datetime) -> RiskPolicy | None:
        try:
            policy = self._policies.get_current()
        except RiskPolicyNotFound:
            return None
        return policy if policy.created_at <= now else None

    def prepare(self, body: HeldPairRiskInput) -> HeldPairScope:
        now = self._clock.now()
        snapshot = self._snapshot(body.snapshot_id, now)
        with self._instruments() as uow:
            first = uow.instruments.get_by_id(body.instrument_id)
            second = uow.instruments.get_by_id(body.benchmark_id)
        held = {
            (position.instrument_id, position.currency)
            for position in snapshot.positions
            if position.side is AccountPositionSide.LONG and position.quantity > 0
        }
        if (
            first is None or second is None or first.instrument_id == second.instrument_id
            or (first.instrument_id, first.currency) not in held
            or (second.instrument_id, second.currency) not in held
        ):
            raise DataContractError("Select two distinct long holdings in the same saved snapshot")
        return HeldPairScope(body, snapshot.account_as_of, now, first, second, self._policy(now))

    async def compare(self, scope: HeldPairScope) -> dict[str, Any]:
        history = await self._read_pair(scope.first, scope.second, scope.body.window, scope.as_of)
        metric = (
            self._calculator.calculate(
                instrument_id=scope.first.instrument_id,
                benchmark_instrument_id=scope.second.instrument_id,
                instrument_closes=history.closes[0],
                benchmark_closes=history.closes[1],
            )
            if history.closes is not None else None
        )
        correlation = metric.correlation if metric is not None else None
        policy = scope.policy
        return {
            "scope": scope.body.model_dump(mode="json"),
            "snapshot_as_of": scope.snapshot_as_of,
            "market_evidence": history.data,
            "correlation": correlation,
            "aligned_observations": metric.aligned_observations if metric is not None else None,
            "missing_reason": metric.missing_reason if metric is not None else (
                "Both holdings require the same complete adjusted-close window"
            ),
            "algorithm_version": ALGORITHM_VERSION,
            "policy": {
                "policy_id": policy.policy_id,
                "version": policy.version,
                "created_at": policy.created_at,
                "system_default": policy.is_system_default,
                "max_absolute": policy.correlation_max_absolute,
                "above_limit": (
                    abs(correlation) > policy.correlation_max_absolute
                    if correlation is not None else None
                ),
            } if policy is not None else None,
            "execution_effect": False,
        }

    def prepare_portfolio(
        self, body: HeldPortfolioRiskInput | HeldCombinedPortfolioRiskInput,
    ) -> HeldPortfolioScope:
        now = self._clock.now()
        if isinstance(body, HeldCombinedPortfolioRiskInput):
            snapshots = resolve_saved_accounts(self._snapshots, body.accounts)
            require_distinct_real_accounts(snapshots)
            if any(s.fetched_at > now for s in snapshots):
                raise DataContractError("All account snapshots must be available at the cutoff")
        else:
            snapshots = (self._snapshot(body.snapshot_id, now),)
        market = Market(body.market)
        currency = "USD" if market is Market.US else "CNY"
        positions: dict[str, list[tuple[str, AccountPosition]]] = {}
        excluded = []
        for snapshot in snapshots:
            for row in snapshot.positions:
                asset_type, position_market, _ = parse_instrument_id(row.instrument_id)
                source = (snapshot.snapshot_id, row)
                if (
                    position_market is not market
                    or asset_type not in {AssetType.EQUITY, AssetType.ETF}
                    or row.currency != currency or row.side is not AccountPositionSide.LONG
                ):
                    excluded.append(source)
                else:
                    positions.setdefault(row.instrument_id, []).append(source)
        if not 2 <= len(positions) <= 16:
            raise DataContractError("The selected market requires 2 to 16 eligible Instruments")
        instruments = []
        with self._instruments() as uow:
            for identity in sorted(positions):
                instrument = uow.instruments.get_by_id(identity)
                if (
                    instrument is not None and instrument.instrument_id == identity
                    and instrument.market is market and instrument.currency == currency
                    and instrument.asset_type in {AssetType.EQUITY, AssetType.ETF}
                ):
                    instruments.append(instrument)
        values = {}
        for identity, rows in sorted(positions.items()):
            known = [
                row.market_value for _, row in rows
                if row.market_value is not None and row.market_value > 0
            ]
            values[identity] = sum_ledger_amounts(known) if len(known) == len(rows) else None
        return HeldPortfolioScope(
            body, snapshots, now, market, currency,
            tuple(instruments), values, positions, tuple(excluded), self._policy(now),
        )

    async def compare_portfolio(self, scope: HeldPortfolioScope) -> dict[str, Any]:
        if self._read_group is None:
            raise DataContractError("Portfolio correlation is unavailable on this host")
        history = await self._read_group(
            scope.instruments, scope.market, scope.body.window, scope.as_of,
        )
        policy = scope.policy
        limit = policy.correlation_max_absolute if policy is not None else None
        incomplete_snapshots = [
            snapshot.snapshot_id for snapshot in scope.snapshots
            if not positions_complete(snapshot)
            or (snapshot.degraded and not snapshot.warning_codes)
            or any(not positions_complete(snapshot, instrument) for instrument in scope.instruments)
        ]
        rows: list[dict[str, Any]] = []
        with localcontext() as ctx:
            ctx.prec = 80
            total_weight = evaluated_weight = weighted_sum = breach_weight = Decimal(0)
            for first, second in combinations(scope.market_values, 2):
                a, b = scope.market_values[first], scope.market_values[second]
                weight = a * b if a is not None and b is not None else None
                first_closes, second_closes = history.closes.get(first), history.closes.get(second)
                metric = self._calculator.calculate(
                    instrument_id=first, benchmark_instrument_id=second,
                    instrument_closes=first_closes, benchmark_closes=second_closes,
                ) if first_closes is not None and second_closes is not None else None
                correlation = metric.correlation if metric is not None else None
                above = (
                    abs(correlation) > limit
                    if correlation is not None and limit is not None else None
                )
                if weight is not None:
                    total_weight += weight
                    if correlation is not None:
                        evaluated_weight += weight
                        weighted_sum += weight * correlation
                        if above:
                            breach_weight += weight
                rows.append({
                    "instrument_ids": (first, second), "correlation": correlation,
                    "above_limit": above, "market_value_product": weight,
                    "missing_reason": metric.missing_reason if metric is not None else
                    "Complete adjusted closes are required for both holdings",
                })
            complete_values = not incomplete_snapshots and all(
                value is not None for value in scope.market_values.values()
            )
            full = complete_values and all(row["correlation"] is not None for row in rows)
            weighted_correlation = weighted_sum / total_weight if full else None
            above_weight = (
                breach_weight * 100 / total_weight if full and limit is not None else None
            )
            coverage = evaluated_weight * 100 / total_weight if complete_values else None
        return {
            "scope": scope.body.model_dump(mode="json"),
            "snapshot_as_of": (
                scope.snapshots[0].account_as_of if len(scope.snapshots) == 1 else None
            ),
            "accounts": [
                {
                    "snapshot_id": snapshot.snapshot_id, "account_ref": snapshot.account_ref,
                    "provider": snapshot.provider.value, "environment": snapshot.environment.value,
                    "account_as_of": snapshot.account_as_of, "fetched_at": snapshot.fetched_at,
                } for snapshot in scope.snapshots
            ],
            "position_sources": {
                identity: [
                    {"snapshot_id": snapshot_id, "market_value": row.market_value}
                    for snapshot_id, row in positions
                ] for identity, positions in scope.position_sources.items()
            },
            "currency": scope.currency, "market_values": scope.market_values,
            "incomplete_position_snapshots": incomplete_snapshots,
            "weighted_correlation": weighted_correlation,
            "above_limit_pair_weight_percent": above_weight,
            "evaluated_pair_weight_percent": coverage, "pairs": rows,
            "market_evidence": history.evidence, "algorithm_version": ALGORITHM_VERSION,
            "basis": "SIGNED_PEARSON_WEIGHTED_BY_DISTINCT_HOLDING_VALUE_PRODUCTS",
            "excluded_positions": [
                {
                    "instrument_id": item.instrument_id,
                    "snapshot_id": snapshot_id,
                    "currency": item.currency,
                    "side": item.side.value,
                } for snapshot_id, item in scope.excluded
            ],
            "policy": {
                "version": policy.version, "max_absolute": limit,
                "system_default": policy.is_system_default,
            } if policy is not None else None,
            "execution_effect": False,
        }

    def prepare_liquidity(self, body: HeldLiquidityInput) -> HeldLiquidityScope:
        now = self._clock.now()
        snapshot = self._snapshot(body.snapshot_id, now)
        with self._instruments() as uow:
            instrument = uow.instruments.get_by_id(body.instrument_id)
        if (
            instrument is None or instrument.instrument_id != body.instrument_id
            or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF}
            or instrument.market is not Market.US or instrument.currency != "USD"
        ):
            raise DataContractError("Select an exact saved USD US stock or ETF")
        positions = [
            position for position in snapshot.positions
            if position.instrument_id == instrument.instrument_id and position.currency == "USD"
            and position.side is AccountPositionSide.LONG
        ]
        if len(positions) != 1:
            raise DataContractError("A unique saved long position is required")
        if (
            isinstance(body, HeldOrderBookInput) and body.sell_quantity is not None
            and not 0 < Decimal(body.sell_quantity) <= positions[0].quantity
        ):
            raise DataContractError("Share quantity must be positive and within the saved holding")
        return HeldLiquidityScope(
            body, snapshot.account_as_of, now, instrument, positions[0].market_value,
            self._policy(now),
        )

    async def order_book(self, scope: HeldLiquidityScope) -> dict[str, Any]:
        result: dict[str, Any] = {
            "scope": scope.body.model_dump(mode="json", exclude_none=True),
            "snapshot_as_of": scope.snapshot_as_of,
            "currency": scope.instrument.currency, "book": None, "execution_effect": False,
        }
        if self._us_calendar is None or self._read_order_book is None:
            return {**result, "gap": "Order book is unavailable on this host"}
        try:
            session = self._us_calendar.session_at(scope.as_of)
            if (
                session is None or session.open_at is None
                or not session.open_at <= scope.as_of < session.close_at
            ):
                return {**result, "gap": "Order book is available during regular US trading hours"}
            book = await self._read_order_book(scope.instrument)
            if (
                book.instrument_id != scope.instrument.instrument_id
                or book.currency != scope.instrument.currency
                or not scope.as_of <= book.fetched_at <= self._clock.now()
                or book.fetched_at >= session.close_at
            ):
                raise DataContractError("Order book does not match the selected holding or session")
        except (TradingPartnerError, ValueError, KeyError, OverflowError):
            return {**result, "gap": "Displayed order book could not be verified"}
        bid, ask = book.bids[0][0] if book.bids else None, book.asks[0][0] if book.asks else None
        result["book"] = {
            "source": book.source.value, "report": "OpenD NORMAL order book",
            "fetched_at": book.fetched_at, "source_as_of": None,
            "spread": ask - bid if bid is not None and ask is not None and bid <= ask else None,
            "bids": book.bids, "asks": book.asks,
        }
        if isinstance(scope.body, HeldOrderBookInput) and scope.body.sell_quantity is not None:
            sale = displayed_sale(book, Decimal(scope.body.sell_quantity))
            if sale is None:
                result["gap"] = "A sale scenario requires displayed bids and an uncrossed book"
            else:
                result["book"]["sale"] = sale
        return result

    async def liquidity(self, scope: HeldLiquidityScope) -> dict[str, Any]:
        policy = scope.policy
        limit = policy.liquidity_participation_max_percent if policy is not None else None
        value = scope.market_value
        result: dict[str, Any] = {
            "scope": scope.body.model_dump(mode="json"), "snapshot_as_of": scope.snapshot_as_of,
            "as_of": scope.as_of, "currency": "USD", "market_value": value,
            "market_evidence": None, "average_daily_turnover": None, "participation_percent": None,
            "above_limit": None, "policy": {
                "version": policy.version, "policy_id": policy.policy_id,
                "system_default": policy.is_system_default, "limit_percent": limit,
            } if policy is not None else None,
            "execution_effect": False,
        }
        if self._read_turnover is None or self._us_calendar is None:
            return {**result, "gap": "Regular-session turnover is unavailable on this host"}
        try:
            sessions = last_complete_sessions(
                self._us_calendar, Market.US, scope.as_of, LIQUIDITY_SESSIONS,
            )
            history = await self._read_turnover(scope.instrument, sessions)
        except (TradingPartnerError, ValueError, KeyError, IndexError, OverflowError):
            return {**result, "gap": "Complete regular-session turnover could not be verified"}
        if (
            history.instrument_id != scope.instrument.instrument_id or history.currency != "USD"
            or not scope.as_of <= history.fetched_at <= self._clock.now()
            or tuple(time for time, _ in history.sessions) != tuple(s.close_at for s in sessions)
            or any(not amount.is_finite() or amount < 0 for _, amount in history.sessions)
        ):
            return {**result, "gap": "Complete regular-session turnover could not be verified"}
        total = sum_ledger_amounts([amount for _, amount in history.sessions])
        result["market_evidence"] = {
            "source": history.source.value, "report": "RequestHistoryKL K_1M RTH turnover",
            "fetched_at": history.fetched_at, "start_date": sessions[0].session_date,
            "end_date": sessions[-1].session_date, "sessions": [
                {"date": session.session_date, "close_at": closed, "turnover": amount}
                for session, (closed, amount) in zip(sessions, history.sessions, strict=True)
            ],
        }
        with localcontext() as ctx:
            ctx.prec = max(
                50, len(total.as_tuple().digits) + 4
                + (len(limit.as_tuple().digits) if limit is not None else 0),
                len(value.as_tuple().digits) + 6 if value is not None else 0,
            )
            result["average_daily_turnover"] = total / len(sessions)
            if total <= 0 or value is None or value <= 0:
                return {**result, "gap": "Positive saved market value and turnover are required"}
            numerator = value * 100 * len(sessions)
            result["participation_percent"] = numerator / total
            result["above_limit"] = numerator > total * limit if limit is not None else None
        return result
