"""Read scoped evidence links and research-work metadata without side effects."""

from __future__ import annotations

import re
from dataclasses import asdict
from datetime import datetime
from typing import Any

from application.dto.research import OpenQuestionCandidatePayload, parse_candidate_payload
from application.ports.clock import Clock
from application.ports.research_links import ResearchSourceLocation
from application.ports.secret_redactor import SecretRedactor
from application.services._research_support import UowFactory
from application.services.note_desk_service import NoteDeskService
from domain.common.enums import AssumptionStatus, CandidateKind, CandidateStatus
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.research.evidence_impact import ResearchSourceRef
from domain.research.source_locator import ResearchSourceLocator


class ResearchLinksQueryService:
    def __init__(
        self,
        uow_factory: UowFactory,
        clock: Clock,
        *,
        note_desk: NoteDeskService | None = None,
        redactor: SecretRedactor | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._note_desk = note_desk
        self._redactor = redactor

    def _location_display(self, value: str | None) -> str | None:
        if value is None:
            return None
        if self._redactor is None:
            raise DataContractError("Source location reader is unavailable")
        return re.sub(
            r'https?://[^\s"<>]+',
            "[REDACTED_URL]",
            self._redactor.redact_text(value),
            flags=re.IGNORECASE,
        )

    def _location_read_gate(
        self,
        as_of: datetime,
        private_content_authorized: bool,
    ) -> None:
        require_aware_datetime(as_of, field_name="as_of")
        if not private_content_authorized or as_of > self._clock.now() or self._redactor is None:
            raise DataContractError("Explicit source reading requires a valid historical cutoff")

    def _location_text(self, location: ResearchSourceLocation) -> str:
        """Retain structured-key context when redacting an individual scalar."""
        if self._redactor is None:
            raise DataContractError("Source location reader is unavailable")
        if any(
            isinstance(part, str) and self._location_display(part) != part
            for part in location.locator.path
        ):
            # A locator is durable raw identity: never publish a redacted key that
            # would resolve a different field, or disclose a sensitive raw key.
            raise DataContractError("Source field identity is unavailable")
        display = location.text
        if location.locator.kind == "EVIDENCE_FIELD":
            nested: Any = display
            for part in reversed(location.locator.path):
                nested = {str(part): nested}
            redacted: Any = self._redactor.redact_mapping(nested)
            for part in location.locator.path:
                if not isinstance(redacted, dict):
                    break  # A sensitive ancestor hides its complete subtree.
                redacted = redacted[str(part)]
            if not isinstance(redacted, str):
                raise DataContractError("Source field display is unavailable")
            display = redacted
        return self._location_display(display) or ""

    @staticmethod
    def _location_metadata(
        uow: Any,
        subject_id: str,
        source: ResearchSourceRef,
        as_of: datetime,
    ) -> Any:
        uow.subjects.get(subject_id)
        metadata = uow.research_sources.get(subject_id, source, as_of=as_of)
        if (
            metadata is None
            or metadata.source != source
            or metadata.recorded_at > as_of
            or (metadata.fact_at is not None and metadata.fact_at > as_of)
        ):
            raise DataContractError("The exact source is unavailable in this scope")
        return metadata

    def list_source_locations(
        self,
        subject_id: str,
        source: ResearchSourceRef,
        *,
        as_of: datetime,
        private_content_authorized: bool = False,
        offset: int = 0,
        limit: int = 20,
    ) -> dict[str, Any]:
        self._location_read_gate(as_of, private_content_authorized)
        if (
            type(offset) is not int
            or not 0 <= offset <= 100_000
            or type(limit) is not int
            or not 1 <= limit <= 20
        ):
            raise DataContractError("Source location page is outside its bounds")
        with self._uow() as uow:
            metadata = self._location_metadata(uow, subject_id, source, as_of)
            locations = uow.research_sources.list_locations(
                subject_id,
                source,
                as_of=as_of,
                offset=offset,
                limit=limit,
            )
        if any(item.locator.source_kind != source.kind for item in locations):
            raise DataContractError("Source location identity is unavailable")
        return {
            "subject_id": subject_id,
            "source": asdict(source),
            "as_of": as_of,
            "offset": offset,
            "has_more": len(locations) > limit,
            "warning_codes": [*metadata.warning_codes, "SOURCE_LOCATION_CATALOG_BOUNDED"],
            "items": [
                {
                    "locator": asdict(item.locator),
                    "label": self._location_display(item.label),
                    "preview": self._location_text(item)[:500],
                    "author": self._location_display(item.author),
                    "recorded_by": self._location_display(item.recorded_by),
                    "warning_codes": list(item.warning_codes),
                }
                for item in locations[:limit]
            ],
        }

    def read_source_location(
        self,
        subject_id: str,
        source: ResearchSourceRef,
        locator: ResearchSourceLocator,
        *,
        as_of: datetime,
        private_content_authorized: bool = False,
        text_offset: int = 0,
    ) -> dict[str, Any]:
        self._location_read_gate(as_of, private_content_authorized)
        if type(text_offset) is not int or text_offset < 0:
            raise DataContractError("Source text offset is outside its bounds")
        with self._uow() as uow:
            metadata = self._location_metadata(uow, subject_id, source, as_of)
            location = uow.research_sources.read_location(
                subject_id,
                source,
                locator,
                as_of=as_of,
            )
        if location is None or location.locator != locator:
            raise DataContractError("The exact source field or its fingerprint is unavailable")
        display = self._location_text(location)
        if text_offset > len(display):
            raise DataContractError("Source text offset is outside this field")
        end = min(len(display), text_offset + 6000)
        metadata_wire = asdict(metadata)
        for name in ("title", "source_name", "source_url"):
            metadata_wire[name] = self._location_display(metadata_wire[name])
        return {
            "subject_id": subject_id,
            "source": asdict(source),
            "as_of": as_of,
            "source_locator": asdict(locator),
            "metadata": metadata_wire,
            "author": self._location_display(location.author),
            "recorded_by": self._location_display(location.recorded_by),
            "block_count": 1,
            "content": {
                "label": self._location_display(location.label),
                "block_index": 0,
                "text": display[text_offset:end],
                "text_offset": text_offset,
                "next_text_offset": end if end < len(display) else None,
                "next_block_index": None,
                "offset_basis": "REDACTED_DISPLAY_TEXT",
                "content_redacted": display != location.text,
            },
            "warning_codes": list(
                dict.fromkeys(
                    [
                        *metadata.warning_codes,
                        *location.warning_codes,
                    ]
                )
            ),
        }

    def read_source(
        self,
        subject_id: str,
        source: ResearchSourceRef,
        *,
        as_of: datetime,
        private_content_authorized: bool = False,
        block_index: int = 0,
        text_offset: int = 0,
    ) -> dict[str, Any]:
        """Explicit, bounded source read at the association view's frozen cutoff."""
        require_aware_datetime(as_of, field_name="as_of")
        if not private_content_authorized or as_of > self._clock.now():
            raise DataContractError(
                "Source read requires explicit authorization and a valid cutoff"
            )
        if type(block_index) is not int or block_index < 0:
            raise DataContractError("Source block is outside its bounds")
        if type(text_offset) is not int or text_offset < 0:
            raise DataContractError("Source text offset is outside its bounds")
        with self._uow() as uow:
            uow.subjects.get(subject_id)
            metadata = uow.research_sources.get(subject_id, source, as_of=as_of)
            if (
                metadata is None
                or metadata.source != source
                or metadata.recorded_at > as_of
                or (metadata.fact_at is not None and metadata.fact_at > as_of)
            ):
                raise DataContractError("The exact source is unavailable in this scope")
            stored = (
                uow.research_sources.read_content(subject_id, source, as_of=as_of)
                if source.kind != "OBSERVATION"
                else None
            )
        warnings = list(metadata.warning_codes)
        if source.kind == "OBSERVATION":
            if self._note_desk is None:
                raise DataContractError("Source reader is unavailable")
            note = self._note_desk.note(
                source.source_id,
                include_content=True,
                private_content_authorized=True,
                block_index=block_index,
                text_offset=text_offset,
                include_discussions=False,
                include_portfolio=False,
            )
            observed_at = note.get("observed_at")
            if (
                note.get("note_revision_id") != source.source_id
                or not isinstance(observed_at, datetime) or observed_at > as_of
                or (note.get("source_timestamp") or observed_at) > as_of
            ):
                raise DataContractError("The exact Observation is unavailable at this cutoff")
            content = note.get("content")
            if not isinstance(content, dict):
                raise DataContractError("Original source text is unavailable")
            if content.get("content_basis") == "CACHED_LIST_TEXT":
                warnings.append("OBSERVATION_CACHED_TEXT_UNVERIFIED")
            content = {**content, "label": "Observation passage"}
            author = content.get("speaker_kind")
            recorded_by = None
            block_count = note["block_count"]
        else:
            if stored is None or self._redactor is None:
                raise DataContractError("Stored source content is unavailable")
            if block_index >= len(stored.sections):
                raise DataContractError("Source block is outside its bounds")
            label, original = stored.sections[block_index]
            display = re.sub(
                r'https?://[^\s"<>]+',
                "[REDACTED_URL]",
                self._redactor.redact_text(original),
                flags=re.IGNORECASE,
            )
            if text_offset > len(display):
                raise DataContractError("Source text offset is outside this block")
            end = min(len(display), text_offset + 6000)
            content = {
                "label": label,
                "block_index": block_index,
                "text": display[text_offset:end],
                "text_offset": text_offset,
                "next_text_offset": end if end < len(display) else None,
                "next_block_index": block_index + 1
                if end == len(display) and block_index + 1 < len(stored.sections)
                else None,
                "offset_basis": "REDACTED_DISPLAY_TEXT",
                "content_redacted": display != original,
            }
            author, recorded_by = stored.author, stored.recorded_by
            block_count = len(stored.sections)
            warnings.extend(stored.warning_codes)
        return {
            "subject_id": subject_id,
            "as_of": as_of,
            "source": asdict(source),
            "metadata": asdict(metadata),
            "author": author,
            "recorded_by": recorded_by,
            "block_count": block_count,
            "content": content,
            "warning_codes": list(dict.fromkeys(warnings)),
        }

    def get(self, subject_id: str) -> dict[str, Any]:
        now = self._clock.now()
        with self._uow() as uow:
            uow.subjects.get(subject_id)
            coverage: dict[str, str] = {}
            try:
                sources = uow.research_sources.list_for_subject(subject_id, as_of=now, limit=200)
                sources_has_more = len(sources) > 200
                coverage["sources"] = "PARTIAL" if sources_has_more else "COMPLETE"
                sources = sources[:200]
            except Exception:  # noqa: BLE001 - source failure is not absence of evidence
                sources = ()
                sources_has_more = False
                coverage["sources"] = "UNAVAILABLE"
            try:
                impacts = uow.evidence_impacts.list_by_subject(subject_id, limit=201)
                impacts_has_more = len(impacts) > 200
                current = impacts[:200]
                impacts = tuple(row for row in current if row.confirmed_at <= now)
                coverage["impacts"] = (
                    "PARTIAL" if impacts_has_more or len(impacts) < len(current) else "COMPLETE"
                )
            except Exception:  # noqa: BLE001 - keep source choices available independently
                impacts = ()
                impacts_has_more = False
                coverage["impacts"] = "UNAVAILABLE"
            try:
                impact_history = uow.evidence_impacts.list_by_subject(
                    subject_id,
                    include_history=True,
                    limit=201,
                )
                coverage["impact_history"] = "PARTIAL" if len(impact_history) > 200 else "COMPLETE"
                impact_history = tuple(
                    row for row in impact_history[:200] if row.confirmed_at <= now
                )
            except Exception:  # noqa: BLE001 - preserve current links when history is unavailable
                impact_history = ()
                coverage["impact_history"] = "UNAVAILABLE"
            available = {source.source: True for source in sources}
            rendered = []
            for impact in impacts:
                if impact.source not in available:
                    try:
                        available[impact.source] = (
                            uow.research_sources.get(
                                subject_id,
                                impact.source,
                                as_of=now,
                            )
                            is not None
                        )
                    except Exception:  # noqa: BLE001 - unavailable reference never deletes a link
                        available[impact.source] = False
                        coverage["sources"] = "UNAVAILABLE"
                rendered.append({**asdict(impact), "source_available": available[impact.source]})
            targets = []
            theses = uow.theses.list_by_subject(subject_id)
            for thesis in theses[:100]:
                revision = uow.revisions.get(thesis.latest_revision_id)
                if revision.subject_id != subject_id or revision.thesis_id != thesis.thesis_id:
                    raise DataContractError("Invalid Thesis scope")
                if revision.confirmed_at > now:
                    continue
                for assumption in uow.assumptions.list_by_revision(
                    thesis.thesis_id, revision.revision_no
                ):
                    if (
                        assumption.subject_id != subject_id
                        or assumption.thesis_id != thesis.thesis_id
                    ):
                        raise DataContractError("Invalid assumption scope")
                    if (
                        assumption.status is not AssumptionStatus.ACCEPTED
                        or assumption.confirmed_at > now
                    ):
                        continue
                    targets.append(
                        {
                            "thesis_id": thesis.thesis_id,
                            "thesis_revision_id": revision.revision_id,
                            "revision_no": revision.revision_no,
                            "thesis_title": thesis.title,
                            "assumption_id": assumption.assumption_id,
                            "statement": assumption.statement,
                            "is_current": True,
                        }
                    )
            coverage["targets"] = (
                "PARTIAL" if len(theses) > 100 or len(targets) > 200 else "COMPLETE"
            )
            decisions = [
                decision
                for decision in uow.decisions.list_by_subject(subject_id)
                if decision.recorded_at <= now and decision.decided_at <= now
            ]
            decisions.sort(key=lambda item: (item.recorded_at, item.decision_id), reverse=True)
            coverage["decisions"] = "PARTIAL" if len(decisions) > 200 else "COMPLETE"
            history = uow.candidates.list(
                subject_id=subject_id,
                kind=CandidateKind.OPEN_QUESTION,
                status=CandidateStatus.CONFIRMED,
                limit=201,
            )
            question_history = []
            invalid_history = False
            for candidate in history[:200]:
                if candidate.reviewed_at is None or candidate.reviewed_at > now:
                    continue
                try:
                    payload = parse_candidate_payload(candidate.payload_json)
                except Exception:  # noqa: BLE001 - malformed legacy history cannot hide current links
                    invalid_history = True
                    continue
                if isinstance(payload, OpenQuestionCandidatePayload) and payload.question_id:
                    question_history.append(
                        {
                            "candidate_id": candidate.candidate_id,
                            "question_id": payload.question_id,
                            "reviewed_at": candidate.reviewed_at,
                            "reviewed_by": candidate.reviewed_by,
                            "action": payload.action,
                            "payload": payload.model_dump(mode="json"),
                        }
                    )
            coverage["question_history"] = (
                "PARTIAL" if len(history) > 200 or invalid_history else "COMPLETE"
            )
        return {
            "subject_id": subject_id,
            "as_of": now,
            "sources": [asdict(source) for source in sources],
            "sources_has_more": sources_has_more,
            "impacts": rendered,
            "impact_history": [asdict(row) for row in impact_history],
            "impacts_has_more": impacts_has_more,
            "targets": targets[:200],
            "decisions": [
                {"decision_id": d.decision_id, "decided_at": d.decided_at, "title": d.title}
                for d in decisions[:200]
            ],
            "question_history": question_history,
            "coverage": coverage,
        }
