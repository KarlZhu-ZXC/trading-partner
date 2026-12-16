import { expect, test } from "@playwright/test";

const ref = "equity:US:EXAMPLE";
const at = "2026-11-02T18:00:00Z";
const trade = { kind: "trade", ref: "trade-id", instrument_id: ref, status: "buy", at,
  account_ref: "example", provider: "schwab", quantity: "2.001", price: null, currency: "USD" };
const group = (items: unknown[]) => ({ items, offset: 0, next: null });

test("global lookup opens a subject-free instrument without placing searches in URLs or storage", async ({ page }) => {
  const reads: unknown[] = [];
  let mismatch = false;
  await page.route("**/api/console/**", route => {
    const req = route.request();
    expect(req.url()).not.toContain(encodeURIComponent("仅本地"));
    if (req.url().endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(6) } });
    if (!req.url().endsWith("/workspace/read")) return route.fulfill({ json: {} });
    const body = req.postDataJSON();
    reads.push(body);
    const base = { as_of: at, unavailable: [], holdings: [], instrument_id: body.instrument_id };
    if (!body.instrument_id) return route.fulfill({ json: { data: { ...base, groups: {
      trade: group([trade]), lesson: group([{ kind: "lesson", ref: "journal_ex", title: "合成经验", status: "EXPIRED", at }]),
    } } } });
    return route.fulfill({ json: { data: {
      ...base, instrument_id: mismatch ? "equity:US:WRONG" : ref,
      holdings: [{ provider: "schwab", account_ref: "example", snapshot_id: "sample", instrument_id: ref,
        average_cost: null, quantity: "2.001", weight_pct: null, currency: "USD", warnings: [],
        complete: false, stale: true, as_of: at, fetched_at: at, observed_orders: 1 }],
      groups: { note: group([{ kind: "note", ref: "note_revision_ex", title: "原始笔记", instrument_id: ref, at, version: 3 }]),
        decision: group([]), subject: group([]), trade: group([trade]) },
    } } });
  });
  await page.goto("/playbook");
  await page.getByRole("button", { name: "全局搜索" }).click();
  const panel = page.locator("#saved-workspace");
  const input = panel.getByLabel("标的、笔记或复盘关键词");
  await expect(input).toBeFocused();
  expect(reads).toEqual([]);
  await input.fill("仅本地");
  await input.press("Enter");
  await expect(panel.getByText("已过期")).toBeVisible();
  await panel.getByText("查看此标的").click();
  await expect(panel.getByText("原始笔记")).toBeVisible();
  await expect(panel.getByText(/快照已超过/)).toBeVisible();
  await expect(panel.getByText(/价格未知/)).toBeVisible();
  await expect(panel.getByRole("link", { name: "打开价格图表" })).toHaveAttribute("href", "/charts?instrument_id=equity%3AUS%3AEXAMPLE");
  expect(await page.evaluate(() => JSON.stringify([location.href, sessionStorage, localStorage]))).not.toContain("仅本地");
  await panel.getByText("返回搜索结果").click();
  mismatch = true;
  await panel.getByText("查看此标的").click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText("原始笔记")).toHaveCount(0);
  await panel.getByText("收起工作区").click();
  await expect(page.getByRole("button", { name: "全局搜索" })).toBeFocused();
  expect(reads).toHaveLength(3);
});

