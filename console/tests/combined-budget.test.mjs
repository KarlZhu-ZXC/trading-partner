import assert from "node:assert/strict";
import test from "node:test";
import { combinedAccountError, parseCombinedBudget, validateCombinedRows } from "../app/lib/combined-budget.ts";
import { readBudgetPolicy } from "../app/lib/budget-policy.ts";
const A = { snapshot_id: "snap_synthetic_a", provider: "schwab", environment: "real", account_ref: "synthetic-a", currency: "USD", account_as_of: "2026-10-22T00:00:00.000001Z", fetched_at: "2026-10-22T01:00:00Z", cash: "100", net_assets: "2000", warning_codes: [] };
const B = { ...A, snapshot_id: "snap_synthetic_b", account_ref: "synthetic-b", account_as_of: "2026-10-23T00:00:00Z", fetched_at: "2026-10-23T01:00:00Z", cash: "1000" };
const input = { snapshot_id: A.snapshot_id, instrument_id: "equity:US:SYNTH", price: "100", quantity: "5" };
function asset(selected) { return { instrument_id: input.instrument_id, selected, assumed_price: "1E+2", allocated: selected ? "500" : "0", quantity_added: selected ? "5" : "0", trade_unit_basis: selected ? "US_STANDARD_WHOLE_SHARE_SIMULATION" : "UNCHANGED", valuation_basis: "ASSUMED_PRICE", before: { quantity: "10", market_value: "1000", weight_percent: "50" }, after: { quantity: selected ? "15" : "10", market_value: selected ? "1500" : "1000", weight_percent: selected ? "75" : "50" } }; }
function fixture() { return { data: { basis: "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS", environment: "real", currency: "USD", execution_effect: false, as_of: "2026-10-23T02:00:00Z", account_as_of_min: A.account_as_of, account_as_of_max: B.account_as_of, fetched_at_min: A.fetched_at, fetched_at_max: B.fetched_at, status: "CALCULATED", funding_status: "ACCOUNT_DEFICIT", revalued_nav: "4000", total_allocated: "500", original_cash: "1100", residual_cash: "600", inputs: [input], assets: [{ ...asset(true), snapshot_ids: [A.snapshot_id, B.snapshot_id] }], warning_codes: [], accounts: [
 { account: A, inputs: [{ instrument_id: input.instrument_id, price: "100", quantity: "5" }], status: "CALCULATED", funding_status: "EXCEEDS_BOOK_CASH", revalued_nav: "2000", total_allocated: "500", residual_cash: "-400", assets: [asset(true)], warning_codes: [], execution_effect: false },
 { account: B, inputs: [], status: "CALCULATED", funding_status: "WITHIN_BOOK_CASH", revalued_nav: "2000", total_allocated: "0", residual_cash: "1000", assets: [asset(false)], warning_codes: [], execution_effect: false },
] } }; }
test("validates distinct real same-currency accounts and globally consistent exact prices", () => {
  assert.equal(combinedAccountError([A, B]), null);
  for (const accounts of [[A], [A, A], [A, { ...B, account_ref: A.account_ref }], [A, { ...B, environment: "manual" }], [A, { ...B, currency: "CNY" }]]) assert.ok(combinedAccountError(accounts));
  assert.deepEqual(validateCombinedRows([{ ...input, market: "US" }], [A, B]), [{}]);
  assert.ok(validateCombinedRows([{ ...input, snapshot_id: "other", market: "US" }], [A, B])[0].snapshot_id);
  const rows = [{ ...input, market: "US", price: "9999999999999999.000000000001" }, { ...input, snapshot_id: B.snapshot_id, market: "US", price: "9999999999999999.000000000002" }]; assert.ok(validateCombinedRows(rows, [A, B]).every(row => row.price));
});
test("binds ordered accounts and inputs; hold-only account retains common assumed-price basis", () => {
  const result = parseCombinedBudget(fixture(), [A, B], [input]); assert.equal(result.accounts[1].inputs.length, 0); assert.equal(result.accounts[1].assets[0].selected, false); assert.equal(result.accounts[1].assets[0].valuation_basis, "ASSUMED_PRICE"); assert.equal(result.accounts[0].residual_cash, "-400"); assert.equal(result.residual_cash, "600");
  for (const mutate of [row => row.accounts.reverse(), row => { row.inputs[0] = { ...input, snapshot_id: B.snapshot_id }; }, row => { row.accounts[1].account = { ...B, environment: "manual" }; }, row => { row.accounts[1].assets[0].valuation_basis = "SNAPSHOT_VALUE"; }, row => { row.assets[0].snapshot_ids = [A.snapshot_id]; }, row => { row.funding_status = "WITHIN_EACH_ACCOUNT_BOOK_CASH"; }, row => { row.account_as_of_min = "2026-10-22T00:00:00.000002Z"; }, row => { row.assets[0].after.market_value = 1500; }]) { const value = fixture(); mutate(value.data); assert.throws(() => parseCombinedBudget(value, [A, B], [input])); }
});
test("unavailable combined valuation preserves reliable account cash deficits and other account assets", () => {
  const value = fixture(); value.data.status = "UNAVAILABLE"; value.data.revalued_nav = null; value.data.assets = []; value.data.accounts[0].status = "UNAVAILABLE"; value.data.accounts[0].revalued_nav = null; value.data.accounts[0].assets = [];
  const result = parseCombinedBudget(value, [A, B], [input]); assert.equal(result.funding_status, "ACCOUNT_DEFICIT"); assert.equal(result.accounts[0].residual_cash, "-400"); assert.equal(result.accounts[1].assets.length, 1);
});
test("combined policy scope excludes cash and cannot be interpreted as a single account", () => {
  const stage = { value_percent: "50", denominator_value: "2000", status: "WITHIN_THRESHOLD" };
  const result = { assets: [{ instrument_id: input.instrument_id }], policy_comparison: { scope: "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS", status: "COMPARED", as_of: "2026-10-23T02:00:00Z", policy: { policy_id: "risk_synthetic", version: 1, created_at: "2026-10-22T00:00:00Z", is_system_default: false, confirmed_by: "user" }, checks: [{ rule_code: "POSITION_CONCENTRATION", instrument_id: input.instrument_id, direction: "MAX", basis: "GROSS_SECURITY_VALUE", limit_percent: "60", before: stage, after: stage }, { rule_code: "GROSS_SECURITY_EXPOSURE", instrument_id: null, direction: "MAX", basis: "REVALUED_NAV", limit_percent: "90", before: stage, after: stage }], warning_codes: ["FULL_PORTFOLIO_RISK_NOT_EVALUATED", "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON"], execution_effect: false } };
  assert.equal(readBudgetPolicy(result, "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS").reason, null); assert.equal(readBudgetPolicy(result).reason, "INVALID");
  result.policy_comparison.checks.push({ ...result.policy_comparison.checks[1], rule_code: "BOOK_CASH_RATIO", direction: "MIN" }); assert.equal(readBudgetPolicy(result, "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS").reason, "INVALID");
});


