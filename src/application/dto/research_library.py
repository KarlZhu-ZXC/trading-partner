"""Read-only Research library summaries; full judgment state is loaded separately."""

from pydantic import BaseModel, ConfigDict

from application.dto.research import ResearchSubjectDTO


class ResearchLibrarySummaryDTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    thesis_count: int | None
    search_text: str
    available: bool


class ResearchLibraryEntryDTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    subject: ResearchSubjectDTO
    summary: ResearchLibrarySummaryDTO


class ResearchLibraryDTO(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    subjects: tuple[ResearchLibraryEntryDTO, ...]
