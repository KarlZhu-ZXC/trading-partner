"""Closed pointers into immutable research sources, independent of display pagination."""

from __future__ import annotations

import re
from dataclasses import dataclass

from domain.common.errors import DataContractError

_SOURCE_KINDS = {
    "OBSERVATION_BLOCK": "OBSERVATION",
    "EVIDENCE_TEXT": "EVIDENCE",
    "EVIDENCE_FIELD": "EVIDENCE",
    "MONITOR_FIELD": "MONITOR",
}
MONITOR_LOCATOR_FIELDS = frozenset(
    {
        "observed_value",
        "threshold_value",
        "distance_value",
        "distance_percent",
        "state",
    }
)


@dataclass(frozen=True, slots=True)
class ResearchSourceLocator:
    """One source block/field plus a fingerprint of its original value and attribution.

    Values remain in their original repository. A locator never contains private
    source text, a display offset, an expression, or a provider response path.
    """

    kind: str
    fingerprint: str
    block_ordinal: int | None = None
    path: tuple[str | int, ...] = ()
    field: str | None = None

    def __post_init__(self) -> None:
        if self.kind not in _SOURCE_KINDS:
            raise DataContractError("Unknown source locator kind")
        if (
            not isinstance(self.fingerprint, str)
            or re.fullmatch(r"[0-9a-f]{64}", self.fingerprint) is None
        ):
            raise DataContractError("Source locator requires a canonical fingerprint")
        if not isinstance(self.path, tuple) or len(self.path) > 12:
            raise DataContractError("Source field path exceeds its bounds")
        text_length = 0
        for part in self.path:
            if type(part) is str and 1 <= len(part) <= 128:
                text_length += len(part)
            elif type(part) is int and 0 <= part <= 1_000_000:
                continue
            else:
                raise DataContractError("Source field path has an invalid segment")
        if text_length > 512:
            raise DataContractError("Source field path exceeds its bounds")
        if self.kind == "OBSERVATION_BLOCK":
            if (
                type(self.block_ordinal) is not int
                or not 0 <= self.block_ordinal <= 1_000_000
                or self.path
                or self.field is not None
            ):
                raise DataContractError("Observation locator requires one original block ordinal")
        elif self.kind == "EVIDENCE_TEXT":
            if self.block_ordinal is not None or self.path or self.field is not None:
                raise DataContractError("Evidence text locator cannot select another field")
        elif self.kind == "EVIDENCE_FIELD":
            if not self.path or self.block_ordinal is not None or self.field is not None:
                raise DataContractError("Structured evidence locator requires one leaf path")
        elif (
            self.block_ordinal is not None or self.path or self.field not in MONITOR_LOCATOR_FIELDS
        ):
            raise DataContractError("Monitor locator requires one supported saved fact field")

    @property
    def source_kind(self) -> str:
        return _SOURCE_KINDS[self.kind]


__all__ = ["MONITOR_LOCATOR_FIELDS", "ResearchSourceLocator"]
