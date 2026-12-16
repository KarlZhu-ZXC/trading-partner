"""Read-only archived workflow repository port."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from pydantic import JsonValue

from domain.workflow.models import WorkflowRun


@dataclass(frozen=True, slots=True)
class WorkflowRunRecord:
    run: WorkflowRun
    request_payload_sha256: str
    heartbeat_at: datetime
    lease_expires_at: datetime
    fact_data: tuple[JsonValue | None, ...] = ()
    missing_capabilities: tuple[str, ...] = ()


class WorkflowRunRepository(Protocol):
    def get_record(self, run_id: str) -> WorkflowRunRecord: ...

    def get_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None: ...

    def get(self, run_id: str) -> WorkflowRun: ...
