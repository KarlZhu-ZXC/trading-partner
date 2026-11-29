"""Owner-supplied protocol and capability metadata for optional OpenCode models."""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from application.ports.agent_model_provider import ModelReasoningEffort
from infrastructure.config.llm import LLMReasoningMode

_MODEL_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$"
OPENCODE_MODEL_ID = re.compile(_MODEL_ID_PATTERN)
OpenCodeModelId = Annotated[str, StringConstraints(pattern=_MODEL_ID_PATTERN)]
OpenCodeProtocol = Literal["chat", "responses", "messages", "google"]


class OpenCodeModelProfile(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    protocol: OpenCodeProtocol = "chat"
    reasoning_mode: LLMReasoningMode | None = None
    reasoning_efforts: tuple[ModelReasoningEffort, ...] | None = Field(default=None, min_length=1)
    # Supplying a budget explicitly approves a verified no-training free CLI model.
    cli_output_tokens: int | None = Field(default=None, ge=512, le=32_000)
    normalize_note_ordinals: bool = False


def is_free_cli_model(model: str) -> bool:
    return (
        OPENCODE_MODEL_ID.fullmatch(model) is not None
        and "/" not in model
        and ":" not in model
        and model.endswith("-free")
        and "contributor" not in model.casefold()
    )
