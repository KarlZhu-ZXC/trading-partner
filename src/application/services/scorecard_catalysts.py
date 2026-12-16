"""Exact-revision catalyst calibration for the judgment scorecard."""

from collections.abc import Callable, Iterable
from datetime import datetime
from functools import cache

from application.ports.research_unit_of_work import ResearchUnitOfWork
from domain.catalyst_agenda.enums import AgendaItemStatus
from domain.catalyst_agenda.models import CatalystAgendaVersion
from domain.research.models import EvidenceAssessment, ResearchEvent, ResearchReport
from domain.scorecard.enums import ScorecardDimensionStatus
from domain.scorecard.models import ScorecardDimension, ScorecardSourceRef

_IDENTITY_CAP = 50
_REF_CAP = 50

# Fact order is part of the persisted S1 fingerprint.
_COUNTS = (
    "OCCURRED_COUNT",
    "CANCELLED_COUNT",
    "UPCOMING_COUNT",
    "OVERDUE_COUNT",
    "EXPECTED_QUESTION_BEFORE_OUTCOME_COUNT",
    "CALIBRATABLE_OUTCOME_COUNT",
    "CLOSURE_ONLY_COUNT",
    "NO_CALIBRATABLE_OUTCOME_COUNT",
    "SUPPORTS_COUNT",
    "CONTRADICTS_COUNT",
    "NEUTRAL_COUNT",
    "UNCERTAIN_COUNT",
    "OUTCOME_IN_WINDOW_COUNT",
    "OUTCOME_OUTSIDE_WINDOW_COUNT",
    "OUTCOME_TIME_UNAVAILABLE_COUNT",
)


def _lookup[T](get: Callable[[str], T]) -> Callable[[str], T | None]:
    """Resolve each optional link once within this run, including absent links."""

    @cache
    def read(key: str) -> T | None:
        try:
            return get(key)
        except Exception:  # Inaccessible sources cannot substantiate a stance.
            return None

    return read


def _record_outcome(
    current: CatalystAgendaVersion,
    prior: CatalystAgendaVersion | None,
    *,
    as_of: datetime,
    revision_id: str,
    assessments: dict[str, EvidenceAssessment],
    event_for: Callable[[str], ResearchEvent | None],
    report_for: Callable[[str], ResearchReport | None],
    add_ref: Callable[[ScorecardSourceRef], None],
    facts: dict[str, int],
) -> None:
    event = event_for(current.linked_event_id) if current.linked_event_id else None
    report = report_for(current.linked_report_id) if current.linked_report_id else None
    # Schema v1 may lack an explicit time. Preserve both its fallback and the missing-time count.
    at = current.outcome_occurred_at
    if at is None:
        facts["OUTCOME_TIME_UNAVAILABLE_COUNT"] += 1
        at = event.occurred_at if event else report.as_of if report else current.recorded_at
    window = prior or current
    if window.window_start is not None and window.window_end is not None:
        if window.window_start <= at <= window.window_end:
            facts["OUTCOME_IN_WINDOW_COUNT"] += 1
        else:
            facts["OUTCOME_OUTSIDE_WINDOW_COUNT"] += 1
    if prior and (prior.expected_question or "").strip() and prior.recorded_at <= at:
        facts["EXPECTED_QUESTION_BEFORE_OUTCOME_COUNT"] += 1

    for kind, key in (
        ("EVENT", current.linked_event_id),
        ("REPORT", current.linked_report_id),
        ("EVIDENCE", current.linked_evidence_id),
    ):
        if key:
            add_ref(ScorecardSourceRef(kind, key))

    report_ids = [current.linked_report_id] if current.linked_report_id else []
    evidence_ids = [current.linked_evidence_id] if current.linked_evidence_id else []
    if event and event.recorded_at <= as_of:
        evidence_ids.extend(event.evidence_ids)
        report_ids.extend(event.report_ids)
    exact_report = False
    for report_id in dict.fromkeys(report_ids):
        add_ref(ScorecardSourceRef("REPORT", report_id))
        linked = report_for(report_id)
        if linked and revision_id in linked.thesis_revision_ids:
            exact_report = True
            evidence_ids.extend(linked.evidence_ids)

    matched: list[EvidenceAssessment] = []
    for evidence_id in dict.fromkeys(evidence_ids):
        assessment = assessments.get(evidence_id)
        if assessment is None:
            add_ref(ScorecardSourceRef("EVIDENCE", evidence_id))
        else:
            matched.append(assessment)
    if not matched:
        facts["NO_CALIBRATABLE_OUTCOME_COUNT" if exact_report else "CLOSURE_ONLY_COUNT"] += 1
        return

    facts["CALIBRATABLE_OUTCOME_COUNT"] += 1
    for assessment in sorted(matched, key=lambda item: item.evidence_id):
        add_ref(ScorecardSourceRef("EVIDENCE_ASSESSMENT", assessment.assessment_id))
    for stance in {item.stance for item in matched}:
        facts[f"{stance.value.upper()}_COUNT"] += 1


