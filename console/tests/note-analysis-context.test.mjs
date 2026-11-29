import assert from "node:assert/strict";
import test from "node:test";
import { assumptionsSummary, matchingAnalysisResult, responsibilitiesSummary, technicalSummary } from "../app/lib/note-analysis-context.ts";

test("manual assumptions retain exact attribution and uncertainty", () => {
  const text = assumptionsSummary([{ id: "synthetic", assumption: "Demand holds", support: "My explanation", opposition: "", recheck: "Next report", source: { id: "source", label: "Read paragraph", attribution: "QUOTED_AUTHOR", revision: "revision_synthetic", blockIndex: 2, textOffset: 800, journalId: "journal_synthetic" } }]);
  for (const value of ["QUOTED_AUTHOR", "revision_synthetic", "段落 2", "文本偏移 800", "journal_synthetic", "个人解释", "不代表不存在反证"]) assert.ok(text.includes(value));
  assert.match(assumptionsSummary([{ id: "x", assumption: "Unknown", support: "", opposition: "", recheck: "" }]), /未关联来源/);
});

test("technical projection keeps independent periods, zero, missing metrics and provenance", () => {
  const result = { ok: true, freshness: "STALE", sources: [{ name: "synthetic", role: "PRIMARY", data_delay_seconds: 0 }], data: { instrument_id: "equity:US:SYNTH", price_basis: "adjusted", algorithm_version: "synthetic-v1", timeframes: [{ interval: "1d", trend_state: "UP", bar_count: 0, momentum_state: null, levels: [{ kind: "SUPPORT", price: "80.00", basis: "synthetic pivots" }] }, { interval: "1w", trend_state: "DOWN" }] }, warnings: [{ code: "TECHNICAL_HISTORY_INCOMPLETE", message: "Insufficient history" }] };
  assert.equal(matchingAnalysisResult(result, "equity:US:OTHER"), false);
  assert.equal(matchingAnalysisResult(result, "equity:US:SYNTH"), true);
  const text = technicalSummary(result, "");
  for (const value of ["日线：趋势 UP", "周线：趋势 DOWN", "未知 / 不可用", "样本 0", "延迟秒 0", "adjusted", "synthetic pivots", "synthetic-v1", "STALE", "Insufficient history", "未确认已完成交易周"]) assert.ok(text.includes(value), value);
});

test("missing weekly data and failed reads are not manufactured into conclusions", () => {
  assert.match(technicalSummary({ data: { instrument_id: "equity:US:SYNTH", timeframes: [] } }, ""), /周线：资料不可用/);
  assert.equal(technicalSummary(null, "读取失败"), "当前技术位置：读取失败");
  assert.equal(matchingAnalysisResult({ ok: false, data: { instrument_id: "equity:US:SYNTH", timeframes: [] } }, "equity:US:SYNTH"), false);
});

test("responsibilities are optional personal text bound to the exact source revision", () => {
  assert.equal(responsibilitiesSummary({ longTerm: "  ", tactical: "" }, "synthetic-r1"), "");
  const summary = responsibilitiesSummary({ longTerm: "Synthetic long-term rationale", tactical: "" }, "synthetic-r2");
  assert.match(summary, /synthetic-r2/);
  assert.match(summary, /Synthetic long-term rationale/);
  assert.match(summary, /战术仓位：未填写/);
  assert.match(summary, /未建立分仓账本/);
});
