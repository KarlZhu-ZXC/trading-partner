"""SQLAlchemy append-only account and portfolio snapshot repository."""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import asdict
from datetime import UTC, datetime
from decimal import Decimal
from itertools import batched

from sqlalchemy import Integer, and_, func, literal_column, select, tuple_
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from domain.common.enums import VendorId
from domain.common.errors import PersistenceError
from domain.common.time import require_aware_datetime
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountOpenOrderSide,
    AccountOpenOrderStatus,
    AccountPositionSide,
)
from domain.portfolio.models import (
    AccountFundsDetails,
    AccountNativeCash,
    AccountOpenOrder,
    AccountPosition,
    AccountSnapshot,
    PortfolioExposure,
    PortfolioSnapshot,
)
from infrastructure.persistence.orm import (
    AccountPositionRow,
    AccountSnapshotRow,
    PortfolioSnapshotRow,
)


def _number(value: Decimal | None) -> str | None:
    return None if value is None else str(value)


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _fingerprint(value: object) -> str:
    encoded = json.dumps(value, ensure_ascii=True, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(encoded.encode()).hexdigest()


def _fact_json(value: object) -> object:
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat()
    if isinstance(value, Decimal):
        # Decimal.normalize() can round long coefficients under the caller's context.
        if not value:
            return "0"
        sign, digits, exponent = value.as_tuple()
        coefficient = "".join(map(str, digits))
        significant = coefficient.rstrip("0")
        return [sign, significant, int(exponent) + len(coefficient) - len(significant)]
    raise TypeError("Unsupported account snapshot fact")


def _account_facts(snapshot: AccountSnapshot) -> str:
    facts = asdict(snapshot)
    del facts["snapshot_id"], facts["fetched_at"]
    facts["positions"] = sorted(facts["positions"], key=lambda row: row["instrument_id"])
    for row in facts["open_orders"]:
        if not row["single_limit_verified"]:
            del row["single_limit_verified"]
    facts["open_orders"] = sorted(
        json.dumps(row, sort_keys=True, default=_fact_json) for row in facts["open_orders"]
    )
    facts["warning_codes"] = sorted(facts["warning_codes"])
    if facts["funds_details"] is None:
        del facts["funds_details"]
    else:
        facts["funds_details"]["native_cash"] = sorted(
            facts["funds_details"]["native_cash"], key=lambda row: row["currency"],
        )
    return json.dumps(facts, separators=(",", ":"), sort_keys=True, default=_fact_json)


def _orders(value: tuple[AccountOpenOrder, ...]) -> str:
    return json.dumps(
        [
            {
                "provider_order_id": item.provider_order_id,
                "instrument_id": item.instrument_id,
                "side": item.side.value,
                "status": item.status.value,
                "quantity": str(item.quantity),
                "filled_quantity": str(item.filled_quantity),
                "filled_quantity_reported": item.filled_quantity_reported,
                **({"single_limit_verified": True} if item.single_limit_verified else {}),
                "limit_price": _number(item.limit_price),
                "submitted_at": item.submitted_at.isoformat() if item.submitted_at else None,
            }
            for item in value
        ],
        ensure_ascii=True,
        separators=(",", ":"),
        sort_keys=True,
    )


def _integrity_diagnostic(
    exc: IntegrityError,
    *,
    entity: str,
) -> tuple[str, str, bool]:
    """Classify only known constraint names; never expose raw SQL or values."""
    raw = str(exc.orig).lower()
    if entity == "account_snapshot":
        if "account_snapshots.snapshot_id" in raw:
            return "account snapshot id conflict", "snapshot_id", True
        if "account_snapshots.fingerprint" in raw:
            return (
                "account snapshot fingerprint conflict is not yet visible",
                "fingerprint_concurrent_insert",
                True,
            )
        if "account_positions.snapshot_id, account_positions.instrument_id" in raw:
            return "account position identity conflict", "position_identity", False
        if "ck_account_snapshots_degraded" in raw:
            return "account snapshot validation constraint failed", "check_constraint", False
        if "foreign key constraint failed" in raw:
            return "account snapshot relational integrity failed", "foreign_key", False
        return "account snapshot integrity constraint failed", "unknown_integrity", False
    if "portfolio_snapshots.portfolio_snapshot_id" in raw:
        return "portfolio snapshot id conflict", "snapshot_id", True
    if "portfolio_snapshots.fingerprint" in raw:
        return (
            "portfolio snapshot fingerprint conflict is not yet visible",
            "fingerprint_concurrent_insert",
            True,
        )
    if "ck_portfolio_snapshots_degraded" in raw:
        return "portfolio snapshot validation constraint failed", "check_constraint", False
    if "foreign key constraint failed" in raw:
        return "portfolio snapshot relational integrity failed", "foreign_key", False
    return "portfolio snapshot integrity constraint failed", "unknown_integrity", False


def _persistence_integrity_error(
    exc: IntegrityError,
    *,
    entity: str,
) -> PersistenceError:
    message, conflict_type, retryable = _integrity_diagnostic(exc, entity=entity)
    return PersistenceError(
        message,
        details={"entity": entity, "conflict_type": conflict_type},
        retryable=retryable,
    )


def latest_account_snapshot_ids(
    session: Session, *, visible_through: datetime | None = None, as_of: datetime | None = None,
    providers: tuple[VendorId, ...] = (), account_refs: tuple[str, ...] = (),
) -> tuple[str, ...]:
    if visible_through is not None:
        require_aware_datetime(visible_through, field_name="visible_through")
    if as_of is not None:
        require_aware_datetime(as_of, field_name="as_of")
    # A statement can be corrected after its period ends. Select facts by
    # source time, then enforce the separate observation deadline to the microsecond.
    model = AccountSnapshotRow
    query = select(
        model.provider, model.environment, model.account_ref, model.account_as_of,
        model.fetched_at, model.snapshot_id, literal_column("rowid", Integer).label("arrival"),
    )
    if providers:
        query = query.where(model.provider.in_(provider.value for provider in providers))
    if account_refs:
        query = query.where(model.account_ref.in_(account_refs))
    rows = session.execute(query.execution_options(yield_per=512))
    latest: dict[tuple[str, str, str], tuple[datetime, datetime, int, str]] = {}
    for row in rows:
        identity = (row.provider, row.environment, row.account_ref)
        rank = (
            datetime.fromisoformat(row.account_as_of),
            datetime.fromisoformat(row.fetched_at),
            row.arrival,
            row.snapshot_id,
        )
        if as_of is not None and rank[0] > as_of:
            continue
        if visible_through is not None and max(rank[0], rank[1]) > visible_through:
            continue
        if identity not in latest or rank > latest[identity]:
            latest[identity] = rank
    ranked = sorted(latest, key=latest.__getitem__, reverse=True)
    ranked.sort(key=lambda scope: scope[2])
    return tuple(latest[scope][3] for scope in ranked)


class SqlAlchemyAccountSnapshotRepository:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def append_account(self, snapshot: AccountSnapshot) -> AccountSnapshot:
        facts = _account_facts(snapshot)
        fingerprint = "v2:" + _fingerprint([facts, _fact_json(snapshot.fetched_at)])
        try:
            with Session(self._engine) as session, session.begin():
                # Serialize the replay check with the append. Two observations of
                # unchanged facts can arrive concurrently with different fetch times.
                if self._engine.dialect.name == "sqlite":
                    session.connection().exec_driver_sql("BEGIN IMMEDIATE")
                existing = self._account_replay(session, snapshot, facts)
                if existing is not None:
                    return existing
                session.add(
                    AccountSnapshotRow(
                        snapshot_id=snapshot.snapshot_id,
                        fingerprint=fingerprint,
                        account_ref=snapshot.account_ref,
                        provider=snapshot.provider.value,
                        environment=snapshot.environment.value,
                        base_currency=snapshot.base_currency,
                        account_as_of=snapshot.account_as_of.isoformat(),
                        fetched_at=snapshot.fetched_at.isoformat(),
                        cash=_number(snapshot.cash),
                        buying_power=_number(snapshot.buying_power),
                        net_assets=_number(snapshot.net_assets),
                        margin_used=_number(snapshot.margin_used),
                        funds_details_json=json.dumps(
                            asdict(snapshot.funds_details), default=str, separators=(",", ":"),
                        ) if snapshot.funds_details is not None else None,
                        open_orders_json=_orders(snapshot.open_orders),
                        degraded=int(snapshot.degraded),
                        warning_codes_json=json.dumps(snapshot.warning_codes),
                    )
                )
                # These append-only rows deliberately have no ORM relationship.
                # Flush the parent so SQLite cannot insert positions before it.
                session.flush()
                session.add_all(
                    [
                        AccountPositionRow(
                            snapshot_id=snapshot.snapshot_id,
                            instrument_id=item.instrument_id,
                            side=item.side.value,
                            quantity=str(item.quantity),
                            sellable_quantity=_number(item.sellable_quantity),
                            average_cost=_number(item.average_cost),
                            diluted_cost=_number(item.diluted_cost),
                            market_price=_number(item.market_price),
                            market_price_at=item.market_price_at.isoformat()
                            if item.market_price_at
                            else None,
                            market_value=_number(item.market_value),
                            unrealized_pnl=_number(item.unrealized_pnl),
                            realized_pnl=_number(item.realized_pnl),
                            currency=item.currency,
                        )
                        for item in snapshot.positions
                    ]
                )
            return snapshot
        except IntegrityError as exc:
            with Session(self._engine) as session:
                existing = self._account_replay(session, snapshot, facts)
                if existing is not None:
                    return existing
            raise _persistence_integrity_error(exc, entity="account_snapshot") from None

    def _account_replay(
        self,
        session: Session,
        snapshot: AccountSnapshot,
        facts: str,
    ) -> AccountSnapshot | None:
        by_id = session.get(AccountSnapshotRow, snapshot.snapshot_id)
        if by_id is not None:
            existing = self._account(session, by_id)
            if _account_facts(existing) == facts:
                return existing
            raise PersistenceError(
                "account snapshot id conflict",
                details={"entity": "account_snapshot", "conflict_type": "snapshot_id"},
                retryable=True,
            )
        # Old fingerprints omit cash and orders. Inspect the saved facts, including
        # legacy offset timestamps. SQLite's coarse date comparison only narrows
        # the candidates; aware instants below retain all six fractional digits.
        query = select(AccountSnapshotRow, literal_column("rowid", Integer).label("arrival")).where(
            AccountSnapshotRow.account_ref == snapshot.account_ref,
            AccountSnapshotRow.provider == snapshot.provider.value,
            AccountSnapshotRow.environment == snapshot.environment.value,
            func.julianday(AccountSnapshotRow.account_as_of)
            == func.julianday(snapshot.account_as_of.isoformat()),
        )
        preceding: tuple[datetime, int, AccountSnapshotRow] | None = None
        for row, arrival in session.execute(query):
            fetched = datetime.fromisoformat(row.fetched_at)
            if (
                datetime.fromisoformat(row.account_as_of) != snapshot.account_as_of
                or fetched > snapshot.fetched_at
            ):
                continue
            if fetched == snapshot.fetched_at:
                existing = self._account(session, row)
                if _account_facts(existing) == facts:
                    return existing
            if preceding is None or (fetched, arrival) > preceding[:2]:
                preceding = (fetched, arrival, row)
        if preceding is not None:
            existing = self._account(session, preceding[2])
            if _account_facts(existing) == facts:
                return existing
        return None

    def get_account(self, snapshot_id: str) -> AccountSnapshot | None:
        with Session(self._engine) as session:
            row = session.get(AccountSnapshotRow, snapshot_id)
            return None if row is None else self._account(session, row)

    def get_accounts(self, snapshot_ids: tuple[str, ...]) -> dict[str, AccountSnapshot]:
        with Session(self._engine) as session:
            return self._accounts_by_id(session, snapshot_ids)

    @classmethod
    def _accounts_by_id(
        cls, session: Session, snapshot_ids: Iterable[str],
    ) -> dict[str, AccountSnapshot]:
        accounts: dict[str, AccountSnapshot] = {}
        for ids in batched(snapshot_ids, 400, strict=False):
            rows = session.scalars(
                select(AccountSnapshotRow).where(AccountSnapshotRow.snapshot_id.in_(ids))
            )
            for snapshot in cls._accounts(session, rows):
                accounts[snapshot.snapshot_id] = snapshot
        return accounts

    def latest_accounts(
        self, *, visible_through: datetime | None = None, as_of: datetime | None = None,
        providers: tuple[VendorId, ...] = (), account_refs: tuple[str, ...] = (),
    ) -> tuple[AccountSnapshot, ...]:
        with Session(self._engine) as session:
            ids = latest_account_snapshot_ids(
                session, visible_through=visible_through, as_of=as_of,
                providers=providers, account_refs=account_refs,
            )
            by_id = self._accounts_by_id(session, ids)
            return tuple(by_id[key] for key in ids)

    def list_account_history(
        self,
        *,
        account_ref: str,
        start: datetime,
        end: datetime,
        provider: VendorId | None = None,
    ) -> tuple[AccountSnapshot, ...]:
        scope = AccountSnapshotRow.account_ref == account_ref
        if provider is not None:
            scope = and_(scope, AccountSnapshotRow.provider == provider.value)
        return self._list_account_history(scope, start, end)

    def list_account_histories(
        self, *, account_keys: tuple[tuple[VendorId, str], ...], start: datetime, end: datetime,
    ) -> tuple[AccountSnapshot, ...]:
        # Match pairs so the same reference at another broker never enters the read.
        identities = tuple(dict.fromkeys((provider.value, ref) for provider, ref in account_keys))
        histories = (
            row
            for keys in batched(identities, 400, strict=False)
            for row in self._list_account_history(
                tuple_(AccountSnapshotRow.provider, AccountSnapshotRow.account_ref).in_(keys),
                start, end,
            )
        )
        return tuple(sorted(histories, key=lambda row: (row.account_as_of, row.fetched_at)))

    def _list_account_history(
        self, scope: ColumnElement[bool], start: datetime, end: datetime,
    ) -> tuple[AccountSnapshot, ...]:
        statement = select(AccountSnapshotRow).where(
            scope,
            func.julianday(AccountSnapshotRow.account_as_of).between(
                func.julianday(start.isoformat()), func.julianday(end.isoformat())
            ),
        )
        with Session(self._engine) as session:
            rows = session.scalars(statement.order_by(literal_column("rowid", Integer)))
            selected = (
                row
                for row in rows
                if start <= datetime.fromisoformat(row.account_as_of) <= end
            )
            values = tuple(self._accounts(session, selected))
        return tuple(sorted(values, key=lambda item: (item.account_as_of, item.fetched_at)))

    def append_portfolio(self, snapshot: PortfolioSnapshot) -> PortfolioSnapshot:
        payload = self._portfolio_payload(snapshot)
        fingerprint = _fingerprint(payload)
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    PortfolioSnapshotRow(
                        portfolio_snapshot_id=snapshot.portfolio_snapshot_id,
                        fingerprint=fingerprint,
                        account_snapshot_ids_json=json.dumps(snapshot.account_snapshot_ids),
                        as_of=snapshot.as_of.isoformat(),
                        base_currency=snapshot.base_currency,
                        total_value=_number(snapshot.total_value),
                        exposures_json=json.dumps(payload["exposures"]),
                        missing_instrument_ids_json=json.dumps(snapshot.missing_instrument_ids),
                        degraded=int(snapshot.degraded),
                        warning_codes_json=json.dumps(snapshot.warning_codes),
                    )
                )
            return snapshot
        except IntegrityError as exc:
            existing = self._portfolio_by_fingerprint(fingerprint)
            if existing is not None:
                return existing
            raise _persistence_integrity_error(
                exc,
                entity="portfolio_snapshot",
            ) from None

    def find_matching_portfolio(self, snapshot: PortfolioSnapshot) -> PortfolioSnapshot | None:
        return self._portfolio_by_fingerprint(_fingerprint(self._portfolio_payload(snapshot)))

    def _portfolio_by_fingerprint(self, fingerprint: str) -> PortfolioSnapshot | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(PortfolioSnapshotRow).where(PortfolioSnapshotRow.fingerprint == fingerprint)
            )
            return None if row is None else self._portfolio(row)

    def get_portfolio(self, snapshot_id: str) -> PortfolioSnapshot | None:
        with Session(self._engine) as session:
            row = session.get(PortfolioSnapshotRow, snapshot_id)
            return None if row is None else self._portfolio(row)

    @classmethod
    def _account(cls, session: Session, row: AccountSnapshotRow) -> AccountSnapshot:
        return next(cls._accounts(session, (row,)))

    @classmethod
    def _accounts(
        cls, session: Session, rows: Iterable[AccountSnapshotRow]
    ) -> Iterator[AccountSnapshot]:
        for batch in batched(rows, 400, strict=False):
            positions: dict[str, list[AccountPositionRow]] = defaultdict(list)
            for position in session.scalars(
                select(AccountPositionRow)
                .where(AccountPositionRow.snapshot_id.in_(row.snapshot_id for row in batch))
                .order_by(AccountPositionRow.snapshot_id, AccountPositionRow.instrument_id)
            ):
                positions[position.snapshot_id].append(position)
            for row in batch:
                yield cls._hydrate_account(row, positions.get(row.snapshot_id, ()))

    @staticmethod
    def _hydrate_account(
        row: AccountSnapshotRow, positions: Iterable[AccountPositionRow]
    ) -> AccountSnapshot:
        raw_orders = json.loads(row.open_orders_json)
        funds = json.loads(row.funds_details_json) if row.funds_details_json is not None else None
        return AccountSnapshot(
            snapshot_id=row.snapshot_id,
            account_ref=row.account_ref,
            provider=VendorId(row.provider),
            environment=AccountEnvironment(row.environment),
            base_currency=row.base_currency,
            account_as_of=datetime.fromisoformat(row.account_as_of),
            fetched_at=datetime.fromisoformat(row.fetched_at),
            cash=_decimal(row.cash),
            buying_power=_decimal(row.buying_power),
            net_assets=_decimal(row.net_assets),
            margin_used=_decimal(row.margin_used),
            funds_details=AccountFundsDetails(
                _decimal(funds["cash_on_hold"]),
                tuple(
                    AccountNativeCash(
                        item["currency"], _decimal(item["cash"]),
                        _decimal(item["withdrawable_cash"]), _decimal(item["cash_buying_power"]),
                    ) for item in funds["native_cash"]
                ),
            ) if funds is not None else None,
            positions=tuple(
                AccountPosition(
                    item.instrument_id,
                    AccountPositionSide(item.side),
                    Decimal(item.quantity),
                    _decimal(item.sellable_quantity),
                    _decimal(item.average_cost),
                    _decimal(item.diluted_cost),
                    _decimal(item.market_price),
                    datetime.fromisoformat(item.market_price_at) if item.market_price_at else None,
                    _decimal(item.market_value),
                    _decimal(item.unrealized_pnl),
                    _decimal(item.realized_pnl),
                    item.currency,
                )
                for item in positions
            ),
            open_orders=tuple(
                AccountOpenOrder(
                    item["provider_order_id"],
                    item["instrument_id"],
                    AccountOpenOrderSide(item["side"]),
                    AccountOpenOrderStatus(item["status"]),
                    Decimal(item["quantity"]),
                    Decimal(item["filled_quantity"]),
                    _decimal(item["limit_price"]),
                    datetime.fromisoformat(item["submitted_at"]) if item["submitted_at"] else None,
                    filled_quantity_reported=item.get("filled_quantity_reported"),
                    single_limit_verified=item.get("single_limit_verified", False),
                )
                for item in raw_orders
            ),
            degraded=bool(row.degraded),
            warning_codes=tuple(json.loads(row.warning_codes_json)),
        )

    @staticmethod
    def _portfolio_payload(snapshot: PortfolioSnapshot) -> dict[str, object]:
        return {
            "account_snapshot_ids": snapshot.account_snapshot_ids,
            "as_of": snapshot.as_of.isoformat(),
            "base_currency": snapshot.base_currency,
            "total_value": _number(snapshot.total_value),
            "exposures": [
                [item.dimension, item.key, str(item.value), _number(item.weight)]
                for item in snapshot.exposures
            ],
            "missing": snapshot.missing_instrument_ids,
        }

    @staticmethod
    def _portfolio(row: PortfolioSnapshotRow) -> PortfolioSnapshot:
        return PortfolioSnapshot(
            portfolio_snapshot_id=row.portfolio_snapshot_id,
            account_snapshot_ids=tuple(json.loads(row.account_snapshot_ids_json)),
            as_of=datetime.fromisoformat(row.as_of),
            base_currency=row.base_currency,
            total_value=_decimal(row.total_value),
            exposures=tuple(
                PortfolioExposure(item[0], item[1], Decimal(item[2]), _decimal(item[3]))
                for item in json.loads(row.exposures_json)
            ),
            missing_instrument_ids=tuple(json.loads(row.missing_instrument_ids_json)),
            degraded=bool(row.degraded),
            warning_codes=tuple(json.loads(row.warning_codes_json)),
        )
