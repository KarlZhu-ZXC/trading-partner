"""Explicit note-linked, same-market adjusted-close comparison; no investment writes."""

import asyncio
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from application.dto.note_relative_strength import NoteRelativeStrengthInput
from application.dto.provider_routing import RouterExecutionResult
from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.market_session_calendar import MarketSession, MarketSessionCalendar
from application.services.a_share_market_structure_service import AShareMarketStructureService
from application.services.note_instrument_scope import note_instrument_id
from application.services.us_market_data_service import USMarketDataService
from domain.a_share.enums import BarInterval
from domain.a_share.models import AShareBar
from domain.common.enums import AdjustmentMethod, AssetType, DataCategory, Market
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.external_note.enums import NoteCoverage
from domain.instruments.models import Instrument
from domain.technical.relative_strength import (
    ALGORITHM_VERSION,
    RelativeClose,
    compare_adjusted_closes,
    describe_adjusted_closes,
)
from domain.us_market.enums import USBarInterval
from domain.us_market.models import USBarSeries

_SAFE_CODE = re.compile(r"^[A-Z][A-Z0-9_]{0,127}$")
type SessionWindow = tuple[tuple[date, datetime], ...]


@dataclass(frozen=True, slots=True)
class AdjustedClosePair:
    data: dict[str, Any]
    closes: tuple[dict[date, Decimal], dict[date, Decimal]] | None = None
    session_closes: tuple[dict[str, Any], ...] = ()


@dataclass(frozen=True, slots=True)
class AdjustedCloseGroup:
    evidence: dict[str, Any]
    closes: dict[str, dict[date, Decimal]]


def _adjustment(market: Market) -> AdjustmentMethod:
    return (
        AdjustmentMethod.SPLIT_AND_DIVIDEND_ADJUSTED
        if market is Market.US else AdjustmentMethod.FORWARD_ADJUSTED
    )


def _identity(instrument: Instrument) -> dict[str, Any]:
    return {
        "instrument_id": instrument.instrument_id,
        "symbol": instrument.symbol,
        "name": instrument.name,
        "market": instrument.market.value,
        "currency": instrument.currency,
        "metadata_version": instrument.metadata_version,
    }


def last_complete_sessions(
    calendar: MarketSessionCalendar, market: Market, as_of: datetime, count: int,
) -> tuple[MarketSession, ...]:
    current = calendar.session_on_or_before(as_of)
    if current is not None and current.close_at > as_of:
        current = calendar.previous_session(current.session_date)
    sessions: list[MarketSession] = []
    timezone = ZoneInfo("America/New_York" if market is Market.US else "Asia/Shanghai")
    for _ in range(count):
        if current is None:
            raise DataContractError("Complete exchange calendar coverage is required")
        require_aware_datetime(current.close_at, field_name="session.close_at")
        if (
            current.close_at > as_of
            or current.close_at.astimezone(timezone).date() != current.session_date
            or (sessions and current.session_date >= sessions[-1].session_date)
            or (sessions and current.close_at >= sessions[-1].close_at)
        ):
            raise DataContractError("Exchange calendar order/completion is invalid")
        sessions.append(current)
        if len(sessions) < count:
            current = calendar.previous_session(current.session_date)
    return tuple(reversed(sessions))


