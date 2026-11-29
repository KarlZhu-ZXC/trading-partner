"""Application ports for source snapshots and confirmed evidence impacts."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from domain.research.evidence_impact import (
    EvidenceImpact,
    ResearchSourceRef,
    ResearchSourceSnapshot,
)
from domain.research.source_locator import ResearchSourceLocator


@dataclass(frozen=True, slots=True)
class ResearchSourceContent:
    """Stored representations, never an inferred original or provider payload."""

    sections: tuple[tuple[str, str], ...]
    author: str | None
    recorded_by: str | None
    warning_codes: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ResearchSourceLocation:
    """One exact stored field/block before presentation redaction; never a provider read."""

    locator: ResearchSourceLocator
    label: str
    text: str
    author: str | None
    recorded_by: str | None
    warning_codes: tuple[str, ...] = ()


class EvidenceImpactRepository(Protocol):
    def get(self, impact_id: str, version: int | None = None) -> EvidenceImpact | None: ...

    def list_by_subject(
        self,
        subject_id: str,
        *,
        include_history: bool = False,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[EvidenceImpact, ...]: ...

    def get_active_for_pair(
        self, subject_id: str, source: ResearchSourceRef, assumption_id: str,
    ) -> EvidenceImpact | None: ...

    def list_target_history(
        self,
        subject_id: str,
        targets: set[tuple[str, str, str]],
        *,
        through: datetime,
        after: datetime | None = None,
        active_at_cutoff: bool = False,
        limit: int,
    ) -> tuple[EvidenceImpact, ...]: ...

    def append(self, value: EvidenceImpact, *, expected_version: int | None) -> None: ...


class ResearchSourceRepository(Protocol):
    def list_locations(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
        offset: int = 0,
        limit: int = 20,
    ) -> tuple[ResearchSourceLocation, ...]: ...

    def read_location(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        locator: ResearchSourceLocator,
        *,
        as_of: datetime,
    ) -> ResearchSourceLocation | None: ...

    def read_content(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
    ) -> ResearchSourceContent | None: ...

    def get(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
    ) -> ResearchSourceSnapshot | None: ...

    def list_for_subject(
        self,
        subject_id: str,
        *,
        as_of: datetime,
        limit: int = 200,
        include_observations: bool = True,
    ) -> tuple[ResearchSourceSnapshot, ...]: ...


__all__ = ["EvidenceImpactRepository", "ResearchSourceRepository", "ResearchSourceLocation"]
