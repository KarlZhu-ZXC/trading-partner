"""ResearchSearchService — read-only search and report hydration (Phase 1C C4b1).

Delegates text/structured search to ResearchSearchIndex. get_report hydrates from
ResearchReportRepository only. No commit, no audit writes.
"""

from __future__ import annotations

from application.dto.research_memory import (
    ResearchReportDTO,
    ResearchSearchPageDTO,
    ResearchSearchQuery,
)
from application.dto.tool_envelope import ToolEnvelope
from application.services._research_support import ResearchService


class ResearchSearchService(ResearchService):
    def search(
        self, query: ResearchSearchQuery
    ) -> ToolEnvelope[ResearchSearchPageDTO]:
        call = self._new_call()
        try:
            with self._uow_factory() as uow:
                page = uow.search_index.search(query)
                return call.success(page)
        except Exception as exc:  # noqa: BLE001
            return call.failure(exc)

    def get_report(
        self, report_id: str
    ) -> ToolEnvelope[ResearchReportDTO]:
        call = self._new_call()
        try:
            with self._uow_factory() as uow:
                report = uow.reports.get(report_id)
                return call.success(ResearchReportDTO.from_domain(report))
        except Exception as exc:  # noqa: BLE001
            return call.failure(exc)
