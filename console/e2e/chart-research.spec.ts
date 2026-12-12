import { expect, test, type Page } from "@playwright/test";
import { syntheticTechnicalChartScene } from "../dev/chart-fixtures";

const SUBJECT = "case_019ff000-0000-7000-8000-000000000031";
const INSTRUMENT = "equity:US:TTWO";
const NOTE = "Synthetic interpretation: investigate the structure alongside business evidence.";

function scene() {
  const result = syntheticTechnicalChartScene();
  return { ...result, as_of: result.bars.at(-1)!.timestamp, algorithm_version: "tp_technical_v3", timeframes: result.timeframes.map((frame) => ({ ...frame, smart_money: { ...frame.smart_money, algorithm_version: "tp_smc_v1", liquidity_levels: [{ kind: "equal_high", scope: "swing", price: "130", tolerance: "0.2", first_swing_at: result.bars[195].timestamp, second_swing_at: result.bars[205].timestamp, confirmed_at: result.bars[230].timestamp, status: "swept" }] } })) };
}

async function mock(page: Page, delayed = false, override?: { data: unknown; warnings: Array<{ code: string; message: string }>; instrument?: string }) {
  const chartReads: unknown[] = [];
  const writes: string[] = [];
  let release: () => void = () => {};
  const held = delayed ? new Promise<void>((resolve) => { release = resolve; }) : null;
  await page.route("**/api/console/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-chart-review-token-00000000000000000" } });
    if (path === "/api/chart-drawings/prepare" && request.method() === "POST") {
      const payload = request.postDataJSON();
      chartReads.push(payload);
      expect(payload.instrument_id).toBe(override?.instrument ?? INSTRUMENT);
      if (held) await held;
      await route.fulfill({ json: { data: { preparation_id: "synthetic-chart-preparation", expires_at: "2026-10-24T00:00:00Z", snapshot: { ...(override?.data as object ?? scene()), warnings: override?.warnings ?? [] } } } }).catch(() => {});
      return;
    }
    if (request.method() !== "GET") { writes.push(path); return route.fulfill({ status: 403, json: { detail: "Unexpected synthetic write" } }); }
    if (path === "/api/agent/status") return route.fulfill({ json: { enabled: false, configured: false, available: false, state: "DISABLED", providers: [], models: [], components: {} } });
    if (path === "/api/research") return route.fulfill({ json: { subjects: [{ subject: { subject_id: SUBJECT, title: "Synthetic Chart Research", subject_type: "company", summary: "Synthetic scope", status: "active", primary_instrument_id: override?.instrument ?? INSTRUMENT, topic_tags: [], linked_subject_ids: [], created_at: scene().as_of, updated_at: scene().as_of }, state: { ok: true, data: { theses: [], latest_revisions: [], assumptions: [], invalidations: [], open_questions: [], watchlist_items: [], pending_candidates: [], trade_plan_versions: [], current_trade_plan: null } } }] } });
    if (path.endsWith("/changes")) return route.fulfill({ json: { data: { subject_id: SUBJECT, as_of: scene().as_of, baseline: null, coverage: { observations: "COMPLETE", monitors: "COMPLETE", agenda: "COMPLETE" }, warning_codes: [], items: [], total: 0, offset: 0, limit: 25, has_more: false } } });
    if (path.startsWith("/api/monitors")) return route.fulfill({ json: { dashboard: { ok: true, data: { items: [] } } } });
    return route.fulfill({ json: { items: [] } });
  });
  return { chartReads, writes, release };
}

async function open(page: Page, instrument = INSTRUMENT) {
  await page.goto(`/charts?instrument_id=${encodeURIComponent(instrument)}&subject_id=${SUBJECT}`);
  await expect(page.getByRole("heading", { name: "图表", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /标的代码/ })).toHaveValue(instrument);
  const close = page.getByRole("button", { name: "Close Copilot Panel", exact: true });
  if (await close.isVisible()) await close.click();
}

