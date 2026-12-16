"""SQLAlchemy read-only archived workflow repository."""

from __future__ import annotations

import json
from datetime import datetime
from typing import cast

from pydantic import JsonValue
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from application.ports.workflow_run_repository import (
    WorkflowRunRecord,
)
from domain.common.errors import WorkflowRunNotFound
from domain.workflow.enums import WorkflowRunStatus, WorkflowType
from domain.workflow.models import WorkflowRun, WorkflowStepReceipt
from infrastructure.persistence.orm import (
    WorkflowRunFactArtifactRow,
    WorkflowRunRow,
    WorkflowRunStepRow,
)


class SqlAlchemyWorkflowRunRepository:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine


    def get_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        with Session(self._engine) as session:
            row = session.scalar(
                select(WorkflowRunRow).where(WorkflowRunRow.idempotency_key == idempotency_key)
            )
            if row is None:
                return None
            return self._hydrate_record(session, row)

    def get_record(self, run_id: str) -> WorkflowRunRecord:
        with Session(self._engine) as session:
            row = session.get(WorkflowRunRow, run_id)
            if row is None:
                raise WorkflowRunNotFound("Workflow run was not found")
            return self._hydrate_record(session, row)

    def get(self, run_id: str) -> WorkflowRun:
        return self.get_record(run_id).run

    @staticmethod
    def _hydrate_record(session: Session, row: WorkflowRunRow) -> WorkflowRunRecord:
        step_rows = tuple(
            session.scalars(
                select(WorkflowRunStepRow)
                .where(WorkflowRunStepRow.run_id == row.run_id)
                .order_by(WorkflowRunStepRow.ordinal)
            )
        )
        artifact_rows = tuple(
            session.scalars(
                select(WorkflowRunFactArtifactRow)
                .where(WorkflowRunFactArtifactRow.run_id == row.run_id)
                .order_by(WorkflowRunFactArtifactRow.ordinal)
            )
        )
        run = WorkflowRun(
            run_id=row.run_id,
            workflow_type=WorkflowType(row.workflow_type),
            subject_id=row.subject_id,
            instrument_id=row.instrument_id,
            requested_as_of=datetime.fromisoformat(row.requested_as_of),
            started_at=datetime.fromisoformat(row.started_at),
            completed_at=(datetime.fromisoformat(row.completed_at) if row.completed_at else None),
            status=WorkflowRunStatus(row.status),
            steps=tuple(
                WorkflowStepReceipt(
                    ordinal=item.ordinal,
                    step_name=item.step_name,
                    tool_name=item.tool_name,
                    required=bool(item.required),
                    ok=bool(item.ok),
                    degraded=bool(item.degraded),
                    request_id=item.request_id,
                    as_of=datetime.fromisoformat(item.as_of),
                    source_names=item.source_names,
                    warning_codes=item.warning_codes,
                    error_codes=item.error_codes,
                )
                for item in step_rows
            ),
            report_id=row.report_id,
            execution_effect=False,
        )
        fact_data = tuple(
            cast(JsonValue | None, json.loads(item.payload_json)) for item in artifact_rows
        )
        return WorkflowRunRecord(
            run=run,
            request_payload_sha256=row.request_payload_sha256,
            heartbeat_at=datetime.fromisoformat(row.heartbeat_at),
            lease_expires_at=datetime.fromisoformat(row.lease_expires_at),
            fact_data=fact_data,
            missing_capabilities=row.missing_capabilities,
        )
