from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine
from test_fill_cycle_review import BUY, NOW, anchor

from application.dto.activity_reason import ActivityReasonInput
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_reason_service import ActivityReasonService
from application.services.activity_review_service import ActivityReviewService
from application.services.journal_service import JournalService
from domain.common.enums import JournalEntryType
from domain.common.errors import DataContractError
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor


def test_exact_optional_feedback_replay_conflict_recall_and_retraction(migrated_sqlite_url):
    current = NOW
    clock = SimpleNamespace(now=lambda: current)
    ids, redactor = Uuid7IdGenerator(), DefaultSecretRedactor()
    engine = create_engine(migrated_sqlite_url)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    ledger.append_many((BUY,))
    coordinator = AccountTransactionCoordinator(
        {}, ledger, SqlAlchemyAccountSnapshotRepository(engine), clock, ids, redactor,
    )

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    journal = JournalService(factory, clock, ids, redactor)
    reasons = ActivityReasonService(ledger, factory, journal, clock)
    reader = ActivityReviewService(
        ledger,
        coordinator,
        SqlAlchemyAccountSnapshotRepository(engine),
        clock,
        reasons=reasons,
    )
    try:
        row = reader.read()["actions"][0]
        assert row["reason"] is None
        payload = dict(
            anchor=anchor(),
            fingerprint=row["fingerprint"],
            expected_version_id=None,
            request_id=f"activity-{uuid4()}",
            purpose="HEDGE",
            confirmed_by="user",
            authorization_note="Confirm this reason for the selected saved fill.",
        )
        with pytest.raises(ValidationError):
            ActivityReasonInput.model_validate(payload)
        body = ActivityReasonInput.model_validate(
            {**payload, "confirmation": "save_activity_reason"}
        )
        with pytest.raises(DataContractError):
            reasons.save(body.model_copy(update={"fingerprint": "f" * 64}))
        receipt = reasons.save(body)
        assert reasons.save(body) == receipt
        with pytest.raises(DataContractError):
            reasons.save(body.model_copy(update={"purpose": "RETRY"}))
        later = replace(BUY, occurred_at=NOW + timedelta(hours=2), provider_transaction_id="next")
        ledger.append_many((later, replace(later, account_ref="other")))
        current = NOW + timedelta(hours=3)
        actions = reader.read()["actions"]
        follow = next(
            a
            for a in actions
            if a["account_ref"] == BUY.account_ref and a["provider_transaction_id"] == "next"
        )
        assert follow["previous_reason"]["version_id"] == receipt["version_id"]
        assert all("previous_reason" not in a for a in actions if a["account_ref"] == "other")
        assert all(not a.get("annotations") for a in actions)
        withdrawn = reasons.save(
            body.model_copy(
                update={
                    "expected_version_id": receipt["version_id"],
                    "purpose": "WITHDRAWN",
                    "request_id": f"activity-{uuid4()}",
                }
            )
        )
        assert withdrawn["version_id"] != receipt["version_id"]
        assert all("previous_reason" not in a for a in reader.read()["actions"])
        attempted = journal.append(
            subject_id=None,
            entry_type=JournalEntryType.NOTE,
            title="Forged",
            body_markdown="x",
            authored_by="user",
            confirmed_by="user",
            instrument_ids=(),
            topic_tags=("Activity_Reason_V1",),
            related_entity_type=None,
            related_entity_id=None,
            supersedes_journal_id=None,
            idempotency_key="forged",
        )
        assert not attempted.ok
    finally:
        engine.dispose()
