"""Exact immutable source, personal-note identity and uncertain-save recovery boundaries."""

import json
from copy import deepcopy
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import create_engine

from application.dto.catalyst_impact_review import CatalystImpactInput
from application.dto.valuation import ValuationAssumptionsInput
from application.services.catalyst_impact_review_service import CatalystImpactReviewService, _digest
from application.services.journal_service import JournalService
from conftest import FixedClock, SequentialIdGenerator
from domain.catalyst_agenda.enums import (
    AgendaDateCertainty,
    AgendaItemKind,
    AgendaItemStatus,
    AgendaSourceType,
)
from domain.catalyst_agenda.models import CatalystAgendaVersion
from domain.common.enums import JournalEntryType, ResearchSubjectStatus, ResearchSubjectType
from domain.common.errors import DuplicateIdempotencyKey, InputValidationError
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, ResearchSubject
from domain.valuation.models import calculate_eps_multiple
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.catalyst_impact_api import router

NOW = datetime(2026, 10, 23, 12, tzinfo=UTC)
EVENT_ID = "agenda_synthetic"
INSTRUMENT = "equity:A_SHARE:600519.SH"


def event(**updates):
    fields = dict(
        agenda_item_id=EVENT_ID,
        version=2,
        supersedes_version=1,
        subject_id=None,
        instrument_id=INSTRUMENT,
        kind=AgendaItemKind.EARNINGS,
        title="Synthetic earnings",
        fiscal_period=None,
        upstream_event_key=None,
        window_start=None,
        window_end=None,
        timezone="UTC",
        date_certainty=AgendaDateCertainty.UNKNOWN,
        status=AgendaItemStatus.OCCURRED,
        source_type=AgendaSourceType.USER_CONFIRMED,
        source_vendor="USER_CONFIRMED",
        source_reference="Synthetic reference",
        source_visible_at=NOW - timedelta(hours=2),
        last_verified_at=NOW - timedelta(hours=1),
        expected_question="Did the original margin assumption hold?",
        linked_event_id="event_synthetic",
        linked_report_id=None,
        revision_note=None,
        created_by="user",
        confirmed_by="user",
        authorization_note="Synthetic outcome",
        idempotency_key="event-key",
        request_fingerprint="a" * 64,
        historical_vintage=True,
        recorded_at=NOW - timedelta(hours=1),
        outcome_occurred_at=NOW - timedelta(hours=2),
        outcome_note="Margin softened",
    )
    fields.update(updates)
    return CatalystAgendaVersion(**fields)


def body(**updates):
    fields = dict(
        event_version=2,
        subject_id=None,
        instrument_id=INSTRUMENT,
        as_of=NOW.isoformat(),
        affected_assumption="Recheck the margin thesis",
        valuation_impact="",
        review_condition="Next filing",
        authorization_note="Save my synthetic review",
        confirmed=True,
        idempotency_key="synthetic-save",
    )
    fields.update(updates)
    return CatalystImpactInput.model_validate(fields)


