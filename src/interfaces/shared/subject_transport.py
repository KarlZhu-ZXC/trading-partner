"""The three frozen Research Subject aliases at the MCP and Console boundaries."""

from typing import Any

_TO_MCP = {
    "subject_id": "case_id",
    "subject_type": "case_type",
    "linked_subject_ids": "linked_case_ids",
}
_TO_CONSOLE = {wire: canonical for canonical, wire in _TO_MCP.items()}


def _translate(value: Any, aliases: dict[str, str]) -> Any:
    if isinstance(value, dict):
        return {aliases.get(k, k): _translate(v, aliases) for k, v in value.items()}
    if isinstance(value, list):
        return [_translate(item, aliases) for item in value]
    if isinstance(value, tuple):
        return tuple(_translate(item, aliases) for item in value)
    return value


def legacy_subject_transport(value: Any) -> Any:
    return _translate(value, _TO_MCP)


def canonical_subject_transport(value: Any) -> Any:
    return _translate(value, _TO_CONSOLE)
