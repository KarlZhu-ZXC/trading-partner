"""Shared synthetic research-memory records for domain and DTO tests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from domain.common.enums import (
    ConfirmationMode,
    DecisionType,
    EvidenceOrigin,
    EvidenceQuality,
    EvidenceStance,
    EvidenceType,
    JournalEntryType,
    ReliabilityLevel,
    ResearchEventType,
    ResearchReportType,
)
from domain.research.models import (
    RESEARCH_SCHEMA_VERSION,
    DecisionRecord,
    Evidence,
    EvidenceAssessment,
    JournalEntry,
    ResearchEvent,
    ResearchReport,
    SubjectEvidenceLink,
    compute_evidence_content_sha256,
    compute_report_content_sha256,
)

NOW = datetime(2026, 7, 16, 12, 0, 0, tzinfo=UTC)
EARLIER = NOW - timedelta(hours=2)
LATER = NOW + timedelta(hours=1)
CASE_ID = "case_00000000-0000-7000-8000-000000000001"
EVIDENCE_ID = "evidence_00000000-0000-7000-8000-000000000001"
EVIDENCE_ID_2 = "evidence_00000000-0000-7000-8000-000000000002"
REV_ID = "rev_00000000-0000-7000-8000-000000000001"
REV_ID_2 = "rev_00000000-0000-7000-8000-000000000002"
THESIS_ID = "thesis_00000000-0000-7000-8000-000000000001"
REPORT_ID = "report_00000000-0000-7000-8000-000000000001"
EVENT_ID = "event_00000000-0000-7000-8000-000000000001"
DECISION_ID = "decision_00000000-0000-7000-8000-000000000001"
JOURNAL_ID = "journal_00000000-0000-7000-8000-000000000001"
RUN_ID = "run_00000000-0000-7000-8000-000000000001"
SNAPSHOT_ID = "snapshot_00000000-0000-7000-8000-000000000001"
A_SHARE_INSTRUMENT = "equity:A_SHARE:600519.SH"
US_INSTRUMENT = "equity:US:NVDA"


def _evidence_hash(**overrides: Any) -> str:
    base: dict[str, Any] = {
        "evidence_type": EvidenceType.MARKET_SNAPSHOT,
        "origin": EvidenceOrigin.EXTERNAL_FACT,
        "title": "Moutai quote",
        "summary": "Close snapshot",
        "content_text": None,
        "structured_data_json": None,
        "source_name": "mock_a_share",
        "source_vendor": "mock_a_share",
        "source_record_id": None,
        "published_at": EARLIER,
        "effective_from": None,
        "effective_to": None,
        "instrument_ids": (A_SHARE_INSTRUMENT,),
    }
    base.update(overrides)
    return compute_evidence_content_sha256(**base)


def _evidence(**overrides: Any) -> Evidence:
    base: dict[str, Any] = {
        "evidence_id": EVIDENCE_ID,
        "evidence_type": EvidenceType.MARKET_SNAPSHOT,
        "origin": EvidenceOrigin.EXTERNAL_FACT,
        "title": "Moutai quote",
        "summary": "Close snapshot",
        "content_text": None,
        "structured_data_json": None,
        "source_name": "mock_a_share",
        "source_vendor": "mock_a_share",
        "source_record_id": None,
        "source_url": None,
        "published_at": EARLIER,
        "observed_at": NOW,
        "effective_from": None,
        "effective_to": None,
        "instrument_ids": (A_SHARE_INSTRUMENT,),
        "topic_tags": ("a-share", "liquor"),
        "quality": EvidenceQuality.PRIMARY,
        "reliability": ReliabilityLevel.HIGH,
        "confidence": Decimal("0.9"),
        "content_sha256": "",  # filled below
        "supersedes_evidence_id": None,
        "recorded_by": "provider:mock_a_share",
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    if "content_sha256" not in overrides or base["content_sha256"] == "":
        base["content_sha256"] = _evidence_hash(
            evidence_type=base["evidence_type"],
            origin=base["origin"],
            title=base["title"],
            summary=base["summary"],
            content_text=base["content_text"],
            structured_data_json=base["structured_data_json"],
            source_name=base["source_name"],
            source_vendor=base["source_vendor"],
            source_record_id=base["source_record_id"],
            published_at=base["published_at"],
            effective_from=base["effective_from"],
            effective_to=base["effective_to"],
            instrument_ids=base["instrument_ids"],
        )
    return Evidence(**base)


def _report_hash(**overrides: Any) -> str:
    base: dict[str, Any] = {
        "subject_id": CASE_ID,
        "report_type": ResearchReportType.DEEP_DIVE,
        "title": "NVDA thesis review",
        "summary": "Structural demand intact",
        "content_markdown": "# Review\nDetails",
        "as_of": EARLIER,
        "evidence_ids": (EVIDENCE_ID,),
        "thesis_revision_ids": (REV_ID,),
    }
    base.update(overrides)
    return compute_report_content_sha256(**base)


def _report(**overrides: Any) -> ResearchReport:
    base: dict[str, Any] = {
        "report_id": REPORT_ID,
        "subject_id": CASE_ID,
        "report_type": ResearchReportType.DEEP_DIVE,
        "title": "NVDA thesis review",
        "summary": "Structural demand intact",
        "content_markdown": "# Review\nDetails",
        "as_of": EARLIER,
        "created_at": NOW,
        "created_by": "codex",
        "research_run_id": None,
        "evidence_ids": (EVIDENCE_ID,),
        "thesis_revision_ids": (REV_ID,),
        "supersedes_report_id": None,
        "content_sha256": "",
        "model_name": None,
        "prompt_version": None,
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    if "content_sha256" not in overrides or base["content_sha256"] == "":
        base["content_sha256"] = _report_hash(
            subject_id=base["subject_id"],
            report_type=base["report_type"],
            title=base["title"],
            summary=base["summary"],
            content_markdown=base["content_markdown"],
            as_of=base["as_of"],
            evidence_ids=base["evidence_ids"],
            thesis_revision_ids=base["thesis_revision_ids"],
        )
    return ResearchReport(**base)


def _assessment(**overrides: Any) -> EvidenceAssessment:
    base: dict[str, Any] = {
        "assessment_id": REV_ID,
        "evidence_id": EVIDENCE_ID,
        "subject_id": CASE_ID,
        "thesis_id": THESIS_ID,
        "thesis_revision_id": REV_ID_2,
        "stance": EvidenceStance.SUPPORTS,
        "materiality": Decimal("0.75"),
        "rationale": "Confirms demand narrative",
        "assessed_at": NOW,
        "assessed_by": "codex",
        "confirmed_by": "user",
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return EvidenceAssessment(**base)


def _link(**overrides: Any) -> SubjectEvidenceLink:
    base: dict[str, Any] = {
        "link_id": REV_ID,
        "subject_id": CASE_ID,
        "evidence_id": EVIDENCE_ID,
        "linked_at": NOW,
        "linked_by": "user",
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return SubjectEvidenceLink(**base)


def _event(**overrides: Any) -> ResearchEvent:
    base: dict[str, Any] = {
        "event_id": EVENT_ID,
        "subject_id": CASE_ID,
        "event_type": ResearchEventType.EARNINGS,
        "title": "Q2 earnings",
        "summary": "Beat consensus",
        "occurred_at": EARLIER,
        "recorded_at": NOW,
        "published_at": EARLIER,
        "instrument_ids": (US_INSTRUMENT,),
        "evidence_ids": (EVIDENCE_ID,),
        "report_ids": (REPORT_ID,),
        "related_entity_type": None,
        "related_entity_id": None,
        "source_name": "sec_edgar",
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return ResearchEvent(**base)


def _decision(**overrides: Any) -> DecisionRecord:
    base: dict[str, Any] = {
        "decision_id": DECISION_ID,
        "subject_id": CASE_ID,
        "decision_type": DecisionType.WATCH,
        "title": "Keep watching",
        "rationale": "Need more evidence",
        "decided_at": EARLIER,
        "recorded_at": NOW,
        "decided_by": "user",
        "confirmation_mode": ConfirmationMode.NORMAL,
        "primary_instrument_id": US_INSTRUMENT,
        "thesis_revision_ids": (REV_ID,),
        "evidence_ids": (EVIDENCE_ID,),
        "report_ids": (REPORT_ID,),
        "supersedes_decision_id": None,
        "position_context_snapshot_id": None,
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return DecisionRecord(**base)


def _journal(**overrides: Any) -> JournalEntry:
    base: dict[str, Any] = {
        "journal_id": JOURNAL_ID,
        "subject_id": CASE_ID,
        "entry_type": JournalEntryType.NOTE,
        "title": "Personal note",
        "body_markdown": "Watching margin trends",
        "created_at": NOW,
        "authored_by": "codex",
        "confirmed_by": "user",
        "instrument_ids": (US_INSTRUMENT,),
        "topic_tags": ("margin",),
        "related_entity_type": None,
        "related_entity_id": None,
        "supersedes_journal_id": None,
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return JournalEntry(**base)
