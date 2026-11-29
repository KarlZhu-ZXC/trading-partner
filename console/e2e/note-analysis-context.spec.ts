import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_00000000-0000-7000-8000-000000000011";
const secondRevision = "external_note_revision_00000000-0000-7000-8000-000000000012";
const firstInstrument = "equity:US:SYNTH";
const secondInstrument = "equity:US:OTHER";
const notes = [revision, secondRevision].map((note_revision_id, index) => ({
  note_id: `synthetic_analysis_${index}`, note_revision_id, version: 1,
  title: `Synthetic analysis note ${index + 1}`, instrument_id: index ? secondInstrument : firstInstrument,
  coverage: "FULL", observed_at: "2026-10-10T00:00:00Z", change: "NEW_USER_NOTE",
}));
function technical(instrument: string) {
  return { result: {
    ok: true, as_of: "2026-10-22T10:00:00Z", fetched_at: "2026-10-22T10:01:00Z", freshness: "STALE",
    sources: [{ name: "SYNTHETIC_SOURCE", role: "PRIMARY", retrieved_at: "2026-10-22T10:01:00Z", data_delay_seconds: 0 }],
    warnings: [{ code: "TECHNICAL_HISTORY_INCOMPLETE", message: "Synthetic indicator history is insufficient." }],
    data: {
      instrument_id: instrument, as_of: "2026-10-22T10:00:00Z", bar_as_of: "2026-10-21T20:00:00Z",
      price_basis: "synthetic split-adjusted daily close", algorithm_version: "synthetic-v1", indicator_backend: "synthetic", structure_method: "synthetic pivot",
      timeframes: [
        { interval: "1d", bar_as_of: "2026-10-21T20:00:00Z", bar_count: 260, trend_state: "UP", momentum_state: null, volatility_state: "HIGH", volume_state: "NORMAL", levels: [{ kind: "support", price: "80.00", basis: "synthetic confirmed pivots" }], metrics: [{ name: "rsi_14", value: null, unit: "index", basis: "insufficient synthetic observations" }] },
        { interval: "1w", bar_as_of: "2026-10-21T20:00:00Z", bar_count: 52, trend_state: "DOWN", momentum_state: "WEAK", volatility_state: "NORMAL", volume_state: "LOW", levels: [], metrics: [] },
      ],
    },
  } };
}
async function setup(page: Page, mode: "ok" | "failure" | "delayed" = "ok") {
  const writes: Record<string, unknown>[] = [];
  const privateReads: string[] = [];
  let release: (() => void) | undefined;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.context().route("**/api/console/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-analysis-session-token-only" } });
    if (request.method() === "POST") {
      const body = request.postDataJSON(); writes.push(body);
      expect(path).toBe("/api/tools/invoke");
      expect(body.tool_name).toBe("technical_get_snapshot");
      expect(body.preserve_full_result).toBe(true);
      expect(body.arguments.intervals).toEqual(["1d", "1w"]);
      expect(body.arguments.include_bars).toBe(false);
      if (mode === "failure") return route.fulfill({ status: 503, json: { detail: "Synthetic provider unavailable" } });
      if (mode === "delayed" && body.arguments.instrument_id === firstInstrument) await delayed;
      // A switched reader aborts its fetch. Let the deliberately late server finish
      // if the browser still permits a response; either way it must not reappear.
      try { await route.fulfill({ json: technical(body.arguments.instrument_id) }); } catch { /* aborted request */ }
      return;
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: notes, has_more: false } } });
    if (path.endsWith("/position-context")) return route.fulfill({ json: { data: { accounts: [], warning_codes: [] } } });
    if (path.startsWith("/api/note-desk/")) {
      const item = notes.find(note => path.endsWith(note.note_revision_id)) ?? notes[0];
      const include = url.searchParams.get("include_content") === "true";
      if (include) privateReads.push(item.note_revision_id);
      return route.fulfill({ json: { data: { ...item,
        blocks: [{ index: 0, speaker_kind: "QUOTED_AUTHOR", speaker_label: "Synthetic quoted researcher" }],
        content: include ? { block_index: 0, text_offset: 0, speaker_kind: "QUOTED_AUTHOR", text: "Synthetic source statement for manual comparison." } : null,
        portfolio_context: { status: "AVAILABLE", positions_status: "AVAILABLE", transactions_status: "AVAILABLE", items: [], next_cursor: null },
      } } });
    }
    if (path === "/api/overview") return route.fulfill({ json: { scope: "notes", partial_failures: [], facts: [], priorities: [], exceptions: [] } });
    return route.fulfill({ json: {} });
  });
  return { writes, privateReads, release: () => release?.() };
}
async function openAnalysis(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).first().click();
  await page.getByText("分析与仓位", { exact: true }).click();
}

