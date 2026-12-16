"""SQLAlchemy persistence for immutable Trade Retro records."""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import UTC, date, datetime
from heapq import nlargest
from itertools import batched

from sqlalchemy import case, func, select, tuple_
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from application.ports.trade_retro_repository import AcceptedReviewActions
from domain.common.errors import (
    DataContractError,
    IdempotencyConflict,
    PersistenceError,
    TradeRetroReviewVersionConflict,
)
from domain.retro.enums import (
    TradeRetroFindingReviewStatus,
    TradeRetroReviewStatus,
    TradeRetroSeverity,
    TradeRetroStatus,
)
from domain.retro.models import (
    TradeRetroExportReceipt,
    TradeRetroFinding,
    TradeRetroFindingReview,
    TradeRetroPlanEntry,
    TradeRetroPlanSnapshot,
    TradeRetroReviewRevision,
    TradeRetroRun,
    TradeRetroRunHeader,
)
from infrastructure.persistence.orm.trade_retro import (
    TradeRetroExportReceiptRow,
    TradeRetroPlanSnapshotRow,
    TradeRetroReviewRevisionRow,
    TradeRetroRunRow,
)

_RUN_ORDER = (
    TradeRetroRunRow.period_end.desc(),
    TradeRetroRunRow.generated_at.desc(),
    TradeRetroRunRow.run_id.desc(),
)


def _validate_run_limit(limit: int) -> None:
    if type(limit) is not int or not 1 <= limit <= 100:
        raise DataContractError("Trade Retro run limit must be between 1 and 100")


def _dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _snapshot(row: TradeRetroPlanSnapshotRow) -> TradeRetroPlanSnapshot:
    entries = json.loads(row.entries_json)
    return TradeRetroPlanSnapshot(
        snapshot_id=row.snapshot_id,
        period_start=datetime.fromisoformat(row.period_start),
        period_end=datetime.fromisoformat(row.period_end),
        captured_at=datetime.fromisoformat(row.captured_at),
        entries=tuple(
            TradeRetroPlanEntry(
                **{
                    **item,
                    "condition_codes": tuple(item["condition_codes"]),
                    "decision_records": tuple(tuple(record) for record in item["decision_records"]),
                }
            )
            for item in entries
        ),
        idempotency_key=row.idempotency_key,
        schema_version=row.schema_version,
    )


def _run(row: TradeRetroRunRow) -> TradeRetroRun:
    findings = tuple(
        TradeRetroFinding(
            code=item["code"],
            severity=TradeRetroSeverity(item["severity"]),
            title=item["title"],
            detail=item["detail"],
            instrument_id=item.get("instrument_id"),
            transaction_ids=tuple(item["transaction_ids"]),
            plan_id=item.get("plan_id"),
        )
        for item in json.loads(row.findings_json)
    )
    return TradeRetroRun(
        run_id=row.run_id,
        period_start=datetime.fromisoformat(row.period_start),
        period_end=datetime.fromisoformat(row.period_end),
        generated_at=datetime.fromisoformat(row.generated_at),
        status=TradeRetroStatus(row.status),
        plan_snapshot_id=row.plan_snapshot_id,
        transaction_ids=tuple(json.loads(row.transaction_ids_json)),
        findings=findings,
        warning_codes=tuple(json.loads(row.warning_codes_json)),
        summary_markdown=row.summary_markdown,
        llm_provider=row.llm_provider,
        llm_model=row.llm_model,
        idempotency_key=row.idempotency_key,
        algorithm_version=row.algorithm_version,
        schema_version=row.schema_version,
        execution_effect=bool(row.execution_effect),
    )


def _export(row: TradeRetroExportReceiptRow) -> TradeRetroExportReceipt:
    return TradeRetroExportReceipt(
        receipt_id=row.receipt_id,
        run_id=row.run_id,
        target_path=row.target_path,
        content_sha256=row.content_sha256,
        exported_at=datetime.fromisoformat(row.exported_at),
        idempotency_key=row.idempotency_key,
        review_version=row.review_version,
    )


