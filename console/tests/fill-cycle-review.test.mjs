import assert from "node:assert/strict";
import test from "node:test";
import { fillAnchor, fillCycleReview, fillReviewPrompt } from "../app/lib/fill-cycle-review.ts";

const first = "2026-09-20T10:00:00.000001Z", last = "2026-09-22T10:00:00Z", observed = "2026-10-01T10:00:00Z";
const buy = { kind: "trade", provider: "schwab", account_ref: "synthetic", provider_transaction_id: "one", instrument_id: "equity:US:SYN",
  side: "buy", price: "100.00", quantity: "1", fees: "1", currency: "USD", occurred_at: first };
const sell = { ...buy, side: "sell", price: "112", provider_transaction_id: "two", occurred_at: last };
const receipt = { receipt_id: "r1", effective_start: first, effective_end: last, fetched_at: observed };
function fixture() {
  return { anchor: fillAnchor(buy), transaction: { ...buy, price: "100" }, read_at: observed, execution_effect: false, cycle_status: "CLOSED", cycle_id: "synthetic-cycle",
    algorithm_version: "trade_cycle_v1", activity_ids: ["one","two"], fills: [structuredClone(buy), structuredClone(sell)], opened_at: first,
    closed_at: last, recorded_fees: "2", gross_realized_pnl: "12", net_realized_pnl: "10", maximum_deployed_capital: "100", cycle_return: "0.1", receipts: [{...receipt}], warning_codes: [] };
}
test("binds cycle earnings to the exact displayed source and a continuously covered member path", () => {
  const data = fixture();
  assert.deepEqual(fillCycleReview(data, buy), { ...data, coverage_gap: null, fee_coverage_gap: null });
  for (const change of [
    r => { r.anchor.account_ref="other"; }, r => { r.transaction.provider="moomoo"; },
    r => { r.transaction.price="100.000000000000000001"; }, r => { r.transaction.occurred_at="2026-09-20T10:00:00.000002Z"; },
    r => { r.fills[1].instrument_id="equity:US:OTHER"; }, r => { r.fills.reverse(); },
    r => { r.receipts=[]; }, r => { r.receipts[0].effective_start="2026-09-20T10:00:00.000002Z"; }, r => { r.receipts[0].fetched_at="2026-09-21T10:00:00Z"; },
    r => { r.cycle_status="OPEN"; }, r => { r.fills[1].fees=null; }, r => { r.maximum_deployed_capital="0"; },
  ]) {
    const v=fixture(); change(v); assert.equal(fillCycleReview(v,buy),null);
  }
  assert.equal(fillAnchor({...buy,kind:"transfer"}),null);
});
test("retains independently known facts and measured zero when final earnings are unavailable", () => {
  const row=fixture();
  row.cycle_status="OPEN"; row.closed_at=null; row.receipts=[]; row.fills=[buy]; row.activity_ids=["one"];
  row.recorded_fees="1"; row.gross_realized_pnl=null; row.net_realized_pnl=null; row.maximum_deployed_capital=null; row.cycle_return=null; row.warning_codes=["CYCLE_STILL_OPEN"];
  assert.deepEqual(fillCycleReview(row,buy),{ ...row, coverage_gap: null, fee_coverage_gap: null });
  const flat=fixture();flat.fills[1].price="102";flat.gross_realized_pnl="2";flat.net_realized_pnl="0";flat.cycle_return="0";
  assert.deepEqual(fillCycleReview(flat,buy),{ ...flat, coverage_gap: null, fee_coverage_gap: null });
  const feeGap = fixture();
  feeGap.warning_codes = ["CYCLE_SEPARATE_FEE_UNALLOCATED"];
  assert.equal(fillCycleReview(feeGap, buy), null);
  feeGap.net_realized_pnl = null;
  feeGap.cycle_return = null;
  assert.equal(fillCycleReview(feeGap, buy).gross_realized_pnl, "12");
  feeGap.warning_codes = ["CYCLE_FEE_RECEIPT_COVERAGE_MISSING"];
  feeGap.fee_coverage_gap = { start: first, end: last };
  assert.deepEqual(fillCycleReview(feeGap, buy).fee_coverage_gap, feeGap.fee_coverage_gap);
  feeGap.fee_coverage_gap = { start: "2026-09-20T10:00:00Z", end: last };
  assert.equal(fillCycleReview(feeGap, buy).fee_coverage_gap, null);
});

test("a general activity receipt gap withholds cycle metrics and takes precedence over fee gaps", () => {
  const row = fixture();
  row.warning_codes = ["CYCLE_RECEIPT_COVERAGE_MISSING", "CYCLE_FEE_RECEIPT_COVERAGE_MISSING"];
  row.coverage_gap = row.fee_coverage_gap = { start: first, end: last };
  row.coverage_diagnosis = { reason: "ACTIVITY_TYPES", receipt_warning_codes: [], activity_kinds_without_continuous_coverage: ["corporate_action"] };
  assert.equal(fillCycleReview(row, buy), null);
  row.gross_realized_pnl = row.maximum_deployed_capital = row.net_realized_pnl = row.cycle_return = null;
  const review = fillCycleReview(row, buy);
  assert.equal(review.recorded_fees, "2");
  assert.deepEqual(review.coverage_gap, row.coverage_gap);
  assert.deepEqual(review.coverage_diagnosis, row.coverage_diagnosis);
  assert.equal(review.fee_coverage_gap, null);
});


test("the conversation draft carries only the selected exact ledger identity", () => {
  const quoted = { ...buy, account_ref: 'synthetic"account', provider_transaction_id: 'fill\nwith-newline' };
  const prompt = fillReviewPrompt({ ...quoted, private_note: "private sample passage", cash_amount: "987654321.12" });
  const index = JSON.parse(prompt.split("\n").find(line => line.startsWith("{")));
  assert.deepEqual(index, { provider: quoted.provider, account_ref: quoted.account_ref, provider_transaction_id: quoted.provider_transaction_id });
  assert.ok(!prompt.includes("private sample passage") && !prompt.includes("987654321.12") && !prompt.includes("100.00"));
  assert.equal(fillReviewPrompt({ ...buy, provider: "unknown" }), "");
  assert.equal(fillReviewPrompt({ ...buy, account_ref: "a".repeat(129) }), "");
  assert.ok(fillReviewPrompt({ ...buy, provider_transaction_id: "𠮷".repeat(256) }));
});
