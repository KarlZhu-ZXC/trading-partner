import assert from "node:assert/strict";
import test from "node:test";
import { readBudgetPolicy } from "../app/lib/budget-policy.ts";
const ASSET = "equity:US:SYNTH";
const evaluated = (value = "25", denominator = "8000", status = "WITHIN_THRESHOLD") => ({ value_percent: value, denominator_value: denominator, status });
const fixture = () => ({ assets: [{ instrument_id: ASSET }], policy_comparison: {
  scope: "SINGLE_ACCOUNT_BUDGET_THRESHOLDS", status: "COMPARED", as_of: "2026-10-23T00:00:00.000001Z", execution_effect: false,
  policy: { policy_id: "risk_policy_synthetic", version: 3, created_at: "2026-10-22T00:00:00Z", is_system_default: false, confirmed_by: "user" },
  checks: [
    { rule_code: "POSITION_CONCENTRATION", instrument_id: ASSET, direction: "MAX", basis: "GROSS_SECURITY_VALUE", limit_percent: "30", before: evaluated(), after: evaluated("35", "9000", "BREACH") },
    { rule_code: "GROSS_SECURITY_EXPOSURE", instrument_id: null, direction: "MAX", basis: "REVALUED_NAV", limit_percent: "90", before: evaluated("80", "10000"), after: evaluated("90", "10000") },
    { rule_code: "BOOK_CASH_RATIO", instrument_id: null, direction: "MIN", basis: "REVALUED_NAV", limit_percent: "5", before: evaluated("20", "10000"), after: evaluated("-1", "10000", "BREACH") },
  ], warning_codes: ["FULL_PORTFOLIO_RISK_NOT_EVALUATED", "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON"],
} });

test("preserves supplied threshold verdicts, distinct stage denominators and exact decimal strings", () => {
  const value = fixture(), row = value.policy_comparison.checks[0]; row.before.value_percent = "9999999999999999.000000000001"; row.before.denominator_value = "1E+1000";
  row.after.value_percent = "30.000000"; row.after.status = "BREACH"; // A tiny exact breach may round to the threshold.
  const read = readBudgetPolicy(value); assert.equal(read.reason, null); assert.equal(read.comparison.checks[0].before.value_percent, row.before.value_percent); assert.equal(read.comparison.checks[0].before.denominator_value, "1E+1000"); assert.equal(read.comparison.checks[0].after.status, "BREACH"); assert.equal(read.comparison.checks[2].after.value_percent, "-1");
});
test("missing comparison is independent of a valid budget and malformed comparison fails locally", () => {
  assert.deepEqual(readBudgetPolicy({ assets: fixture().assets }), { comparison: null, reason: "MISSING" });
  for (const mutate of [v => { v.policy_comparison.execution_effect = true; }, v => { v.policy_comparison.scope = "FULL_RISK"; }, v => { v.policy_comparison.checks.pop(); }, v => { v.policy_comparison.checks.push(v.policy_comparison.checks[0]); }, v => { v.policy_comparison.checks[0].instrument_id = "equity:US:OTHER"; }, v => { v.policy_comparison.checks[0].basis = "REVALUED_NAV"; }, v => { v.policy_comparison.checks[2].direction = "MAX"; }, v => { v.policy_comparison.checks[0].before.value_percent = "NaN"; }, v => { v.policy_comparison.checks[0].before.denominator_value = 8000; }, v => { v.policy_comparison.policy.idempotency_key = "private"; }, v => { v.policy_comparison.warning_codes = []; }]) {
    const value = fixture(); mutate(value); const assets = structuredClone(value.assets); assert.deepEqual(readBudgetPolicy(value), { comparison: null, reason: "INVALID" }); assert.deepEqual(value.assets, assets);
  }
});
test("missing cash leaves security checks intact; zero security denominator and missing policy never become pass", () => {
  const partial = fixture(); partial.policy_comparison.status = "PARTIAL"; partial.policy_comparison.checks[2].before = evaluated(null, "10000", "NOT_EVALUATED"); partial.policy_comparison.checks[2].after = evaluated(null, "10000", "NOT_EVALUATED");
  assert.equal(readBudgetPolicy(partial).comparison.status, "PARTIAL");
  partial.policy_comparison.checks[0].before = evaluated(null, "0", "NOT_EVALUATED"); assert.equal(readBudgetPolicy(partial).comparison.checks[0].before.denominator_value, "0");
  const absent = fixture(); absent.policy_comparison.policy = null; absent.policy_comparison.status = "UNAVAILABLE"; for (const row of absent.policy_comparison.checks) { row.limit_percent = null; row.before.status = "NOT_EVALUATED"; row.after.status = "NOT_EVALUATED"; }
  assert.equal(readBudgetPolicy(absent).comparison.checks[0].before.value_percent, "25"); absent.policy_comparison.checks[0].before.status = "WITHIN_THRESHOLD"; assert.equal(readBudgetPolicy(absent).reason, "INVALID");
});
test("default policy stays unconfirmed and future metadata is checked at microsecond precision", () => {
  const value = fixture(); value.policy_comparison.policy.is_system_default = true; value.policy_comparison.policy.confirmed_by = "system_default"; assert.equal(readBudgetPolicy(value).reason, "INVALID"); value.policy_comparison.warning_codes.push("RISK_POLICY_DEFAULT_UNCONFIRMED"); assert.equal(readBudgetPolicy(value).comparison.policy.is_system_default, true);
  value.policy_comparison.policy.created_at = "2026-10-23T00:00:00.000002Z"; assert.equal(readBudgetPolicy(value).reason, "INVALID"); value.policy_comparison.policy.created_at = "2026-10-23T00:00:00.000001+00:00"; assert.equal(readBudgetPolicy(value).reason, null);
});
test("unavailable budget may retain exact known IDs without claiming evaluated values", () => {
  const value = fixture(); value.assets = []; value.policy_comparison.status = "UNAVAILABLE";
  for (const row of value.policy_comparison.checks) { row.before = evaluated(null, null, "NOT_EVALUATED"); row.after = evaluated(null, null, "NOT_EVALUATED"); }
  assert.equal(readBudgetPolicy(value).comparison.checks[0].instrument_id, ASSET);
  value.policy_comparison.checks[0].before.status = "BREACH"; assert.equal(readBudgetPolicy(value).reason, "INVALID");
});


test("policy confirmation metadata must name a recognized actor and match default status", () => {
  for (const patch of [{ confirmed_by: "unknown" }, { confirmed_by: "system_default", is_system_default: false }, { confirmed_by: "user", is_system_default: true }]) {
    const value = fixture(); Object.assign(value.policy_comparison.policy, patch); value.policy_comparison.warning_codes.push("RISK_POLICY_DEFAULT_UNCONFIRMED");
    assert.equal(readBudgetPolicy(value).reason, "INVALID");
  }
  const external = fixture(); external.policy_comparison.policy.confirmed_by = "external_agent"; assert.equal(readBudgetPolicy(external).reason, null);
});
