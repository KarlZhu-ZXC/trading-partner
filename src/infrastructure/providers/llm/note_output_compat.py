"""Lossless representation fixes; application schema/attribution stay authoritative."""

from __future__ import annotations

import json
import re
from dataclasses import replace

from application.ports.agent_model_provider import ModelResponse

_ORDINAL = re.compile(r"^(0|[1-9][0-9]{0,3})$")


def normalize_note_ordinals(
    response: ModelResponse,
) -> tuple[ModelResponse, list[dict[str, object]]]:
    """Unwrap MiniMax XML-array encoding without guessing or assigning citations.

    Preserve original arguments in private evaluation receipts. Unknown shapes,
    extra keys, missing citations, booleans and malformed numbers remain invalid.
    """
    calls = []
    receipts: list[dict[str, object]] = []
    for call in response.tool_calls:
        if call.name != "submit_note_interpretation":
            calls.append(call)
            continue
        try:
            value = json.loads(call.arguments)
        except (ValueError, TypeError):
            calls.append(call)
            continue
        changed = []
        viewpoints = value.get("viewpoints") if isinstance(value, dict) else None
        for index, viewpoint in enumerate(viewpoints if isinstance(viewpoints, list) else []):
            if not isinstance(viewpoint, dict):
                continue
            original = viewpoint.get("source_block_ordinals")
            candidate = original
            if isinstance(candidate, dict) and set(candidate) == {"item"}:
                candidate = candidate["item"]
                # XML collapses single-element arrays; the explicit wrapper
                # still identifies exactly one citation, without guessing.
                if type(candidate) is int or (
                    isinstance(candidate, str) and _ORDINAL.fullmatch(candidate)
                ):
                    candidate = [candidate]
            if not isinstance(candidate, list) or not 1 <= len(candidate) <= 20:
                continue
            if not all(
                type(x) is int or (isinstance(x, str) and _ORDINAL.fullmatch(x)) for x in candidate
            ):
                continue
            converted = [int(x) for x in candidate]
            if converted == original:
                continue
            viewpoint["source_block_ordinals"] = converted
            changed.append(index)
        if changed:
            normalized = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
            receipts.append(
                {
                    "kind": "ordinal_representation",
                    "viewpoint_indexes": changed,
                    "original_arguments": call.arguments,
                    "normalized_arguments": normalized,
                }
            )
            call = replace(call, arguments=normalized)
        calls.append(call)
    return replace(response, tool_calls=tuple(calls)), receipts
