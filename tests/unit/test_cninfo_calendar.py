"""Synthetic public reservation contracts; no live providers or private data."""

from __future__ import annotations

import copy
import json
from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

import pytest

from a_share_fixture_transport import ScriptedHttpTransport
from application.dto.provider_state import CacheEntry
from application.ports.http_transport import HttpResponse
from conftest import FixedClock
from domain.catalyst_agenda.enums import AgendaDateCertainty, AgendaItemKind
from domain.common.enums import AssetType, DataCategory, Market, VendorId
from domain.common.errors import (
    DataContractError,
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from domain.instruments.models import Instrument
from infrastructure.providers.a_share.cninfo import CninfoAShareAdapter
from infrastructure.providers.a_share.cninfo_calendar import (
    LIMITATION_CODES,
    PERIODS_URL,
    RESERVATIONS_URL,
    SOURCE_PAGE,
)
from infrastructure.providers.us.catalyst_calendar_codecs import catalyst_calendar_codec

NOW = datetime(2026, 10, 22, 19, tzinfo=UTC)
START = date(2026, 10, 23)
END = date(2026, 11, 22)
PERIOD = "2026-09-30"
SHANGHAI = ZoneInfo("Asia/Shanghai")


def _instrument(symbol: str = "600123.SH", *, asset: AssetType = AssetType.EQUITY) -> Instrument:
    return Instrument(
        instrument_id=f"{asset.value}:A_SHARE:{symbol}",
        symbol=symbol,
        name="Synthetic issuer",
        market=Market.A_SHARE,
        exchange="SSE" if symbol.endswith(".SH") else "SZSE",
        currency="CNY",
        timezone="Asia/Shanghai",
        asset_type=asset,
    )


def _periods(*periods: str) -> list[dict[str, str]]:
    return [{"value0": value, "value1": "Synthetic report"} for value in periods or (PERIOD,)]


def _row(**changes: object) -> dict[str, object]:
    return {
        "seccode": "600123",
        "secname": "Synthetic issuer",
        "orgId": "synthetic123",
        "f001d_0102": PERIOD,
        "f002d_0102": "2026-10-30",
        "f003d_0102": "2026-10-26",
        "f004d_0102": "",
        "f005d_0102": "",
        "f006d_0102": "",
        "latest_time": "not-a-publication-time",
        **changes,
    }


def _page(*rows: object, **changes: object) -> dict[str, object]:
    return {
        "prbookinfos": list(rows),
        "totalRows": len(rows),
        "totalPages": 1 if rows else 0,
        "hasNextPage": False,
        "hasPreviousPage": False,
        **changes,
    }


def _json(payload: object) -> HttpResponse:
    return HttpResponse(
        200, {"content-type": "application/json;charset=UTF-8"}, json.dumps(payload).encode()
    )


def _adapter(
    *payloads: object,
    clock: FixedClock | None = None,
    **kwargs: object,
) -> tuple[CninfoAShareAdapter, ScriptedHttpTransport]:
    transport = ScriptedHttpTransport([_json(payload) for payload in payloads])
    adapter = CninfoAShareAdapter(
        transport,
        clock=clock or FixedClock(NOW),
        org_id_map={"600123": "synthetic123", "000123": "syntheticSZ"},
        **kwargs,
    )
    return adapter, transport


async def _fetch(adapter: CninfoAShareAdapter, **kwargs: object):
    return await adapter.get_catalyst_calendar(
        kwargs.pop("instrument", _instrument()),
        start=kwargs.pop("start", START),
        end=kwargs.pop("end", END),
        as_of=kwargs.pop("as_of", NOW),
        **kwargs,
    )


@pytest.mark.asyncio
async def test_meeting_index_preserves_same_title_as_distinct_dated_documents() -> None:
    first, last = date(2026, 9, 11), date(2026, 10, 4)
    rows = [
        {
            "secCode": "600123",
            "orgId": "synthetic123",
            "announcementId": key,
            "announcementTime": label,
            "adjunctUrl": f"finalpage/{day}/{key}.PDF",
            "announcementTitle": "<em>同一届次</em>通知",
        }
        for key, day, label in (
            ("124", last, "2026-10-04 07:52:08"),
            ("123", first, "2026-09-11"),
        )
    ]
    adapter, transport = _adapter(
        {"totalRecordNum": 3, "hasMore": True, "announcements": rows},
        {
            "totalRecordNum": 1,
            "hasMore": False,
            "announcements": [{**rows[0], "orgId": "foreign-issuer"}],
        },
    )
    result = await adapter.get_meeting_notices(_instrument(), start=first, end=last, as_of=NOW)
    index = result.value
    assert index.observed_at == NOW
    assert index.truncated and index.reported_count == 3
    assert [(notice.announcement_id, notice.disclosure_date) for notice in index.notices] == [
        ("123", first),
        ("124", last),
    ]
    assert {notice.title for notice in index.notices} == {"同一届次通知"}
    assert index.notices[0].published_at is None
    assert index.notices[1].published_at == datetime(2026, 10, 4, 7, 52, 8, tzinfo=SHANGHAI)
    assert index.notices[0].source_url == "https://static.cninfo.com.cn/finalpage/2026-09-11/123.PDF"
    form = parse_qs((transport.requests[0].body or b"").decode())
    assert form["stock"] == ["600123,synthetic123"]
    assert form["category"] == ["category_gddh_szsh"]
    assert form["seDate"] == ["2026-09-11~2026-10-04"]
    with pytest.raises(DataContractError, match="foreign issuer"):
        await adapter.get_meeting_notices(_instrument(), start=first, end=last, as_of=NOW)


@pytest.mark.asyncio
async def test_meeting_pages_preserve_cutoff_and_report_repeated_page_as_incomplete() -> None:
    first, last = date(2026, 9, 20), date(2026, 9, 21)
    labels = ("2026-09-21 11:36:42", "2026-09-21 07:52:08", "2026-09-21")
    rows = [
        {
            "secCode": "600123", "orgId": "synthetic123", "announcementId": str(index),
            "announcementTime": label, "adjunctUrl": f"finalpage/{label[:10]}/{index}.PDF",
            "announcementTitle": "Synthetic notice",
        }
        for index, label in enumerate((*labels, *((str(first),) * 9)), 1)
    ]
    one = {"totalRecordNum": 12, "hasMore": True, "totalpages": 1, "announcements": rows[:10]}
    two = {"totalRecordNum": 12, "hasMore": False, "totalpages": 1, "announcements": rows[10:]}
    overlap = {**two, "announcements": [rows[9], rows[10]]}
    adapter, transport = _adapter(one, two, one, overlap)
    cutoff = datetime(2026, 9, 21, 10, tzinfo=SHANGHAI)
    index = (await adapter.get_meeting_notices(
        _instrument(), start=first, end=last, as_of=NOW, publication_cutoff=cutoff,
    )).value
    assert not index.truncated and index.pages_read == 2 and index.reported_count == 12
    assert index.publication_cutoff == cutoff and index.withheld_by_cutoff == 2
    assert {row.announcement_id for row in index.notices} == {"2", *map(str, range(4, 13))}
    incomplete = (await adapter.get_meeting_notices(
        _instrument(), start=first, end=last, as_of=NOW,
    )).value
    assert incomplete.truncated and incomplete.pages_read == 1
    assert {row.announcement_id for row in incomplete.notices} == set(map(str, range(1, 11)))
    assert [parse_qs((r.body or b"").decode())["pageNum"] for r in transport.requests] == [
        ["1"], ["2"], ["1"], ["2"],
    ]


@pytest.mark.asyncio
async def test_meeting_review_preserves_predecessors_and_same_title_restart(monkeypatch) -> None:
    edition = "2026年第一次临时股东会"
    original = f"关于召开{edition}的通知"
    moved = f"关于{edition}的延期公告"
    cancelled = f"关于取消{edition}的公告"
    notices = (
        ("101", "2026-03-21", original, "2026-015", "股东会召开日期:2026年4月8日"),
        ("102", "2026-03-31", moved, "2026-017",
         "原股东会召开日期:2026年4月8日。延期后的召开时间:2026年4月15日。公告编号:2026-015"),
        ("103", "2026-04-11", cancelled, "2026-021", "取消的股东会的召开日期:2026年4月15日"),
        ("104", "2026-07-04", original, "2026-053", "股东会召开日期:2026年7月20日"),
    )
    rows = [
        {
            "secCode": "600123", "orgId": "synthetic123", "announcementId": key,
            "announcementTime": day, "adjunctUrl": f"finalpage/{day}/{key}.PDF",
            "announcementTitle": title,
        }
        for key, day, title, _, _ in notices
    ]
    payload = {"totalRecordNum": len(rows), "hasMore": False, "announcements": rows}
    adapter, _ = _adapter(payload, payload)
    texts = {
        key: f"证券代码:600123公告编号:{number}。{title}。{body}"
        for key, _, title, number, body in notices
    }

    async def read_pdf(url):
        return texts[url.rsplit("/", 1)[1].removesuffix(".PDF")]

    monkeypatch.setattr(adapter, "_read_meeting_pdf", read_pdf)
    first, last = date(2026, 3, 20), date(2026, 7, 21)
    first_result = await adapter.get_meeting_notices(
        _instrument(), start=first, end=last, as_of=NOW, original_id="101",
    )
    review = first_result.value.revision_review
    assert review.original_meeting_date == date(2026, 4, 8)
    assert [
        (row.announcement_id, row.predecessor_id, row.matched_by, row.meeting_date)
        for row in review.revisions
    ] == [
        ("102", "101", "issuer_notice_number", date(2026, 4, 15)),
        ("103", "102", "prior_schedule", None),
    ]
    assert review.unverified_ids == ()
    reopened = await adapter.get_meeting_notices(
        _instrument(), start=first, end=last, as_of=NOW, original_id="104",
    )
    assert reopened.value.revision_review.original_meeting_date == date(2026, 7, 20)
    assert reopened.value.revision_review.revisions == ()


@pytest.mark.asyncio
async def test_four_period_bound_exact_identity_and_latest_revision_not_latest_date() -> None:
    periods = (PERIOD, "2026-06-30", "2026-03-31", "2025-12-31")
    adapter, transport = _adapter(
        _periods(*periods),
        _page(_row()),
        _page(_row(f001d_0102=periods[1], f006d_0102="2026-08-20")),
        _page(),
        _page(_row(f001d_0102=periods[3], f002d_0102="", f003d_0102="")),
    )
    result = await _fetch(adapter)
    assert result.meta.vendor is VendorId.CNINFO
    assert result.meta.category is DataCategory.CORPORATE_ACTIONS
    assert result.meta.warnings == result.value.limitation_codes
    assert set(LIMITATION_CODES) <= set(result.meta.warnings)
    assert "CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE" in result.meta.warnings
    assert "CNINFO_RESERVATION_ALREADY_DISCLOSED" in result.meta.warnings
    (candidate,) = result.value.candidates
    assert candidate.instrument_id == _instrument().instrument_id
    assert candidate.upstream_event_key == candidate.fiscal_period == PERIOD
    assert candidate.kind is AgendaItemKind.FILING
    assert candidate.date_certainty is AgendaDateCertainty.ESTIMATED
    assert candidate.window_start == datetime(2026, 10, 26, tzinfo=SHANGHAI)
    assert candidate.window_end == datetime.combine(date(2026, 10, 26), time.max, SHANGHAI)
    assert candidate.source_reference == SOURCE_PAGE
    assert (
        candidate.source_visible_at == candidate.last_verified_at == result.meta.fetched_at == NOW
    )
    assert candidate.historical_vintage is False
    assert len(transport.requests) == 5
    assert transport.requests[0].url == PERIODS_URL
    assert parse_qs(transport.requests[0].body.decode()) == {"rows": ["4"]}
    for request, period in zip(transport.requests[1:], periods, strict=True):
        assert request.method == "POST" and request.url == RESERVATIONS_URL
        assert request.params == {}
        assert parse_qs(request.body.decode(), keep_blank_values=True) == {
            "sectionTime": [period],
            "firstTime": [""],
            "lastTime": [""],
            "market": ["szsh"],
            "stockCode": ["600123"],
            "orderClos": ["1"],
            "isDesc": ["false"],
            "pagesize": ["2"],
            "pagenum": ["1"],
        }
        assert not {"Cookie", "Authorization"} & request.headers.keys()
    codec = catalyst_calendar_codec()
    entry = CacheEntry(
        key="cninfo-calendar",
        category=DataCategory.CORPORATE_ACTIONS,
        market=Market.A_SHARE,
        instrument_id=_instrument().instrument_id,
        vendor=VendorId.CNINFO,
        payload_json=codec.encode(result),
        as_of=NOW,
        fetched_at=NOW,
        expires_at=NOW + timedelta(hours=1),
        freshness=result.meta.freshness,
    )
    assert codec.decode(entry).value == result.value


@pytest.mark.asyncio
async def test_exact_zero_count_null_page_is_unavailable_not_no_catalyst() -> None:
    adapter, _ = _adapter(_periods(), _page(prbookinfos=None))
    result = await _fetch(adapter)
    assert result.value.candidates == ()
    assert "CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE" in result.meta.warnings


@pytest.mark.asyncio
async def test_shenzhen_code_preserves_leading_zeroes_and_org_id() -> None:
    adapter, transport = _adapter(_periods(), _page(_row(seccode="000123", orgId="syntheticSZ")))
    result = await _fetch(adapter, instrument=_instrument("000123.SZ"))
    assert result.value.candidates[0].instrument_id == "equity:A_SHARE:000123.SZ"
    assert parse_qs(transport.requests[1].body.decode())["stockCode"] == ["000123"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "row,warning",
    [
        (_row(f006d_0102="2026-10-23"), "CNINFO_RESERVATION_ALREADY_DISCLOSED"),
        (_row(f002d_0102="", f003d_0102=""), "CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE"),
        (_row(f003d_0102="2026-12-01"), "CNINFO_RESERVATION_OUTSIDE_WINDOW"),
        (_row(f003d_0102="2026-10-22"), "CNINFO_RESERVATION_OUTSIDE_WINDOW"),
    ],
)
async def test_unusable_schedule_is_explained_without_cancellation(row, warning) -> None:
    adapter, _ = _adapter(_periods(), _page(row))
    result = await _fetch(adapter, start=date(2026, 10, 1))
    assert result.value.candidates == ()
    assert warning in result.meta.warnings


@pytest.mark.asyncio
async def test_latest_supported_ordinal_and_stable_key_survive_earlier_rescheduling() -> None:
    first, _ = _adapter(_periods(), _page(_row(f003d_0102="2026-10-31")))
    revised, _ = _adapter(_periods(), _page(_row(f003d_0102="2026-10-31", f005d_0102="2026-10-24")))
    a, b = (await _fetch(first)).value.candidates[0], (await _fetch(revised)).value.candidates[0]
    assert a.upstream_event_key == b.upstream_event_key == PERIOD
    assert b.window_start < a.window_start


@pytest.mark.asyncio
async def test_exact_duplicate_rows_are_deduplicated_but_conflicts_reject() -> None:
    row = _row()
    adapter, _ = _adapter(_periods(), _page(row, copy.deepcopy(row)))
    assert len((await _fetch(adapter)).value.candidates) == 1
    adapter, transport = _adapter(_periods(), _page(row, _row(f003d_0102="2026-10-27")))
    with pytest.raises(DataContractError, match="contract validation"):
        await _fetch(adapter)
    assert len(transport.requests) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"seccode": "600124"},
        {"orgId": "another"},
        {"f001d_0102": "2026-06-30"},
        {"f002d_0102": None},
        {"f003d_0102": "2026-1-02"},
        {"f004d_0102": "2026-02-30"},
        {"f005d_0102": "2026-10-26T00:00:00"},
        {"f006d_0102": 0},
        {"f002d_0102": "2026-09-29"},
        {"f006d_0102": "2026-09-29"},
        {"secname": ""},
    ],
)
async def test_malformed_dates_or_foreign_identity_fail_closed(changes) -> None:
    adapter, _ = _adapter(_periods(), _page(_row(**changes)))
    with pytest.raises(DataContractError):
        await _fetch(adapter)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"totalRows": True},
        {"totalRows": "1"},
        {"totalRows": 0},
        {"totalRows": 3},
        {"totalPages": 2},
        {"totalPages": 1.0},
        {"hasNextPage": True},
        {"hasNextPage": 0},
        {"hasPreviousPage": None},
        {"prbookinfos": None},
        {"prbookinfos": [_row(), _row(), _row()], "totalRows": 3},
    ],
)
async def test_incomplete_or_impossible_pagination_is_not_crawled(changes) -> None:
    adapter, transport = _adapter(_periods(), _page(_row(), **changes))
    with pytest.raises(DataContractError):
        await _fetch(adapter)
    assert len(transport.requests) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "periods",
    [
        [],
        {},
        _periods(PERIOD, PERIOD),
        _periods("2026-10-31"),
        _periods("2026-12-31"),
        _periods("2026-9-30"),
        _periods(PERIOD, "2026-06-30", "2026-03-31", "2025-12-31", "2025-09-30"),
    ],
)
async def test_invalid_period_coverage_stops_before_per_instrument_queries(periods) -> None:
    adapter, transport = _adapter(periods)
    with pytest.raises(DataContractError):
        await _fetch(adapter)
    assert len(transport.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kwargs",
    [
        {"as_of": NOW - timedelta(seconds=301)},
        {"as_of": NOW + timedelta(seconds=1)},
        {"as_of": NOW.replace(tzinfo=None)},
        {"release_ids": (10,)},
        {"instrument": None},
        {"instrument": _instrument(asset=AssetType.ETF)},
        {"instrument": _instrument("123.SZ")},
        {"instrument": _instrument("600123.BJ")},
        {"instrument": replace(_instrument(), exchange="SZSE")},
        {"instrument": _instrument("600124.SH")},
        {"start": END, "end": START},
    ],
)
async def test_invalid_scope_is_rejected_without_network(kwargs) -> None:
    adapter, transport = _adapter()
    with pytest.raises(DataContractError):
        await _fetch(adapter, **kwargs)
    assert transport.requests == []


