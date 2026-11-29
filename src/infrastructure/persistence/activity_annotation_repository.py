"""SQLAlchemy append-only transaction annotation repository."""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from itertools import batched

from sqlalchemy import exists, func, select, tuple_
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.sql import Select

from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from domain.common.enums import VendorId
from domain.common.errors import (
    ActivityAnnotationVersionConflict,
    IdempotencyConflict,
    PersistenceError,
)
from domain.portfolio.enums import ActivityAnnotationStatus, TradeCycleClassification
from domain.portfolio.models import ActivityAnnotation
from infrastructure.persistence.orm import TransactionDecisionLinkRow
from infrastructure.persistence.repositories._mapping import dt_from_db, dt_to_db
from infrastructure.persistence.repositories.append_only import register_append_only_listeners

register_append_only_listeners()


def _domain(row: TransactionDecisionLinkRow) -> ActivityAnnotation:
    return ActivityAnnotation(
        annotation_id=row.annotation_id,
        provider=VendorId(row.provider),
        account_ref=row.account_ref,
        provider_transaction_id=row.provider_transaction_id,
        version=row.version,
        status=ActivityAnnotationStatus(row.status),
        classification=(
            TradeCycleClassification(row.classification) if row.classification else None
        ),
        order_intent_id=row.order_intent_id,
        decision_id=row.decision_id,
        trade_plan_id=row.trade_plan_id,
        trade_plan_version=row.trade_plan_version,
        subject_id=row.subject_id,
        note=row.note,
        actor=row.actor,
        authorization_note=row.authorization_note,
        idempotency_key=row.idempotency_key,
        created_at=dt_from_db(row.created_at, field_name="created_at"),
    )


def _same_payload(left: ActivityAnnotation, right: ActivityAnnotation) -> bool:
    """Compare the caller-owned idempotent payload, excluding generated identity."""

    return (
        left.provider == right.provider
        and left.account_ref == right.account_ref
        and left.provider_transaction_id == right.provider_transaction_id
        and left.status == right.status
        and left.classification == right.classification
        and left.order_intent_id == right.order_intent_id
        and left.decision_id == right.decision_id
        and left.trade_plan_id == right.trade_plan_id
        and left.trade_plan_version == right.trade_plan_version
        and left.subject_id == right.subject_id
        and left.note == right.note
        and left.actor == right.actor
        and left.authorization_note == right.authorization_note
    )


