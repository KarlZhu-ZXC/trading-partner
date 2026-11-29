"""Explicit, read-only requests for a stored source's durable field locations."""

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from application.dto.research_links import ResearchSourceLocatorPayload, ResearchSourcePayload


class _SourceRead(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    source: ResearchSourcePayload
    as_of: AwareDatetime
    include_content: Literal[True]

    @field_validator("as_of", mode="before")
    @classmethod
    def explicit_cutoff(cls, value: object) -> object:
        if not isinstance(value, (str, datetime)):
            raise ValueError("Source read cutoff must be an aware ISO 8601 timestamp")
        return value

    @field_validator("include_content", mode="before")
    @classmethod
    def explicit_private_read(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit source-content read authorization is required")
        return value


class ListSourceLocationsInput(_SourceRead):
    offset: int = Field(default=0, strict=True, ge=0, le=100_000)
    limit: int = Field(default=20, strict=True, ge=1, le=20)


class ReadSourceLocationInput(_SourceRead):
    source_locator: ResearchSourceLocatorPayload
    text_offset: int = Field(default=0, strict=True, ge=0)
