import { expect, test, type Page } from "@playwright/test";

const at = "2026-10-23T00:00:00Z";
const account = { snapshot_id: "snapshot_opportunities_synthetic", account_ref: "synthetic-opportunities", provider: "schwab", environment: "real", currency: "USD", account_as_of: at, fetched_at: at, cash: "1500", net_assets: "10000", warning_codes: [] };
const manual = { ...account, snapshot_id: "snapshot_opportunities_manual", environment: "manual", net_assets: null };
const instruments = [
  { instrument_id: "equity:US:ALT1", symbol: "ALT1", name: "Synthetic One", market: "US", currency: "USD", asset_type: "equity" },
  { instrument_id: "etf:US:ALT2", symbol: "ALT2", name: "Synthetic Two", market: "US", currency: "USD", asset_type: "etf" },
];
type Candidate = { instrument_id: string; price: string };
type Body = { snapshot_id: string; provider: string; environment: string; account_ref: string; allocation: string; candidates: Candidate[] };
function preview(body: Body) {
  return { account: body.environment === "manual" ? manual : account, inputs: { allocation: body.allocation, candidates: body.candidates }, status: "CALCULATED", revalued_nav: "10400", basis: "INDEPENDENT_ALTERNATIVES_COMMON_PRICE_VECTOR_NAV", execution_effect: false,
    warning_codes: ["INDEPENDENT_ALTERNATIVES_NOT_SIMULTANEOUS_BUYS", "COMMON_CANDIDATE_PRICE_VECTOR"],
    baseline_assets: body.candidates.map(item => ({ instrument_id: item.instrument_id, basis: "USER_ASSUMED_PRICE", quantity: "10", saved_market_value: "1000", market_value: "1200", weight_percent: "11.538462" })),
    cash_alternative: { allocated: "0", unspent_allocation: body.allocation, residual_cash: "1500", status: "CALCULATED" },
    alternatives: body.candidates.map((item, i) => ({ ...instruments[i], assumed_price: item.price, status: "CALCULATED", funding_status: "WITHIN_BOOK_CASH", quantity_added: i ? "20" : "10", theoretical_quantity: null, allocated: "1200", unspent_allocation: "50", residual_cash: "300", before: { quantity: "10", market_value: "1200", weight_percent: "11.538462" }, after: { quantity: "20", market_value: "2400", weight_percent: "23.076923" }, warning_codes: [] })),
  };
}
async function setup(page: Page, onPreview: (body: Body) => Promise<{ status?: number; data?: unknown }>) {
  const requests: { path: string; method: string }[] = [];
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    requests.push({ path, method: route.request().method() });
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-opportunities-session-token" } });
    if (path === "/api/portfolio/budget/context") {
      const params = new URL(route.request().url()).searchParams;
      expect(params.get("include_holdings")).toBe("true");
      const through = params.get("through");
      return route.fulfill({ json: { data: {
        accounts: through
          ? [{ ...account, snapshot_id: "snapshot_opportunities_historical", account_as_of: `${through}T00:00:00Z`, held_instruments: [] }]
          : [{ ...account, held_instruments: [instruments[0]] }, { ...manual, held_instruments: [] }],
        execution_effect: false,
        ...(through ? { through } : {}),
      } } });
    }
    if (path === "/api/portfolio/budget/instruments") return route.fulfill({ json: { data: { items: instruments, basis: "LOCAL_INSTRUMENT_MASTER_ONLY" } } });
    if (path === "/api/portfolio/opportunities/preview") {
      const reply = await onPreview(route.request().postDataJSON());
      return route.fulfill({ status: reply.status ?? 200, json: reply.status ? { detail: "Synthetic unavailable" } : { data: reply.data } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#opportunities");
  await expect(page.getByRole("heading", { name: "资金去向比较", exact: true })).toBeVisible();
  expect(requests.some(item => item.path === "/api/portfolio" || item.path.startsWith("/api/portfolio/budget/") || item.path.startsWith("/api/portfolio/opportunities/"))).toBe(false);
  await page.getByRole("button", { name: "读取比较账户", exact: true }).click();
  await page.getByRole("combobox", { name: "比较账户快照", exact: true }).selectOption(account.snapshot_id);
  return requests;
}
async function fill(page: Page, useHolding = false) {
  await page.getByRole("textbox", { name: "同一笔拟分配资金", exact: true }).fill("1250");
  for (const n of [1, 2]) {
    if (n !== 1 || !useHolding) {
      await page.getByRole("textbox", { name: `候选代码或名称 ${n}`, exact: true }).fill(`ALT${n}`);
      await page.getByRole("button", { name: `搜索候选 ${n}`, exact: true }).click();
    }
    await page.getByRole("combobox", { name: `确切候选 ${n}`, exact: true }).selectOption(instruments[n - 1].instrument_id);
    await expect(page.getByRole("textbox", { name: `候选假设价 ${n}`, exact: true })).toHaveValue("");
    await page.getByRole("textbox", { name: `候选假设价 ${n}`, exact: true }).fill(n === 1 ? "120" : "60");
  }
}

test("explicit independent alternatives, retry, manual reasons, tab retention and copy without writes", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("Synthetic clipboard unavailable"); } } }));
  const bodies: Body[] = [];
  const requests = await setup(page, async body => {
    bodies.push(body);
    if (bodies.length === 1 || bodies.length === 3) return { status: 503 };
    return { data: preview(body) };
  });
  await fill(page, true);
  await page.getByText("填写候选 1 的判断依据", { exact: true }).click();
  await page.getByRole("textbox", { name: "我的理由 1", exact: true }).fill("Synthetic investment reason");
  await page.getByRole("textbox", { name: "反证或放弃条件 1", exact: true }).fill("Synthetic invalidation");
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "暂未取得匹配当前输入" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "我的理由 1", exact: true })).toHaveValue("Synthetic investment reason");
  await page.getByRole("tab", { name: "Holdings", exact: true }).click();
  await page.getByRole("tab", { name: "Opportunities", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "同一笔拟分配资金", exact: true })).toHaveValue("1250");
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  const result = page.getByRole("region", { name: "资金去向比较结果", exact: true });
  await expect(result).toContainText("10400 USD");
  await expect(page.getByRole("region", { name: "留现金方案", exact: true })).toContainText("1500 USD");
  await expect(page.getByRole("region", { name: "候选结果 1", exact: true })).toContainText("300 USD");
  await expect(page.getByRole("region", { name: "候选结果 2", exact: true })).toContainText("300 USD");
  await expect(result.getByRole("region", { name: "候选结果 1" })).toContainText("1200 USD → 2400 USD");
  await result.getByText("核对共同基准中的持仓", { exact: true }).click();
  await expect(result.getByRole("row", { name: /equity:US:ALT1/ })).toContainText("1000 → 1200 USD");
  await expect(page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true })).toHaveValue("");
  await page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true }).selectOption("cash");
  await page.getByRole("textbox", { name: "留现金的理由", exact: true }).fill("Keep cash until the filing.");
  await page.getByRole("textbox", { name: "我的理由 1", exact: true }).fill("Synthetic reason revised after comparison");
  await expect(result).toBeVisible();
  await expect(page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true })).toHaveValue("cash");
  const compare = page.getByRole("button", { name: "比较同一笔资金", exact: true });
  await compare.click();
  await expect(page.getByRole("alert").filter({ hasText: "暂未取得匹配当前输入" })).toBeVisible();
  await expect(result.getByRole("region", { name: "留现金方案" })).toContainText("1500 USD");
  await compare.click();
  await expect(compare).toBeEnabled();
  await expect(page.getByRole("alert").filter({ hasText: "暂未取得匹配当前输入" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true })).toHaveValue("cash");
  await expect(page.getByRole("textbox", { name: "留现金的理由", exact: true })).toHaveValue("Keep cash until the filing.");
  const snapshot = page.getByRole("combobox", { name: "比较账户快照", exact: false });
  await page.route("**/api/console/api/portfolio/budget/context?include_holdings=true", route => route.fulfill({
    json: { data: { accounts: [{ ...account, cash: "999", held_instruments: [] }], execution_effect: false } },
  }), { times: 1 });
  await page.getByRole("button", { name: "重新读取比较账户" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "重新读取的账户事实与已选快照不一致" })).toBeVisible();
  await expect(result.getByRole("region", { name: "留现金方案" })).toContainText("1500 USD");
  await expect(page.getByRole("textbox", { name: "候选假设价 1", exact: true })).toHaveValue("120");
  await page.getByRole("textbox", { name: "快照截止日（UTC）", exact: true }).fill("2026-09-01");
  await page.getByRole("button", { name: "重新读取比较账户" }).click();
  await expect(snapshot.locator("option[value=snapshot_opportunities_historical]")).toHaveCount(1);
  await expect(snapshot).toHaveValue(account.snapshot_id);
  await expect(result).toBeVisible();
  await page.getByRole("button", { name: "复制比较摘要", exact: true }).click();
  const summary = page.getByRole("textbox", { name: /^手动复制比较摘要/ });
  await expect(summary).toHaveValue(/当前倾向：留现金/);
  await expect(summary).toHaveValue(/Synthetic reason revised after comparison/);
  await expect(summary).toHaveValue(/留现金的理由：Keep cash until the filing/);
  await expect(summary).toHaveValue(/该持仓市值：1200 → 2400 USD/);
  await expect(summary).toHaveValue(/候选原快照市值 → 共同基准市值：equity:US:ALT1 · 1000 → 1200 USD/);
  expect(await summary.inputValue()).toContain(account.snapshot_id);
  const secondCandidate = page.getByRole("combobox", { name: "确切候选 2", exact: true });
  await page.route("**/api/console/api/portfolio/budget/instruments?*", async route => {
    await route.fulfill({ json: { data: { items: [], basis: "LOCAL_INSTRUMENT_MASTER_ONLY" } } });
  }, { times: 1 });
  await page.getByRole("textbox", { name: "候选代码或名称 2", exact: true }).fill("NO MATCH");
  await page.getByRole("button", { name: "搜索候选 2", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "本地目录没有匹配结果" })).toBeVisible();
  await expect(secondCandidate).toHaveValue(instruments[1].instrument_id);
  await expect(result).toBeVisible();
  await expect(page.getByRole("textbox", { name: "留现金的理由", exact: true })).toHaveValue("Keep cash until the filing.");
  await expect(summary).toHaveValue(/当前倾向：留现金/);
  expect(bodies).toEqual(Array(4).fill(bodies[0]));
  expect(requests.filter(item => item.path === "/api/portfolio/budget/instruments")).toHaveLength(1);
  expect(Object.keys(bodies[1]).sort()).toEqual(["account_ref", "allocation", "candidates", "environment", "provider", "snapshot_id"]);
  expect(requests.filter(item => item.method !== "GET").map(item => item.path)).toEqual(Array(4).fill("/api/portfolio/opportunities/preview"));
  await page.getByRole("textbox", { name: "同一笔拟分配资金", exact: true }).fill("1251");
  await compare.click();
  await page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true }).selectOption("cash");
  await expect(page.getByRole("textbox", { name: "留现金的理由", exact: true })).toHaveValue("");
});

