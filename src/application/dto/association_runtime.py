"""Closed, message-owned receipts for explicitly scoped private association turns."""

from __future__ import annotations

import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from application.dto.association_suggestions import (
    AssociationContext,
    AssociationSuggestionEnvelope,
)


class _AssociationReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    context: AssociationContext
    provider_id: str = Field(min_length=1, max_length=64, pattern=r"^[a-z0-9][a-z0-9._:-]*$")
    model: str = Field(min_length=1, max_length=256, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]*$")
    reasoning_effort: Literal["low", "medium", "high", "max"] | None = None

    @model_validator(mode="after")
    def explicit_provider(self) -> _AssociationReceipt:
        if self.provider_id == "auto":
            raise ValueError("An explicit provider is required")
        return self


class AssociationRequestReceipt(_AssociationReceipt):
    kind: Literal["request"] = "request"
    private_content_authorized: StrictBool
    contributor_training_opt_in: StrictBool = False

    @model_validator(mode="after")
    def consent(self) -> AssociationRequestReceipt:
        if not self.private_content_authorized or (
            "-contributor" in self.model.lower() and not self.contributor_training_opt_in
        ):
            raise ValueError("Explicit private-content consent is required")
        return self


class AssociationResultReceipt(_AssociationReceipt):
    kind: Literal["result"] = "result"
    user_message_id: str = Field(min_length=1, max_length=160)
    turn_id: str = Field(min_length=1, max_length=160)
    result: AssociationSuggestionEnvelope

    @model_validator(mode="after")
    def selected_targets(self) -> AssociationResultReceipt:
        selected = {target.target_index for target in self.context.targets}
        if any(row.target_index not in selected for row in self.result.suggestions):
            raise ValueError("Suggestion target is outside the prepared scope")
        return self


def association_receipt(value: object) -> AssociationRequestReceipt | AssociationResultReceipt:
    if not isinstance(value, dict):
        raise ValueError("Association receipt is unavailable")
    if value.get("kind") == "request":
        return AssociationRequestReceipt.model_validate(value)
    return AssociationResultReceipt.model_validate(value)


ASSOCIATION_MESSAGE_PREFIX = "association:"


def has_association_marker(value: str | None, external_ref: str | None = None) -> bool:
    """Malformed scoped receipts must never downgrade into ordinary history."""
    if external_ref and external_ref.startswith(ASSOCIATION_MESSAGE_PREFIX):
        return True
    if not value:
        return False
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        # Conservatively omit unreadable receipt messages; their scope is unknown.
        return True
    return not isinstance(parsed, dict) or "association" in parsed
