from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from mcp.server.fastmcp.exceptions import ToolError
from pydantic import ValidationError
from pydantic_core import to_json

from application.dto.attention import AttentionQueryInput
from application.dto.behavior import BehaviorSummaryDTO
from domain.behavior.calculator import BehaviorSummaryCalculator
from interfaces.mcp.server import create_capability_registry, create_mcp_server
from interfaces.mcp.validation import closed_variant_invalid_details, tool_input_invalid_envelope
from interfaces.shared.result_compaction import (
    CANONICAL_RESULT_MAX_BYTES,
    MCP_TEXT_CONTENT_MAX_BYTES,
    compact_mcp_result,
    encode_result,
)
from mcp_helpers import routed_mcp_server


def _container() -> MagicMock:
    container = MagicMock()
    container.settings = SimpleNamespace(mcp_server_name="Trading Partner Test")
    container.services = MagicMock()
    return container


def _huge_envelope() -> dict[str, object]:
    return {
        "ok": True,
        "request_id": "req_huge",
        "as_of": "2026-08-17T12:00:00+00:00",
        "fetched_at": "2026-08-17T12:00:01+00:00",
        "freshness": "fresh",
        "degraded": True,
        "sources": [{"name": "durable_store", "role": "PRIMARY"}],
        "warnings": [{"code": "STALE_DATA", "message": "do not leak this warning text"}],
        "errors": [],
        "data": {
            "items": [
                {"monitor_id": f"monitor_{index}", "status": "ACTIVE", "blob": "x" * 2_000}
                for index in range(40)
            ]
        },
    }


@pytest.mark.asyncio
async def test_registry_invoke_compacts_large_envelope_and_keeps_codes() -> None:
    container = _container()
    huge = _huge_envelope()
    container.services.monitoring.dashboard.return_value.model_dump.return_value = huge
    registry = create_capability_registry(container)
    result = await registry.invoke(
        "monitor_read",
        {"request": {"operation": "dashboard"}},
    )
    encoded = encode_result(result)
    assert len(encoded) <= CANONICAL_RESULT_MAX_BYTES
    assert result["_truncated"] is True
    assert result["ok"] is True
    assert result["degraded"] is True
    assert result["compaction"] == "monitor_read_dashboard_v1"
    assert any(
        item.get("code") == "STALE_DATA"
        for item in result["warnings"]
        if isinstance(item, dict)
    )
    assert "do not leak this warning text" not in encoded.decode()


@pytest.mark.asyncio
async def test_fastmcp_call_tool_uses_the_same_compactor() -> None:
    container = _container()
    huge = _huge_envelope()
    container.services.monitoring.dashboard.return_value.model_dump.return_value = huge
    server = routed_mcp_server(container)
    result = await server._tool_manager.call_tool(
        "monitor_read",
        {"request": {"operation": "dashboard"}},
    )
    payload = result
    if hasattr(result, "content"):
        payload = json.loads(result.content[0].text)
    elif isinstance(result, list) and result and hasattr(result[0], "text"):
        payload = json.loads(result[0].text)
    encoded = encode_result(payload)
    assert len(encoded) <= MCP_TEXT_CONTENT_MAX_BYTES
    assert payload["_truncated"] is True
    assert payload["ok"] is True
    assert payload["compaction"] == "monitor_read_dashboard_v1"