test("partial account coverage cannot masquerade as complete aggregate or omit global-priced assets", () => {
  const partial = fixture(); partial.data.accounts[0].status = "UNAVAILABLE"; partial.data.accounts[0].assets = []; partial.data.accounts[0].revalued_nav = null; partial.data.assets[0].snapshot_ids = [B.snapshot_id]; partial.data.revalued_nav = "2000";
  assert.throws(() => parseCombinedBudget(partial, [A, B], [input]));
  const omitted = fixture(); omitted.data.accounts[1].assets = []; omitted.data.assets[0].snapshot_ids = [A.snapshot_id];
  assert.throws(() => parseCombinedBudget(omitted, [A, B], [input]));
  const unknown = fixture(); unknown.data.accounts[1].status = "UNKNOWN"; assert.throws(() => parseCombinedBudget(unknown, [A, B], [input]));
  unknown.data.status = "UNKNOWN"; assert.equal(parseCombinedBudget(unknown, [A, B], [input]).status, "UNKNOWN");
  const unavailable = fixture(); unavailable.data.accounts[0].status = "UNAVAILABLE"; unavailable.data.accounts[0].revalued_nav = null; unavailable.data.accounts[0].assets = []; unavailable.data.status = "UNAVAILABLE"; unavailable.data.revalued_nav = null;
  assert.throws(() => parseCombinedBudget(unavailable, [A, B], [input]));
});
