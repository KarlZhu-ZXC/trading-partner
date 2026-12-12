"""Console confirmation of an optional reason for one exact saved fill."""

from datetime import date
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from application.dto.investment_process import ProcessActivityAnchor


class ActivityReasonInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    anchor: ProcessActivityAnchor
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    expected_version_id: str | None = Field(max_length=128)
    purpose: Literal[
        "NEW_SIGNAL",
        "RETRY",
        "HEDGE",
        "TACTICAL",
        "LONG_TERM",
        "CHANGED_VIEW",
        "RISK_REDUCTION",
        "WITHDRAWN",
    ]
    role: Literal["CORE", "TACTICAL", "HEDGE", "OTHER"] | None = None
    process: Literal["SOUND", "MIXED", "POOR"] | None = None
    adherence: Literal["FOLLOWED", "DEVIATED", "NO_PLAN"] | None = None
    view_change: Literal["FORMED", "STRONGER", "WEAKER", "ABANDONED", "REBUILT"] | None = None
    lesson: Literal["ADOPTED", "RETIRED"] | None = None
    applicability: Literal["ACCOUNT", "INSTRUMENT"] | None = None
    valid_through: date | None = None
    sentence: str | None = Field(default=None, min_length=1, max_length=240, pattern=r"^[^\r\n]+$")
    request_id: str = Field(pattern=r"^activity-[a-f0-9-]{36}$")
    confirmed_by: Literal["user"]
    confirmation: Literal["save_activity_reason"]
    authorization_note: Literal["Confirm this reason for the selected saved fill."]

    @model_validator(mode="after")
    def coherent(self) -> Self:
        if self.sentence is not None and not self.sentence.strip():
            raise ValueError("Enter a non-empty sentence.")
        if self.purpose == "WITHDRAWN" and self.details():
            raise ValueError("Withdrawal cannot add feedback.")
        if self.lesson == "ADOPTED" and (not self.applicability or not self.sentence):
            raise ValueError("An adopted lesson requires text and scope.")
        if self.lesson != "ADOPTED" and (self.applicability or self.valid_through):
            raise ValueError("Only an adopted lesson can have scope and expiry.")
        return self

    def details(self) -> dict[str, str]:
        return self.model_dump(
            mode="json",
            exclude_none=True,
            include={
                "role",
                "process",
                "adherence",
                "view_change",
                "lesson",
                "applicability",
                "valid_through",
                "sentence",
            },
        )
