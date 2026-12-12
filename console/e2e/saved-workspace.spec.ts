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
