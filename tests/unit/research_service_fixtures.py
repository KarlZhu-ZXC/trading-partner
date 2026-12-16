"""Synthetic records and a per-test, foreign-key-enforced research store."""

from collections.abc import Iterator
from typing import Any

from research_memory_fixtures import NOW, US_INSTRUMENT, _evidence
from sqlalchemy import create_engine, event

from application.services._research_support import ResearchService, UowFactory
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import ResearchSubjectStatus, ResearchSubjectType
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, Evidence, ResearchSubject
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor


def research_services(url: str, *services: type[ResearchService]) -> Iterator[tuple[object, ...]]:
    """Yield requested services in order, followed by their shared test dependencies."""
    engine = create_engine(url)

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection: Any, _record: object) -> None:
        connection.execute("PRAGMA foreign_keys=ON").close()

    clock, ids, redactor = FixedClock(NOW), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory() -> SqlAlchemyResearchUnitOfWork:
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    try:
        instances = (service(factory, clock, ids, redactor) for service in services)
        yield (*instances, factory, clock, ids, engine)
    finally:
        engine.dispose()


def make_subject(
    ids: SequentialIdGenerator, clock: FixedClock, **overrides: Any
) -> ResearchSubject:
    base: dict[str, Any] = {
        "subject_id": ids.new(EntityIdPrefix.SUBJECT),
        "subject_type": ResearchSubjectType.COMPANY,
        "title": "Case",
        "summary": "Summary",
        "status": ResearchSubjectStatus.ACTIVE,
        "primary_instrument_id": US_INSTRUMENT,
        "topic_tags": ("ai",),
        "created_at": clock.now(),
        "updated_at": clock.now(),
        "created_by": "user",
        "archived_at": None,
        "archived_reason": None,
        "linked_subject_ids": (),
        "evidence_ids": (),
        "report_ids": (),
        "event_ids": (),
        "decision_ids": (),
        "schema_version": RESEARCH_SCHEMA_VERSION,
    }
    base.update(overrides)
    return ResearchSubject(**base)


def create_subject(
    factory: UowFactory,
    ids: SequentialIdGenerator,
    clock: FixedClock,
    subject_type: ResearchSubjectType = ResearchSubjectType.COMPANY,
    **overrides: Any,
) -> str:
    subject = make_subject(ids, clock, subject_type=subject_type, **overrides)
    with factory() as uow:
        uow.subjects.add(subject)
        uow.commit()
    return subject.subject_id


def make_evidence(ids: SequentialIdGenerator, **overrides: Any) -> Evidence:
    fields: dict[str, Any] = {
        "evidence_id": ids.new(EntityIdPrefix.EVIDENCE),
        "title": "NVIDIA snapshot",
        "content_text": "price detail",
        "source_name": "mock_us",
        "source_vendor": "mock_us",
        "instrument_ids": (US_INSTRUMENT,),
        "topic_tags": ("us",),
        "recorded_by": "provider:mock_us",
    }
    return _evidence(**(fields | overrides))
