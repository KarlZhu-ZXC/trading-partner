"""Session-bound append-only persistence for Trade Plans."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from itertools import groupby, islice

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.orm import Session, aliased

from application.dto.investment_process import ProcessPlanVersionDTO
from domain.common.errors import (
    IdempotencyConflict,
    PersistenceError,
    TradePlanVersionConflict,
)
from domain.trade_plan.enums import (
    TradePlanComparator,
    TradePlanConditionMode,
    TradePlanConditionPhase,
    TradePlanFactType,
    TradePlanStatus,
)
from domain.trade_plan.models import TradePlan, TradePlanCondition
from infrastructure.persistence.orm import (
    CandidateThesisRevisionRow,
    TradePlanConditionRow,
    TradePlanIdentityRow,
    TradePlanVersionRow,
)
from infrastructure.persistence.repositories._mapping import dt_from_db, dt_opt_from_db, dt_to_db


def _dec(value: str | None) -> Decimal | None:
    return Decimal(value) if value is not None else None


def _plan_from_row(
    row: TradePlanVersionRow,
    identity: TradePlanIdentityRow,
    conditions: tuple[TradePlanConditionRow, ...],
) -> TradePlan:
    return TradePlan(
        plan_id=row.plan_id,
        version=row.version,
        subject_id=identity.subject_id,
        thesis_id=row.thesis_id,
        instrument_id=row.instrument_id,
        status=TradePlanStatus(row.status),
        valid_from=dt_from_db(row.valid_from, field_name="valid_from"),
        valid_until=(
            dt_from_db(row.valid_until, field_name="valid_until")
            if row.valid_until is not None
            else None
        ),
        currency=row.currency,
        reference_price=Decimal(row.reference_price),
        reference_price_at=dt_from_db(row.reference_price_at, field_name="reference_price_at"),
        target_position_percent=Decimal(row.target_position_percent),
        max_position_percent=Decimal(row.max_position_percent),
        risk_budget_percent=Decimal(row.risk_budget_percent),
        stop_price=_dec(row.stop_price),
        conditions=tuple(
            TradePlanCondition(
                condition_code=item.condition_code,
                phase=TradePlanConditionPhase(item.phase),
                mode=TradePlanConditionMode(item.mode),
                description=item.description,
                severity=item.severity,
                fact_type=(TradePlanFactType(item.fact_type) if item.fact_type else None),
                metric_key=item.metric_key,
                comparator=(TradePlanComparator(item.comparator) if item.comparator else None),
                threshold=_dec(item.threshold),
                unit=item.unit,
                instrument_id=item.instrument_id,
                max_fact_age_seconds=item.max_fact_age_seconds,
                event_after=(
                    dt_from_db(item.event_after, field_name="event_after")
                    if item.event_after
                    else None
                ),
            )
            for item in conditions
        ),
        notes=row.notes,
        confirmed_by=row.confirmed_by,
        created_at=dt_from_db(row.created_at, field_name="created_at"),
        idempotency_key=row.idempotency_key,
        schema_version=row.schema_version,
    )


class SqlAlchemyTradePlanRepository:
    def __init__(self, session: Session) -> None:
        self._session = session

    def _hydrate(self, row: TradePlanVersionRow) -> TradePlan:
        identity = self._session.get(TradePlanIdentityRow, row.plan_id)
        if identity is None:
            raise PersistenceError("Trade Plan identity is missing", retryable=False)
        conditions = tuple(
            self._session.scalars(
                select(TradePlanConditionRow)
                .where(
                    TradePlanConditionRow.plan_id == row.plan_id,
                    TradePlanConditionRow.version == row.version,
                )
                .order_by(TradePlanConditionRow.position)
            )
        )
        return _plan_from_row(row, identity, conditions)

    def get_current(self, plan_id: str) -> TradePlan | None:
        row = self._session.scalar(
            select(TradePlanVersionRow)
            .where(TradePlanVersionRow.plan_id == plan_id)
            .order_by(TradePlanVersionRow.version.desc())
            .limit(1)
        )
        return self._hydrate(row) if row is not None else None

    def get_current_by_subject(self, subject_id: str) -> TradePlan | None:
        return self.get_current_by_subjects((subject_id,)).get(subject_id)

    def get_current_by_subjects(self, subject_ids: tuple[str, ...]) -> dict[str, TradePlan]:
        identity = TradePlanIdentityRow
        history = aliased(TradePlanVersionRow)
        current = (
            select(func.max(history.version)).where(history.plan_id == identity.plan_id)
            .correlate(identity).scalar_subquery()
        )
        plans = self._load_versions(
            identity.subject_id.in_(subject_ids), TradePlanVersionRow.version == current,
        )
        return {plan.subject_id: plan for plan in plans}

    def _load_versions(self, *filters: ColumnElement[bool]) -> tuple[TradePlan, ...]:
        version, identity, condition = (
            TradePlanVersionRow, TradePlanIdentityRow, TradePlanConditionRow,
        )
        rows = self._session.execute(
            select(version, identity, condition)
            .outerjoin(identity, identity.plan_id == version.plan_id)
            .outerjoin(condition, and_(
                condition.plan_id == version.plan_id, condition.version == version.version,
            ))
            .where(*filters)
            .order_by(identity.subject_id, version.plan_id, version.version, condition.position)
        )
        result = []
        for _, group in groupby(rows, key=lambda item: (item[0].plan_id, item[0].version)):
            items = tuple(group)
            plan, owner, _ = items[0]
            if owner is None:
                raise PersistenceError("Trade Plan identity is missing", retryable=False)
            conditions = tuple(item[2] for item in items if item[2] is not None)
            result.append(_plan_from_row(plan, owner, conditions))
        return tuple(result)

    def get_version(self, plan_id: str, version: int) -> TradePlan | None:
        row = self._session.get(TradePlanVersionRow, (plan_id, version))
        return self._hydrate(row) if row is not None else None

    def list_versions(self, plan_id: str) -> tuple[TradePlan, ...]:
        return self._load_versions(TradePlanVersionRow.plan_id == plan_id)

    def count_versions_in_period(
        self, plan_ids: tuple[str, ...], *, start: datetime, end: datetime, as_of: datetime
    ) -> int:
        if not plan_ids:
            return 0
        # Only timestamps are needed. SQLite's coarse time filter includes both boundaries.
        row = TradePlanVersionRow
        stmt = select(row.created_at).where(
            row.plan_id.in_(plan_ids),
            func.julianday(row.created_at).between(
                func.julianday(dt_to_db(start)), func.julianday(dt_to_db(min(end, as_of)))
            ),
        )
        times = (dt_from_db(at, field_name="created_at") for at in self._session.scalars(stmt))
        return sum(start <= at < end and at <= as_of for at in times)

    def get_by_idempotency_key(self, key: str) -> TradePlan | None:
        row = self._session.scalar(
            select(TradePlanVersionRow).where(TradePlanVersionRow.idempotency_key == key)
        )
        return self._hydrate(row) if row is not None else None

    def version_notes(
        self, subject_id: str, plan_id: str, *, after_version: int, limit: int,
        as_of: datetime | None = None,
    ) -> tuple[ProcessPlanVersionDTO, ...]:
        history = TradePlanVersionRow
        candidate = CandidateThesisRevisionRow
        statement = (
            select(
                history.plan_id,
                TradePlanIdentityRow.subject_id,
                history.version,
                history.status,
                history.instrument_id,
                history.confirmed_by,
                history.created_at,
                history.notes,
                candidate.proposed_by,
                candidate.proposed_by_rationale.label("proposal_reason"),
                candidate.reviewed_at.label("candidate_reviewed_at"),
            )
            .join(TradePlanIdentityRow, TradePlanIdentityRow.plan_id == history.plan_id)
            .outerjoin(
                candidate,
                and_(
                    candidate.idempotency_key == history.idempotency_key,
                    candidate.subject_id == TradePlanIdentityRow.subject_id,
                    candidate.kind == "trade_plan",
                    candidate.status == "confirmed",
                    candidate.reviewed_by == history.confirmed_by,
                ),
            )
            .where(
                TradePlanIdentityRow.subject_id == subject_id,
                history.plan_id == plan_id,
                history.version > after_version,
            )
            .order_by(history.version)
        )
        if as_of is None:
            statement = statement.limit(limit)
        else:
            statement = statement.where(
                func.julianday(history.created_at) <= func.julianday(dt_to_db(as_of))
            )
        rows = self._session.execute(statement).mappings()
        visible = (
            row for row in rows
            if as_of is None or dt_from_db(row.created_at, field_name="created_at") <= as_of
        )
        versions = []
        for row in islice(visible, limit):
            values = dict(row)
            reviewed_at = dt_opt_from_db(
                values.pop("candidate_reviewed_at"), field_name="candidate_reviewed_at",
            )
            if reviewed_at != dt_from_db(row.created_at, field_name="created_at"):
                values.update(proposed_by=None, proposal_reason=None)
            versions.append(ProcessPlanVersionDTO.model_validate(values))
        return tuple(versions)

    def append(self, plan: TradePlan) -> TradePlan:
        duplicate = self.get_by_idempotency_key(plan.idempotency_key)
        if duplicate is not None:
            if duplicate == plan:
                return duplicate
            raise IdempotencyConflict("Trade Plan idempotency key was reused")

        identity = self._session.get(TradePlanIdentityRow, plan.plan_id)
        if identity is None:
            if plan.version != 1:
                raise TradePlanVersionConflict("New Trade Plan must start at version 1")
            existing_subject = self._session.scalar(
                select(TradePlanIdentityRow).where(
                    TradePlanIdentityRow.subject_id == plan.subject_id
                )
            )
            if existing_subject is not None:
                raise TradePlanVersionConflict(
                    "Research Subject already has a Trade Plan identity",
                    details={"subject_id": plan.subject_id},
                )
            identity = TradePlanIdentityRow(
                plan_id=plan.plan_id,
                subject_id=plan.subject_id,
                created_at=dt_to_db(plan.created_at),
            )
            self._session.add(identity)
        elif identity.subject_id != plan.subject_id:
            raise TradePlanVersionConflict("Trade Plan subject_id cannot change")
        else:
            current = self._session.scalar(
                select(func.max(TradePlanVersionRow.version)).where(
                    TradePlanVersionRow.plan_id == plan.plan_id
                )
            )
            if current is None or plan.version != current + 1:
                raise TradePlanVersionConflict(
                    "Trade Plan expected version does not match current version",
                    details={"current_version": current, "requested_version": plan.version},
                )

        version_row = TradePlanVersionRow(
            plan_id=plan.plan_id,
            version=plan.version,
            thesis_id=plan.thesis_id,
            instrument_id=plan.instrument_id,
            status=plan.status.value,
            valid_from=dt_to_db(plan.valid_from),
            valid_until=dt_to_db(plan.valid_until) if plan.valid_until else None,
            currency=plan.currency,
            reference_price=str(plan.reference_price),
            reference_price_at=dt_to_db(plan.reference_price_at),
            target_position_percent=str(plan.target_position_percent),
            max_position_percent=str(plan.max_position_percent),
            risk_budget_percent=str(plan.risk_budget_percent),
            stop_price=str(plan.stop_price) if plan.stop_price is not None else None,
            notes=plan.notes,
            confirmed_by=plan.confirmed_by,
            created_at=dt_to_db(plan.created_at),
            idempotency_key=plan.idempotency_key,
            schema_version=plan.schema_version,
        )
        self._session.add(version_row)
        # The condition table uses a composite FK. Flush the identity/version
        # before inserting children so SQLite foreign-key enforcement does not
        # depend on ORM unit-of-work ordering heuristics.
        self._session.flush()
        self._session.add_all(
            [
                TradePlanConditionRow(
                    plan_id=plan.plan_id,
                    version=plan.version,
                    condition_code=item.condition_code,
                    position=position,
                    phase=item.phase.value,
                    mode=item.mode.value,
                    description=item.description,
                    severity=item.severity,
                    fact_type=item.fact_type.value if item.fact_type else None,
                    metric_key=item.metric_key,
                    comparator=item.comparator.value if item.comparator else None,
                    threshold=str(item.threshold) if item.threshold is not None else None,
                    unit=item.unit,
                    instrument_id=item.instrument_id,
                    max_fact_age_seconds=item.max_fact_age_seconds,
                    event_after=dt_to_db(item.event_after) if item.event_after else None,
                )
                for position, item in enumerate(plan.conditions)
            ]
        )
        self._session.flush()
        return plan
