"""Exact, explicitly reviewed Catalyst outcome notes for Console."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class CatalystImpactInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    event_version: int = Field(strict=True, ge=1)
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)
    instrument_id: str | None = Field(default=None, min_length=1, max_length=160)
    as_of: str = Field(min_length=1, max_length=64)
    valuation_journal_id: str | None = Field(default=None, min_length=1, max_length=128)
    affected_assumption: str = Field(min_length=1, max_length=3000)
    valuation_impact: str = Field(default="", max_length=3000)
    review_condition: str = Field(default="", max_length=3000)
    authorization_note: str = Field(min_length=1, max_length=500)
    confirmed: Literal[True]
    idempotency_key: str = Field(min_length=1, max_length=128)

    @field_validator("confirmed", mode="before")
    @classmethod
    def confirmation(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit true confirmation is required")
        return value

    @field_validator("affected_assumption", "authorization_note", "idempotency_key")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Non-blank text is required")
        return value

    @field_validator("as_of")
    @classmethod
    def aware_cutoff(cls, value: str) -> str:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("An aware cutoff is required")
        return value
