import assert from "node:assert/strict";
import test from "node:test";
import { formatDecimal, formatRatioPercent } from "../app/lib/financial-format.ts";
import { exposurePositionSummaries, snapshotPrice, snapshotPriceBasis } from "../app/lib/portfolio-holdings.ts";

test("snapshot price preserves missing facts, observed zero and four-place valuation rounding", () => {
  for (const market_value of [null, undefined, "", " ", false]) {
    const position = { market_value, quantity: "3" };
    assert.equal(snapshotPrice(position), null);
    assert.equal(snapshotPriceBasis(position), null);
  }
  assert.equal(snapshotPrice({ market_value: "-301.66", quantity: "3" }), "100.5533");
  assert.equal(snapshotPrice({ market_value: "2.0001", quantity: "2" }), "1.0001");
  assert.equal(snapshotPrice({ market_value: "2.000099999999999999999999999999", quantity: "2" }), "1.0000");
  assert.equal(snapshotPrice({ market_value: "1", quantity: "0" }), null);
  assert.equal(snapshotPrice({ market_price: 0, quantity: 1 }), "0");
  assert.equal(snapshotPriceBasis({ market_price: 0 }), "BROKER_REPORTED_PRICE");
});

test("native exposure quantities remain exact and missing costs only affect contributing shares", () => {
  const stock = { instrument_id: "equity:US:SYN", currency: "USD", side: "long" };
  const read = (...positions) => exposurePositionSummaries(
    positions.map(row => ({ positions: [{ ...stock, ...row }] })),
  ).get("equity:US:SYN/USD");
  const positions = [
    { quantity: "9007199254740993", average_cost: "4" },
    { quantity: "9007199254740992", side: "short", average_cost: "6" },
  ];
  assert.equal(read(...positions).quantity, "1");
  assert.equal(read(...positions).averageCost, "5.0000");
  assert.equal(read(...positions, { quantity: "0", average_cost: null }).averageCost, "5.0000");
  assert.equal(read(...positions, { quantity: "1", average_cost: null }).averageCost, null);
  assert.equal(read({ quantity: null, average_cost: "4" }).quantity, null);
  assert.equal(read({ quantity: "3", average_cost: 0 }).averageCost, "0.0000");
});

test("financial displays preserve wire precision across rounding and percentage scaling", () => {
  assert.equal(formatDecimal("9007199254740993.27"), "9,007,199,254,740,993.27");
  assert.equal(formatDecimal("1.004999999999999999999"), "1");
  assert.equal(formatRatioPercent("0.0100499999999999999999"), "1%");
  assert.equal(formatRatioPercent("0.01005"), "1.01%");
  assert.equal(formatRatioPercent(null), "—");
  assert.equal(formatRatioPercent("0"), "0%");
});

test("Journal monetary metrics need a known native currency and a common amount basis", async () => {
  const { payoffPresentation, secondaryMetricPresentation } = await import("../app/lib/journal-behavior.ts");
  const win = { value: "100", numerator: "100", denominator: 1, availability: "AVAILABLE" };
  for (const native_currencies of [null, [], ["USD", "CNY"], ["bad-code"]]) {
    const row = secondaryMetricPresentation("avg_win", { ...win, native_currencies });
    assert.equal(row.status, "UNAVAILABLE");
    assert.equal(row.result, "—");
  }
  const summary = {
    avg_win: { ...win, native_currencies: ["USD"] },
    avg_loss: { ...win, value: "-50", native_currencies: ["EUR"] },
    payoff_ratio: { value: "2" },
  };
  assert.equal(payoffPresentation(summary, "amount").status, "UNAVAILABLE");
  summary.avg_loss.native_currencies = ["USD"];
  assert.equal(payoffPresentation(summary, "amount").result, "2.00x");
});