def _review(row: TradeRetroReviewRevisionRow) -> TradeRetroReviewRevision:
    return TradeRetroReviewRevision(
        review_id=row.review_id,
        run_id=row.run_id,
        version=row.version,
        status=TradeRetroReviewStatus(row.status),
        note_markdown=row.note_markdown,
        action_items=tuple(json.loads(row.action_items_json)),
        finding_reviews=tuple(
            TradeRetroFindingReview(
                finding_key=item["finding_key"],
                status=TradeRetroFindingReviewStatus(item["status"]),
                note=item.get("note"),
                followup=item.get("followup"),
                question_id=item.get("question_id"),
                question_version=item.get("question_version"),
            )
            for item in json.loads(row.finding_reviews_json)
        ),
        reviewed_by=row.reviewed_by,
        authorization_note=row.authorization_note,
        created_at=datetime.fromisoformat(row.created_at),
        idempotency_key=row.idempotency_key,
        schema_version=row.schema_version,
        execution_effect=bool(row.execution_effect),
    )


class SqlAlchemyTradeRetroRepository:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def append_plan_snapshot(self, value: TradeRetroPlanSnapshot) -> TradeRetroPlanSnapshot:
        existing = self.get_plan_snapshot_by_idempotency_key(value.idempotency_key)
        if existing is not None:
            if existing == value:
                return existing
            raise IdempotencyConflict("Trade Retro plan snapshot idempotency key was reused")
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    TradeRetroPlanSnapshotRow(
                        snapshot_id=value.snapshot_id,
                        period_start=value.period_start.isoformat(),
                        period_end=value.period_end.isoformat(),
                        captured_at=value.captured_at.isoformat(),
                        entries_json=_dump([asdict(item) for item in value.entries]),
                        idempotency_key=value.idempotency_key,
                        schema_version=value.schema_version,
                    )
                )
        except IntegrityError as exc:
            raise PersistenceError("Trade Retro plan snapshot persistence conflict") from exc
        return value

    def get_plan_snapshot_by_idempotency_key(self, key: str) -> TradeRetroPlanSnapshot | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TradeRetroPlanSnapshotRow).where(
                    TradeRetroPlanSnapshotRow.idempotency_key == key
                )
            )
            return _snapshot(row) if row is not None else None

    def get_plan_snapshot(self, snapshot_id: str) -> TradeRetroPlanSnapshot | None:
        with Session(self._engine) as session:
            row = session.get(TradeRetroPlanSnapshotRow, snapshot_id)
            return _snapshot(row) if row is not None else None

    def get_plan_snapshots(
        self, snapshot_ids: tuple[str, ...]
    ) -> dict[str, TradeRetroPlanSnapshot]:
        if not snapshot_ids:
            return {}
        with Session(self._engine) as session:
            rows = session.scalars(
                select(TradeRetroPlanSnapshotRow).where(
                    TradeRetroPlanSnapshotRow.snapshot_id.in_(set(snapshot_ids))
                )
            )
            values = (_snapshot(row) for row in rows)
            return {value.snapshot_id: value for value in values}

    def latest_plan_snapshot_for_period(
        self, *, period_start: datetime, period_end: datetime
    ) -> TradeRetroPlanSnapshot | None:
        # ISO strings with different offsets do not sort by instant. Resolve exact periods
        # and the microsecond cutoff before loading the winning snapshot's entries.
        row = TradeRetroPlanSnapshotRow
        start = func.julianday(period_start.isoformat())
        stmt = select(row.snapshot_id, row.period_start, row.period_end, row.captured_at).where(
            func.julianday(row.period_start) == start,
            func.julianday(row.period_end) == func.julianday(period_end.isoformat()),
            func.julianday(row.captured_at) <= start,
        )
        with Session(self._engine) as session:
            latest = max((
                (captured, key)
                for key, left, right, at in session.execute(stmt)
                if datetime.fromisoformat(left) == period_start
                and datetime.fromisoformat(right) == period_end
                and (captured := datetime.fromisoformat(at)) <= period_start
            ), default=None)
            return _snapshot(session.get_one(row, latest[1])) if latest else None

    def append_run(self, value: TradeRetroRun) -> TradeRetroRun:
        existing = self.get_run_by_idempotency_key(value.idempotency_key)
        if existing is not None:
            if existing == value:
                return existing
            raise IdempotencyConflict("Trade Retro run idempotency key was reused")
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    TradeRetroRunRow(
                        run_id=value.run_id,
                        period_start=value.period_start.isoformat(),
                        period_end=value.period_end.isoformat(),
                        generated_at=value.generated_at.isoformat(),
                        status=value.status.value,
                        plan_snapshot_id=value.plan_snapshot_id,
                        transaction_ids_json=_dump(value.transaction_ids),
                        findings_json=_dump(
                            [
                                {
                                    **asdict(item),
                                    "severity": item.severity.value,
                                }
                                for item in value.findings
                            ]
                        ),
                        warning_codes_json=_dump(value.warning_codes),
                        summary_markdown=value.summary_markdown,
                        llm_provider=value.llm_provider,
                        llm_model=value.llm_model,
                        idempotency_key=value.idempotency_key,
                        algorithm_version=value.algorithm_version,
                        schema_version=value.schema_version,
                        execution_effect=int(value.execution_effect),
                    )
                )
        except IntegrityError as exc:
            raise PersistenceError("Trade Retro run persistence conflict") from exc
        return value

    def get_run(self, run_id: str) -> TradeRetroRun | None:
        with Session(self._engine) as session:
            row = session.get(TradeRetroRunRow, run_id)
            return _run(row) if row is not None else None

    def get_run_by_idempotency_key(self, key: str) -> TradeRetroRun | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TradeRetroRunRow).where(TradeRetroRunRow.idempotency_key == key)
            )
            return _run(row) if row is not None else None

    def list_runs(self, limit: int, offset: int = 0) -> tuple[TradeRetroRun, ...]:
        _validate_run_limit(limit)
        if type(offset) is not int or offset < 0:
            raise DataContractError("Trade Retro run offset must be non-negative")
        with Session(self._engine) as session:
            rows = session.scalars(
                select(TradeRetroRunRow)
                .order_by(*_RUN_ORDER)
                .offset(offset)
                .limit(limit)
            )
            return tuple(_run(row) for row in rows)

    def list_run_headers(
        self, limit: int, *, decisions: tuple[tuple[str, str], ...], as_of: datetime,
    ) -> tuple[TradeRetroRunHeader, ...]:
        _validate_run_limit(limit)
        if not decisions:
            return ()
        run, snapshot = TradeRetroRunRow, TradeRetroPlanSnapshotRow
        valid = func.json_valid(snapshot.entries_json) == 1
        entries = func.json_each(case((valid, snapshot.entries_json), else_="[]")).table_valued(
            "value", "type", joins_implicitly=True,
        )
        entry = case((entries.c.type == "object", entries.c.value), else_="{}")
        records = func.json_each(entry, "$.decision_records").table_valued(
            "value", "type", joins_implicitly=True,
        )
        record = case((records.c.type == "array", records.c.value), else_="[]")
        matched = select(1).where(tuple_(
            func.json_extract(entry, "$.subject_id"), func.json_extract(record, "$[0]"),
        ).in_(decisions)).correlate(snapshot).exists()
        unreadable = snapshot.snapshot_id.is_(None) | ~valid
        statement = select(
            run.run_id, run.period_start, run.period_end,
            run.generated_at, run.status, run.plan_snapshot_id,
        ).outerjoin(snapshot, run.plan_snapshot_id == snapshot.snapshot_id).where(
            run.plan_snapshot_id.is_not(None),
            func.julianday(run.generated_at) <= func.julianday(as_of.isoformat()),
            unreadable | matched,
        )
        # Rank aware instants after SQLite's coarse cutoff prefilter.
        with Session(self._engine) as session:
            headers = (
                (not unknown, TradeRetroRunHeader(
                    run_id=run_id,
                    period_start=datetime.fromisoformat(start),
                    period_end=datetime.fromisoformat(end),
                    generated_at=generated_at,
                    status=TradeRetroStatus(status),
                    plan_snapshot_id=snapshot_id,
                ))
                for run_id, start, end, generated, status, snapshot_id, unknown in session.execute(
                    statement.add_columns(unreadable).execution_options(yield_per=256)
                )
                if (generated_at := datetime.fromisoformat(generated)) <= as_of
            )
            return tuple(header for _, header in nlargest(
                limit, headers,
                key=lambda item: (
                    item[0], item[1].period_end, item[1].generated_at, item[1].run_id,
                ),
            ))

    def list_accepted_reviews_by_period(
        self, start: date, end: date, *, cutoff: datetime,
    ) -> tuple[AcceptedReviewActions, ...]:
        run, review = TradeRetroRunRow, TradeRetroReviewRevisionRow
        metadata = (
            select(
                run.period_start, run.period_end, run.generated_at, run.run_id,
                review.review_id, review.version, review.created_at,
                func.json_array_length(review.action_items_json),
            )
            .join(review, review.run_id == run.run_id)
            .where(
                review.status == TradeRetroReviewStatus.ACCEPTED.value,
                review.reviewed_by == "user",
            )
            .order_by(review.version.desc())
        )
        latest: dict[str, tuple[tuple[datetime, datetime, str], AcceptedReviewActions]] = {}
        with Session(self._engine) as session:
            for row in session.execute(metadata.execution_options(yield_per=256)):
                (raw_start, raw_end, raw_run_at, run_id,
                 review_id, version, raw_review_at, count) = row
                if run_id in latest:
                    continue
                # SQLite date and text comparisons lose precision or misorder offsets.
                period_end = datetime.fromisoformat(raw_end)
                run_at = datetime.fromisoformat(raw_run_at)
                review_at = datetime.fromisoformat(raw_review_at)
                if (
                    not start <= period_end.astimezone(UTC).date() <= end
                    or run_at > cutoff or review_at > cutoff
                ):
                    continue
                latest[run_id] = (
                    (period_end, run_at, run_id),
                    AcceptedReviewActions(
                        run_id, review_id, version, datetime.fromisoformat(raw_start),
                        period_end, review_at, count,
                    ),
                )
        ordered = sorted(latest.values(), key=lambda item: item[0], reverse=True)
        return tuple(selected for _, selected in ordered)

    def append_review(self, value: TradeRetroReviewRevision) -> TradeRetroReviewRevision:
        existing = self.get_review_by_idempotency_key(value.idempotency_key)
        if existing is not None:
            if existing == value:
                return existing
            raise IdempotencyConflict("Trade Retro review idempotency key was reused")
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    TradeRetroReviewRevisionRow(
                        review_id=value.review_id,
                        run_id=value.run_id,
                        version=value.version,
                        status=value.status.value,
                        note_markdown=value.note_markdown,
                        action_items_json=_dump(value.action_items),
                        finding_reviews_json=_dump(
                            [
                                {
                                    "finding_key": item.finding_key,
                                    "status": item.status.value,
                                    "note": item.note,
                                    "followup": item.followup,
                                    "question_id": item.question_id,
                                    "question_version": item.question_version,
                                }
                                for item in value.finding_reviews
                            ]
                        ),
                        reviewed_by=value.reviewed_by,
                        authorization_note=value.authorization_note,
                        created_at=value.created_at.isoformat(),
                        idempotency_key=value.idempotency_key,
                        schema_version=value.schema_version,
                        execution_effect=int(value.execution_effect),
                    )
                )
        except IntegrityError as exc:
            raise TradeRetroReviewVersionConflict(
                "Trade Retro review version changed before this revision was saved",
                details={"run_id": value.run_id, "attempted_version": value.version},
            ) from exc
        return value

    def get_review_by_idempotency_key(self, key: str) -> TradeRetroReviewRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TradeRetroReviewRevisionRow).where(
                    TradeRetroReviewRevisionRow.idempotency_key == key
                )
            )
            return _review(row) if row is not None else None

    def get_review_version(self, run_id: str, version: int) -> TradeRetroReviewRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(select(TradeRetroReviewRevisionRow).where(
                TradeRetroReviewRevisionRow.run_id == run_id,
                TradeRetroReviewRevisionRow.version == version,
            ))
            return _review(row) if row is not None else None

    def get_review(self, review_id: str) -> TradeRetroReviewRevision | None:
        with Session(self._engine) as session:
            row = session.get(TradeRetroReviewRevisionRow, review_id)
            return _review(row) if row is not None else None

    def latest_review(self, run_id: str) -> TradeRetroReviewRevision | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TradeRetroReviewRevisionRow)
                .where(TradeRetroReviewRevisionRow.run_id == run_id)
                .order_by(TradeRetroReviewRevisionRow.version.desc())
                .limit(1)
            )
            return _review(row) if row is not None else None

    def list_reviews(
        self, run_id: str, *, limit: int = 100
    ) -> tuple[TradeRetroReviewRevision, ...]:
        with Session(self._engine) as session:
            rows = session.scalars(
                select(TradeRetroReviewRevisionRow)
                .where(TradeRetroReviewRevisionRow.run_id == run_id)
                .order_by(TradeRetroReviewRevisionRow.version.desc())
                .limit(limit)
            )
            return tuple(_review(row) for row in rows)

    def list_reviews_for_runs(
        self,
        run_ids: tuple[str, ...],
        *,
        limit_per_run: int = 100,
        as_of: datetime | None = None,
    ) -> dict[str, tuple[TradeRetroReviewRevision, ...]]:
        if type(limit_per_run) is not int or not 1 <= limit_per_run <= 500:
            raise DataContractError("Trade Retro review limit must be between 1 and 500")
        if not run_ids:
            return {}
        run_keys = set(run_ids)
        if as_of is None and len(run_keys) == 1:
            key = run_ids[0]
            versions = self.list_reviews(key, limit=limit_per_run)
            return {key: versions} if versions else {}
        row_type = TradeRetroReviewRevisionRow
        if as_of is not None:
            return self._reviews_visible_by(run_keys, limit_per_run, as_of)
        # Rank only keys, then hydrate just the requested immutable versions.
        ranked = (
            select(
                row_type.review_id,
                func.row_number().over(
                    partition_by=row_type.run_id, order_by=row_type.version.desc()
                ).label("position"),
            )
            .where(row_type.run_id.in_(run_keys))
            .subquery()
        )
        statement = (
            select(row_type)
            .join(ranked, row_type.review_id == ranked.c.review_id)
            .where(ranked.c.position <= limit_per_run)
            .order_by(row_type.run_id, row_type.version.desc())
        )
        grouped: dict[str, list[TradeRetroReviewRevision]] = {}
        with Session(self._engine) as session:
            for row in session.scalars(statement):
                grouped.setdefault(row.run_id, []).append(_review(row))
        return {run_id: tuple(values) for run_id, values in grouped.items()}

    def _reviews_visible_by(
        self, run_ids: set[str], limit: int, as_of: datetime,
    ) -> dict[str, tuple[TradeRetroReviewRevision, ...]]:
        row = TradeRetroReviewRevisionRow
        metadata = select(row.run_id, row.review_id, row.created_at).where(
            row.run_id.in_(run_ids),
            func.julianday(row.created_at) <= func.julianday(as_of.isoformat()),
        ).order_by(row.run_id, row.version.desc())
        selected: dict[str, list[str]] = {}
        with Session(self._engine) as session:
            for run_id, review_id, created_at in session.execute(
                metadata.execution_options(yield_per=256)
            ):
                ids = selected.setdefault(run_id, [])
                if len(ids) < limit and datetime.fromisoformat(created_at) <= as_of:
                    ids.append(review_id)
            reviews = {
                item.review_id: _review(item)
                for batch in batched((key for ids in selected.values() for key in ids), 500,
                                     strict=False)
                for item in session.scalars(select(row).where(row.review_id.in_(batch)))
            }
        return {
            run_id: tuple(reviews[key] for key in ids)
            for run_id, ids in selected.items() if ids
        }

    def append_export(self, value: TradeRetroExportReceipt) -> TradeRetroExportReceipt:
        existing = self.get_export_by_idempotency_key(value.idempotency_key)
        if existing is not None:
            if existing == value:
                return existing
            raise IdempotencyConflict("Trade Retro export idempotency key was reused")
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    TradeRetroExportReceiptRow(
                        receipt_id=value.receipt_id,
                        run_id=value.run_id,
                        target_path=value.target_path,
                        content_sha256=value.content_sha256,
                        exported_at=value.exported_at.isoformat(),
                        idempotency_key=value.idempotency_key,
                        review_version=value.review_version,
                    )
                )
        except IntegrityError as exc:
            raise PersistenceError("Trade Retro export persistence conflict") from exc
        return value

    def get_export_by_idempotency_key(self, key: str) -> TradeRetroExportReceipt | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(TradeRetroExportReceiptRow).where(
                    TradeRetroExportReceiptRow.idempotency_key == key
                )
            )
            return _export(row) if row is not None else None
