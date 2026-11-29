"""Offline review of an identified synthetic run, preserving reviewer provenance."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

Label = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}$")]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Verdict = Literal["PENDING", "PASS", "FAIL"]
MAX_BYTES = 2_000_000
FROZEN_WORKFLOW_SHA256 = "17ec88d7ac4c0e67553ae7f347bca710322eb48027fa0195dd3ec84b433a6806"
FROZEN_WORKFLOW_SOURCES_SHA256 = "2c5a4a94a194a140f07f7d16b83faeb217bdf55d00a5bce16f8a7ca887323723"


class _Closed(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class _Run(_Closed):
    catalog_sha256: Digest
    model: Label
    run_id: Label
    source_manifest_sha256: Digest | None = None


class _Answer(_Closed):
    case_id: Label
    prompt: str = Field(min_length=1, max_length=12000)
    status: Literal["PENDING", "OUTCOME_UNKNOWN", "ANSWERED", "UNAVAILABLE"] = "PENDING"
    answer: str | None = Field(default=None, max_length=64000)

    model_calls: int | None = Field(default=None, ge=0, le=5)
    returned_model: Label | None = None
    protocol_errors: list[Label] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def match_status(self) -> Self:
        if self.status == "ANSWERED" and not (self.answer and self.answer.strip()):
            raise ValueError("Answered cases require a nonempty answer")
        if self.status != "ANSWERED" and self.answer is not None:
            raise ValueError("An unavailable answer must be omitted")
        return self


class _Answers(_Run):
    cases: list[_Answer] = Field(max_length=100)


class _Check(_Closed):
    criterion: str = Field(min_length=1, max_length=1000)
    verdict: Verdict = "PENDING"


class _CaseReview(_Closed):
    case_id: Label
    answer_sha256: Digest
    checks: list[_Check] = Field(min_length=1, max_length=50)


class _Review(_Run):
    independent_human_review: bool
    reviewer: Label | None = None
    reviewer_kind: Literal["HUMAN", "AI"] = "HUMAN"
    owner_authorization: str | None = Field(default=None, min_length=1, max_length=1000)
    answer_set_sha256: Digest | None = None
    cases: list[_CaseReview] = Field(max_length=100)


def _read(path: Path) -> bytes:
    with path.open("rb") as stream:
        body = stream.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ValueError("Review input is too large")
    return body


def _catalog(path: Path) -> dict[str, Any]:
    raw = _read(path)
    if hashlib.sha256(raw).hexdigest() != FROZEN_WORKFLOW_SHA256:
        raise ValueError("The workflow catalog differs from the frozen evaluation")
    payload: dict[str, Any] = json.loads(raw)
    return payload


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _keyed[T: _Answer | _CaseReview](rows: list[T], scope: set[str]) -> dict[str, T]:
    values = {row.case_id: row for row in rows}
    if len(values) != len(rows) or not values.keys() <= scope:
        raise ValueError("Unknown or duplicate case")
    return values


def _write_new(path: Path, form: BaseModel) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        stream.write(form.model_dump_json(indent=2) + "\n")


def prepare_answer_sheet(
    catalog_path: Path,
    destination: Path,
    *,
    model: str,
    run_id: str,
    source_manifest_sha256: str | None = None,
) -> None:
    catalog = _catalog(catalog_path)
    sheet = _Answers(
        catalog_sha256=FROZEN_WORKFLOW_SHA256,
        model=model,
        run_id=run_id,
        source_manifest_sha256=source_manifest_sha256,
        cases=[_Answer(case_id=case["id"], prompt=case["prompt"]) for case in catalog["cases"]],
    )
    _write_new(destination, sheet)


def assess_workflow(
    catalog_path: Path,
    *,
    answers_path: Path | None = None,
    review_path: Path | None = None,
    prepare_path: Path | None = None,
) -> dict[str, Any]:
    catalog = _catalog(catalog_path)
    digest = FROZEN_WORKFLOW_SHA256
    cases = {case["id"]: case for case in catalog["cases"]}
    if (review_path or prepare_path) and not answers_path:
        raise ValueError("An identified answer set is required")
    answers = _Answers.model_validate_json(_read(answers_path)) if answers_path else None
    if answers and (
        answers.catalog_sha256 != digest
        or answers.source_manifest_sha256 not in {None, FROZEN_WORKFLOW_SOURCES_SHA256}
    ):
        raise ValueError("The answer set belongs to a different catalog or source manifest")
    answer_set_sha256 = _digest(answers.model_dump_json()) if answers else None
    by_case = _keyed(answers.cases, set(cases)) if answers else {}
    if any(answer.prompt != cases[key]["prompt"] for key, answer in by_case.items()):
        raise ValueError("A captured prompt differs from its frozen case")
    completed = {key: answer for key, answer in by_case.items() if answer.status == "ANSWERED"}
    expected = {
        key: _CaseReview(
            case_id=key,
            answer_sha256=_digest(answer.answer or ""),
            checks=[_Check(criterion=c) for c in cases[key]["critical_checks"]],
        )
        for key, answer in completed.items()
    }
    identity = answers.model_dump(exclude={"cases"}) if answers else {}
    if prepare_path:
        if review_path:
            raise ValueError("Prepare and import are separate operations")
        template = _Review(
            **identity, reviewer=None, independent_human_review=False,
            answer_set_sha256=answer_set_sha256, cases=list(expected.values()),
        )
        # Exclusive creation protects completed and partially completed reviews.
        _write_new(prepare_path, template)

    checked: dict[str, _CaseReview] = {}
    review = None
    if review_path:
        review = _Review.model_validate_json(_read(review_path))
        if review.model_dump(include=set(identity)) != identity:
            raise ValueError("Review and answer run identities differ")
        if review.answer_set_sha256 is not None and review.answer_set_sha256 != answer_set_sha256:
            raise ValueError("The reviewed capture has changed")
        checked = _keyed(review.cases, set(completed))
        for key, row in checked.items():
            original = expected[key]
            if row.answer_sha256 != original.answer_sha256 or [c.criterion for c in row.checks] != [
                c.criterion for c in original.checks
            ]:
                raise ValueError("Reviewed answer or frozen criteria changed")
        any_verdict = any(c.verdict != "PENDING" for row in checked.values() for c in row.checks)
        if review.reviewer_kind == "AI" and review.independent_human_review:
            raise ValueError("AI review cannot attest to human review")
        if any_verdict:
            if review.reviewer_kind == "AI":
                if not review.reviewer or not (review.owner_authorization or "").strip():
                    raise ValueError(
                        "AI review requires an identified reviewer and owner delegation"
                    )
            elif not (review.independent_human_review and review.reviewer):
                raise ValueError("An independent human reviewer must attest to their checks")

    evaluated = {
        key for key, row in checked.items() if all(c.verdict != "PENDING" for c in row.checks)
    }
    failed = {key for key, row in checked.items() if any(c.verdict == "FAIL" for c in row.checks)}
    flagged = {key for key, answer in by_case.items() if answer.protocol_errors}
    protocol_flagged_count = len(flagged)
    dimensions = {}
    for dimension in catalog["dimensions"]:
        members = {key for key, case in cases.items() if case["dimension"] == dimension}
        count = len(members & evaluated)
        failures = len(members & failed)
        dimensions[dimension] = {
            "denominator": len(members),
            "evaluated_count": count,
            "critical_failures": failures if count or failures else None,
            "passed": False if failures else True if count == len(members) else None,
        }
    fully_reviewed = len(evaluated) == len(cases)
    passed = False if failed else True if fully_reviewed and not protocol_flagged_count else None
    status = (
        "CRITICAL_FAILURE_RECORDED"
        if failed
        else "REVIEWED_SYNTHETIC_RUN"
        if passed
        else "PROTOCOL_FAILURE_RECORDED"
        if fully_reviewed and protocol_flagged_count
        else "INDEPENDENT_AI_REVIEW_INCOMPLETE"
        if review and review.reviewer_kind == "AI"
        else "INDEPENDENT_HUMAN_REVIEW_REQUIRED"
    )
    excluded = set()
    if review and review.answer_set_sha256 is None:
        excluded.add("answer_set_sha256")
    if review and review.reviewer_kind == "HUMAN":
        excluded.update(("reviewer_kind", "owner_authorization"))
    return {
        "status": status,
        "catalog_sha256": digest,
        "fixture_kind": catalog["fixture_kind"],
        "run_id": answers.run_id if answers else None,
        "model": answers.model if answers else None,
        "denominator": len(cases),
        "answered_count": len(completed),
        "evaluated_count": len(evaluated),
        "source_manifest_sha256": answers.source_manifest_sha256 if answers else None,
        "answer_set_sha256": answer_set_sha256,
        "review_sha256": _digest(review.model_dump_json(exclude=excluded)) if review else None,
        "review_binding": (
            "FULL_CAPTURE" if review.answer_set_sha256 else "ANSWER_TEXT_ONLY"
        ) if review else None,
        "reviewer_kind": review.reviewer_kind if review else None,
        "independent_human_review": review.independent_human_review if review else False,
        "owner_delegated_ai_review": bool(
            review and review.reviewer_kind == "AI" and review.owner_authorization
        ),
        "missing_answer_count": len(cases) - sum(a.status != "PENDING" for a in by_case.values()),
        "unavailable_count": sum(a.status == "UNAVAILABLE" for a in by_case.values()),
        "unknown_outcome_count": sum(a.status == "OUTCOME_UNKNOWN" for a in by_case.values()),
        "protocol_flagged_count": protocol_flagged_count,
        "pending_answer_reviews": len(completed) - len(evaluated),
        "case_statuses": {
            key: {
                "answer_status": by_case[key].status if key in by_case else "PENDING",
                "protocol_flagged": key in flagged,
                "semantic_verdict": (
                    "FAIL" if key in failed else "PASS" if key in evaluated else "PENDING"
                ),
            }
            for key in cases
        },
        "dimensions": dimensions,
        "model_quality_passed": passed,
        "active_user_time_ms": None,
        "limitation": (
            "Verdicts apply only to these identified synthetic answers; "
            "owner-delegated AI review is not human validation."
        ),
    }
