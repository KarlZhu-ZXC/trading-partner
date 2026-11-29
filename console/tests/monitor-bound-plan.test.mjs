import assert from "node:assert/strict";
import test from "node:test";
import { boundPlanReviewPath, matchesBoundPlanReview, monitorPlanBinding } from "../app/lib/monitor-bound-plan.ts";

const monitor = { monitor_id: "monitor_synthetic", version: 3, subject_id: "case_synthetic", trade_plan_id: "trade_plan_synthetic", trade_plan_version: 1, primary_instrument_id: "equity:US:REFERENCE" };
const binding = monitorPlanBinding(monitor);
const reply = () => ({ subject_id: binding.subjectId, plan_id: binding.planId, plan_version: binding.planVersion, execution_effect: false,
  monitor: { monitor_id: binding.monitorId, version: binding.monitorVersion, primary_instrument_id: binding.instrumentId },
  plan: { plan_id: binding.planId, version: binding.planVersion, subject_id: binding.subjectId, instrument_id: "equity:US:EXECUTION" },
});

test("only a complete immutable Monitor and Plan tuple can open an exact read", () => {
  assert.deepEqual(binding, { monitorId: "monitor_synthetic", monitorVersion: 3, subjectId: "case_synthetic", planId: "trade_plan_synthetic", planVersion: 1, instrumentId: "equity:US:REFERENCE" });
  for (const field of ["monitor_id", "version", "subject_id", "trade_plan_id", "trade_plan_version"]) assert.equal(monitorPlanBinding({ ...monitor, [field]: null }), null);
  for (const invalid of [0, -1, 1.2, "1", true, Infinity]) assert.equal(monitorPlanBinding({ ...monitor, trade_plan_version: invalid }), null);
  const url = new URL(boundPlanReviewPath(binding), "http://synthetic.local");
  assert.equal(url.pathname, "/api/research/case_synthetic/plans/trade_plan_synthetic/review");
  assert.deepEqual(Object.fromEntries(url.searchParams), { version: "1", monitor_id: "monitor_synthetic", monitor_version: "3" });
});

test("returned history must match every identity while preserving separate execution instrument", () => {
  assert.equal(matchesBoundPlanReview(reply(), binding), true);
  for (const field of ["subject_id", "plan_id", "plan_version"]) assert.equal(matchesBoundPlanReview({ ...reply(), [field]: "different" }, binding), false);
  for (const section of ["plan", "monitor"]) for (const field of Object.keys(reply()[section]).filter(field => field !== "instrument_id")) {
    const value = reply(); value[section][field] = "different";
    assert.equal(matchesBoundPlanReview(value, binding), false);
  }
  assert.equal(matchesBoundPlanReview(null, binding), false);
  assert.equal(matchesBoundPlanReview({ ...reply(), execution_effect: true }, binding), false);
});
