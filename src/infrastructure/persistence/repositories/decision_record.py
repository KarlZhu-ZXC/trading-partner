"""SQLAlchemy DecisionRecord repository (append-only, session-bound)."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime
from heapq import nlargest

from sqlalchemy import Select, and_, func, or_, select
from sqlalchemy.orm import Session

from domain.common.enums import ConfirmationMode, DecisionScenario, DecisionType
from domain.common.errors import InvalidResearchLink, ResearchMemoryNotFound
from domain.research.models import DecisionRecord
from infrastructure.persistence.orm import DecisionRecordRow
from infrastructure.persistence.repositories import append_only as _append_only  # noqa: F401
from infrastructure.persistence.repositories._mapping import (
    dt_from_db,
    dt_opt_from_db,
    dt_opt_to_db,
    dt_to_db,
    ordered_times_to_db,
)
from infrastructure.persistence.repositories._research_memory_validation import (
    require_evidence_ids_linked_and_visible,
    require_external_note_revision_visible,
    require_idempotency_storage,
    require_instruments_exist,
    require_report_ids_visible,
    require_same_subject_supersedes,
    require_subject_exists,
    require_thesis_revision_ids_visible,
    require_visible_not_after,
)


def _to_domain(row: DecisionRecordRow) -> DecisionRecord:
    return DecisionRecord(
        decision_id=row.decision_id,
        subject_id=row.subject_id,
        decision_type=DecisionType(row.decision_type),
        title=row.title,
        rationale=row.rationale,
        decided_at=dt_from_db(row.decided_at, field_name="decided_at"),
        recorded_at=dt_from_db(row.recorded_at, field_name="recorded_at"),
        decided_by=row.decided_by,
        confirmation_mode=ConfirmationMode(row.confirmation_mode),
        primary_instrument_id=row.primary_instrument_id,
        thesis_revision_ids=tuple(row.thesis_revision_ids_json),
        evidence_ids=tuple(row.evidence_ids_json),
        report_ids=tuple(row.report_ids_json),
        supersedes_decision_id=row.supersedes_decision_id,
        position_context_snapshot_id=row.position_context_snapshot_id,
        schema_version=row.schema_version,
        strategy_code=row.strategy_code,
        strategy_version=row.strategy_version,
        scenario=DecisionScenario(row.scenario) if row.scenario is not None else None,
        trade_plan_id=row.trade_plan_id,
        trade_plan_version=row.trade_plan_version,
        review_due_at=dt_opt_from_db(row.review_due_at, field_name="review_due_at"),
        external_note_revision_id=row.external_note_revision_id,
    )


def _to_row(
    decision: DecisionRecord,
    *,
    idempotency_key: str,
    idempotency_payload_sha256: str,
) -> DecisionRecordRow:
    decided_at, recorded_at = ordered_times_to_db(decision.decided_at, decision.recorded_at)
    return DecisionRecordRow(
        decision_id=decision.decision_id,
        subject_id=decision.subject_id,
        decision_type=decision.decision_type.value,
        title=decision.title,
        rationale=decision.rationale,
        decided_at=decided_at,
        recorded_at=recorded_at,
        decided_by=decision.decided_by,
        confirmation_mode=decision.confirmation_mode.value,
        primary_instrument_id=decision.primary_instrument_id,
        thesis_revision_ids_json=decision.thesis_revision_ids,
        evidence_ids_json=decision.evidence_ids,
        report_ids_json=decision.report_ids,
        supersedes_decision_id=decision.supersedes_decision_id,
        position_context_snapshot_id=decision.position_context_snapshot_id,
        idempotency_key=idempotency_key,
        idempotency_payload_sha256=idempotency_payload_sha256,
        schema_version=decision.schema_version,
        strategy_code=decision.strategy_code,
        strategy_version=decision.strategy_version,
        scenario=decision.scenario.value if decision.scenario is not None else None,
        trade_plan_id=decision.trade_plan_id,
        trade_plan_version=decision.trade_plan_version,
        review_due_at=dt_opt_to_db(decision.review_due_at),
        external_note_revision_id=decision.external_note_revision_id,
    )


class SqlAlchemyDecisionRecordRepository:
    """Append-only repository: no update/delete methods by design."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def playbook_uses(
        self, method: str, version: str, *, since: datetime, through: datetime,
    ) -> tuple[int, tuple[tuple[str, str, datetime, str], ...]]:
        row = DecisionRecordRow
        statement = select(
            row.decision_id, row.subject_id, row.decided_at, row.recorded_at, row.decision_type,
        ).where(row.strategy_code == method, row.strategy_version == version)
        count = 0

        def visible() -> Iterator[tuple[str, str, datetime, str]]:
            nonlocal count
            for key, subject, decided, recorded, kind in self._session.execute(
                statement.execution_options(yield_per=128)
            ):
                at = dt_from_db(decided, field_name="decided_at")
                seen = dt_from_db(recorded, field_name="recorded_at")
                if since <= at <= through and since <= seen <= through:
                    count += 1
                    yield key, subject, at, kind

        recent = nlargest(12, visible(), key=lambda item: (item[2], item[0]))
        return count, tuple(recent)

    def add(
        self,
        decision: DecisionRecord,
        *,
        idempotency_key: str,
        idempotency_payload_sha256: str,
    ) -> None:
        require_idempotency_storage(
            idempotency_key=idempotency_key,
            idempotency_payload_sha256=idempotency_payload_sha256,
        )
        require_subject_exists(self._session, decision.subject_id)
        if decision.primary_instrument_id is not None:
            require_instruments_exist(self._session, (decision.primary_instrument_id,))
        # position_context_snapshot_id: domain shape only (Phase 1I not landed)
        # Decision visible_at is recorded_at for both evidence observed_at and link.
        require_evidence_ids_linked_and_visible(
            self._session,
            subject_id=decision.subject_id,
            evidence_ids=decision.evidence_ids,
            observed_at_not_after=decision.recorded_at,
            linked_at_not_after=decision.recorded_at,
        )
        require_report_ids_visible(
            self._session,
            subject_id=decision.subject_id,
            report_ids=decision.report_ids,
            visible_at=decision.recorded_at,
        )
        require_thesis_revision_ids_visible(
            self._session,
            subject_id=decision.subject_id,
            thesis_revision_ids=decision.thesis_revision_ids,
            visible_at=decision.recorded_at,
        )
        require_external_note_revision_visible(
            self._session,
            subject_id=decision.subject_id,
            external_note_revision_id=decision.external_note_revision_id,
            visible_at=decision.decided_at,
            decision_instrument_id=decision.primary_instrument_id,
        )
        if decision.supersedes_decision_id is not None:
            old = self._session.get(DecisionRecordRow, decision.supersedes_decision_id)
            if old is None:
                raise InvalidResearchLink(
                    "superseded decision does not exist",
                    details={
                        "entity_type": "decision",
                        "supersedes_decision_id": decision.supersedes_decision_id,
                    },
                )
            require_same_subject_supersedes(
                new_subject_id=decision.subject_id,
                old_subject_id=old.subject_id,
                entity_type="decision",
                supersedes_id=decision.supersedes_decision_id,
            )
            require_visible_not_after(
                old_visible_at=dt_from_db(old.recorded_at, field_name="recorded_at"),
                new_visible_at=decision.recorded_at,
                entity_type="decision",
                supersedes_id=decision.supersedes_decision_id,
            )
        self._session.add(
            _to_row(
                decision,
                idempotency_key=idempotency_key,
                idempotency_payload_sha256=idempotency_payload_sha256,
            )
        )
        self._session.flush()

    def get(self, decision_id: str) -> DecisionRecord:
        row = self._session.get(DecisionRecordRow, decision_id)
        if row is None:
            raise ResearchMemoryNotFound(
                "DecisionRecord not found",
                details={"entity_type": "decision", "decision_id": decision_id},
            )
        return _to_domain(row)

    def get_by_idempotency_key(self, idempotency_key: str) -> DecisionRecord | None:
        stmt = select(DecisionRecordRow).where(DecisionRecordRow.idempotency_key == idempotency_key)
        row = self._session.scalars(stmt).first()
        if row is None:
            return None
        return _to_domain(row)

    def list_by_subject(
        self, subject_id: str, *, as_of: datetime | None = None
    ) -> tuple[DecisionRecord, ...]:
        return self.list_by_subjects((subject_id,), as_of=as_of)

    def list_by_subjects(
        self, subject_ids: tuple[str, ...], *, as_of: datetime | None = None
    ) -> tuple[DecisionRecord, ...]:
        if not subject_ids:
            return ()
        row = DecisionRecordRow
        stmt = select(row).where(row.subject_id.in_(subject_ids)).order_by(row.decision_id)
        if as_of is not None:
            stmt = stmt.where(func.julianday(row.recorded_at) <= func.julianday(dt_to_db(as_of)))
        decisions = (
            _to_domain(item)
            for item in self._session.scalars(stmt)
            if as_of is None or dt_from_db(item.recorded_at, field_name="recorded_at") <= as_of
        )
        return tuple(sorted(decisions, key=lambda item: item.recorded_at, reverse=True))

    def list_for_behavior(
        self,
        *,
        subject_ids: tuple[str, ...],
        instrument_ids: tuple[str, ...],
        recorded_by: datetime,
    ) -> tuple[DecisionRecord, ...]:
        """Read the cohort and exact successors needed to verify NO_ACTION reviews."""
        row = DecisionRecordRow
        stmt = select(row).where(
            func.julianday(row.recorded_at) <= func.julianday(dt_to_db(recorded_by))
        )
        if subject_ids:
            stmt = stmt.where(row.subject_id.in_(subject_ids))
        if instrument_ids:
            prior = row.__table__.alias("reviewed_decision")
            reviewed = select(prior.c.decision_id).where(
                prior.c.decision_id == row.supersedes_decision_id,
                prior.c.case_id == row.subject_id,
                prior.c.primary_instrument_id.in_(instrument_ids),
                prior.c.decision_type == DecisionType.NO_ACTION.value,
                prior.c.review_due_at.is_not(None),
            )
            stmt = stmt.where(or_(row.primary_instrument_id.in_(instrument_ids), reviewed.exists()))
        # Stored ISO timestamps can have different offsets. Compare aware instants
        # before rendering a row, keeping microseconds at the inclusion boundary.
        return tuple(
            _to_domain(row)
            for row in self._session.scalars(stmt)
            if dt_from_db(row.recorded_at, field_name="decision.recorded_at") <= recorded_by
        )

    def list_for_note(
        self, revision_id: str, *, as_of: datetime, limit: int,
    ) -> tuple[DecisionRecord, ...]:
        if type(limit) is not int or not 1 <= limit <= 101:
            raise ValueError("limit must be an int in [1, 101]")
        row = DecisionRecordRow
        statement = select(row.decision_id, row.recorded_at).where(
            row.external_note_revision_id == revision_id,
        )
        return self._visible_decisions(statement, as_of=as_of, limit=limit)

    def list_follow_ups(
        self, subject_id: str, decision_id: str, *, as_of: datetime, limit: int,
        offset: int = 0, recorded_from: datetime | None = None,
    ) -> tuple[DecisionRecord, ...]:
        row = DecisionRecordRow
        statement = select(row.decision_id, row.recorded_at).where(
            row.subject_id == subject_id,
            row.supersedes_decision_id == decision_id,
            row.decision_id != decision_id,
        )
        return self._visible_decisions(
            statement, as_of=as_of, limit=limit, offset=offset, recorded_from=recorded_from,
        )

    def list_for_instrument(
        self, subject_id: str, instrument_id: str, *, as_of: datetime, limit: int
    ) -> tuple[DecisionRecord, ...]:
        if type(limit) is not int or not 1 <= limit <= 101:
            raise ValueError("limit must be an int in [1, 101]")
        row = DecisionRecordRow
        statement = select(row.decision_id, row.recorded_at).where(
            row.subject_id == subject_id,
            row.primary_instrument_id == instrument_id,
        )
        return self._visible_decisions(statement, as_of=as_of, limit=limit)

    def _visible_decisions(
        self, statement: Select[tuple[str, str]], *, as_of: datetime, limit: int,
        offset: int = 0, recorded_from: datetime | None = None,
    ) -> tuple[DecisionRecord, ...]:
        row = DecisionRecordRow
        statement = statement.where(
            func.julianday(row.recorded_at) <= func.julianday(dt_to_db(as_of)),
        ).execution_options(yield_per=256)
        visible = (
            (when, key) for key, raw in self._session.execute(statement)
            if (when := dt_from_db(raw, field_name="recorded_at")) <= as_of
            and (recorded_from is None or when >= recorded_from)
        )
        page = nlargest(offset + limit, visible)
        return self._ordered_decisions([key for _, key in page[offset:]])

    def list_review_due(
        self,
        *,
        now: datetime,
        subject_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[DecisionRecord, ...]:
        """Return due Decisions not replaced by a later exact superseder.

        ``review_due_at`` is a point-in-time reminder on an append-only
        DecisionRecord.  A successor only clears the reminder when it names
        the exact Decision through ``supersedes_decision_id``; unrelated
        later Decisions must not hide it.  Callers deliberately receive a
        bounded page so they can keep ReviewItem reconciliation conservative
        when the bound is reached.
        """

        if type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError("limit must be an int in [1, 500]")
        if type(offset) is not int or offset < 0:
            raise ValueError("offset must be a non-negative int")
        row = DecisionRecordRow
        successor = row.__table__.alias("decision_successor")
        cutoff = func.julianday(dt_to_db(now))
        statement = select(
            row.decision_id, row.review_due_at, row.recorded_at, successor.c.recorded_at,
        ).outerjoin(
            successor,
            and_(
                successor.c.supersedes_decision_id == row.decision_id,
                successor.c.decision_id != row.decision_id,
                successor.c.case_id == row.subject_id,
                func.julianday(successor.c.recorded_at) <= cutoff,
                func.julianday(successor.c.recorded_at) >= func.julianday(row.recorded_at),
            ),
        ).where(
            func.julianday(row.review_due_at) <= cutoff,
            func.julianday(row.recorded_at) <= cutoff,
        )
        if subject_id is not None:
            statement = statement.where(row.subject_id == subject_id)
        # Compare aware times before pagination. SQLite's date precision is coarser.
        eligible: dict[str, tuple[datetime, datetime, str]] = {}
        superseded: set[str] = set()
        for key, raw_due, raw_recorded, raw_successor in self._session.execute(
            statement.execution_options(yield_per=256)
        ):
            due = dt_from_db(raw_due, field_name="review_due_at")
            recorded = dt_from_db(raw_recorded, field_name="recorded_at")
            if due > now or recorded > now:
                continue
            if raw_successor and recorded <= dt_from_db(
                raw_successor, field_name="successor.recorded_at",
            ) <= now:
                superseded.add(key)
            eligible[key] = (due, recorded, key)
        page = sorted(value for key, value in eligible.items() if key not in superseded)[
            offset : offset + limit
        ]
        return self._ordered_decisions([key for _, _, key in page])

    def _ordered_decisions(self, keys: list[str]) -> tuple[DecisionRecord, ...]:
        if not keys:
            return ()
        row = DecisionRecordRow
        rows = {
            item.decision_id: _to_domain(item)
            for item in self._session.scalars(select(row).where(row.decision_id.in_(keys)))
        }
        return tuple(rows[key] for key in keys)