class SqlAlchemyActivityAnnotationRepository(ActivityAnnotationRepository):
    """Append-only persistence for one annotation revision per exact activity."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    @staticmethod
    def _key_filter(
        statement: Select[tuple[TransactionDecisionLinkRow]],
        *,
        provider: VendorId,
        account_ref: str,
        provider_transaction_id: str,
    ) -> Select[tuple[TransactionDecisionLinkRow]]:
        # Kept as a tiny helper so every read uses all three natural-key parts.
        return statement.where(
            TransactionDecisionLinkRow.provider == provider.value,
            TransactionDecisionLinkRow.account_ref == account_ref,
            TransactionDecisionLinkRow.provider_transaction_id == provider_transaction_id,
        )

    def append(
        self,
        annotation: ActivityAnnotation,
        *,
        expected_version: int | None = None,
    ) -> ActivityAnnotation:
        with Session(self._engine) as session, session.begin():
            duplicate = session.scalar(
                select(TransactionDecisionLinkRow).where(
                    TransactionDecisionLinkRow.idempotency_key == annotation.idempotency_key
                )
            )
            if duplicate is not None:
                existing = _domain(duplicate)
                if not _same_payload(existing, annotation):
                    raise IdempotencyConflict("Activity annotation idempotency key was reused")
                return existing

            current = (
                session.scalar(
                    select(func.max(TransactionDecisionLinkRow.version)).where(
                        TransactionDecisionLinkRow.provider == annotation.provider.value,
                        TransactionDecisionLinkRow.account_ref == annotation.account_ref,
                        TransactionDecisionLinkRow.provider_transaction_id
                        == annotation.provider_transaction_id,
                    )
                )
                or 0
            )
            if expected_version is not None and expected_version != current:
                raise ActivityAnnotationVersionConflict(
                    "Activity annotation expected version does not match current version",
                    details={
                        "current_version": current,
                        "expected_version": expected_version,
                    },
                )
            if annotation.version != current + 1:
                raise ActivityAnnotationVersionConflict(
                    "Activity annotation version must append the current revision",
                    details={
                        "current_version": current,
                        "requested_version": annotation.version,
                    },
                )
            row = TransactionDecisionLinkRow(
                annotation_id=annotation.annotation_id,
                provider=annotation.provider.value,
                account_ref=annotation.account_ref,
                provider_transaction_id=annotation.provider_transaction_id,
                version=annotation.version,
                status=annotation.status.value,
                classification=(
                    annotation.classification.value if annotation.classification else None
                ),
                order_intent_id=annotation.order_intent_id,
                decision_id=annotation.decision_id,
                trade_plan_id=annotation.trade_plan_id,
                trade_plan_version=annotation.trade_plan_version,
                subject_id=annotation.subject_id,
                note=annotation.note,
                actor=annotation.actor,
                authorization_note=annotation.authorization_note,
                idempotency_key=annotation.idempotency_key,
                created_at=dt_to_db(annotation.created_at),
            )
            session.add(row)
            try:
                session.flush()
            except IntegrityError as exc:
                raise PersistenceError("Activity annotation append conflict") from exc
            return annotation

    # Explicit name for callers that use the revision vocabulary.
    append_revision = append

    def get_latest(
        self,
        *,
        provider: VendorId,
        account_ref: str,
        provider_transaction_id: str,
        as_of: datetime | None = None,
    ) -> ActivityAnnotation | None:
        if as_of is not None:
            values = self.list_for_activities(
                ((provider, account_ref, provider_transaction_id),), as_of=as_of,
            )
            return values[0] if values else None
        with Session(self._engine) as session:
            statement = select(TransactionDecisionLinkRow)
            statement = self._key_filter(
                statement,
                provider=provider,
                account_ref=account_ref,
                provider_transaction_id=provider_transaction_id,
            )
            statement = statement.order_by(TransactionDecisionLinkRow.version.desc()).limit(1)
            row = session.scalar(statement)
            return _domain(row) if row is not None else None

    def get_by_idempotency_key(self, idempotency_key: str) -> ActivityAnnotation | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TransactionDecisionLinkRow).where(
                    TransactionDecisionLinkRow.idempotency_key == idempotency_key
                )
            )
            return _domain(row) if row is not None else None

    def get_version(
        self, key: tuple[VendorId, str, str], version: int,
    ) -> ActivityAnnotation | None:
        provider, account_ref, provider_transaction_id = key
        with Session(self._engine) as session:
            statement = self._key_filter(
                select(TransactionDecisionLinkRow), provider=provider, account_ref=account_ref,
                provider_transaction_id=provider_transaction_id,
            ).where(TransactionDecisionLinkRow.version == version)
            row = session.scalar(statement)
            return _domain(row) if row is not None else None

    def list_latest(
        self,
        *,
        providers: tuple[VendorId, ...] = (),
        account_refs: tuple[str, ...] = (),
        as_of: datetime | None = None,
        limit: int | None = None,
    ) -> tuple[ActivityAnnotation, ...]:
        with Session(self._engine) as session:
            statement = select(TransactionDecisionLinkRow)
            if as_of is not None:
                statement = statement.where(
                    func.julianday(TransactionDecisionLinkRow.created_at)
                    <= func.julianday(dt_to_db(as_of))
                )
            if providers:
                statement = statement.where(
                    TransactionDecisionLinkRow.provider.in_(item.value for item in providers)
                )
            if account_refs:
                statement = statement.where(
                    TransactionDecisionLinkRow.account_ref.in_(account_refs)
                )
            latest = self._visible_revisions(session.scalars(
                statement.execution_options(yield_per=256),
            ), as_of)
        values = sorted(
            latest,
            key=lambda item: (
                item.created_at,
                item.provider.value,
                item.account_ref,
                item.provider_transaction_id,
            ),
            reverse=True,
        )
        return tuple(values if limit is None else values[:limit])

    @staticmethod
    def _visible_revisions(
        rows: Iterable[TransactionDecisionLinkRow], as_of: datetime | None,
    ) -> tuple[ActivityAnnotation, ...]:
        latest: dict[tuple[str, str, str], TransactionDecisionLinkRow] = {}
        for row in rows:
            if as_of is not None and dt_from_db(row.created_at, field_name="created_at") > as_of:
                continue
            key = (row.provider, row.account_ref, row.provider_transaction_id)
            old = latest.get(key)
            if old is None or row.version > old.version:
                latest[key] = row
        return tuple(_domain(row) for row in latest.values())

    @staticmethod
    def _latest_revisions() -> Select[tuple[TransactionDecisionLinkRow]]:
        row = TransactionDecisionLinkRow
        newer = row.__table__.alias("newer_annotation")
        return select(row).where(
            ~exists(select(1).where(
                newer.c.provider == row.provider,
                newer.c.account_ref == row.account_ref,
                newer.c.provider_transaction_id == row.provider_transaction_id,
                newer.c.version > row.version,
            )),
        )

    def list_for_decisions(
        self, decision_ids: tuple[str, ...], *, as_of: datetime, limit: int,
    ) -> tuple[ActivityAnnotation, ...]:
        if type(limit) is not int or not 1 <= limit <= 201 or len(decision_ids) > 20:
            raise ValueError("Decision activity query exceeds its bounds")
        if not decision_ids:
            return ()
        row = TransactionDecisionLinkRow
        visible = func.julianday(row.created_at) <= func.julianday(dt_to_db(as_of))
        keys = select(row.provider, row.account_ref, row.provider_transaction_id).where(
            row.decision_id.in_(decision_ids), visible,
        )
        # A visible revision can remove the link or move it to a different Decision.
        statement = select(row).where(
            tuple_(row.provider, row.account_ref, row.provider_transaction_id).in_(keys), visible,
        )
        with Session(self._engine) as session:
            latest = self._visible_revisions(session.scalars(
                statement.execution_options(yield_per=256),
            ), as_of)
        matching = [item for item in latest if item.decision_id in decision_ids]
        matching.sort(key=lambda item: item.annotation_id)
        matching.sort(key=lambda item: item.created_at, reverse=True)
        return tuple(matching[:limit])

    def list_for_activities(
        self, keys: tuple[tuple[VendorId, str, str], ...], *, as_of: datetime | None = None,
    ) -> tuple[ActivityAnnotation, ...]:
        row = TransactionDecisionLinkRow
        identity = tuple_(row.provider, row.account_ref, row.provider_transaction_id)
        values: list[ActivityAnnotation] = []
        with Session(self._engine) as session:
            for batch in batched(dict.fromkeys(keys), 201, strict=False):
                identities = [
                    (provider.value, account, tx_id) for provider, account, tx_id in batch
                ]
                if as_of is None:
                    statement = self._latest_revisions().where(identity.in_(identities))
                    values.extend(_domain(item) for item in session.scalars(statement))
                else:
                    statement = select(row).where(
                        identity.in_(identities),
                        func.julianday(row.created_at) <= func.julianday(dt_to_db(as_of)),
                    )
                    # SQLite's time comparison is coarser than the stored timestamp.
                    values.extend(self._visible_revisions(session.scalars(
                        statement.execution_options(yield_per=256),
                    ), as_of))
        return tuple(values)

    def list_revisions(
        self,
        *,
        provider: VendorId,
        account_ref: str,
        provider_transaction_id: str,
    ) -> tuple[ActivityAnnotation, ...]:
        with Session(self._engine) as session:
            statement = select(TransactionDecisionLinkRow)
            statement = self._key_filter(
                statement,
                provider=provider,
                account_ref=account_ref,
                provider_transaction_id=provider_transaction_id,
            )
            statement = statement.order_by(TransactionDecisionLinkRow.version)
            return tuple(_domain(row) for row in session.scalars(statement))

    def list(
        self,
        *,
        providers: tuple[VendorId, ...] = (),
        account_refs: tuple[str, ...] = (),
        limit: int | None = None,
    ) -> tuple[ActivityAnnotation, ...]:
        return self.list_latest(
            providers=providers,
            account_refs=account_refs,
            limit=limit,
        )
