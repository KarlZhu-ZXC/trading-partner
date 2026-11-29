"""Bounded transport for exact Behavior metric samples."""

import hashlib
import json
from datetime import UTC, datetime
from typing import Annotated, Any

from pydantic import Field

from domain.common.errors import DataContractError

BehaviorMetricName = Annotated[str, Field(min_length=1, max_length=128)]
BehaviorEvidenceCursor = Annotated[str, Field(
    max_length=110,
    pattern=r"^be1\.[0-9a-f]{64}\.[0-9]{8}T[0-9]{12}Z\.[1-9][0-9]{0,9}$",
)]
_TIMESTAMP = "%Y%m%dT%H%M%S%fZ"
_EXCLUSION_GROUPS = ("excluded_cycles_by_reason", "excluded_decisions_by_reason")
_SAMPLE_FIELDS = (
    "cycle_ids", "eligible_cycle_ids", "excluded_cycle_ids", "excluded_cycles_by_reason",
    "decision_ids", "eligible_decision_ids", "excluded_decision_ids",
    "excluded_decisions_by_reason", "plan_coverage_evidence", "pre_fill_evidence",
)


def behavior_evidence_cutoff(cursor: str) -> datetime:
    return datetime.strptime(cursor.split(".")[2], _TIMESTAMP).replace(tzinfo=UTC)


def behavior_metric_totals(metric: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in metric.items() if key not in _SAMPLE_FIELDS}


def update_behavior_page(data: dict[str, Any]) -> None:
    stop = data["offset"] + len(data["evidence"])
    stamp = datetime.fromisoformat(data["cohort"]["end"]).astimezone(UTC).strftime(_TIMESTAMP)
    data["next_cursor"] = (
        f"be1.{data['evidence_version']}.{stamp}.{stop}" if stop < data["evidence_count"] else None
    )


def behavior_metric_page(
    summary: dict[str, Any], metric_name: str, cursor: str | None
) -> dict[str, Any]:
    scenarios = summary["scenario_action_distribution"]
    metric = next((item for item in scenarios if item["name"] == metric_name), None)
    if metric is None:
        metric = summary.get(metric_name)
    if not isinstance(metric, dict) or metric.get("name") != metric_name:
        raise DataContractError("Unknown Behavior metric for this cohort")

    evidence: list[dict[str, object]] = []
    decision_ids: set[str] = set()
    for field in _SAMPLE_FIELDS:
        value = metric.get(field)
        if isinstance(value, dict):
            if field in _EXCLUSION_GROUPS:
                for reason, ids in sorted(value.items()):
                    evidence.extend({"field": field, "key": reason, "value": ref} for ref in ids)
            elif field == "plan_coverage_evidence":
                for cycle, plans in sorted(value.items()):
                    evidence.extend(
                        {"field": field, "key": cycle, "value": group}
                        for group in ([[plan] for plan in plans] or [[]])
                    )
            elif field == "pre_fill_evidence":
                for cycle, source in sorted(value.items()):
                    evidence.append({"field": field, "key": cycle,
                                     "value": {**source, "decisions": []}})
                    evidence.extend({"field": "pre_fill_decision", "key": cycle, "value": decision}
                                    for decision in source["decisions"])
        elif value:
            evidence.extend({"field": field, "value": ref} for ref in value)
            if field.endswith("decision_ids"):
                decision_ids.update(value)
    ownership_fields = ["decision_subject_ids"]
    if metric_name == "no_action_review_completion":
        ownership_fields.append("no_action_review_sources")
    for field in ownership_fields:
        refs = summary[field]
        evidence.extend({"field": field, "key": ref, "value": refs[ref]}
                        for ref in sorted(decision_ids & refs.keys()))

    data = {
        "cohort": summary["cohort"],
        "algorithm_version": summary["algorithm_version"],
        "return_basis": summary["return_basis"],
        "execution_effect": summary["execution_effect"],
        "metric": behavior_metric_totals(metric),
        "evidence_count": len(evidence),
    }
    digest = hashlib.sha256(json.dumps([data, evidence], sort_keys=True).encode()).hexdigest()
    offset = 0
    if cursor:
        _, previous, _, number = cursor.split(".")
        offset = int(number)
        if previous != digest or offset >= len(evidence):
            raise DataContractError(
                "The Behavior evidence changed. Read the first metric page again.",
                details={"code": "BEHAVIOR_EVIDENCE_CURSOR_STALE"},
            )
    data.update(evidence_version=digest, offset=offset, evidence=evidence[offset:offset + 20])
    update_behavior_page(data)
    return data
