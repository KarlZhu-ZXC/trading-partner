"""Session-bound repositories for source snapshots and evidence impacts."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterator
from dataclasses import asdict
from datetime import datetime
from decimal import Decimal
from heapq import nlargest
from itertools import groupby, islice
from typing import Any

from sqlalchemy import func, or_, select, tuple_
from sqlalchemy.orm import Session, load_only

from application.ports.research_links import ResearchSourceContent, ResearchSourceLocation
from domain.common.errors import DataContractError, InvalidResearchLink
from domain.common.time import require_aware_datetime
from domain.research.evidence_impact import (
    EvidenceImpact,
    ResearchSourceRef,
    ResearchSourceSnapshot,
)
from domain.research.source_locator import MONITOR_LOCATOR_FIELDS, ResearchSourceLocator
from infrastructure.persistence.orm import (
    AssumptionRow,
    CandidateThesisRevisionRow,
    EvidenceImpactRow,
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
    MonitorRunObservationRow,
    MonitorRunRow,
    MonitorVersionRow,
    ResearchEvidenceRow,
    ResearchSubjectRow,
    SubjectEvidenceLinkRow,
    ThesisRevisionRow,
)
from infrastructure.persistence.repositories._mapping import (
    dt_from_db,
    dt_opt_from_db,
    dt_to_db,
)
from infrastructure.system.redactor import DefaultSecretRedactor


def _source_key(ref: ResearchSourceRef) -> tuple[str, str, str, str]:
    return (ref.kind, ref.source_id, ref.monitor_id or "", ref.rule_code or "")


def _source_sort_key(item: ResearchSourceSnapshot) -> tuple[datetime, tuple[str, str, str, str]]:
    return item.recorded_at, _source_key(item.source)


def _warning_codes(*groups: tuple[str, ...] | list[str] | None) -> tuple[str, ...]:
    result: list[str] = []
    seen: set[str] = set()
    for group in groups:
        for code in group or ():
            if code not in seen:
                result.append(code)
                seen.add(code)
    return tuple(result)


_LOCATION_WARNING = "SOURCE_LOCATION_CATALOG_BOUNDED"
_MAX_SOURCE_BYTES = 2_000_000
_MAX_LOCATIONS = 512
_MAX_VISITED = 4096
_PATH_REDACTOR = DefaultSecretRedactor()


def _safe_location_key(key: str) -> bool:
    # Keys are part of durable locator identity, so do not substitute redacted
    # versions. Unsupported secret-bearing / URL keys cannot be anchored.
    return (
        1 <= len(key) <= 128
        and re.search(r"https?://", key, flags=re.IGNORECASE) is None
        and _PATH_REDACTOR.redact_text(key) == key
    )


def _reject_constant(_value: str) -> Any:
    raise DataContractError("Stored structured source is not valid JSON")


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise DataContractError("Stored structured source has ambiguous fields")
        result[key] = value
    return result


def _stored_json(value: str) -> Any:
    if len(value.encode("utf-8")) > _MAX_SOURCE_BYTES:
        raise DataContractError("Stored source exceeds the supported reading bounds")
    try:
        return json.loads(
            value,
            parse_float=Decimal,
            parse_constant=_reject_constant,
            object_pairs_hook=_unique_object,
        )
    except (ValueError, TypeError, RecursionError):
        raise DataContractError("Stored source cannot be read as structured data") from None


def _scalar_text(value: Any) -> str:
    if isinstance(value, Decimal):
        return str(value)
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _location(
    ref: ResearchSourceRef,
    kind: str,
    *,
    selected: Any,
    context: dict[str, Any],
    label: str,
    text: str,
    author: str | None,
    recorded_by: str | None,
    warnings: tuple[str, ...],
    block_ordinal: int | None = None,
    path: tuple[str | int, ...] = (),
    field: str | None = None,
) -> ResearchSourceLocation:
    # Selected numeric JSON leaves retain their exact Decimal representation; the
    # type marker distinguishes a number, string, explicit null and boolean.
    fingerprint = hashlib.sha256(
        json.dumps(
            {
                "format": "research_source_locator_v1",
                "source": asdict(ref),
                "target": {
                    "kind": kind,
                    "block_ordinal": block_ordinal,
                    "path": path,
                    "field": field,
                },
                "selected_type": type(selected).__name__,
                "selected": selected,
                "context": context,
            },
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            default=lambda item: str(item) if isinstance(item, Decimal) else _reject_constant(""),
            allow_nan=False,
        ).encode("utf-8")
    ).hexdigest()
    return ResearchSourceLocation(
        ResearchSourceLocator(kind, fingerprint, block_ordinal, path, field),
        label,
        text,
        author,
        recorded_by,
        warnings,
    )


def _decode_locator(value: str | None) -> ResearchSourceLocator | None:
    if value is None:
        return None
    decoded = _stored_json(value)
    keys = {"kind", "fingerprint", "block_ordinal", "path", "field"}
    if (
        not isinstance(decoded, dict)
        or set(decoded) - keys
        or not {"kind", "fingerprint"} <= set(decoded)
        or not isinstance(decoded.get("path", []), list)
        or not isinstance(decoded.get("kind"), str)
        or not isinstance(decoded.get("fingerprint"), str)
        or (decoded.get("field") is not None and not isinstance(decoded["field"], str))
    ):
        raise DataContractError("Stored source locator has an invalid closed structure")
    return ResearchSourceLocator(
        kind=decoded["kind"],
        fingerprint=decoded["fingerprint"],
        block_ordinal=decoded.get("block_ordinal"),
        path=tuple(decoded.get("path", [])),
        field=decoded.get("field"),
    )


class SqlAlchemyResearchSourceRepository:
    """Resolve only source metadata visible within one existing SQL transaction."""

    def __init__(self, session: Session) -> None:
        self._session = session

    @staticmethod
    def _as_of(as_of: datetime) -> str:
        require_aware_datetime(as_of, field_name="as_of")
        return dt_to_db(as_of)

    @staticmethod
    def _at_or_before(column: Any, as_of_text: str) -> Any:
        """Compare ISO timestamps by instant, including mixed UTC offsets.

        SQLite TEXT ordering is not chronological when offsets differ.  Its
        ``julianday`` parser handles the aware ISO values used by persistence;
        each result is checked again after decoding below for a fail-closed
        boundary.
        """
        return func.julianday(column) <= func.julianday(as_of_text)

    def _observation(
        self, subject_id: str, ref: ResearchSourceRef, *, as_of: datetime
    ) -> ResearchSourceSnapshot | None:
        if ref.kind != "OBSERVATION":
            return None
        subject = self._session.get(ResearchSubjectRow, subject_id)
        if subject is None or subject.primary_instrument_id is None:
            return None
        as_of_text = self._as_of(as_of)
        stmt = (
            select(ExternalNoteRevisionRow, ExternalNoteIdentityRow)
            .join(
                ExternalNoteIdentityRow,
                ExternalNoteIdentityRow.note_id == ExternalNoteRevisionRow.note_id,
            )
            .where(
                ExternalNoteRevisionRow.note_revision_id == ref.source_id,
                ExternalNoteRevisionRow.coverage == "FULL",
                ExternalNoteIdentityRow.primary_instrument_id == subject.primary_instrument_id,
                self._at_or_before(ExternalNoteRevisionRow.observed_at, as_of_text),
                self._at_or_before(ExternalNoteIdentityRow.created_at, as_of_text),
                or_(
                    ExternalNoteRevisionRow.source_timestamp.is_(None),
                    self._at_or_before(ExternalNoteRevisionRow.source_timestamp, as_of_text),
                ),
            )
            .limit(1)
        )
        pair = self._session.execute(stmt).first()
        if pair is None:
            return None
        revision, identity = pair
        observed_at = dt_from_db(revision.observed_at, field_name="observed_at")
        created_at = dt_from_db(identity.created_at, field_name="created_at")
        fact_at = dt_opt_from_db(revision.source_timestamp, field_name="source_timestamp")
        if observed_at > as_of or created_at > as_of or (fact_at is not None and fact_at > as_of):
            return None
        return ResearchSourceSnapshot(
            source=ref,
            title=revision.title,
            fact_at=fact_at,
            recorded_at=observed_at,
            origin="EXTERNAL_OBSERVATION",
            warning_codes=("SOURCE_ATTRIBUTION_REQUIRES_REVIEW",),
        )

    def _monitor(
        self, subject_id: str, ref: ResearchSourceRef, *, as_of: datetime
    ) -> ResearchSourceSnapshot | None:
        if ref.kind != "MONITOR":
            return None
        assert ref.monitor_id is not None
        assert ref.rule_code is not None
        as_of_text = self._as_of(as_of)
        stmt = (
            select(MonitorRunObservationRow, MonitorRunRow, MonitorVersionRow)
            .join(MonitorRunRow, MonitorRunRow.run_id == MonitorRunObservationRow.run_id)
            .join(
                MonitorVersionRow,
                (MonitorVersionRow.monitor_id == MonitorRunObservationRow.monitor_id)
                & (MonitorVersionRow.version == MonitorRunObservationRow.monitor_version),
            )
            .where(
                MonitorRunObservationRow.run_id == ref.source_id,
                MonitorRunObservationRow.monitor_id == ref.monitor_id,
                MonitorRunObservationRow.rule_code == ref.rule_code,
                MonitorVersionRow.subject_id == subject_id,
                self._at_or_before(MonitorVersionRow.created_at, as_of_text),
                self._at_or_before(MonitorRunRow.completed_at, as_of_text),
                MonitorRunObservationRow.state != "NOT_EVALUATED",
                or_(
                    MonitorRunObservationRow.fact_as_of.is_(None),
                    self._at_or_before(MonitorRunObservationRow.fact_as_of, as_of_text),
                ),
            )
            .limit(1)
        )
        result = self._session.execute(stmt).first()
        if result is None:
            return None
        observation, run, monitor = result
        completed_at = dt_from_db(run.completed_at, field_name="completed_at")
        defined_at = dt_from_db(monitor.created_at, field_name="created_at")
        fact_at = dt_opt_from_db(observation.fact_as_of, field_name="fact_as_of")
        if defined_at > as_of or completed_at > as_of or (fact_at is not None and fact_at > as_of):
            return None
        warning_codes = _warning_codes(observation.warning_codes, observation.error_codes)
        return ResearchSourceSnapshot(
            source=ref,
            title=f"{monitor.name} · {ref.rule_code}",
            fact_at=fact_at,
            recorded_at=completed_at,
            origin="SYSTEM_DERIVED",
            warning_codes=warning_codes,
        )

    def get(
        self, subject_id: str, ref: ResearchSourceRef, *, as_of: datetime
    ) -> ResearchSourceSnapshot | None:
        self._as_of(as_of)
        if ref.kind == "EVIDENCE":
            matches = self._list_evidence(
                subject_id, as_of=as_of, bound=1, evidence_id=ref.source_id
            )
            return matches[0] if matches else None
        if ref.kind == "OBSERVATION":
            return self._observation(subject_id, ref, as_of=as_of)
        return self._monitor(subject_id, ref, as_of=as_of)

    def read_content(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
    ) -> ResearchSourceContent | None:
        # Repeat the exact scope/time gate in the same transaction before reading bodies.
        if self.get(subject_id, ref, as_of=as_of) is None:
            return None
        if ref.kind == "EVIDENCE":
            row = self._session.get(ResearchEvidenceRow, ref.source_id)
            if row is None:
                return None
            sections = tuple(
                (label, value)
                for label, value in (
                    ("Stored source text", row.content_text),
                    ("Stored structured facts (JSON)", row.structured_data_json),
                )
                if value is not None and value.strip()
            )
            if not sections:
                return None
            return ResearchSourceContent(
                sections,
                None,
                row.recorded_by,
                ("SOURCE_AUTHOR_UNAVAILABLE", "STORED_REPRESENTATION_NOT_FULL_PUBLICATION"),
            )
        if ref.kind == "MONITOR":
            observation = self._session.get(
                MonitorRunObservationRow,
                (ref.source_id, ref.monitor_id, ref.rule_code),
            )
            if observation is None:
                return None
            facts = {
                key: getattr(observation, key)
                for key in (
                    "monitor_version",
                    "instrument_id",
                    "state",
                    "severity",
                    "observed_value",
                    "threshold_value",
                    "distance_value",
                    "distance_percent",
                    "fact_as_of",
                    "fact_age_seconds",
                    "warning_codes",
                    "error_codes",
                    "message",
                )
            }
            return ResearchSourceContent(
                (
                    (
                        "Recorded Monitor rule facts (JSON)",
                        json.dumps(
                            facts,
                            ensure_ascii=False,
                            indent=2,
                        ),
                    ),
                ),
                "SYSTEM",
                None,
                ("SYSTEM_DERIVED_FACTS_NOT_ORIGINAL_PUBLICATION",),
            )
        # Observation bodies use NoteDesk's redaction and attribution boundary.
        return None

    def list_locations(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
        offset: int = 0,
        limit: int = 20,
    ) -> tuple[ResearchSourceLocation, ...]:
        if type(offset) is not int or not 0 <= offset <= 100_000:
            raise DataContractError("Source location offset exceeds its bounds")
        if type(limit) is not int or not 1 <= limit <= 20:
            raise DataContractError("Source location page size exceeds its bounds")
        locations = self._locations(subject_id, ref, as_of=as_of)
        return locations[offset : offset + limit + 1]

    def read_location(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        locator: ResearchSourceLocator,
        *,
        as_of: datetime,
    ) -> ResearchSourceLocation | None:
        if not isinstance(locator, ResearchSourceLocator) or locator.source_kind != ref.kind:
            return None
        # Enumerate the same bounded catalog: an unsupported or omitted leaf never
        # becomes a different field through fallback, display offsets, or coercion.
        return next(
            (
                item
                for item in self._locations(subject_id, ref, as_of=as_of)
                if item.locator == locator
            ),
            None,
        )

    def _locations(
        self,
        subject_id: str,
        ref: ResearchSourceRef,
        *,
        as_of: datetime,
    ) -> tuple[ResearchSourceLocation, ...]:
        metadata = self.get(subject_id, ref, as_of=as_of)
        if metadata is None:
            return ()
        common = {
            "fact_at": metadata.fact_at.isoformat() if metadata.fact_at else None,
            "recorded_at": metadata.recorded_at.isoformat(),
            "origin": metadata.origin,
        }
        if ref.kind == "OBSERVATION":
            return self._observation_locations(ref, common)
        if ref.kind == "EVIDENCE":
            return self._evidence_locations(ref, common)
        return self._monitor_locations(ref, common)

    def _observation_locations(
        self,
        ref: ResearchSourceRef,
        common: dict[str, Any],
    ) -> tuple[ResearchSourceLocation, ...]:
        row = self._session.get(ExternalNoteRevisionRow, ref.source_id)
        if row is None or row.coverage != "FULL":
            return ()
        blocks = _stored_json(row.blocks_json)
        if not isinstance(blocks, list) or len(blocks) > _MAX_VISITED:
            raise DataContractError("Stored note blocks exceed the supported reading bounds")
        counts: dict[int, int] = {}
        for block in blocks:
            if isinstance(block, dict) and type(block.get("ordinal")) is int:
                ordinal = block["ordinal"]
                counts[ordinal] = counts.get(ordinal, 0) + 1
        result = []
        for block in blocks:
            if not isinstance(block, dict):
                continue
            ordinal = block.get("ordinal")
            if (
                type(ordinal) is not int
                or not 0 <= ordinal <= 1_000_000
                or counts.get(ordinal) != 1
                or not isinstance(block.get("body"), str)
                or block.get("speaker_kind") not in {"USER", "NAMED_PERSON"}
                or not isinstance(block.get("speaker_label"), str)
                or not block["speaker_label"].strip()
                or (
                    block.get("section_date") is not None
                    and not isinstance(block["section_date"], str)
                )
                or not block["body"].strip()
            ):
                continue
            attribution = {
                key: block.get(key)
                for key in (
                    "ordinal",
                    "speaker_kind",
                    "speaker_label",
                    "section_date",
                )
            }
            result.append(
                _location(
                    ref,
                    "OBSERVATION_BLOCK",
                    selected=block["body"],
                    context={
                        **common,
                        "note_id": row.note_id,
                        "version": row.version,
                        "content_sha256": row.content_sha256,
                        **attribution,
                    },
                    block_ordinal=ordinal,
                    label=f"Observation block {ordinal}",
                    text=block["body"],
                    author=f"{block['speaker_kind']} · {block['speaker_label']}",
                    recorded_by=None,
                    warnings=(_LOCATION_WARNING, "SOURCE_ATTRIBUTION_REQUIRES_REVIEW"),
                )
            )
            if len(result) >= _MAX_LOCATIONS:
                break
        return tuple(result)

    def _evidence_locations(
        self,
        ref: ResearchSourceRef,
        common: dict[str, Any],
    ) -> tuple[ResearchSourceLocation, ...]:
        row = self._session.get(ResearchEvidenceRow, ref.source_id)
        if row is None:
            return ()
        context = {
            **common,
            # V1 fingerprints used observation time when publication time was missing.
            "fact_at": common["fact_at"] or common["recorded_at"],
            "content_sha256": row.content_sha256,
            "source_name": row.source_name,
            "source_vendor": row.source_vendor,
            "source_record_id": row.source_record_id,
            "recorded_by": row.recorded_by,
        }
        warnings = (
            _LOCATION_WARNING,
            "SOURCE_AUTHOR_UNAVAILABLE",
            "STORED_REPRESENTATION_NOT_FULL_PUBLICATION",
        )
        result = []
        if row.content_text is not None and row.content_text.strip():
            if len(row.content_text.encode("utf-8")) > _MAX_SOURCE_BYTES:
                raise DataContractError("Stored source exceeds the supported reading bounds")
            result.append(
                _location(
                    ref,
                    "EVIDENCE_TEXT",
                    selected=row.content_text,
                    context=context,
                    label="Stored source text",
                    text=row.content_text,
                    author=None,
                    recorded_by=row.recorded_by,
                    warnings=warnings,
                )
            )
        if row.structured_data_json is None:
            return tuple(result)
        structured = _stored_json(row.structured_data_json)
        if not isinstance(structured, dict):
            raise DataContractError("Stored structured evidence requires an object")
        stack: list[tuple[Any, tuple[str | int, ...]]] = [(structured, ())]
        visited = 0
        while stack and visited < _MAX_VISITED and len(result) < _MAX_LOCATIONS:
            value, path = stack.pop()
            visited += 1
            if len(path) > 12 or sum(len(p) for p in path if isinstance(p, str)) > 512:
                continue
            if isinstance(value, dict):
                if len(path) >= 12:
                    continue
                # Canonical JSON source order is stable. The visit budget and the
                # slice bound stack growth; unsupported keys are never substituted.
                remaining = max(0, _MAX_VISITED - visited - len(stack))
                for key in reversed(list(islice(value, remaining))):
                    if type(key) is str and _safe_location_key(key):
                        stack.append((value[key], (*path, key)))
                continue
            if isinstance(value, list):
                if len(path) >= 12:
                    continue
                remaining = max(0, _MAX_VISITED - visited - len(stack))
                for index in range(min(len(value), remaining) - 1, -1, -1):
                    stack.append((value[index], (*path, index)))
                continue
            if not path or not (value is None or type(value) in {str, int, bool, Decimal}):
                continue
            path_label = " / ".join(str(part) for part in path)
            result.append(
                _location(
                    ref,
                    "EVIDENCE_FIELD",
                    selected=value,
                    context=context,
                    path=path,
                    label=f"Stored structured field: {path_label}",
                    text=_scalar_text(value),
                    author=None,
                    recorded_by=row.recorded_by,
                    warnings=warnings,
                )
            )
        return tuple(result)

    def _monitor_locations(
        self,
        ref: ResearchSourceRef,
        common: dict[str, Any],
    ) -> tuple[ResearchSourceLocation, ...]:
        row = self._session.get(
            MonitorRunObservationRow,
            (ref.source_id, ref.monitor_id, ref.rule_code),
        )
        if row is None:
            return ()
        context = {
            **common,
            "monitor_version": row.monitor_version,
            "instrument_id": row.instrument_id,
            "severity": row.severity,
            "warning_codes": row.warning_codes,
            "error_codes": row.error_codes,
        }
        return tuple(
            _location(
                ref,
                "MONITOR_FIELD",
                selected=getattr(row, field),
                context=context,
                field=field,
                label=f"Recorded Monitor field: {field}",
                text=_scalar_text(getattr(row, field)),
                author="SYSTEM",
                recorded_by=None,
                warnings=_warning_codes(
                    (_LOCATION_WARNING, "SYSTEM_DERIVED_FACTS_NOT_ORIGINAL_PUBLICATION"),
                    row.warning_codes,
                    row.error_codes,
                ),
            )
            for field in sorted(MONITOR_LOCATOR_FIELDS)
        )

    def _list_evidence(
        self, subject_id: str, *, as_of: datetime, bound: int, evidence_id: str | None = None
    ) -> list[ResearchSourceSnapshot]:
        as_of_text = self._as_of(as_of)
        stmt = (
            select(ResearchEvidenceRow, SubjectEvidenceLinkRow).options(
                load_only(
                    ResearchEvidenceRow.observed_at, ResearchEvidenceRow.published_at,
                    ResearchEvidenceRow.title, ResearchEvidenceRow.origin,
                    ResearchEvidenceRow.source_name, ResearchEvidenceRow.source_url,
                ),
                load_only(SubjectEvidenceLinkRow.linked_at),
            )
            .join(
                SubjectEvidenceLinkRow,
                SubjectEvidenceLinkRow.evidence_id == ResearchEvidenceRow.evidence_id,
            )
            .where(
                SubjectEvidenceLinkRow.subject_id == subject_id,
                self._at_or_before(SubjectEvidenceLinkRow.linked_at, as_of_text),
                self._at_or_before(ResearchEvidenceRow.observed_at, as_of_text),
                or_(
                    ResearchEvidenceRow.published_at.is_(None),
                    self._at_or_before(ResearchEvidenceRow.published_at, as_of_text),
                ),
            )
        )
        if evidence_id is not None:
            stmt = stmt.where(ResearchEvidenceRow.evidence_id == evidence_id)

        def eligible() -> Iterator[ResearchSourceSnapshot]:
            for evidence, link in self._session.execute(stmt.execution_options(yield_per=128)):
                observed_at = dt_from_db(evidence.observed_at, field_name="observed_at")
                published_at = dt_opt_from_db(evidence.published_at, field_name="published_at")
                linked_at = dt_from_db(link.linked_at, field_name="linked_at")
                if (
                    observed_at > as_of
                    or linked_at > as_of
                    or (published_at is not None and published_at > as_of)
                ):
                    continue
                ref = ResearchSourceRef("EVIDENCE", evidence.evidence_id)
                yield ResearchSourceSnapshot(
                    source=ref,
                    title=evidence.title,
                    fact_at=published_at,
                    recorded_at=observed_at,
                    origin=evidence.origin,
                    source_name=evidence.source_name,
                    source_url=evidence.source_url,
                )

        return nlargest(bound, eligible(), key=_source_sort_key)

    def _list_observations(
        self, subject_id: str, *, as_of: datetime, bound: int
    ) -> list[ResearchSourceSnapshot]:
        subject = self._session.get(ResearchSubjectRow, subject_id)
        if subject is None or subject.primary_instrument_id is None:
            return []
        as_of_text = self._as_of(as_of)
        stmt = (
            select(ExternalNoteRevisionRow, ExternalNoteIdentityRow).options(
                load_only(
                    ExternalNoteRevisionRow.observed_at, ExternalNoteRevisionRow.source_timestamp,
                    ExternalNoteRevisionRow.title,
                ),
                load_only(ExternalNoteIdentityRow.created_at),
            )
            .join(
                ExternalNoteIdentityRow,
                ExternalNoteIdentityRow.note_id == ExternalNoteRevisionRow.note_id,
            )
            .where(
                ExternalNoteIdentityRow.primary_instrument_id == subject.primary_instrument_id,
                ExternalNoteRevisionRow.coverage == "FULL",
                self._at_or_before(ExternalNoteRevisionRow.observed_at, as_of_text),
                self._at_or_before(ExternalNoteIdentityRow.created_at, as_of_text),
                or_(
                    ExternalNoteRevisionRow.source_timestamp.is_(None),
                    self._at_or_before(ExternalNoteRevisionRow.source_timestamp, as_of_text),
                ),
            )
        )

        def eligible() -> Iterator[ResearchSourceSnapshot]:
            for revision, identity in self._session.execute(stmt.execution_options(yield_per=128)):
                observed_at = dt_from_db(revision.observed_at, field_name="observed_at")
                created_at = dt_from_db(identity.created_at, field_name="created_at")
                fact_at = dt_opt_from_db(revision.source_timestamp, field_name="source_timestamp")
                if (
                    observed_at > as_of
                    or created_at > as_of
                    or (fact_at is not None and fact_at > as_of)
                ):
                    continue
                ref = ResearchSourceRef("OBSERVATION", revision.note_revision_id)
                yield ResearchSourceSnapshot(
                    source=ref,
                    title=revision.title,
                    fact_at=fact_at,
                    recorded_at=observed_at,
                    origin="EXTERNAL_OBSERVATION",
                    warning_codes=("SOURCE_ATTRIBUTION_REQUIRES_REVIEW",),
                )

        return nlargest(bound, eligible(), key=_source_sort_key)

    def _list_monitors(
        self, subject_id: str, *, as_of: datetime, bound: int
    ) -> list[ResearchSourceSnapshot]:
        as_of_text = self._as_of(as_of)
        stmt = (
            select(MonitorRunObservationRow, MonitorRunRow, MonitorVersionRow).options(
                load_only(
                    MonitorRunObservationRow.fact_as_of, MonitorRunObservationRow.monitor_id,
                    MonitorRunObservationRow.warning_codes, MonitorRunObservationRow.error_codes,
                ),
                load_only(MonitorRunRow.completed_at),
                load_only(MonitorVersionRow.created_at, MonitorVersionRow.name),
            )
            .join(MonitorRunRow, MonitorRunRow.run_id == MonitorRunObservationRow.run_id)
            .join(
                MonitorVersionRow,
                (MonitorVersionRow.monitor_id == MonitorRunObservationRow.monitor_id)
                & (MonitorVersionRow.version == MonitorRunObservationRow.monitor_version),
            )
            .where(
                MonitorVersionRow.subject_id == subject_id,
                self._at_or_before(MonitorVersionRow.created_at, as_of_text),
                self._at_or_before(MonitorRunRow.completed_at, as_of_text),
                MonitorRunObservationRow.state != "NOT_EVALUATED",
                or_(
                    MonitorRunObservationRow.fact_as_of.is_(None),
                    self._at_or_before(MonitorRunObservationRow.fact_as_of, as_of_text),
                ),
            )
        )

        def eligible() -> Iterator[ResearchSourceSnapshot]:
            rows = self._session.execute(stmt.execution_options(yield_per=128))
            for observation, run, monitor in rows:
                completed_at = dt_from_db(run.completed_at, field_name="completed_at")
                defined_at = dt_from_db(monitor.created_at, field_name="created_at")
                fact_at = dt_opt_from_db(observation.fact_as_of, field_name="fact_as_of")
                if (
                    defined_at > as_of
                    or completed_at > as_of
                    or (fact_at is not None and fact_at > as_of)
                ):
                    continue
                ref = ResearchSourceRef(
                    "MONITOR",
                    observation.run_id,
                    observation.monitor_id,
                    observation.rule_code,
                )
                yield ResearchSourceSnapshot(
                    source=ref,
                    title=f"{monitor.name} · {observation.rule_code}",
                    fact_at=fact_at,
                    recorded_at=completed_at,
                    origin="SYSTEM_DERIVED",
                    warning_codes=_warning_codes(
                        observation.warning_codes, observation.error_codes
                    ),
                )

        return nlargest(bound, eligible(), key=_source_sort_key)

    def list_for_subject(
        self,
        subject_id: str,
        *,
        as_of: datetime,
        limit: int = 200,
        include_observations: bool = True,
    ) -> tuple[ResearchSourceSnapshot, ...]:
        if type(limit) is not int or limit < 1 or limit > 200:
            raise DataContractError("Research source limit must be between 1 and 200")
        # SQLite rounds timestamps in its coarse filter. Rank eligible metadata
        # by exact instants before bounding each source and the merged list.
        per_source_bound = limit + 1
        values = (
            self._list_evidence(subject_id, as_of=as_of, bound=per_source_bound)
            + self._list_monitors(subject_id, as_of=as_of, bound=per_source_bound)
        )
        if include_observations:
            values.extend(self._list_observations(subject_id, as_of=as_of, bound=per_source_bound))
        values.sort(key=_source_sort_key, reverse=True)
        return tuple(values[: limit + 1])


def _to_domain(row: EvidenceImpactRow) -> EvidenceImpact:
    return EvidenceImpact(
        impact_id=row.impact_id,
        version=row.version,
        subject_id=row.subject_id,
        thesis_id=row.thesis_id,
        thesis_revision_id=row.thesis_revision_id,
        assumption_id=row.assumption_id,
        source=ResearchSourceRef(
            row.source_kind,
            row.source_id,
            row.source_monitor_id,
            row.source_rule_code,
        ),
        stance=row.stance,
        rationale=row.rationale,
        state=row.state,
        confirmed_at=dt_from_db(row.confirmed_at, field_name="confirmed_at"),
        confirmed_by=row.confirmed_by,
        candidate_id=row.candidate_id,
        source_locator=_decode_locator(row.source_locator_json),
        source_reviewed_as_of=dt_opt_from_db(
            row.source_reviewed_as_of,
            field_name="source_reviewed_as_of",
        ),
    )


def _to_row(value: EvidenceImpact) -> EvidenceImpactRow:
    return EvidenceImpactRow(
        impact_id=value.impact_id,
        version=value.version,
        subject_id=value.subject_id,
        thesis_id=value.thesis_id,
        thesis_revision_id=value.thesis_revision_id,
        assumption_id=value.assumption_id,
        source_kind=value.source.kind,
        source_id=value.source.source_id,
        source_monitor_id=value.source.monitor_id,
        source_rule_code=value.source.rule_code,
        stance=value.stance,
        rationale=value.rationale,
        state=value.state,
        confirmed_at=dt_to_db(value.confirmed_at),
        confirmed_by=value.confirmed_by,
        candidate_id=value.candidate_id,
        source_locator_json=json.dumps(
            asdict(value.source_locator),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        if value.source_locator
        else None,
        source_reviewed_as_of=dt_to_db(value.source_reviewed_as_of)
        if value.source_reviewed_as_of
        else None,
    )


class SqlAlchemyEvidenceImpactRepository:
    """Append-only version repository using optimistic version checks."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._sources = SqlAlchemyResearchSourceRepository(session)

    def get(self, impact_id: str, version: int | None = None) -> EvidenceImpact | None:
        stmt = select(EvidenceImpactRow).where(EvidenceImpactRow.impact_id == impact_id)
        if version is not None:
            stmt = stmt.where(EvidenceImpactRow.version == version)
        else:
            stmt = stmt.order_by(EvidenceImpactRow.version.desc()).limit(1)
        row = self._session.scalars(stmt).first()
        return None if row is None else _to_domain(row)

    def list_by_subject(
        self,
        subject_id: str,
        *,
        include_history: bool = False,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[EvidenceImpact, ...]:
        # Application readers request a bounded sentinel page (201 or 501) to
        # distinguish a complete result from truncation; the public default
        # remains 200.
        if type(limit) is not int or limit < 1 or limit > 501:
            raise DataContractError("Evidence impact limit must be between 1 and 501")
        if type(offset) is not int or offset < 0:
            raise DataContractError("Evidence impact offset must be nonnegative")
        if include_history:
            stmt = (
                select(EvidenceImpactRow)
                .where(EvidenceImpactRow.subject_id == subject_id)
                .order_by(
                    func.julianday(EvidenceImpactRow.confirmed_at).desc(),
                    EvidenceImpactRow.impact_id.desc(),
                    EvidenceImpactRow.version.desc(),
                )
                .offset(offset)
                .limit(limit)
            )
        else:
            latest = (
                select(
                    EvidenceImpactRow.impact_id,
                    func.max(EvidenceImpactRow.version).label("latest_version"),
                )
                .where(EvidenceImpactRow.subject_id == subject_id)
                .group_by(EvidenceImpactRow.impact_id)
                .subquery()
            )
            stmt = (
                select(EvidenceImpactRow)
                .join(
                    latest,
                    (latest.c.impact_id == EvidenceImpactRow.impact_id)
                    & (latest.c.latest_version == EvidenceImpactRow.version),
                )
                .where(EvidenceImpactRow.subject_id == subject_id)
                .order_by(
                    func.julianday(EvidenceImpactRow.confirmed_at).desc(),
                    EvidenceImpactRow.impact_id.desc(),
                )
                .offset(offset)
                .limit(limit)
            )
        return tuple(_to_domain(row) for row in self._session.scalars(stmt).all())

    def list_target_history(
        self,
        subject_id: str,
        targets: set[tuple[str, str, str]],
        *,
        through: datetime,
        after: datetime | None = None,
        active_at_cutoff: bool = False,
        limit: int,
    ) -> tuple[EvidenceImpact, ...]:
        if not targets:
            return ()
        row = EvidenceImpactRow
        instant = func.julianday(row.confirmed_at)
        stmt = select(row).where(
            row.subject_id == subject_id,
            tuple_(row.thesis_revision_id, row.thesis_id, row.assumption_id).in_(sorted(targets)),
            instant <= func.julianday(dt_to_db(through)),
        )
        if after is not None:
            stmt = stmt.where(instant >= func.julianday(dt_to_db(after)))
        if active_at_cutoff:
            stmt = stmt.order_by(row.impact_id, row.version.desc())
        # SQLite's time comparison is a coarse filter. Apply exact aware times
        # before limiting, including rows sharing the same fractional second.
        def visible() -> Iterator[tuple[datetime, str, int, EvidenceImpactRow]]:
            for record in self._session.scalars(stmt.execution_options(yield_per=128)):
                at = dt_from_db(record.confirmed_at, field_name="confirmed_at")
                if at <= through and (after is None or at > after):
                    yield at, record.impact_id, record.version, record

        eligible = visible()
        if active_at_cutoff:
            # A visible retraction suppresses the entire link before the limit.
            latest = (next(group) for _, group in groupby(eligible, key=lambda item: item[1]))
            eligible = (item for item in latest if item[3].state == "ACTIVE")
        return tuple(
            _to_domain(record)
            for _, _, _, record in nlargest(limit, eligible, key=lambda item: item[:3])
        )

    def get_active_for_pair(
        self, subject_id: str, source: ResearchSourceRef, assumption_id: str,
    ) -> EvidenceImpact | None:
        """Exact current pair lookup, independent of the bounded presentation list."""
        latest = (
            select(
                EvidenceImpactRow.impact_id,
                func.max(EvidenceImpactRow.version).label("latest_version"),
            )
            .where(EvidenceImpactRow.subject_id == subject_id)
            .group_by(EvidenceImpactRow.impact_id)
            .subquery()
        )
        rows = self._session.scalars(
            select(EvidenceImpactRow)
            .join(
                latest,
                (latest.c.impact_id == EvidenceImpactRow.impact_id)
                & (latest.c.latest_version == EvidenceImpactRow.version),
            )
            .where(
                EvidenceImpactRow.subject_id == subject_id,
                EvidenceImpactRow.assumption_id == assumption_id,
                EvidenceImpactRow.source_kind == source.kind,
                EvidenceImpactRow.source_id == source.source_id,
                EvidenceImpactRow.source_monitor_id == source.monitor_id,
                EvidenceImpactRow.source_rule_code == source.rule_code,
                EvidenceImpactRow.state == "ACTIVE",
            )
            .limit(2)
        ).all()
        if len(rows) > 1:
            raise DataContractError("Current evidence association is ambiguous")
        return _to_domain(rows[0]) if rows else None

    def append(self, value: EvidenceImpact, *, expected_version: int | None) -> None:
        latest_version = self._session.scalar(
            select(func.max(EvidenceImpactRow.version)).where(
                EvidenceImpactRow.impact_id == value.impact_id
            )
        )
        if latest_version is None:
            if value.version != 1 or expected_version not in (None, 0):
                raise DataContractError(
                    "new EvidenceImpact must start at version 1 with expected_version 0"
                )
        else:
            latest = int(latest_version)
            if expected_version != latest or value.version != latest + 1:
                raise DataContractError(
                    "EvidenceImpact expected_version does not match latest version",
                    details={
                        "impact_id": value.impact_id,
                        "expected_version": expected_version,
                        "latest_version": latest,
                        "new_version": value.version,
                    },
                )

        if value.state == "RETRACTED" and latest_version is not None:
            previous = self.get(value.impact_id, int(latest_version))
            if previous is None or (
                value.source_locator != previous.source_locator
                or value.source_reviewed_as_of != previous.source_reviewed_as_of
            ):
                raise DataContractError("Retraction must retain the prior source location")

        candidate = self._session.get(CandidateThesisRevisionRow, value.candidate_id)
        if candidate is None:
            raise InvalidResearchLink(
                "EvidenceImpact candidate does not exist",
                details={"candidate_id": value.candidate_id},
            )
        # Confirmation applies the append-only impact and the candidate status
        # in one UoW transaction.  The lifecycle service therefore presents a
        # PROPOSED candidate while this method runs; a direct confirmed replay
        # is also valid for recovery paths.
        if candidate.kind != "evidence_impact" or candidate.status not in {
            "proposed",
            "confirmed",
        }:
            raise InvalidResearchLink(
                "EvidenceImpact requires a confirmed evidence_impact candidate",
                details={"candidate_id": value.candidate_id, "kind": candidate.kind},
            )
        if candidate.subject_id != value.subject_id or candidate.thesis_id != value.thesis_id:
            raise InvalidResearchLink(
                "EvidenceImpact candidate scope does not match the record",
                details={"candidate_id": value.candidate_id},
            )
        if (
            self._session.scalar(
                select(EvidenceImpactRow.impact_id).where(
                    EvidenceImpactRow.candidate_id == value.candidate_id
                )
            )
            is not None
        ):
            raise DataContractError("candidate_id may be used by only one EvidenceImpact version")

        # A Subject may have only one currently active interpretation for the
        # same exact source/assumption pair.  The latest version of a retracted
        # impact is intentionally excluded, so that pair can be researched
        # again under a new impact identity later.
        latest_for_pair = (
            select(
                EvidenceImpactRow.impact_id,
                func.max(EvidenceImpactRow.version).label("latest_version"),
            )
            .where(EvidenceImpactRow.subject_id == value.subject_id)
            .group_by(EvidenceImpactRow.impact_id)
            .subquery()
        )
        active_pair = self._session.scalar(
            select(EvidenceImpactRow.impact_id)
            .join(
                latest_for_pair,
                (latest_for_pair.c.impact_id == EvidenceImpactRow.impact_id)
                & (latest_for_pair.c.latest_version == EvidenceImpactRow.version),
            )
            .where(
                EvidenceImpactRow.subject_id == value.subject_id,
                EvidenceImpactRow.assumption_id == value.assumption_id,
                EvidenceImpactRow.source_kind == value.source.kind,
                EvidenceImpactRow.source_id == value.source.source_id,
                EvidenceImpactRow.source_monitor_id == value.source.monitor_id,
                EvidenceImpactRow.source_rule_code == value.source.rule_code,
                EvidenceImpactRow.state == "ACTIVE",
            )
        )
        if active_pair is not None and active_pair != value.impact_id:
            raise DataContractError(
                "an active EvidenceImpact already exists for this source and assumption",
                details={
                    "subject_id": value.subject_id,
                    "assumption_id": value.assumption_id,
                    "source_id": value.source.source_id,
                    "impact_id": active_pair,
                },
            )

        revision = self._session.get(ThesisRevisionRow, value.thesis_revision_id)
        assumption = self._session.get(AssumptionRow, value.assumption_id)
        if (
            revision is None
            or revision.thesis_id != value.thesis_id
            or revision.subject_id != value.subject_id
            or assumption is None
            or assumption.thesis_id != value.thesis_id
            or assumption.subject_id != value.subject_id
            or assumption.revision_no != revision.revision_no
        ):
            raise InvalidResearchLink(
                "EvidenceImpact thesis, revision, and assumption must share the Subject",
                details={"impact_id": value.impact_id},
            )
        if (
            value.state == "ACTIVE"
            and self._sources.get(value.subject_id, value.source, as_of=value.confirmed_at) is None
        ):
            raise InvalidResearchLink(
                "EvidenceImpact source is unavailable or outside the confirmation scope",
                details={"impact_id": value.impact_id, "source_id": value.source.source_id},
            )
        if value.state == "ACTIVE" and value.source_locator is not None:
            assert value.source_reviewed_as_of is not None
            if (
                self._sources.read_location(
                    value.subject_id,
                    value.source,
                    value.source_locator,
                    as_of=value.source_reviewed_as_of,
                )
                is None
            ):
                raise InvalidResearchLink("EvidenceImpact source location is unavailable")
        self._session.add(_to_row(value))
        self._session.flush()


__all__ = [
    "SqlAlchemyEvidenceImpactRepository",
    "SqlAlchemyResearchSourceRepository",
]
