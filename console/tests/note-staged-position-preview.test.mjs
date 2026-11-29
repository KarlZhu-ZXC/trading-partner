import assert from "node:assert/strict";
import test from "node:test";
import { matchesStagedPreview, stagedRows, stagedSummary } from "../app/lib/note-staged-position-preview.ts";

const account = { snapshot_id: "synthetic-snapshot", provider: "synthetic", environment: "real", account_ref: "synthetic-account", currency: "USD", account_as_of: "2026-10-01T00:00:00Z", fetched_at: "2026-10-01T00:01:00Z", quantity: "100", market_value: "10000", net_assets: "100000", cash: "30000", sellable_quantity: "100", positions_coverage: "COMPLETE" };
const inputs = [{ price: "100", target_percent: "15", stress_price: null, condition: "Synthetic first condition" }, { price: "120", target_percent: "5", stress_price: "0", condition: "Synthetic second condition" }];
const value = { quantity: "150", market_value: "15000", weight_percent: "15", cash: "25000", remaining_value: "85000", stress_loss: null, stress_percent: null };
const fixture = () => ({ note_revision_id: "synthetic-revision", instrument_id: "equity:US:SYN", snapshot_id: account.snapshot_id, account: { ...account }, execution_effect: false, basis: "ORDERED_ONE_ACCOUNT_HYPOTHETICAL_STAGES", status: "CALCULATED", total_delta_value: "-7840", final_cash: "37840", final_quantity: "43", warning_codes: ["NEW_SHARES_NOT_ASSUMED_SETTLED"], stages: inputs.map((input, index) => ({ index: index + 1, inputs: { ...input }, status: "CALCULATED", before: { ...value }, after: { ...value }, revalued_nav: "100000", delta_quantity: "50", delta_value: "5000", total_delta_value: "5000", cash_deficit: "0", original_sellable_remaining: "100", trade_unit: "1", trade_unit_basis: "US_STANDARD_WHOLE_SHARE_SIMULATION", warning_codes: [] })) });

test("stage identity includes order, text, exact decimal values and original account scope", () => {
  const result = fixture();
  const match = response => matchesStagedPreview(response, "synthetic-revision", "equity:US:SYN", account, inputs);
  result.stages[0].inputs.price = "1E+2";
  assert.equal(match(result), true);
  for (const changed of [
    { ...result, stages: [...result.stages].reverse() },
    { ...result, stages: result.stages.slice(0, 1) },
    { ...result, account: { ...account, environment: "manual" } },
    { ...result, account: { ...account, provider: "another" } },
    { ...result, account: { ...account, cash: "99000" } },
    { ...result, note_revision_id: "other" },
    { ...result, execution_effect: true },
  ]) assert.equal(match(changed), false);
  result.stages[0].inputs.condition = "Different condition";
  assert.equal(match(result), false);
  result.stages[0].inputs.condition = inputs[0].condition;
  result.stages[0].inputs.price = "100.00000000000000000001";
  assert.equal(match(result), false);
});

test("stage summaries separate original facts from derived state and preserve unknown and zero", () => {
  const result = fixture();
  result.stages[1].before.cash = null;
  result.stages[1].after = null;
  result.stages[1].status = "UNAVAILABLE";
  result.stages[1].warning_codes = ["PREVIOUS_STAGE_UNAVAILABLE"];
  const summary = stagedSummary(result);
  for (const expected of ["原始净资产：100000", "现金：30000", "synthetic-snapshot", "环境：real", "阶段 2", "压力价：0", "用户条件：Synthetic second condition", "上一阶段没有可承接", "现金缺口：0", "未创建计划"]) assert.ok(summary.includes(expected));
  assert.ok(summary.includes("假设账面现金：阶段前 未知 → 阶段后 未知"));
  assert.equal(stagedRows(result.stages[0], "USD").find(row => row[0] === "本阶段现货压力损失")[1], "未计算");
  assert.equal(stagedRows(result.stages[1], "USD").find(row => row[0] === "本阶段现货压力损失")[1], "未知");
});
