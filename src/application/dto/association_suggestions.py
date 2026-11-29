"""Closed, reference-only bindings and bounded model association suggestions."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictStr,
    field_validator,
    model_validator,
)

from application.dto.research_links import ResearchSourceLocatorPayload, ResearchSourcePayload

BoundedId = Annotated[StrictStr, Field(min_length=1, max_length=128, pattern=r"^\S+$")]
Fingerprint = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class AssociationTargetInput(_Closed):
    thesis_revision_id: BoundedId
    assumption_id: BoundedId


class AssociationTarget(AssociationTargetInput):
    target_index: int = Field(strict=True, ge=1, le=3)
    thesis_id: BoundedId
    revision_no: int = Field(strict=True, ge=1)
    # Pair digest: displayed source + target + raw-target content digest.
    fingerprint: Fingerprint


class AssociationContext(_Closed):
    schema_version: Literal[1] = 1
    subject_id: BoundedId
    owner_principal: BoundedId
    source: ResearchSourcePayload
    source_locator: ResearchSourceLocatorPayload
    source_reviewed_as_of: AwareDatetime
    targets: tuple[AssociationTarget, ...] = Field(min_length=1, max_length=3)
    material_fingerprint: Fingerprint

    @field_validator("schema_version", mode="before")
    @classmethod
    def strict_version(cls, value: object) -> object:
        if type(value) is not int:
            raise ValueError("Schema version must be an integer")
        return value

    @field_validator("source_reviewed_as_of", mode="before")
    @classmethod
    def explicit_cutoff(cls, value: object) -> object:
        if not isinstance(value, (str, datetime)):
            raise ValueError("Source cutoff must be an aware ISO 8601 timestamp")
        return value

    @model_validator(mode="after")
    def valid_targets_and_source(self) -> Self:
        if [t.target_index for t in self.targets] != list(range(1, len(self.targets) + 1)):
            raise ValueError("Target indices must be unique and contiguous")
        if len({t.assumption_id for t in self.targets}) != len(self.targets):
            raise ValueError("Targets must be unique")
        if self.source_locator.to_domain().source_kind != self.source.kind:
            raise ValueError("Source locator must match the source kind")
        return self


class PrepareAssociationInput(_Closed):
    source: ResearchSourcePayload
    source_locator: ResearchSourceLocatorPayload
    source_reviewed_as_of: AwareDatetime
    targets: tuple[AssociationTargetInput, ...] = Field(min_length=1, max_length=3)
    include_content: Literal[True]

    @field_validator("source_reviewed_as_of", mode="before")
    @classmethod
    def explicit_cutoff(cls, value: object) -> object:
        return AssociationContext.explicit_cutoff(value)

    @field_validator("include_content", mode="before")
    @classmethod
    def explicit_private_read(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit source-content read authorization is required")
        return value

    @model_validator(mode="after")
    def valid_targets_and_source(self) -> Self:
        if len({t.assumption_id for t in self.targets}) != len(self.targets):
            raise ValueError("Targets must be unique")
        if self.source_locator.to_domain().source_kind != self.source.kind:
            raise ValueError("Source locator must match the source kind")
        return self


class AssociationSuggestion(_Closed):
    target_index: int = Field(strict=True, ge=1, le=3)
    stance: Literal["supports", "contradicts", "uncertain"]
    rationale: StrictStr = Field(min_length=1, max_length=1000)
    limitations: StrictStr = Field(min_length=1, max_length=500)

    @field_validator("rationale", "limitations")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Suggestion text must not be blank")
        return value


class AssociationSuggestionEnvelope(_Closed):
    schema_version: Literal[1] = 1
    suggestions: tuple[AssociationSuggestion, ...] = Field(max_length=3)
    explanation: StrictStr = Field(min_length=1, max_length=500)

    @field_validator("schema_version", mode="before")
    @classmethod
    def strict_version(cls, value: object) -> object:
        return AssociationContext.strict_version(value)

    @field_validator("explanation")
    @classmethod
    def nonblank(cls, value: str) -> str:
        return AssociationSuggestion.nonblank(value)

    @model_validator(mode="after")
    def bounded_unique_result(self) -> Self:
        if len({row.target_index for row in self.suggestions}) != len(self.suggestions):
            raise ValueError("Suggestion targets must be unique")
        if len(self.model_dump_json().encode("utf-8")) > 8000:
            raise ValueError("Association result exceeds its byte limit")
        return self
