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
  if (neutral.includes(action)) return outcome("NOT_APPLICABLE", "This Decision specifies no buy or sell direction.");
  const expected = ["initiate_intent", "add_intent"].includes(action) ? "BUY"
    : ["exit_intent", "reduce_intent"].includes(action) ? "SELL" : null;
  if (!expected || timing) return outcome("UNKNOWN", timing ?? "The saved action has no recognized direction.");
  return outcome(side === expected ? "MATCH" : "DEVIATION", `Decision direction ${expected}, recorded fill ${side}.`);
}

function windowCheck(original: HistoricalPlanResult, instrument: string, at: bigint | null, timing: string | null): Check {
  if (original.status === "NOT_APPLICABLE") return outcome("NOT_APPLICABLE", "The Decision has no bound Plan.");
  if (original.status !== "COMPLETE") return outcome("UNKNOWN", "The original Plan version is unavailable.");
  const plan = original.plan;
  if (plan.instrument_id !== instrument) return outcome("UNKNOWN", "The Plan observes a different instrument.");
  if (timing || at === null) return outcome("UNKNOWN", timing ?? "The fill time is unavailable.");
  if (plan.status !== "ACTIVE") return outcome("NOT_APPLICABLE", "This saved Plan version was inactive.");
  const start = historicalTime(plan.valid_from), end = historicalTime(plan.valid_until);
  if (start === null || (plan.valid_until !== null && end === null) || end === at) return outcome("UNKNOWN", "The exact window boundary is uncertain.");
  const within = at >= start && (end === null || at < end);
  return outcome(within ? "MATCH" : "DEVIATION", within ? "Inside the original active window." : "Outside the original active window.");
}

function priceDifference(
  decision: ProcessDecision, original: HistoricalPlanResult, activity: ProcessActivity,
  side: Side, directionCheck: Check, window: Check,
): PriceDifference {
  if (original.status !== "COMPLETE") return { reason: "Original Plan reference unavailable." };
  const { plan } = original, fill = activity.transaction!;
  if (directionCheck.status !== "MATCH" || window.status !== "MATCH") {
    return { reason: window.status === "UNKNOWN" ? window.reason : "The fill needs the original direction and active Plan window." };
  }
  if (fill.currency !== plan.currency) return { reason: "Fill and Plan currencies differ." };
  const referenceAt = historicalTime(plan.reference_price_at), createdAt = historicalTime(plan.created_at);
  const decisionAt = historicalTime(decision.decided_at), fillAt = historicalTime(fill.occurred_at);
  if (referenceAt === null || createdAt === null || decisionAt === null || fillAt === null
    || referenceAt > createdAt || createdAt > decisionAt || referenceAt >= fillAt) {
    return { reason: "The price was unavailable when the original Plan was recorded." };
  }
  const prices = [fill.price, plan.reference_price];
  if (!prices.every((value): value is string => typeof value === "string" && value.length <= 256
    && /^\d+(?:\.\d+)?$/u.test(value) && /[1-9]/u.test(value))) {
    return { reason: "A positive recorded fill and reference price are required." };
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
    const reason = !key || counts.get(key) !== 1 ? "Activity identity is missing or duplicated."
      : !fill || activityKey(fill) !== key ? "The exact activity source is unavailable."
      : String(fill.kind).toLowerCase() !== "trade" ? "The source is a non-trade activity."
      : link?.status !== "LINKED_DECISION_PLAN" || link.subject_id !== decision.subject_id || link.decision_id !== decision.decision_id
        ? "The saved relationship to this Decision is unavailable."
      : !nonempty(instrument) || (decision.primary_instrument_id && instrument !== decision.primary_instrument_id)
        ? "The execution instrument could not be verified against this Decision."
      : !nonempty(currency) || (side !== "BUY" && side !== "SELL")
        ? "The recorded currency or trade side is unavailable." : null;
    if (reason || !fill || !nonempty(instrument) || !nonempty(currency) || (side !== "BUY" && side !== "SELL")) {
      exclusions.push({ identity: key ? activity.identity : null, reason: reason ?? "The activity could not be compared." });
      continue;
    }
    const at = historicalTime(fill.occurred_at);
    const timing = !decision.primary_instrument_id ? "The Decision has no verified execution instrument."
      : recorded === null || cutoff === null || at === null || recorded < cutoff ? "The source times could not be verified."
      : recorded >= at ? "The Decision was recorded at or after this fill. Prior intent cannot be established." : null;
    const directionCheck = direction(String(decision.decision_type).toLowerCase(), side, timing);
    const plan = original.status === "COMPLETE" ? original.plan : null;
    const linkedPlan = link?.trade_plan_id != null || link?.trade_plan_version != null;
    const planMismatch = linkedPlan
      ? !plan || link?.trade_plan_id !== plan.plan_id || link?.trade_plan_version !== plan.version
      : false;
    const window = planMismatch || (plan && (plan.subject_id !== decision.subject_id
      || plan.plan_id !== decision.trade_plan_id || plan.version !== decision.trade_plan_version))
      ? outcome("UNKNOWN", "The exact original Plan version could not be verified for this fill.")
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
