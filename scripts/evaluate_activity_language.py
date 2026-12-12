"""Compare the offline classifier or externally supplied labels on synthetic Mandarin notes."""

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

from domain.portfolio.activity_language import TERMS, action_language

CORPUS = Path(__file__).resolve().parents[1] / "evals/activity-language.v1.json"


def score(cases: list[list[str]], predictions: dict[str, list[str]]) -> dict[str, int]:
    if not isinstance(predictions, dict) or set(predictions) != {str(i) for i in range(len(cases))}:
        raise ValueError("Predictions must cover every test ID exactly")
    modes = {tag.split(":")[1] for _, labels in cases for tag in labels.split()}
    valid = {f"{verb}:{mode}" for verb in TERMS for mode in modes}
    matches = false_actions = missed_actions = false_intents = 0
    for i, (_, labels) in enumerate(cases):
        predicted = predictions[str(i)]
        if not isinstance(predicted, list) or not all(
            isinstance(v, str) and v in valid for v in predicted
        ):
            raise ValueError("Expected a list of term:mode labels per test ID")
        actual = Counter(predicted)
        expected = Counter(labels.split())
        matches += actual == expected
        false_actions += sum(
            n for k, n in (actual - expected).items() if k.endswith(":SELF_REPORTED")
        )
        missed_actions += sum(
            n for k, n in (expected - actual).items() if k.endswith(":SELF_REPORTED")
        )
        false_intents += sum(n for k, n in (actual - expected).items() if k.endswith(":INTENT"))
    return {
        "cases": len(cases), "exact": matches, "false_actions": false_actions,
        "missed_actions": missed_actions, "false_intents": false_intents,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--questions", action="store_true")
    group.add_argument("--predictions", type=Path)
    args = parser.parse_args()
    raw = CORPUS.read_bytes()
    cases = json.loads(raw)
    if args.questions:
        print(json.dumps({str(i): text for i, (text, _) in enumerate(cases)}, ensure_ascii=False))
    else:
        predictions = json.loads(args.predictions.read_text()) if args.predictions else {
            str(i): [f"{verb}:{mode}" for verb, mode in action_language(text)]
            for i, (text, _) in enumerate(cases)
        }
        print(json.dumps({
            "corpus_sha256": hashlib.sha256(raw).hexdigest(),
            "source": "predictions" if args.predictions else "rules",
            **score(cases, predictions),
        }))
