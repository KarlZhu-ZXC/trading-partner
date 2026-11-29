from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest

from application.ports.market_session_calendar import MarketSession
from domain.common.errors import DataContractError
from domain.portfolio.cycle_excursion import NEW_YORK, ReportedCashDividend, ReportedShareSplit
from infrastructure.providers.us.moomoo_execution_prices import (
    _SHARE_ACTION_FIELDS,
    _book_side,
    _cash_only_action,
    _regular_turnover,
    _reported_cash_dividends,
    _reported_split,
)


@pytest.mark.parametrize(("payload", "before", "after"), [
    ({"split_base": 1.0, "split_ert": 10.0, "split_ratio": 0.1}, 1, 10),
    ({"join_base": 5.0, "join_ert": 1.0, "split_ratio": 5.0}, 5, 1),
])
def test_open_d_share_units_preserve_reported_direction(payload, before, after):
    day = date(2024, 6, 10)
    assert _reported_split(payload, day) == ReportedShareSplit(day, before, after)


def test_open_d_cash_dividend_preserves_the_reported_amount_and_withholds_conflicts():
    first, second = date(2025, 6, 2), date(2025, 7, 2)
    rows = [
        (first, {"per_cash_div": 0.35}),
        (first, {"per_cash_div": "0.35"}),
        (second, {"per_cash_div": "0.20"}),
        (second, {"per_cash_div": "0.23"}),
    ]
    assert _reported_cash_dividends(rows) == (ReportedCashDividend(first, Decimal("0.35")),)


def test_regular_turnover_sums_reported_amounts_through_early_close_and_rejects_gaps():
    opened = datetime(2025, 11, 28, 14, 30, tzinfo=UTC)
    closed = opened + timedelta(minutes=210)
    session = MarketSession(opened.date(), closed, opened)
    rows = [
        {
            "code": "US.SYN", "volume": 1, "turnover": "10.05",
            "time_key": (opened + timedelta(minutes=index)).astimezone(NEW_YORK)
            .replace(tzinfo=None).isoformat(),
        }
        for index in range(1, 211)
    ]
    assert _regular_turnover(rows, "US.SYN", (session,)) == ((closed, Decimal("2110.50")),)
    with pytest.raises(DataContractError, match="regular-session minute grid"):
        _regular_turnover(rows[1:], "US.SYN", (session,))


def test_order_book_preserves_displayed_size_and_rejects_wrong_price_order():
    rows = [(12.15, 2.75, 1, {}), ("12.14", 20, 3, {})]
    assert _book_side(rows, bid=True) == (
        (Decimal("12.15"), Decimal("2.75")), (Decimal("12.14"), Decimal("20")),
    )
    with pytest.raises(ValueError, match="prices are not ordered"):
        _book_side(rows, bid=False)


def test_cash_only_classification_requires_explicit_absence_of_share_actions():
    row = dict.fromkeys(_SHARE_ACTION_FIELDS, float("nan"))
    assert _cash_only_action(row)
    assert not _cash_only_action({**row, "split_ratio": 0.1})
    assert not _cash_only_action({**row, "special_dividend": 0.01})
    row.pop("spin_off_base")
    assert not _cash_only_action(row)
