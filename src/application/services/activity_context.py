"""Pre-fill owner context and explicit, possibly retrospective execution links."""

from bisect import bisect_right
from collections.abc import Callable
from datetime import datetime
from functools import cache
from typing import Any
from zoneinfo import ZoneInfo

from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.services._research_support import UowFactory
from application.services.note_instrument_scope import note_instrument_id
from application.services.quick_review_thinking import latest_user_blocks
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteRevision
from domain.portfolio.activity_language import TERMS
from domain.portfolio.activity_language import action_language as action_language
from domain.portfolio.activity_review import Operation
from domain.research.models import DecisionRecord


def _judgment_change(
    item: DecisionRecord, prior: DecisionRecord | None,
) -> dict[str, Any] | None:
    """Compare explicit versions only, never infer a revision from day or symbol."""
    if not (
        prior and item.supersedes_decision_id == prior.decision_id
        and prior.subject_id == item.subject_id
        and prior.primary_instrument_id == item.primary_instrument_id
        and prior.recorded_at <= item.recorded_at and prior.decided_at <= item.decided_at
    ):
        return None
    return {
        "from_kind": prior.decision_type.value,
        "from_plan_version": prior.trade_plan_version,
        "to_plan_version": item.trade_plan_version,
        "plan_changed": (prior.trade_plan_id, prior.trade_plan_version)
        != (item.trade_plan_id, item.trade_plan_version),
        "thesis_changed": set(prior.thesis_revision_ids) != set(item.thesis_revision_ids),
        "evidence_added": len(set(item.evidence_ids) - set(prior.evidence_ids)),
        "evidence_removed": len(set(prior.evidence_ids) - set(item.evidence_ids)),
        "note_changed": prior.external_note_revision_id != item.external_note_revision_id,
        "rationale_changed": item.rationale != prior.rationale,
        "from_recorded_at": prior.recorded_at.isoformat(),
        "from_decided_at": prior.decided_at.isoformat(),
    }


def compare_note_intent(actions: list[dict[str, Any]], judgments: list[dict[str, Any]]) -> None:
    """Only flag an explicit intent after a recorded decision in the same window."""
    index: dict[str, list[tuple[datetime, dict[str, Any]]]] = {}
    for entry in judgments:
        known = max(datetime.fromisoformat(entry[k]) for k in ("recorded_at", "decided_at"))
        index.setdefault(entry["instrument_id"], []).append((known, entry))
    ambiguous_from: dict[str, datetime] = {}
    for instrument_id, timeline in index.items():
        timeline.sort(key=lambda pair: pair[0])
        for at, item in timeline[1:]:
            if item["subject_id"] != timeline[0][1]["subject_id"]:
                ambiguous_from[instrument_id] = at
                break
    for action in actions:
        note = action.get("prior_note")
        rows = index.get(action["instrument_id"])
        if not rows or not note or not note.get("visible_at"):
            continue
        terms = note["owner_terms"]
        if len(terms) != 1 or terms[0] not in {"ADD", "REDUCE"}:
            continue
        visible = datetime.fromisoformat(note["visible_at"])
        if ambiguous_from.get(action["instrument_id"], visible) < visible:
            continue
        pos = bisect_right(rows, visible, key=lambda pair: pair[0])
        if not pos or rows[pos - 1][0] >= visible:
            continue
        entry = rows[pos - 1][1]
        # An instrument alone does not identify a research subject.
        if pos > 1 and rows[pos - 2][0] == rows[pos - 1][0]:
            continue
        if (
            terms == ["ADD"]
            and entry["kind"] in {"reduce_intent", "exit_intent", "avoid"}
            or terms == ["REDUCE"]
            and entry["kind"] in {"add_intent", "initiate_intent"}
        ):
            action["direction_check"] = {
                key: entry[key] for key in ("subject_id", "decision_id", "kind", "recorded_at")
            }