test("saved events locate a trading day on demand and reset when the cutoff changes", async ({ page }) => {
  const api = await mock(page);
  let reads = 0;
  const at = scene().bars[152].timestamp;
  await page.route("**/api/console/api/workspace/read", route => {
    const body = route.request().postDataJSON();
    reads++;
    expect(body).toMatchObject({ instrument_id: INSTRUMENT, chart_through: scene().as_of });
    return route.fulfill({ json: { data: {
      as_of: scene().as_of, instrument_id: INSTRUMENT, holdings: [], unavailable: [],
      groups: { decision: { items: [{ instrument_id: INSTRUMENT, kind: "decision", ref: "sample",
        at, title: "判断记录样本", previous: "old" }], next: null, offset: 0 } },
    } } });
  });
  await open(page);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  const button = page.getByText("读取成交、笔记与判断", { exact: true });
  await expect(button).toBeVisible();
  expect(reads).toBe(0);
  await button.click();
  await page.getByRole("button", { name: /^定位 2025/ }).click();
  await expect(page.getByText(/已定位 .*判断修订/)).toBeVisible();
  await page.getByRole("button", { name: "回看", exact: true }).click();
  await page.getByLabel("历史截止时间 (UTC)").fill(scene().bars[140].timestamp.slice(0, 16));
  await expect(page.getByText(/判断记录样本/)).toHaveCount(0);
  expect(reads).toBe(1);
  expect(api.writes).toEqual([]);
});

test("chart confirmation cutoff and explicit handoff preserve source metadata without creating judgment", async ({ page }) => {
  const api = await mock(page);
  await open(page);
  await expect(page.getByText("暂无匹配的生效计划。")).toBeVisible();
  expect(api.chartReads).toHaveLength(0);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect(page.getByRole("img", { name: /交互价格图/ })).toBeVisible();
  const inspector = page.getByRole("combobox", { name: /检查图表结构/ });
  await expect(inspector.getByRole("option", { name: /equal_high/ })).toHaveCount(1);
  const cutoff = scene().bars[220].timestamp.slice(0, 16);
  await page.getByRole("button", { name: "回看", exact: true }).click();
  await page.getByLabel("历史截止时间 (UTC)").fill(cutoff);
  await expect(inspector.getByRole("option", { name: /equal_high/ })).toHaveCount(0);
  await inspector.selectOption("event-0");
  await expect(page.getByText(`发生 ${scene().bars[210].timestamp} · 确认 ${scene().bars[210].timestamp}`)).toBeVisible();
  await expect(page.getByText(/算法 tp_technical_v3 · SMC tp_smc_v1/)).toBeVisible();
  await expect(page.getByText(/趋势、区域和流动性状态仍取自整份快照/)).toBeVisible();
  await page.getByRole("button", { name: "带入研究草稿" }).click();
  await page.getByLabel("我的解读").fill(NOTE);
  await page.getByRole("button", { name: "前往研究档案" }).click();
  await expect(page).toHaveURL(/\/research\?.*chart_context=/);
  expect(decodeURIComponent(page.url())).not.toContain(NOTE);
  await expect(page.getByRole("heading", { name: "核对图表解读" })).toBeVisible();
  await expect(page.getByRole("region", { name: "新建研究判断", exact: true })).toHaveCount(0);
  expect(api.writes).toEqual([]);
  await page.getByRole("button", { name: "将解读带入草稿" }).click();
  const editor = page.getByRole("region", { name: "新建研究判断", exact: true });
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("提议状态")).toHaveValue("draft");
  await expect(editor.getByRole("textbox", { name: /判断内容/ })).toHaveValue(NOTE);
  const rationale = await editor.getByRole("textbox", { name: /判断依据/ }).inputValue();
  for (const value of [INSTRUMENT, SUBJECT, "tp_technical_v3", "tp_smc_v1", scene().price_basis, "Source interval: 1d", cutoff, "Status at snapshot: confirmed"]) expect(rationale).toContain(value);
  expect(new URL(page.url()).searchParams.has("chart_context")).toBe(false);
  expect(api.chartReads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});