test("a new term hides old private results and a full-width command never runs a search", async ({ page }) => {
  const queries: string[] = [];
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/console/**", async route => {
    if (route.request().url().endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(6) } });
    if (!route.request().url().endsWith("/workspace/read")) return route.fulfill({ json: {} });
    const { query } = route.request().postDataJSON();
    queries.push(query);
    if (query === "延迟") await gate;
    return route.fulfill({ json: { data: { instrument_id: null, as_of: at, holdings: [], unavailable: [],
      groups: { note: group([{ ref: "n1", title: "合成记录 " + query, kind: "note", at }]) } } } });
  });
  // The shell registers its shortcut before Playbook requests its first page.
  const ready = page.waitForResponse("**/api/playbook/versions?*");
  await page.goto("/playbook");
  await ready;
  await page.keyboard.press("Control+k");
  const field = page.getByLabel("标的、笔记或复盘关键词");
  await field.fill("旧关键词"); await field.press("Enter");
  await expect(page.getByText("合成记录 旧关键词")).toBeVisible();
  await field.fill("延迟");
  await expect(page.getByText("合成记录 旧关键词")).toHaveCount(0);
  await field.press("Enter");
  await expect.poll(() => queries.length).toBe(2);
  await field.fill("＞通知");
  resume();
  const system = page.locator("#saved-workspace").getByRole("link", { name: "系统健康" });
  await expect(system).toBeVisible();
  await expect(page.getByText("合成记录 延迟")).toHaveCount(0);
  await field.press("Enter");
  await expect(page).toHaveURL(/\/operations$/);
  expect(queries).toEqual(["旧关键词", "延迟"]);
});

test("a saved plan opens only on demand and rejected versions never replace it", async ({ page }) => {
  const reads: unknown[] = [];
  const item = { ref: "plan-one", subject_id: "subject-one", kind: "plan", instrument_id: ref, version: 3,
    status: "PAUSED", price: "100.00000000000001", currency: "USD", at, source_at: at };
  await page.route("**/api/console/**", route => {
    const url = route.request().url();
    if (url.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(6) } });
    if (url.endsWith("/workspace/read")) return route.fulfill({ json: { data: {
      as_of: at, instrument_id: null, holdings: [], unavailable: [], groups: { plan: group([item]), trade: group([trade]) },
    } } });
    if (!url.endsWith("/workspace/plan/read")) return route.fulfill({ json: {} });
    reads.push(route.request().postDataJSON());
    const mismatched = reads.length === 1;
    return route.fulfill({ json: { data: { plan_id: item.ref, version: mismatched ? 4 : 3, instrument_id: ref, subject_id: item.subject_id,
      thesis_id: "thesis-one", currency: "USD", reference_price: item.price, reference_price_at: at,
      target_position_percent: "10", max_position_percent: "15", risk_budget_percent: "1", stop_price: null,
      valid_from: at, valid_until: null, conditions: [], schema_version: 1, execution_effect: false, confirmed_by: "user",
      created_at: at, status: "PAUSED", notes: mismatched ? "不能显示的新版" : "选中的旧版说明",
    } } });
  });
  await page.goto("/playbook");
  await page.getByRole("button", { name: "全局搜索" }).click();
  const panel = page.locator("#saved-workspace");
  const field = panel.getByLabel("标的、笔记或复盘关键词");
  await field.fill("查询计划"); await field.press("Enter");
  await panel.getByRole("button", { name: "交易计划 1" }).click();
  await expect(panel.getByText("核对这笔成交")).toHaveCount(0);
  expect(reads).toHaveLength(0);
  await panel.getByText("查看交易计划 v3").click();
  await expect(panel.getByRole("alert")).toContainText("无法核对");
  await expect(panel).not.toContainText("不能显示的新版");
  await panel.getByText("重试读取").click();
  await panel.getByText("原始计划笔记").click();
  await expect(panel).toContainText("选中的旧版说明");
  await expect(panel).toContainText("100.00000000000001 USD");
  expect(reads).toHaveLength(2);
  expect(reads[0]).toEqual({ plan_id: item.ref, version: 3, subject_id: item.subject_id, instrument_id: ref, created_at: at, reference_price_at: at });
  expect(reads[1]).toEqual(reads[0]);
  await panel.getByRole("button", { name: "全部来源" }).click();
  await expect(panel.getByText("核对这笔成交")).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify([location.href, sessionStorage, localStorage]))).not.toMatch(/查询计划|选中的旧版说明/);
});
