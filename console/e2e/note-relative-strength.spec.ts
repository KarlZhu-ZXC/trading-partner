import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_00000000-0000-7000-8000-000000000091";
const instrument = "equity:US:SYNTH";
const benchmark = "etf:US:PAIR";
const note = { note_id: "synthetic_relative_note", note_revision_id: revision, version: 1, title: "Synthetic pair comparison note", instrument_id: instrument, coverage: "FULL", observed_at: "2026-10-10T00:00:00Z", change: "NEW_USER_NOTE" };
const asOf = "2026-10-22T22:00:00Z";

function comparison(window: 20 | 60, unavailable = false, historical = false) {
  const cutoff = historical ? note.observed_at : asOf;
  const endClose = historical ? "2026-10-09T20:00:00Z" : "2026-10-22T20:00:00Z";
  const sessions = Array.from({ length: window + 1 }, (_, index) => {
    const close = new Date(Date.parse(endClose) - (window - index) * 86400000).toISOString();
    return { session_date: close.slice(0, 10), close_at: close,
      subject_close: index === 0 ? "100.000000000001" : "120",
      benchmark_close: unavailable && index === window ? null : index === 0 ? "100.000000000001" : "110" };
  });
  const side = (id: string) => ({ instrument_id: id, status: "AVAILABLE", observations: window + 1, start_close: "100.000000000001", end_close: "120", change_percent: "20.000000", source: "SYNTHETIC_MARKET_SOURCE", source_role: "fallback", as_of: cutoff, fetched_at: "2026-10-22T22:00:01Z", freshness: "stale", adjustment: "split_and_dividend_adjusted", source_warning_codes: ["SYNTHETIC_SOURCE_WARNING"] });
  return { data: {
    note_revision_id: revision, instrument_id: instrument, benchmark_id: benchmark, window,
    status: unavailable ? "UNAVAILABLE" : "AVAILABLE", as_of: cutoff, currency: "USD", market: "US",
    ...(historical ? { window_anchor: "NOTE_OBSERVED_AT" } : {}),
    adjustment: "split_and_dividend_adjusted", algorithm_version: "synthetic-relative-v1", calendar: "XNYS",
    policy: "LAST_COMPLETE_SESSIONS_NO_SKIPS_OR_FILL", basis: "ADJUSTED_CLOSE_CHANGE_NOT_PORTFOLIO_OR_TOTAL_RETURN",
    required_closes: window + 1, start_date: sessions[0].session_date,
    end_date: sessions[window].session_date, end_close_at: endClose,
    session_closes: sessions, session_dates: sessions.map(row => row.session_date),
    skipped_sessions: 0, difference_percentage_points: unavailable ? null : "10.000000", subject: side(instrument),
    benchmark: unavailable ? { instrument_id: benchmark, status: "UNAVAILABLE", missing_dates: ["2026-10-22"], warning_codes: ["COMPLETE_SESSION_WINDOW_REQUIRED"] } : { ...side(benchmark), change_percent: "10.000000", end_close: "110" },
    warning_codes: ["DESCRIPTIVE_PRICE_COMPARISON_ONLY", "ADJUSTMENTS_CAN_BE_REVISED"],
  } };
}

async function setup(page: Page, mode: "ok" | "delayed" | "failure" = "ok") {
  const comparisons: Record<string, unknown>[] = [];
  const searches: string[] = [];
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.context().route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-relative-session-token-only" } });
    if (request.method() === "POST") {
      expect(path).toBe(`/api/note-desk/${revision}/relative-strength`);
      const body = request.postDataJSON(); comparisons.push(body);
      expect(body.instrument_id).toBe(instrument); expect(body.benchmark_id).toBe(benchmark);
      if (mode === "failure") return route.fulfill({ status: 503, json: { detail: "Synthetic unavailable" } });
      if (mode === "delayed" && body.window === 20) await pending;
      const historical = url.searchParams.get("at_note_observation") === "true";
      try { await route.fulfill({ json: comparison(body.window, body.window === 60, historical) }); } catch { /* stale aborted request */ }
      return;
    }
    if (path.endsWith("/relative-strength-instruments")) {
      searches.push(url.searchParams.get("query") ?? "");
      return route.fulfill({ json: { data: { note_revision_id: revision, instrument_id: instrument, items: [{ instrument_id: benchmark, symbol: "PAIR", name: "Synthetic comparison ETF", market: "US", currency: "USD" }] } } });
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [note], has_more: false } } });
    if (path.endsWith("/position-context")) return route.fulfill({ json: { data: { note_revision_id: revision, instrument_id: instrument, currency: "USD", accounts: [] } } });
    if (path === `/api/note-desk/${revision}`) return route.fulfill({ json: { data: { ...note, blocks: [], portfolio_context: { status: "AVAILABLE", positions_status: "AVAILABLE", transactions_status: "AVAILABLE", items: [], next_cursor: null } } } });
    if (path === "/api/overview") return route.fulfill({ json: { scope: "notes", partial_failures: [], facts: [], priorities: [], exceptions: [] } });
    return route.fulfill({ json: {} });
  });
  return { comparisons, searches, release: () => release() };
}

