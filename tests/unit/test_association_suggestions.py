"""Exact selected material, private ownership, expiry and import remain read-only."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from application.dto.association_suggestions import (
    AssociationContext,
    AssociationSuggestionEnvelope,
    PrepareAssociationInput,
)
from application.ports.research_links import ResearchSourceLocation
from application.services.association_suggestion_service import AssociationSuggestionService
from application.services.research_links_query_service import ResearchLinksQueryService
from conftest import FixedClock
from domain.common.errors import DataContractError
from domain.research.evidence_impact import ResearchSourceRef, ResearchSourceSnapshot
from domain.research.source_locator import ResearchSourceLocator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.research_links_api import router

NOW = datetime(2026, 10, 23, tzinfo=UTC)
SUBJECT = "case_00000000-0000-7000-8000-000000000001"
OWNER = "local-console"
SOURCE = ResearchSourceRef("EVIDENCE", "evidence_00000000-0000-7000-8000-000000000001")
LOCATOR = ResearchSourceLocator("EVIDENCE_FIELD", "a" * 64, path=("metrics", 0, "value"))


def setup():
    uow = MagicMock()
    uow.__enter__.return_value = uow
    uow.subjects.get.return_value = NS(subject_id=SUBJECT, status="active")
    uow.research_sources.get.return_value = ResearchSourceSnapshot(
        SOURCE,
        "Synthetic filing",
        NOW - timedelta(days=1),
        NOW,
        "EXTERNAL_FACT",
    )
    uow.research_sources.read_location.return_value = ResearchSourceLocation(
        LOCATOR,
        "Stored metric",
        "0",
        "Quoted analyst",
        "user",
        ("SYNTHETIC_WARNING",),
    )
    uow.evidence_impacts.get_active_for_pair.return_value = None
    revision = NS(
        revision_id="rev_synthetic",
        thesis_id="thesis_synthetic",
        subject_id=SUBJECT,
        revision_no=1,
        confirmed_at=NOW,
    )
    thesis = NS(
        thesis_id="thesis_synthetic",
        subject_id=SUBJECT,
        status="active",
        latest_revision_id=revision.revision_id,
        current_revision_no=1,
    )
    assumptions = [
        NS(
            assumption_id=f"assumption_{index}",
            thesis_id=thesis.thesis_id,
            subject_id=SUBJECT,
            revision_no=1,
            confirmed_at=NOW,
            status="accepted",
            retired_at=None,
            statement=f"Synthetic assumption {index}",
            basis="Dated report",
            confirmed_by="user",
            falsifiability="Contrary reported value",
        )
        for index in (1, 2, 3)
    ]
    uow.revisions.get.return_value = revision
    uow.theses.get.return_value = thesis
    uow.assumptions.list_by_revision.return_value = assumptions
    clock = FixedClock(NOW)
    redactor = DefaultSecretRedactor()
    reader = ResearchLinksQueryService(lambda: uow, clock, redactor=redactor)
    service = AssociationSuggestionService(
        lambda: uow, clock, source_reader=reader, redactor=redactor
    )
    request = PrepareAssociationInput.model_validate(
        {
            "source": {"kind": SOURCE.kind, "source_id": SOURCE.source_id},
            "source_locator": {
                "kind": LOCATOR.kind,
                "path": list(LOCATOR.path),
                "fingerprint": LOCATOR.fingerprint,
            },
            "source_reviewed_as_of": NOW.isoformat(),
            "include_content": True,
            "targets": [
                {
                    "thesis_revision_id": revision.revision_id,
                    "assumption_id": assumptions[0].assumption_id,
                }
            ],
        }
    )
    return service, request, uow, clock, assumptions


def prepare(service, request):
    return service.prepare(SUBJECT, OWNER, request)


def resolve(service, prepared, owner=OWNER):
    return service.resolve(prepared["association_context_token"], prepared["prompt"], owner)


def test_exact_preview_preserves_zero_attribution_cutoff_and_read_only_context():
    service, request, uow, _, _ = setup()
    prepared = prepare(service, request)
    context = resolve(service, prepared)
    assert context == AssociationContext.model_validate(prepared["context"])
    assert context.source_reviewed_as_of == NOW
    assert '"text":"0"' in prepared["prompt"]
    assert '"author":"Quoted analyst"' in prepared["prompt"]
    assert "SYNTHETIC_WARNING" in prepared["prompt"]
    assert "Synthetic assumption 1" in prepared["prompt"]
    assert "statement" not in prepared["context"]["targets"][0]
    assert "Quoted analyst" not in str(prepared["context"])
    uow.commit.assert_not_called()
    uow.candidates.add.assert_not_called()
    uow.evidence_impacts.list_by_subject.assert_not_called()
    assert service.draft_for_result(context, 1, OWNER)["action"] == "create"
    uow.evidence_impacts.get_active_for_pair.assert_called_once_with(
        SUBJECT,
        SOURCE,
        "assumption_1",
    )


def test_owner_prompt_expiry_restore_and_capacity_do_not_retarget():
    service, request, _, clock, _ = setup()
    prepared = prepare(service, request)
    context = resolve(service, prepared)
    with pytest.raises(DataContractError):
        resolve(service, prepared, "another-owner")
    with pytest.raises(DataContractError):
        service.resolve(prepared["association_context_token"], prepared["prompt"] + "change", OWNER)
    with pytest.raises(DataContractError):
        service.restore(context, prepared["prompt"], "another-owner")
    clock._instant = NOW + timedelta(minutes=20)
    with pytest.raises(DataContractError):
        resolve(service, prepared)
    restored = service.restore(context, prepared["prompt"], OWNER)
    assert restored["context"] == prepared["context"]
    assert restored["association_context_token"] != prepared["association_context_token"]
    for _ in range(65):
        prepare(service, request)
    assert len(service._prepared) == 64
    with pytest.raises(DataContractError):
        resolve(service, restored)


def test_source_and_target_changes_including_attribution_fail_revalidation():
    service, request, uow, _, assumptions = setup()
    prepared = prepare(service, request)
    context = resolve(service, prepared)
    source = uow.research_sources.read_location.return_value
    uow.research_sources.read_location.return_value = replace(source, author="Different author")
    with pytest.raises(DataContractError):
        resolve(service, prepared)
    with pytest.raises(DataContractError):
        service.draft_for_result(context, 1, OWNER)
    uow.research_sources.read_location.return_value = source
    assumptions[0].basis = "Changed basis"
    with pytest.raises(DataContractError):
        service.restore(context, prepared["prompt"], OWNER)
    assumptions[0].basis = "Dated report"
    uow.theses.get.return_value.latest_revision_id = "rev_new"
    with pytest.raises(DataContractError):
        resolve(service, prepared)


def test_selected_result_can_import_when_another_target_changes_but_not_its_own():
    service, request, uow, _, assumptions = setup()
    request = request.model_copy(
        update={
            "targets": tuple(
                request.targets[0].model_copy(update={"assumption_id": a.assumption_id})
                for a in assumptions
            )
        }
    )
    prepared = prepare(service, request)
    context = resolve(service, prepared)
    assumptions[1].status = "retired"
    with pytest.raises(DataContractError):
        resolve(service, prepared)
    assert service.draft_for_result(context, 1, OWNER)["target"]["is_current"] is True
    with pytest.raises(DataContractError):
        service.draft_for_result(context, 2, OWNER)
    uow.evidence_impacts.get_active_for_pair.return_value = NS(
        subject_id=SUBJECT,
        source=SOURCE,
        assumption_id="assumption_1",
        thesis_id="thesis_synthetic",
        thesis_revision_id="rev_synthetic",
        state="ACTIVE",
        confirmed_at=NOW,
        impact_id="impact_existing",
        version=7,
    )
    draft = service.draft_for_result(context, 1, OWNER)
    assert (draft["action"], draft["impact_id"], draft["expected_version"]) == (
        "revise",
        "impact_existing",
        7,
    )
    uow.evidence_impacts.get_active_for_pair.side_effect = RuntimeError("private lookup failure")
    with pytest.raises(DataContractError, match="could not be determined") as error:
        service.draft_for_result(context, 1, OWNER)
    assert "private lookup" not in str(error.value)


@pytest.mark.parametrize(
    "change",
    [
        {"text": "a" * 6001},
        {"text": ""},
        {"locator": replace(LOCATOR, fingerprint="b" * 64)},
    ],
)
def test_missing_partial_or_changed_source_never_yields_a_prompt(change):
    service, request, uow, _, _ = setup()
    uow.research_sources.read_location.return_value = replace(
        uow.research_sources.read_location.return_value,
        **change,
    )
    with pytest.raises(DataContractError):
        prepare(service, request)
    assert not service._prepared


def test_complete_redacted_material_is_visible_and_targets_are_redacted_too():
    service, request, uow, _, assumptions = setup()
    uow.research_sources.read_location.return_value = replace(
        uow.research_sources.read_location.return_value,
        text="reported value 0; token=synthetic-secret https://synthetic.test/private",
    )
    assumptions[0].basis = "Report; password=synthetic-password"
    result = prepare(service, request)
    assert "synthetic-secret" not in result["prompt"]
    assert "synthetic-password" not in result["prompt"]
    assert "https://synthetic.test/private" not in result["prompt"]
    assert '"content_redacted":true' in result["prompt"]
    assert "***REDACTED***" in result["prompt"]
    assert resolve(service, result)
    assert "_record_fingerprint" not in result["prompt"]
    assumptions[0].basis = "Report; password=changed-synthetic-password"
    with pytest.raises(DataContractError):
        resolve(service, result)


def test_source_summary_missing_read_failure_or_target_future_archived_fail_closed():
    service, request, uow, _, assumptions = setup()
    uow.research_sources.read_location.return_value = None
    with pytest.raises(DataContractError):
        prepare(service, request)
    service, request, uow, _, assumptions = setup()
    assumptions[0].confirmed_at = NOW + timedelta(seconds=1)
    with pytest.raises(DataContractError):
        prepare(service, request)
    assumptions[0].confirmed_at = NOW
    uow.subjects.get.return_value.status = "archived"
    with pytest.raises(DataContractError):
        prepare(service, request)


def test_prepare_body_and_result_envelope_are_closed_and_byte_bounded():
    _, request, _, _, _ = setup()
    wire = request.model_dump(mode="json")
    for changes in (
        {"include_content": 1},
        {"include_content": False},
        {"targets": []},
        {"targets": wire["targets"] * 2},
        {"private_text": "injected"},
        {"source_reviewed_as_of": 123},
        {"source_reviewed_as_of": "2026-10-23"},
    ):
        with pytest.raises(ValidationError):
            PrepareAssociationInput.model_validate({**wire, **changes})
    row = {
        "target_index": 1,
        "stance": "supports",
        "rationale": "Dated comparison",
        "limitations": "One field",
    }
    base = {"schema_version": 1, "suggestions": [row], "explanation": "Review before use"}
    assert AssociationSuggestionEnvelope.model_validate(base)
    assert AssociationSuggestionEnvelope.model_validate({**base, "suggestions": []})
    for changes in (
        {"schema_version": True},
        {"suggestions": [row, row]},
        {"source_id": "injected"},
        {"suggestions": [{**row, "target_index": True}]},
        {"suggestions": [{**row, "target_index": 4}]},
        {"explanation": " "},
        {"suggestions": [{**row, "rationale": " "}]},
    ):
        with pytest.raises(ValidationError):
            AssociationSuggestionEnvelope.model_validate({**base, **changes})
    oversized = [
        {**row, "target_index": i, "rationale": "中" * 1000, "limitations": "文" * 500}
        for i in (1, 2, 3)
    ]
    with pytest.raises(ValidationError):
        AssociationSuggestionEnvelope.model_validate({**base, "suggestions": oversized})


@pytest.mark.asyncio
async def test_prepare_route_owner_no_store_closed_body_and_sanitized_failures():
    service, request, uow, _, _ = setup()
    app = FastAPI()
    app.include_router(router)
    app.state.container = NS(services=NS(association_suggestions=service))
    path = f"/api/research/{SUBJECT}/association-context"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(path, json=request.model_dump(mode="json"))
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["context"]["owner_principal"] == OWNER
        invalid = await client.post(
            path, json={**request.model_dump(mode="json"), "hidden": "text"}
        )
        assert invalid.status_code == 422
        uow.research_sources.get.side_effect = RuntimeError("private content in error")
        failure = await client.post(path, json=request.model_dump(mode="json"))
        assert failure.status_code == 409 and failure.headers["cache-control"] == "no-store"
        assert "private content" not in failure.text


@pytest.mark.asyncio
async def test_prepare_uses_actual_console_session_boundary_without_model_authority():
    from interfaces.console.api import _enforce_console_boundary

    service, request, uow, _, _ = setup()
    app = FastAPI()
    app.middleware("http")(_enforce_console_boundary)
    app.include_router(router)
    app.state.container = NS(services=NS(association_suggestions=service))
    app.state.console_session_token = "synthetic-console-session"
    path = f"/api/research/{SUBJECT}/association-context"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://127.0.0.1:8765",
    ) as client:
        denied = await client.post(path, json=request.model_dump(mode="json"))
        assert denied.status_code == 403
        uow.research_sources.get.assert_not_called()
        allowed = await client.post(
            path,
            json=request.model_dump(mode="json"),
            headers={"X-Trading-Partner-Console-Token": "synthetic-console-session"},
        )
        assert allowed.status_code == 200
        assert "private_content_authorized" not in allowed.json()["data"]["context"]
        uow.commit.assert_not_called()


def test_material_utf8_limit_and_scalar_null_are_not_silent_truncations():
    service, request, uow, _, assumptions = setup()
    original = uow.research_sources.read_location.return_value
    uow.research_sources.read_location.return_value = replace(original, text="null")
    assert '"text":"null"' in prepare(service, request)["prompt"]
    assumptions[0].basis = "中" * 11000
    with pytest.raises(DataContractError, match="exceeds its limit"):
        prepare(service, request)


def test_context_references_and_import_target_index_cannot_be_forged():
    service, request, _, _, _ = setup()
    prepared = prepare(service, request)
    context = resolve(service, prepared)
    for index in (True, 0, 2, "1"):
        with pytest.raises(DataContractError):
            service.draft_for_result(context, index, OWNER)
    with pytest.raises(DataContractError):
        service.draft_for_result(context, 1, "other-owner")
    context_wire = context.model_dump(mode="json")
    for changes in (
        {"schema_version": True},
        {"targets": [context_wire["targets"][0], context_wire["targets"][0]]},
        {"targets": [{**context_wire["targets"][0], "target_index": 2}]},
        {"source_reviewed_as_of": 1234},
        {"private_prose": "injected"},
    ):
        with pytest.raises(ValidationError):
            AssociationContext.model_validate({**context_wire, **changes})
