import assert from "node:assert/strict";
import test from "node:test";
import { positionComparisonRows, positionComparisonSummary, samePositionScope } from "../app/lib/note-position-comparison.ts";

const result = () => ({
  note_revision_id: "synthetic-revision", instrument_id: "equity:US:SYN", snapshot_id: "synthetic-snapshot",
  account: { snapshot_id: "synthetic-snapshot", account_ref: "synthetic", provider: "synthetic", environment: "manual", currency: "USD", cash: "1000" },
  inputs: { price: "10.000000000000000001", target_percent: "25", stress_price: null },
  revalued_nav: "1000", before: { quantity: "0", cash: "1000" }, after: { quantity: "24", cash: "760" },
  delta_quantity: "24", delta_value: "240", warning_codes: ["CASH_AND_FUNDING_UNKNOWN"], status: "CALCULATED",
});

test("comparison keeps exact identity and refuses mixed historical account scopes", () => {
  const first = result();
  for (const key of ["note_revision_id", "instrument_id", "snapshot_id"]) {
    const other = { ...result(), [key]: "different" };
    assert.equal(samePositionScope(first, other), false);
    assert.throws(() => positionComparisonSummary([{ id: "a", name: "A", result: first }, { id: "b", name: "B", result: other }], "b"));
  }
  for (const key of ["snapshot_id", "provider", "environment", "account_ref", "currency"]) {
    const other = result(); other.account[key] = "different";
    assert.equal(samePositionScope(first, other), false);
  }
});

test("comparison retains each scenario basis, missing values, limits and user's choice", () => {
  const a = result(), b = result();
  b.inputs = { price: "20", target_percent: "0", stress_price: "0" };
  b.status = "THEORETICAL_ONLY"; b.after = { quantity: null, cash: null };
  const scenarios = [{ id: "a", name: "Small", result: a }, { id: "b", name: "Wait", result: b }];
  const rows = positionComparisonRows(scenarios);
  assert.deepEqual(rows.find(row => row[0] === "假设成交价"), ["假设成交价", "10.000000000000000001", "20"]);
  assert.deepEqual(rows.find(row => row[0] === "压力价"), ["压力价", "未填写", "0"]);
  assert.ok(rows.find(row => row[0] === "持仓股数")[2].endsWith("未知"));
  for (const [choice, label] of [["b", "2. Wait"], ["KEEP_CURRENT", "维持现状"], ["missing", "待决定"]]) {
    const summary = positionComparisonSummary(scenarios, choice);
    assert.ok(summary.includes(`当前倾向：${label}`));
    assert.ok(summary.includes("资金满足情况未知"));
    assert.ok(summary.includes("synthetic-snapshot"));
    assert.ok(summary.includes("THEORETICAL_ONLY"));
  }
});

test("saved preference distinguishes identically named scenarios", () => {
  const scenarios = [{ id: "a", name: "Same", result: result() }, { id: "b", name: "Same", result: result() }];
  scenarios[1].result.inputs.price = "20";
  const summary = positionComparisonSummary(scenarios, "b");
  assert.match(summary, /当前倾向：2\. Same/);
  assert.match(summary, /方案：1\. Same[\s\S]*方案：2\. Same[\s\S]*假设成交价：20/);
});
