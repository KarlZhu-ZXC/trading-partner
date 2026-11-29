"""Closed reference-only contracts for reviewed evidence-to-assumption links."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from domain.common.errors import DataContractError
from domain.research.evidence_impact import ResearchSourceRef
from domain.research.source_locator import ResearchSourceLocator


class ResearchSourceLocatorPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)

    kind: Literal["OBSERVATION_BLOCK", "EVIDENCE_TEXT", "EVIDENCE_FIELD", "MONITOR_FIELD"]
    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    block_ordinal: int | None = Field(default=None, strict=True, ge=0, le=1_000_000)
    path: list[StrictStr | StrictInt] = Field(default_factory=list, max_length=12)
    field: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def validate_locator(self) -> Self:
        try:
            self.to_domain()
        except DataContractError:
            raise ValueError("Invalid exact source locator") from None
        return self

    def to_domain(self) -> ResearchSourceLocator:
        return ResearchSourceLocator(
            self.kind, self.fingerprint, self.block_ordinal, tuple(self.path), self.field,
        )


class ResearchSourcePayload(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)

    kind: Literal["EVIDENCE", "OBSERVATION", "MONITOR"]
    source_id: str = Field(min_length=1, max_length=128)
    monitor_id: str | None = Field(default=None, min_length=1, max_length=128)
    rule_code: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def validate_reference(self) -> Self:
        try:
            self.to_domain()
        except DataContractError:
            raise ValueError("Invalid source reference identifiers") from None
        return self

    def to_domain(self) -> ResearchSourceRef:
        return ResearchSourceRef(self.kind, self.source_id, self.monitor_id, self.rule_code)


class EvidenceImpactCandidatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["evidence_impact"] = "evidence_impact"
    action: Literal["create", "revise", "retract"]
    impact_id: str | None = Field(default=None, min_length=1, max_length=128)
    expected_version: int | None = Field(default=None, ge=1)
    thesis_revision_id: str | None = Field(default=None, min_length=1, max_length=128)
    assumption_id: str | None = Field(default=None, min_length=1, max_length=128)
    source: ResearchSourcePayload | None = None
    source_locator: ResearchSourceLocatorPayload | None = None
    source_reviewed_as_of: AwareDatetime | None = None
    stance: Literal["supports", "contradicts", "uncertain"] = "uncertain"
    rationale: str = Field(min_length=1, max_length=4000)

    @field_validator("source_reviewed_as_of", mode="before")
    @classmethod
    def explicit_review_timestamp(cls, value: object) -> object:
        if value is not None and not isinstance(value, (str, datetime)):
            raise ValueError("Source reviewed cutoff must be an aware ISO 8601 timestamp")
        return value

    @field_validator("rationale")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A review rationale is required")
        return value.strip()

    @model_validator(mode="after")
    def validate_action(self) -> Self:
        if self.action == "create":
            if self.impact_id is not None or self.expected_version is not None:
                raise ValueError("create must not set an existing impact/version")
        elif self.impact_id is None or self.expected_version is None:
            raise ValueError("revise/retract requires an exact impact/version")
        if self.action in {"create", "revise"}:
            if self.thesis_revision_id is None or self.assumption_id is None or self.source is None:
                raise ValueError("An exact source, Thesis revision and assumption are required")
            if (self.source_locator is None) != (self.source_reviewed_as_of is None):
                raise ValueError("Source locator and reviewed cutoff are required together")
            if (
                self.source_locator is not None
                and self.source_locator.to_domain().source_kind != self.source.kind
            ):
                raise ValueError("Source locator does not match the source kind")
        elif (
            any(
                value is not None
                for value in (
                    self.thesis_revision_id,
                    self.assumption_id,
                    self.source,
                    self.source_locator,
                    self.source_reviewed_as_of,
                )
            )
            or self.stance != "uncertain"
        ):
            raise ValueError("retract cannot change the prior target or source")
        return self


class EvidenceImpactDTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, from_attributes=True)

    impact_id: str
    version: int
    subject_id: str
    thesis_id: str
    thesis_revision_id: str
    assumption_id: str
    source: ResearchSourcePayload
    stance: str
    rationale: str
    state: str
    confirmed_at: AwareDatetime
    confirmed_by: str
    candidate_id: str
    source_locator: ResearchSourceLocatorPayload | None = None
    source_reviewed_as_of: AwareDatetime | None = None
