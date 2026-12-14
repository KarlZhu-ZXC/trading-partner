import { expect, test } from "@playwright/test";

const at = "2026-10-01T20:00:00Z";
const identity = { provider: "schwab", account_ref: "sample", environment: "real", snapshot_id: "snapshot_sample" };
const account = { ...identity, account_as_of: at, fetched_at: at,
  base_currency: "USD", positions: [{ instrument_id: "etf:US:ABC", quantity: "1", currency: "USD" }], open_orders: [] };

test("scenario inputs stay local and a different snapshot cannot satisfy the request", async ({ page }) => {
  const reads: Record<string, unknown>[] = [];
  await page.route("**/api/console/**", route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/session")) return route.fulfill({ json: { token: "s".repeat(40) } });
    if (path.endsWith("/portfolio")) return route.fulfill({ json: {
      accounts: { ok: true, data: { accounts: [account] } }, exposure: { ok: false },
    } });
    if (request.method() === "POST") {
      expect(path).toMatch(/portfolio\/diagnostics$/);
      reads.push(request.postDataJSON());
      return route.fulfill({ json: { data: {
        account: reads.length === 1 ? identity : { ...identity, snapshot_id: "changed" },
        as_of: at, fetched_at: at, cash: null, nav: "2000", currency: "USD", execution_effect: false,
        warnings: [], comparison: null, scenario: {
          components_complete: false, gaps: [{ instrument_id: "etf:US:ABC", unknown_pct: "30" }],
          overlaps: [], component_sources: [], change: "-75.0123",
        },
      } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#holdings");
  await page.getByText("持仓重叠、压力情景与资金占用").click();
  await page.getByLabel("市场变化 %").fill("-7.50123");
  await page.getByText("成分资料 · etf:US:ABC").click();
  await page.getByLabel("发行方公开网址").fill("https://issuer.example/list");
  for (const label of ["成分生效时间", "发行方公布时间", "实际观测时间"]) await page.getByLabel(label).fill(at);
  await page.getByLabel("股票标识与权重百分比").fill("equity:US:SYN 70");
  expect(reads).toEqual([]);
  await page.getByText("计算持仓情景").click();
  await expect(page.getByText("-75.0123", { exact: true })).toBeVisible();
  await expect(page.getByText(/缺少成分权重 30%/)).toBeVisible();
  expect(reads[0]).toMatchObject({
    account: identity, market_pct: "-7.50123",
    funds: [{ fund_id: "etf:US:ABC", components: [{ instrument_id: "equity:US:SYN", weight_pct: "70" }] }],
  });
  await page.getByLabel("市场变化 %").fill("-8");
  await expect(page.getByText("-75.0123", { exact: true })).toHaveCount(0);
  await page.getByText("计算持仓情景").click();
  await expect(page.getByText(/无法核对此次试算/)).toBeVisible();
  await expect(page.getByLabel("情景试算结果")).toHaveCount(0);
});

test("a business refusal never replays a POST", async ({ page }) => {
  let posts = 0;
  await page.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session")) return route.fulfill({json:{token:"s".repeat(40)}});
    if (path.endsWith("/portfolio")) return route.fulfill({json:{
      accounts:{ok:true,data:{accounts:[account]}}, exposure:{ok:false},
    }});
    if (path.endsWith("/portfolio/diagnostics")) {
      posts++;
      return route.fulfill({status:403, json:{detail:"Unavailable"}});
    }
    return route.fulfill({json:{}});
  });
  await page.goto("/portfolio#holdings");
  await page.getByText("持仓重叠、压力情景与资金占用").click();
  await page.getByLabel("市场变化 %").fill("2");
  await page.getByText("计算持仓情景").click();
  await expect(page.getByText(/无法核对此次试算/)).toBeVisible();
  expect(posts).toBe(1);
});