@pytest.mark.asyncio
async def test_behavior_totals_and_exact_samples_survive_the_mcp_budget() -> None:
    end = datetime(2026, 8, 17, 12, tzinfo=UTC)
    dto = BehaviorSummaryDTO.from_domain(BehaviorSummaryCalculator().calculate((), (), end=end))
    data = dto.model_dump(mode="json")
    eligible = [f"cycle_{index:06d}" for index in range(140)]
    excluded = [f"cycle_excluded_{index:03d}" for index in range(32)]
    data["win_rate"].update(
        numerator=70, denominator=140, value="0.5", excluded_count=32,
        cycle_ids=eligible[:70], eligible_cycle_ids=eligible, excluded_cycle_ids=excluded,
        exclusion_reasons=["CYCLE_COST_BASIS_REBASED"],
        excluded_cycles_by_reason={"CYCLE_COST_BASIS_REBASED": excluded},
    )
    envelope = {**_huge_envelope(), "data": data}
    container = _container()
    container.context = SimpleNamespace(
        id_generator=SimpleNamespace(new=lambda _: "req_test"),
        clock=SimpleNamespace(now=lambda: end),
        secret_redactor=SimpleNamespace(
            redact_text=lambda text: text, redact_mapping=lambda mapping: mapping,
        ),
    )
    coordinator = container.services.account_transactions
    coordinator.get_behavior_summary.return_value.model_dump.return_value = envelope
    registry = create_capability_registry(container)
    request = {"operation": "behavior_summary"}
    totals = await registry.invoke("portfolio_get", {"request": request})
    assert totals["data"]["metric_evidence_paged"] is True
    assert totals["data"]["win_rate"]["denominator"] == 140
    assert totals["data"]["win_rate"]["exclusion_reasons"] == ["CYCLE_COST_BASIS_REBASED"]
    assert len(encode_result(totals)) <= CANONICAL_RESULT_MAX_BYTES
    server = create_mcp_server(container)
    content = await server.call_tool("capability_read", {
        "tool": "portfolio_get", "arguments": {"request": request},
    })
    assert json.loads(content[0].text)["data"]["win_rate"] == totals["data"]["win_rate"]
    assert len(content[0].text.encode()) <= MCP_TEXT_CONTENT_MAX_BYTES

    request["metric"] = "win_rate"
    page = await registry.invoke("portfolio_get", {"request": request})
    first_cursor = page["data"]["next_cursor"]
    rows = []
    while True:
        assert page["ok"], page.get("errors")
        facts = page["data"]
        assert len(to_json(page, indent=2)) <= MCP_TEXT_CONTENT_MAX_BYTES
        assert facts["offset"] == len(rows)
        assert facts["metric"]["value"] == "0.5"
        rows += facts["evidence"]
        if not facts["next_cursor"]:
            assert len(rows) == facts["evidence_count"]
            break
        page = await registry.invoke(
            "portfolio_get", {"request": {**request, "cursor": facts["next_cursor"]}},
        )
    assert coordinator.get_behavior_summary.call_args.args[0].end == end
    assert [row["value"] for row in rows if row["field"] == "eligible_cycle_ids"] == eligible
    assert [row["value"] for row in rows if row["field"] == "excluded_cycles_by_reason"] == excluded

    data["win_rate"]["eligible_cycle_ids"][0] = "cycle_replaced"
    stale = await registry.invoke(
        "portfolio_get", {"request": {**request, "cursor": first_cursor}},
    )
    assert stale["errors"][0]["details"]["code"] == "BEHAVIOR_EVIDENCE_CURSOR_STALE"


@pytest.mark.asyncio
async def test_behavior_pages_individual_sources_with_a_non_utc_cutoff() -> None:
    end = datetime(2026, 8, 17, 12, tzinfo=timezone(timedelta(hours=8)))
    data = BehaviorSummaryDTO.from_domain(
        BehaviorSummaryCalculator().calculate((), (), end=end),
    ).model_dump(mode="json")
    subjects = [f"subject_{i:04d}" for i in range(100)]
    decisions = [{
        "decision_id": f"decision_{i:04d}", "subject_id": subjects[i % len(subjects)],
        "decided_at": "2026-07-01T00:00:00Z", "recorded_at": "2026-07-01T00:00:01Z",
        "contributes": True,
    } for i in range(149)]
    source = {"opening_fill_at": "2026-07-01T00:00:05Z", "decisions": decisions, "review_flags": []}
    data["pre_fill_decision_coverage"]["pre_fill_evidence"] = {"cycle_1": source}
    plans = [{"plan_id": "plan_1", "plan_version": i} for i in range(1, 23)]
    data["plan_coverage"]["plan_coverage_evidence"] = {"cycle_1": plans, "cycle_2": []}
    container = _container()
    container.context = SimpleNamespace(
        id_generator=SimpleNamespace(new=lambda _: "req_test"),
        clock=SimpleNamespace(now=lambda: end),
        secret_redactor=SimpleNamespace(
            redact_text=lambda text: text, redact_mapping=lambda mapping: mapping,
        ),
    )

    def summary(request):
        cohort = {**data["cohort"], "end": request.end.isoformat(),
                  "subject_ids": list(request.subject_ids)}
        return SimpleNamespace(model_dump=lambda **_: _huge_envelope() | {
            "data": {**data, "cohort": cohort},
        })

    container.services.account_transactions.get_behavior_summary.side_effect = summary
    registry = create_capability_registry(container)
    request = {"operation": "behavior_summary", "metric": "pre_fill_decision_coverage",
               "end": end.isoformat(), "subject_ids": subjects}
    rows = []
    while True:
        page = await registry.invoke("portfolio_get", {"request": request})
        assert page["ok"], page.get("errors")
        assert len(to_json(page, indent=2)) <= MCP_TEXT_CONTENT_MAX_BYTES
        facts = page["data"]
        assert facts["offset"] == len(rows)
        assert facts["cohort"]["subject_ids"] == subjects
        rows += facts["evidence"]
        if not facts["next_cursor"]:
            break
        request.pop("end", None)
        request["cursor"] = facts["next_cursor"]
    assert rows[0] == {"field": "pre_fill_evidence", "key": "cycle_1",
                       "value": {**source, "decisions": []}}
    expected = [{**item, "case_id": item["subject_id"]} for item in decisions]
    for item in expected:
        item.pop("subject_id")
    assert [row["value"] for row in rows if row["field"] == "pre_fill_decision"] == expected

    request.update(metric="plan_coverage", end=end.isoformat())
    request.pop("cursor")
    verified_plans = {"cycle_1": [], "cycle_2": []}
    while True:
        result = await registry.invoke("portfolio_get", {"request": request})
        assert result["ok"]
        page = result["data"]
        for row in page["evidence"]:
            verified_plans[row["key"]].extend(row["value"])
        if not page["next_cursor"]:
            break
        request["cursor"] = page["next_cursor"]
    assert verified_plans == {"cycle_1": plans, "cycle_2": []}