def _result_code(facts: dict[str, int]) -> str:
    if not facts["AGENDA_IDENTITY_COUNT"]:
        return "NO_RELEVANT_AGENDA"
    if not facts["OCCURRED_COUNT"]:
        return "NO_OCCURRED_OUTCOME"
    if facts["SUPPORTS_COUNT"] and facts["CONTRADICTS_COUNT"]:
        return "MIXED"
    for result in (
        "SUPPORTS",
        "CONTRADICTS",
        "NO_CALIBRATABLE_OUTCOME",
        "NEUTRAL",
        "UNCERTAIN",
        "CLOSURE_ONLY",
    ):
        if facts[f"{result}_COUNT"]:
            return result
    return "NO_CALIBRATABLE_OUTCOME"


def catalyst_outcome_calibration(
    uow: ResearchUnitOfWork,
    versions: Iterable[CatalystAgendaVersion],
    *,
    subject_id: str,
    primary_instrument_id: str | None,
    thesis_id: str,
    latest_assessments: tuple[EvidenceAssessment, ...],
    revision_ref: ScorecardSourceRef,
    as_of: datetime,
) -> ScorecardDimension:
    grouped: dict[str, list[CatalystAgendaVersion]] = {}
    for item in versions:
        if item.source_visible_at > as_of or item.recorded_at > as_of:
            continue
        if item.subject_id == subject_id or (
            primary_instrument_id is not None and item.instrument_id == primary_instrument_id
        ):
            grouped.setdefault(item.agenda_item_id, []).append(item)

    selected = sorted(grouped)[:_IDENTITY_CAP]
    facts = {
        "AGENDA_IDENTITY_COUNT": len(grouped),
        "AGENDA_SELECTED_IDENTITY_COUNT": len(selected),
        "AGENDA_TRUNCATED_COUNT": len(grouped) - len(selected),
        **dict.fromkeys(_COUNTS, 0),
    }
    refs = {revision_ref: None}
    truncated = False

    def add_ref(ref: ScorecardSourceRef) -> None:
        nonlocal truncated
        if len(refs) < _REF_CAP:
            refs[ref] = None
        elif ref not in refs:
            truncated = True

    assessments = {
        item.evidence_id: item
        for item in latest_assessments
        if item.subject_id == subject_id
        and item.thesis_id == thesis_id
        and item.thesis_revision_id == revision_ref.entity_id
    }
    event_for = _lookup(uow.events.get)
    report_for = _lookup(uow.reports.get)
    for key in selected:
        history = grouped[key]
        current = max(history, key=lambda row: row.version)
        prior = max(
            (
                row
                for row in history
                if row.version < current.version and row.status == AgendaItemStatus.UPCOMING
            ),
            key=lambda row: row.version,
            default=None,
        )
        add_ref(ScorecardSourceRef("AGENDA", key, current.version))
        if prior:
            add_ref(ScorecardSourceRef("AGENDA", key, prior.version))
        if current.status == AgendaItemStatus.UPCOMING:
            facts["UPCOMING_COUNT"] += 1
            if current.window_end is not None and current.window_end < as_of:
                facts["OVERDUE_COUNT"] += 1
        elif current.status == AgendaItemStatus.CANCELLED:
            facts["CANCELLED_COUNT"] += 1
        elif current.status == AgendaItemStatus.OCCURRED:
            facts["OCCURRED_COUNT"] += 1
            _record_outcome(
                current,
                prior,
                as_of=as_of,
                revision_id=revision_ref.entity_id,
                assessments=assessments,
                event_for=event_for,
                report_for=report_for,
                add_ref=add_ref,
                facts=facts,
            )

    limitations = tuple(
        code
        for condition, code in (
            (not selected, "NO_RELEVANT_AGENDA"),
            (facts["AGENDA_TRUNCATED_COUNT"], "AGENDA_IDENTITIES_TRUNCATED"),
            (truncated, "AGENDA_SOURCE_REFS_TRUNCATED"),
            (facts["OVERDUE_COUNT"], "AGENDA_OUTCOMES_OVERDUE"),
            (facts["CLOSURE_ONLY_COUNT"], "AGENDA_OUTCOME_CLOSURE_ONLY"),
            (facts["NO_CALIBRATABLE_OUTCOME_COUNT"], "NO_CALIBRATABLE_OUTCOME"),
        )
        if condition
    )
    if not facts["OCCURRED_COUNT"]:
        status = ScorecardDimensionStatus.NOT_EVALUATED
    elif (
        facts["CLOSURE_ONLY_COUNT"]
        or facts["NO_CALIBRATABLE_OUTCOME_COUNT"]
        or facts["OVERDUE_COUNT"]
    ):
        status = ScorecardDimensionStatus.PARTIAL
    else:
        status = ScorecardDimensionStatus.EVALUATED
    result = _result_code(facts)
    return ScorecardDimension(
        code="CATALYST_OUTCOME_CALIBRATION",
        status=status,
        result_code=result,
        title="Catalyst Agenda outcome calibration",
        summary=(
            "No visible Agenda identity is scoped to this Research Subject."
            if not selected
            else f"Visible OCCURRED Agenda outcomes are {result.lower()} "
            "only where exact-revision machine facts exist."
        ),
        facts=tuple((key, str(value)) for key, value in facts.items()),
        source_refs=tuple(refs),
        limitation_codes=limitations,
    )
