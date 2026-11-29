import json
from datetime import UTC, date, datetime
from types import SimpleNamespace as NS

import pytest
from sqlalchemy import create_engine

from application.dto.valuation import ValuationAssumptionsInput, ValuationSaveInput
from application.services.journal_service import JournalService
from application.services.valuation_service import ValuationService
from conftest import FixedClock, SequentialIdGenerator
from domain.common.enums import JournalEntryType, ResearchSubjectStatus, ResearchSubjectType
from domain.common.errors import IdempotencyConflict
from domain.common.ids import EntityIdPrefix
from domain.research.models import RESEARCH_SCHEMA_VERSION, ResearchSubject
from infrastructure.persistence.research_unit_of_work import SqlAlchemyResearchUnitOfWork
from infrastructure.system.redactor import DefaultSecretRedactor


@pytest.mark.asyncio
async def test_immutable_versions_and_retry_survive_service_restart(migrated_sqlite_url):
    engine = create_engine(migrated_sqlite_url)
    now = datetime(2026, 9, 14, tzinfo=UTC)
    clock, ids, redactor = FixedClock(now), SequentialIdGenerator(), DefaultSecretRedactor()

    def factory():
        return SqlAlchemyResearchUnitOfWork(engine, clock, ids, redactor)

    subject = ResearchSubject(
        subject_id=ids.new(EntityIdPrefix.SUBJECT),
        subject_type=ResearchSubjectType.COMPANY,
        title="Synthetic valuation",
        summary="Test",
        status=ResearchSubjectStatus.ACTIVE,
        primary_instrument_id="equity:US:NVDA",
        topic_tags=(),
        created_at=now,
        updated_at=now,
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
    with factory() as uow:
        uow.subjects.add(subject)
        uow.commit()

    async def get(request):
        period = NS(
            period_start=date(2025, 1, 1),
            period_end=date(2025, 12, 31),
            filed_at=datetime(2026, 2, 1, tzinfo=UTC),
            accession="0000000000-26-000001",
            filing_form="10-K",
            currency="USD",
            line_items=(("eps_diluted", "2.5"),),
        )
        return NS(
            ok=True,
            data=NS(
                instrument_id="equity:US:NVDA",
                income=[period],
                balance_sheet=[
                    NS(**(vars(period) | {"line_items": (("shares_outstanding", "100"),)}))
                ],
                cash_flow=[
                    NS(
                        **(
                            vars(period)
                            | {
                                "line_items": (
                                    ("operating_cash_flow", "150"),
                                    ("capital_expenditure", "50"),
                                )
                            }
                        )
                    )
                ],
            ),
            sources=[NS(name="sec_edgar")],
            request_id="req_synthetic",
            degraded=False,
            warnings=[],
        )

    journal = JournalService(factory, clock, ids, redactor)
    forged = journal.append(
        subject_id=subject.subject_id,
        entry_type=JournalEntryType.NOTE,
        title="Valuation assumption snapshot",
        body_markdown=(
            "# Valuation assumption snapshot\n\n```json\n"
            '{"method":"normalized_diluted_eps_pe_v1"}\n```'
        ),
        authored_by="user",
        confirmed_by="user",
        instrument_ids=("equity:US:NVDA",),
        topic_tags=("  VALUATION_V1  ",),
        related_entity_type=None,
        related_entity_id=None,
        supersedes_journal_id=None,
        idempotency_key="forged-generic-valuation",
    )
    assert not forged.ok
    with factory() as uow:
        assert uow.journal.get_by_idempotency_key("forged-generic-valuation") is None
    service = ValuationService(factory, NS(get_fundamental_statements=get), journal, clock)
    source = await service.prepare(subject.subject_id)
    assumptions = ValuationAssumptionsInput(
        normalization_factor="1",
        normalization_step="0.2",
        pe_multiple="20",
        pe_step="5",
        business_model="operating_company",
        rationale="Synthetic user assumptions",
    )
    request = ValuationSaveInput(
        source_token=source["source_token"],
        assumptions=assumptions,
        idempotency_key="save-one",
        authorization_note="Save these assumptions",
        confirmed=True,
    )
    first = service.save(subject.subject_id, request)
    restarted = ValuationService(factory, NS(get_fundamental_statements=get), journal, clock)
    assert restarted.save(subject.subject_id, request)["version_id"] == first["version_id"]
    with pytest.raises(IdempotencyConflict):
        restarted.save(
            subject.subject_id, request.model_copy(update={"authorization_note": "Different"})
        )
    second_request = request.model_copy(
        update={
            "idempotency_key": "save-two",
            "supersedes_version_id": first["version_id"],
            "assumptions": assumptions.model_copy(update={"rationale": "Second version"}),
        }
    )
    second = service.save(subject.subject_id, second_request)
    history = restarted.history(subject.subject_id)["items"]
    assert len(history) == 2
    assert history[0]["version_id"] == second["version_id"]
    assert history[0]["supersedes_version_id"] == first["version_id"]
    assert history[1]["snapshot"]["assumptions"]["rationale"] == "Synthetic user assumptions"
    dcf_request = ValuationSaveInput.model_validate(
        request.model_dump()
        | {
            "idempotency_key": "save-discounted-cash",
            "assumptions": {
                "method": "operating_cash_less_capex_per_share_dcf_v1",
                "business_model": "operating_company",
                "equity_cash_flow_assumptions_confirmed": True,
                "growth_percent": "0",
                "discount_percent": "10",
                "terminal_percent": "0",
                "rationale": "Synthetic steady-state equity cash flow",
            },
        }
    )
    archived = service.save(subject.subject_id, dcf_request)
    assert restarted.save(subject.subject_id, dcf_request)["version_id"] == archived["version_id"]
    restored = next(
        row
        for row in restarted.history(subject.subject_id)["items"]
        if row["version_id"] == archived["version_id"]
    )
    assert restored["snapshot"]["per_share_value"] == "10.0000"
    assert restored["snapshot"]["cash_source"]["accession"] == "0000000000-26-000001"
    newer = {
        key: value for key, value in restored["snapshot"].items()
        if key not in {"idempotency_hash", "request_digest"}
    } | {
        "method": "synthetic_future_valuation_v2",
        "per_share_value": "123.456789012345",
        "assumptions": {"future_growth_basis": "synthetic"},
        "sensitivity": [{"future_input": "42", "per_share_value": "123.456789012345"}],
    }
    new_archive = journal.append_valuation(
        subject_id=subject.subject_id,
        body_markdown="# Valuation assumption snapshot\n\n```json\n" + json.dumps(newer) + "\n```",
        instrument_id="equity:US:NVDA",
        supersedes_journal_id=archived["version_id"],
        idempotency_key="synthetic-future-archive",
    )
    assert new_archive.ok and new_archive.data is not None
    recovered = {
        row["version_id"]: row for row in restarted.history(subject.subject_id)["items"]
    }
    assert recovered[new_archive.data.journal_id]["snapshot"] == newer
    assert recovered[new_archive.data.journal_id]["supersedes_version_id"] == archived["version_id"]
    assert recovered[archived["version_id"]] == restored
    engine.dispose()