test("reads separate OpenD sessions for the selected visible daily event", async ({ page }) => {
  const snapshot = scene();
  snapshot.price_basis = "opend_forward_adjusted_daily_close";
  const at = snapshot.bars[235].timestamp;
  const level = snapshot.timeframes[0].smart_money.liquidity_levels[0];
  const liquidity = { ...level, events: [
    { kind: "close_break", bar_at: at, open_price: "130", extreme_price: "135", close_price: "132" },
  ] };
  snapshot.timeframes[0].smart_money.liquidity_levels = [liquidity];
  const api = await mock(page, false, { data: snapshot, warnings: [] });
  const reads: unknown[] = [];
  await page.route("**/api/chart-drawings/liquidity-session/read", async (route) => {
    reads.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: {
      side: "high", price: "136", currency: "USD", minute_count: 210,
      minute_start_at: "2026-11-27T09:41:00-05:00", minute_end_at: "2026-11-27T09:42:00-05:00",
      session_close_at: "2026-11-27T13:00:00-05:00",
      source_reports: ["RequestHistoryKL", "RequestRehab"], fetched_at: "2026-11-27T19:00:00Z",
      adjusted_trigger: {
        status: "verified", price: "133", boundary_price: "130.2", comparison: "gt", minute_count: 210,
        minute_start_at: "2026-11-27T09:31:00-05:00", minute_end_at: "2026-11-27T09:32:00-05:00",
        fetched_at: "2026-11-27T19:00:00Z",
      },
      extended_hours: {
        overnight: {
          status: "verified", price: "135", minute_count: 480, traded_minute_count: 370,
          session_open_at: "2026-11-26T20:00:00-05:00", session_close_at: "2026-11-27T04:00:00-05:00",
          minute_start_at: "2026-11-26T23:59:00-05:00", minute_end_at: "2026-11-27T00:00:00-05:00",
        },
        premarket: {
          status: "verified", price: "134", minute_count: 330, traded_minute_count: 329,
          session_open_at: "2026-11-27T04:00:00-05:00", session_close_at: "2026-11-27T09:30:00-05:00",
          minute_start_at: "2026-11-27T05:10:00-05:00", minute_end_at: "2026-11-27T05:11:00-05:00",
        },
        after_hours: { status: "after_cutoff", session_close_at: "2026-11-27T17:00:00-05:00" },
      },
    } } });
  });
  await open(page);
  await page.getByLabel("图表周期").selectOption("opend_forward_adjusted");
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  const inspector = page.getByLabel("检查图表结构");
  const check = page.getByRole("button", { name: "核对交易时段" });
  await inspector.selectOption("liquidity-event-0-0");
  expect(api.chartReads).toEqual([{
    instrument_id: INSTRUMENT, subject_id: SUBJECT, interval: "1d",
    daily_source: "opend_forward_adjusted",
  }]);
  await expect(check).toBeVisible();
  expect(reads).toEqual([]);
  await check.click();
  await expect(page.getByText(/OpenD 常规时段原价 · 最高价 136 USD.*09:41–09:42 ET/)).toBeVisible();
  await expect(page.getByText(/收盘于 13:00 ET.*210 分钟.*复权图表事件按日线收盘确认/)).toBeVisible();
  await expect(page.getByText(/首次满足最高价 > 130.2 USD 的分钟为 09:31–09:32 ET，价格 133/)).toBeVisible();
  await expect(page.getByText(/盘前.*最高价 134 USD.*330 分钟.*329 分钟有成交/)).toBeVisible();
  await expect(page.getByText(/事件日前一晚至当日凌晨.*135 USD.*2026-11-26 23:59–2026-11-27 00:00 ET/)).toBeVisible();
  await expect(page.getByText(/盘后.*17:00 ET，晚于截止时间/)).toBeVisible();
  expect(reads).toEqual([{
    instrument_id: INSTRUMENT, subject_id: SUBJECT, preparation_id: "synthetic-chart-preparation",
    level_index: 0, event_index: 0, cutoff: null,
  }]);
  await page.getByRole("button", { name: "回看", exact: true }).click();
  await page.getByLabel("历史截止时间 (UTC)").fill(snapshot.bars[234].timestamp.slice(0, 16));
  await expect(page.getByText(/OpenD 常规时段原价 · 最高价/)).toHaveCount(0);
  await expect(check).toHaveCount(0);
  expect(api.writes).toEqual([]);
});

test("instrument selector change ignores an in-flight chart result", async ({ page }) => {
  const api = await mock(page, true);
  await open(page);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect.poll(() => api.chartReads.length).toBe(1);
  await page.getByRole("textbox", { name: /标的代码/ }).fill("equity:US:OTHER");
  api.release();
  await expect(page.getByRole("button", { name: "读取行情", exact: true })).toBeEnabled();
  await expect(page.getByRole("img", { name: /交互价格图/ })).toHaveCount(0);
  await expect(page.getByText(/带入研究草稿/)).toHaveCount(0);
  expect(api.writes).toEqual([]);
});

