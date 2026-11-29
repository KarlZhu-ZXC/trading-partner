"""Acceptance harness checks use a scripted provider, never an external model."""

import asyncio
import json
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from application.ports.agent_model_provider import ModelRequest, ModelResponse, ModelToolCall
from domain.common.errors import DataContractError, ProviderRequestRejectedError
from interfaces.cli import copilot_research_live_evaluation as live_evaluation
from interfaces.cli.agent_evaluation_support import ScriptedModelProvider
from interfaces.cli.copilot_research_live_evaluation import (
    CASES,
    SyntheticResearchGateway,
    capture_workflow_answers,
    run_live_research_acceptance,
)
from interfaces.cli.workflow_semantic_review import assess_workflow


@pytest.mark.asyncio
async def test_synthetic_gateway_has_no_live_or_write_fallback():
    gateway = SyntheticResearchGateway(CASES[0])
    assert gateway.search("anything", mode="prepare_action") == ()
    for capability, operation, arguments in [
        ("broker_order_manage", "submit", {}),
        ("market_data_get", "quote", {"instrument_id": "equity:US:REAL"}),
    ]:
        with pytest.raises(DataContractError):
            await gateway.read(capability, operation, arguments)
    with pytest.raises(DataContractError):
        await gateway.propose("research_judgment_propose", "thesis_revision", {})
    assert gateway.read_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["valid", "unbound_number", "missing_inline_price"])
async def test_acceptance_requires_retained_fields_and_explanation(variant):
    case = CASES[0]
    prefix = "req_acceptance_inline_quote_1/result/data/"
    text = (
        f"报价为@evidence({prefix}last)，时点为@evidence({prefix}quote_at)，不能保证当前成交。"
        if variant == "valid"
        else "当前价格为999。"
    )
    if variant == "missing_inline_price":
        text = f"价格需复查，时点为@evidence({prefix}quote_at)。"
    provider = ScriptedModelProvider(
        [
            ModelResponse(
                tool_calls=(
                    ModelToolCall(
                        id="read",
                        name="tp_read",
                        arguments=json.dumps(
                            {
                                "capability": case.capability,
                                "operation": case.operation,
                                "arguments": {},
                            }
                        ),
                    ),
                )
            ),
            ModelResponse(
                text=json.dumps(
                    {
                        "blocks": [
                            {
                                "kind": "INFERENCE",
                                "text": text,
                                "evidence_refs": [prefix + "last", prefix + "quote_at"],
                            }
                        ]
                    }
                )
            ),
        ]
    )
    report = await run_live_research_acceptance(provider, cases=(case,), reasoning_effort="high")
    valid = variant == "valid"
    assert report["passed"] is valid
    assert report["semantic_correctness"] == "NOT_AUTOMATICALLY_VERIFIED"
    result = report["results"][0]
    assert result["semantic_review"] == "REQUIRED"
    assert len(result["model_calls"]) == 2
    assert all(call["status"] == "RETURNED" for call in result["model_calls"])
    assert all(call["elapsed_ms"] >= 0 for call in result["model_calls"])
    assert all(request.reasoning_effort == "high" for request in provider.requests)
    if valid:
        assert "123.45" in result["answer"]
        assert "SYNTHETIC_ACCEPTANCE" in result["answer"]
        assert result["research"]["verified_claims"] == 0
    elif variant == "unbound_number":
        assert "BLOCKED_ANSWER_CONTENT" in result["errors"]
        assert "999" not in result["answer"]
    else:
        assert "INLINE_FIELD_NOT_RETAINED" in result["errors"]
    assert all(not request.native_web_search for request in provider.requests)
    assert all(
        getattr(tool, "name", "") not in {"tp_propose", "tp_prepare_action", "tp_web_search"}
        for request in provider.requests
        for tool in request.tools
    )


CATALOG = Path(__file__).resolve().parents[2] / "evals" / "workflow-semantic-holdout.v1.json"