test("manual assumptions retain attributed sources and drafts across collapse and a separate chart tab", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await setup(page);
  await openAnalysis(page);
  await expect(page.getByRole("button", { name: "读取技术摘要", exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
  await expect.poll(() => state.privateReads).toEqual([revision]);
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await expect(page.getByLabel("关键假设 1")).toHaveAttribute("required", "");
  await page.getByLabel("关键假设 1").fill("Synthetic demand hypothesis");
  await expect(page.getByText("Synthetic source statement for manual comparison.", { exact: true })).toBeVisible();
  await page.getByLabel("已读来源").selectOption(`${revision}:block:0:0`);
  await page.getByLabel("反方材料或缺口").fill("Synthetic opposition remains unknown");
  await page.getByText("分析与仓位", { exact: true }).click();
  await expect(page.getByLabel("关键假设 1")).toBeHidden();
  await page.getByText("分析与仓位", { exact: true }).click();
  await expect(page.getByLabel("关键假设 1")).toHaveValue("Synthetic demand hypothesis");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "查看完整图表" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(new RegExp(`/charts\\?instrument_id=${encodeURIComponent(firstInstrument)}`));
  await popup.close();
  await expect(page.getByLabel("关键假设 1")).toHaveValue("Synthetic demand hypothesis");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const body = await page.getByRole("region", { name: "Personal Conclusion" }).getByLabel("My Conclusion").inputValue();
  for (const text of ["Synthetic demand hypothesis", "QUOTED_AUTHOR", "Synthetic quoted researcher", revision, "文本偏移 0", "Synthetic opposition remains unknown", "未读取 / 已跳过"]) expect(body).toContain(text);
  expect(state.writes).toEqual([]);
  expect(state.privateReads).toEqual([revision]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("explicit technical reads retain conflicting periods, missing values and adjustment basis without filling execution prices", async ({ page }) => {
  const state = await setup(page);
  await openAnalysis(page);
  const executionPrice = page.getByRole("textbox", { name: "假设成交价", exact: true });
  const initialPrice = await executionPrice.inputValue();
  await page.getByRole("button", { name: "读取技术摘要", exact: true }).click();
  const summary = page.locator('[data-note-analysis-revision]').getByRole("status");
  await expect(summary).toContainText("日线：趋势 UP");
  await expect(summary).toContainText("周线：趋势 DOWN");
  await expect(summary).toContainText("动量 未知 / 不可用");
  for (const text of ["synthetic split-adjusted daily close", "SYNTHETIC_SOURCE", "2026-10-21T20:00:00Z", "synthetic-v1", "STALE", "Synthetic indicator history is insufficient", "未确认已完成交易周"]) await expect(summary).toContainText(text);
  await expect(executionPrice).toHaveValue(initialPrice);
  await page.getByText("查看详细指标", { exact: true }).click();
  await expect(page.getByText(/rsi_14：未知 \/ 不可用/)).toBeVisible();
  expect(state.writes).toHaveLength(1);
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain("synthetic split-adjusted");
  expect(storage).not.toContain("SYNTHETIC_SOURCE");
});

test("technical failures do not block assumptions and late responses do not cross note selection", async ({ page }) => {
  const state = await setup(page, "delayed");
  await openAnalysis(page);
  await page.getByRole("button", { name: "读取技术摘要", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  state.release();
  await expect(page.locator('[data-note-analysis-revision]')).toHaveAttribute("data-note-analysis-revision", secondRevision);
  await expect(page.getByText("日线：趋势 UP", { exact: false })).toHaveCount(0);
  await expect(page.locator('[data-note-analysis-revision]').getByRole("status")).toContainText("未读取 / 已跳过");
  await page.route("**/api/console/api/tools/invoke", route => route.fulfill({ status: 503, json: { detail: "Synthetic provider unavailable" } }));
  await page.getByRole("button", { name: "读取技术摘要", exact: true }).click();
  await expect(page.locator('[data-note-analysis-revision]').getByRole("status")).toContainText("读取失败");
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await page.getByLabel("关键假设 1").fill("Synthetic reasoning survives technical failure");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const conclusion = page.getByRole("region", { name: "Personal Conclusion" }).getByLabel("My Conclusion");
  await expect(conclusion).toHaveValue(/Synthetic reasoning survives technical failure/);
  expect(await conclusion.inputValue()).toContain("读取失败");
  expect(await conclusion.inputValue()).not.toContain("日线：趋势 UP");
});