test("distinct candidates validate locally and changed price rejects a late response", async ({ page }) => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const bodies: Body[] = [];
  await setup(page, async body => { bodies.push(body); if (bodies.length === 1) await gate; return { data: preview(body) }; });
  await fill(page);
  await page.getByText("填写候选 2 的判断依据", { exact: true }).click();
  const rationale = page.getByRole("textbox", { name: "我的理由 2", exact: true });
  const price = page.getByRole("textbox", { name: "候选假设价 2", exact: true });
  const candidate = page.getByRole("combobox", { name: "确切候选 2", exact: true });
  await rationale.fill("Original candidate rationale");
  await page.getByRole("textbox", { name: "候选代码或名称 2", exact: true }).fill("ALT");
  await expect(price).toHaveValue("60");
  await page.getByRole("button", { name: "搜索候选 2", exact: true }).click();
  await expect(candidate).toHaveValue(instruments[1].instrument_id);
  await expect(price).toHaveValue("60");
  await expect(rationale).toHaveValue("Original candidate rationale");
  await candidate.selectOption(instruments[0].instrument_id);
  await expect(price).toHaveValue("");
  await expect(rationale).toHaveValue("");
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "确切候选 2", exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(bodies).toHaveLength(0);
  await candidate.selectOption(instruments[1].instrument_id);
  await price.fill("60");
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  await page.getByRole("textbox", { name: "候选假设价 1", exact: true }).fill("121");
  release!();
  await expect(page.getByRole("region", { name: "资金去向比较结果", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect(page.getByRole("region", { name: "资金去向比较结果", exact: true })).toBeVisible();
  expect(bodies[1].candidates[0].price).toBe("121");
});

test("manual draft guards leaving and account switch requires a fresh comparison", async ({ page }) => {
  await setup(page, async body => {
    const result = preview(body);
    if (body.environment !== "manual") return { data: result };
    return { data: { ...result, status: "UNAVAILABLE", revalued_nav: null, baseline_assets: [],
      warning_codes: ["NET_ASSETS_UNAVAILABLE"],
      alternatives: result.alternatives.map(item => ({ ...item, before: null, after: null })),
    } };
  });
  await fill(page, true);
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect(page.getByRole("region", { name: "资金去向比较结果", exact: true })).toBeVisible();
  const preference = page.getByRole("combobox", { name: "我目前的资金去向倾向", exact: true });
  const reason = page.getByRole("textbox", { name: "留现金的理由", exact: true });
  await preference.selectOption("cash");
  await reason.fill("Cash rationale for the first account.");
  page.once("dialog", async dialog => { expect(dialog.message()).toContain("资金去向比较"); await dialog.dismiss(); });
  await page.locator('a[href="/research"]').first().click();
  await expect(page).toHaveURL(/\/portfolio#opportunities$/);
  page.once("dialog", async dialog => { expect(dialog.message()).toContain("切换比较账户"); await dialog.accept(); });
  await page.getByRole("combobox", { name: "比较账户快照", exact: true }).selectOption(manual.snapshot_id);
  await expect(page.getByRole("region", { name: "资金去向比较结果", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "候选假设价 1", exact: true })).toHaveValue("120");
  await page.getByRole("button", { name: "比较同一笔资金", exact: true }).click();
  await expect(page.getByRole("region", { name: "资金去向比较结果", exact: true })).toBeVisible();
  await expect(page.getByText("共同净资产无法核实，持仓集中度留空。", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "留现金方案" })).toContainText("1500 USD");
  await expect(page.getByRole("region", { name: "候选结果 1" })).toContainText("300 USD");
  await expect(preference).toHaveValue("");
  await preference.selectOption("cash");
  await expect(reason).toHaveValue("");
});
