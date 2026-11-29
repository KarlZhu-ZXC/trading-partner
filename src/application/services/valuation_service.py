"""User-requested SEC source snapshots and immutable valuation assumption Journal versions."""

from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from threading import RLock
from typing import Any

from application.dto.us_research import FundamentalGetStatementsInput, USGetFilingsInput
from application.dto.valuation import (
    CashFlowAssumptionsInput,
    CommonBookAssumptionsInput,
    ReitFfoAssumptionsInput,
    ValuationCalculateInput,
    ValuationFilingComparisonInput,
    ValuationPriceComparisonInput,
    ValuationSaveInput,
    ValuationSourceInput,
)
from application.ports.clock import Clock
from application.ports.research_unit_of_work import ResearchUnitOfWork
from application.services.journal_service import JournalService
from application.services.us_research_tool_coordinator import USResearchToolCoordinator
from domain.common.errors import DataContractError, IdempotencyConflict, TradingPartnerError
from domain.us_research.enums import USFilingForm, USStatementFrequency
from domain.valuation.filing_basis import FilingShareBasis, ReportedSplit, consistent_split
from domain.valuation.models import (
    INSURANCE_EX_AOCI_METHOD,
    REIT_FFO_METHOD,
    calculate_common_book,
    calculate_eps_multiple,
    calculate_reported_multiple,
)

_HEADER = "# Valuation assumption snapshot\n\n```json\n"
_BOOK_PURPOSES = {"bank_book", "insurance_book"}
FilingBasisReader = Callable[
    [str, str, date, date, Decimal, Decimal], Awaitable[FilingShareBasis | None]
]
FilingFfoReader = Callable[[str, str, date, datetime], Awaitable[dict[str, str] | None]]
PreferredAbsenceReader = Callable[[str, str, date, Decimal, Decimal], Awaitable[str | None]]
TradingBasisReader = Callable[[str, ReportedSplit, datetime], Awaitable[dict[str, object] | None]]
PriceComparisonReader = Callable[[str, date, date, datetime], Awaitable[dict[str, object]]]


