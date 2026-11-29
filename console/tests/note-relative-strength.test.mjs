import assert from "node:assert/strict";
import test from "node:test";
import { matchingRelativeStrength, relativeStrengthSummary } from "../app/lib/note-relative-strength.ts";

const revision = "synthetic-revision", instrument = "equity:US:SYN", benchmark = "etf:US:PAIR";
const asOf = "2026-10-22T22:00:00Z";
function fixture() {
  const side = id => ({ instrument_id: id, status: "AVAILABLE", observations: 21, start_close: "10.000000000000000001", end_close: "12", change_percent: "20.000000", source: "SYNTHETIC", source_role: "FALLBACK", as_of: asOf, fetched_at: asOf, freshness: "STALE", adjustment: "split_and_dividend_adjusted", source_warning_codes: ["SYNTHETIC_WARNING"] });
  return {
    note_revision_id: revision, instrument_id: instrument, benchmark_id: benchmark, window: 20,
    status: "AVAILABLE", as_of: asOf, currency: "USD", market: "US", adjustment: "split_and_dividend_adjusted",
    algorithm_version: "synthetic-v1", calendar: "XNYS", policy: "LAST_COMPLETE_SESSIONS_NO_SKIPS_OR_FILL", basis: "ADJUSTED_CLOSE_CHANGE_NOT_PORTFOLIO_OR_TOTAL_RETURN",
    required_closes: 21, start_date: "2026-09-23", end_date: "2026-10-22", skipped_sessions: 0, difference_percentage_points: "0.000000",
    subject: side(instrument), benchmark: side(benchmark), warning_codes: ["DESCRIPTIVE_PRICE_COMPARISON_ONLY"],
  };
}
test("exact pair/window identity and string-only prices prevent stale or mixed comparison", () => {
  assert.equal(matchingRelativeStrength(fixture(), revision, instrument, benchmark, 20), true);
  for (const key of ["note_revision_id", "instrument_id", "benchmark_id", "window", "policy", "required_closes"]) {
    assert.equal(matchingRelativeStrength({ ...fixture(), [key]: "different" }, revision, instrument, benchmark, 20), false);
  }
  for (const changes of [{ change_percent: 20 }, { observations: 20 }, { as_of: "different" }, { adjustment: "none" }, { instrument_id: "different" }]) {
    const result = fixture(); result.benchmark = { ...result.benchmark, ...changes };
    assert.equal(matchingRelativeStrength(result, revision, instrument, benchmark, 20), false);
  }
});
test("summary preserves exact decimals, unavailable side, source warnings and shared window", () => {
  const result = fixture(); result.status = "UNAVAILABLE"; result.difference_percentage_points = null;
  result.benchmark = { instrument_id: benchmark, status: "UNAVAILABLE", change_percent: null, missing_dates: ["2026-10-22"], warning_codes: ["COMPLETE_SESSION_WINDOW_REQUIRED"] };
  assert.equal(matchingRelativeStrength(result, revision, instrument, benchmark, 20), true);
  const summary = relativeStrengthSummary(result);
  for (const text of [revision, instrument, benchmark, "10.000000000000000001", "STALE", "SYNTHETIC_WARNING", "21 个收盘价", "缺失交易日：2026-10-22", "未前移窗口", "标的减比较对象：未知 / 不可用", "不代表实际持仓收益"]) assert.ok(summary.includes(text), text);
  assert.equal(relativeStrengthSummary(null), "");
});
