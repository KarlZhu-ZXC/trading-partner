"""Focused checks for the synthetic capability inventory audit."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).parents[2]
_MODULE_SPEC = importlib.util.spec_from_file_location(
    "audit_capabilities",
    ROOT / "scripts" / "audit_capabilities.py",
)
assert _MODULE_SPEC is not None and _MODULE_SPEC.loader is not None
audit = importlib.util.module_from_spec(_MODULE_SPEC)
_MODULE_SPEC.loader.exec_module(audit)


def test_audit_uses_only_graph_metadata_and_covers_the_canonical_inventory(monkeypatch) -> None:
    container = audit._synthetic_container()
    monkeypatch.setattr(audit, "_synthetic_container", lambda: container)

    report = audit._build_report(ROOT)

    assert report["inventory"]["capability_count"] == 24
    assert report["inventory"]["operation_count"] == 110
    assert report["surface"]["entrypoint_count"] == 9
    operation_keys = {
        (item["capability"], item["operation"]) for item in report["inventory"]["operations"]
    }
    assert len(operation_keys) == 110
    assert all(item["status"] == "NOT_OBSERVED" for item in report["inventory"]["operations"])
    assert all(item["calls_by_outcome"] == {} for item in report["inventory"]["operations"])
    for item in report["inventory"]["operations"]:
        evidence = item["source_evidence"]
        assert "static_call_references" not in evidence
        for reference in evidence["static_literal_references"]:
            assert reference["kind"] == "static_literal"
            assert reference["context"] in {
                "registration",
                "catalogue",
                "other_static_literal",
            }
    assert container.services.mock_calls == []
    assert container.context.mock_calls == []


def test_static_references_find_exact_literals_and_skip_comments_and_generated_files(
    tmp_path: Path,
) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "console" / "app" / "lib" / "generated").mkdir(parents=True)
    (tmp_path / "src" / "consumer.py").write_text(
        """
