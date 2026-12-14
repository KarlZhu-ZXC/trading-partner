"""Account binding and explicit model identity for Antigravity CLI adapters."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, cast

from domain.common.errors import ConfigurationError

type AgyEffort = Literal["low", "medium", "high", "xhigh"]


@dataclass(frozen=True, slots=True)
class AgyNoteConfig:
    model: str
    account_sha256: str = field(repr=False)
    executable: Path
    timeout_seconds: float

    def __post_init__(self) -> None:
        if not re.fullmatch(r"gemini-4-(neon|hydrogen)-(low|medium|high|xhigh)", self.model):
            raise ConfigurationError("Unsupported EXTERNAL_NOTE_AGY_MODEL or effort")
        if not re.fullmatch("[0-9a-f]{64}", self.account_sha256):
            raise ConfigurationError("An approved EXTERNAL_NOTE_AGY_ACCOUNT_SHA256 is required")
        if not self.executable.is_absolute():
            raise ConfigurationError("EXTERNAL_NOTE_AGY_EXECUTABLE must be an absolute path")

    @property
    def reasoning_effort(self) -> AgyEffort:
        return cast(AgyEffort, self.model.rsplit("-", 1)[1])
