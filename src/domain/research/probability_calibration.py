"""Explicit forecast terms, reviewed binary outcomes and cohort arithmetic."""

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal

from domain.common.enums import OpenQuestionStatus
from domain.research.models import OpenQuestion

_FORECAST = re.compile(
    r"Event: (?P<event>.+)\nPrior probability: (?P<probability>\d{1,3}(?:\.\d{1,2})?)%"
    r"\nObservation deadline \(UTC\): (?P<deadline>\d{4}-\d{2}-\d{2}) end of day"
    r"\nResolution rule: (?P<rule>.+)",
    re.DOTALL,
)
_OUTCOME = re.compile(
    r"Forecast outcome v1: (?P<outcome>OCCURRED|DID_NOT_OCCUR)"
    r"\nObserved at \(UTC\): (?P<observed>[^\n]+)\n\n(?P<explanation>.+)",
    re.DOTALL,
)
_INSUFFICIENT = re.compile(r"Forecast outcome v1: INSUFFICIENT_EVIDENCE\n\n(.+)", re.DOTALL)


@dataclass(frozen=True)
class ProbabilityForecast:
    event: str
    probability_percent: Decimal
    deadline: datetime
    rule: str


def has_forecast_terms(text: str) -> bool:
    """Identify edited forecast drafts even when one of their fields is missing."""
    labels = ("\nPrior probability:", "\nObservation deadline (UTC):", "\nResolution rule:")
    return text.startswith("Event:") and sum(label in text for label in labels) >= 2


def parse_forecast(text: str) -> ProbabilityForecast | None:
    match = _FORECAST.fullmatch(text)
    if match is None or text.count("\nPrior probability: ") != 1:
        return None
    probability = Decimal(match["probability"])
    try:
        deadline = date.fromisoformat(match["deadline"])
        cutoff = datetime.combine(deadline, time.min, UTC) + timedelta(days=1)
    except (ValueError, OverflowError):
        return None
    if probability > 100 or not match["event"].strip() or not match["rule"].strip():
        return None
    return ProbabilityForecast(match["event"], probability, cutoff, match["rule"])


def reviewed_outcome(
    question: OpenQuestion, forecast: ProbabilityForecast, as_of: datetime,
) -> tuple[str | None, datetime | None, str | None, str | None]:
    """Return a classification, never infer an outcome from narrative prose."""
    if question.asked_at >= forecast.deadline:
        return None, None, "RECORDED_AFTER_DEADLINE", None
    if as_of < forecast.deadline:
        return None, None, "NOT_DUE", None
    if question.status is not OpenQuestionStatus.ANSWERED:
        return None, None, "UNRESOLVED", None
    if question.answered_at is None or question.answered_at > as_of:
        return None, None, "ANSWER_NOT_VISIBLE", None
    return classify_forecast_answer(
        question.answer_summary or "", question.asked_at, question.answered_at, forecast,
    )


def classify_forecast_answer(
    answer: str, asked_at: datetime, answered_at: datetime, forecast: ProbabilityForecast,
) -> tuple[str | None, datetime | None, str | None, str | None]:
    """Classify the explicit answer against the immutable observation window."""
    insufficient = _INSUFFICIENT.fullmatch(answer)
    if insufficient is not None and insufficient[1].strip():
        return None, None, "INSUFFICIENT_EVIDENCE", insufficient[1]
    match = _OUTCOME.fullmatch(answer)
    if match is None or not match["explanation"].strip():
        return None, None, "UNCLASSIFIED_OUTCOME", None
    explanation = match["explanation"]
    try:
        observed = datetime.fromisoformat(match["observed"])
    except ValueError:
        return None, None, "INVALID_OBSERVATION_TIME", explanation
    if observed.utcoffset() is None:
        return None, None, "INVALID_OBSERVATION_TIME", explanation
    if not asked_at < observed <= answered_at:
        return None, observed, "OBSERVATION_OUTSIDE_REVIEW_WINDOW", explanation
    outcome = match["outcome"]
    if (
        outcome == "OCCURRED" and observed >= forecast.deadline
        or outcome == "DID_NOT_OCCUR" and observed < forecast.deadline
    ):
        return None, observed, "OBSERVATION_OUTSIDE_ORIGINAL_WINDOW", explanation
    return outcome, observed, None, explanation


def probability_bins(samples: list[tuple[Decimal, bool]]) -> list[dict[str, object]]:
    bins: list[dict[str, object]] = []
    for lower in range(0, 100, 20):
        members = [
            (probability, occurred)
            for probability, occurred in samples
            if lower <= probability < lower + 20 or probability == 100 and lower == 80
        ]
        count = len(members)
        occurred_count = sum(occurred for _, occurred in members)
        bins.append({
            "lower_percent": lower,
            "upper_percent": lower + 20,
            "upper_inclusive": lower == 80,
            "count": count,
            "occurred_count": occurred_count,
            "mean_probability_percent": str(
                (sum((p for p, _ in members), Decimal(0)) / count).quantize(Decimal("0.01"))
            ) if count else None,
            "observed_frequency_percent": str(
                (Decimal(100 * occurred_count) / count).quantize(Decimal("0.01"))
            ) if count else None,
        })
    return bins
