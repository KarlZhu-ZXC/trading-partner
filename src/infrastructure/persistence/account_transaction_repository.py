"""SQLAlchemy normalized read-only transaction repository."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from functools import lru_cache
from heapq import nlargest, nsmallest
from itertools import islice
from typing import Any

from sqlalchemy import and_, false, func, or_, select, tuple_
from sqlalchemy.engine import Engine, Row, RowMapping
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from domain.common.enums import VendorId
from domain.common.errors import DataContractError
from domain.portfolio.enums import (
    AccountActivityCoverageStatus,
    AccountTransactionKind,
    AccountTransactionSide,
)
from domain.portfolio.models import (
    SCHWAB_TRADE_FEE_MAPPING_VERSION,
    AccountActivityCoverageReceipt,
    AccountTransaction,
)
from domain.portfolio.note_instruments import option_symbol_context
from infrastructure.persistence.orm import (
    AccountActivityCoverageReceiptRow,
    AccountTransactionRow,
    TransactionDecisionLinkRow,
)
from infrastructure.persistence.read_snapshot import sqlite_read_generation


def _matching_accounts(
    row: type[AccountTransactionRow] | type[AccountActivityCoverageReceiptRow],
    keys: tuple[tuple[VendorId, str], ...],
) -> ColumnElement[bool]:
    grouped: dict[VendorId, set[str]] = {}
    for provider, account_ref in keys:
        grouped.setdefault(provider, set()).add(account_ref)
    return or_(false(), *(
        and_(row.provider == provider.value, row.account_ref.in_(sorted(refs)))
        for provider, refs in grouped.items()
    ))


class SqlAlchemyAccountTransactionRepository:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        # Cache only validated decoding of an entire raw row. Each read still
        # selects current durable rows, so additions and changed bytes stay visible.
        self._decode_coverage = lru_cache(maxsize=1024)(self._hydrate_coverage)

    def activity_generation(self) -> tuple[object, int, int] | None:
        with self._engine.connect() as connection:
            version = sqlite_read_generation(connection)
            if version is None:
                return None
            identity = connection.info.setdefault("activity_generation_identity", object())
            return (identity, *version)

    def get_many(
        self, keys: tuple[tuple[VendorId, str, str], ...]
    ) -> tuple[AccountTransaction, ...]:
        if len(keys) > 201:
            raise ValueError("Exact activity read exceeds its bounds")
        if not keys:
            return ()
        row = AccountTransactionRow
        statement = select(row.__table__).where(
            tuple_(row.provider, row.account_ref, row.provider_transaction_id).in_(
                (provider.value, account, transaction) for provider, account, transaction in keys
            )
        )
        with Session(self._engine) as session:
            return tuple(self._hydrate(item) for item in session.execute(statement).mappings())

    def append_many(
        self, transactions: tuple[AccountTransaction, ...]
    ) -> tuple[AccountTransaction, ...]:
        inserted, _ = self._replay_activities(transactions, cash_only=False, apply=True)
        return inserted

    def reclassify_saved_internal_cash(
        self, transactions: tuple[AccountTransaction, ...], *, apply: bool,
    ) -> int:
        if not all(item.is_internal_cash_movement for item in transactions):
            raise DataContractError("Expected a verified Schwab internal cash movement")
        _, changed = self._replay_activities(transactions, cash_only=True, apply=apply)
        return changed

    def _replay_activities(
        self, transactions: tuple[AccountTransaction, ...], *, cash_only: bool, apply: bool,
    ) -> tuple[tuple[AccountTransaction, ...], int]:
        if not transactions:
            return (), 0
        inserted: list[AccountTransaction] = []
        changed = 0
        with Session(self._engine) as session, session.begin():
            if apply and self._engine.dialect.name == "sqlite":
                session.connection().exec_driver_sql("BEGIN IMMEDIATE")
            for item in transactions:
                key = (item.provider.value, item.account_ref, item.provider_transaction_id)
                existing = session.get(AccountTransactionRow, key, with_for_update=apply)
                if existing is not None:
                    current = self._hydrate(existing)
                    if current.is_internal_cash_movement or item.is_internal_cash_movement:
                        if self._cash_movement_replay_upgrades(current, item):
                            changed += 1
                            if apply:
                                existing.kind = item.kind.value
                                existing.mapping_version = item.mapping_version
                        continue
                    if (
                        current.provider_order_id is not None
                        and item.provider_order_id is not None
                        and current.provider_order_id != item.provider_order_id
                    ):
                        raise DataContractError("Conflicting source order for an existing fill")
                    add_instrument = (
                        current.instrument_id is None and item.instrument_id is not None
                    )
                    add_order = (
                        current.provider_order_id is None and item.provider_order_id is not None
                        and current.instrument_id == item.instrument_id
                    )
                    has_fee_proof = (
                        item.provider is VendorId.SCHWAB
                        and item.kind is AccountTransactionKind.TRADE
                        and item.mapping_version == SCHWAB_TRADE_FEE_MAPPING_VERSION
                        and item.fees is not None
                        and current.instrument_id == item.instrument_id
                    )
                    add_fees = has_fee_proof and current.fees is None
                    comparison = replace(current, fees=item.fees) if add_fees else current
                    incoming = item
                    if add_fees and (
                        current.mapping_version == "account_activity_v1"
                        and current.source_type == "legacy"
                        and current.cash_amount is None
                    ):
                        # Pre-provenance rows have no original net cash or source label.
                        incoming = replace(item, cash_amount=None, source_type="legacy")
                    if (add_instrument or add_order or add_fees) and (
                        self._same_fact_except_identity(comparison, incoming)
                    ):
                        if add_instrument:
                            existing.instrument_id = item.instrument_id
                            existing.mapping_version = item.mapping_version
                        if add_order:
                            existing.provider_order_id = item.provider_order_id
                        if add_fees:
                            existing.fees = str(item.fees)
                            existing.mapping_version = item.mapping_version
                    continue
                if cash_only:
                    continue
                session.add(
                    AccountTransactionRow(
                        provider=item.provider.value,
                        account_ref=item.account_ref,
                        provider_transaction_id=item.provider_transaction_id,
                        provider_order_id=item.provider_order_id,
                        instrument_id=item.instrument_id,
                        kind=item.kind.value,
                        side=item.side.value if item.side else None,
                        quantity=str(item.quantity) if item.quantity is not None else None,
                        price=str(item.price) if item.price is not None else None,
                        fees=str(item.fees) if item.fees is not None else None,
                        currency=item.currency,
                        occurred_at=item.occurred_at.astimezone(UTC).isoformat(),
                        cash_amount=(
                            str(item.cash_amount) if item.cash_amount is not None else None
                        ),
                        source_type=item.source_type,
                        mapping_version=item.mapping_version,
                    )
                )
                inserted.append(item)
        return tuple(inserted), changed

    @staticmethod
    def _cash_movement_replay_upgrades(
        current: AccountTransaction,
        incoming: AccountTransaction,
    ) -> bool:
        if current == incoming:
            return False
        internal, prior = (
            (current, incoming) if current.is_internal_cash_movement else (incoming, current)
        )
        if (
            replace(
                internal, kind=AccountTransactionKind.TRANSFER, mapping_version="schwab_activity_v1"
            )
            != prior
        ):
            raise DataContractError("Conflicting facts for a Schwab internal cash movement")
        return incoming.is_internal_cash_movement

    @staticmethod
    def _same_fact_except_identity(
        current: AccountTransaction,
        incoming: AccountTransaction,
    ) -> bool:
        return (
            current.provider is incoming.provider
            and current.account_ref == incoming.account_ref
            and current.provider_transaction_id == incoming.provider_transaction_id
            and current.kind is incoming.kind
            and current.side is incoming.side
            and current.quantity == incoming.quantity
            and current.price == incoming.price
            and current.fees == incoming.fees
            and current.currency == incoming.currency
            and current.occurred_at == incoming.occurred_at
            and current.cash_amount == incoming.cash_amount
            and current.source_type == incoming.source_type
        )

    def list(
        self,
        *,
        providers: tuple[VendorId, ...],
        start: datetime | None,
        end: datetime | None,
        limit: int | None,
        account_refs: tuple[str, ...] = (),
        account_keys: tuple[tuple[VendorId, str], ...] | None = None,
        kinds: tuple[AccountTransactionKind, ...] = (),
        instrument_ids: tuple[str, ...] = (),
        unannotated_only: bool = False,
    ) -> tuple[AccountTransaction, ...]:
        statement = select(AccountTransactionRow.__table__)
        if account_keys is not None:
            statement = statement.where(_matching_accounts(AccountTransactionRow, account_keys))
        if account_refs:
            statement = statement.where(AccountTransactionRow.account_ref.in_(account_refs))
        if kinds:
            statement = statement.where(AccountTransactionRow.kind.in_(k.value for k in kinds))
        if instrument_ids:
            statement = statement.where(AccountTransactionRow.instrument_id.in_(instrument_ids))
        if unannotated_only:
            # Every revision classifies the fill, including UNPLANNED and cash management.
            annotated = select(TransactionDecisionLinkRow.annotation_id).where(
                TransactionDecisionLinkRow.provider == AccountTransactionRow.provider,
                TransactionDecisionLinkRow.account_ref == AccountTransactionRow.account_ref,
                TransactionDecisionLinkRow.provider_transaction_id
                == AccountTransactionRow.provider_transaction_id,
            )
            statement = statement.where(~annotated.exists())
        if start is not None:
            statement = statement.where(
                func.julianday(AccountTransactionRow.occurred_at)
                >= func.julianday(start.isoformat())
            )
        if end is not None:
            statement = statement.where(
                func.julianday(AccountTransactionRow.occurred_at) <= func.julianday(end.isoformat())
            )
        if providers:
            statement = statement.where(
                AccountTransactionRow.provider.in_(item.value for item in providers)
            )
        with Session(self._engine) as session:
            # Historical rows may preserve different UTC offsets. Comparing their
            # ISO strings lexicographically can exclude an instant that is inside
            # the requested window, so filter hydrated aware datetimes instead.
            rows = session.execute(statement.execution_options(yield_per=128)).mappings()
            validated = (self._hydrate(row) for row in rows)
            values = (
                item
                for item in validated
                if (start is None or item.occurred_at >= start)
                and (end is None or item.occurred_at <= end)
            )
            # All candidates still pass domain validation, including out-of-window
            # rows. A bounded read retains only its newest set, without ORM rows.
            # Timedelta keys preserve microseconds and the legacy ascending ID tie.
            latest = datetime.max.replace(tzinfo=UTC)
            def key(item: AccountTransaction) -> tuple[timedelta, str]:
                return latest - item.occurred_at, item.provider_transaction_id
            if limit is not None and limit > 0:
                return tuple(nsmallest(limit, values, key=key))
            ordered = sorted(values, key=key)
            return tuple(ordered if limit is None else ordered[:limit])

    def history_filter_options(
        self, *, providers: tuple[VendorId, ...], end: datetime | None,
    ) -> tuple[tuple[str, ...], tuple[str, ...]]:
        row = AccountTransactionRow
        statement = select(row.account_ref, row.instrument_id, row.occurred_at).distinct()
        if providers:
            statement = statement.where(row.provider.in_(item.value for item in providers))
        if end is not None:
            statement = statement.where(
                func.julianday(row.occurred_at) <= func.julianday(end.isoformat()),
            )
        accounts: set[str] = set()
        instruments: set[str] = set()
        with Session(self._engine) as session:
            for account, instrument, occurred in session.execute(
                statement.execution_options(yield_per=256)
            ):
                if end is not None and datetime.fromisoformat(occurred) > end:
                    continue
                accounts.add(account)
                if instrument:
                    instruments.add(instrument)
        return tuple(sorted(accounts)), tuple(sorted(instruments))

    def list_for_note(
        self,
        instrument_id: str,
        *,
        end: datetime,
        limit: int,
        related_instrument_ids: tuple[str, ...] = (),
        excluded_instrument_ids: tuple[str, ...] = (),
        include_symbol_options: bool = True,
    ) -> tuple[AccountTransaction, ...]:
        # Filter before hydrating: unrelated cash/other-symbol rows cannot consume
        # the page. Datetime comparison stays aware for legacy offset timestamps.
        symbol = instrument_id.split(":", 2)[-1]
        prefix = f"option:US:{symbol}"
        # SQLite LIKE/startswith is ASCII case-insensitive and cannot use the
        # binary Instrument index. Accepted symbol-derived contracts are already
        # case-sensitive in related(); explicit Master IDs retain their own arm.
        # Increment the final available codepoint to include every prefix suffix.
        prefix_end = prefix.rstrip("\U0010ffff")
        prefix_end = prefix_end[:-1] + chr(ord(prefix_end[-1]) + 1)
        statement = select(AccountTransactionRow.__table__).where(
            or_(
                AccountTransactionRow.instrument_id == instrument_id,
                AccountTransactionRow.instrument_id.in_(related_instrument_ids),
                and_(
                    AccountTransactionRow.instrument_id >= prefix,
                    AccountTransactionRow.instrument_id < prefix_end,
                )
                if include_symbol_options
                else false(),
            )
        )
        if excluded_instrument_ids:
            statement = statement.where(
                AccountTransactionRow.instrument_id.not_in(excluded_instrument_ids)
            )
        related_ids = frozenset(related_instrument_ids)
        if limit < 1:
            raise ValueError("limit must be positive")

        @lru_cache(maxsize=256)
        def related(identity: str) -> bool:
            return (
                identity == instrument_id
                or identity in related_ids
                or (
                    include_symbol_options
                    and option_symbol_context(identity, instrument_id) is not None
                )
            )

        with Session(self._engine) as session:
            # Stream candidates and retain only the bounded newest set. Keep aware
            # Python time ordering: legacy ISO offsets cannot be sorted as strings,
            # and SQLite julianday rounds sub-millisecond timestamp differences.
            rows = session.execute(statement.execution_options(yield_per=128)).mappings()
            values = (self._hydrate(row) for row in rows if related(row["instrument_id"] or ""))
            return tuple(
                nlargest(
                    limit,
                    (row for row in values if row.occurred_at <= end),
                    key=lambda row: (
                        row.occurred_at,
                        row.provider.value,
                        row.account_ref,
                        row.provider_transaction_id,
                    ),
                )
            )

    def append_coverage(
        self, receipts: tuple[AccountActivityCoverageReceipt, ...]
    ) -> tuple[AccountActivityCoverageReceipt, ...]:
        inserted: list[AccountActivityCoverageReceipt] = []
        with Session(self._engine) as session, session.begin():
            for item in receipts:
                if session.get(AccountActivityCoverageReceiptRow, item.receipt_id) is not None:
                    continue
                session.add(
                    AccountActivityCoverageReceiptRow(
                        receipt_id=item.receipt_id,
                        provider=item.provider.value,
                        account_ref=item.account_ref,
                        requested_start=item.requested_start.astimezone(UTC).isoformat(),
                        requested_end=item.requested_end.astimezone(UTC).isoformat(),
                        effective_start=item.effective_start.astimezone(UTC).isoformat(),
                        effective_end=item.effective_end.astimezone(UTC).isoformat(),
                        earliest_event_at=(
                            item.earliest_event_at.astimezone(UTC).isoformat()
                            if item.earliest_event_at
                            else None
                        ),
                        latest_event_at=(
                            item.latest_event_at.astimezone(UTC).isoformat()
                            if item.latest_event_at
                            else None
                        ),
                        event_count=item.event_count,
                        inserted_count=item.inserted_count,
                        duplicate_count=item.duplicate_count,
                        snapshot_count=item.snapshot_count,
                        earliest_snapshot_at=(
                            item.earliest_snapshot_at.astimezone(UTC).isoformat()
                            if item.earliest_snapshot_at
                            else None
                        ),
                        latest_snapshot_at=(
                            item.latest_snapshot_at.astimezone(UTC).isoformat()
                            if item.latest_snapshot_at
                            else None
                        ),
                        mapping_version=item.mapping_version,
                        supported_kinds_json=json.dumps(
                            [kind.value for kind in item.supported_kinds], separators=(",", ":")
                        ),
                        unavailable_kinds_json=json.dumps(
                            [kind.value for kind in item.unavailable_kinds],
                            separators=(",", ":"),
                        ),
                        status=item.status.value,
                        gap_codes_json=json.dumps(item.gap_codes, separators=(",", ":")),
                        fetched_at=item.fetched_at.astimezone(UTC).isoformat(),
                    )
                )
                inserted.append(item)
        return tuple(inserted)

    def list_coverage(
        self,
        *,
        providers: tuple[VendorId, ...] = (),
        account_refs: tuple[str, ...] = (),
        account_keys: tuple[tuple[VendorId, str], ...] | None = None,
        limit: int | None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> tuple[AccountActivityCoverageReceipt, ...]:
        statement = select(AccountActivityCoverageReceiptRow.__table__)
        if account_keys is not None:
            statement = statement.where(
                _matching_accounts(AccountActivityCoverageReceiptRow, account_keys)
            )
        if providers:
            statement = statement.where(
                AccountActivityCoverageReceiptRow.provider.in_(item.value for item in providers)
            )
        if account_refs:
            statement = statement.where(
                AccountActivityCoverageReceiptRow.account_ref.in_(account_refs)
            )
        if start is not None:
            statement = statement.where(
                func.julianday(AccountActivityCoverageReceiptRow.effective_end)
                >= func.julianday(start.isoformat())
            )
        if end is not None:
            statement = statement.where(
                func.julianday(AccountActivityCoverageReceiptRow.effective_start)
                <= func.julianday(end.isoformat())
            )
        statement = statement.order_by(
            AccountActivityCoverageReceiptRow.fetched_at.desc(),
            AccountActivityCoverageReceiptRow.receipt_id,
        )
        with self._engine.connect() as connection:
            if start is None and end is None:
                return tuple(
                    self._decode_coverage(row) for row in connection.execute(statement.limit(limit))
                )
            # Include every overlapping receipt for exact historical checks.
            # SQLite may round the boundary bucket, so check its actual instant.
            matching = (
                self._decode_coverage(row)
                for row in connection.execute(statement)
                if (start is None or datetime.fromisoformat(row.effective_end) >= start)
                and (end is None or datetime.fromisoformat(row.effective_start) <= end)
            )
            return tuple(islice(matching, limit))

    @staticmethod
    def _hydrate(row: AccountTransactionRow | RowMapping) -> AccountTransaction:
        values = (
            row
            if isinstance(row, RowMapping)
            else {
                column.name: getattr(row, column.name)
                for column in AccountTransactionRow.__table__.columns
            }
        )
        provider = VendorId(values["provider"])
        kind = AccountTransactionKind(values["kind"])
        fees = Decimal(values["fees"]) if values["fees"] is not None else None
        if provider is VendorId.SCHWAB and kind is AccountTransactionKind.TRADE:
            version = values["mapping_version"]
            if version == "schwab_activity_v1" or (
                version == "account_activity_v1" and values["source_type"] == "legacy"
                and fees == 0
            ):
                # Both legacy paths could store an implicit zero for missing trade fees.
                fees = None
        return AccountTransaction(
            provider_transaction_id=values["provider_transaction_id"],
            account_ref=values["account_ref"],
            provider=provider,
            instrument_id=values["instrument_id"],
            kind=kind,
            side=AccountTransactionSide(values["side"]) if values["side"] else None,
            quantity=Decimal(values["quantity"]) if values["quantity"] is not None else None,
            price=Decimal(values["price"]) if values["price"] is not None else None,
            fees=fees,
            currency=values["currency"],
            occurred_at=datetime.fromisoformat(values["occurred_at"]),
            cash_amount=Decimal(values["cash_amount"])
            if values["cash_amount"] is not None
            else None,
            source_type=values["source_type"],
            mapping_version=values["mapping_version"],
            provider_order_id=values["provider_order_id"],
        )

    @staticmethod
    def _hydrate_coverage(
        row: Row[Any],
    ) -> AccountActivityCoverageReceipt:
        return AccountActivityCoverageReceipt(
            receipt_id=row.receipt_id,
            provider=VendorId(row.provider),
            account_ref=row.account_ref,
            requested_start=datetime.fromisoformat(row.requested_start),
            requested_end=datetime.fromisoformat(row.requested_end),
            effective_start=datetime.fromisoformat(row.effective_start),
            effective_end=datetime.fromisoformat(row.effective_end),
            earliest_event_at=(
                datetime.fromisoformat(row.earliest_event_at) if row.earliest_event_at else None
            ),
            latest_event_at=(
                datetime.fromisoformat(row.latest_event_at) if row.latest_event_at else None
            ),
            event_count=row.event_count,
            inserted_count=row.inserted_count,
            duplicate_count=row.duplicate_count,
            snapshot_count=row.snapshot_count,
            earliest_snapshot_at=(
                datetime.fromisoformat(row.earliest_snapshot_at)
                if row.earliest_snapshot_at
                else None
            ),
            latest_snapshot_at=(
                datetime.fromisoformat(row.latest_snapshot_at) if row.latest_snapshot_at else None
            ),
            mapping_version=row.mapping_version,
            supported_kinds=tuple(
                AccountTransactionKind(value) for value in json.loads(row.supported_kinds_json)
            ),
            unavailable_kinds=tuple(
                AccountTransactionKind(value) for value in json.loads(row.unavailable_kinds_json)
            ),
            status=AccountActivityCoverageStatus(row.status),
            gap_codes=tuple(json.loads(row.gap_codes_json)),
            fetched_at=datetime.fromisoformat(row.fetched_at),
        )
