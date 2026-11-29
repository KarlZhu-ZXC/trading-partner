import assert from "node:assert/strict";
import test from "node:test";
import { accountReturnAvailability, coveredReturnWindow } from "../app/lib/covered-return-window.ts";

const from = "2026-09-01T10:00:00.000001Z", to = "2026-10-01T10:00:00Z";
const scope = { provider: "schwab", account_ref: "synthetic", currency: "USD", algorithm_version: "performance_returns_v3" };
const window = { ...scope, period_start: from, period_end: to, opening_snapshot_id: "first", closing_snapshot_id: "last",
  valuation_count: 2, coverage_receipt_ids: ["r1"], external_flow_ids: ["transfer"], transfers: [{ provider_transaction_id: "transfer", occurred_at: "2026-09-10T10:00:00Z", cash_amount: "50", currency: "USD" }], warning_codes: ["TWR_CASH_FLOW_BOUNDARY_MISSING"],
  twr: null, twr_status: "NOT_COMPUTABLE", xirr: "0", xirr_status: "COMPUTED", maximum_drawdown: null, drawdown_status: "UNAVAILABLE" };
const series = { ...scope, period_start: "2026-01-01T00:00:00Z", period_end: to,
  points: [{ account_ref: scope.account_ref, currency: scope.currency, source_snapshot_id: "first", valuation_at: from, equity_value: "1000" }, { account_ref: scope.account_ref, currency: scope.currency, source_snapshot_id: "last", valuation_at: to, equity_value: "1050" }], covered_window: window };
test("separately identifies a covered interval including a measured zero return", () => {
  assert.deepEqual(coveredReturnWindow(series), { ...window, opening_equity: "1000", closing_equity: "1050", recorded_flow_difference_count: 0, recorded_flow_differences: [], transfer_free_return: null });
  assert.equal(accountReturnAvailability([series]), "Covered interval");
  assert.equal(accountReturnAvailability([{ ...series, xirr: "0" }]), "Requested period");
});
test("requires matching native source identity, exact times, receipts and metric states", () => {
  for (const invalid of [{ account_ref: "other" }, { provider: "moomoo" }, { currency: "EUR" },
    { period_start: "2026-09-01T10:00:00.000002Z" }, { coverage_receipt_ids: [] }, { closing_snapshot_id: "unrelated" },
    { valuation_count: 3 }, { transfers: [{ ...window.transfers[0], occurred_at: "2026-10-30T10:00:00Z" }] }, { twr: "0" }, { xirr: null }, { algorithm_version: "different" }]) {
    assert.equal(coveredReturnWindow({ ...series, covered_window: { ...window, ...invalid } }), null);
  }
  assert.equal(accountReturnAvailability([{ ...series, covered_window: undefined }]), "Unavailable");
});
