"""Immutable Trade Retro findings and the matching rules used by the live coverage view."""

from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime

from domain.common.enums import DecisionType, VendorId
from domain.common.values import parse_instrument_id
from domain.market.session import market_local_date
from domain.portfolio.enums import AccountTransactionSide
from domain.portfolio.models import AccountTransaction
from domain.retro.enums import TradeRetroSeverity
from domain.retro.models import TradeRetroFinding, TradeRetroPlanEntry, TradeRetroPlanSnapshot
from domain.trade_plan.enums import TradePlanStatus

_INTENT_SIDE = {
    DecisionType.INITIATE_INTENT.value: AccountTransactionSide.BUY,
    DecisionType.ADD_INTENT.value: AccountTransactionSide.BUY,
    DecisionType.REDUCE_INTENT.value: AccountTransactionSide.SELL,
    DecisionType.EXIT_INTENT.value: AccountTransactionSide.SELL,
}


def plans_by_instrument(
    entries: Iterable[TradeRetroPlanEntry],
) -> dict[str, list[TradeRetroPlanEntry]]:
    plans: dict[str, list[TradeRetroPlanEntry]] = defaultdict(list)
    for entry in entries:
        plans[entry.instrument_id].append(entry)
    return plans


def first_intents(
    plan: TradeRetroPlanEntry, captured_at: datetime
) -> dict[AccountTransactionSide, datetime]:
    """Earliest qualifying decision per side. Later decisions cannot establish earlier intent."""
    times: dict[AccountTransactionSide, datetime] = {}
    for _, kind, stamp, instrument in plan.decision_records:
        side = _INTENT_SIDE.get(kind.lower())
        if side is None or instrument not in (None, plan.instrument_id):
            continue
        at = datetime.fromisoformat(stamp)
        if at <= captured_at and (side not in times or at < times[side]):
            times[side] = at
    return times


def has_intent(trade: AccountTransaction, intents: dict[AccountTransactionSide, datetime]) -> bool:
    at = intents.get(trade.side) if trade.side else None
    return at is not None and at <= trade.occurred_at


def _same_day_reentries(instrument_id: str, ordered: list[AccountTransaction]) -> tuple[str, ...]:
    _, market, _ = parse_instrument_id(instrument_id)
    first_sale: dict[tuple[VendorId, str, str, date], datetime] = {}
    reentries: list[str] = []
    for item in ordered:
        local_day = market_local_date(market, item.occurred_at)
        if local_day is None:
            continue
        key = (item.provider, item.account_ref, item.currency, local_day)
        if item.side is AccountTransactionSide.SELL:
            first_sale.setdefault(key, item.occurred_at)
        elif (
            item.side is AccountTransactionSide.BUY
            and (sold_at := first_sale.get(key)) is not None
            and sold_at < item.occurred_at
        ):
            reentries.append(item.provider_transaction_id)
    return tuple(reentries)


def audit_trades(
    trades: tuple[AccountTransaction, ...],
    snapshot: TradeRetroPlanSnapshot | None,
    *,
    coverage_complete: bool,
) -> tuple[TradeRetroFinding, ...]:
    # Titles and details contribute to the stable finding key used by past reviews.
    findings: list[TradeRetroFinding] = []
    if not coverage_complete:
        findings.append(
            TradeRetroFinding(
                "COVERAGE_INCOMPLETE",
                TradeRetroSeverity.HIGH,
                "成交覆盖尚未证明完整",
                "本轮只能审计已持久化成交，不能把未发现的交易解释为没有交易。",
                None,
                tuple(item.provider_transaction_id for item in trades),
            )
        )

    plans = plans_by_instrument(snapshot.entries if snapshot else ())
    grouped: dict[str, list[AccountTransaction]] = defaultdict(list)
    for item in trades:
        assert item.instrument_id is not None
        grouped[item.instrument_id].append(item)
    for instrument_id, items in sorted(grouped.items()):
        ordered = sorted(items, key=lambda item: (item.occurred_at, item.provider_transaction_id))
        matches = plans.get(instrument_id, [])
        findings.extend(_instrument_findings(instrument_id, ordered, matches, snapshot))
    return tuple(findings)


def _instrument_findings(
    instrument_id: str,
    ordered: list[AccountTransaction],
    matches: list[TradeRetroPlanEntry],
    snapshot: TradeRetroPlanSnapshot | None,
) -> Iterable[TradeRetroFinding]:
    transaction_ids = tuple(item.provider_transaction_id for item in ordered)
    plan = matches[0] if len(matches) == 1 else None

    def finding(
        code: str,
        severity: TradeRetroSeverity,
        title: str,
        detail: str,
        ids: tuple[str, ...] = transaction_ids,
    ) -> TradeRetroFinding:
        return TradeRetroFinding(
            code,
            severity,
            title,
            detail,
            instrument_id,
            ids,
            plan.plan_id if plan else None,
        )

    if not matches:
        yield finding(
            "NO_PRETRADE_PLAN",
            TradeRetroSeverity.HIGH,
            "成交前没有可证明的 Trade Plan 快照",
            "事后创建或修改的计划不能用来证明这笔交易遵守了事前纪律。",
        )
    elif plan is None:
        yield finding(
            "AMBIGUOUS_PRETRADE_PLAN",
            TradeRetroSeverity.HIGH,
            "同一成交标的存在多个事前 Trade Plan",
            "系统不会任意选择其中一个计划证明交易纪律；请人工确认成交对应的研究标的和计划。",
        )
    else:
        assert snapshot is not None
        if plan.status != TradePlanStatus.ACTIVE.value:
            yield finding(
                "PLAN_NOT_ACTIVE",
                TradeRetroSeverity.HIGH,
                "成交时对应 Trade Plan 并非 ACTIVE",
                f"事前快照中的计划状态为 {plan.status}；"
                "该状态不能证明本周期成交经过有效交易计划授权。",
            )
        if plan.stop_price is None and not any(
            "INVALID" in code.upper() or "STOP" in code.upper() for code in plan.condition_codes
        ):
            yield finding(
                "MISSING_INVALIDATION",
                TradeRetroSeverity.MEDIUM,
                "事前计划缺少失效条件",
                "Trade Plan 没有 stop_price，也没有可识别的失效/止损条件。",
            )
        intents = first_intents(plan, snapshot.captured_at)
        mismatches = tuple(t.provider_transaction_id for t in ordered if not has_intent(t, intents))
        if mismatches:
            yield finding(
                "ACTION_RECORD_MISMATCH",
                TradeRetroSeverity.HIGH,
                "成交缺少匹配的事前 Decision Record",
                "对应方向的严格交易意图未在成交时间前被确认记录。",
                mismatches,
            )

    if not {AccountTransactionSide.BUY, AccountTransactionSide.SELL}.issubset(
        item.side for item in ordered
    ):
        return
    yield finding(
        "ROUND_TRIP",
        TradeRetroSeverity.INFO,
        "周期内发生双向交易",
        "同一标的在复盘周期内同时出现买入和卖出，需要核对是否为计划内调仓。",
    )
    reentries = _same_day_reentries(instrument_id, ordered)
    if reentries:
        yield finding(
            "SAME_DAY_REENTRY",
            TradeRetroSeverity.MEDIUM,
            "卖出后同日重新买入",
            "同一券商、账户及币种，在市场当地日历日先卖后买。请复核原因及当时计划。",
            reentries,
        )
