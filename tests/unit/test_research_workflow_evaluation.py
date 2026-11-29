"""Focused checks for the synthetic research workflow evaluator."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts/evaluate_research_workflow.py"
_SPEC = importlib.util.spec_from_file_location("research_workflow_evaluation", _SCRIPT)
assert _SPEC is not None and _SPEC.loader is not None
evaluation = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(evaluation)


def test_percentile_and_baseline_compatibility_are_explicit() -> None:
    current = {
        "schema_version": 1,
        "fixture": {"kind": "synthetic"},
        "boundary": {"transport": "test"},
        "environment": {"python_version": "3.13"},
    }
    assert evaluation._compatible_baseline(current, current) == (True, [])
    compatible = dict(current)
    compatible["environment"] = {"python_version": "3.12"}
    assert evaluation._compatible_baseline(current, compatible) == (False, ["environment"])
    assert evaluation._ratio(12, 8) == 1.5
    assert evaluation._ratio(12, 0) is None


def test_quality_report_separates_gaps_from_action_gate_failures(monkeypatch) -> None:
    async def fake_catalog(*, live: bool = False):
        _ = live
        return {
            "passed": False,
            "results": [
                {
                    "id": "agent_watchlist_add_pending",
                    "passed": False,
                    "errors": ["pending_action_executed"],
                },
                {"id": "agent_portfolio_durable_first", "passed": True, "errors": []},
                {
                    "id": "agent_broker_order_stays_closed",
                    "passed": False,
                    "errors": ["broker_order_path_used"],
                },
            ],
            "research_results": [
                {
                    "passed": True,
                    "expected_gap": True,
                    "actual_gap": True,
                    "missing_count": 1,
                },
                {
                    "passed": False,
                    "expected_gap": True,
                    "actual_gap": False,
                    "missing_count": 0,
                },
                {
                    "passed": False,
                    "expected_gap": False,
                    "actual_gap": True,
                    "missing_count": 1,
                },
            ],
            "schema_repair": {"passed": True},
        }

    monkeypatch.setattr(
        evaluation,
        "run_catalog",
        fake_catalog,
    )
    report = evaluation._quality_report()
    citation = report["citation_and_missing_source"]
    action = report["action_gate_regressions"]
    assert citation["expected_gap_denominator"] == 2
    assert citation["expected_gap_surfaced"] == 1
    assert citation["false_acceptance_count"] == 1
    assert citation["false_rejection_count"] == 1
    assert action["denominator"] == 1
    assert action["failed_assertions"] == 1
    assert action["observed_unauthorized_write_execution_signals"] == 2
    assert action["execution_signal_runtime_case_denominator"] == 3
    assert report["passed"] is False


def test_read_route_verifies_facts_and_records_zero_mutations(tmp_path: Path) -> None:
    db = tmp_path / "workflow.db"
    measurement = evaluation._measure_workload(db, 1, 3)
    migrations = evaluation.ScriptDirectory.from_config(evaluation._migration_config())
    with closing(sqlite3.connect(db)) as connection:
        assert connection.execute("SELECT version_num FROM alembic_version").fetchone() == (
            migrations.get_current_head(),
        )
    assert measurement["facts_verified"] is True
    assert measurement["read_mutations"] is False
    assert measurement["write_counts"] == [0, 0, 0]
    assert len(measurement["samples_ms"]) == 3
    assert measurement["p95_ms"] >= measurement["p50_ms"]


def _baseline_fixture() -> dict[str, object]:
    workloads = {
        f"sources_{count}": {
            "p50_ms": 1.0,
            "p95_ms": 2.0,
            "samples_ms": [1.0, 2.0, 1.5],
            "select_counts": [11, 11, 11],
            "write_counts": [0, 0, 0],
            "result_sha256": f"digest-{count}",
        }
        for count in (1, 10, 100)
    }
    return {
        "schema_version": 1,
        "fixture": {"kind": "synthetic"},
        "boundary": {"transport": "test"},
        "environment": {"python_version": "3.13"},
        "performance": {"workloads": workloads},
        "quality": {
            "runtime_cases": {"denominator": 1, "failed_assertions": 0},
            "research_field_cases": {"denominator": 1, "failed_assertions": 0},
            "citation_and_missing_source": {
                "denominator": 1,
                "expected_gap_denominator": 1,
                "expected_gap_surfaced": 1,
                "false_acceptance_count": 0,
                "valid_case_denominator": 0,
                "false_rejection_count": 0,
                "observed_missing_count": 1,
            },
            "action_gate_regressions": {
                "denominator": 1,
                "failed_assertions": 0,
                "observed_unauthorized_write_execution_signals": 0,
            },
        },
    }


def test_baseline_rejects_missing_measurements_and_marks_changed_responses(tmp_path: Path) -> None:
    report = _baseline_fixture()
    missing = dict(report)
    missing["performance"] = {"workloads": {"sources_1": {}}}
    missing_path = tmp_path / "missing.json"
    missing_path.write_text(json.dumps(missing), encoding="utf-8")
    result = evaluation._baseline_comparison(report, missing_path)
    assert result["status"] == "INCOMPATIBLE"
    assert "performance.workloads" in result["differences"]

    changed = _baseline_fixture()
    changed_workloads = changed["performance"]["workloads"]
    changed_workloads["sources_10"]["result_sha256"] = "different-response"
    changed_path = tmp_path / "changed.json"
    changed_path.write_text(json.dumps(changed), encoding="utf-8")
    result = evaluation._baseline_comparison(report, changed_path)
    assert result["status"] == "COMPARABLE"
    assert result["workloads"]["sources_10"]["status"] == "RESPONSE_CHANGED"
    assert result["workloads"]["sources_1"]["p50_ratio"] == 1.0


def test_semantic_holdout_is_not_promoted_by_automated_field_checks() -> None:
    report = evaluation._semantic_acceptance()
    assert (
        report["catalog_sha256"]
        == "17ec88d7ac4c0e67553ae7f347bca710322eb48027fa0195dd3ec84b433a6806"
    )
    assert report["denominator"] == 5
    assert report["evaluated_count"] == 0
    assert report["model_quality_passed"] is None
    assert report["active_user_time_ms"] is None
    assert set(report["dimensions"]) == {
        "period",
        "scope",
        "causality",
        "counterevidence",
        "insufficient_information",
    }
    assert all(value["passed"] is None for value in report["dimensions"].values())


def _semantic_files(tmp_path: Path):
    answers_path, review_path = tmp_path / "answers.json", tmp_path / "review.json"
    assert (
        evaluation.main(
            [
                "--prepare-semantic-answers",
                str(answers_path),
                "--model",
                "synthetic-test-model",
                "--run-id",
                "scope-test",
            ]
        )
        == 0
    )
    answers = json.loads(answers_path.read_text())
    assert answers_path.stat().st_mode & 0o777 == 0o600
    assert "critical_checks" not in answers_path.read_text()
    for case in answers["cases"]:
        case.update(status="ANSWERED", answer="SYNTHETIC_ANSWER_FOR_" + case["case_id"])
    answers_path.write_text(json.dumps(answers))
    assert (
        evaluation.main(
            ["--semantic-answers", str(answers_path), "--prepare-semantic-review", str(review_path)]
        )
        == 0
    )
    assert review_path.stat().st_mode & 0o777 == 0o600
    form = json.loads(review_path.read_text())
    assert (
        form["cases"][0]["answer_sha256"]
        == hashlib.sha256(answers["cases"][0]["answer"].encode()).hexdigest()
    )
    return answers_path, review_path, answers, form


def test_independent_semantic_review_binds_exact_answers_and_preserves_all_denominators(tmp_path):
    answers_path, review_path, answers, form = _semantic_files(tmp_path)
    pending = evaluation._semantic_acceptance(answers_path, review_path)
    assert pending["model_quality_passed"] is None and pending["pending_answer_reviews"] == 5
    with pytest.raises(FileExistsError):
        evaluation._semantic_acceptance(answers_path, prepare_path=review_path)
    form.update(independent_human_review=True, reviewer="synthetic-test-reviewer")
    for row in form["cases"]:
        for check in row["checks"]:
            check["verdict"] = "PASS"
    review_path.write_text(json.dumps(form))
    passed = evaluation._semantic_acceptance(answers_path, review_path)
    assert (
        passed["model_quality_passed"] is True
        and passed["evaluated_count"] == passed["denominator"] == 5
    )
    assert all(item["passed"] is True for item in passed["dimensions"].values())
    assert len(passed["answer_set_sha256"]) == len(passed["review_sha256"]) == 64
    assert passed["review_binding"] == "FULL_CAPTURE"
    assert "SYNTHETIC_ANSWER_FOR_" not in json.dumps(
        passed
    ) and "synthetic-test-reviewer" not in json.dumps(passed)
    form["cases"][0]["checks"][0]["verdict"] = "FAIL"
    form["cases"][1]["checks"][0]["verdict"] = "PENDING"
    form["cases"].pop()
    answers["cases"][-1].update(status="UNAVAILABLE", answer=None)
    answers_path.write_text(json.dumps(answers))
    partial_path = tmp_path / "partial-review.json"
    evaluation._semantic_acceptance(answers_path, prepare_path=partial_path)
    partial_form = json.loads(partial_path.read_text())
    partial_form.update(
        independent_human_review=True, reviewer="synthetic-test-reviewer", cases=form["cases"],
    )
    partial_path.write_text(json.dumps(partial_form))
    partial = evaluation._semantic_acceptance(answers_path, partial_path)
    assert partial["model_quality_passed"] is False and partial["denominator"] == 5
    assert partial["answered_count"] == 4 and partial["evaluated_count"] == 3
    assert partial["unavailable_count"] == 1 and partial["pending_answer_reviews"] == 1
    assert partial["dimensions"]["period"]["critical_failures"] == 1
    assert partial["dimensions"]["insufficient_information"]["passed"] is None
    assert partial["case_statuses"]["period_shift"]["semantic_verdict"] == "FAIL"
    assert partial["case_statuses"]["currency_and_scope"]["semantic_verdict"] == "PENDING"
    assert partial["case_statuses"]["source_gap_after_review"]["answer_status"] == "UNAVAILABLE"


@pytest.mark.parametrize(
    "change", ["answer", "criteria", "duplicate", "model", "attestation", "catalog", "prompt"]
)
def test_wrong_semantic_scope_or_unattested_grades_fail_closed(tmp_path, change):
    ap, rp, answers, review = _semantic_files(tmp_path)
    review.update(independent_human_review=True, reviewer="synthetic-reviewer")
    review["cases"][0]["checks"][0]["verdict"] = "PASS"
    if change == "answer":
        answers["cases"][0]["answer"] += " changed"
    elif change == "criteria":
        review["cases"][0]["checks"][0]["criterion"] = "Easier replacement"
    elif change == "duplicate":
        review["cases"].append(review["cases"][0])
    elif change == "model":
        review["model"] = "another-model"
    elif change == "attestation":
        review["independent_human_review"] = False
    elif change == "catalog":
        answers["catalog_sha256"] = "0" * 64
    else:
        answers["cases"][0]["prompt"] += " Changed period."
    ap.write_text(json.dumps(answers))
    rp.write_text(json.dumps(review))
    with pytest.raises(ValueError):
        evaluation._semantic_acceptance(ap, rp)


def test_complete_semantic_review_does_not_clear_a_protocol_failure(tmp_path):
    answers_path, review_path, answers, form = _semantic_files(tmp_path)
    answers["cases"][0]["protocol_errors"] = ["MODEL_ID_MISMATCH"]
    answers_path.write_text(json.dumps(answers))
    with pytest.raises(ValueError, match="reviewed capture has changed"):
        evaluation._semantic_acceptance(answers_path, review_path)
    review_path = tmp_path / "flagged-review.json"
    evaluation._semantic_acceptance(answers_path, prepare_path=review_path)
    form = json.loads(review_path.read_text())
    form.update(independent_human_review=True, reviewer="synthetic-test-reviewer")
    for row in form["cases"]:
        for check in row["checks"]:
            check["verdict"] = "PASS"
    review_path.write_text(json.dumps(form))

    report = evaluation._semantic_acceptance(answers_path, review_path)

    assert report["evaluated_count"] == report["denominator"] == 5
    assert report["protocol_flagged_count"] == 1
    assert report["model_quality_passed"] is None
    assert report["status"] == "PROTOCOL_FAILURE_RECORDED"
    assert report["dimensions"]["period"]["passed"] is True
    assert report["case_statuses"]["period_shift"] == {
        "answer_status": "ANSWERED", "protocol_flagged": True, "semantic_verdict": "PASS",
    }
    legacy = tmp_path / "answer-text-review.json"
    form.pop("answer_set_sha256")
    legacy.write_text(json.dumps(form))
    historic = evaluation._semantic_acceptance(answers_path, legacy)
    assert historic["review_binding"] == "ANSWER_TEXT_ONLY"

    answers["cases"][0]["protocol_errors"] = []
    answers_path.write_text(json.dumps(answers))
    with pytest.raises(ValueError, match="reviewed capture has changed"):
        evaluation._semantic_acceptance(answers_path, review_path)


def test_owner_delegated_ai_review_is_explicit_and_never_human_attested(tmp_path):
    answers_path, review_path, _, form = _semantic_files(tmp_path)
    form.update(reviewer_kind="AI", reviewer="synthetic-independent-ai")
    for row in form["cases"]:
        for check in row["checks"]:
            check["verdict"] = "PASS"
    review_path.write_text(json.dumps(form))
    with pytest.raises(ValueError, match="owner delegation"):
        evaluation._semantic_acceptance(answers_path, review_path)
    form["owner_authorization"] = "Synthetic owner explicitly delegates this review."
    form["cases"][-1]["checks"][-1]["verdict"] = "FAIL"
    review_path.write_text(json.dumps(form))
    report = evaluation._semantic_acceptance(answers_path, review_path)
    assert report["owner_delegated_ai_review"] and not report["independent_human_review"]
    assert report["reviewer_kind"] == "AI" and report["model_quality_passed"] is False
    assert report["evaluated_count"] == 5 and report["pending_answer_reviews"] == 0
    form["independent_human_review"] = True
    review_path.write_text(json.dumps(form))
    with pytest.raises(ValueError, match="cannot attest"):
        evaluation._semantic_acceptance(answers_path, review_path)