async function open(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByText("与其他标的比较价格表现", { exact: true }).click();
}
async function choose(page: Page) {
  await page.getByLabel("比较对象代码或名称").fill("PAIR");
  await page.getByRole("button", { name: "查找比较对象", exact: true }).click();
  await page.getByLabel("价格比较对象").selectOption(benchmark);
}

test("comparison is explicit, shares one complete window and carries source basis to the personal conclusion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await setup(page); await open(page);
  expect(state.searches).toEqual([]); expect(state.comparisons).toEqual([]);
  await expect(page.getByLabel("比较对象代码或名称")).toHaveAttribute("required", "");
  const price = page.getByRole("textbox", { name: "假设成交价", exact: true });
  const originalPrice = await price.inputValue();
  await choose(page); expect(state.comparisons).toEqual([]);
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  const summary = page.locator("[data-note-relative-strength]").getByRole("status");
  for (const value of ["10.000000 个百分点", "21 个收盘价", "100.000000000001", "SYNTHETIC_MARKET_SOURCE", "stale", "split_and_dividend_adjusted", "不代表实际持仓收益"]) await expect(summary).toContainText(value);
  await expect(price).toHaveValue(originalPrice);
  await page.getByRole("combobox", { name: "比较截止时点", exact: true }).selectOption("note");
  await expect(summary).toHaveCount(0);
  await page.route(`**/api/note-desk/${revision}/relative-strength?at_note_observation=true`, route => {
    const { data } = comparison(20, false, true);
    const wrongCutoff = "2026-10-13T00:00:00Z";
    return route.fulfill({ json: { data: { ...data, as_of: wrongCutoff,
      subject: { ...data.subject, as_of: wrongCutoff }, benchmark: { ...data.benchmark, as_of: wrongCutoff } } } });
  }, { times: 1 });
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  await expect(summary).toContainText("选择仍保留");
  await expect(page.getByLabel("价格比较对象")).toHaveValue(benchmark);
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  await expect(summary).toContainText(`笔记版本收录时点 ${note.observed_at}`);
  await expect(summary).toContainText("最近完整收盘：2026-10-09T20:00:00Z");
  await expect(summary).toContainText("取数时间：2026-10-22T22:00:01Z");
  await page.getByText("核对逐日收盘价", { exact: true }).click();
  const closes = page.getByRole("region", { name: "逐日收盘价" });
  await expect(closes.getByRole("row")).toHaveCount(22);
  await expect(closes.getByRole("row").last()).toContainText("2026-10-09T20:00:00.000Z");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const conclusion = page.getByRole("region", { name: "Personal Conclusion" }).getByLabel("My Conclusion");
  await expect(conclusion).toHaveValue(new RegExp(revision));
  expect(await conclusion.inputValue()).toContain("synthetic-relative-v1");
  expect(await conclusion.inputValue()).toContain("笔记版本收录时点");
  expect(state.comparisons).toHaveLength(2);
  await page.route("**/api/console/api/tools/invoke", async route => {
    expect(route.request().postDataJSON().tool_name).toBe("research_memory_append");
    return route.abort("failed");
  });
  await page.route("**/api/console/api/note-desk/*/conclusion-receipt?**", route => route.fulfill({ json: { data: { note_revision_id: revision, status: "RECORDED", journal_id: "journal_synthetic_relative" } } }));
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  // A search draft is not part of the saved analytical summary and still needs its own guard.
  await page.getByLabel("比较对象代码或名称").fill("Synthetic unselected search");
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(page.getByLabel("比较对象代码或名称")).toHaveValue("Synthetic unselected search");
  await page.getByLabel("比较对象代码或名称").fill("");
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain("SYNTHETIC_MARKET_SOURCE");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("changing the window rejects a late result and missing sessions remain unavailable instead of moving the endpoint", async ({ page }) => {
  const state = await setup(page, "delayed"); await open(page); await choose(page);
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  await expect.poll(() => state.comparisons.length).toBe(1);
  await page.getByRole("combobox", { name: "比较区间", exact: true }).selectOption("60");
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  const summary = page.locator("[data-note-relative-strength]").getByRole("status");
  await expect(summary).toContainText("61 个收盘价");
  await expect(summary).toContainText("缺失交易日：2026-10-22");
  state.release();
  await expect(summary).toContainText("标的减比较对象：未知 / 不可用");
  await expect(summary).not.toContainText("10.000000 个百分点");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const conclusion = page.getByRole("region", { name: "Personal Conclusion" }).getByLabel("My Conclusion");
  await expect(conclusion).toHaveValue(/未前移窗口/);
});

test("transport failure preserves selection and removing the optional comparison restores independent analysis", async ({ page }) => {
  await setup(page, "failure"); await open(page); await choose(page);
  await page.getByRole("button", { name: "读取相对价格表现", exact: true }).click();
  await expect(page.locator("[data-note-relative-strength]").getByRole("status")).toContainText("选择仍保留");
  await expect(page.getByLabel("价格比较对象")).toHaveValue(benchmark);
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await expect(page.getByRole("button", { name: "附到我的结论", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "移除此项比较", exact: true }).click();
  await expect(page.getByRole("button", { name: "附到我的结论", exact: true })).toBeEnabled();
});
