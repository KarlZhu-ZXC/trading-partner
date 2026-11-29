import assert from "node:assert/strict";
import test from "node:test";
import { historicalTime, historicalTradePlan } from "../app/lib/historical-trade-plan.ts";
import { syntheticHistoricalPlan } from "./fixtures/historical-trade-plan.ts";

const expected = { subjectId: "case_original", decisionId: "decision_original" };
function replay() {
  const plan = syntheticHistoricalPlan(expected.subjectId);
  return { subject_id: expected.subjectId, decision_id: expected.decisionId,
    cutoff: "2026-08-01T00:00:00.123456Z", recorded_at: "2026-09-01T00:00:00Z", generated_at: "2026-10-01T00:00:00Z",
    trade_plan_id: plan.plan_id, trade_plan_version: plan.version, trade_plan: plan, coverage: { trade_plan: "COMPLETE" } };
}
test("exact historical Plan keeps decimal strings, nulls and future saved intent", () => {
  const source = replay(), result = historicalTradePlan(source, expected);
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.plan.reference_price, "9007199254740993.000000000000000001");
  assert.equal(result.plan.target_position_percent, "1.000000000000000001");
  assert.equal(result.plan.risk_budget_percent, "0.0000");
  assert.equal(result.plan.stop_price, null);
  assert.equal(result.plan.conditions[0].threshold, "0.000000010000000000001");
  assert.equal(result.plan.valid_from, "2027-01-01T00:00:00Z");
  assert.equal(result.plan.conditions[1].event_after, "2027-06-01T00:00:00Z");
});
test("unbound, older replay contracts and missing bound versions are distinct", () => {
  assert.deepEqual(historicalTradePlan({ ...replay(), trade_plan_id: null, trade_plan_version: null, trade_plan: null, coverage: { trade_plan: "NOT_APPLICABLE" } }, expected), { status: "NOT_APPLICABLE", reason: "UNBOUND" });
  const legacy = replay(); delete legacy.trade_plan; delete legacy.trade_plan_id; delete legacy.trade_plan_version;
  assert.deepEqual(historicalTradePlan(legacy, expected), { status: "UNAVAILABLE", reason: "LEGACY" });
  assert.deepEqual(historicalTradePlan({ ...replay(), trade_plan: null, coverage: { trade_plan: "UNAVAILABLE" } }, expected), { status: "UNAVAILABLE", reason: "MISSING" });
});
test("stored blank or whitespace condition units remain readable without altering nonblank units", () => {
  for (const unit of [null, "", " ", "  USD per share  "]) {
    const source = replay(); source.trade_plan.conditions[0].unit = unit;
    const result = historicalTradePlan(source, expected);
    assert.equal(result.status, "COMPLETE");
    assert.equal(result.plan.conditions[0].unit, unit);
  }
  for (const unit of [0, true, []]) {
    const source = replay(); source.trade_plan.conditions[0].unit = unit;
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
  }
});
test("wrong identities, versions and inconsistent coverage withhold the Plan", () => {
  for (const [key, value] of [["subject_id", "case_other"], ["decision_id", "decision_other"], ["trade_plan_id", "plan_other"], ["trade_plan_version", 3], ["trade_plan_version", "2"], ["trade_plan_version", null], ["coverage", { trade_plan: "NOT_APPLICABLE" }]]) {
    assert.equal(historicalTradePlan({ ...replay(), [key]: value }, expected).status, "UNAVAILABLE", key);
  }
  for (const [key, value] of [["subject_id", "case_other"], ["plan_id", "plan_other"], ["version", 3], ["version", "2"], ["status", ["ACTIVE"]], ["confirmed_by", ["user"]], ["execution_effect", true], ["schema_version", 2]]) {
    const source = replay(); source.trade_plan[key] = value;
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE", key);
  }
});
test("Plan creation and reference price cannot cross the Decision cutoff, even by a microsecond", () => {
  for (const field of ["created_at", "reference_price_at"]) {
    const source = replay(); source.trade_plan[field] = "2026-08-01T00:00:00.123456Z";
    assert.equal(historicalTradePlan(source, expected).status, "COMPLETE");
    source.trade_plan[field] = "2026-08-01T08:00:00.123457+08:00";
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
    source.trade_plan[field] = "2026-08-01T00:00:00";
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
  }
  assert.equal(historicalTime("2026-08-01T00:00:00.123456Z"), historicalTime("2026-08-01T08:00:00.123456+08:00"));
  for (const value of [0, true, "2026-02-30T00:00:00Z", "2026-08-01T24:00:00Z", "2026-08-01T00:00:00"]) assert.equal(historicalTime(value), null);
});
test("malformed and coerced financial values are withheld rather than rounded or treated as zero", () => {
  for (const field of ["reference_price", "target_position_percent", "max_position_percent", "risk_budget_percent", "stop_price"]) {
    for (const value of [1, true, "NaN", "Infinity", "1e1", "", "-1"]) {
      const source = replay(); source.trade_plan[field] = value;
      assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE", `${field}:${value}`);
    }
  }
  for (const value of [null, 0, "NaN"]) {
    const source = replay(); source.trade_plan.conditions[0].threshold = value;
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
  }
  const source = replay(); source.trade_plan.target_position_percent = "2.000000000000000001";
  assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
});
test("invalid conditions and future Decision context never establish a historical Plan", () => {
  for (const [key, value] of [["mode", "UNKNOWN"], ["phase", "UNKNOWN"], ["severity", "UNKNOWN"], ["max_fact_age_seconds", "3600"], ["event_after", "2027-01-01"]]) {
    const source = replay(); source.trade_plan.conditions[0][key] = value;
    assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE", key);
  }
  const source = replay(); source.trade_plan.conditions[2].threshold = "0";
  assert.equal(historicalTradePlan(source, expected).status, "UNAVAILABLE");
  assert.equal(historicalTradePlan({ ...replay(), cutoff: "2026-09-02T00:00:00Z" }, expected).status, "UNAVAILABLE");
  assert.equal(historicalTradePlan({ ...replay(), generated_at: "2026-08-02T00:00:00Z" }, expected).status, "UNAVAILABLE");
});
