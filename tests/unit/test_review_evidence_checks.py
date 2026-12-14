"""Anonymous inputs cannot grant authority or establish a real investment return."""
from pathlib import Path

import pytest


def test_two_sided_cash_and_as_of_evidence(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    from evaluate_review_evidence import Evidence

    now = "2026-01-05T12:00:00Z"
    a = dict(account="one", receipt="a", link="joint", at=now, observed=now,
             amount="10", currency="USD")
    b = dict(a, account="two", receipt="b", amount="70", currency="CNY")
    rate = dict(source="USD", target="CNY", target_per_source="7", receipt="c",
                at=now, observed=now)
    pair = dict(debit=a, credit=b, exchange=rate, start="2026-01-01T00:00:00Z", end=now,
                cutoff=now)
    for change, status in (
        ({}, "BALANCED"), ({"exchange": None}, "UNVERIFIED_FX"),
        ({"exchange": dict(rate, observed="2026-01-05T12:00:00.000001Z")}, "UNVERIFIED_FX"),
        ({"credit": dict(b, link=None)}, "UNVERIFIED_LINK"),
        ({"credit": dict(b, amount="69.99")}, "UNEXPLAINED_DIFFERENCE"),
        ({"credit": dict(b, account="one")}, "UNVERIFIED_LINK"),
        ({"start": now}, "UNVERIFIED_WINDOW"),
    ):
        result = Evidence.model_validate({"transfers": [pair | change]}).report()
        assert result["transfer_checks"] == {status: 1}
        assert result["combined_return"] is None and not result["execution_effect"]
        assert result["workflows"]["fill"] is None
    duplicate = Evidence.model_validate({"transfers": [pair, pair]}).report()
    assert duplicate["transfer_checks"] == {"REUSED_EVIDENCE": 2}


def test_no_duplicate_samples_or_bypass_for_new_source(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    from evaluate_review_evidence import Evidence

    gap = dict(category="valuation", sample="a", licensed=True, independently_checked=True,
               replayed_correction=True)
    for second, expected in ((gap, False), (dict(gap, sample="b", licensed=False), False),
                             (dict(gap, sample="b"), True)):
        data = Evidence.model_validate({"gaps": [gap, second]})
        assert data.report()["source_gaps"][0]["review_candidate"] is expected


def test_abstentions_and_run_binding(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    from evaluate_activity_language import comparison

    cases = [["测试", ""], ["我昨天加仓了", "ADD:SELF_REPORTED"]]
    run = {"predictions": {"0": [], "1": ["ADD:SELF_REPORTED"]}, "elapsed_ms": 2}
    abstain = dict(run, predictions={"0": None, "1": None})
    report = {"corpus_sha256": "example", "runs": {"rules": run, "hybrid": run, "model": abstain}}
    result = comparison(cases, report, "example")
    assert result["model"]["exact"] == 0 and result["model"]["abstentions"] == 2
    assert result["model"]["missed_actions"] == 1 and result["model"]["cost_usd"] is None
    with pytest.raises(ValueError):
        comparison(cases, report, "different")
    with pytest.raises(ValueError, match="held-out"):
        comparison([[" 今天在观察买入区域。", "ADD:OBSERVATION"], cases[1]], report, "example")
