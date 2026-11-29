"""Bounded exact-source selectors never accept expressions or partial bindings."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from application.dto.research_links import (
    EvidenceImpactCandidatePayload,
    ResearchSourceLocatorPayload,
)
from application.dto.research_locations import ListSourceLocationsInput, ReadSourceLocationInput
from domain.common.errors import DataContractError
from domain.research.source_locator import ResearchSourceLocator

NOW = datetime(2026, 10, 23, tzinfo=UTC)
SOURCE = {"kind": "EVIDENCE", "source_id": "evidence_00000000-0000-7000-8000-000000000001"}
LOCATOR = {"kind": "EVIDENCE_FIELD", "path": ["metrics", 0, "value"], "fingerprint": "a" * 64}


def payload(**changes):
    return {
        "action": "create",
        "thesis_revision_id": "rev_synthetic",
        "assumption_id": "assumption_synthetic",
        "source": SOURCE,
        "source_locator": LOCATOR,
        "source_reviewed_as_of": NOW.isoformat(),
        "rationale": "Synthetic explicit field review",
        **changes,
    }


def test_exact_path_preserves_index_vs_key_and_excludes_other_selector_fields():
    value = ResearchSourceLocatorPayload.model_validate(LOCATOR).to_domain()
    assert value.path == ("metrics", 0, "value")
    string_key = ResearchSourceLocatorPayload.model_validate({**LOCATOR, "path": ["0"]})
    assert string_key.to_domain().path == ("0",)
    assert value.source_kind == "EVIDENCE"
    assert ResearchSourceLocatorPayload.model_validate(value).to_domain() == value
    with pytest.raises(DataContractError):
        replace(value, field="observed_value")


@pytest.mark.parametrize(
    "change",
    [
        {"path": []},
        {"path": [True]},
        {"path": [-1]},
        {"path": [{}]},
        {"path": ["a"] * 13},
        {"path": ["a" * 129]},
        {"path": [""]},
        {"fingerprint": "A" * 64},
        {"fingerprint": "a" * 63},
        {"expression": "eval(private_data)"},
        {"text_offset": 0},
        {"block_ordinal": 0},
    ],
)
def test_invalid_or_display_relative_selectors_are_closed(change):
    with pytest.raises(ValidationError):
        ResearchSourceLocatorPayload.model_validate({**LOCATOR, **change})


def test_kind_specific_targets_do_not_expand_to_arbitrary_monitor_diagnostics():
    assert (
        ResearchSourceLocator("OBSERVATION_BLOCK", "a" * 64, block_ordinal=2).source_kind
        == "OBSERVATION"
    )
    assert ResearchSourceLocator("EVIDENCE_TEXT", "b" * 64).source_kind == "EVIDENCE"
    assert (
        ResearchSourceLocator("MONITOR_FIELD", "c" * 64, field="observed_value").source_kind
        == "MONITOR"
    )
    with pytest.raises(DataContractError):
        ResearchSourceLocator("MONITOR_FIELD", "a" * 64, field="provider_payload")
    with pytest.raises(DataContractError):
        ResearchSourceLocator("OBSERVATION_BLOCK", "a" * 64, block_ordinal=True)


def test_candidate_location_is_paired_scoped_and_cannot_be_replaced_during_retraction():
    value = EvidenceImpactCandidatePayload.model_validate(payload())
    assert value.source_reviewed_as_of == NOW
    for changes in (
        {"source_reviewed_as_of": None},
        {"source_locator": None},
        {"source_reviewed_as_of": "2026-10-23T00:00:00"},
        {"source_reviewed_as_of": 1792713600},
        {"source_locator": {"kind": "MONITOR_FIELD", "field": "state", "fingerprint": "b" * 64}},
        {"action": "retract", "impact_id": "impact_synthetic", "expected_version": 1},
    ):
        with pytest.raises(ValidationError):
            EvidenceImpactCandidatePayload.model_validate(payload(**changes))
    legacy = payload(source_locator=None, source_reviewed_as_of=None)
    assert EvidenceImpactCandidatePayload.model_validate(legacy).source_locator is None


def test_explicit_read_authority_is_true_boolean_and_contains_no_url_content():
    base = {"source": SOURCE, "as_of": NOW.isoformat(), "include_content": True}
    assert ListSourceLocationsInput.model_validate(base).limit == 20
    assert (
        ReadSourceLocationInput.model_validate({**base, "source_locator": LOCATOR}).text_offset == 0
    )
    for authority in (False, 1, "true", None):
        with pytest.raises(ValidationError):
            ListSourceLocationsInput.model_validate({**base, "include_content": authority})


def test_replay_retains_original_location_and_cutoff_without_fetching_its_content():
    from test_decision_replay import CUTOFF, _impact

    from application.services.decision_replay_service import DecisionReplayService

    locator = ResearchSourceLocator("EVIDENCE_FIELD", "d" * 64, path=("metric",))
    original = replace(
        _impact(1, state="ACTIVE", confirmed_at=CUTOFF),
        source_locator=locator,
        source_reviewed_as_of=CUTOFF - timedelta(days=1),
    )
    replay = DecisionReplayService._impact_dto(original, None)
    assert replay.source_locator.to_domain() == locator
    assert replay.source_reviewed_as_of == original.source_reviewed_as_of
    assert replay.source_available is False
    with pytest.raises(DataContractError):
        replace(original, source_reviewed_as_of=CUTOFF + timedelta(seconds=1))
    with pytest.raises(DataContractError):
        replace(original, source_locator=None)
