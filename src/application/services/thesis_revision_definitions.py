"""Definitions visible when a Thesis revision was confirmed."""

from application.dto.research import ThesisRevisionDTO
from application.ports.research_unit_of_work import ResearchUnitOfWork
from domain.common.errors import DataContractError
from domain.research.models import ThesisRevision


def read_thesis_revision_definitions(
    uow: ResearchUnitOfWork, revision: ThesisRevision | ThesisRevisionDTO,
) -> dict[str, list[dict[str, str]]]:
    scope = (revision.subject_id, revision.thesis_id, revision.revision_no)
    definitions = {}
    for label, repository, fields in (
        ("assumptions", uow.assumptions, ("statement", "basis", "falsifiability")),
        ("invalidations", uow.invalidations, ("description", "observable", "severity")),
    ):
        rows = repository.list_by_revision(revision.thesis_id, revision.revision_no)
        if any((row.subject_id, row.thesis_id, row.revision_no) != scope for row in rows):
            raise DataContractError("Thesis definitions do not match the confirmed revision")
        definitions[label] = [
            {field: str(getattr(row, field)) for field in fields}
            for row in rows
            if row.confirmed_at <= revision.confirmed_at
        ]
    return definitions
