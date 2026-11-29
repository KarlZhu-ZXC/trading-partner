"""Synthetic routing and persistence boundaries for current CNINFO reservations."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from test_catalyst_agenda_sync import _AgendaRepository, _ReceiptRepository, _Scope, _Uow

from application.dto.catalyst_agenda_sync import CatalystAgendaSyncInput
from application.dto.provider_routing import (
    ProviderResultMeta,
    ProviderSuccess,
    RouterExecutionResult,
)
from application.services.catalyst_agenda_sync_service import CatalystAgendaSyncService
from conftest import FixedClock, SequentialIdGenerator
from domain.catalyst_agenda.calendar import CatalystCalendarBatch, CatalystCalendarCandidate
from domain.catalyst_agenda.enums import (
    AgendaDateCertainty,
    AgendaItemKind,
    AgendaItemStatus,
    AgendaSyncProviderStatus,
    AgendaSyncStatus,
)
from domain.common.enums import (
    AssetType,
    CacheDisposition,
    DataCategory,
    DataCriticality,
    Freshness,
    Market,
    SourceRole,
    TradingSession,
    VendorId,
)
from domain.common.errors import ProviderUnavailableError, TradingPartnerError
from domain.instruments.models import Instrument
from infrastructure.providers.us.catalyst_calendar_codecs import catalyst_calendar_codec

NOW = datetime(2026, 10, 22, 18, 30, tzinfo=UTC)
SHANGHAI = ZoneInfo("Asia/Shanghai")
PERIOD = "2026-09-30"


def _instrument(symbol: str = "600001.SH", *, asset: AssetType = AssetType.EQUITY) -> Instrument:
    us = "." not in symbol
    market = Market.US if us else Market.A_SHARE
    return Instrument(
        instrument_id=f"{asset.value}:{market.value}:{symbol}",
        symbol=symbol,
        name="Synthetic issuer",
        market=market,
        exchange="NASDAQ" if us else {"SH": "SSE", "SZ": "SZSE", "BJ": "BSE"}[symbol[-2:]],
        currency="USD" if us else "CNY",
        timezone="America/New_York" if us else "Asia/Shanghai",
        asset_type=asset,
    )


def _candidate(
    instrument_id: str, period: str, day: date, *, observed_at: datetime = NOW
) -> CatalystCalendarCandidate:
    return CatalystCalendarCandidate(
        vendor=VendorId.CNINFO,
        instrument_id=instrument_id,
        kind=AgendaItemKind.FILING,
        title="Scheduled report",
        fiscal_period=period,
        upstream_event_key=period,
        window_start=datetime.combine(day, time.min, SHANGHAI),
        window_end=datetime.combine(day, time.max, SHANGHAI),
        timezone="Asia/Shanghai",
        date_certainty=AgendaDateCertainty.ESTIMATED,
        source_reference="https://www.cninfo.com.cn/new/commonUrl?url=data/yypl",
        source_visible_at=observed_at,
        last_verified_at=observed_at,
        historical_vintage=False,
    )


class _VisibleAgenda(_AgendaRepository):
    def list_visible(self, *, as_of: datetime) -> tuple[Any, ...]:
        return tuple(
            value
            for value in self.values
            if value.source_visible_at <= as_of and value.recorded_at <= as_of
        )


class _Adapter:
    def __init__(self, router: _Router, vendor: VendorId) -> None:
        self.router = router
        self.vendor_id = vendor
        self.provider_name = vendor.value

    def is_configured(self) -> bool:
        return True

    def supports(self, _market: Market, _category: DataCategory) -> bool:
        return True

    async def get_catalyst_calendar(
        self,
        instrument: Instrument | None,
        *,
        start: date,
        end: date,
        as_of: datetime,
        release_ids: tuple[int, ...] = (),
    ) -> ProviderSuccess[CatalystCalendarBatch]:
        identity = instrument.instrument_id if instrument else None
        self.router.provider_calls.append((self.vendor_id, identity, start, end, release_ids))
        if identity in self.router.failures:
            raise ProviderUnavailableError("Synthetic provider failure")
        candidates = self.router.candidates.get(identity, ())
        batch = CatalystCalendarBatch(self.vendor_id, start, end, candidates)
        meta = ProviderResultMeta(
            vendor=self.vendor_id,
            category=DataCategory.MACRO
            if self.vendor_id is VendorId.FRED
            else DataCategory.CORPORATE_ACTIONS,
            role=SourceRole.PRIMARY,
            as_of=as_of,
            fetched_at=self.router.observed_at,
            freshness=Freshness.FRESH,
            session=TradingSession.UNKNOWN,
            latency_ms=None,
            cache_disposition=CacheDisposition.MISS,
            adjustment=None,
            data_delay_seconds=None,
            warnings=(),
        )
        success = ProviderSuccess(batch, meta)
        return self.router.mutate(success) if self.router.mutate else success


class _Router:
    def __init__(self) -> None:
        self.candidates: dict[str | None, tuple[CatalystCalendarCandidate, ...]] = {}
        self.failures: set[str | None] = set()
        self.calls: list[dict[str, Any]] = []
        self.provider_calls: list[tuple[Any, ...]] = []
        self.mutate: Any = None
        self.observed_at = NOW
        self.clock = FixedClock(NOW)

    async def execute(self, **kwargs: Any) -> RouterExecutionResult[CatalystCalendarBatch]:
        self.calls.append(kwargs)
        (vendor,) = kwargs["tool_policy"].category_chain_overrides[kwargs["category"]]
        try:
            success = await kwargs["call"](_Adapter(self, vendor))
            kwargs["result_validator"](success)
        except TradingPartnerError as error:
            return RouterExecutionResult(
                value=None,
                ok=False,
                criticality=DataCriticality.CORE,
                meta=None,
                attempts=(),
                warnings=(),
                error=error,
            )
        return RouterExecutionResult(
            value=success.value,
            ok=True,
            criticality=DataCriticality.CORE,
            meta=success.meta,
            attempts=(),
            warnings=(),
            error=None,
        )


def _service(
    instruments: tuple[Instrument, ...], *, current_window_seconds: int = 300
) -> tuple[Any, ...]:
    router, agenda, receipts = _Router(), _VisibleAgenda(), _ReceiptRepository()
    by_id = {item.instrument_id: item for item in instruments}
    service = CatalystAgendaSyncService(
        router=router,  # type: ignore[arg-type]
        agenda_repository=agenda,  # type: ignore[arg-type]
        sync_repository=receipts,
        scope_reader=_Scope(tuple(by_id)),  # type: ignore[arg-type]
        instrument_uow_factory=lambda: _Uow(by_id),  # type: ignore[arg-type]
        calendar_codec=catalyst_calendar_codec(),
        clock=router.clock,
        id_generator=SequentialIdGenerator(),
        cninfo_current_window_seconds=current_window_seconds,
    )
    return service, router, agenda, receipts


@pytest.mark.asyncio
async def test_cninfo_route_uses_shanghai_window_and_preserves_yahoo_fred() -> None:
    cn, us = _instrument(), _instrument("SYNTH")
    service, router, _agenda, _receipts = _service((cn, us))
    result = await service.sync(CatalystAgendaSyncInput(fred_release_ids=(10,)))
    by_vendor = {call[0]: call for call in router.provider_calls}
    assert by_vendor[VendorId.CNINFO][2:4] == (date(2026, 10, 23), date(2026, 11, 22))
    assert by_vendor[VendorId.YFINANCE][2:4] == (date(2026, 10, 22), date(2026, 11, 21))
    assert by_vendor[VendorId.FRED][-1] == (10,)
    cn_call = next(call for call in router.calls if call["market"] is Market.A_SHARE)
    assert cn_call["operation_name"] == "catalyst.cninfo_reservation_calendar.v1"
    assert cn_call["category"] is DataCategory.CORPORATE_ACTIONS
    assert result.eligible_instrument_count == 2
    assert result.window_end == datetime(2026, 11, 22, 23, 59, 59, 999999, SHANGHAI)


@pytest.mark.asyncio
async def test_unsupported_a_share_scope_is_attributed_to_cninfo() -> None:
    cn = _instrument()
    instruments = (
        cn,
        _instrument("000001.SZ"),
        _instrument("430001.BJ"),
        _instrument("510001.SH", asset=AssetType.ETF),
        replace(_instrument("600002.SH"), exchange="SZSE"),
    )
    service, router, _agenda, _receipts = _service(instruments)
    result = await service.sync(CatalystAgendaSyncInput())
    assert len(router.calls) == 2
    unsupported = [
        item
        for item in result.provider_results
        if item.status == AgendaSyncProviderStatus.SKIPPED and item.vendor == VendorId.CNINFO
    ]
    assert len(unsupported) == 3


@pytest.mark.asyncio
async def test_exact_instrument_and_period_identity_revisions_and_idempotency() -> None:
    one, two = _instrument(), _instrument("000001.SZ")
    service, router, agenda, _receipts = _service((one, two))
    for instrument in (one, two):
        router.candidates[instrument.instrument_id] = (
            _candidate(instrument.instrument_id, PERIOD, date(2026, 10, 30)),
        )
    request = CatalystAgendaSyncInput(idempotency_key="same-attempt")
    first = await service.sync(request)
    assert first.appended_count == 2
    assert "AGENDA_EVENT_IDENTITY_UNCERTAIN" not in first.limitation_codes
    assert len(agenda.logical) == 2
    assert (await service.sync(request)).receipt_id == first.receipt_id
    assert len(router.calls) == 2
    unchanged = await service.sync(CatalystAgendaSyncInput(idempotency_key="unchanged"))
    assert unchanged.unchanged_count == 2 and len(agenda.values) == 2
    router.candidates[one.instrument_id] = (
        _candidate(one.instrument_id, PERIOD, date(2026, 10, 26)),
        _candidate(one.instrument_id, "2026-06-30", date(2026, 10, 27)),
    )
    router.observed_at = NOW + timedelta(seconds=1)
    router.clock.set(router.observed_at)
    router.candidates = {
        key: tuple(
            replace(item, source_visible_at=router.observed_at, last_verified_at=router.observed_at)
            for item in values
        )
        for key, values in router.candidates.items()
    }
    changed = await service.sync(CatalystAgendaSyncInput(idempotency_key="changed"))
    assert changed.appended_count == changed.revised_count == changed.date_drift_count == 1
    assert len(agenda.logical) == 3
    one_period = [
        v
        for v in agenda.values
        if v.instrument_id == one.instrument_id and v.fiscal_period == PERIOD
    ]
    assert [v.version for v in one_period] == [1, 2]
    assert one_period[0].window_start.date() == date(2026, 10, 30)
    assert one_period[1].window_start.date() == date(2026, 10, 26)


@pytest.mark.asyncio
async def test_late_observation_cannot_roll_back_newer_schedule_and_conflicts_are_explicit() -> (
    None
):
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,))
    router.clock.set(NOW + timedelta(seconds=10))

    async def deliver(day: date, observed_at: datetime, *, title: str = "Scheduled report") -> Any:
        router.observed_at = observed_at
        router.candidates[cn.instrument_id] = (
            replace(
                _candidate(cn.instrument_id, PERIOD, day, observed_at=observed_at), title=title
            ),
        )
        return await service.sync(CatalystAgendaSyncInput(fred_release_ids=(10,)))

    newer = NOW + timedelta(seconds=2)
    await deliver(date(2026, 10, 26), newer)
    late = await deliver(date(2026, 10, 30), NOW + timedelta(seconds=1))
    assert late.unchanged_count == 1 and late.revised_count == 0
    assert "CNINFO_OLDER_OBSERVATION_IGNORED" in late.limitation_codes
    assert len(agenda.values) == 1 and agenda.values[0].last_verified_at == newer
    conflict = await deliver(date(2026, 10, 28), newer)
    assert conflict.status == AgendaSyncStatus.PARTIAL
    assert "CNINFO_OBSERVATION_CONFLICT" in conflict.limitation_codes
    metadata_conflict = await deliver(date(2026, 10, 26), newer, title="Conflicting source title")
    assert "CNINFO_OBSERVATION_CONFLICT" in metadata_conflict.limitation_codes
    assert len(agenda.values) == 1 and agenda.values[0].window_start.date() == date(2026, 10, 26)
    later = await deliver(date(2026, 10, 25), NOW + timedelta(seconds=3))
    assert later.date_drift_count == 1 and later.revised_count == 1
    assert [value.version for value in agenda.values] == [1, 2]
    assert agenda.values[-1].window_start.date() == date(2026, 10, 25)


@pytest.mark.asyncio
async def test_empty_or_failed_query_does_not_close_schedule_and_failure_is_cninfo() -> None:
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,))
    router.candidates[cn.instrument_id] = (
        _candidate(cn.instrument_id, PERIOD, date(2026, 10, 26)),
    )
    await service.sync(CatalystAgendaSyncInput())
    router.candidates[cn.instrument_id] = ()
    empty = await service.sync(CatalystAgendaSyncInput())
    assert empty.succeeded_scope_count == 1 and empty.candidate_count == 0
    router.failures.add(cn.instrument_id)
    failed = await service.sync(CatalystAgendaSyncInput())
    failure = next(
        item for item in failed.provider_results if item.status == AgendaSyncProviderStatus.FAILED
    )
    assert failure.vendor == VendorId.CNINFO
    assert len(agenda.values) == 1 and agenda.values[0].status is AgendaItemStatus.UPCOMING


@pytest.mark.asyncio
async def test_observation_is_not_backdated_and_closed_item_is_not_reopened() -> None:
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,))
    router.candidates[cn.instrument_id] = (
        _candidate(cn.instrument_id, PERIOD, date(2026, 10, 26)),
    )
    await service.sync(CatalystAgendaSyncInput(as_of=NOW - timedelta(minutes=1)))
    assert agenda.list_visible(as_of=NOW - timedelta(microseconds=1)) == ()
    assert agenda.values[0].source_visible_at == NOW
    agenda.values[0] = replace(agenda.values[0], status=AgendaItemStatus.CANCELLED)
    router.candidates[cn.instrument_id] = (
        _candidate(cn.instrument_id, PERIOD, date(2026, 10, 27)),
    )
    result = await service.sync(CatalystAgendaSyncInput())
    assert result.unchanged_count == 1
    assert len(agenda.values) == 1 and agenda.values[0].status is AgendaItemStatus.CANCELLED


@pytest.mark.asyncio
async def test_historical_cninfo_request_is_rejected_before_router_or_cache_access() -> None:
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,), current_window_seconds=12)
    router.candidates[cn.instrument_id] = (
        _candidate(cn.instrument_id, PERIOD, date(2026, 10, 26)),
    )
    result = await service.sync(CatalystAgendaSyncInput(as_of=NOW - timedelta(seconds=13)))
    assert not router.calls and not router.provider_calls and not agenda.values
    assert result.failed_scope_count == 1
    failure = next(
        item for item in result.provider_results if item.status == AgendaSyncProviderStatus.FAILED
    )
    assert failure.vendor == VendorId.CNINFO


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True])
async def test_cached_observation_after_requested_cutoff_is_rejected(empty: bool) -> None:
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,))
    if not empty:
        router.candidates[cn.instrument_id] = (
            _candidate(cn.instrument_id, PERIOD, date(2026, 10, 26)),
        )
    router.mutate = lambda success: replace(
        success, meta=replace(success.meta, cache_disposition=CacheDisposition.HIT)
    )
    result = await service.sync(CatalystAgendaSyncInput(as_of=NOW - timedelta(seconds=1)))
    assert result.failed_scope_count == 1 and not agenda.values
    # An already-visible current observation remains reusable.
    current = await service.sync(CatalystAgendaSyncInput(as_of=NOW))
    assert current.failed_scope_count == 0
    assert current.appended_count == (0 if empty else 1)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "defect", ["instrument", "window", "batch", "observation", "future", "duplicate"]
)
async def test_cninfo_route_rejects_foreign_or_inconsistent_candidates(defect: str) -> None:
    cn = _instrument()
    service, router, agenda, _receipts = _service((cn,))
    candidate = _candidate(cn.instrument_id, PERIOD, date(2026, 10, 26))
    if defect == "instrument":
        candidate = replace(candidate, instrument_id=_instrument("000001.SZ").instrument_id)
    elif defect == "window":
        candidate = _candidate(cn.instrument_id, PERIOD, date(2026, 11, 23))
    elif defect == "observation":
        candidate = replace(candidate, source_visible_at=NOW - timedelta(days=1))
    elif defect == "future":
        candidate = replace(
            candidate,
            source_visible_at=NOW + timedelta(seconds=1),
            last_verified_at=NOW + timedelta(seconds=1),
        )
    router.candidates[cn.instrument_id] = (
        (candidate, candidate) if defect == "duplicate" else (candidate,)
    )
    if defect == "batch":
        router.mutate = lambda success: replace(
            success, value=replace(success.value, start=date(2026, 10, 22))
        )
    if defect == "future":
        router.mutate = lambda success: replace(
            success, meta=replace(success.meta, fetched_at=NOW + timedelta(seconds=1))
        )
    result = await service.sync(CatalystAgendaSyncInput())
    assert result.failed_scope_count == 1 and result.candidate_count == 0
    failure = next(
        item for item in result.provider_results if item.status == AgendaSyncProviderStatus.FAILED
    )
    assert failure.vendor == VendorId.CNINFO and failure.error_code == "DATA_CONTRACT_ERROR"
    assert not agenda.values
