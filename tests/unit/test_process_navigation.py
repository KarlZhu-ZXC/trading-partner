from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from test_investment_process import annotation, decision

from application.dto.activity_annotations import ActivityAnnotationDTO
from application.dto.research_memory import DecisionRecordDTO
from interfaces.console.api import app
from interfaces.console.process_navigation import TTL_SECONDS, ReadingRange, ReadingSessions

BASE = "/api/investment-process/sessions"
NOTES = {
    "mode": "notes",
    "subject_id": "",
    "subjects": [],
    "instruments": [],
    "search": "synthetic only",
    "sort": "oldest",
}
ANCHORS = [{"kind": "note", "note_revision_id": f"revision_{n}"} for n in range(2)]


def test_reading_ranges_restore_exact_order_and_original_expiry_after_restart(tmp_path: Path):
    now = [1]
    directory = tmp_path / "ranges"
    sessions = ReadingSessions(directory, lambda: now[0])
    value = ReadingRange.model_validate({"scope": NOTES, "anchors": ANCHORS})
    first = sessions.add(value)
    now[0] += 1
    restarted = ReadingSessions(directory, lambda: now[0])
    assert restarted.get(first) == value
    assert directory.stat().st_mode & 0o077 == 0
    assert (directory / first).stat().st_mode & 0o077 == 0
    now[0] = 1 + TTL_SECONDS
    assert restarted.get(first) is None
    assert not (directory / first).exists()
    for _ in range(24):
        now[0] += 1
        last = sessions.add(value)
    oldest = min(directory.iterdir(), key=lambda path: path.stat().st_mtime).name
    now[0] += 1
    newest = restarted.add(value)
    assert sessions.get(oldest) is None and sessions.get(last) == value
    sessions.discard(newest)
    assert restarted.get(newest) is None


def test_reading_range_rejects_incompatible_scope_and_duplicate_items():
    with pytest.raises(ValidationError):
        ReadingRange.model_validate({"scope": NOTES | {"accounts": ["a"]}, "anchors": ANCHORS})
    with pytest.raises(ValidationError):
        ReadingRange.model_validate({"scope": NOTES, "anchors": ANCHORS * 2})
    with pytest.raises(ValidationError):
        ReadingRange.model_validate(
            {
                "scope": NOTES,
                "anchors": [
                    {
                        "kind": "activity",
                        "provider": "schwab",
                        "account_ref": "synthetic",
                        "provider_transaction_id": "one",
                    }
                ],
            }
        )


@pytest.mark.asyncio
async def test_loopback_navigation_and_receipt_recovery_are_scoped_and_passive(
    monkeypatch, tmp_path
):
    receipts = Mock()
    receipts.decisions.recorded_request.return_value = DecisionRecordDTO.from_domain(
        decision(
            strategy_code="synthetic_playbook", strategy_version="journal_synthetic_v2",
            external_note_revision_id="external_note_revision_00000000-0000-7000-8000-000000000001",
        )
    )
    key = "console-execution-review:00000000-0000-4000-8000-000000000001"
    receipts.activity_annotations.recorded_request.return_value = ActivityAnnotationDTO.from_domain(
        annotation(idempotency_key=key)
    )
    monkeypatch.setattr(
        app.state,
        "container",
        NS(services=receipts, settings=NS(paths=NS(data=tmp_path))),
        raising=False,
    )
    monkeypatch.setattr(app.state, "console_session_token", "temporary-test-token", raising=False)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1") as client:
        fields = {"scope": NOTES, "anchors": ANCHORS}
        assert (await client.post(BASE, json=fields)).status_code == 403
        client.headers["X-Trading-Partner-Console-Token"] = "temporary-test-token"
        posted = await client.post(BASE, json=fields)
        session = posted.json()["session_id"]
        assert len(session) == 32
        read = await client.post(f"{BASE}/{session}/read")
        assert read.json() == {"session_id": session, **fields}
        assert read.headers["cache-control"] == "no-store"
        await client.post(f"{BASE}/{session}/close")
        assert (await client.post(f"{BASE}/{session}/read")).status_code == 404
        url = "/api/investment-process/receipts/read"
        assert (await client.post(url, json={"request_id": "another-tool"})).status_code == 422
        decision_key = key.replace("console-execution-review:", "console-journal-decision-")
        for attempt in (decision_key, key):
            response = await client.post(url, json={"request_id": attempt})
            data = response.json()
            assert data["request_id"] == attempt and data["status"] == "RECORDED"
            assert {"note", "rationale", "authorization_note"}.isdisjoint(data["receipt"])
            if attempt == decision_key:
                assert data["receipt"]["strategy_code"] == "synthetic_playbook"
                assert data["receipt"]["strategy_version"] == "journal_synthetic_v2"
            else:
                from hashlib import sha256

                note = receipts.activity_annotations.recorded_request.return_value.note or ""
                assert data["receipt"]["note_sha256"] == sha256(
                    f"{key}\n{note}".encode()
                ).hexdigest()
            assert response.headers["cache-control"] == "no-store"
        saved_decision = receipts.decisions.recorded_request.return_value
        review = receipts.external_note_reviews.get_for_revision.return_value
        review.subject_id = saved_decision.subject_id
        review.model_dump.return_value = {"review_id": "external_note_review_exact"}
        fields = {"request_id": decision_key, "include_observation_review": True}
        response = await client.post(url, json=fields)
        verified = response.json()
        assert verified["observation_review"] == {"review_id": "external_note_review_exact"}
        receipts.external_note_reviews.get_for_revision.assert_called_once_with(
            saved_decision.external_note_revision_id,
        )
        review.subject_id = "case_other"
        assert (await client.post(url, json=fields)).json()["observation_review"] is None
        receipts.external_note_reviews.get_for_revision.side_effect = RuntimeError(
            "Private failure detail"
        )
        partial = await client.post(url, json=fields)
        assert partial.json() == {**verified, "observation_review": None}
        assert partial.status_code == 200 and partial.headers["cache-control"] == "no-store"
        assert "Private failure detail" not in partial.text
        receipts.activity_annotations.recorded_request.return_value = None
        assert (await client.post(url, json={"request_id": key})).json()["status"] == "NOT_FOUND"
    receipts.activity_annotations.append_revision.assert_not_called()
    receipts.decisions.record_decision.assert_not_called()
