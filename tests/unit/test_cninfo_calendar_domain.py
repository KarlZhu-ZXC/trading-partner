from dataclasses import replace
from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

import pytest

from domain.catalyst_agenda.calendar import CatalystCalendarCandidate
from domain.catalyst_agenda.enums import AgendaDateCertainty, AgendaItemKind
from domain.common.enums import VendorId
from domain.common.errors import DataContractError


def candidate() -> CatalystCalendarCandidate:
    zone = ZoneInfo('Asia/Shanghai')
    day = date(2026, 10, 26)
    observed = datetime(2026, 10, 23, 1, tzinfo=UTC)
    return CatalystCalendarCandidate(
        vendor=VendorId.CNINFO,
        instrument_id='equity:A_SHARE:600025.SH',
        kind=AgendaItemKind.FILING,
        title='2026-09-30 scheduled report',
        fiscal_period='2026-09-30',
        upstream_event_key='2026-09-30',
        window_start=datetime.combine(day, time.min, zone),
        window_end=datetime.combine(day, time.max, zone),
        timezone='Asia/Shanghai',
        date_certainty=AgendaDateCertainty.ESTIMATED,
        source_reference='https://www.cninfo.com.cn/new/commonUrl?url=data/yypl',
        source_visible_at=observed,
        last_verified_at=observed,
        historical_vintage=False,
    )


def test_cninfo_identity_is_report_period_and_shanghai_day_not_date_of_revision() -> None:
    original = candidate()
    changed = replace(original, window_start=original.window_start.replace(day=24),
                      window_end=original.window_end.replace(day=24))
    assert changed.upstream_event_key == original.upstream_event_key
    # Equivalent UTC instants retain the same Shanghai calendar day.
    replace(original, window_start=original.window_start.astimezone(UTC),
            window_end=original.window_end.astimezone(UTC))


@pytest.mark.parametrize('change', [
    {'instrument_id': None},
    {'instrument_id': 'equity:US:NVDA'},
    {'instrument_id': 'etf:A_SHARE:510300.SH'},
    {'instrument_id': 'equity:A_SHARE:920001.BJ'},
    {'fiscal_period': '2026-09-29'},
    {'fiscal_period': '0000-09-30'},
    {'upstream_event_key': '2026-10-26'},
    {'kind': AgendaItemKind.EARNINGS},
    {'historical_vintage': True},
    {'date_certainty': AgendaDateCertainty.CONFIRMED},
    {'timezone': 'UTC'},
    {'window_start': datetime(2026, 10, 26, tzinfo=UTC)},
    {'window_end': datetime(2026, 10, 27, tzinfo=UTC)},
])
def test_cninfo_candidate_rejects_unsupported_identity_and_claims(change: dict) -> None:
    with pytest.raises(DataContractError):
        replace(candidate(), **change)