@pytest.fixture
def harness(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    journal = JournalService(factory, clock, ids, redactor)
    repository = SimpleNamespace(list_visible=Mock(return_value=(event(),)))
    service = CatalystImpactReviewService(repository, factory, journal, clock, redactor)
    subjects = []
    for _ in range(2):
        subject = ResearchSubject(
            subject_id=ids.new(EntityIdPrefix.SUBJECT),
            subject_type=ResearchSubjectType.COMPANY,
            title="Synthetic Subject",
            summary="Synthetic scope",
            status=ResearchSubjectStatus.ACTIVE,
            primary_instrument_id="equity:US:NVDA",
            topic_tags=(),
            created_at=NOW - timedelta(days=1),
            updated_at=NOW,
            created_by="user",
            archived_at=None,
            archived_reason=None,
            linked_subject_ids=(),
            evidence_ids=(),
            report_ids=(),
            event_ids=(),
            decision_ids=(),
            schema_version=RESEARCH_SCHEMA_VERSION,
        )
        with factory() as uow:
            uow.subjects.add(subject)
            uow.commit()
        subjects.append(subject.subject_id)
    yield service, repository, journal, factory, clock, subjects
    engine.dispose()


def valuation_snapshot():
    assumptions = ValuationAssumptionsInput(
        normalization_factor="1",
        normalization_step="0.2",
        pe_multiple="20",
        pe_step="5",
        business_model="operating_company",
        rationale="Synthetic unchanged assumptions",
    )
    return {
        **calculate_eps_multiple(Decimal("2.5"), assumptions.to_domain()),
        "source": {
            "instrument_id": "equity:US:NVDA",
            "source": "sec_edgar",
            "currency": "USD",
            "unit": "USD/share",
            "share_basis": "reported diluted EPS",
            "eps_diluted": "2.5",
            "period_start": "2025-01-01",
            "period_end": "2025-12-31",
            "filed_at": "2026-02-01T00:00:00+00:00",
            "as_of": NOW.isoformat(),
            "filing_form": "10-K",
            "accession": "0000000000-26-000001",
            "request_id": "req_synthetic",
            "shares_outstanding": None,
            "shares_period_end": None,
            "degraded": False,
            "warning_codes": [],
        },
        "assumptions": assumptions.model_dump(mode="json"),
        "warnings": [],
        "idempotency_hash": "a" * 64,
        "request_digest": "b" * 64,
        "supersedes_version_id": None,
        "authorization_note": "Save synthetic valuation",
        "authored_by": "user",
    }


def append(
    journal, subject_id, *, tag="valuation_v1", key="valuation", snapshot=None, generic=False
):
    snapshot = valuation_snapshot() if snapshot is None else snapshot
    body_markdown = "# Valuation assumption snapshot\n\n```json\n" + json.dumps(snapshot) + "\n```"
    if tag == "valuation_v1" and not generic:
        result = journal.append_valuation(
            subject_id=subject_id,
            body_markdown=body_markdown,
            instrument_id="equity:US:NVDA",
            supersedes_journal_id=None,
            idempotency_key=key,
        )
    else:
        result = journal.append(
            subject_id=subject_id,
            entry_type=JournalEntryType.NOTE,
            title="Valuation assumption snapshot",
            body_markdown=body_markdown,
            authored_by="user",
            confirmed_by="user",
            instrument_ids=("equity:US:NVDA",),
            topic_tags=(tag,),
            related_entity_type=None,
            related_entity_id=None,
            supersedes_journal_id=None,
            idempotency_key=key,
        )
    if generic:
        return result
    assert result.ok
    return result.data.journal_id


def test_global_a_share_review_retains_original_outcome_and_receipt(harness):
    service, repository, _, factory, clock, _ = harness
    context = service.context(EVENT_ID, 2)
    assert context["valuation_versions"] == []
    assert context["history"] == []
    request = body()
    assert service.receipt(EVENT_ID, request) is None
    receipt = service.save(EVENT_ID, request)
    assert receipt["event"]["expected_question"] == "Did the original margin assumption hold?"
    assert receipt["event"]["recorded_at"] != receipt["event"]["outcome_occurred_at"]
    assert receipt["valuation"] is None
    assert receipt["authored_by"] == receipt["confirmed_by"] == "user"
    assert not receipt["execution_effect"]
    clock.advance(10)
    revised = replace(
        event(),
        version=3,
        supersedes_version=2,
        outcome_note="Corrected outcome",
        recorded_at=clock.now(),
    )
    repository.list_visible.return_value = (event(), revised)
    later = service.context(EVENT_ID, 3)
    assert later["event"]["outcome_note"] == "Corrected outcome"
    assert later["history"][0]["event"]["outcome_note"] == "Margin softened"
    repository.list_visible.side_effect = AssertionError("Receipt must precede source reads")
    assert service.save(EVENT_ID, request) == receipt
    assert service.receipt(EVENT_ID, request) == receipt
    for update in (
        {"affected_assumption": "changed"},
        {"event_version": 3},
        {"review_condition": "changed"},
        {"subject_id": "different"},
        {"as_of": clock.now().isoformat()},
        {"valuation_journal_id": "different"},
    ):
        with pytest.raises(DuplicateIdempotencyKey):
            service.receipt(EVENT_ID, body(**update))
    with factory() as uow:
        assert len(uow.journal.list(subject_id=None, as_of=None, limit=100, offset=0)) == 1


def test_cutoff_identity_and_closed_user_input(harness):
    service, repository, _, _, _, _ = harness
    for update in (
        {"as_of": (NOW + timedelta(seconds=1)).isoformat()},
        {"event_version": 1},
        {"instrument_id": "equity:US:OTHER"},
        {"subject_id": "case_other"},
    ):
        with pytest.raises(InputValidationError):
            service.save(EVENT_ID, body(**update))
    for update in (
        {"as_of": "2026-10-23T00:00:00"},
        {"confirmed": 1},
        {"confirmed": False},
        {"event_version": True},
        {"affected_assumption": " "},
        {"source_facts": {}},
    ):
        with pytest.raises(ValidationError):
            body(**update)
    for value in (
        event(recorded_at=NOW + timedelta(seconds=1)),
        event(outcome_occurred_at=NOW + timedelta(seconds=1)),
        event(status=AgendaItemStatus.UPCOMING),
    ):
        repository.list_visible.return_value = (value,)
        with pytest.raises(InputValidationError):
            service.context(EVENT_ID, 2)


def test_optional_valuation_must_be_exact_same_subject_visible_saved_version(harness):
    service, repository, journal, factory, clock, subjects = harness
    first, second = subjects
    repository.list_visible.return_value = (
        event(subject_id=first, instrument_id="equity:US:NVDA"),
    )
    selected = append(journal, first)
    other = append(journal, second, key="other")
    wrong_tag = append(journal, first, tag="ordinary_note", key="ordinary")
    request = body(subject_id=first, instrument_id="equity:US:NVDA", valuation_journal_id=selected)
    assert [item["journal_id"] for item in service.context(EVENT_ID, 2)["valuation_versions"]] == [
        selected
    ]
    for invalid in (other, wrong_tag):
        with pytest.raises(InputValidationError):
            service.save(EVENT_ID, request.model_copy(update={"valuation_journal_id": invalid}))
    receipt = service.save(EVENT_ID, request)
    assert receipt["valuation"]["journal_id"] == selected
    clock.advance(30)
    future = append(journal, first, key="future")
    with pytest.raises(InputValidationError):
        service.save(
            EVENT_ID,
            request.model_copy(update={"valuation_journal_id": future, "idempotency_key": "new"}),
        )
    with factory() as uow:
        assert uow.journal.get(selected).topic_tags == ("valuation_v1",)
    assert service.receipt(EVENT_ID, request) == receipt


def test_generic_journal_cannot_forge_reserved_impact_or_chart_versions(harness):
    _, _, journal, _, _, subjects = harness
    for tag in ("catalyst_impact_v1", "chart_drawings_v1", "valuation_v1"):
        result = append(journal, subjects[0], tag=tag, key=tag, generic=True)
        assert not result.ok


@pytest.mark.asyncio
async def test_api_is_readonly_until_save_closed_and_safe(harness):
    service, _, _, _, _, _ = harness
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(catalyst_impact_reviews=service))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(f"/api/agenda/{EVENT_ID}/impact?version=2")
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        request = body().model_dump(mode="json")
        receipt_path = f"/api/agenda/{EVENT_ID}/impact/receipt"
        assert (await client.post(receipt_path, json=request)).json()["data"] is None
        rejected = await client.post(
            f"/api/agenda/{EVENT_ID}/impact", json={**request, "outcome_note": "forged"}
        )
        assert rejected.status_code == 422
        not_saved = await client.post(
            f"/api/agenda/{EVENT_ID}/impact", json={**request, "event_version": 99}
        )
        assert not_saved.status_code == 409
        assert not_saved.json()["detail"]["save_state"] == "NOT_SAVED"
        assert (await client.post(receipt_path, json=request)).json()["data"] is None
        saved = await client.post(f"/api/agenda/{EVENT_ID}/impact", json=request)
        assert saved.status_code == 200
        assert (await client.post(receipt_path, json=request)).json() == saved.json()
        conflict = await client.post(
            receipt_path, json={**request, "affected_assumption": "different"}
        )
        assert conflict.status_code == 409
        assert "different content" in conflict.text
        assert 'different"' not in conflict.text


