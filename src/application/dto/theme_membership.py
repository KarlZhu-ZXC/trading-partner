"""Closed requests for explicitly reviewed Theme membership versions."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

ThemeInstruments = tuple[Annotated[str, Field(min_length=1, max_length=200)], ...]


class ThemeMembershipReceiptInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    theme_subject_id: str = Field(min_length=1, max_length=128)
    expected_version_id: str | None = Field(default=None, min_length=1, max_length=128)
    request_id: str = Field(pattern=r"^console-theme-[0-9a-f-]{36}$")


class ThemeMembershipSaveInput(ThemeMembershipReceiptInput):
    instrument_ids: ThemeInstruments
    confirmed: Literal[True]

    @field_validator("confirmed", mode="before")
    @classmethod
    def owner_confirmed(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit owner confirmation is required")
        return value


class ThemeMembershipDocument(ThemeMembershipReceiptInput):
    format: Literal["theme_membership_v1"] = "theme_membership_v1"
    instrument_ids: ThemeInstruments
