"""Focused Phase 4A structured Decision Record acceptance tests."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine

from application.services.decision_record_service import DecisionRecordService
from application.services.decision_replay_service import DecisionReplayService
from application.services.review_item_projection import decision_review_attention_items
from conftest import FixedClock, SequentialIdGenerator
from domain.behavior.calculator import BehaviorSummaryCalculator
from domain.common.enums import (
    ConfirmationMode,
    DecisionScenario,
    DecisionType,
    ResearchSubjectStatus,
    ResearchSubjectType,
    ThesisRole,
    ThesisStatus,
)
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, ResearchSubject, Thesis
from domain.trade_plan.enums import TradePlanStatus
from domain.trade_plan.models import TradePlan
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.persistence.trade_plan_repository import SqlAlchemyTradePlanRepository
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.mcp.schemas import DecisionRecordAppendInput

NOW = datetime(2026, 8, 21, 12, tzinfo=UTC)


def _enable_fk(engine: Engine) -> None:
    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: object, _record: object) -> None:
        cursor = dbapi_conn.cursor()  # type: ignore[attr-defined]
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(NOW)


@pytest.fixture
def harness(migrated_sqlite_url: str, clock: FixedClock):  # type: ignore[no-untyped-def]
    engine = create_engine(migrated_sqlite_url)
    _enable_fk(engine)
    ids = SequentialIdGenerator()
    redactor = DefaultSecretRedactor()

    def factory() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    subject_id = ids.new(EntityIdPrefix.SUBJECT)
    thesis_id = ids.new(EntityIdPrefix.THESIS)
    plan_id = ids.new(EntityIdPrefix.TRADE_PLAN)
    subject = ResearchSubject(
        subject_id=subject_id,
        subject_type=ResearchSubjectType.THEME,
        title="Phase 4A Decision fixture",
        summary="Structured Decision Record fixture",
        status=ResearchSubjectStatus.ACTIVE,
        primary_instrument_id=None,
        topic_tags=(),
        created_at=NOW,
        updated_at=NOW,
        created_by="user",
        archived_at=None,
        archived_reason=None,
        linked_subject_ids=(),
        evidence_ids=(),
        report_ids=(),
        event_ids=(),
        decision_ids=(),
        schema_version=RESEARCH_SCHEMA_VERSION,
    )
    thesis = Thesis(
        thesis_id=thesis_id,
        subject_id=subject_id,
        title="Fixture Thesis",
        role=ThesisRole.PRIMARY,
        status=ThesisStatus.DRAFT,
        current_revision_no=1,
        latest_revision_id=ids.new(EntityIdPrefix.REV),
        parent_thesis_id=None,
        rival_thesis_ids=(),
        created_at=NOW,
        updated_at=NOW,
        archived_at=None,
    )
    plan = TradePlan(
        plan_id=plan_id,
        version=1,
        subject_id=subject_id,
        thesis_id=thesis_id,
        instrument_id="equity:US:NVDA",
        status=TradePlanStatus.DRAFT,
        valid_from=NOW - timedelta(days=1),
        valid_until=None,
        currency="USD",
        reference_price=Decimal("100"),
        reference_price_at=NOW,
        target_position_percent=Decimal("5"),
        max_position_percent=Decimal("10"),
        risk_budget_percent=Decimal("1"),
        stop_price=Decimal("90"),
        conditions=(),
        notes="Fixture plan",
        confirmed_by="user",
        created_at=NOW,
        idempotency_key="phase4a-plan-fixture",  # gitleaks:allow - synthetic fixture
    )
    with factory() as uow:
        uow.subjects.add(subject)
        uow.theses.add(thesis)
        uow.trade_plans.append(plan)
        uow.commit()

    yield DecisionRecordService(factory, clock, ids, redactor), factory, subject_id, plan_id
    engine.dispose()


def _append_kwargs(subject_id: str, **overrides: object) -> dict[str, object]:
    value: dict[str, object] = {
        "subject_id": subject_id,
        "decision_type": DecisionType.NO_ACTION,
        "title": "Wait for confirmation",
        "rationale": "No new structure; wait for the planned condition.",
        "decided_at": NOW,
        "decided_by": "user",
        "confirmation_mode": ConfirmationMode.NORMAL,
        "primary_instrument_id": None,
        "thesis_revision_ids": (),
        "evidence_ids": (),
        "report_ids": (),
        "supersedes_decision_id": None,
        "position_context_snapshot_id": None,
        "idempotency_key": "phase4a-decision",
    }
    value.update(overrides)
    return value


def test_structured_decision_roundtrip_and_plan_scope(harness) -> None:  # type: ignore[no-untyped-def]
    service, factory, subject_id, plan_id = harness
    due = NOW + timedelta(days=2)
    result = service.append(
        **_append_kwargs(
            subject_id,
            strategy_code="strategy_v1",
            strategy_version="1",
            scenario=DecisionScenario.SIDEWAYS,
            trade_plan_id=plan_id,
            trade_plan_version=1,
            review_due_at=due,
        )
    )
    assert result.ok and result.data is not None
    assert result.data.strategy_code == "strategy_v1"
    assert result.data.strategy_version == "1"
    assert result.data.scenario == DecisionScenario.SIDEWAYS
    assert result.data.trade_plan_id == plan_id
    assert result.data.trade_plan_version == 1
    assert result.data.review_due_at == due

    with factory() as uow:
        stored = uow.decisions.get(result.data.decision_id)
    assert stored.strategy_code == "strategy_v1"
    assert stored.scenario is DecisionScenario.SIDEWAYS
    assert stored.trade_plan_id == plan_id
    assert stored.review_due_at == due


def test_structured_fields_participate_in_idempotency(harness) -> None:  # type: ignore[no-untyped-def]
    service, _factory, subject_id, _plan_id = harness
    first = service.append(
        **_append_kwargs(
            subject_id,
            strategy_code="strategy_v1",
            strategy_version="1",
            scenario=DecisionScenario.SIDEWAYS,
        )
    )
    assert first.ok
    conflict = service.append(
        **_append_kwargs(
            subject_id,
            strategy_code="strategy_v1",
            strategy_version="1",
            scenario=DecisionScenario.PULLBACK,
        )
    )
    assert not conflict.ok
    assert conflict.errors[0].code == "DUPLICATE_IDEMPOTENCY_KEY"


def test_normal_no_action_and_strict_intent_are_accepted(harness) -> None:  # type: ignore[no-untyped-def]
    service, _factory, subject_id, _plan_id = harness
    normal = service.append(**_append_kwargs(subject_id, idempotency_key="normal-no-action"))
    assert normal.ok
    strict = service.append(
        **_append_kwargs(
            subject_id,
            decision_type=DecisionType.INITIATE_INTENT,
            confirmation_mode=ConfirmationMode.STRICT_REVIEW,
            idempotency_key="strict-intent",
        )
    )
    assert strict.ok


def test_waiting_without_a_trade_can_finish_its_explicit_review(harness, clock: FixedClock) -> None:
    service, factory, subject_id, _ = harness
    due = NOW + timedelta(days=2)
    original = service.append(**_append_kwargs(subject_id, review_due_at=due))
    assert original.ok and original.data
    original_id = original.data.decision_id

    with factory() as uow:
        assert uow.decisions.list_review_due(now=NOW, subject_id=subject_id) == ()
        reminder, = decision_review_attention_items(
            uow.decisions.list_review_due(now=due, subject_id=subject_id)
        )
        assert reminder["source_ref"] == original_id
        assert reminder["due_at"] == due.isoformat()

    clock.set(due)
    followup = service.append(**_append_kwargs(
        subject_id,
        title="Keep waiting for the stated condition",
        decided_at=due,
        supersedes_decision_id=original_id,
        idempotency_key="due-followup",
    ))
    assert followup.ok and followup.data
    assert followup.data.review_due_at is None and followup.data.trade_plan_id is None
    assert followup.data.execution_effect is False
    with factory() as uow:
        assert uow.decisions.list_review_due(now=due, subject_id=subject_id) == ()
        records = uow.decisions.list_by_subject(subject_id)
    behavior = BehaviorSummaryCalculator().calculate((), records)
    completion = behavior.no_action_review_completion
    assert (completion.numerator, completion.denominator) == (1, 1)
    evidence, = behavior.no_action_review_sources
    assert evidence.follow_up_decision_id == followup.data.decision_id
    assert behavior.win_rate.denominator == 0 and behavior.win_rate.value is None


def test_invalid_scenario_and_plan_pair_fail_at_schema_boundary() -> None:
    base = {
        "case_id": "case_00000000-0000-7000-8000-000000000001",
        "decision_type": DecisionType.NO_ACTION,
        "title": "Wait",
        "rationale": "Wait",
        "decided_at": NOW,
        "decided_by": "user",
        "confirmation_mode": ConfirmationMode.NORMAL,
        "idempotency_key": "schema-decision",
    }
    with pytest.raises(ValueError):
        DecisionRecordAppendInput.model_validate({**base, "scenario": "UNKNOWN"})
    with pytest.raises(ValueError):
        DecisionRecordAppendInput.model_validate(
            {**base, "trade_plan_id": "trade_plan_00000000-0000-7000-8000-000000000001"}
        )
    with pytest.raises(ValueError):
        DecisionRecordAppendInput.model_validate(
            {**base, "review_due_at": datetime(2026, 8, 21, 12)}
        )


def test_plan_from_another_subject_fails_closed(harness) -> None:  # type: ignore[no-untyped-def]
    service, _factory, _subject_id, plan_id = harness
    other_subject_id = "case_00000000-0000-7000-8000-000000000999"
    # The domain service reaches the versioned plan repository before writing;
    # use a missing Subject only to prove that an unrelated plan is not guessed.
    result = service.append(
        **_append_kwargs(
            other_subject_id,
            trade_plan_id=plan_id,
            trade_plan_version=1,
            idempotency_key="cross-subject-plan",
        )
    )
    assert not result.ok
    assert result.errors[0].code in {"INVALID_RESEARCH_LINK", "INVESTMENT_CASE_NOT_FOUND"}


def test_decision_can_only_bind_a_plan_available_at_decision_time(harness, clock) -> None:
    service, factory, subject_id, plan_id = harness
    later = NOW + timedelta(microseconds=1)
    with factory() as uow:
        plan = uow.trade_plans.get_version(plan_id, 1)
        assert plan is not None
        uow.trade_plans.append(replace(
            plan, version=2, reference_price_at=later, idempotency_key="new-reference-price",
        ))
        uow.commit()
    clock.set(NOW + timedelta(days=1))
    args = _append_kwargs(subject_id, trade_plan_id=plan_id, trade_plan_version=2)
    rejected = service.append(**args)
    assert not rejected.ok
    assert rejected.errors[0].code == "INVALID_RESEARCH_LINK"
    with factory() as uow:
        assert uow.decisions.list_by_subject(subject_id) == ()
    accepted = service.append(**{**args, "decided_at": later})
    assert accepted.ok and accepted.data.trade_plan_version == 2


def test_decision_replay_reads_only_pinned_plan_version_without_writes(
    harness,
    monkeypatch: pytest.MonkeyPatch,  # type: ignore[no-untyped-def]
) -> None:
    service, factory, subject_id, plan_id = harness
    decision = service.append(
        **_append_kwargs(subject_id, trade_plan_id=plan_id, trade_plan_version=1)
    )
    assert decision.ok and decision.data is not None
    with factory() as uow:
        original = uow.trade_plans.get_version(plan_id, 1)
        assert original is not None
        uow.trade_plans.append(
            replace(
                original,
                version=2,
                reference_price=Decimal("250"),
                reference_price_at=NOW + timedelta(days=1),
                created_at=NOW + timedelta(days=1),
                notes="Newer plan must not replace the reviewed plan",
                idempotency_key="later-synthetic-plan-version",
            )
        )
        uow.commit()
    with factory() as uow:
        assert uow.trade_plans.get_current(plan_id).version == 2

    calls: list[tuple[str, int]] = []
    statements: list[str] = []
    original_get_version = SqlAlchemyTradePlanRepository.get_version

    def exact_read(
        repository: SqlAlchemyTradePlanRepository, requested_id: str, version: int
    ) -> TradePlan | None:
        calls.append((requested_id, version))
        return original_get_version(repository, requested_id, version)

    def forbidden(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Historical replay must not read current Plans or commit writes")

    def capture(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        statements.append(statement)

    monkeypatch.setattr(SqlAlchemyTradePlanRepository, "get_version", exact_read)
    monkeypatch.setattr(SqlAlchemyTradePlanRepository, "get_current", forbidden)
    monkeypatch.setattr(SqlAlchemyTradePlanRepository, "get_current_by_subject", forbidden)
    monkeypatch.setattr(SqlAlchemyResearchUnitOfWork, "commit", forbidden)
    event.listen(Engine, "before_cursor_execute", capture)
    try:
        replay = DecisionReplayService(factory, FixedClock(NOW + timedelta(days=2))).get(
            subject_id, decision.data.decision_id
        )
    finally:
        event.remove(Engine, "before_cursor_execute", capture)

    assert calls == [(plan_id, 1)]
    assert replay.coverage["trade_plan"] == "COMPLETE"
    assert replay.trade_plan is not None
    assert replay.trade_plan.version == 1
    assert replay.trade_plan.notes == "Fixture plan"
    assert replay.trade_plan.reference_price == Decimal("100")
    assert not replay.revisions  # The pinned Plan needs no selected Thesis revision.
    assert statements and all(
        statement.lstrip().upper().startswith(("SELECT", "PRAGMA")) for statement in statements
    )