class ValuationService:
    def __init__(
        self,
        research_uow_factory: Callable[[], ResearchUnitOfWork],
        statements: USResearchToolCoordinator,
        journal: JournalService,
        clock: Clock,
        *,
        read_filing_basis: FilingBasisReader | None = None,
        read_filing_ffo: FilingFfoReader | None = None,
        read_preferred_absence: PreferredAbsenceReader | None = None,
        read_trading_basis: TradingBasisReader | None = None,
        compare_prices: PriceComparisonReader | None = None,
    ) -> None:
        self._uow = research_uow_factory
        self._statements = statements
        self._journal = journal
        self._clock = clock
        self._read_filing_basis = read_filing_basis
        self._read_filing_ffo = read_filing_ffo
        self._read_preferred_absence = read_preferred_absence
        self._read_trading_basis = read_trading_basis
        self._compare_prices = compare_prices
        # Server-owned, expiring facts. A client can select but cannot edit them.
        self._sources: dict[str, dict[str, Any]] = {}
        self._lock = RLock()

    def _instrument(self, subject_id: str) -> str:
        with self._uow() as uow:
            subject = uow.subjects.get(subject_id)
            if subject is None or not subject.primary_instrument_id:
                raise DataContractError("A Research Subject with a US equity is required")
            instrument = subject.primary_instrument_id
        if not instrument.startswith("equity:US:"):
            raise DataContractError("Valuation supports US ordinary equities only")
        return instrument

    @staticmethod
    def _cutoff(through: date | None, now: datetime) -> datetime:
        if through is None:
            return now
        if through >= now.astimezone(UTC).date():
            raise DataContractError("Historical filing cutoff must be a completed UTC date")
        # Company Facts supplies filed dates, visible by the next UTC midnight.
        return datetime.combine(through, time.min, UTC) + timedelta(days=1)

    async def _read_filing(
        self, instrument: str, selection: ValuationSourceInput, as_of: datetime,
    ) -> tuple[dict[str, Any], dict[str, str] | None]:
        period_end, through = selection.period_end, selection.filings_through
        response = await self._statements.get_fundamental_statements(
            FundamentalGetStatementsInput(
                instrument_id=instrument, frequency=USStatementFrequency.ANNUAL,
                limit=5 if period_end is not None else 4, as_of=as_of,
            )
        )
        if not response.ok or response.data is None:
            raise DataContractError("Annual statements unavailable; no assumptions were filled")
        if response.data.instrument_id != instrument or not any(
            source.name == "sec_edgar" for source in response.sources
        ):
            raise DataContractError(
                "A SEC-filed annual source is required; fallback is unsupported"
            )
        eligible = [
            p
            for p in response.data.income
            if (
                p.filed_at is not None
                and p.filed_at <= as_of
                and p.period_start is not None
                and (period_end is None or p.period_end == period_end)
                and p.period_end <= p.filed_at.date()
                and 300 <= (p.period_end - p.period_start).days <= 400
                and p.accession
                and p.filing_form in {"10-K", "10-K/A"}
                and p.currency == "USD"
            )
        ]
        if not eligible:
            if period_end is not None:
                raise DataContractError("No eligible SEC annual filing for this period and cutoff")
            raise DataContractError(
                "Missing visible annual SEC filing, publication time or USD basis"
            )
        period = max(eligible, key=lambda p: (p.period_end, p.filed_at, p.accession))
        income = dict(period.line_items)
        eps, net_income = income.get("eps_diluted"), income.get("net_income")
        balance = next(
            (
                p
                for p in response.data.balance_sheet
                if p.accession == period.accession
                and p.period_end == period.period_end
                and p.filed_at == period.filed_at
                and p.filing_form == period.filing_form
                and p.currency == period.currency
            ),
            None,
        )
        shares = dict(balance.line_items).get("shares_outstanding") if balance else None
        cash_flow = next(
            (
                row
                for row in response.data.cash_flow
                if row.accession == period.accession
                and row.period_start == period.period_start
                and row.period_end == period.period_end
                and row.filing_form == period.filing_form
                and row.filed_at == period.filed_at
                and row.currency == "USD"
            ),
            None,
        )
        cash_source: dict[str, str] | None = None
        if cash_flow and shares and period.accession:
            lines = dict(cash_flow.line_items)
            ocf, capex = lines.get("operating_cash_flow"), lines.get("capital_expenditure")
            capex_concept = "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment"
            if capex is None:
                capex = lines.get("productive_asset_purchases")
                capex_concept = "us-gaap:PaymentsToAcquireProductiveAssets"
            if (
                ocf is not None
                and capex is not None
                and Decimal(ocf) > Decimal(capex) >= 0
                and Decimal(shares) >= 1
            ):
                cash_source = {
                    "operating_cash_flow": str(ocf),
                    "capital_expenditure": str(capex),
                    "capital_expenditure_concept": capex_concept,
                    "accession": period.accession,
                }
        fact: dict[str, Any] = {
            "instrument_id": instrument,
            "source": "sec_edgar",
            "eps_diluted": str(eps) if eps is not None else None,
            "currency": "USD",
            "unit": "USD/share",
            "share_basis": "reported diluted EPS",
            "period_start": str(period.period_start),
            "period_end": str(period.period_end),
            "filed_at": period.filed_at.isoformat() if period.filed_at else None,
            "accession": period.accession,
            "filing_form": period.filing_form,
            "as_of": as_of.isoformat(),
            **({"filings_through": through.isoformat()} if through else {}),
            "shares_outstanding": str(shares) if shares is not None else None,
            "shares_period_end": str(balance.period_end)
            if shares is not None and balance else None,
            "net_income": str(net_income) if net_income is not None else None,
            "request_id": response.request_id,
            "degraded": response.degraded,
            "warning_codes": [w.code for w in response.warnings],
        }
        if selection.purpose in _BOOK_PURPOSES:
            if balance is None:
                raise DataContractError(
                    f"No matched SEC balance sheet for the annual filing ended {period.period_end}"
                )
            lines = dict(balance.line_items)
            parent = lines.get("parent_stockholders_equity")
            common = lines.get("common_shares_outstanding")
            preferred = lines.get("preferred_stock_carrying_amount")
            concept = "us-gaap:PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount"
            if preferred is None:
                preferred = lines.get("preferred_stock_paid_in_capital")
                concept = "us-gaap:PreferredStockIncludingAdditionalPaidInCapital"
            preferred_shares = lines.get("preferred_shares_outstanding")
            no_preferred = preferred_shares == 0
            evidence_url = None
            if preferred is None and no_preferred:
                preferred = Decimal(0)
                concept = "us-gaap:PreferredStockSharesOutstanding"
            if (
                preferred is None and preferred_shares is None and parent is not None
                and common is not None and selection.purpose == "insurance_book"
                and self._read_preferred_absence is not None and period.filing_form == "10-K"
                and period.accession is not None
            ):
                try:
                    evidence_url = await self._read_preferred_absence(
                        instrument, period.accession, period.period_end,
                        Decimal(parent), Decimal(common),
                    )
                except TradingPartnerError:
                    evidence_url = None
                if evidence_url is not None:
                    preferred = Decimal(0)
                    concept = "SEC 10-K Exhibit 4.1 · No preferential shares"
            if parent is None or preferred is None or common is None:
                missing = [
                    field for field, value in (
                        ("parent stockholders' equity", parent),
                        ("preferred stock carrying amount or explicit zero preferred shares",
                         preferred),
                        ("period-end common shares outstanding", common),
                    ) if value is None
                ]
                raise DataContractError(
                    f"SEC filing ended {period.period_end} is missing " + ", ".join(missing)
                )
            if not (
                all(Decimal(value).is_finite() for value in (parent, preferred, common))
                and Decimal(parent) > Decimal(preferred) >= 0
                and Decimal(common) >= 1 and (not no_preferred or Decimal(preferred) == 0)
            ):
                raise DataContractError(
                    "Invalid or conflicting common-book amounts in the SEC filing "
                    f"ended {period.period_end}"
                )
            fact["share_basis"] = "reported period-end common shares"
            book = {
                "parent_stockholders_equity": str(parent),
                "preferred_stock_carrying_amount": str(preferred),
                "preferred_stock_concept": concept,
                "common_shares_outstanding": str(common),
            }
            if evidence_url is not None:
                book["preferred_stock_evidence_url"] = evidence_url
            aoci = lines.get("accumulated_other_comprehensive_income")
            if (
                selection.purpose == "insurance_book"
                and aoci is not None
                and Decimal(aoci).is_finite()
            ):
                book["accumulated_other_comprehensive_income"] = str(aoci)
            fact["book_source"] = book
        return fact, cash_source

    async def compare_filings(
        self, subject_id: str, request: ValuationFilingComparisonInput,
    ) -> dict[str, Any]:
        instrument = self._instrument(subject_id)
        now = self._clock.now()
        through = (request.earlier_through, request.later_through)
        cutoffs = tuple(self._cutoff(day, now) for day in through)

        async def read(day: date, cutoff: datetime) -> dict[str, Any]:
            try:
                source, _ = await self._read_filing(
                    instrument,
                    ValuationSourceInput(period_end=request.period_end, filings_through=day),
                    cutoff,
                )
            except TradingPartnerError:
                source = None
            return {"filings_through": day.isoformat(), "source": source}

        earlier, later = await asyncio.gather(*(
            read(day, cutoff) for day, cutoff in zip(through, cutoffs, strict=True)
        ))
        left, right = earlier["source"], later["source"]
        basis = "UNAVAILABLE"
        split_evidence = None
        if left is not None and right is not None:
            basis = "SAME_REPORTED_FILING" if all(
                left[key] == right[key] for key in (
                    "accession", "filed_at", "filing_form", "period_start",
                    "eps_diluted", "net_income", "shares_outstanding",
                )
            ) else "UNVERIFIED"
            if basis == "UNVERIFIED":
                split_evidence = await self._documented_split(instrument, left, right)
                if split_evidence:
                    basis = "DOCUMENTED_SPLIT"
        return {
            "instrument_id": instrument, "period_end": request.period_end.isoformat(),
            "earlier": earlier, "later": later, "share_basis": basis,
            **({"split_evidence": split_evidence} if split_evidence else {}),
        }

    async def _documented_split(
        self, instrument: str, left: dict[str, Any], right: dict[str, Any],
    ) -> dict[str, object] | None:
        reader = self._read_filing_basis
        if (
            reader is None or left["accession"] == right["accession"]
            or left["period_start"] != right["period_start"]
            or left["net_income"] is None or left["net_income"] != right["net_income"]
            or any(side[key] is None for side in (left, right)
                   for key in ("eps_diluted", "shares_outstanding"))
        ):
            return None
        period_start = date.fromisoformat(left["period_start"])
        period_end = date.fromisoformat(left["period_end"])
        earlier, later = (
            (Decimal(side["eps_diluted"]), Decimal(side["shares_outstanding"]))
            for side in (left, right)
        )
        if not all(eps.is_finite() and shares.is_finite() and shares > 0
                   for eps, shares in (earlier, later)):
            return None

        async def read(
            source: dict[str, Any], values: tuple[Decimal, Decimal],
        ) -> tuple[FilingShareBasis, date] | None:
            try:
                selected = await self._filing_url(instrument, source)
                if selected is None:
                    return None
                url, filed = selected
                evidence = await reader(
                    url, source["accession"], period_start, period_end, *values,
                )
                return (evidence, filed) if evidence is not None else None
            except TradingPartnerError:
                return None

        original, restated = await asyncio.gather(read(left, earlier), read(right, later))
        if not original or not restated or not (split := restated[0].split):
            return None
        if not (
            original[1] < split.first_possible_date <= split.last_possible_date < restated[1]
            and consistent_split(earlier, later, original[0], restated[0], split)
        ):
            return None
        trading_basis = (
            await self._read_trading_basis(
                instrument, split, datetime.fromisoformat(right["as_of"])
            )
            if self._read_trading_basis is not None else None
        )
        return {
            "new_shares": split.new_shares,
            "old_shares": split.old_shares,
            "first_possible_date": split.first_possible_date.isoformat(),
            "last_possible_date": split.last_possible_date.isoformat(),
            "original_xbrl_url": original[0].document_url,
            "restated_xbrl_url": restated[0].document_url,
            "trading_basis": trading_basis,
        }

    async def _filing_url(
        self, instrument: str, source: dict[str, Any]
    ) -> tuple[str, date] | None:
        # Company Facts exposes filed dates at the following UTC midnight.
        visible = datetime.fromisoformat(source["filed_at"]).astimezone(UTC)
        if visible.time() != time.min:
            return None
        filed = visible.date() - timedelta(days=1)
        envelope = await self._statements.get_filings(USGetFilingsInput(
            instrument_id=instrument, forms=(USFilingForm.FORM_10K,),
            start=filed, end=filed, limit=5, as_of=datetime.fromisoformat(source["as_of"]),
        ))
        if not envelope.ok or not any(ref.name == "sec_edgar" for ref in envelope.sources):
            return None
        urls = [
            filing.url for filing in envelope.data or ()
            if filing.instrument_id == instrument
            and filing.accession == source["accession"] and filing.filed_date == filed
            and filing.url
            and filing.is_amendment == (source["filing_form"] == "10-K/A")
        ]
        return (urls[0], filed) if len(urls) == 1 else None

    async def compare_prices(
        self, subject_id: str, request: ValuationPriceComparisonInput
    ) -> dict[str, object]:
        instrument = self._instrument(subject_id)
        if self._compare_prices is None:
            raise DataContractError("Historical price comparison sources are unavailable")
        return await self._compare_prices(
            instrument, request.start_session, request.end_session, self._clock.now()
        )

    async def prepare(
        self, subject_id: str, selection: ValuationSourceInput | None = None,
    ) -> dict[str, Any]:
        instrument = self._instrument(subject_id)
        now = self._clock.now()
        selection = selection or ValuationSourceInput()
        cutoff = self._cutoff(selection.filings_through, now)
        fact, cash_source = await self._read_filing(instrument, selection, cutoff)
        eps = fact["eps_diluted"]
        if selection.purpose == "reit_ffo":
            selected = await self._filing_url(instrument, fact) if self._read_filing_ffo else None
            ffo = None
            if selected and self._read_filing_ffo:
                ffo = await self._read_filing_ffo(
                    selected[0], fact["accession"], date.fromisoformat(fact["period_end"]), cutoff,
                )
            if ffo is None:
                raise DataContractError("Reported annual diluted common-share FFO is unavailable")
            fact["ffo_source"] = ffo
        elif selection.purpose not in _BOOK_PURPOSES and (
            eps is None or not Decimal(eps).is_finite() or Decimal(eps) <= 0
        ):
            raise DataContractError("Latest eligible annual filing has no positive diluted EPS")
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._sources = {k: v for k, v in self._sources.items() if v["expires_at"] > now}
            if len(self._sources) >= 64:
                del self._sources[next(iter(self._sources))]
            self._sources[token] = {
                "subject_id": subject_id,
                "source": fact,
                "cash_source": cash_source,
                "purpose": selection.purpose,
                "expires_at": now + timedelta(hours=1),
            }
        return {
            "source_token": token,
            "source": fact,
            "cash_source": cash_source,
            "expires_at": (now + timedelta(hours=1)).isoformat(),
        }

    def calculate(self, subject_id: str, request: ValuationCalculateInput) -> dict[str, Any]:
        instrument = self._instrument(subject_id)
        with self._lock:
            cached = self._sources.get(request.source_token)
            if (
                cached is None
                or cached["subject_id"] != subject_id
                or cached["expires_at"] <= self._clock.now()
                or cached["source"]["instrument_id"] != instrument
            ):
                raise DataContractError(
                    "Source selection expired or changed; explicitly reload financials"
                )
            fact = dict(cached["source"])
            cash_source = cached.get("cash_source")
            purpose = cached.get("purpose")
        assumptions = request.assumptions
        book = fact.get("book_source")
        ffo = fact.get("ffo_source")
        if isinstance(assumptions, CommonBookAssumptionsInput):
            if not book or purpose != f"{assumptions.business_model}_book":
                raise DataContractError("Retrieve a source for the selected valuation method")
            if not assumptions.rationale.strip():
                raise DataContractError("Explain the common-book scenario assumptions")
            aoci = (
                book.get("accumulated_other_comprehensive_income")
                if assumptions.method == INSURANCE_EX_AOCI_METHOD else None
            )
            result = calculate_common_book(
                Decimal(book["parent_stockholders_equity"]),
                Decimal(book["preferred_stock_carrying_amount"]),
                Decimal(book["common_shares_outstanding"]),
                assumptions.pb_multiple,
                assumptions.pb_step,
                method=assumptions.method,
                aoci=Decimal(aoci) if aoci is not None else None,
            )
        elif isinstance(assumptions, ReitFfoAssumptionsInput):
            if not ffo or not assumptions.rationale.strip():
                raise DataContractError("Reported REIT FFO source and user rationale are required")
            basis = (
                "USD per diluted common share and operating unit · issuer-reported annual FFO"
                if ffo.get("dilution_basis") in {
                    "assumed_share_settled_put", "convertible_preferred_and_operating_units",
                    "reported_common_shares_and_operating_units",
                }
                else "USD per diluted common share; issuer-reported annual FFO"
            )
            result = calculate_reported_multiple(
                Decimal(ffo["ffo_per_diluted_common_share"]),
                assumptions.pffo_multiple,
                assumptions.pffo_step,
                method=REIT_FFO_METHOD,
                metric_key="reported_ffo_per_share",
                multiple_key="pffo_multiple",
                max_multiple=100,
                basis=basis,
            )
        elif book or ffo:
            raise DataContractError("Retrieve a source for the selected valuation method")
        elif isinstance(assumptions, CashFlowAssumptionsInput):
            if not cash_source:
                raise DataContractError("Matched annual cash flow and share count required")
            result = assumptions.scenario(cash_source, fact["shares_outstanding"])
            result["cash_source"] = dict(cash_source)
        else:
            result = calculate_eps_multiple(Decimal(fact["eps_diluted"]), assumptions.to_domain())
        return {
            **result,
            "source": fact,
            "assumptions": request.assumptions.model_dump(mode="json"),
            "warnings": [
                "USER_ASSUMPTIONS_NOT_CONFIRMED_JUDGMENT",
                "BUSINESS_MODEL_USER_ATTESTED",
                "AS_REPORTED_NOT_CURRENT_SPLIT_ADJUSTED",
                "NO_ENTERPRISE_OR_AGGREGATE_EQUITY_VALUE",
            ],
        }

    def history(self, subject_id: str) -> dict[str, Any]:
        self._instrument(subject_id)
        items = []
        offset = 0
        with self._uow() as uow:
            while True:
                entries = uow.journal.list(
                    subject_id=subject_id, as_of=None, limit=100, offset=offset
                )
                for entry in entries:
                    if (
                        "valuation_v1" not in entry.topic_tags
                        or not entry.body_markdown.startswith(_HEADER)
                        or not entry.body_markdown.endswith("\n```")
                    ):
                        continue
                    try:
                        data = json.loads(entry.body_markdown[len(_HEADER) : -4])
                    except (ValueError, TypeError):
                        continue
                    if not isinstance(data, dict):
                        continue
                    source = data.get("source")
                    method = data.get("method")
                    if (
                        not isinstance(method, str)
                        or not method.strip()
                        or not isinstance(source, dict)
                        or source.get("instrument_id") not in entry.instrument_ids
                        or not isinstance(source.get("currency"), str)
                        or not isinstance(data.get("per_share_value"), str)
                        or not isinstance(data.get("value_basis"), str)
                        or not isinstance(data.get("assumptions"), dict)
                        or not isinstance(data.get("sensitivity"), list)
                    ):
                        continue
                    items.append(
                        {
                            "version_id": entry.journal_id,
                            "created_at": entry.created_at.isoformat(),
                            "supersedes_version_id": entry.supersedes_journal_id,
                            "snapshot": data,
                        }
                    )
                if len(entries) < 100:
                    break
                offset += 100
        items.sort(key=lambda item: (item["created_at"], item["version_id"]), reverse=True)
        return {"items": items, "version_identity": "immutable journal_id; revisions may branch"}

    def save(self, subject_id: str, request: ValuationSaveInput) -> dict[str, Any]:
        if not request.authorization_note.strip() or not request.idempotency_key.strip():
            raise DataContractError("Explicit user authorization and idempotency are required")
        digest = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        key_hash = hashlib.sha256(request.idempotency_key.encode()).hexdigest()
        history = self.history(subject_id)["items"]
        for item in history:
            saved = item["snapshot"]
            if saved.get("idempotency_hash") == key_hash:
                if saved.get("request_digest") != digest:
                    raise IdempotencyConflict("Valuation save key was used with different inputs")
                return dict(item)
        if request.supersedes_version_id and not any(
            item["version_id"] == request.supersedes_version_id for item in history
        ):
            raise DataContractError("Previous valuation version does not belong to this Subject")
        result = self.calculate(subject_id, request)
        result.update(
            {
                "idempotency_hash": key_hash,
                "request_digest": digest,
                "supersedes_version_id": request.supersedes_version_id,
                "authorization_note": request.authorization_note,
                "authored_by": "user",
            }
        )
        archived = self._journal.append_valuation(
            subject_id=subject_id,
            body_markdown=_HEADER
            + json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2)
            + "\n```",
            instrument_id=result["source"]["instrument_id"],
            supersedes_journal_id=request.supersedes_version_id,
            idempotency_key="valuation:" + subject_id + ":" + key_hash,
        )
        if not archived.ok or archived.data is None:
            raise DataContractError("Valuation version could not be saved")
        return {
            "version_id": archived.data.journal_id,
            "created_at": archived.data.created_at.isoformat(),
            "supersedes_version_id": request.supersedes_version_id,
            "snapshot": result,
        }
