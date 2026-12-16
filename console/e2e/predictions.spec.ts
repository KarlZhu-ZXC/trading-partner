import { expect, test } from "@playwright/test";

test("public event search is explicit and history stays with the selected outcome", async ({ page }) => {
  const reads: Array<Record<string, unknown>> = [];
  const market = {
    question: "Will the event happen?", market_id: "17", closed: true,
    url: "https://polymarket.com/event/sample", outcomes: [["No", "1"], ["Yes", "0"]],
    resolution_at: "2026-07-01T00:00:00Z", volume: "1230",
  };
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session")) return route.fulfill({ json: { token: "synthetic-prediction-session-token" } });
    if (!path.endsWith("/tools/invoke")) return route.fulfill({ json: {} });
    const body = route.request().postDataJSON();
    expect(body.tool_name).toBe("us_get_facts");
    const query = body.arguments.request;
    reads.push(query);
    const history = query.history_market_id ? [["2026-06-30T22:00:00Z", "0.3", 3600], ["2026-06-30T23:00:00Z", "0.5", 3600]] : [];
    return route.fulfill({ json: { result: { ok: true, data: { as_of: "2026-07-10T00:00:00Z", markets: [{ ...market, history }] } } } });
  });
  await page.goto("/predictions");
  const search = page.getByPlaceholder(/Jensen Huang/);
  await search.fill("黄仁勋");
  expect(reads).toHaveLength(0);
  await page.getByRole("button", { name: "查询市场" }).click();
  await expect(page.getByText(market.question)).toBeVisible();
  await expect(page.getByText("100%", {exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"揭示当前信息"})).toBeVisible();
  expect(reads).toEqual([{ operation: "prediction_market", topic: "Jensen Huang", include_closed: true, limit: 20 }]);
  await page.getByRole("button", { name: "查看七日走势" }).click();
  await expect(page.getByRole("img", { name: "否的市场隐含概率走势" })).toBeVisible();
  expect(reads[1]).toMatchObject({ history_market_id: "17", topic: market.url });
  await expect(page.getByText(/最大变动.*20 个百分点/)).toBeVisible();
  await page.getByLabel("逐点回看").press("Home");
  await expect(page.getByText(/最大变动/)).toHaveCount(0);
  await expect(page.getByText("1 小时 · 缺少同刻报价", { exact: true })).toBeVisible();
  await page.locator('input[type="datetime-local"]').fill("2026-06-27T09:00");
  await page.getByRole("button", { name: "回看此前七天" }).click();
  await expect.poll(() => reads[2]?.history_end).toMatch(/Z$/);
  await search.fill("changed");
  await expect(page.getByText(market.question)).toHaveCount(0);
});

test("a contract opens an unsaved probability rule without requiring a stock", async ({ page }) => {
  const writes: string[] = [];
  await page.route("**/api/console/**", route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    const monitor = { monitor_id: "monitor_existing", name: "已有监控", status: "ACTIVE",
      cadence: "ON_DEMAND", version: 1, rules: [] };
    return route.fulfill({ json: { dashboard: { data: { items: [{ monitor, rule_states: [] }] } } } });
  });
  await page.goto("/monitors?prediction=73");
  await expect(page.locator('input[value="polymarket:73"]')).toBeVisible();
  const threshold = page.getByLabel("触发阈值", { exact: false }).first();
  await expect(threshold).toHaveValue("");
  await threshold.fill("65");
  await page.getByLabel("监控指标").selectOption("6");
  await expect(threshold).toHaveValue("");
  await expect(page.locator('input[value="polymarket:73:delta:6"]')).toBeVisible();
  await expect(page.getByPlaceholder("此事实类型通常不需要指定标的")).not.toHaveAttribute("required");
  expect(writes).toEqual([]);
});
