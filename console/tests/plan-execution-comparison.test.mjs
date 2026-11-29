import assert from "node:assert/strict";
import test from "node:test";
import { comparePlanExecution } from "../app/lib/plan-execution-comparison.ts";
import { syntheticHistoricalPlan } from "./fixtures/historical-trade-plan.ts";

const subject = "case_synthetic", at = "2026-10-01T00:00:00Z", later = "2026-10-04T00:00:00Z";
const plan = syntheticHistoricalPlan(subject, { valid_from: at, valid_until: later });
const original = { status: "COMPLETE", plan };
const decision = { decision_id: "decision_synthetic", subject_id: subject, primary_instrument_id: plan.instrument_id,
  decision_type: "initiate_intent", decided_at: at, recorded_at: at, trade_plan_id: plan.plan_id, trade_plan_version: plan.version };
function fill(id, overrides = {}, account = "a") {
  const identity = { kind: "activity", provider: "schwab", account_ref: account, provider_transaction_id: id };
  return { identity, transaction: { ...identity, kind: "trade", occurred_at: "2026-10-01T00:00:00.000001Z", instrument_id: plan.instrument_id,
    side: "buy", quantity: "0.000000000000000001", currency: "USD", ...overrides },
    annotation: { status: "LINKED_DECISION_PLAN", decision_id: decision.decision_id, subject_id: subject } };
}
test("compares direction and original validity independently and counts only exact same-scope units", () => {
  const buys = [fill("one", { quantity: "9007199254740993" }), fill("two"), fill("missing", { quantity: null })];
  const sell = fill("sell", { side: "sell", occurred_at: "2026-10-05T00:00:00Z" });
  const result = comparePlanExecution(decision, original, [...buys, sell, fill("one", { currency: "HKD" }, "b")], true);
  assert.deepEqual(result.rows.map(row => [row.direction.status, row.window.status]), [["MATCH","MATCH"],["MATCH","MATCH"],["MATCH","MATCH"],["DEVIATION","DEVIATION"],["MATCH","MATCH"]]);
  assert.deepEqual(result.groups.map(row => [row.account, row.currency, row.side, row.fills, row.units, row.missing]),
    [["a","USD","BUY",3,"9007199254740993.000000000000000001",1],["a","USD","SELL",1,"0.000000000000000001",0],["b","HKD","BUY",1,"0.000000000000000001",0]]);
});
test("late records, observation instruments, uncertain ends and missing links never establish a breach", () => {
  const item = fill("one");
  const check = (d, p, activities) => comparePlanExecution(d, p, activities, false).rows[0];
  assert.equal(check({ ...decision, recorded_at: later }, original, [item]).direction.status, "UNKNOWN");
  assert.equal(check(decision, { status: "COMPLETE", plan: { ...plan, instrument_id: "index:US:OTHER" } }, [item]).window.status, "UNKNOWN");
  assert.equal(check(decision, original, [fill("boundary", { occurred_at: later })]).window.status, "UNKNOWN");
  assert.equal(check({ ...decision, decision_type: "no_action" }, { status: "NOT_APPLICABLE" }, [item]).direction.status, "NOT_APPLICABLE");
  assert.equal(check(decision, { status: "UNAVAILABLE" }, [item]).window.status, "UNKNOWN");
  const mixed = comparePlanExecution(decision, original, [item, item, { ...fill("bad"), annotation: null }, fill("foreign", { account_ref: "x" }), fill("valid")], true);
  assert.equal(mixed.excluded, 4); assert.equal(mixed.complete, false); assert.equal(mixed.groups[0].fills, 1);
  assert.deepEqual(mixed.exclusions.map(({ identity, reason }) => [identity.provider_transaction_id, reason]), [
    ["one", "Activity identity is missing or duplicated."],
    ["one", "Activity identity is missing or duplicated."],
    ["bad", "The saved relationship to this Decision is unavailable."],
    ["foreign", "The exact activity source is unavailable."],
  ]);
});

test("native fill price differences use the exact prior Plan reference and the fill direction", () => {
  const priced = { status: "COMPLETE", plan: { ...plan, reference_price: "100.00" } };
  const check = (d, p, activity) => comparePlanExecution(d, p, [activity], true).rows[0].price;
  const buy = fill("buy", { price: "101.125" });
  assert.deepEqual(check(decision, priced, buy), { amount: "1.125", basisPoints: "112.50" });
  const sell = fill("sell", { side: "sell", price: "101.125" });
  assert.deepEqual(check({ ...decision, decision_type: "reduce_intent" }, priced, sell),
    { amount: "-1.125", basisPoints: "-112.50" });
  assert.deepEqual(check(decision, original, fill("precise", { price: "9007199254740993.000000000000000002" })),
    { amount: "0.000000000000000001", basisPoints: "0.00" });
  assert.match(check(decision, priced, fill("foreign", { price: "101.125", currency: "HKD" })).reason, /currencies differ/);
  const changed = { ...buy, annotation: {
    ...buy.annotation, trade_plan_id: plan.plan_id, trade_plan_version: plan.version + 1,
  } };
  const mismatch = comparePlanExecution(decision, priced, [changed], true).rows[0];
  assert.equal(mismatch.direction.status, "MATCH");
  assert.equal(mismatch.window.status, "UNKNOWN");
  assert.match(mismatch.price.reason, /exact original Plan/);
  assert.match(check(decision, { ...priced, plan: { ...priced.plan, reference_price_at: at } }, buy).reason, /unavailable when/);
});