test("long weekly chart exposes SMC limitations and source warnings with ATR200 ready", async ({ page }) => {
  const daily = scene();
  const bars = daily.bars.map((bar, index) => ({ ...bar, timestamp: new Date(Date.UTC(2021, 0, 4, 21) + index * 7 * 86400000).toISOString() }));
  const weekly = {
    ...daily, bars_interval: "1w", bars, as_of: bars.at(-1)!.timestamp,
    timeframes: [{ ...daily.timeframes[0], interval: "1w", smart_money: {
      ...daily.timeframes[0].smart_money, atr_200_ready: true,
      limitations: ["SMC_CALENDAR_WEEK_BOUNDARIES_MAY_BE_PARTIAL", "SMC_FVG_NONPOSITIVE_OPEN_UNAVAILABLE", "SMC_ADDITIONAL_SOURCE_LIMITATION"],
      structure_events: [], order_blocks: [], liquidity_levels: [],
    } }],
  };
  const api = await mock(page, false, { data: weekly, warnings: [
    { code: "TECHNICAL_WEEKLY_BOUNDARIES_MAY_BE_PARTIAL", message: "Weekly boundaries may be partial." },
    { code: "US_NON_SESSION_DAILY_BAR", message: "Provider supplied this warning code." },
    { code: "SOURCE_COVERAGE_LIMIT", message: "Only part of the requested history is available." },
  ] });
  await open(page);
  await page.getByRole("combobox", { name: /图表周期/ }).selectOption("1w");
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect(page.getByRole("img", { name: /交互价格图/ })).toBeVisible();
  await expect(page.getByText("260 根 K 线", { exact: true })).toBeVisible();
  const smc = page.getByRole("note", { name: "SMC 使用限制" });
  await expect(smc.getByText(/涉及未结束周的结构仍为暂定/)).toBeVisible();
  await expect(smc.getByText(/无法计算这些 K 线的百分比公允价值缺口/)).toBeVisible();
  await expect(smc.getByText(/另有 SMC 使用限制/)).toBeVisible();
  const notes = page.getByRole("note", { name: "行情来源提示" });
  await expect(notes.getByText(/首尾两周可能不完整/)).toBeVisible();
  await expect(notes.getByText(/交易所交易时段之外/)).toBeVisible();
  await expect(notes.getByText("Only part of the requested history is available.")).toBeVisible();
  await expect(page.getByText("split and dividend adjusted daily close", { exact: true })).toBeVisible();
  expect(api.chartReads[0]).toMatchObject({ interval: "1w" });
  expect(api.writes).toEqual([]);
  await page.getByRole("textbox", { name: /标的代码/ }).fill("equity:US:OTHER");
  await expect(smc).toHaveCount(0);
  await expect(notes).toHaveCount(0);
});

