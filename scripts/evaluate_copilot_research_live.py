#!/usr/bin/env python3
"""Opt-in live Copilot acceptance; fixed synthetic data, no business runtime startup."""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from typing import Literal

from infrastructure.composition.runtime import build_agent_model_provider
from infrastructure.config.settings import AppSettings
from interfaces.cli.copilot_research_live_evaluation import (
    CASES,
    capture_workflow_answers,
    run_live_research_acceptance,
)


async def run(
    output: Path,
    case_ids: list[str] | None,
    reasoning_effort: Literal["low", "medium", "high", "max"] | None = None,
) -> int:
    try:
        settings = AppSettings.load()
        provider = build_agent_model_provider(settings)
    except Exception:  # noqa: BLE001 - settings errors may contain private values
        print("EVALUATION_CONFIGURATION_UNAVAILABLE")
        return 2
    if provider is None:
        print("EVALUATION_MODEL_UNAVAILABLE")
        return 2
    try:
        result = await run_live_research_acceptance(
            provider,
            cases=tuple(case for case in CASES if case_ids is None or case.case_id in case_ids),
            reasoning_effort=reasoning_effort,
            on_case=lambda row: print(
                json.dumps({k: row[k] for k in ("case_id", "passed", "errors")}), flush=True
            ),
        )
    finally:
        await provider.aclose()
    config = settings.resolved_llm_config
    result["configuration"] = {
        "provider": settings.resolved_llm_provider_id,
        "model": config.model if config else None,
        "reasoning_mode": config.reasoning_mode if config else None,
        "reasoning_effort": config.reasoning_effort if config else None,
        "requested_effort": reasoning_effort,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(f"Synthetic acceptance report: {output}")
    return 0 if result["passed"] else 1


async def capture(
    directory: Path,
    expected_model: str,
    effort: Literal["low", "medium", "high", "max"],
    run_id: str,
) -> int:
    root = Path(__file__).resolve().parents[1]
    if directory.resolve().is_relative_to(root) or directory.exists():
        print("WORKFLOW_CAPTURE_REQUIRES_NEW_EXTERNAL_DIRECTORY")
        return 2
    try:
        settings = AppSettings.load()
        config = settings.resolved_llm_config
        provider_id = settings.resolved_llm_provider_id
        if not config or not provider_id or expected_model != f"{provider_id}/{config.model}":
            print("WORKFLOW_MODEL_SCOPE_MISMATCH")
            return 2
        provider = build_agent_model_provider(settings)
        if provider is None:
            print("EVALUATION_MODEL_UNAVAILABLE")
            return 2
        try:
            path = await capture_workflow_answers(
                provider,
                catalog=root / "evals" / "workflow-semantic-holdout.v1.json",
                destination=directory,
                provider_id=provider_id,
                model=config.model,
                effort=effort,
                run_id=run_id,
            )
        finally:
            await provider.aclose()
        statuses = [item["status"] for item in json.loads(path.read_text())["cases"]]
        print(f"Captured {statuses.count('ANSWERED')} of {len(statuses)} synthetic answers: {path}")
        return 0 if all(status == "ANSWERED" for status in statuses) else 1
    except Exception:  # noqa: BLE001 - keep configuration, text and provider errors out of diagnostics
        print("WORKFLOW_CAPTURE_UNAVAILABLE")
        return 2


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live", action="store_true", help="Authorize configured model calls on synthetic data"
    )
    parser.add_argument("--case", action="append", choices=[case.case_id for case in CASES])
    parser.add_argument("--reasoning-effort", choices=["low", "medium", "high", "max"])
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument(
        "--workflow-holdout",
        type=Path,
        help="Capture the frozen five cases into a new directory outside the checkout",
    )
    parser.add_argument("--expected-model", help="Exact provider/model for this workflow run")
    parser.add_argument("--run-id")
    args = parser.parse_args()
    if args.workflow_holdout:
        if (
            args.case
            or args.output
            or not (args.expected_model and args.reasoning_effort and args.run_id)
        ):
            parser.error(
                "Workflow capture requires --expected-model, --reasoning-effort and --run-id"
            )
        if not args.live:
            print("Dry run: five synthetic cases, up to five top-level model calls per case.")
            return 0
        return asyncio.run(
            capture(args.workflow_holdout, args.expected_model, args.reasoning_effort, args.run_id)
        )
    if args.expected_model or args.run_id:
        parser.error("--expected-model and --run-id apply to --workflow-holdout")
    if not args.live:
        print("No model calls. Cases: " + ", ".join(case.case_id for case in CASES))
        return 0
    return asyncio.run(
        run(
            args.output or Path("artifacts/copilot-research-live.json"),
            args.case,
            args.reasoning_effort,
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())