def test_compact_mcp_result_leaves_image_blocks_untouched() -> None:
    envelope = {
        "ok": True,
        "request_id": "req_chart",
        "as_of": "2026-08-17T12:00:00+00:00",
        "fetched_at": "2026-08-17T12:00:00+00:00",
        "freshness": "fresh",
        "degraded": False,
        "data": {"note": "x" * 20_000},
    }
    image = {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"}
    result = compact_mcp_result(
        [
            {"type": "text", "text": json.dumps(envelope)},
            image,
        ],
        capability="technical_render_chart",
        arguments={},
    )
    assert result[1] == image
    text = result[0]["text"]
    parsed = json.loads(text)
    assert parsed["ok"] is True
    assert len(text.encode()) <= MCP_TEXT_CONTENT_MAX_BYTES


def test_compact_mcp_result_enforces_one_aggregate_text_budget() -> None:
    first = json.dumps(_huge_envelope())
    second = json.dumps({**_huge_envelope(), "request_id": "req_second"})
    result = compact_mcp_result(
        [
            {"type": "text", "text": first},
            {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"},
            {"type": "text", "text": second},
        ],
        capability="monitor_read",
        arguments={"request": {"operation": "dashboard"}},
    )
    text_blocks = [item["text"] for item in result if item.get("type") == "text"]
    assert sum(len(item.encode()) for item in text_blocks) <= MCP_TEXT_CONTENT_MAX_BYTES
    assert all(json.loads(item)["_truncated"] is True for item in text_blocks)
    assert result[1]["type"] == "image"


@pytest.mark.asyncio
async def test_closed_variant_invalid_does_not_call_application() -> None:
    container = _container()
    registry = create_capability_registry(container)
    result = await registry.invoke(
        "research_workflow_run",
        {"request": {"operation": "deep_dive"}},
        confirmation="research_workflow_run",
    )
    assert result["ok"] is False
    error = result["errors"][0]
    assert error["code"] == "TOOL_INPUT_INVALID"
    assert error["details"]["tool"] == "research_workflow_run"
    assert error["details"]["operation"] == "deep_dive"
    assert "idempotency_key" in error["details"]["missing_fields"]
    assert "traceback" not in json.dumps(result).lower()
    assert "/Users/" not in json.dumps(result)
    container.services.workflows.run_deep_dive.assert_not_called()


@pytest.mark.asyncio
async def test_transport_missing_request_stays_mcp_error_and_is_redacted() -> None:
    container = _container()
    server = routed_mcp_server(container)
    with pytest.raises(ToolError) as exc:
        await server._tool_manager.call_tool("research_get", {})
    message = str(exc.value)
    assert "Traceback" not in message
    assert "/Users/" not in message
    assert "Exception" not in message


def test_validation_details_do_not_echo_payload_or_exception_text() -> None:
    with pytest.raises(ValidationError) as exc:
        AttentionQueryInput.model_validate({"limit": 0, "secret": "sk-live"})
    details = closed_variant_invalid_details(exc.value)
    serialized = json.dumps(details)
    assert "sk-live" not in serialized
    envelope = tool_input_invalid_envelope(
        tool="research_get",
        operation="attention",
        error=exc.value,
    )
    dumped = json.dumps(envelope)
    assert envelope["errors"][0]["code"] == "TOOL_INPUT_INVALID"
    assert "sk-live" not in dumped
    assert "traceback" not in dumped.lower()
