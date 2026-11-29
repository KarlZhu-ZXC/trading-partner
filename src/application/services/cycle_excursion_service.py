"""Reconcile a selected closed Cycle before requesting public, as-traded prices."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal, localcontext

from application.dto.account_transactions import CycleExcursionQuery
from application.dto.investment_process import ProcessActivityAnchor
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.clock import Clock
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSessionCalendar
from application.services.account_cash_flow_coverage import (
    describe_coverage_gap,
    is_unclassified_cash,
    read_account_coverage_records,
    select_account_coverage,
    sum_ledger_amounts,
)
from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError, TradingPartnerError
from domain.instruments.models import Instrument
from domain.portfolio.cycle_excursion import (
    NEW_YORK,
    CashDividendDeclaration,
    DailyExecutionPrices,
    measure_excursions,
)
from domain.portfolio.enums import (
    AccountTransactionKind as Kind,
)
from domain.portfolio.enums import (
    AccountTransactionSide,
    TradeCycleStatus,
)
from domain.portfolio.models import AccountTransaction


class CycleExcursionEvidenceGap(DataContractError):
    """A known blocker whose source evidence is safe for the exact local read."""


@dataclass(frozen=True, slots=True)
class CyclePath:
    instrument: Instrument
    fills: tuple[AccountTransaction, ...]
    opens: tuple[datetime, ...]
    closes: tuple[datetime, ...]
    exit_result: Decimal
    include_fees: bool
    receipts: tuple[str, ...]
    read_at: datetime
    income: AccountTransaction | None = None


class CycleExcursionService:
    def __init__(
        self,
        coordinator: AccountTransactionCoordinator,
        transactions: AccountTransactionRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        calendar: MarketSessionCalendar,
        clock: Clock,
        prices: Callable[[Instrument, date, date, datetime], Awaitable[DailyExecutionPrices]],
        finer_prices: Callable[
            [Instrument, tuple[datetime, ...], tuple[date, ...]], Awaitable[DailyExecutionPrices]
        ] | None = None,
        dividend_declarations: Callable[
            [Instrument, tuple[date, ...]], Awaitable[tuple[CashDividendDeclaration, ...]]
        ] | None = None,
    ) -> None:
        self._cycles = coordinator
        self._transactions = transactions
        self._instruments = instruments
        self._calendar = calendar
        self._clock = clock
        self._prices = prices
        self._finer_prices = finer_prices
        self._dividend_declarations = dividend_declarations

    def prepare(self, query: CycleExcursionQuery) -> CyclePath:
        now = self._clock.now()
        if query.closed_at > now:
            raise DataContractError("Cycle close lies in the future")
        anchor = ProcessActivityAnchor(
            kind="activity",
            provider=query.provider,
            account_ref=query.account_ref,
            provider_transaction_id=query.activity_ids[0],
        )
        review = self._cycles.review_fill_cycle(anchor)
        if (
            review.anchor != anchor
            or review.transaction.instrument_id != query.instrument_id
            or review.transaction.currency != "USD"
            or review.cycle_id != query.cycle_id
            or review.activity_ids != query.activity_ids
            or review.cycle_status != TradeCycleStatus.CLOSED.value
            or review.closed_at != query.closed_at
            or review.opened_at is None
        ):
            raise DataContractError("The selected closed Cycle differs from the saved fill review")
        security_activity = review.first_unresolved_security_activity
        details: dict[str, object] = {"ledger_warning_codes": review.warning_codes}
        if security_activity is not None:
            details["first_unresolved_security_activity"] = security_activity.model_dump(
                mode="json"
            )
        if not review.receipts:
            gap = review.coverage_gap
            raise CycleExcursionEvidenceGap(
                "Saved receipts do not continuously cover this Cycle",
                details={
                    **details,
                    **({"coverage_gap": gap.model_dump()} if gap else {}),
                    **({"coverage_diagnosis": review.coverage_diagnosis.model_dump()}
                       if gap and review.coverage_diagnosis else {}),
                },
            )
        include_fees = review.net_realized_pnl is not None
        exit_result = review.net_realized_pnl if include_fees else (
            review.gross_realized_pnl if query.allow_pre_fee else None
        )
        if exit_result is None:
            raise CycleExcursionEvidenceGap(
                "The saved Cycle's fill order, fees or activity needs review",
                details=details,
            )
        with self._instruments() as uow:
            instrument = uow.instruments.get_by_id(query.instrument_id)
        if (
            instrument is None
            or instrument.instrument_id != query.instrument_id
            or instrument.market is not Market.US
            or instrument.currency != "USD"
            or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF}
        ):
            raise DataContractError("A USD US stock or ETF with a verified Instrument is required")
        income = self._transactions.list(
            providers=(query.provider,),
            account_refs=(query.account_ref,),
            instrument_ids=(query.instrument_id,),
            kinds=(Kind.DIVIDEND, Kind.INTEREST),
            start=review.opened_at,
            end=query.closed_at,
            limit=1,
        )
        if income and (
            self._dividend_declarations is None
            or query.provider is not VendorId.SCHWAB
            or income[0].kind is not Kind.DIVIDEND
        ):
            raise self._income_gap(income[0])
        try:
            opens, closes = self._session_boundaries(review.opened_at, query.closed_at)
        except (ValueError, KeyError, IndexError, OverflowError):
            raise DataContractError("Exchange calendar does not cover this Cycle") from None
        return CyclePath(
            instrument, tuple(fill.to_domain() for fill in review.fills), opens, closes,
            exit_result, include_fees, tuple(r.receipt_id for r in review.receipts), review.read_at,
            income[0] if income else None,
        )

    @staticmethod
    def _income_gap(row: AccountTransaction) -> CycleExcursionEvidenceGap:
        return CycleExcursionEvidenceGap(
            "A separate income activity requires reconciliation",
            details={"ledger_activity": {
                "provider_transaction_id": row.provider_transaction_id,
                "occurred_at": row.occurred_at,
                "kind": row.kind.value,
                "source_type": row.source_type,
            }},
        )

    def _session_boundaries(
        self, opened_at: datetime, closed_at: datetime
    ) -> tuple[tuple[datetime, ...], tuple[datetime, ...]]:
        opens = []
        closes = []
        session = self._calendar.session_at(opened_at)
        last = closed_at.astimezone(NEW_YORK).date()
        if not session or session.session_date != opened_at.astimezone(NEW_YORK).date():
            raise DataContractError("The entry day is outside the verified exchange calendar")
        while session.session_date <= last:
            if session.open_at is None:
                raise DataContractError("The regular-session opening time is unavailable")
            opens.append(session.open_at)
            closes.append(session.close_at)
            if session.session_date == last:
                break
            following = self._calendar.next_session(session.session_date)
            if not following or following.session_date <= session.session_date:
                raise DataContractError("The exchange-session calendar cannot cover this Cycle")
            session = following
        if closes[-1].astimezone(NEW_YORK).date() != last:
            raise DataContractError("The exit day is outside the verified exchange calendar")
        return tuple(opens), tuple(closes)

    async def read(self, path: CyclePath) -> dict[str, object]:
        first, last = (t.astimezone(NEW_YORK).date() for t in (path.closes[0], path.closes[-1]))
        if path.closes[-1] > path.read_at:
            raise DataContractError("Wait for the final regular session to close")
        prices, minute_days = await self._price_path(path, first, last)
        if (
            prices.instrument_id != path.instrument.instrument_id
            or not path.read_at <= prices.fetched_at <= self._clock.now()
            or tuple(bar.timestamp for bar in prices.bars) != path.closes
        ):
            raise DataContractError("As-traded bars do not cover every expected exchange session")
        accruals: tuple[tuple[date, Decimal], ...] = ()
        dividend_evidence: tuple[dict[str, object], ...] = ()
        if prices.corporate_action_dates:
            details = {
                "corporate_action_dates": prices.corporate_action_dates,
                "source": prices.source,
                "source_reports": prices.source_reports,
                "fetched_at": prices.fetched_at,
                "reported_splits": prices.reported_splits,
                "reported_cash_dividends": prices.reported_cash_dividends,
            }
            try:
                accruals, dividend_evidence = await self._verified_dividends(path, prices)
            except CycleExcursionEvidenceGap as error:
                raise CycleExcursionEvidenceGap(
                    error.message, details=details | error.details,
                ) from None
            except DataContractError as error:
                raise CycleExcursionEvidenceGap(error.message, details=details) from None
            except TradingPartnerError:
                raise CycleExcursionEvidenceGap(
                    "The dividend declaration could not be verified", details=details,
                ) from None
        elif path.income is not None:
            raise self._income_gap(path.income)
        values = measure_excursions(
            path.fills, prices.bars, path.exit_result, session_opens=path.opens,
            minute_bars=prices.minute_bars, requested_minute_days=minute_days,
            cash_dividends=accruals, include_fees=path.include_fees,
        )
        has_ex_date_fills = any(row.get("ex_date_fill_count") for row in dividend_evidence)
        dividend_total_key = (
            "net_including_verified_dividend" if path.include_fees
            else "gross_including_verified_dividend"
        )
        return {
            "adverse": {
                "observed": values.adverse.observed,
                "upper_bound": values.adverse.upper_bound,
                "exact": values.adverse.exact,
            },
            "favorable": {
                "observed": values.favorable.observed,
                "upper_bound": values.favorable.upper_bound,
                "exact": values.favorable.exact,
            },
            "net_realized": path.exit_result if path.include_fees else None,
            **({"fee_basis": "EXCLUDES_FEES", "gross_realized": path.exit_result}
               if not path.include_fees else {}),
            **(
                {
                    dividend_total_key: values.realized_at_exit,
                    **(
                        {"verified_cash_dividend": dividend_evidence[0]}
                        if len(accruals) == 1 else {"verified_cash_dividends": dividend_evidence}
                    ),
                }
                if accruals
                else {}
            ),
            "full_holding_sessions": values.full_holding_sessions,
            "sessions_with_fills": values.sessions_with_fills,
            "session_count": len(path.closes),
            "start": first,
            "end": last,
            "coverage_receipt_ids": path.receipts,
            **({"coverage_receipt_id": path.receipts[0]} if len(path.receipts) == 1 else {}),
            "read_at": path.read_at,
            "fetched_at": prices.fetched_at,
            "source": prices.source,
            "source_reports": prices.source_reports,
            "minute_sessions": values.minute_sessions,
            "minute_fallbacks": tuple(
                {"date": day, "reason": reason} for day, reason in values.minute_fallbacks
            ),
            "basis": (
                "AS_TRADED_FILLS_AND_VERIFIED_DIVIDEND_ACCRUAL"
                if accruals
                else "AS_TRADED_REGULAR_SESSION_AND_RECORDED_FILLS"
            ),
            "algorithm_version": (
                "cycle_excursions_v7" if not path.include_fees
                else "cycle_excursions_v6" if has_ex_date_fills
                else "cycle_excursions_v5" if len(accruals) > 1
                else "cycle_excursions_v4" if accruals
                else "cycle_excursions_v3" if values.minute_sessions
                else "cycle_excursions_v2"
            ),
            "currency": "USD",
            "execution_effect": False,
        }

    @staticmethod
    def _entitled_shares(
        path: CyclePath, ex_date: date, regular_sessions: dict[date, tuple[datetime, datetime]],
    ) -> tuple[Decimal, int]:
        if (
            not path.fills[0].occurred_at.astimezone(NEW_YORK).date() < ex_date
            or ex_date not in regular_sessions
        ):
            raise DataContractError("The dividend ex-date does not follow the verified entry")
        entitled = []
        ex_date_fills = 0
        for fill in path.fills:
            day = fill.occurred_at.astimezone(NEW_YORK).date()
            if day > ex_date:
                continue
            session = regular_sessions.get(day)
            if session is None or not session[0] <= fill.occurred_at <= session[1]:
                raise DataContractError(
                    "Dividend entitlement requires regular-session fills through the ex-date"
                )
            if day == ex_date:
                ex_date_fills += 1
                continue
            assert fill.quantity is not None
            entitled.append(
                fill.quantity if fill.side is AccountTransactionSide.BUY else -fill.quantity
            )
        shares = sum_ledger_amounts(entitled)
        if shares <= 0:
            raise DataContractError("No verified shares were held through the ex-date")

        return shares, ex_date_fills

    async def _verified_dividends(
        self, path: CyclePath, prices: DailyExecutionPrices,
    ) -> tuple[tuple[tuple[date, Decimal], ...], tuple[dict[str, object], ...]]:
        source = path.fills[0]
        reports = prices.reported_cash_dividends
        ex_dates = tuple(report.ex_date for report in reports)
        if (
            self._dividend_declarations is None
            or source.provider is not VendorId.SCHWAB
            or prices.source != VendorId.MOOMOO.value
            or not ex_dates
            or ex_dates != prices.corporate_action_dates
            or ex_dates != prices.cash_only_action_dates
            or len(set(ex_dates)) != len(ex_dates)
            or prices.reported_splits
        ):
            raise DataContractError(
                "Corporate action in window: reconcile the share and cash path first"
            )
        regular_sessions = {
            closed.astimezone(NEW_YORK).date(): (opened, closed)
            for opened, closed in zip(path.opens, path.closes, strict=True)
        }
        entitled = tuple(self._entitled_shares(path, day, regular_sessions) for day in ex_dates)
        declarations = await self._dividend_declarations(path.instrument, ex_dates)
        if len(declarations) != len(reports) or any(
            declared.ex_date != reported.ex_date
            or declared.per_share != reported.per_share
            or declared.payment_date <= declared.ex_date
            or not path.read_at <= declared.fetched_at <= self._clock.now()
            for declared, reported in zip(declarations, reports, strict=True)
        ):
            raise DataContractError("The two public dividend reports do not agree")
        payment_dates = {declared.payment_date for declared in declarations}
        if len(payment_dates) != len(declarations):
            raise DataContractError("The ledger does not contain unambiguous cash dividend dates")
        last_payment = max(payment_dates)
        if last_payment >= path.read_at.astimezone(NEW_YORK).date():
            raise DataContractError("The declared payment day is not complete in the saved ledger")
        payment_end = datetime.combine(
            last_payment + timedelta(days=1), time.min, tzinfo=NEW_YORK
        )
        closed_at = path.fills[-1].occurred_at
        proof_end = max(payment_end, closed_at)
        records = read_account_coverage_records(
            self._transactions, source, start=source.occurred_at, end=proof_end,
            now=path.read_at,
        )
        required = {
            Kind.TRADE, Kind.CORPORATE_ACTION, Kind.TRANSFER, Kind.DIVIDEND, Kind.FEE, Kind.OTHER,
        }
        coverage, gap = select_account_coverage(
            records, start=source.occurred_at, end=proof_end, required=required,
        )
        if gap is not None:
            diagnosis = describe_coverage_gap(records, gap, required)
            raise CycleExcursionEvidenceGap(
                "Saved activity receipts do not cover dividend entitlement through payment",
                details={
                    "coverage_gap": gap,
                    "coverage_diagnosis": diagnosis.model_dump(),
                },
            )
        receipts = tuple(row.receipt_id for row in coverage)
        rows = self._transactions.list(
            providers=(source.provider,),
            account_refs=(source.account_ref,),
            start=source.occurred_at,
            end=proof_end,
            kinds=(
                Kind.TRADE,
                Kind.DIVIDEND,
                Kind.CORPORATE_ACTION,
                Kind.TRANSFER,
                Kind.FEE,
                Kind.OTHER,
                Kind.INTEREST,
            ),
            limit=None,
        )
        fills = {
            row for row in rows
            if row.kind is Kind.TRADE and row.instrument_id == source.instrument_id
            and row.occurred_at <= closed_at
        }
        if fills != set(path.fills):
            raise DataContractError("Saved fills changed during dividend verification")
        relevant = tuple(
            row
            for row in rows
            if (row.kind is not Kind.TRADE and row.instrument_id == source.instrument_id)
            or (
                row.instrument_id is None
                and (
                    row.kind in {Kind.DIVIDEND, Kind.CORPORATE_ACTION}
                    or row.is_unresolved_security_movement
                    or (
                        row.occurred_at.astimezone(NEW_YORK).date() in payment_dates
                        and (row.kind is Kind.FEE or is_unclassified_cash(row))
                    )
                )
            )
        )
        payments = {row.occurred_at.astimezone(NEW_YORK).date(): row for row in relevant}
        if len(relevant) != len(declarations) or payments.keys() != payment_dates:
            raise DataContractError(
                "The ledger does not contain one unambiguous cash dividend per declaration"
            )
        if path.income is not None and path.income not in relevant:
            raise DataContractError(
                "The saved dividend does not match the declared payment and held shares"
            )

        accruals = []
        evidence = []
        for declared, (shares, ex_date_fills) in zip(declarations, entitled, strict=True):
            with localcontext() as context:
                context.prec = max(
                    context.prec,
                    len(shares.as_tuple().digits) + len(declared.per_share.as_tuple().digits),
                )
                expected = shares * declared.per_share
            payment = payments[declared.payment_date]
            if (
                payment.kind is not Kind.DIVIDEND
                or payment.instrument_id != source.instrument_id
                or payment.currency != source.currency
                or payment.source_type != "DIVIDEND_OR_INTEREST"
                or payment.mapping_version != "schwab_activity_v2"
                or payment.quantity is not None
                or payment.fees != 0
                or payment.cash_amount != expected
            ):
                raise DataContractError(
                    "The saved dividend does not match the declared payment and held shares"
                )
            accruals.append((declared.ex_date, expected))
            evidence.append({
                "ex_date": declared.ex_date,
                "payment_date": declared.payment_date,
                "paid_at": payment.occurred_at,
                "per_share": declared.per_share,
                "eligible_shares": shares,
                **({"ex_date_fill_count": ex_date_fills} if ex_date_fills else {}),
                "cash_amount": expected,
                "provider_transaction_id": payment.provider_transaction_id,
                "coverage_receipt_ids": receipts,
                "declaration_source": "alpha_vantage",
                "declaration_report": "DIVIDENDS",
                "declaration_fetched_at": declared.fetched_at,
            })
        return tuple(accruals), tuple(evidence)

    async def _price_path(
        self, path: CyclePath, first: date, last: date,
    ) -> tuple[DailyExecutionPrices, frozenset[date]]:
        minute_days: tuple[date, ...] = ()
        if self._finer_prices is not None:
            boundaries = {
                closed.astimezone(NEW_YORK).date(): (opened, closed)
                for opened, closed in zip(path.opens, path.closes, strict=True)
            }
            days = set()
            for fill in path.fills:
                day = fill.occurred_at.astimezone(NEW_YORK).date()
                session = boundaries.get(day)
                if session is not None and session[0] <= fill.occurred_at <= session[1]:
                    days.add(day)
            ordered = sorted(days)
            minute_days = tuple(ordered[:3] + ordered[max(3, len(ordered) - 3):])
            try:
                prices = await self._finer_prices(path.instrument, path.closes, minute_days)
                return prices, frozenset(minute_days)
            except TradingPartnerError:
                pass
        prices = await self._prices(path.instrument, first, last, path.read_at)
        return prices, frozenset(minute_days)
