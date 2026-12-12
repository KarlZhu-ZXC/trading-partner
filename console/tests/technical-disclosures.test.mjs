import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { syntheticTechnicalChartScene } from "../dev/chart-fixtures.ts";
import { chartWarningDisclosures, smcDisclosures } from "../app/lib/technical-disclosures.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const cache = new Map();
// Render the real TSX component; only CSS modules are inert in this headless
// test. Chart effects are intentionally left for Playwright's browser checks.
function loadTsx(filename) {
  if (filename.endsWith(".css")) return { __esModule: true, default: {} };
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = (specifier) => {
    if (!specifier.startsWith(".")) return require(specifier);
    const base = path.resolve(path.dirname(filename), specifier);
    const resolved = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    return loadTsx(resolved);
  };
  new Function("require", "module", "exports", compiled)(localRequire, module, module.exports);
  return module.exports;
}
const { InteractiveTechnicalChart } = loadTsx(fileURLToPath(new URL("../app/components/interactive-technical-chart.tsx", import.meta.url)));

test("native-date futures chart disables historical cutoff and retains snapshot structures", () => {
  const scene = syntheticTechnicalChartScene();
  scene.instrument_id = "future:US:SI=F";
  scene.timeframes[0].smart_money.limitations = ["SMC_FUTURES_DATE_LABEL_CONFIRMATION_TIME_UNKNOWN"];
  const html = renderToStaticMarkup(React.createElement(InteractiveTechnicalChart, { scene }));
  assert.match(html, /type="datetime-local"[^>]*disabled=""/);
  assert.match(html, /可用时间未经核实/);
  assert.match(html, /无法按历史截止时间筛选/);
  assert.match(html, /<option value="event-0">/);
  assert.match(html, /260 根 K 线/);
});

test("long weekly chart renders every limitation even when ATR200 is ready", () => {
  const scene = syntheticTechnicalChartScene();
  scene.bars_interval = "1w";
  scene.bars = scene.bars.map((bar, index) => ({ ...bar, timestamp: new Date(Date.UTC(2021, 0, 4, 21) + index * 7 * 86400000).toISOString() }));
  scene.timeframes[0].interval = "1w";
  scene.timeframes[0].smart_money.limitations = ["SMC_CALENDAR_WEEK_BOUNDARIES_MAY_BE_PARTIAL", "SMC_FVG_NONPOSITIVE_OPEN_UNAVAILABLE", "SMC_ADDITIONAL_SOURCE_LIMITATION"];
  assert.equal(scene.bars.length, 260);
  for (const ready of [false, true]) {
    scene.timeframes[0].smart_money.atr_200_ready = ready;
    const html = renderToStaticMarkup(React.createElement(InteractiveTechnicalChart, { scene }));
    assert.match(html, /SMC 使用限制/);
    assert.match(html, /涉及未结束周的结构仍为暂定/);
    assert.match(html, /无法计算这些 K 线的百分比公允价值缺口/);
    assert.match(html, /另有 SMC 使用限制/);
    for (const code of scene.timeframes[0].smart_money.limitations) assert.ok(html.includes(code));
  }
});

test("daily chart without limitations keeps its disclosed price basis and no extra limitation notice", () => {
  const scene = syntheticTechnicalChartScene();
  const html = renderToStaticMarkup(React.createElement(InteractiveTechnicalChart, { scene }));
  assert.match(html, /split and dividend adjusted daily close/);
  assert.match(html, /快照 SMC bullish/);
  assert.doesNotMatch(html, /aria-label="SMC 使用限制"/);
});

test("SMC guidance retains ATR history limitations and deduplicates codes", () => {
  const code = "SMC_ATR_200_UNAVAILABLE_ORDER_BLOCK_FILTER_AND_EQH_EQL";
  const notes = smcDisclosures([code, ` ${code} `, ""]);
  assert.equal(notes.length, 1);
  assert.match(notes[0].message, /历史不足 200 根/);
  assert.match(notes[0].message, /等高、等低水平的识别受限/);
});

test("source warnings preserve session, boundary, price basis and history guidance", () => {
  const codes = ["US_NON_SESSION_DAILY_BAR", "TECHNICAL_WEEKLY_BOUNDARIES_MAY_BE_PARTIAL", "FUTURES_CONTRACT_NOT_SPOT", "TECHNICAL_HISTORY_INCOMPLETE", "VOLUME_BEST_BID_ASK_NOT_EXCHANGE"];
  const notes = chartWarningDisclosures(codes.map((code) => ({ code, message: "Provider supplied this warning code." })));
  assert.deepEqual(notes.map((note) => note.code), codes);
  for (const phrase of ["交易所交易时段之外", "首尾两周可能不完整", "期货合约价格", "暂不可用", "经纪商报价侧活动"]) assert.ok(notes.some((note) => note.message.includes(phrase)));
  assert.ok(notes.every((note) => !note.message.includes("Provider supplied")));
});

test("unknown warnings retain human source messages or fallback and secondary source codes", () => {
  const notes = chartWarningDisclosures([
    { code: "SOURCE_COVERAGE_LIMIT", message: "Only part of the requested history is available." },
    { code: "SOURCE_COVERAGE_LIMIT", message: "Repeated message" },
    { code: "OTHER_SOURCE_LIMIT", message: "Provider supplied this warning code." },
  ]);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].message, "Only part of the requested history is available.");
  assert.match(notes[1].message, /该图表存在来源限制/);
  assert.equal(notes[1].code, "OTHER_SOURCE_LIMIT");
});


test("futures chart caveats distinguish a conservative bound from unknown completion", () => {
  const notes = chartWarningDisclosures([
    { code: "FUTURES_DAILY_CONSERVATIVE_COMPLETION_BOUND", message: "Provider supplied this warning code." },
    { code: "FUTURES_DAILY_DATE_ONLY_COMPLETION_UNKNOWN", message: "Provider supplied this warning code." },
  ]);
  assert.match(notes[0].message, /纽约时间 17:00 保守估计可用时间/);
  assert.match(notes[0].message, /不能证明最后成交时刻/);
  assert.match(notes[0].message, /节假日实际收盘时刻/);
  assert.match(notes[1].message, /纽约原始日期标签/);
  assert.match(notes[1].message, /当地次日/);
  assert.match(notes[1].message, /实际完成时间未知/);
});