@pytest.mark.asyncio
async def test_disabled_adapter_and_ordinary_corporate_actions_do_not_fetch_calendar() -> None:
    adapter, transport = _adapter(enabled=False)
    with pytest.raises(ProviderNotConfigured):
        await _fetch(adapter)
    assert transport.requests == []
    enabled, transport = _adapter()
    assert enabled.supports(Market.A_SHARE, DataCategory.CORPORATE_ACTIONS)
    with pytest.raises(DataContractError):
        await enabled.get_corporate_actions(_instrument(), start=START, end=END, as_of=NOW)
    assert transport.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response,error",
    [
        (HttpResponse(403, {}, b"private upstream failure"), ProviderUnavailableError),
        (HttpResponse(429, {}, b"private upstream failure"), ProviderRateLimitError),
        (HttpResponse(503, {}, b"private upstream failure"), ProviderUnavailableError),
        (HttpResponse(200, {"content-type": "text/html"}, b"login or captcha"), DataContractError),
        (HttpResponse(200, {"content-type": "application/json"}, b"not-json"), DataContractError),
    ],
)
async def test_access_and_contract_failures_never_become_empty_success(response, error) -> None:
    adapter, transport = _adapter()
    transport.responses.append(response)
    with pytest.raises(error) as exc:
        await _fetch(adapter)
    assert "private upstream failure" not in str(exc.value)
    assert len(transport.requests) == 1


@pytest.mark.asyncio
async def test_transport_timeout_is_propagated() -> None:
    class TimeoutTransport:
        async def send(self, request):
            raise ProviderTimeoutError("synthetic timeout")

    adapter = CninfoAShareAdapter(
        TimeoutTransport(), clock=FixedClock(NOW), org_id_map={"600123": "synthetic123"}
    )
    with pytest.raises(ProviderTimeoutError):
        await _fetch(adapter)


@pytest.mark.asyncio
async def test_observed_time_is_fetch_completion_not_as_of_or_latest_time() -> None:
    class AdvancingClock:
        def __init__(self):
            self.calls = 0

        def now(self):
            value = NOW + timedelta(seconds=self.calls * 10)
            self.calls += 1
            return value

    adapter, _ = _adapter(_periods(), _page(_row()), clock=AdvancingClock())
    result = await _fetch(adapter, as_of=NOW - timedelta(seconds=30))
    candidate = result.value.candidates[0]
    assert candidate.source_visible_at == candidate.last_verified_at == NOW + timedelta(seconds=10)
    assert result.meta.as_of < result.meta.fetched_at == candidate.source_visible_at