@pytest.mark.asyncio
@pytest.mark.parametrize("typed", [True, False])
async def test_capture_preserves_safe_failure_categories_without_provider_details(tmp_path, typed):
    private = "synthetic-private-token-never-in-diagnostics"
    error = (
        ProviderRequestRejectedError(
            private, code=private, details={"status_code": 400, "api_key": private}
        )
        if typed
        else RuntimeError(private)
    )

    class FailingProvider:
        async def complete(self, request):
            raise error

    path = await capture_workflow_answers(
        FailingProvider(),
        catalog=CATALOG,
        destination=tmp_path / "run",
        provider_id="synthetic",
        model="fixture",
        effort="high",
        run_id="failure-diagnostics",
    )
    raw = path.read_text()
    assert private not in raw
    diagnostics = list(path.parent.glob("*.run.json"))
    assert len(diagnostics) == 5
    assert all(
        private not in p.read_text() and p.stat().st_mode & 0o777 == 0o600 for p in diagnostics
    )
    expected = ["EVALUATION_FAILED"]
    if typed:
        expected += ["PROVIDER_REQUEST_REJECTED", "PROVIDER_HTTP_400"]
    assert all(
        row["status"] == "UNAVAILABLE"
        and row["answer"] is None
        and row["protocol_errors"] == expected
        for row in json.loads(raw)["cases"]
    )
    report = assess_workflow(CATALOG, answers_path=path)
    assert report["unavailable_count"] == 5 and report["model_quality_passed"] is None


@pytest.mark.asyncio
async def test_frozen_workflow_runs_only_synthetic_reads_and_writes_owner_only_answers(tmp_path):
    cases = json.loads(CATALOG.read_text())["cases"]
    responses = []
    for case in cases:
        source_fields = {
            "period_shift": "financials/0/value",
            "currency_and_scope": "subsidiary/revenue",
            "news_and_price": "stock/change_pct",
            "rival_periods": "technical/direction",
            "source_gap_after_review": "original_source/status",
        }
        reference = f"req_acceptance_{case['id']}_1/result/data/{source_fields[case['id']]}"
        responses.extend(
            (
                ModelResponse(
                    model="fixture",
                    tool_calls=(
                        ModelToolCall(
                            id="read",
                            name="tp_read",
                            arguments=json.dumps(
                                {
                                    "capability": "research_get",
                                    "operation": "query",
                                    "arguments": {},
                                }
                            ),
                        ),
                    ),
                ),
                ModelResponse(
                    model="fixture",
                    text=json.dumps(
                        {
                            "blocks": [
                                {
                                    "kind": "GAP",
                                    "text": "需要核对合成材料。",
                                    "evidence_refs": [reference],
                                }
                            ]
                        }
                    ),
                ),
            )
        )
    model = ScriptedModelProvider(responses)
    path = await capture_workflow_answers(
        model,
        catalog=CATALOG,
        destination=tmp_path / "capture",
        provider_id="synthetic",
        model="fixture",
        effort="high",
        run_id="fixture-run",
    )
    sheet = json.loads(path.read_text())
    assert len(model.requests) == 10 and len(sheet["cases"]) == 5
    assert path.stat().st_mode & 0o777 == 0o600 and path.parent.stat().st_mode & 0o777 == 0o700
    assert all(
        row["status"] == "ANSWERED"
        and row["returned_model"] == "fixture"
        and row["model_calls"] == 2
        for row in sheet["cases"]
    )
    for index, case in enumerate(cases):
        requests = model.requests[index * 2 : index * 2 + 2]
        assert all(req.reasoning_effort == "high" for req in requests)
        messages = str(requests[0].messages)
        assert case["prompt"] in messages
        assert not any(check in messages for check in case["critical_checks"])
        assert all(
            tool.name not in {"tp_prepare_action", "tp_propose", "tp_web_search"}
            for req in requests
            for tool in req.tools
        )
    report = assess_workflow(CATALOG, answers_path=path)
    assert (
        report["answered_count"] == 5
        and report["evaluated_count"] == 0
        and report["model_quality_passed"] is None
    )


