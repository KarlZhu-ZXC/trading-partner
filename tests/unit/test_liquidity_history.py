"""First-breach facts, close-break lifecycle and exact historical visibility."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import numpy as np
import pytest

from application.dto.technical import SmartMoneyLiquidityDTO
from domain.market.models import MarketBar
from domain.technical.models import SmartMoneyLiquidity
from infrastructure.technical.smart_money_engine import analyze_smart_money

START = datetime(2026, 1, 1, tzinfo=UTC)


def level(kind="equal_high"):
    return SmartMoneyLiquidity(
        kind,
        "internal",
        Decimal(100),
        START,
        START + timedelta(days=1),
        START + timedelta(days=4),
        "swept",
        Decimal(1),
    )


def bar(day, open_, high, low, close):
    return MarketBar(
        START + timedelta(days=day),
        Decimal(open_),
        Decimal(high),
        Decimal(low),
        Decimal(close),
        Decimal(1000),
    )


def liquidity_bars():
    rows = [bar(index, "100", "101", "99", "100") for index in range(220)]
    closes = [100, 90, 100, 105, 110, 105, 100, 95, 90, 95, 100, 105, 110, 105, 100, 95, 90]
    for value in closes:
        rows.append(bar(len(rows), str(value), str(value + 1), str(value - 1), str(value)))
    rows.extend(
        (
            bar(237, "110", "113", "109", "110"),
            bar(238, "111.5", "114", "111.5", "113"),
            bar(239, "113", "114", "110", "113"),
        )
    )
    return tuple(rows)


def history():
    return (
        bar(5, "99", "102", "98", "99"),
        bar(6, "100.5", "103", "100.5", "102"),
        bar(7, "102", "104", "99", "102"),
    )


@pytest.mark.parametrize("kind", ["equal_high", "equal_low"])
def test_first_wick_reclaim_then_close_break_and_later_wick_retest(kind):
    rows = history()
    if kind == "equal_low":
        rows = tuple(
            replace(
                row,
                open=200 - row.open,
                high=200 - row.low,
                low=200 - row.high,
                close=200 - row.close,
            )
            for row in rows
        )
    original = level(kind)
    observed = original.with_breach_history(rows[0], rows[1:])
    assert [event.kind for event in observed.events] == [
        "wick_reclaim",
        "close_break",
        "break_retest",
    ]
    assert [event.bar_at for event in observed.events] == [row.timestamp for row in rows]
    assert observed.events[-1].breakout_at == rows[1].timestamp
    assert observed.events[0].extreme_price == (
        rows[0].high if kind == "equal_high" else rows[0].low
    )
    assert observed.events[-1].extreme_price == (
        rows[-1].low if kind == "equal_high" else rows[-1].high
    )
    assert observed.events[-1].open_price == rows[-1].open
    assert observed.events[-1].close_price == rows[-1].close
    assert original.events == ()


@pytest.mark.parametrize(
    ("row", "expected"),
    [
        (bar(5, "103", "104", "98", "99"), "body_reclaim"),
        (bar(5, "100.4", "103", "99", "100.5"), "close_in_band"),
        (bar(5, "100", "103", "99", "102"), "close_break"),
    ],
)
def test_first_breach_classifies_open_and_close_against_level_and_tolerance(row, expected):
    observed = level().with_breach_history(row, ())
    assert len(observed.events) == 1
    (event,) = observed.events
    assert event.kind == expected
    assert (event.open_price, event.close_price, event.extreme_price) == (
        row.open,
        row.close,
        row.high,
    )


def test_close_back_through_level_ends_the_first_breakout_before_a_later_retest():
    first = bar(5, "100", "103", "99", "102")
    failed = bar(6, "102", "103", "98", "99")
    later_retest = bar(7, "102", "104", "99", "102")
    observed = level().with_breach_history(first, (failed, later_retest))
    assert [event.kind for event in observed.events] == ["close_break", "break_failed"]
    assert observed.events[-1].bar_at == failed.timestamp
    assert observed.events[-1].breakout_at == first.timestamp


def test_normal_engine_exposes_each_event_only_after_its_source_bar():
    bars = liquidity_bars()
    full = analyze_smart_money(bars, atr=np.full(len(bars), 2.0))
    observed = [item for item in full.liquidity_levels if item.events]
    assert observed
    reference = observed[-1]
    first = reference.events[0]
    at = next(index for index, row in enumerate(bars) if row.timestamp == first.bar_at)
    before = analyze_smart_money(bars[:at], atr=np.full(at, 2.0))
    confirmed = analyze_smart_money(bars[: at + 1], atr=np.full(at + 1, 2.0))
    key = (reference.kind, reference.first_swing_at, reference.second_swing_at)

    def locate(result):
        return next(
            item
            for item in result.liquidity_levels
            if (item.kind, item.first_swing_at, item.second_swing_at) == key
        )

    assert locate(before).events == ()
    assert locate(confirmed).events[0] == first
    assert first.bar_at > reference.confirmed_at
    assert all(
        event.bar_at <= bars[-1].timestamp
        for item in full.liquidity_levels
        for event in item.events
    )


def test_legacy_liquidity_snapshot_retains_unknown_event_history_and_closed_schema():
    observed = level().with_breach_history(history()[0], ())
    payload = SmartMoneyLiquidityDTO.model_validate(observed, from_attributes=True).model_dump(
        mode="json"
    )
    payload.pop("events")
    restored = SmartMoneyLiquidityDTO.model_validate(payload)
    assert restored.events is None and restored.status == "swept"
    assert restored.model_dump(mode="json") == payload | {"events": None}
    schema = SmartMoneyLiquidityDTO.model_json_schema(mode="serialization")
    assert schema["additionalProperties"] is False
    assert schema["$defs"]["SmartMoneyLiquidityEventDTO"]["additionalProperties"] is False


def test_a_followup_cannot_claim_a_breakout_recorded_on_a_later_bar():
    from pydantic import ValidationError

    from application.dto.technical import SmartMoneyLiquidityEventDTO

    observed = level().with_breach_history(history()[0], history()[1:])
    event = observed.events[-1]
    payload = SmartMoneyLiquidityEventDTO.model_validate(event, from_attributes=True).model_dump(
        mode="json"
    )
    payload["breakout_at"] = (event.bar_at + timedelta(days=1)).isoformat()
    with pytest.raises(ValidationError, match="earlier breakout"):
        SmartMoneyLiquidityEventDTO.model_validate(payload)


def test_png_liquidity_annotation_uses_its_latest_observed_event_bar(monkeypatch):
    from matplotlib.axes import Axes

    from infrastructure.technical import MatplotlibChartRenderer, TALibIndicatorEngine

    bars = liquidity_bars()
    frame = TALibIndicatorEngine().analyze(bars, interval="1d")
    anchors = []
    annotate = Axes.annotate

    def inspect(axis, text, xy, *args, **kwargs):
        if text == "EQH · break retest":
            anchors.append(xy[0] == len(axis.lines[0].get_xdata()) - 1)
        return annotate(axis, text, xy, *args, **kwargs)

    monkeypatch.setattr(Axes, "annotate", inspect)
    png = MatplotlibChartRenderer().render(
        instrument_id="equity:US:TEST", bars=bars, analysis=frame
    )
    assert png.startswith(b"\x89PNG\r\n\x1a\n") and anchors == [True]
