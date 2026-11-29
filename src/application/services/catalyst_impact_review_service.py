"""Personal outcome impact notes pinned to immutable Agenda and valuation versions."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from application.dto.catalyst_impact_review import CatalystImpactInput
from application.dto.valuation import CashFlowAssumptionsInput, ValuationAssumptionsInput
from application.ports.catalyst_agenda_repository import CatalystAgendaRepository
from application.ports.clock import Clock
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.services.journal_service import JournalService
from domain.catalyst_agenda.enums import AgendaItemStatus
from domain.catalyst_agenda.models import CatalystAgendaVersion
from domain.common.enums import JournalEntryType
from domain.common.errors import DuplicateIdempotencyKey, InputValidationError, TradingPartnerError
from domain.research.models import JournalEntry
from domain.valuation.models import DCF_METHOD, METHOD, calculate_eps_multiple

_HEADER = "# Catalyst outcome impact review\n\n```json\n"
_VALUATION_HEADER = "# Valuation assumption snapshot\n\n```json\n"
_TAG = "catalyst_impact_v1"


def _digest(agenda_item_id: str, request: CatalystImpactInput) -> str:
    # An ordered array is shared with the browser; dates retain their exact wire text.
    values = [
        agenda_item_id,
        request.event_version,
        request.subject_id,
        request.instrument_id,
        request.as_of,
        request.valuation_journal_id,
        request.affected_assumption,
        request.valuation_impact,
        request.review_condition,
        request.authorization_note,
        request.confirmed,
        request.idempotency_key,
    ]
    return hashlib.sha256(
        json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def _key(value: str) -> str:
    return "catalyst-impact:" + hashlib.sha256(value.encode()).hexdigest()


def _json_body(entry: JournalEntry, header: str, tag: str) -> dict[str, Any] | None:
    if entry.entry_type is not JournalEntryType.NOTE or tag not in entry.topic_tags:
        return None
    if not entry.body_markdown.startswith(header) or not entry.body_markdown.endswith("\n```"):
        return None
    try:
        parsed = json.loads(entry.body_markdown[len(header) : -4])
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _visible_valuation_snapshot(entry: JournalEntry, data: dict[str, Any], as_of: datetime) -> bool:
    """Fail closed for malformed/legacy forged source snapshots, without fetching new facts."""
    try:
        if entry.authored_by != "user" or entry.confirmed_by != "user" or entry.created_at > as_of:
            return False
        source = data["source"]
        if not isinstance(source, dict) or set(source) != {
            "instrument_id",
            "source",
            "eps_diluted",
            "currency",
            "unit",
            "share_basis",
            "period_start",
            "period_end",
            "filed_at",
            "accession",
            "filing_form",
            "as_of",
            "shares_outstanding",
            "shares_period_end",
            "request_id",
            "degraded",
            "warning_codes",
        }:
            return False
        instrument = source["instrument_id"]
        if (
            not isinstance(instrument, str)
            or not instrument.startswith("equity:US:")
            or entry.instrument_ids != (instrument,)
            or source["source"] != "sec_edgar"
            or source["currency"] != "USD"
            or source["unit"] != "USD/share"
            or source["share_basis"] != "reported diluted EPS"
            or source["filing_form"] not in {"10-K", "10-K/A"}
            or type(source["degraded"]) is not bool
        ):
            return False
        if any(
            not isinstance(source[key], str) or not source[key].strip()
            for key in (
                "accession",
                "request_id",
                "eps_diluted",
                "period_start",
                "period_end",
                "filed_at",
                "as_of",
            )
        ):
            return False
        start, end = (
            date.fromisoformat(source["period_start"]),
            date.fromisoformat(source["period_end"]),
        )
        filed, captured = (
            datetime.fromisoformat(source["filed_at"]),
            datetime.fromisoformat(source["as_of"]),
        )
        if (
            filed.tzinfo is None
            or filed.utcoffset() is None
            or captured.tzinfo is None
            or captured.utcoffset() is None
            or not 300 <= (end - start).days <= 400
            or end > filed.date()
            or not filed <= captured <= entry.created_at <= as_of
        ):
            return False
        shares = source["shares_outstanding"]
        shares_date = source["shares_period_end"]
        if shares is None:
            if shares_date is not None:
                return False
        elif (
            not isinstance(shares, str)
            or not Decimal(shares).is_finite()
            or Decimal(shares) <= 0
            or not isinstance(shares_date, str)
            or date.fromisoformat(shares_date) > filed.date()
        ):
            return False
        for values in (source["warning_codes"], data["warnings"]):
            if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
                return False
        assumptions = data["assumptions"]
        if not isinstance(assumptions, dict):
            return False
        if data["method"] == DCF_METHOD:
            cash = data["cash_source"]
            if (
                not isinstance(cash, dict)
                or set(cash) != {"accession", "operating_cash_flow", "capital_expenditure"}
                or cash["accession"] != source["accession"]
                or shares_date != source["period_end"]
                or not isinstance(shares, str)
                or not all(isinstance(v, str) for v in cash.values())
            ):
                return False
            calculated = CashFlowAssumptionsInput.model_validate(assumptions).scenario(cash, shares)
        else:
            if any(
                not isinstance(assumptions.get(key), str)
                for key in ("normalization_factor", "normalization_step", "pe_multiple", "pe_step")
            ):
                return False
            calculated = calculate_eps_multiple(
                Decimal(source["eps_diluted"]),
                ValuationAssumptionsInput.model_validate(assumptions).to_domain(),
            )
        if any(key not in data or data[key] != value for key, value in calculated.items()):
            return False
        if (
            data["authored_by"] != "user"
            or data["supersedes_version_id"] != entry.supersedes_journal_id
            or not isinstance(data["authorization_note"], str)
            or not data["authorization_note"].strip()
            or len(data["authorization_note"]) > 1000
        ):
            return False
        return all(
            isinstance(data[key], str) and re.fullmatch(r"[0-9a-f]{64}", data[key])
            for key in ("idempotency_hash", "request_digest")
        )
    except (KeyError, TypeError, ValueError, InvalidOperation, TradingPartnerError):
        return False


class CatalystImpactNotSaved(InputValidationError):
    """Source validation rejected before a Journal append could be dispatched."""


class CatalystImpactReviewService:
    def __init__(
        self,
        repository: CatalystAgendaRepository,
        uow_factory: Callable[[], ResearchUnitOfWork],
        journal: JournalService,
        clock: Clock,
        redactor: SecretRedactor,
    ) -> None:
        self._repository, self._uow, self._journal = repository, uow_factory, journal
        self._clock, self._redactor = clock, redactor

    def _event(self, agenda_item_id: str, version: int, as_of: datetime) -> CatalystAgendaVersion:
        if as_of.tzinfo is None or as_of.utcoffset() is None or as_of > self._clock.now():
            raise InputValidationError("Invalid review cutoff")
        event = next(
            (
                item
                for item in self._repository.list_visible(as_of=as_of)
                if item.agenda_item_id == agenda_item_id and item.version == version
            ),
            None,
        )
        if (
            event is None
            or event.status is not AgendaItemStatus.OCCURRED
            or event.recorded_at > as_of
            or event.source_visible_at > as_of
            or event.outcome_occurred_at is None
            or event.outcome_occurred_at > as_of
        ):
            raise InputValidationError("Exact occurred Agenda version is unavailable")
        if event.subject_id:
            with self._uow() as uow:
                subject = uow.subjects.get(event.subject_id)
                if subject.created_at > as_of:
                    raise InputValidationError("Subject is outside the review cutoff")
        return event

    def _event_snapshot(self, event: CatalystAgendaVersion) -> dict[str, Any]:
        fields = (
            "agenda_item_id",
            "version",
            "subject_id",
            "instrument_id",
            "title",
            "expected_question",
            "outcome_note",
            "outcome_occurred_at",
            "recorded_at",
            "source_visible_at",
            "source_type",
            "source_vendor",
            "source_reference",
            "linked_event_id",
            "linked_report_id",
            "linked_evidence_id",
            "historical_vintage",
        )
        values = {field: getattr(event, field) for field in fields}
        values["status"] = event.status.value
        return self._redacted_json(values)

    def _redacted_json(self, value: dict[str, Any]) -> dict[str, Any]:
        # Redact strings individually so credentials cannot break JSON structure.
        def clean(item: Any) -> Any:
            if isinstance(item, datetime):
                return item.isoformat()
            if isinstance(item, str):
                return self._redactor.redact_text(item)
            if isinstance(item, dict):
                return {key: clean(inner) for key, inner in item.items()}
            if isinstance(item, (list, tuple)):
                return [clean(inner) for inner in item]
            return item

        return {key: clean(item) for key, item in value.items()}

    def _valuation(
        self, entry: JournalEntry, subject_id: str, as_of: datetime
    ) -> dict[str, Any] | None:
        if entry.subject_id != subject_id or entry.created_at > as_of:
            return None
        data = _json_body(entry, _VALUATION_HEADER, "valuation_v1")
        if (
            data is None
            or data.get("method") not in (METHOD, DCF_METHOD)
            or not _visible_valuation_snapshot(entry, data, as_of)
        ):
            return None
        source = data.get("source")
        if not isinstance(source, dict):
            return None
        with self._uow() as uow:
            subject = uow.subjects.get(subject_id)
            if source.get("instrument_id") != subject.primary_instrument_id:
                return None
        return self._redacted_json(
            {
                "journal_id": entry.journal_id,
                "created_at": entry.created_at,
                "supersedes_journal_id": entry.supersedes_journal_id,
                "snapshot": data,
            }
        )

    def context(self, agenda_item_id: str, version: int) -> dict[str, Any]:
        now = self._clock.now()
        event = self._event(agenda_item_id, version, now)
        valuations, history = [], []
        unavailable_valuations = 0
        # A bounded durable scan, explicitly disclosed; never fetches external data.
        entries: list[JournalEntry] = []
        with self._uow() as uow:
            for offset in range(0, 600, 100):
                page = uow.journal.list(
                    subject_id=event.subject_id, as_of=now, limit=100, offset=offset
                )
                entries.extend(page)
                if len(page) < 100:
                    break
        for entry in entries[:500]:
            if entry.subject_id != event.subject_id:
                continue
            if event.subject_id and "valuation_v1" in entry.topic_tags:
                if valuation := self._valuation(entry, event.subject_id, now):
                    valuations.append(valuation)
                else:
                    unavailable_valuations += 1
            data = _json_body(entry, _HEADER, _TAG)
            if data and data.get("event", {}).get("agenda_item_id") == agenda_item_id:
                history.append(self._receipt(entry, data))
        return {
            "event": self._event_snapshot(event),
            "as_of": now.isoformat(),
            "valuation_versions": valuations,
            "unavailable_valuation_count": unavailable_valuations,
            "history": history,
            "history_truncated": len(entries) > 500,
            "execution_effect": False,
        }

    def _receipt(self, entry: JournalEntry, data: dict[str, Any]) -> dict[str, Any]:
        return {
            "journal_id": entry.journal_id,
            "created_at": entry.created_at.isoformat(),
            "authored_by": entry.authored_by,
            "confirmed_by": entry.confirmed_by,
            "request_digest": data["request_digest"],
            "event": data["event"],
            "as_of": data["as_of"],
            "valuation": data["valuation"],
            "user_note": data["user_note"],
            "execution_effect": False,
        }

    def receipt(self, agenda_item_id: str, request: CatalystImpactInput) -> dict[str, Any] | None:
        with self._uow() as uow:
            entry = uow.journal.get_by_idempotency_key(_key(request.idempotency_key))
        if entry is None:
            return None
        data = _json_body(entry, _HEADER, _TAG)
        if data is None or data.get("request_digest") != _digest(agenda_item_id, request):
            raise DuplicateIdempotencyKey("Save key already belongs to different content")
        return self._receipt(entry, data)

    def save(self, agenda_item_id: str, request: CatalystImpactInput) -> dict[str, Any]:
        if existing := self.receipt(agenda_item_id, request):
            return existing
        try:
            event, payload = self._prepare_payload(agenda_item_id, request)
        except TradingPartnerError:
            raise CatalystImpactNotSaved("Review source validation failed before saving") from None
        saved = self._journal.append_catalyst_impact(
            subject_id=event.subject_id,
            body_markdown=_HEADER
            + json.dumps(payload, ensure_ascii=False, sort_keys=True)
            + "\n```",
            instrument_ids=(event.instrument_id,) if event.instrument_id else (),
            idempotency_key=_key(request.idempotency_key),
        )
        if not saved.ok or saved.data is None:
            recovered = self.receipt(agenda_item_id, request)
            if recovered:
                return recovered
            raise InputValidationError("Impact note was not saved")
        recovered = self.receipt(agenda_item_id, request)
        if recovered is None:
            raise InputValidationError("Impact note receipt is unavailable")
        return recovered

    def _prepare_payload(
        self, agenda_item_id: str, request: CatalystImpactInput
    ) -> tuple[CatalystAgendaVersion, dict[str, Any]]:
        as_of = datetime.fromisoformat(request.as_of)
        event = self._event(agenda_item_id, request.event_version, as_of)
        if event.subject_id != request.subject_id or event.instrument_id != request.instrument_id:
            raise InputValidationError("The Agenda scope does not match")
        valuation = None
        if request.valuation_journal_id:
            if not event.subject_id:
                raise InputValidationError("A saved valuation requires the same Subject")
            with self._uow() as uow:
                entry = uow.journal.get(request.valuation_journal_id)
            valuation = self._valuation(entry, event.subject_id, as_of)
            if valuation is None:
                raise InputValidationError("Exact saved valuation is unavailable")
        payload = {
            "format_version": 1,
            "event": self._event_snapshot(event),
            "as_of": request.as_of,
            "valuation": valuation,
            "request_digest": _digest(agenda_item_id, request),
            "user_note": self._redacted_json(
                {
                    "affected_assumption": request.affected_assumption,
                    "valuation_impact": request.valuation_impact,
                    "review_condition": request.review_condition,
                    "authorization_note": request.authorization_note,
                }
            ),
            "execution_effect": False,
        }
        return event, payload
