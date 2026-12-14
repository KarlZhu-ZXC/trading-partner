import test from "node:test";
import assert from "node:assert/strict";
import { planPhaseLabel, sourceAuthorLabel, cycleStatusLabel, displayChartStructure, displayCode } from "../app/lib/display-code.ts";
import { scorecardLabel, scorecardSummary } from "../app/lib/scorecard-display.ts";
import { BEHAVIOR_SECONDARY_METRICS, metricLabel } from "../app/lib/journal-behavior.ts";

test("system labels distinguish financial meanings and retain unfamiliar codes and precision", () => {
  assert.equal(sourceAuthorLabel("NAMED_PERSON"), "提及的人物");
  assert.equal(sourceAuthorLabel("Long"), "Long");
  assert.equal(planPhaseLabel("REVIEW"), "复核");
  assert.notEqual(planPhaseLabel("REVIEW"), displayCode("REVIEW"));
  assert.equal(cycleStatusLabel("OPEN"), "尚未平仓");
  assert.equal(cycleStatusLabel("CLOSED"), "已平仓");
  assert.notEqual(displayCode("OPEN"), cycleStatusLabel("OPEN"));
  assert.equal(displayCode("cash_receipt"), "现金入账");
  assert.equal(displayCode("split_and_dividend_adjusted"), "拆股及分红复权");
  assert.equal(displayCode("note revision"), displayCode("NOTE_REVISION"));
  assert.equal(displayCode("0.100000000000000001"), "0.100000000000000001");
  assert.equal(displayCode("FUTURE_provider:raw"), "FUTURE_provider:raw");
  assert.equal(displayCode(false), "否");
  assert.equal(displayCode(0), "0");
  assert.equal(displayCode(null, "未知"), "未知");
  for (const name of BEHAVIOR_SECONDARY_METRICS) assert.match(metricLabel(name), /\p{Script=Han}/u, name);
});

test("chart descriptions distinguish price structures from the event at that level", () => {
  assert.equal(displayChartStructure("swing BOS bullish"), "波段 · 结构突破 · 看涨");
  assert.equal(displayChartStructure("equal_low wick_reclaim"), "等低点 · 影线刺穿后收回");
  assert.equal(displayChartStructure("swing unknown_v2"), "swing unknown_v2");
});

test("scorecard text keeps evidence numbering, incomplete results and historical qualifications", () => {
  assert.equal(scorecardLabel("EVIDENCE_12_AGE_SECONDS"), "证据 12 · 距观测时长（秒）");
  assert.equal(scorecardLabel("MIXED"), "证据方向不一");
  assert.match(scorecardSummary("No immutable Trade Retro finding is tagged to this Trade Plan; this is not a pass."), /不能判定为通过/);
  const prefix = "Latest assessments for this revision are mixed.";
  const suffix = " Assessment stance and reviewed Impact links are separate cohorts at the run cutoff; counts must not be added or treated as a quality score.";
  assert.match(scorecardSummary(prefix + suffix), /方向不一.*不能相加/);
  assert.equal(scorecardSummary(prefix + " Additional caveat."), prefix + " Additional caveat.");
});
