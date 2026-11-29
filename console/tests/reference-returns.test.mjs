import assert from "node:assert/strict";
import test from "node:test";
import { referenceReturns } from "../app/lib/reference-returns.ts";

const opening = "2026-10-01T22:00:00Z", middle = "2026-10-02T09:04:00Z", closing = "2026-10-05T10:00:00Z";
const rate = { version: "a".repeat(64), document: "C/2026/4617",
  source_url: "https://publications.europa.eu/resource/cellar/00000000-1111-1111-1111-000000000001.0006.02/DOC_1",
  rate_date: "2026-09-30", published_on: "2026-10-01", observed_at: "2026-11-07T09:00:00Z",
  units_per_eur: { EUR: "1", CNY: "8", USD: "2", HKD: "10" } };
const points = [[opening, "first", "100"], [middle, "interim", "110"], [closing, "last", "120"]].map(
  ([valuation_at, source_snapshot_id, equity_value]) => ({ valuation_at, source_snapshot_id, equity_value })
);
const series = { provider: "schwab", account_ref: "synthetic", currency: "USD", algorithm_version: "performance_returns_v3", points };
const flow = { provider_transaction_id: "deposit", occurred_at: middle, currency: "EUR", cash_amount: "5" };
const window = { window_id: "b".repeat(64), period_start: opening, period_end: closing, transfers: [flow],
  external_flow_ids: ["deposit"], coverage_receipt_ids: ["receipt"] };
function payload() {
  return { ...window, basis: "EU_OFFICIAL_JOURNAL_PRIOR_PUBLICATION_DAY_V1", execution_effect: false, provider: series.provider,
    account_ref: series.account_ref, target_currency: "CNY", source_currency: "USD", return_algorithm: series.algorithm_version,
    valuations: points.map((p, i) => ({ source_id: p.source_snapshot_id, at: p.valuation_at, source_currency: "USD",
      source_amount: p.equity_value, reference_amount: ["400", "440", "480"][i], rate_version: rate.version, status: "REFERENCE_RATE" })),
    transfers: [{ source_id: "deposit", at: middle, source_currency: "EUR", source_amount: "5", reference_amount: "40", rate_version: rate.version, status: "REFERENCE_RATE" }],
    rates: [structuredClone(rate)], warning_codes: [], twr: null, xirr: null, maximum_drawdown: null,
    xirr_status: "NOT_COMPUTABLE", twr_status: "NOT_COMPUTABLE", drawdown_status: "UNAVAILABLE" };
}
const read = v => referenceReturns(v, series, window, "CNY");
test("binds the original interval, all source amounts and the notice available in Brussels", () => {
  const data = payload();
  assert.equal(read(data), data);
  for (const alter of [
    x => { x.window_id = "d".repeat(64); }, x => { x.account_ref = "another"; },
    x => { x.period_start = middle; }, x => { x.target_currency = "HKD"; }, x => { x.coverage_receipt_ids = []; },
    x => { x.valuations[0].source_amount = "110"; }, x => { x.valuations.reverse(); },
    x => { x.transfers[0].source_id = "unrelated"; }, x => { x.transfers[0].source_currency = "USD"; },
    x => { x.rates[0].published_on = "2026-10-02"; }, x => { x.rates[0].rate_date = "2026-09-24"; },
    x => { x.rates[0].observed_at = "2026-09-29T22:00:00Z"; },
    x => { x.rates[0].source_url = "https://example.org/file"; }, x => { x.rates[0].units_per_eur.USD = "0"; },
    x => { x.valuations[0].rate_version = "e".repeat(64); },
  ]) {
    const changed = payload();
    alter(changed);
    assert.equal(read(changed), null);
  }
});
test("separates missing intermediate FX from missing endpoints or flows and preserves measured zero", () => {
  const data = payload();
  Object.assign(data.valuations[1], { reference_amount: null, rate_version: null, status: "CORRECTION_UNVERIFIED" });
  Object.assign(data, { xirr: "0", xirr_status: "COMPUTED" });
  assert.equal(read(data), data);
  const broken = structuredClone(data);
  Object.assign(broken.transfers[0], { reference_amount: null, rate_version: null, status: "ISSUE_UNVERIFIED" });
  assert.equal(read(broken), null);
  broken.xirr = null; broken.xirr_status = "NOT_COMPUTABLE";
  assert.equal(read(broken), broken);
  Object.assign(broken, { twr: "0", twr_status: "COMPUTED" });
  assert.equal(read(broken), null);
});
