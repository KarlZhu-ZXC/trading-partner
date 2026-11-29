"""Bounded current CNINFO reservations; scheduled dates are not publication times."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from datetime import date, datetime, time
from urllib.parse import urlencode

from application.ports.clock import Clock
from application.ports.http_transport import HttpRequest, HttpTransport
from domain.catalyst_agenda.calendar import CatalystCalendarBatch, CatalystCalendarCandidate
from domain.catalyst_agenda.enums import AgendaDateCertainty, AgendaItemKind
from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.instruments.models import Instrument
from infrastructure.providers.a_share._parsing import (
    SHANGHAI,
    content_type_matches,
    loads_json_decimal,
)

SOURCE_PAGE = "https://www.cninfo.com.cn/new/commonUrl?url=data/yypl"
PERIODS_URL = "https://www.cninfo.com.cn/new/information/getSelectData"
RESERVATIONS_URL = "https://www.cninfo.com.cn/new/information/getPrbookInfo"
LIMITATION_CODES = (
    "CNINFO_RESERVATION_CURRENT_ONLY",
    "CNINFO_RESERVATION_RECENT_FOUR_PERIODS",
    "CNINFO_RESERVATION_OBSERVED_TIME_ONLY",
    "CNINFO_RESERVATION_REVISION_HISTORY_INCOMPLETE",
)
_SCHEDULE_FIELDS = ("f002d_0102", "f003d_0102", "f004d_0102", "f005d_0102")
_DATE_FIELDS = (*_SCHEDULE_FIELDS, "f006d_0102")
_QUARTER_ENDS = {(3, 31), (6, 30), (9, 30), (12, 31)}
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_SYMBOL = re.compile(r"([0-9]{6})\.(SH|SZ)")


def _invalid(rule: str) -> DataContractError:
    return DataContractError(
        "CNINFO filing reservation response failed contract validation",
        details={"vendor": VendorId.CNINFO.value, "operation": "catalyst_calendar", "rule": rule},
    )


def require_calendar_instrument(instrument: Instrument | None) -> tuple[str, str]:
    """No padding, suffix inference, issuer-name matching, or ETF fallback."""
    if (
        not isinstance(instrument, Instrument)
        or instrument.market is not Market.A_SHARE
        or instrument.asset_type is not AssetType.EQUITY
    ):
        raise _invalid("instrument_scope")
    match = _SYMBOL.fullmatch(instrument.symbol)
    if match is None:
        raise _invalid("instrument_symbol")
    code, suffix = match.groups()
    exchanges = {"SH": {"SSE", "XSHG"}, "SZ": {"SZSE", "XSHE"}}
    if instrument.exchange not in exchanges[suffix]:
        raise _invalid("instrument_exchange")
    return code, suffix


def require_calendar_window(start: date, end: date) -> None:
    if type(start) is not date or type(end) is not date or end < start:
        raise _invalid("window")


def _date(value: object, *, blank: bool = False) -> date | None:
    if blank and value == "":
        return None
    if not isinstance(value, str) or _DATE.fullmatch(value) is None:
        raise _invalid("date_format")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise _invalid("date_value") from None


def _periods(payload: object, *, today: date) -> tuple[str, ...]:
    if not isinstance(payload, list) or not 1 <= len(payload) <= 4:
        raise _invalid("report_period_coverage_unavailable")
    periods: list[str] = []
    for row in payload:
        if not isinstance(row, dict):
            raise _invalid("report_period_row")
        period = _date(row.get("value0"))
        if period is None or (period.month, period.day) not in _QUARTER_ENDS or period > today:
            raise _invalid("report_period_end")
        label = row.get("value1")
        if not isinstance(label, str) or not label.strip():
            raise _invalid("report_period_label")
        if period.isoformat() in periods:
            raise _invalid("duplicate_report_period")
        periods.append(period.isoformat())
    return tuple(periods)


def _reservation(
    payload: object, *, code: str, org_id: str, period: str
) -> tuple[date | None, date | None] | None:
    if not isinstance(payload, dict):
        raise _invalid("reservation_page")
    rows = payload.get("prbookinfos")
    total = payload.get("totalRows")
    pages = payload.get("totalPages")
    # Official zero-hit pages use null; no other null/missing page is complete.
    if (
        "prbookinfos" in payload
        and rows is None
        and type(total) is int
        and total == 0
        and type(pages) is int
        and pages == 0
        and payload.get("hasNextPage") is False
    ):
        rows = []
    if (
        not isinstance(rows, list)
        or len(rows) > 2
        or type(total) is not int
        or type(pages) is not int
        or total != len(rows)
        or pages != (1 if total else 0)
        or payload.get("hasNextPage") is not False
        or type(payload.get("hasPreviousPage")) is not bool
    ):
        raise _invalid("incomplete_or_invalid_page")
    unique: list[tuple[date | None, ...]] = []
    for row in rows:
        if not isinstance(row, dict):
            raise _invalid("reservation_row")
        if (
            row.get("seccode") != code
            or row.get("orgId") != org_id
            or row.get("f001d_0102") != period
        ):
            raise _invalid("reservation_identity")
        if not isinstance(row.get("secname"), str) or not row["secname"].strip():
            raise _invalid("reservation_name")
        # Deliberately ignore latest_time: its meaning is undocumented.
        dates = tuple(_date(row.get(field), blank=True) for field in _DATE_FIELDS)
        if any(day is not None and day < date.fromisoformat(period) for day in dates):
            raise _invalid("date_before_report_period")
        if dates not in unique:
            unique.append(dates)
    if len(unique) > 1:
        raise _invalid("conflicting_reservations")
    if not unique:
        return None
    dates = unique[0]
    scheduled = next((day for day in reversed(dates[:-1]) if day is not None), None)
    return scheduled, dates[-1]


async def fetch_reservation_calendar(
    *,
    transport: HttpTransport,
    clock: Clock,
    instrument: Instrument,
    code: str,
    org_id: str,
    start: date,
    end: date,
    now: datetime,
    as_of: datetime,
    timeout_seconds: float,
    user_agent: str,
    check_status: Callable[[int], None],
) -> tuple[CatalystCalendarBatch, datetime]:
    """One period request and at most four bounded per-Instrument requests."""

    async def post(url: str, form: Mapping[str, str]) -> object:
        response = await transport.send(
            HttpRequest(
                method="POST",
                url=url,
                params={},
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                    "User-Agent": user_agent,
                    "Referer": SOURCE_PAGE,
                },
                body=urlencode(form).encode("utf-8"),
                timeout_seconds=timeout_seconds,
            )
        )
        check_status(response.status_code)
        if not content_type_matches(response.headers, allowed_substrings=("application/json",)):
            raise _invalid("content_type")
        return loads_json_decimal(response.body)

    periods = _periods(
        await post(PERIODS_URL, {"rows": "4"}), today=as_of.astimezone(SHANGHAI).date()
    )
    reservations: list[tuple[str, tuple[date | None, date | None] | None]] = []
    for period in periods:
        payload = await post(
            RESERVATIONS_URL,
            {
                "sectionTime": period,
                "firstTime": "",
                "lastTime": "",
                "market": "szsh",
                "stockCode": code,
                "orderClos": "1",
                "isDesc": "false",
                "pagesize": "2",
                "pagenum": "1",
            },
        )
        reservations.append(
            (period, _reservation(payload, code=code, org_id=org_id, period=period))
        )
    fetched_at = clock.now()
    require_aware_datetime(fetched_at, field_name="fetched_at")
    if fetched_at < now:
        raise _invalid("clock_regressed")
    today = fetched_at.astimezone(SHANGHAI).date()
    warnings = list(LIMITATION_CODES)
    candidates: list[CatalystCalendarCandidate] = []
    for period, reservation in reservations:
        if reservation is None:
            warnings.append("CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE")
            continue
        scheduled, actual = reservation
        if actual is not None:
            warnings.append("CNINFO_RESERVATION_ALREADY_DISCLOSED")
            continue
        if scheduled is None:
            warnings.append("CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE")
            continue
        if not start <= scheduled <= end or scheduled < today:
            warnings.append("CNINFO_RESERVATION_OUTSIDE_WINDOW")
            continue
        candidates.append(
            CatalystCalendarCandidate(
                vendor=VendorId.CNINFO,
                instrument_id=instrument.instrument_id,
                kind=AgendaItemKind.FILING,
                title=f"{instrument.symbol} {period} 定期报告预约披露",
                fiscal_period=period,
                upstream_event_key=period,
                window_start=datetime.combine(scheduled, time.min, tzinfo=SHANGHAI),
                window_end=datetime.combine(scheduled, time.max, tzinfo=SHANGHAI),
                timezone="Asia/Shanghai",
                date_certainty=AgendaDateCertainty.ESTIMATED,
                source_reference=SOURCE_PAGE,
                source_visible_at=fetched_at,
                last_verified_at=fetched_at,
                historical_vintage=False,
            )
        )
    return (
        CatalystCalendarBatch(
            vendor=VendorId.CNINFO,
            start=start,
            end=end,
            candidates=tuple(
                sorted(candidates, key=lambda item: (item.window_start, item.upstream_event_key))
            ),
            limitation_codes=tuple(dict.fromkeys(warnings)),
        ),
        fetched_at,
    )
