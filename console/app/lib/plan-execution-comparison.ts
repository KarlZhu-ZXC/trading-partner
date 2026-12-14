import { activityKey } from "./execution-review.ts";
import { fixedDecimal, scaleDecimals, sumDecimals } from "./decimal-sums.ts";
import { historicalTime, type HistoricalPlanResult } from "./historical-trade-plan.ts";
import type { ProcessActivity, ProcessDecision } from "./investment-process.ts";

type Status = "MATCH" | "DEVIATION" | "UNKNOWN" | "NOT_APPLICABLE";
type Check = { status: Status; reason: string };
type Side = "BUY" | "SELL";
type Quantities = { known: string[]; missing: number };
type Group = { provider: string; account: string; instrument: string; currency: string; BUY: Quantities; SELL: Quantities };
type PriceDifference = { amount: string; basisPoints: string } | { reason: string };
const outcome = (status: Status, reason: string): Check => ({ status, reason });
const ZERO = BigInt(0);
const neutral = ["no_action", "watch", "hold", "avoid", "research_more"];
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function direction(action: string, side: Side, timing: string | null): Check {
  if (neutral.includes(action)) return outcome("NOT_APPLICABLE", "此决策未指定买入或卖出方向。");
  const expected = ["initiate_intent", "add_intent"].includes(action) ? "BUY"
    : ["exit_intent", "reduce_intent"].includes(action) ? "SELL" : null;
  if (!expected || timing) return outcome("UNKNOWN", timing ?? "已保存的操作无识别方向。");
  return outcome(side === expected ? "MATCH" : "DEVIATION", `决策方向为${expected === "BUY" ? "买入" : "卖出"}，已成交方向为${side === "BUY" ? "买入" : side === "SELL" ? "卖出" : "未知"}。`);
}

function windowCheck(original: HistoricalPlanResult, instrument: string, at: bigint | null, timing: string | null): Check {
  if (original.status === "NOT_APPLICABLE") return outcome("NOT_APPLICABLE", "该决策无绑定的交易计划。");
  if (original.status !== "COMPLETE") return outcome("UNKNOWN", "无法读取原交易计划版本。");
  const plan = original.plan;
  if (plan.instrument_id !== instrument) return outcome("UNKNOWN", "该计划观察的是不同标的。");
  if (timing || at === null) return outcome("UNKNOWN", timing ?? "成交时间不可用。");
  if (plan.status !== "ACTIVE") return outcome("NOT_APPLICABLE", "此交易计划版本未生效。");
  const start = historicalTime(plan.valid_from), end = historicalTime(plan.valid_until);
  if (start === null || (plan.valid_until !== null && end === null) || end === at) return outcome("UNKNOWN", "指定的时间边界尚不明确。");
  const within = at >= start && (end === null || at < end);
  return outcome(within ? "MATCH" : "DEVIATION", within ? "位于原始活动窗口内。" : "在原始活动窗口之外。");
}

function priceDifference(
  decision: ProcessDecision, original: HistoricalPlanResult, activity: ProcessActivity,
  side: Side, directionCheck: Check, window: Check,
): PriceDifference {
  if (original.status !== "COMPLETE") return { reason: "无法读取原交易计划的参考值。" };
  const { plan } = original, fill = activity.transaction!;
  if (directionCheck.status !== "MATCH" || window.status !== "MATCH") {
    return { reason: window.status === "UNKNOWN" ? window.reason : "成交需要原始方向和活跃的交易计划窗口。" };
  }
  if (fill.currency !== plan.currency) return { reason: "成交与交易计划的币种不同。" };
  const referenceAt = historicalTime(plan.reference_price_at), createdAt = historicalTime(plan.created_at);
  const decisionAt = historicalTime(decision.decided_at), fillAt = historicalTime(fill.occurred_at);
  if (referenceAt === null || createdAt === null || decisionAt === null || fillAt === null
    || referenceAt > createdAt || createdAt > decisionAt || referenceAt >= fillAt) {
    return { reason: "记录原交易计划时还没有可用价格。" };
  }
  const prices = [fill.price, plan.reference_price];
  if (!prices.every((value): value is string => typeof value === "string" && value.length <= 256
    && /^\d+(?:\.\d+)?$/u.test(value) && /[1-9]/u.test(value))) {
    return { reason: "需要记录成交和参考价格。" };
  }
  const { units: [actual, reference], scale } = scaleDecimals(prices);
  const delta = side === "BUY" ? actual - reference : reference - actual;
  const magnitude = delta < ZERO ? -delta : delta;
  const rounded = (magnitude * BigInt(1_000_000) + reference / BigInt(2)) / reference;
  return { amount: fixedDecimal(delta, scale), basisPoints: fixedDecimal(delta < ZERO ? -rounded : rounded, 2) };
}