def test_fingerprint_is_bound_to_all_inputs_and_shared_wire_order():
    request = body(affected_assumption="中文 assumptions")
    expected = (
        __import__("hashlib")
        .sha256(
            json.dumps(
                [
                    EVENT_ID,
                    2,
                    None,
                    INSTRUMENT,
                    NOW.isoformat(),
                    None,
                    "中文 assumptions",
                    "",
                    "Next filing",
                    "Save my synthetic review",
                    True,
                    "synthetic-save",
                ],
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode()
        )
        .hexdigest()
    )
    assert _digest(EVENT_ID, request) == expected


def test_legacy_malformed_or_future_valuation_sources_cannot_be_linked(harness):
    service, repository, journal, _, _, subjects = harness
    subject_id = subjects[0]
    repository.list_visible.return_value = (
        event(subject_id=subject_id, instrument_id="equity:US:NVDA"),
    )
    valid = append(journal, subject_id)
    bad_snapshots = []
    for field, value in (
        ("as_of", "2099-01-01T00:00:00Z"),
        ("filed_at", "2099-01-01T00:00:00Z"),
        ("as_of", "2026-10-23T12:00:00"),
        ("source", "unverified"),
        ("eps_diluted", "NaN"),
        ("eps_diluted", 2.5),
        ("currency", "CNY"),
        ("period_end", "2026-10-23"),
        ("degraded", "false"),
    ):
        value_snapshot = deepcopy(valuation_snapshot())
        value_snapshot["source"][field] = value
        bad_snapshots.append(value_snapshot)
    incomplete = deepcopy(valuation_snapshot())
    del incomplete["source"]["request_id"]
    bad_snapshots.append(incomplete)
    wrong_result = deepcopy(valuation_snapshot())
    wrong_result["per_share_value"] = "9999"
    bad_snapshots.append(wrong_result)
    for index, snapshot in enumerate(bad_snapshots):
        # Dedicated internal fixture write represents a malformed historical archive;
        # generic public Journal append cannot create this reserved version tag.
        invalid = append(journal, subject_id, key=f"invalid-{index}", snapshot=snapshot)
        with pytest.raises(InputValidationError):
            service.save(
                EVENT_ID,
                body(
                    subject_id=subject_id,
                    instrument_id="equity:US:NVDA",
                    valuation_journal_id=invalid,
                    idempotency_key=f"review-{index}",
                ),
            )
    context = service.context(EVENT_ID, 2)
    assert [item["journal_id"] for item in context["valuation_versions"]] == [valid]
    assert context["unavailable_valuation_count"] == len(bad_snapshots)
