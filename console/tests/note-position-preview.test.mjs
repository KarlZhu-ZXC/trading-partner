import assert from "node:assert/strict";
import test from "node:test";
import { matchesPreviewInputs, positionRows, positionSummary, previewValue, validatePositionInputs } from "../app/lib/note-position-preview.ts";

const fixture = (stress = null) => ({
  note_revision_id: "synthetic-note-r1", instrument_id: "equity:US:TEST", snapshot_id: "synthetic-snapshot-1",
  inputs: { price: "100", target_percent: "5", stress_price: stress },
  account: { account_ref: "Synthetic account", provider: "SYNTHETIC", currency: "USD", account_as_of: "2026-01-01T00:00:00Z", fetched_at: "2026-01-01T00:01:00Z", positions_coverage: "COMPLETE", net_assets: "100000", market_value: "0", cash: "30000" },
  before: { quantity: "0", weight_percent: "0", market_value: "0", cash: "30000", stress_loss: stress === null ? null : "0", stress_percent: stress === null ? null : "0" },
  after: { quantity: "50", weight_percent: "5", market_value: "5000", cash: "25000", stress_loss: stress === null ? null : "5000", stress_percent: stress === null ? null : "5" },
  revalued_nav: "100000", theoretical_target_quantity: "50", theoretical_delta_quantity: "50", theoretical_delta_value: "5000", delta_quantity: "50", delta_value: "5000", stress_loss_delta: stress === null ? null : "5000", trade_unit: "1", trade_unit_basis: "synthetic whole share", status: "CALCULATED", warning_codes: ["FEES_TAX_SLIPPAGE_NOT_INCLUDED"], execution_effect: false,
});

test("missing cash leaves funding changes unknown while preserving theoretical security value", () => {
  const result = fixture();
  result.account.cash = null;
  result.before.cash = null;
  result.after.cash = null;
  assert.deepEqual(positionRows(result).find(row => row[0].startsWith("资金占用")), ["资金占用 / 释放（正为占用）", "未知", "未知"]);
  assert.ok(positionSummary(result).includes("理论调整金额：5000"));
});

test("response input identity tolerates Decimal formatting but rejects different financial values", () => {
  const expected = { price: "100.00", target_percent: ".50", stress_price: "-0.0" };
  assert.equal(matchesPreviewInputs({ price: "1E+2", target_percent: "0.5000", stress_price: "0" }, expected), true);
  assert.equal(matchesPreviewInputs({ ...expected, price: "100.00000000000000000001" }, expected), false);
  assert.equal(matchesPreviewInputs({ ...expected, stress_price: null }, expected), false);
  assert.equal(matchesPreviewInputs({ ...expected, price: "NaN" }, expected), false);
});

test("presentation retains Decimal precision and distinguishes unknown, zero and absent stress", () => {
  assert.equal(previewValue("0"), "0");
  assert.equal(previewValue(null), "未知");
  assert.equal(previewValue("12345678901234567890.0000000001"), "12345678901234567890.0000000001");
  assert.equal(positionRows(fixture()).find(row => row[0] === "现货压力损失")[1], "未计算");
  assert.equal(positionRows(fixture("0")).find(row => row[0] === "现货压力损失")[1], "0 USD");
});

test("saved text keeps exact sources, input basis, displayed values and missing results", () => {
  const result = fixture("0");
  result.after.cash = null;
  result.warning_codes.push("CASH_AND_FUNDING_UNKNOWN");
  const summary = positionSummary(result);
  for (const source of [result.note_revision_id, result.snapshot_id, result.account.account_as_of, result.account.fetched_at, "压力价：0", "本次调整 未知", "资金满足情况未知"]) assert.ok(summary.includes(source));
  assert.ok(summary.includes("维持现状 0 USD → 本次调整 5000 USD"));
});

test("saved account identity distinguishes environments and retains unknown environment", () => {
  const result = fixture();
  const summaries = [["real", "实盘"], ["manual", "手动"], [undefined, "未知"]].map(([environment, label]) => {
    result.account.environment = environment;
    const summary = positionSummary(result);
    assert.ok(summary.includes(result.account.account_ref));
    assert.ok(summary.includes(result.account.provider));
    assert.ok(summary.includes(`环境：${label}`));
    return summary;
  });
  assert.equal(new Set(summaries).size, 3);
});

test("form validation accepts exact boundary values and distinguishes omitted stress from zero", () => {
  for (const stress of [null, "", "  ", "0", "-0.0", "1e2"]) {
    assert.deepEqual(validatePositionInputs({ price: "100.00", target_percent: "100", stress_price: stress }), {});
  }
  assert.deepEqual(validatePositionInputs({ price: ".01", target_percent: "0", stress_price: "+.010" }), {});
});

test("form validation identifies each invalid field without accepting non-finite or nonnumeric values", () => {
  const missing = validatePositionInputs({ price: " ", target_percent: "", stress_price: null });
  assert.deepEqual(Object.keys(missing), ["price", "target_percent"]);
  for (const invalid of ["NaN", "Infinity", "abc", "5%", "1,000"]) {
    assert.deepEqual(Object.keys(validatePositionInputs({ price: invalid, target_percent: invalid, stress_price: invalid })), ["price", "target_percent", "stress_price"]);
  }
  for (const invalid of ["0", "-0.0", "-1"]) {
    assert.deepEqual(Object.keys(validatePositionInputs({ price: invalid, target_percent: "5", stress_price: null })), ["price"]);
  }
});

test("form limits compare exact decimals beyond binary floating-point precision", () => {
  assert.deepEqual(Object.keys(validatePositionInputs({ price: "100", target_percent: "100.00000000000000000001", stress_price: "100.00000000000000000001" })), ["target_percent", "stress_price"]);
  assert.deepEqual(Object.keys(validatePositionInputs({ price: "100", target_percent: "-0.00000000000000000001", stress_price: "-0.00000000000000000001" })), ["target_percent", "stress_price"]);
  assert.deepEqual(validatePositionInputs({ price: "100.00000000000000000002", target_percent: "99.99999999999999999999", stress_price: "100.00000000000000000001" }), {});
});

test("decimal validation compares extreme exponents without expanding their numeric value", () => {
  assert.deepEqual(validatePositionInputs({ price: "1e1000000000", target_percent: "1e-1000000000", stress_price: "9e999999999" }), {});
  assert.deepEqual(Object.keys(validatePositionInputs({ price: "1e-1000000000", target_percent: "1e1000000000", stress_price: "2e-1000000000" })), ["target_percent", "stress_price"]);
});
