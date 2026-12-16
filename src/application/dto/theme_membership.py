"""Archived Theme membership document format."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

ThemeInstruments = tuple[Annotated[str, Field(min_length=1, max_length=200)], ...]


class ThemeMembershipDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    theme_subject_id: str = Field(min_length=1, max_length=128)
    expected_version_id: str | None = Field(default=None, min_length=1, max_length=128)
    request_id: str = Field(pattern=r"^console-theme-[0-9a-f-]{36}$")
    format: Literal["theme_membership_v1"] = "theme_membership_v1"
    instrument_ids: ThemeInstruments
