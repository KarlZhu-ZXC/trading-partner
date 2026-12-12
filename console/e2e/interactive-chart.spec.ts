import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { InteractiveTechnicalScene } from "../app/components/interactive-technical-chart";
import { syntheticTechnicalChartScene } from "../dev/chart-fixtures";

async function mockChart(page: Page, data: InteractiveTechnicalScene) {
  await page.route("**/api/console/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/console/, "").replace(/^\/api/, "");
    if (path === "/session") return route.fulfill({ json: { token: "synthetic-chart-token-00000000000000000000" } });
    if (path === "/capabilities") return route.fulfill({ json: { count: 0, items: [] } });
    if (path === "/agent/status") return route.fulfill({ json: { enabled: false, configured: false, providers: [], models: [], components: {} } });
    if (path === "/tools/invoke" && request.method() === "POST") {
      const payload = request.postDataJSON() as { tool_name?: string };
      expect(payload.tool_name).toBe("technical_get_snapshot");
      return route.fulfill({
        json: {
          tool_name: payload.tool_name,
          result: {
            ok: true,
            warnings: [],
            errors: [],
            data,
          },
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });

  await page.goto("/capabilities");
}

test("interactive technical chart loads indicators, SMC, styles, and drawing controls", async ({ page }) => {
  await mockChart(page, syntheticTechnicalChartScene());
  await expect(page.getByRole("button", { name: "Open Copilot Panel", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Chart", exact: true }).click();

  const chart = page.getByRole("img", { name: /交互价格图/i });
  await expect(chart).toBeVisible();
  await expect(chart.locator("canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "图形与指标" }).click();
  await expect(page.getByRole("button", { name: "EMA", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "SMC", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.getByLabel("图形样式").selectOption("ohlc");
  await page.getByRole("button", { name: "MA", exact: true }).click();
  await expect(page.getByRole("button", { name: "MA", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "画线", exact: true }).click();
  await page.getByLabel("画线工具").selectOption("horizontalStraightLine");
  await page.getByRole("button", { name: "开始绘制", exact: true }).click();
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  await chart.click({ position: { x: box!.width * 0.55, y: box!.height * 0.35 } });
  await expect(page.getByText("1 个图形", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "清空画线", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "清空画线", exact: true }).click();
  await page.getByRole("button", { name: "确认清空 1 个图形" }).click();
  await expect(page.getByText("0 个图形", { exact: true })).toBeVisible();

  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出图片", exact: true }).click();
  const download = await downloaded;
  const png = await readFile(await download.path());
  expect(png.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
});


test("breaker selection becomes available at flip confirmation and keeps its original zone time", async ({ page }) => {
  const scene: InteractiveTechnicalScene = syntheticTechnicalChartScene();
  const smc = scene.timeframes[0].smart_money!;
  const original = smc.order_blocks[0];
  const breaker = { ...original, kind: "breaker_block" as const, direction: "bearish" as const,
    confirmed_at: scene.bars[220].timestamp, status: "active" };
  smc.breaker_blocks = [breaker]; smc.algorithm_version = "tp_smc_v2";
  scene.algorithm_version = "tp_technical_v5";
  await mockChart(page, scene);
  await page.getByRole("button", { name: "Open Chart", exact: true }).click();
  await expect(page.getByRole("img", { name: /交互价格图/i })).toBeVisible();
  await expect(page.getByText(/当后续收盘越过原订单块远端/)).toBeVisible();
  await page.getByRole("button", { name: "回看", exact: true }).click();
  const cutoff = page.getByLabel("历史截止时间 (UTC)");
  await cutoff.fill(scene.bars[219].timestamp.slice(0, 16));
  const inspector = page.getByLabel("检查图表结构");
  await expect(inspector.locator('option[value="zone-1"]')).toHaveCount(0);
  await cutoff.fill(breaker.confirmed_at.slice(0, 16));
  await expect(inspector.locator('option[value="zone-1"]')).toHaveCount(1);
  await inspector.selectOption("zone-1");
  await expect(page.getByText(`swing breaker_block bearish · ${breaker.low} – ${breaker.high}`, { exact: true })).toBeVisible();
  await expect(page.getByText(`发生 ${breaker.created_at} · 确认 ${breaker.confirmed_at}`, { exact: true })).toBeVisible();
});


test("liquidity events reveal first breach and later retest at their own cutoff", async ({ page }) => {
  const scene: InteractiveTechnicalScene = syntheticTechnicalChartScene();
  const smc = scene.timeframes[0].smart_money!;
  const times = [219, 220, 221].map(index => scene.bars[index].timestamp);
  smc.liquidity_levels = [{
    kind: "equal_high", price: "130", tolerance: "0.2", first_swing_at: scene.bars[195].timestamp,
    second_swing_at: scene.bars[205].timestamp, confirmed_at: scene.bars[210].timestamp,
    status: "swept", events: [
      { kind: "wick_reclaim", bar_at: times[0], open_price: "129", extreme_price: "132", close_price: "129" },
      { kind: "close_break", bar_at: times[1], open_price: "130.5", extreme_price: "133", close_price: "132" },
      { kind: "break_retest", bar_at: times[2], open_price: "132", extreme_price: "129", close_price: "132", breakout_at: times[1] },
    ],
  }];
  for (const [position, prices] of [
    ["129", "132", "128", "129"], ["130.5", "133", "130.5", "132"], ["132", "134", "129", "132"],
  ].entries()) {
    Object.assign(scene.bars[219 + position], { open: prices[0], high: prices[1], low: prices[2], close: prices[3] });
  }
  smc.algorithm_version = "tp_smc_v3"; scene.algorithm_version = "tp_technical_v6";
  await mockChart(page, scene);
  await page.getByRole("button", { name: "Open Chart", exact: true }).click();
  await expect(page.getByText(/流动性事件记录首次越界/)).toBeVisible();
  await page.getByRole("button", { name: "回看", exact: true }).click();
  const cutoff = page.getByLabel("历史截止时间 (UTC)");
  const inspector = page.getByLabel("检查图表结构");
  await cutoff.fill(scene.bars[218].timestamp.slice(0, 16));
  await expect(inspector.locator('option[value^="liquidity-event-"]')).toHaveCount(0);
  await cutoff.fill(times[0].slice(0, 16));
  await expect(inspector.locator('option[value^="liquidity-event-"]')).toHaveCount(1);
  await expect(inspector.locator('option[value="liquidity-event-0-2"]')).toHaveCount(0);
  await cutoff.fill(times[2].slice(0, 16));
  await inspector.selectOption("liquidity-event-0-2");
  await expect(page.getByText(`equal_high break_retest · Level 130 ± 0.2 · Open 132 · Extreme 129 · Close 132 · Breakout ${times[1]}`, { exact: true })).toBeVisible();
});