test("daily chart keeps envelope source warnings without adding weekly limitations", async ({ page }) => {
  const api = await mock(page, false, { data: scene(), warnings: [
    { code: "LATEST_ADJUSTED_BAR_UNAVAILABLE", message: "Provider supplied this warning code." },
    { code: "TECHNICAL_DATA_NOT_FRESH", message: "Provider supplied this warning code." },
  ] });
  await open(page);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  const notes = page.getByRole("note", { name: "行情来源提示" });
  await expect(notes.getByText(/最新复权日线不可用/)).toBeVisible();
  await expect(notes.getByText(/请核对来源时间/)).toBeVisible();
  await expect(page.getByRole("note", { name: "SMC 使用限制" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "SMC", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(api.chartReads[0]).toMatchObject({ interval: "1d" });
  expect(api.writes).toEqual([]);
});

test("weekly chart handoff retains mapped limitations and source caveats in the reviewed draft", async ({ page }) => {
  const daily = scene();
  const bars = daily.bars.map((bar, index) => ({ ...bar, timestamp: new Date(Date.UTC(2021, 0, 4, 21) + index * 7 * 86400000).toISOString() }));
  const weekly = {
    ...daily, bars_interval: "1w", bars, as_of: bars.at(-1)!.timestamp,
    timeframes: [{ ...daily.timeframes[0], interval: "1w", smart_money: {
      ...daily.timeframes[0].smart_money, atr_200_ready: true,
      limitations: ["SMC_CALENDAR_WEEK_BOUNDARIES_MAY_BE_PARTIAL", "SMC_FVG_NONPOSITIVE_OPEN_UNAVAILABLE"],
      structure_events: [{ scope: "swing", event: "bos", direction: "bullish", occurred_at: bars[210].timestamp, price: "100" }],
      liquidity_levels: [], order_blocks: [],
    } }],
  };
  const api = await mock(page, false, { data: weekly, warnings: [
    { code: "TECHNICAL_DATA_NOT_FRESH", message: "Provider supplied this warning code." },
    { code: "SOURCE_COVERAGE_LIMIT", message: "Only part of the requested history is available." },
  ] });
  await open(page);
  await page.getByRole("combobox", { name: /图表周期/ }).selectOption("1w");
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect(page.getByRole("img", { name: /交互价格图/ })).toBeVisible();
  await page.getByRole("combobox", { name: /检查图表结构/ }).selectOption("event-0");
  await page.getByRole("button", { name: "带入研究草稿" }).click();
  await page.getByLabel("我的解读").fill(NOTE);
  await page.getByRole("button", { name: "前往研究档案" }).click();
  await expect(page.getByRole("heading", { name: "核对图表解读" })).toBeVisible();
  await expect(page.locator("pre").filter({ hasText: "Chart Caveats:" })).toContainText("仍为暂定");
  await expect(page.locator("pre").filter({ hasText: "Chart Caveats:" })).toContainText("Only part of the requested history is available.");
  expect(api.writes).toEqual([]);
  await page.getByRole("button", { name: "将解读带入草稿" }).click();
  const editor = page.getByRole("region", { name: "新建研究判断", exact: true });
  await expect(editor.getByLabel("提议状态")).toHaveValue("draft");
  await expect(editor.getByRole("textbox", { name: /判断内容/ })).toHaveValue(NOTE);
  const rationale = await editor.getByRole("textbox", { name: /判断依据/ }).inputValue();
  for (const expected of ["Source interval: 1w", "Status at snapshot: confirmed", bars[210].timestamp,
    "涉及未结束周的结构仍为暂定", "无法计算这些 K 线的百分比公允价值缺口",
    "请核对来源时间", "Only part of the requested history is available.",
    "SMC_CALENDAR_WEEK_BOUNDARIES_MAY_BE_PARTIAL", "TECHNICAL_DATA_NOT_FRESH"]) expect(rationale).toContain(expected);
  expect(new URL(page.url()).searchParams.has("chart_context")).toBe(false);
  expect(api.writes).toEqual([]);
});

test("date-label futures disable historical cutoff while retaining explicitly reviewed snapshot context", async ({ page }) => {
  const instrument = "future:US:SI=F";
  const limitation = "SMC_FUTURES_DATE_LABEL_CONFIRMATION_TIME_UNKNOWN";
  const sourceWarning = "FUTURES_DAILY_DATE_ONLY_COMPLETION_UNKNOWN";
  const original = scene();
  const bars = original.bars.map((bar) => ({ ...bar, timestamp: `${bar.timestamp.slice(0, 10)}T00:00:00-04:00` }));
  const label = bars.at(-1)!.timestamp;
  const native = {
    ...original, instrument_id: instrument,
    price_basis: "unadjusted_front_month_continuous_futures_close", bars,
    as_of: new Date(Date.parse(label) + 86400000).toISOString(),
    timeframes: [{ ...original.timeframes[0], smart_money: {
      ...original.timeframes[0].smart_money, limitations: [limitation],
      structure_events: [{ scope: "internal", event: "bos", direction: "bullish", occurred_at: label,
        broken_swing_at: bars.at(-6)!.timestamp, price: "100" }],
      swings: [], liquidity_levels: [], order_blocks: [], fair_value_gaps: [], value_zones: [],
    } }],
  };
  const api = await mock(page, false, { data: native, instrument, warnings: [
    { code: sourceWarning, message: "Provider supplied this warning code." },
  ] });
  await open(page, instrument);
  expect(api.chartReads).toHaveLength(0);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect(page.getByRole("img", { name: /交互价格图/ })).toBeVisible();
  await page.getByRole("button", { name: "回看", exact: true }).click();
  await expect(page.getByLabel("历史截止时间 (UTC)")).toBeDisabled();
  await expect(page.getByLabel("历史截止时间 (UTC)")).toHaveValue("");
  await expect(page.getByRole("note", { name: "SMC 使用限制" })).toContainText("可用时间未经核实");
  await expect(page.getByText("260 根 K 线", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: /检查图表结构/ }).selectOption("event-0");
  await expect(page.getByText(`发生日期标签 ${label} · 确认日期标签 ${label}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "带入研究草稿" }).click();
  await page.getByLabel("我的解读").fill(NOTE);
  await page.getByRole("button", { name: "前往研究档案" }).click();
  await expect(page.getByRole("heading", { name: "核对图表解读" })).toBeVisible();
  const staged = await page.evaluate(() => {
    const id = new URL(window.location.href).searchParams.get("chart_context");
    return JSON.parse(sessionStorage.getItem(`tp:chart-research:${id}`)!);
  });
  expect(staged).toMatchObject({ instrument_id: instrument, cutoff: null,
    structure: { occurred_at: label, confirmed_at: label } });
  expect(staged.disclosures.map((entry: { code: string }) => entry.code)).toEqual(expect.arrayContaining([limitation, sourceWarning]));
  const provenance = page.locator("pre").filter({ hasText: "Chart Caveats:" });
  await expect(provenance).toContainText("Cutoff: snapshot");
  await expect(provenance).toContainText(`Confirmation label: ${label}`);
  await expect(provenance).toContainText("do not establish observation or confirmation availability times");
  expect(api.writes).toEqual([]);
  await page.getByRole("button", { name: "将解读带入草稿" }).click();
  const editor = page.getByRole("region", { name: "新建研究判断", exact: true });
  await expect(editor.getByLabel("提议状态")).toHaveValue("draft");
  await expect(editor.getByRole("textbox", { name: /判断内容/ })).toHaveValue(NOTE);
  const rationale = await editor.getByRole("textbox", { name: /判断依据/ }).inputValue();
  for (const value of [instrument, "Cutoff: snapshot", `Confirmation label: ${label}`, limitation, sourceWarning]) expect(rationale).toContain(value);
  expect(api.chartReads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});
test("an exact chart handoff keeps the account out of the URL and never selects another account's fill", async ({ page }) => {
  const api = await mock(page);
  await page.route("**/api/console/account-aliases", route => route.fulfill({ json: {
    aliases: { "demo-account-private": "模拟主账户", "other-synthetic": "模拟对照账户" },
  } }));
  const trade = { instrument_id: INSTRUMENT, kind: "trade", ref: "synthetic-private-transaction",
    provider: "schwab", account_ref: "demo-account-private", at: scene().bars[152].timestamp,
    title: "模拟成交", status: "buy", quantity: "2", price: "123", currency: "USD" };
  await page.route("**/api/console/api/workspace/read", route => {
    const scope = route.request().postDataJSON();
    const rows = scope.chart_through ? [{ ...trade, account_ref: "other-synthetic" }, trade] : [trade];
    return route.fulfill({ json: { data: {
      as_of: scene().as_of, instrument_id: INSTRUMENT, holdings: [], unavailable: [],
      groups: { trade: { items: rows, offset: 0, next: null } },
    } } });
  });
  await page.goto("/instrument?instrument_id=" + encodeURIComponent(INSTRUMENT));
  const link = page.getByRole("link", { name: "在图表中查看" });
  await expect(link).toHaveAttribute("href", /event=[a-f0-9]{64}$/);
  await link.click();
  await expect(page.getByRole("textbox", { name: /标的代码/ })).toHaveValue(INSTRUMENT);
  expect(page.url()).not.toContain("private");
  expect(api.chartReads).toHaveLength(0);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await page.getByText("读取成交、笔记与判断", { exact: true }).click();
  const match = page.getByText("本次跳转来源", { exact: true });
  await expect(match).toHaveCount(1);
  await expect(match.locator("..")).toContainText("模拟主账户");
  await expect(match.locator("..")).not.toContainText("模拟对照账户");
  await match.locator("..").getByRole("button", { name: /^定位/ }).click();
  await expect(page.getByText(/已定位 .*买入/)).toBeVisible();
  expect(api.writes).toEqual([]);
});

test("cursor and bar table retain source precision and never leak later prices after cutoff", async ({ page }) => {
  const data = scene();
  const tail = data.bars[259];
  tail.close = "128.667800000000000123";
  data.bars[258].volume = "";
  const api = await mock(page, false, { data, warnings: [] });
  await open(page);
  await page.getByRole("textbox", { name: /标的代码/ }).press("Enter");
  const tape = page.getByRole("group", { name: "逐根查看行情" });
  const prev = tape.getByRole("button", { name: "前一根" });
  await expect(tape).toContainText(tail.close);
  await expect(prev).toBeEnabled();
  await prev.click();
  await expect(tape).toContainText(data.bars[258].close);
  await expect(tape).toContainText("量—");
  await prev.press("Home");
  await expect(tape).toContainText(data.bars[0].close);
  await prev.press("ArrowRight");
  await expect(tape).toContainText(data.bars[1].close);
  await prev.press("End");
  await expect(tape).toContainText(tail.close);
  await page.getByText("查看 K 线明细", { exact: true }).click();
  const table = page.getByRole("table", { name: "当前区间 K 线明细" });
  await expect(table.getByRole("row").nth(1)).toContainText(tail.close);
  await page.getByRole("button", { name: "更早", exact: true }).click();
  await expect(table.getByRole("row").nth(1)).toContainText(data.bars[249].close);
  await page.getByRole("button", { name: "回看", exact: true }).click();
  const cutoff = page.getByLabel("历史截止时间 (UTC)");
  await cutoff.fill(data.bars[22].timestamp.slice(0,16));
  await expect(tape).toContainText(data.bars[22].close);
  await page.getByText("查看 K 线明细", { exact: true }).click();
  await expect(table.getByRole("row").nth(1)).toContainText(data.bars[22].close);
  await expect(table).not.toContainText(tail.close);
  await cutoff.fill("2024-12-01T09:00");
  await expect(tape).toHaveCount(0);
  await expect(table).toHaveCount(0);
  await page.getByRole("button", { name: "查看完整区间" }).click();
  await expect(tape).toContainText(tail.close);
  expect(api.chartReads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});

test("declining to discard an interpretation keeps the selected chart, period and note", async ({ page }) => {
  const api = await mock(page);
  await open(page);
  await page.getByRole("button", { name: "读取行情" }).click();
  await page.getByLabel("检查图表结构").selectOption("event-0");
  await page.getByRole("button", { name: "带入研究草稿" }).click();
  const draft = page.getByLabel("我的解读");
  await draft.fill(NOTE);
  const period = page.getByLabel("图表周期");
  page.once("dialog", dialog => dialog.dismiss());
  await period.selectOption("1w");
  await expect(period).toHaveValue("1d");
  await expect(draft).toHaveValue(NOTE);
  await page.getByRole("button", { name: "回看", exact: true }).click();
  page.once("dialog", dialog => dialog.dismiss());
  const cutoff = page.getByLabel("历史截止时间 (UTC)");
  await cutoff.fill(scene().bars[10].timestamp.slice(0,16));
  await expect(cutoff).toHaveValue("");
  await expect(draft).toHaveValue(NOTE);
  expect(api.chartReads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});

test("phone tools fit the chart and track the hovered bar without requesting another snapshot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mock(page);
  await open(page);
  await page.getByRole("button", { name: "读取行情" }).click();
  const tape = page.getByRole("group", { name: "逐根查看行情" });
  await expect(tape.getByRole("button", { name: "前一根" })).toBeEnabled();
  const chart = page.getByRole("img", { name: /交互价格图/ });
  await chart.hover({ position: { x: 108, y: 80 } });
  await expect(tape).not.toContainText("260 / 260");
  await page.getByRole("button", { name: "画线", exact: true }).click();
  await expect(tape).toContainText("260 / 260");
  await page.getByLabel("画线工具").selectOption("simpleAnnotation");
  await page.getByLabel("标注文字").fill("Synthetic");
  await page.getByRole("button", { name: "图形与指标" }).click();
  await expect(page.getByLabel("标注文字")).toBeHidden();
  await page.getByRole("button", { name: "画线", exact: true }).click();
  await expect(page.getByLabel("标注文字")).toHaveValue("Synthetic");
  await page.getByText("查看 K 线明细", { exact: true }).click();
  const grid = page.getByRole("region", { name: "原始行情数据，可横向滚动" });
  await expect(grid).toBeVisible();
  expect(await grid.evaluate(node => node.scrollWidth > node.clientWidth)).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
  expect(api.chartReads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});