/** Facts are only summed within the exact account, instrument, side and recorded currency. */
export function comparePlanExecution(decision: ProcessDecision, original: HistoricalPlanResult, activities: ProcessActivity[], complete: boolean) {
  const counts = new Map<string, number>();
  for (const activity of activities) {
    const key = activityKey(activity.identity);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const groups = new Map<string, Group>();
  const rows: { activity: ProcessActivity; direction: Check; window: Check; price: PriceDifference }[] = [];
  const exclusions: { identity: ProcessActivity["identity"] | null; reason: string }[] = [];
  const recorded = historicalTime(decision.recorded_at), cutoff = historicalTime(decision.decided_at);
  for (const activity of activities) {
    const fill = activity.transaction, link = activity.annotation, key = activityKey(activity.identity);
    const side = String(fill?.side).toUpperCase(), instrument = fill?.instrument_id, currency = fill?.currency;
    const reason = !key || counts.get(key) !== 1 ? "流水标识缺失或重复。"
      : !fill || activityKey(fill) !== key ? "无法核实该笔流水的来源。"
      : String(fill.kind).toLowerCase() !== "trade" ? "源活动不属于交易活动。"
      : link?.status !== "LINKED_DECISION_PLAN" || link.subject_id !== decision.subject_id || link.decision_id !== decision.decision_id
        ? "无法读取与此决策的关联记录。"
      : !nonempty(instrument) || (decision.primary_instrument_id && instrument !== decision.primary_instrument_id)
        ? "无法将执行标的与该决策进行核对。"
      : !nonempty(currency) || (side !== "BUY" && side !== "SELL")
        ? "记录的货币或交易方向不可用。" : null;
    if (reason || !fill || !nonempty(instrument) || !nonempty(currency) || (side !== "BUY" && side !== "SELL")) {
      exclusions.push({ identity: key ? activity.identity : null, reason: reason ?? "该活动无法进行对比。" });
      continue;
    }
    const at = historicalTime(fill.occurred_at);
    const timing = !decision.primary_instrument_id ? "该决策无已验证的成交标的。"
      : recorded === null || cutoff === null || at === null || recorded < cutoff ? "源时间无法核实。"
      : recorded >= at ? "该决策记录时间点为或晚于本次成交。无法确立此前意图。" : null;
    const directionCheck = direction(String(decision.decision_type).toLowerCase(), side, timing);
    const plan = original.status === "COMPLETE" ? original.plan : null;
    const linkedPlan = link?.trade_plan_id != null || link?.trade_plan_version != null;
    const planMismatch = linkedPlan
      ? !plan || link?.trade_plan_id !== plan.plan_id || link?.trade_plan_version !== plan.version
      : false;
    const window = planMismatch || (plan && (plan.subject_id !== decision.subject_id
      || plan.plan_id !== decision.trade_plan_id || plan.version !== decision.trade_plan_version))
      ? outcome("UNKNOWN", "该笔成交的原始交易计划版本无法核实。")
      : windowCheck(original, instrument, at, timing);
    rows.push({ activity, direction: directionCheck, window,
      price: priceDifference(decision, original, activity, side, directionCheck, window) });
    const { provider, account_ref: account } = activity.identity;
    const identity = JSON.stringify([provider, account, instrument, currency]);
    const group: Group = groups.get(identity) ?? { provider, account, instrument, currency, BUY: { known: [], missing: 0 }, SELL: { known: [], missing: 0 } };
    const quantity = fill.quantity;
    if (typeof quantity === "string" && quantity.length <= 256 && /^\d+(?:\.\d+)?$/u.test(quantity)) group[side].known.push(quantity);
    else group[side].missing++;
    groups.set(identity, group);
  }
  return { rows, excluded: exclusions.length, exclusions, complete: complete && exclusions.length === 0, groups: [...groups.values()].flatMap(group =>
    (["BUY", "SELL"] as const).filter(side => group[side].known.length || group[side].missing).map(side => ({
      provider: group.provider, account: group.account, instrument: group.instrument, currency: group.currency, side,
      fills: group[side].known.length + group[side].missing, units: sumDecimals(group[side].known), missing: group[side].missing,
    }))) };
}