# registry.invoke(\"market_data_get\", {\"operation\": \"quote\"})
registry.invoke(\"market_data_get\", {\"operation\": \"quote\"})
technical_render_chart(instrument_id=\"equity:US:SPY\")
""",
        encoding="utf-8",
    )
    (tmp_path / "console" / "app" / "consumer.tsx").write_text(
        """
// invoke(\"market_data_get\", { operation: \"quote\" })
invoke(\"market_data_get\", { request: { operation: \"quote\" } });
""",
        encoding="utf-8",
    )
    (tmp_path / "console" / "app" / "lib" / "generated" / "contracts.ts").write_text(
        'invoke("market_data_get", { operation: "quote" });\n',
        encoding="utf-8",
    )

    refs = audit._scan_static_references(
        tmp_path,
        {
            audit.OperationKey("market_data_get", "quote"),
            audit.OperationKey("technical_render_chart", None),
        },
    )

    market_paths = {item["path"] for item in refs[audit.OperationKey("market_data_get", "quote")]}
    assert market_paths == {"src/consumer.py", "console/app/consumer.tsx"}
    chart_refs = refs[audit.OperationKey("technical_render_chart", None)]
    assert chart_refs == (
        {
            "path": "src/consumer.py",
            "line": 4,
            "kind": "static_literal",
            "context": "other_static_literal",
        },
    )


def test_usage_is_aggregate_only_and_unknown_or_malicious_rows_are_dropped(
    tmp_path: Path,
) -> None:
    usage_path = tmp_path / "usage.json"
    usage_path.write_text(
        json.dumps(
            {
                "initialized": True,
                "rows": [
                    {
                        "source": "CONSOLE",
                        "capability": "market_data_get",
                        "operation": "quote",
                        "outcome": "OK",
                        "calls": 2,
                        "total_elapsed_ms": 10,
                        "max_elapsed_ms": 7,
                        "payload": "private payload must never be copied",
                    },
                    {
                        "source": "MCP",
                        "capability": "technical_render_chart",
                        "operation": "__direct__",
                        "outcome": "OK",
                        "calls": 1,
                        "total_elapsed_ms": 3,
                        "max_elapsed_ms": 3,
                    },
                    {
                        "day": "2999-12-31",
                        "source": "CONSOLE",
                        "capability": "market_data_get",
                        "operation": "quote",
                        "outcome": "OK",
                        "calls": 1,
                        "total_elapsed_ms": 1,
                        "max_elapsed_ms": 1,
                    },
                    {
                        "source": "CONSOLE",
                        "capability": "evil_capability",
                        "operation": "steal",
                        "outcome": "OK",
                        "calls": 999,
                        "total_elapsed_ms": 999,
                        "max_elapsed_ms": 999,
                        "payload": "malicious unknown row",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    result = audit._read_usage(
        usage_path,
        {
            audit.OperationKey("market_data_get", "quote"),
            audit.OperationKey("technical_render_chart", None),
        },
    )
    serialized = json.dumps(result)

    assert result["initialized"] is True
    assert result["rows"] == [
        {
            "source": "CONSOLE",
            "capability": "market_data_get",
            "operation": "quote",
            "outcome": "OK",
            "calls": 2,
            "total_elapsed_ms": 10,
            "max_elapsed_ms": 7,
        },
        {
            "source": "MCP",
            "capability": "technical_render_chart",
            "operation": None,
            "outcome": "OK",
            "calls": 1,
            "total_elapsed_ms": 3,
            "max_elapsed_ms": 3,
        },
    ]
    assert result["ignored_rows"] == 2
    assert "private payload" not in serialized
    assert "malicious unknown row" not in serialized
    assert "evil_capability" not in serialized


def test_report_byte_totals_are_self_consistent() -> None:
    report = audit._build_report(ROOT)
    surface = report["surface"]
    discovery = report["discovery"]

    assert surface["wire_bytes_sum"] == sum(item["wire_bytes"] for item in surface["entrypoints"])
    assert surface["wire_bytes"] >= surface["wire_bytes_sum"]
    assert surface["input_schema_bytes"] == sum(
        item["input_schema_bytes"] for item in surface["entrypoints"]
    )
    assert surface["entrypoint_count"] == len(surface["entrypoints"])
    assert discovery["full"]["count"] == report["inventory"]["capability_count"]
    assert set(discovery["categories"]) == {
        "research",
        "portfolio",
        "market",
        "monitoring",
        "operations",
    }
    assert sum(item["count"] for item in discovery["categories"].values()) == (
        discovery["full"]["count"]
    )


def test_synthetic_container_does_not_accidentally_use_a_real_runtime() -> None:
    container = audit._synthetic_container()
    assert isinstance(container, MagicMock)
    assert container.settings.mcp_server_name == "synthetic-capability-audit"
    assert container.context.clock.now.return_value == audit.SYNTHETIC_NOW


def test_usage_window_comes_from_valid_observed_days_not_claimed_coverage(tmp_path: Path) -> None:
    row = {
        "source": "MCP",
        "capability": "market_data_get",
        "operation": "quote",
        "outcome": "OK",
        "calls": 1,
        "total_elapsed_ms": 2,
        "max_elapsed_ms": 2,
    }
    path = tmp_path / "usage.json"
    path.write_text(
        json.dumps(
            {
                "initialized": True,
                "observed_from": "1900-01-01",
                "completeness": "complete",
                "rows": [
                    {**row, "day": "2026-01-01"},
                    {**row, "day": "2026-01-02", "source": "CONSOLE"},
                    {**row, "day": "2026-01-03"},
                    {**row, "day": "2026-01-19"},
                    row,
                    {**row, "day": "1900-01-01", "calls": 0},
                    {**row, "day": "2026-01-32"},
                    {**row, "day": "2999-01-01"},
                ],
            }
        )
    )
    result = audit._read_usage(path, {audit.OperationKey("market_data_get", "quote")})
    assert result["window"] == {
        "observed_from": "2026-01-01",
        "observed_to": "2026-01-19",
        "observed_day_count": 4,
        "longest_consecutive_observed_days": 3,
        "calendar_span_days": 19,
        "dated_row_count": 4,
        "undated_row_count": 1,
        "sources": ["CONSOLE", "MCP"],
        "basis": "accepted_dated_aggregate_rows",
        "completeness": "best_effort",
    }
    assert result["ignored_rows"] == 3
    assert result["windows_by_source"]["MCP"]["longest_consecutive_observed_days"] == 1
    assert result["windows_by_source"]["CONSOLE"]["observed_day_count"] == 1
    assert result["windows_by_source"]["INTERNAL"]["observed_from"] is None
    assert [item["day"] for item in result["rows"] if "day" in item] == [
        "2026-01-01",
        "2026-01-02",
        "2026-01-03",
        "2026-01-19",
    ]


def test_undated_usage_and_zero_calls_cannot_establish_a_retirement_window(tmp_path: Path) -> None:
    row = {
        "source": "MCP",
        "capability": "market_data_get",
        "operation": "quote",
        "outcome": "OK",
        "calls": 1,
        "total_elapsed_ms": 2,
        "max_elapsed_ms": 2,
    }
    path = tmp_path / "usage.json"
    path.write_text(json.dumps([row, {**row, "calls": 0, "day": "2026-01-01"}]))
    result = audit._read_usage(path, {audit.OperationKey("market_data_get", "quote")})
    assert result["window"]["calendar_span_days"] is None
    assert result["window"]["undated_row_count"] == 1
    assert result["window"]["observed_day_count"] == 0
    assert result["ignored_rows"] == 1
    path.write_text(json.dumps([{**row, "calls": 0}]))
    result = audit._read_usage(path, {audit.OperationKey("market_data_get", "quote")})
    assert result["rows"] == []


def test_failed_invocations_remain_observed_with_separate_outcomes(tmp_path: Path) -> None:
    row = {
        "source": "MCP", "capability": "view_get", "operation": "current",
        "outcome": "TOOL_FAILURE", "calls": 2, "total_elapsed_ms": 4, "max_elapsed_ms": 2,
    }
    path = tmp_path / "usage.json"
    path.write_text(json.dumps([
        {**row, "day": "2026-01-01"},
        {**row, "day": "2026-01-02", "calls": 3},
        {**row, "day": "2026-01-01", "source": "CONSOLE", "outcome": "OK", "calls": 1},
    ]))
    report = audit._build_report(ROOT, path)
    operation = next(item for item in report["inventory"]["operations"]
                     if (item["capability"], item["operation"]) == ("view_get", "current"))
    assert operation["status"] == "OBSERVED"
    assert operation["calls_by_outcome"] == {"TOOL_FAILURE": 5, "OK": 1}
    assert operation["calls_by_source_and_outcome"] == {
        "MCP": {"TOOL_FAILURE": 5},
        "CONSOLE": {"OK": 1},
    }
    windows = operation["observation_windows_by_source"]
    assert windows["MCP"]["invocations"]["longest_consecutive_observed_days"] == 2
    assert windows["MCP"]["normal_returns"]["observed_day_count"] == 0
    assert windows["CONSOLE"]["normal_returns"]["observed_to"] == "2026-01-01"
