import { expect, test } from "@playwright/test";

test("holdings distinguish unpriced positions, unknown weights and an unavailable exposure read", async ({ page }) => {
  const instrument = "equity:US:SYN";
  const position = { instrument_id: instrument, quantity: "9007199254740993", side: "long",
    market_value: null, market_price: null, average_cost: null, currency: "USD" };
  let unavailable = false;
  await page.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/api/portfolio")) return route.fulfill({ json: {
      accounts: { ok: true, data: { accounts: [{
        snapshot_id: "synthetic-snapshot", account_ref: "synthetic-account",
        base_currency: "USD", positions: [position], open_orders: [],
      }] } },
      exposure: unavailable ? { ok: false, errors: [] } : { ok: true, data: {
        exposures: [{ dimension: "instrument", key: instrument + "/USD", value: null, weight: null }],
        missing_instrument_ids: [instrument], degraded: true,
      } },
    } });
    return route.fulfill({ json: path.endsWith("/api/session") ? { token: "s".repeat(40) } : {} });
  });
  await page.goto("/portfolio#holdings");
  const row = page.getByRole("row").filter({ hasText: instrument });
  await expect(row.getByRole("cell").nth(1)).toHaveText("—");
  await expect(row).toContainText("9,007,199,254,740,993");
  const exposure = page.locator(".portfolio-exposure-grid");
  await expect(exposure).toContainText("权重 —");
  await expect(exposure.locator("dt").filter({ hasText: /^成本$/ }).locator("..").locator("dd")).toHaveText("—");
  unavailable = true;
  await page.reload();
  await expect(page.getByText("组合敞口暂不可用。")).toBeVisible();
  await expect(page.locator(".portfolio-exposure-summary")).toHaveCount(0);
  await expect(row).toContainText(instrument);
});
test("a long account name and multiple holdings remain comparable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const at = "2026-11-26T12:00:00Z";
  const positions = ["ABC", "SYN", "TEST", "BROAD"].map((label, i) => ({
    instrument_id: (i === 0 ? "etf" : "equity") + ":US:" + label, side: "long", quantity: "2",
    average_cost: null, market_value: String(100 * (i + 1)), currency: "USD", market_price_at: at,
  }));
  await page.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/account-aliases")) return route.fulfill({ json: {
      aliases: { ["synthetic-long-identity-".repeat(4)]: "用于长期观察和跨市场比较的模拟账户".repeat(3) },
    } });
    if (path.endsWith("/portfolio")) return route.fulfill({ json: {
      accounts: { ok: true, data: { accounts: [{
        snapshot_id: "syn", account_ref: "synthetic-long-identity-".repeat(4), provider: "schwab",
        base_currency: "USD", net_assets: "2000", account_as_of: at, fetched_at: at, positions, open_orders: [],
      }] } }, exposure: { ok: false },
    } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#holdings");
  const header = page.locator(".portfolio-account-header");
  await expect(header).toContainText("用于长期观察");
  await expect.poll(() => header.evaluate(e => e.getBoundingClientRect().right <= e.parentElement!.getBoundingClientRect().right + 1)).toBe(true);
  const list = page.locator(".holding-summary");
  await expect(list).toHaveCount(4);
  const first = list.first();
  await first.evaluate(e => e.scrollIntoView({ block: "start" }));
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(first).toContainText("20%");
  await expect(list.last()).toBeInViewport({ ratio: 1 });
  await page.getByText("查看持仓集中度", { exact: true }).click();
  await page.getByRole("button", { name: "ETF", exact: true }).click();
  await expect(page.getByRole("button", { name: "ABC", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "SYN", exact: true })).toHaveCount(0);
});
