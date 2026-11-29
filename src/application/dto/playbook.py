"""Owner-authored rule versions stored through the existing Journal contract."""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator

from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class PlaybookContent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    format: Literal["playbook_v1"] = "playbook_v1"
    applicability: str = Field(min_length=1, max_length=2000)
    rules: tuple[Text, ...] = Field(min_length=1, max_length=12)
    status: Literal["ACTIVE", "RETIRED"] = "ACTIVE"


class PlaybookSaveInput(PlaybookContent):
    title: str = Field(min_length=1, max_length=200)
    instrument_ids: tuple[str, ...] = Field(default=(), max_length=20)
    supersedes_version_id: str | None = Field(default=None, pattern=r"^journal_[0-9a-f-]{36}$")
    confirmed: Literal[True]
    authorization_note: str = Field(min_length=1, max_length=1000)
    idempotency_key: str = Field(pattern=r"^console-playbook-[0-9a-f-]{36}$")

    @field_validator("instrument_ids")
    @classmethod
    def instruments(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        for instrument in value:
            try:
                parse_instrument_id(instrument)
            except DataContractError:
                raise ValueError("Use an exact Instrument ID") from None
        return tuple(dict.fromkeys(value))


class PlaybookSnapshot(PlaybookContent):
    method_code: str = Field(pattern=r"^playbook:[0-9a-f]{64}$")
    authorization_note: str = Field(min_length=1, max_length=1000)


class PlaybookVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    version_id: str
    supersedes_version_id: str | None
    created_at: AwareDatetime
    title: str
    instrument_ids: tuple[str, ...]
    snapshot: PlaybookSnapshot
