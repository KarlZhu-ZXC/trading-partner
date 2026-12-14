"""Compare the offline classifier or externally supplied labels on synthetic Mandarin notes."""

import argparse
import hashlib
import json
import unicodedata
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

from domain.portfolio.activity_language import TERMS, action_language

CORPUS = Path(__file__).resolve().parents[1] / "evals/activity-language.v1.json"


def score(cases: list[list[str]], predictions: dict[str, list[str]]) -> dict[str, int]:
    if not isinstance(predictions, dict) or set(predictions) != {str(i) for i in range(len(cases))}:
        raise ValueError("Predictions must cover every test ID exactly")
    modes = {
        tag.split(":")[1] for _, labels in json.loads(CORPUS.read_bytes()) for tag in labels.split()
    }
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
        if not set(expected) <= valid:
            raise ValueError("Unknown reference label")
        matches += actual == expected
        false_actions += sum(
            n for k, n in (actual - expected).items() if k.endswith(":SELF_REPORTED")
        )
        missed_actions += sum(
            n for k, n in (expected - actual).items() if k.endswith(":SELF_REPORTED")
        )
        false_intents += sum(n for k, n in (actual - expected).items() if k.endswith(":INTENT"))
    return {
        "cases": len(cases),
        "exact": matches,
        "false_actions": false_actions,
        "missed_actions": missed_actions,
        "false_intents": false_intents,
    }


def comparison(cases, receipt, digest):
    """Accept only full, pre-recorded predictions for the same held-out corpus."""
    def key(text):
        return "".join(unicodedata.normalize("NFKC", text).casefold().split())

    known = {key(text) for text, _ in json.loads(CORPUS.read_bytes())}
    ids = {key(text) for text, _ in cases}
    if not cases or "" in ids or len(ids) != len(cases) or ids & known:
        raise ValueError("Expected distinct held-out questions outside the regression set")
    if receipt.get("corpus_sha256") != digest or set(receipt.get("runs", {})) != {
        "rules",
        "hybrid",
        "model",
    }:
        raise ValueError("Expected three matched runs for this corpus")
    result = {}
    for name, run in receipt["runs"].items():
        labels = run["predictions"]
        abstentions = sum(items is None for items in labels.values())
        scored = {key: [] if value is None else value for key, value in labels.items()}
        stats = score(cases, scored)
        # Empty expected labels must not turn abstention into a correct prediction.
        stats["exact"] -= sum(
            labels[str(i)] is None and not expected.strip() for i, (_, expected) in enumerate(cases)
        )
        latency = run.get("elapsed_ms")
        if type(latency) is not int or latency < 0:
            raise ValueError("Missing run timing")
        price = run.get("cost_usd")
        if price is not None:
            try:
                if (
                    not isinstance(price, str)
                    or not Decimal(price).is_finite()
                    or Decimal(price) < 0
                ):
                    raise ValueError("Invalid USD cost")
            except InvalidOperation:
                raise ValueError("Invalid USD cost") from None
        if name == "rules" and labels != {
            str(i): [f"{term}:{mode}" for term, mode in action_language(text)]
            for i, (text, _) in enumerate(cases)
        }:
            raise ValueError("Rule predictions differ from this checkout")
        result[name] = dict(**stats, abstentions=abstentions, elapsed_ms=latency, cost_usd=price)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--questions", action="store_true")
    group.add_argument("--predictions", type=Path)
    parser.add_argument("--corpus", type=Path, default=CORPUS)
    group.add_argument("--compare", type=Path, help="Offline three-way predictions receipt")
    args = parser.parse_args()
    raw = args.corpus.read_bytes()
    cases = json.loads(raw)
    if args.compare:
        digest = hashlib.sha256(raw).hexdigest()
        if digest == hashlib.sha256(CORPUS.read_bytes()).hexdigest():
            parser.error("Use an independent corpus for comparison")
        print(
            json.dumps(
                {
                    "corpus_sha256": digest,
                    "runs": comparison(
                        cases,
                        json.loads(args.compare.read_text()),
                        digest,
                    ),
                }
            )
        )
    elif args.questions:
        print(json.dumps({str(i): text for i, (text, _) in enumerate(cases)}, ensure_ascii=False))
    else:
        predictions = (
            json.loads(args.predictions.read_text())
            if args.predictions
            else {
                str(i): [f"{verb}:{mode}" for verb, mode in action_language(text)]
                for i, (text, _) in enumerate(cases)
            }
        )
        print(
            json.dumps(
                {
                    "corpus_sha256": hashlib.sha256(raw).hexdigest(),
                    "source": "predictions" if args.predictions else "rules",
                    **score(cases, predictions),
                }
            )
        )