class NoteRelativeStrengthService:
    def __init__(
        self,
        notes: ExternalNoteRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        clock: Clock,
        *,
        us_data_service: USMarketDataService,
        a_share_data_service: AShareMarketStructureService,
        session_calendars: Mapping[Market, MarketSessionCalendar],
    ) -> None:
        self._notes, self._instruments, self._clock = notes, instruments, clock
        self._us, self._a_share = us_data_service, a_share_data_service
        self._calendars = dict(session_calendars)

    def _note_instrument(self, revision_id: str, as_of: datetime) -> tuple[Instrument, datetime]:
        revision = self._notes.revision_by_id(revision_id)
        if (
            revision is None
            or revision.observed_at > as_of
            or revision.coverage is not NoteCoverage.FULL
        ):
            raise DataContractError("An available exact FULL note revision is required")
        note = self._notes.get(revision.note_id)
        if note is None or note.source != "MOOMOO_NOTE":
            raise DataContractError("An exact note instrument mapping is required")
        instrument_id = note_instrument_id(
            note.primary_instrument_id, revision.related_provider_codes, self._instruments,
        )
        if instrument_id is None:
            raise DataContractError("An exact note instrument mapping is required")
        with self._instruments() as uow:
            instrument = uow.instruments.get_by_id(instrument_id)
        if not self._supported(instrument):
            raise DataContractError("Only local US/A-share stocks and ETFs can be compared")
        assert instrument is not None
        return instrument, revision.observed_at

    @staticmethod
    def _supported(instrument: Instrument | None) -> bool:
        return (
            instrument is not None
            and instrument.asset_type in {AssetType.EQUITY, AssetType.ETF}
            and instrument.market in {Market.US, Market.A_SHARE}
            and instrument.currency == ("USD" if instrument.market is Market.US else "CNY")
        )

    def instruments(self, revision_id: str, query: str) -> dict[str, Any]:
        as_of = self._clock.now()
        subject, _ = self._note_instrument(revision_id, as_of)
        query = query.strip()
        if not query or len(query) > 80:
            raise DataContractError("Provide a bounded local symbol/name query")
        with self._instruments() as uow:
            found = (
                *uow.instruments.find_by_symbol(subject.market, query.upper()),
                *uow.instruments.search_name(subject.market, query, limit=20),
            )
        unique = {
            item.instrument_id: item
            for item in found
            if self._supported(item)
            and item.market is subject.market
            and item.currency == subject.currency
            and item.instrument_id != subject.instrument_id
        }
        return {
            "note_revision_id": revision_id,
            "instrument_id": subject.instrument_id,
            "items": [_identity(item) for item in list(unique.values())[:20]],
            "basis": "LOCAL_INSTRUMENT_MASTER_ONLY",
        }

    async def _read(
        self,
        instrument: Instrument,
        *,
        sessions: SessionWindow,
        adjustment: AdjustmentMethod,
        as_of: datetime,
    ) -> tuple[tuple[RelativeClose, ...] | None, dict[str, Any]]:
        provenance: dict[str, Any] = {
            **_identity(instrument),
            "as_of": as_of,
            "source": None,
            "freshness": "unknown",
            "fetched_at": None,
            "adjustment": adjustment.value,
            "source_warning_codes": [],
        }
        try:
            result: (
                RouterExecutionResult[USBarSeries] | RouterExecutionResult[tuple[AShareBar, ...]]
            )
            if instrument.market is Market.US:
                result = await self._us.get_bars(
                    instrument,
                    start=sessions[0][0],
                    end=sessions[-1][0],
                    interval=USBarInterval.ONE_DAY,
                    adjustment=adjustment,
                    as_of=as_of,
                )
            else:
                result = await self._a_share.get_bars(
                    instrument,
                    start=sessions[0][0],
                    end=sessions[-1][0],
                    interval=BarInterval.ONE_DAY,
                    adjustment=adjustment,
                    as_of=as_of,
                )
            if not isinstance(result, RouterExecutionResult):
                raise DataContractError("Market source result is invalid")
            codes = [w.code for w in result.warnings]
            if result.meta is not None:
                codes.extend(result.meta.warnings)
            provenance["source_warning_codes"] = list(
                dict.fromkeys(
                    code for code in codes if isinstance(code, str) and _SAFE_CODE.fullmatch(code)
                )
            )
            if not result.ok or result.meta is None:
                return None, provenance
            meta = result.meta
            provenance.update(
                source=meta.vendor.value,
                source_role=meta.role.value,
                freshness=meta.freshness.value,
                fetched_at=meta.fetched_at,
                data_delay_seconds=meta.data_delay_seconds,
                cache_disposition=meta.cache_disposition.value,
            )
            if (
                meta.as_of != as_of
                or meta.category is not DataCategory.MARKET_OHLCV
                or meta.adjustment is not adjustment
            ):
                raise DataContractError("Market source request/basis identity mismatch")
            zone = ZoneInfo(
                "America/New_York" if instrument.market is Market.US else "Asia/Shanghai"
            )
            if instrument.market is Market.US:
                series = result.value
                if (
                    not isinstance(series, USBarSeries)
                    or series.instrument_id != instrument.instrument_id
                    or series.interval is not USBarInterval.ONE_DAY
                    or series.adjustment is not adjustment
                    or series.start != sessions[0][0]
                    or series.end != sessions[-1][0]
                ):
                    raise DataContractError("Daily series identity/basis mismatch")
                rows = tuple(
                    RelativeClose(b.timestamp.astimezone(zone).date(), b.timestamp, b.close)
                    for b in series.bars
                )
            else:
                if not isinstance(result.value, tuple) or any(
                    not isinstance(b, AShareBar)
                    or b.interval is not BarInterval.ONE_DAY
                    or b.adjustment is not adjustment
                    or b.start_at.astimezone(zone).date() != b.end_at.astimezone(zone).date()
                    for b in result.value
                ):
                    raise DataContractError("Daily series basis mismatch")
                rows = tuple(
                    RelativeClose(b.end_at.astimezone(zone).date(), b.end_at, b.close)
                    for b in result.value
                )
            return rows, provenance
        except Exception:  # noqa: BLE001 - one source failure must retain the other source's facts
            provenance["source_warning_codes"] = list(
                dict.fromkeys(
                    [
                        *provenance["source_warning_codes"],
                        "DAILY_SOURCE_UNAVAILABLE_OR_INVALID",
                    ]
                )
            )
            return None, provenance

    async def compare(
        self, revision_id: str, body: NoteRelativeStrengthInput, *,
        at_note_observation: bool = False,
    ) -> dict[str, Any]:
        as_of = self._clock.now()
        require_aware_datetime(as_of, field_name="clock.now")
        subject, observed_at = self._note_instrument(revision_id, as_of)
        with self._instruments() as uow:
            benchmark = uow.instruments.get_by_id(body.benchmark_id)
        if subject.instrument_id != body.instrument_id or benchmark is None:
            raise DataContractError(
                "Exact distinct same-market/currency instrument pair is required"
            )
        comparison = await self.compare_pair(
            subject, benchmark, body.window, observed_at if at_note_observation else as_of,
        )
        return {
            "note_revision_id": revision_id,
            **comparison.data,
            "session_closes": comparison.session_closes,
            **({"window_anchor": "NOTE_OBSERVED_AT"} if at_note_observation else {}),
        }

    def _session_window(self, market: Market, as_of: datetime, window: int) -> SessionWindow:
        return tuple((row.session_date, row.close_at) for row in last_complete_sessions(
            self._calendars[market], market, as_of, window + 1,
        ))

    async def read_group(
        self, instruments: tuple[Instrument, ...], market: Market, window: int, as_of: datetime,
    ) -> AdjustedCloseGroup:
        adjustment = _adjustment(market)
        evidence: dict[str, Any] = {
            "as_of": as_of, "adjustment": adjustment.value,
            "calendar": "XNYS" if market is Market.US else "A_SHARE_EXCHANGE_CALENDAR",
            "session_dates": [], "sources": [],
        }
        try:
            sessions = self._session_window(market, as_of, window)
        except Exception:  # noqa: BLE001 - the market calendar must not fall back to weekdays
            return AdjustedCloseGroup({**evidence, "gap": "EXCHANGE_CALENDAR_UNAVAILABLE"}, {})
        slots = asyncio.Semaphore(3)

        async def read(instrument: Instrument) -> tuple[
            tuple[RelativeClose, ...] | None, dict[str, Any],
        ]:
            async with slots:
                return await self._read(
                    instrument, sessions=sessions, adjustment=adjustment, as_of=as_of,
                )

        sources = []
        closes = {}
        for rows, meta in await asyncio.gather(*(read(item) for item in instruments)):
            coverage = describe_adjusted_closes(rows, sessions)
            sources.append({**coverage, **meta})
            if rows is not None and coverage["status"] == "AVAILABLE":
                closes[meta["instrument_id"]] = {row.session_date: row.close for row in rows}
        return AdjustedCloseGroup({
            **evidence, "session_dates": [day for day, _ in sessions], "sources": sources,
        }, closes)

    async def compare_pair(
        self, subject: Instrument, benchmark: Instrument, window: int, as_of: datetime,
    ) -> AdjustedClosePair:
        if (
            not self._supported(subject)
            or not self._supported(benchmark)
            or benchmark.instrument_id == subject.instrument_id
            or benchmark.market is not subject.market
            or benchmark.currency != subject.currency
        ):
            raise DataContractError(
                "Exact distinct same-market/currency instrument pair is required"
            )
        adjustment = _adjustment(subject.market)
        base: dict[str, Any] = {
            "instrument_id": subject.instrument_id,
            "benchmark_id": benchmark.instrument_id,
            "window": window,
            "as_of": as_of,
            "currency": subject.currency,
            "market": subject.market.value,
            "adjustment": adjustment.value,
            "algorithm_version": ALGORITHM_VERSION,
            "basis": "ADJUSTED_CLOSE_CHANGE_NOT_PORTFOLIO_OR_TOTAL_RETURN",
            "calendar": "XNYS" if subject.market is Market.US else "A_SHARE_EXCHANGE_CALENDAR",
            "policy": "LAST_COMPLETE_SESSIONS_NO_SKIPS_OR_FILL",
            "warning_codes": ["DESCRIPTIVE_PRICE_COMPARISON_ONLY", "ADJUSTMENTS_CAN_BE_REVISED"],
            "execution_effect": False,
        }
        try:
            sessions = self._session_window(subject.market, as_of, window)
        except Exception:  # noqa: BLE001 - a missing/out-of-range calendar never becomes weekdays
            return AdjustedClosePair({
                **base,
                "status": "UNAVAILABLE",
                "start_date": None,
                "end_date": None,
                "difference_percentage_points": None,
                "required_closes": window + 1,
                "subject": {**_identity(subject), "status": "UNAVAILABLE"},
                "benchmark": {**_identity(benchmark), "status": "UNAVAILABLE"},
                "warning_codes": [*base["warning_codes"], "EXCHANGE_CALENDAR_UNAVAILABLE"],
            })
        (a, a_meta), (b, b_meta) = await asyncio.gather(
            self._read(subject, sessions=sessions, adjustment=adjustment, as_of=as_of),
            self._read(benchmark, sessions=sessions, adjustment=adjustment, as_of=as_of),
        )
        result = compare_adjusted_closes(a, b, sessions=sessions, window=window, as_of=as_of)
        if a_meta["source"] and b_meta["source"] and a_meta["source"] != b_meta["source"]:
            base["warning_codes"].append("DIFFERENT_SOURCE_PROVIDERS")
        data = {
            **base,
            **result,
            "subject": {**result["subject"], **a_meta},
            "benchmark": {**result["benchmark"], **b_meta},
        }
        closes = tuple(
            {row.session_date: row.close for row in rows or ()}
            if side["status"] == "AVAILABLE" or side["missing_dates"] else {}
            for rows, side in ((a, result["subject"]), (b, result["benchmark"]))
        )
        left, right = closes
        return AdjustedClosePair(
            data, (left, right) if result["status"] == "AVAILABLE" else None,
            tuple({"session_date": day, "close_at": close_at,
                   "subject_close": left.get(day), "benchmark_close": right.get(day)}
                  for day, close_at in sessions),
        )
