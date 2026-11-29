import assert from "node:assert/strict";
import test from "node:test";
import { matchesOpportunityResult, OPPORTUNITY_BASIS, opportunityFunding, opportunitySummary, validateOpportunityInputs } from "../app/lib/portfolio-opportunities.ts";

const candidates = [{ instrument_id: "equity:US:ALT1", price: "120" }, { instrument_id: "etf:US:ALT2", price: "60" }];
const account = { snapshot_id: "snapshot_alternative", account_ref: "synthetic", provider: "schwab", environment: "real", currency: "USD", account_as_of: "2026-10-23T00:00:00Z", fetched_at: "2026-10-23T00:01:00Z", net_assets: "10000", cash: "1500" };
const result = { account, inputs: { allocation: "1250", candidates }, execution_effect: false, basis: OPPORTUNITY_BASIS, status: "CALCULATED", revalued_nav: "10400", baseline_assets: [], cash_alternative: { allocated: "0", unspent_allocation: "1250", residual_cash: "1500" }, alternatives: candidates.map(item => ({ ...item, assumed_price: item.price, status: "CALCULATED", funding_status: "WITHIN_BOOK_CASH", quantity_added: "10", theoretical_quantity: null, allocated: "1200", unspent_allocation: "50", residual_cash: "300", before: { weight_percent: "11.538462" }, after: { weight_percent: "23.076923" }, warning_codes: [] })), warning_codes: ["INDEPENDENT_ALTERNATIVES_NOT_SIMULTANEOUS_BUYS", "COMMON_CANDIDATE_PRICE_VECTOR"] };

test("allocation and distinct local candidates validate without financial float conversion", () => {
  let errors = validateOpportunityInputs("1250", candidates);
  assert.equal(errors.allocation, undefined);
  assert.ok(errors.rows.every(row => !row.price && !row.instrument_id));
  assert.ok(validateOpportunityInputs("0", candidates).allocation);
  errors = validateOpportunityInputs("1", [candidates[0], candidates[0]]);
  assert.ok(errors.rows.every(row => row.instrument_id));
  assert.ok(validateOpportunityInputs("1", [candidates[0]]).candidates);
  assert.ok(validateOpportunityInputs("1", [{ ...candidates[0], price: "NaN" }, candidates[1]]).rows[0].price);
});

test("results bind exact saved account, price vector, allocation and independent-basis contract", () => {
  assert.equal(matchesOpportunityResult(result, account, "1250.00", candidates), true);
  assert.equal(matchesOpportunityResult({ ...result, inputs: { ...result.inputs, allocation: "1.25E+3" } }, account, "1250", candidates), true);
  assert.equal(matchesOpportunityResult(result, { ...account, snapshot_id: "other" }, "1250", candidates), false);
  assert.equal(matchesOpportunityResult(result, { ...account, cash: "1500.00", fetched_at: "2026-10-22T20:01:00-04:00" }, "1250", candidates), true);
  assert.equal(matchesOpportunityResult(result, { ...account, cash: null }, "1250", candidates), false);
  assert.equal(matchesOpportunityResult(result, { ...account, fetched_at: "2026-10-23T00:01:00.000001Z" }, "1250", candidates), false);
  assert.equal(matchesOpportunityResult(result, account, "1250.000000000001", candidates), false);
  assert.equal(matchesOpportunityResult(result, account, "1250", [...candidates].reverse()), false);
  assert.equal(matchesOpportunityResult({ ...result, alternatives: result.alternatives.slice(0, 1) }, account, "1250", candidates), false);
  assert.equal(matchesOpportunityResult({ ...result, alternatives: result.alternatives.map((item, i) => i ? item : { ...item, assumed_price: "121" }) }, account, "1250", candidates), false);
  assert.equal(matchesOpportunityResult({ ...result, basis: "SIMULTANEOUS" }, account, "1250", candidates), false);
  assert.equal(matchesOpportunityResult({ ...result, execution_effect: true }, account, "1250", candidates), false);
});

test("copyable personal comparison retains provenance, manual reasons, explicit preference and caveats", () => {
  const notes = [{ instrument_id: candidates[0].instrument_id, rationale: "Synthetic rationale", invalidation: "Synthetic counterevidence", horizon: "3 months", opportunityCost: "Keep cash until reviewed" }];
  const summary = opportunitySummary(result, notes, "cash");
  for (const content of ["当前倾向：留现金", account.snapshot_id, account.environment, account.account_as_of, account.fetched_at, "10400", "equity:US:ALT1 = 120", "etf:US:ALT2 = 60", "Synthetic rationale", "Synthetic counterevidence", "Keep cash until reviewed", "未填写", "不能把各列买入合并执行", "复制不保存"]) assert.ok(summary.includes(content), content);
  assert.match(opportunitySummary(result, notes, ""), /当前倾向：待决定/);
  assert.match(opportunitySummary(result, notes, candidates[1].instrument_id), /当前倾向：etf:US:ALT2/);
  assert.match(opportunityFunding("UNKNOWN"), /未知/);
  assert.match(opportunityFunding("WITHIN_BOOK_CASH"), /不代表可执行/);
});