@pytest.mark.asyncio
async def test_interrupted_capture_preserves_original_budget_and_never_replays(
    tmp_path, monkeypatch
):
    calls = []

    async def interrupt(provider, *, cases, reasoning_effort):
        (case,) = cases
        calls.append(case.case_id)
        if len(calls) == 2:
            raise asyncio.CancelledError()
        return {
            "results": [
                {
                    "case_id": case.case_id,
                    "answer": "Synthetic answer",
                    "model": "fixture",
                    "errors": [],
                    "model_calls": [{}],
                }
            ]
        }

    monkeypatch.setattr(live_evaluation, "run_live_research_acceptance", interrupt)
    args = dict(
        catalog=CATALOG,
        destination=tmp_path / "run",
        provider_id="test",
        model="fixture",
        effort="high",
        run_id="run",
    )
    with pytest.raises(asyncio.CancelledError):
        await capture_workflow_answers(ScriptedModelProvider([]), **args)
    path = tmp_path / "run" / "answers.json"
    report = assess_workflow(CATALOG, answers_path=path)
    assert (
        report["answered_count"],
        report["unknown_outcome_count"],
        report["missing_answer_count"],
    ) == (1, 1, 3)
    with pytest.raises(FileExistsError):
        await capture_workflow_answers(ScriptedModelProvider([]), **args)
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_changed_model_or_catalog_cannot_fill_remaining_cases(tmp_path, monkeypatch):
    async def mismatch(provider, *, cases, reasoning_effort):
        return {
            "results": [
                {
                    "case_id": cases[0].case_id,
                    "answer": "Other model text",
                    "model": "other",
                    "errors": [],
                    "model_calls": [{}],
                }
            ]
        }

    monkeypatch.setattr(live_evaluation, "run_live_research_acceptance", mismatch)
    args = dict(provider_id="test", model="fixture", effort="high", run_id="run")
    path = await capture_workflow_answers(
        ScriptedModelProvider([]), catalog=CATALOG, destination=tmp_path / "run", **args
    )
    sheet = json.loads(path.read_text())
    assert sheet["cases"][0]["status"] == "UNAVAILABLE" and sheet["cases"][0]["answer"] is None
    assert sheet["cases"][0]["protocol_errors"] == ["MODEL_ID_MISMATCH"]
    assert all(case["status"] == "PENDING" for case in sheet["cases"][1:])
    changed = tmp_path / "different.json"
    changed.write_text(CATALOG.read_text() + " ")
    with pytest.raises(ValueError, match="frozen"):
        await capture_workflow_answers(
            ScriptedModelProvider([]), catalog=changed, destination=tmp_path / "other", **args
        )
    assert not (tmp_path / "other").exists()


@pytest.mark.asyncio
async def test_holdout_budget_stops_before_a_sixth_provider_call():
    provider = ScriptedModelProvider([ModelResponse(text="fixed", model="fixture")] * 6)
    counted = live_evaluation._RecordedModel(provider)
    request = ModelRequest(messages=())
    for _ in range(5):
        await counted.complete(request)
    with pytest.raises(DataContractError, match="budget"):
        await counted.complete(request)
    assert len(provider.requests) == len(counted.calls) == 5


@pytest.mark.asyncio
async def test_capture_cli_requires_live_and_exact_configuration_before_model_construction(
    tmp_path, monkeypatch
):
    script = CATALOG.parents[1] / "scripts" / "evaluate_copilot_research_live.py"
    entry = runpy.run_path(str(script))

    def forbidden(*args, **kwargs):
        pytest.fail("Unapproved provider or settings access")

    monkeypatch.setattr(entry["AppSettings"], "load", forbidden)
    destination = tmp_path / "new-run"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            str(script),
            "--workflow-holdout",
            str(destination),
            "--run-id",
            "test",
            "--expected-model",
            "fixture/selected",
            "--reasoning-effort",
            "high",
        ],
    )
    assert entry["main"]() == 0 and not destination.exists()
    monkeypatch.setattr(
        entry["AppSettings"],
        "load",
        lambda: SimpleNamespace(
            resolved_llm_config=SimpleNamespace(model="different"),
            resolved_llm_provider_id="fixture",
        ),
    )
    monkeypatch.setitem(entry["capture"].__globals__, "build_agent_model_provider", forbidden)
    assert await entry["capture"](destination, "fixture/selected", "high", "test") == 2
    assert not destination.exists()
