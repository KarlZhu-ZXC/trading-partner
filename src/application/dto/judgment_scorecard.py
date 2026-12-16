"""Closed application DTOs for Judgment Scorecard S0/S1 runs."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from domain.scorecard.models import (
    JudgmentScorecardRun,
    ScorecardDimension,
)


class _DTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)


class JudgmentScorecardHistoryInput(_DTO):
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)
    thesis_id: str | None = Field(default=None, min_length=1, max_length=128)
    limit: int = Field(default=20, ge=1, le=50)
    offset: int = Field(default=0, ge=0)
    outcome: str | None = Field(default=None, pattern="^[A-Z0-9_]{1,96}$")


class ScorecardSourceRefDTO(_DTO):
    kind: str
    entity_id: str
    version: int | None


class ScorecardDimensionDTO(_DTO):
    code: str
    status: str
    result_code: str
    title: str
    summary: str
    facts: tuple[tuple[str, str], ...]
    source_refs: tuple[ScorecardSourceRefDTO, ...]
    limitation_codes: tuple[str, ...]

    @classmethod
    def from_domain(cls, value: ScorecardDimension) -> ScorecardDimensionDTO:
        return cls.model_validate(value)


class JudgmentScorecardRunDTO(_DTO):
    scorecard_id: str
    subject_id: str
    subject_title: str
    thesis_id: str
    thesis_title: str
    thesis_revision_id: str
    thesis_revision_no: int
    generated_at: datetime
    status: str
    dimensions: tuple[ScorecardDimensionDTO, ...]
    warning_codes: tuple[str, ...]
    input_fingerprint: str
    idempotency_key: str
    algorithm_version: str
    schema_version: int
    execution_effect: bool

    @classmethod
    def from_domain(cls, value: JudgmentScorecardRun) -> JudgmentScorecardRunDTO:
        return cls.model_validate(value)


class JudgmentScorecardHistoryDTO(_DTO):
    runs: tuple[JudgmentScorecardRunDTO, ...]
    outcome_codes: tuple[str, ...] = ()
    total: int
    has_more: bool