class ActivityContext:
    def __init__(
        self,
        notes: ExternalNoteRepository,
        annotations: ActivityAnnotationRepository,
        instruments: Callable[[], InstrumentUnitOfWork] | None,
        timezone: str,
        uow: UowFactory | None = None,
    ):
        self._uow = uow
        self._notes, self._annotations = notes, annotations
        self._instruments, self._zone = instruments, ZoneInfo(timezone)

    def judgments(
        self,
        instruments: tuple[str, ...],
        start: datetime,
        end: datetime,
    ) -> list[dict[str, Any]]:
        if not self._uow or not instruments:
            return []
        with self._uow() as uow:
            items = uow.decisions.list_for_behavior(
                subject_ids=(),
                instrument_ids=instruments,
                recorded_by=end,
            )
        scope = set(instruments)
        by_id = {item.decision_id: item for item in items if item.recorded_at <= end}
        return [
            {
                "instrument_id": decision.primary_instrument_id,
                "decision_id": decision.decision_id,
                "subject_id": decision.subject_id,
                "kind": decision.decision_type.value,
                "review_due_at": (
                    decision.review_due_at.isoformat() if decision.review_due_at else None
                ),
                "playbook_version": (
                    decision.strategy_version
                    if (decision.strategy_code or "").startswith("playbook:") else None
                ),
                "prior_id": decision.supersedes_decision_id,
                "change": _judgment_change(
                    decision, by_id.get(decision.supersedes_decision_id or ""),
                ),
                "thesis_count": len(decision.thesis_revision_ids),
                "decided_at": decision.decided_at.isoformat(),
                "recorded_at": decision.recorded_at.isoformat(),
            }
            for decision in sorted(items, key=lambda d: (d.recorded_at, d.decision_id))
            if decision.primary_instrument_id in scope
            and decision.decided_at <= end
            and start <= decision.recorded_at <= end
        ]

    def _cue(self, item: ExternalNoteRevision) -> dict[str, Any]:
        source = item.source_timestamp
        warnings: list[str] = []
        blocks = (
            latest_user_blocks(
                item.blocks,
                (source or item.observed_at).astimezone(self._zone).date(),
                warnings,
            )
            if item.coverage is NoteCoverage.FULL
            else []
        )
        cues = {cue for block in blocks for cue in action_language(block.body)}
        return {
            "language": [{"term": term, "mode": mode} for term, mode in sorted(cues)],
            "basis": "SAME_INSTRUMENT_ONLY",
            "note_revision_id": item.note_revision_id,
            "version": item.version,
            "observed_at": item.observed_at.isoformat(),
            "visible_at": max(item.observed_at, source or item.observed_at).isoformat(),
            "source_timestamp": source.isoformat() if source else None,
            "coverage": item.coverage.value,
            "owner_block_count": len(blocks),
            "owner_terms": [
                name
                for name in TERMS
                if any(term == name and mode in ("INTENT", "SELF_REPORTED") for term, mode in cues)
                and not any(
                    term == name and mode in ("NEGATED", "ORDER_ONLY", "UNCERTAIN")
                    for term, mode in cues
                )
            ],
            "warning_codes": sorted(set(warnings)),
        }

    def _note_index(
        self, scope: tuple[str, ...], now: datetime, warnings: list[str],
    ) -> dict[str, tuple[list[datetime], list[ExternalNoteRevision]]]:
        @cache
        def resolved(primary: str | None, codes: tuple[str, ...]) -> str | None:
            return note_instrument_id(primary, codes, self._instruments)

        def visible(item: ExternalNoteRevision) -> datetime:
            return max(item.observed_at, item.source_timestamp or item.observed_at)

        result: dict[str, tuple[list[datetime], list[ExternalNoteRevision]]] = {}
        for offset in range(0, len(scope), 200):
            batch = scope[offset:offset + 200]
            candidates: dict[str, list[ExternalNoteRevision]] = {ref: [] for ref in batch}
            try:
                records = self._notes.activity_revisions(batch, observed_through=now)
                for primary, revision in records:
                    if visible(revision) > now:
                        continue
                    ref = resolved(primary, revision.related_provider_codes)
                    if ref and ref in candidates:
                        candidates[ref].append(revision)
            except Exception:
                warnings.append("HISTORICAL_NOTES_UNAVAILABLE")
                continue
            for ref, revisions in candidates.items():
                dates: list[datetime] = []
                index: list[ExternalNoteRevision] = []
                highest: dict[str, int] = {}
                revisions.sort(
                    key=lambda r: (visible(r), r.observed_at, r.version, r.note_revision_id)
                )
                for item in revisions:
                    if item.version <= highest.get(item.note_id, -1):
                        continue
                    highest[item.note_id] = item.version
                    dates.append(visible(item))
                    index.append(item)
                result[ref] = dates, index
        return result

    def enrich(
        self,
        operations: list[Operation],
        actions: list[dict[str, Any]],
        questions: list[dict[str, str]],
        warnings: list[str],
        now: datetime,
    ) -> None:
        scope = tuple(sorted({
            ref for op in operations
            if not op.cash_management and (ref := op.fills[0].instrument_id)
        }))
        history = self._note_index(scope, now, warnings)
        cues: dict[str, dict[str, Any]] = {}
        unavailable: set[str] = set()
        try:
            keys = tuple(row.transaction_key for op in operations for row in op.fills)
            links = {
                item.transaction_key: item
                for offset in range(0, len(keys), 200)
                for item in self._annotations.list_for_activities(
                    keys[offset : offset + 200],
                    as_of=now,
                )
                if item.created_at <= now
            }
        except Exception:
            links = {}
            warnings.append("ACTIVITY_LINKS_UNAVAILABLE")

        for op, action in zip(operations, actions, strict=True):
            first = op.fills[0]
            refs = [
                {
                    "transaction_id": fill.provider_transaction_id,
                    "annotation_id": link.annotation_id,
                    "version": link.version,
                    "decision_id": link.decision_id,
                    "plan_id": link.trade_plan_id,
                    "plan_version": link.trade_plan_version,
                    "status": link.status.value,
                    "recorded_at": link.created_at.isoformat(),
                    "fill_at": fill.occurred_at.isoformat(),
                    "recorded_after_fill": link.created_at > fill.occurred_at,
                    "after_first_fill": link.created_at > first.occurred_at,
                }
                for fill in op.fills
                if (link := links.get(fill.transaction_key)) is not None
            ]
            action["annotation_count"] = len(refs)
            action["linked_decisions"] = sorted({
                ref["decision_id"] for ref in refs if ref["decision_id"]
            })
            action["annotations"] = refs[:3]
            action["plan_links"] = {
                "linked": sum(bool(ref["plan_id"]) for ref in refs),
                "late": sum(bool(ref["plan_id"] and ref["recorded_after_fill"]) for ref in refs),
                "versions": len({
                    (ref["plan_id"], ref["plan_version"]) for ref in refs if ref["plan_id"]
                }),
                "unplanned": sum(ref["status"] == "UNPLANNED" for ref in refs),
            } if "ACTIVITY_LINKS_UNAVAILABLE" not in warnings else None
            if len(refs) > 3:
                warnings.append("ANNOTATION_PREVIEW_LIMIT")
            if op.cash_management or not first.instrument_id:
                continue
            if first.instrument_id in unavailable or first.instrument_id not in history:
                continue
            try:
                dates, index = history[first.instrument_id]
                stop = bisect_right(dates, first.occurred_at)
                note = None
                if stop > 1 and dates[stop - 1] == dates[stop - 2] and (
                    index[stop - 1].note_id != index[stop - 2].note_id
                ):
                    warnings.append("ACTIVITY_NOTE_TIME_TIE")
                    continue
                if stop:
                    revision = index[stop - 1]
                    if revision.note_revision_id not in cues:
                        cues[revision.note_revision_id] = self._cue(revision)
                    note = cues[revision.note_revision_id]
            except Exception:
                unavailable.add(first.instrument_id)
                warnings.append("HISTORICAL_NOTES_UNAVAILABLE")
                continue
            action["prior_note"] = note
            if not note:
                continue
            terms = set(note["owner_terms"])
            opposite = "REDUCE" if action["side"] == "buy" else "ADD"
            if (
                terms == {opposite}
                and not refs
                and action["plan_links"] is not None
                and (not action.get("reason") or action["reason"]["purpose"] == "WITHDRAWN")
            ):
                questions.append(
                    {
                        "code": "REVISIT_NOTE",
                        "scope": first.instrument_id,
                        "review_key": action["review_key"],
                        "question": "本人笔记提到另一方向。回看当时条件和后来出现的新证据。",
                    }
                )
