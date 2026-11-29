import json
from datetime import UTC, datetime

import pytest

from application.ports.agent_model_provider import ModelResponse, ModelToolCall
from application.services.external_note_interpretation_service import (
    _validate_attribution,
)
from domain.external_note.attribution import attributed_blocks
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteRevision
from infrastructure.providers.llm.note_output_compat import normalize_note_ordinals


def response(ordinals):
    value = {"viewpoints": [{"source_block_ordinals": ordinals, "summary": "literal text"}]}
    return ModelResponse(
        tool_calls=(
            ModelToolCall(id="c", name="submit_note_interpretation", arguments=json.dumps(value)),
        )
    )


def test_known_xml_array_shape_is_lossless_and_receipted():
    original = response({"item": ["0", "2", "1"]})
    normalized, receipts = normalize_note_ordinals(original)
    assert json.loads(normalized.tool_calls[0].arguments)["viewpoints"] == [
        {"source_block_ordinals": [0, 2, 1], "summary": "literal text"}
    ]
    assert receipts[0]["original_arguments"] == original.tool_calls[0].arguments
    assert receipts[0]["normalized_arguments"] == normalized.tool_calls[0].arguments
    assert normalize_note_ordinals(normalized)[1] == []


@pytest.mark.parametrize(
    "bad",
    [
        {"item": ["0"], "extra": 1},
        {"item": True},
        {"item": "0,1"},
        [],
        [True],
        ["-1"],
        ["0.0"],
        ["00"],
        None,
    ],
)
def test_unknown_or_ambiguous_citation_shapes_are_not_guessed(bad):
    original = response(bad)
    normalized, receipts = normalize_note_ordinals(original)
    assert normalized == original
    assert receipts == []


@pytest.mark.parametrize("item", ["0", 2])
def test_explicit_single_item_wrapper_keeps_exact_citation(item):
    normalized, receipts = normalize_note_ordinals(response({"item": item}))
    indexes = json.loads(normalized.tool_calls[0].arguments)["viewpoints"][0][
        "source_block_ordinals"
    ]
    assert indexes == [int(item)]
    assert receipts


def test_conversion_does_not_bypass_attribution_checks():
    blocks = attributed_blocks("09/01\nowner\n\n@Analyst: external")
    revision = ExternalNoteRevision(
        note_revision_id="r",
        note_id="n",
        version=1,
        content_sha256="h" * 64,
        source_revision_key="k",
        title="fixture",
        summary="",
        full_body="fixture",
        coverage=NoteCoverage.FULL,
        source_timestamp=datetime.now(UTC),
        observed_at=datetime.now(UTC),
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=blocks,
    )
    from types import SimpleNamespace

    for ordinals, label, code in [
        ({"item": ["99"]}, "USER", "UNKNOWN_BLOCK"),
        ({"item": ["0"]}, "Analyst", "LABEL_CHANGED"),
    ]:
        normalized, _ = normalize_note_ordinals(response(ordinals))
        indexes = json.loads(normalized.tool_calls[0].arguments)["viewpoints"][0][
            "source_block_ordinals"
        ]
        value = SimpleNamespace(
            viewpoints=[
                SimpleNamespace(
                    source_block_ordinals=indexes, speaker_kind="USER", speaker_label=label
                )
            ]
        )
        with pytest.raises(ValueError, match=code):
            _validate_attribution(value, revision)
