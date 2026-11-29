import { expect, test, type Page } from "@playwright/test";
const AT = "2026-10-23T00:00:00Z", EARLIER = "2026-10-22T00:00:00.000001Z";
const A = { snapshot_id: "snapshot_combined_synthetic_a", provider: "schwab", environment: "real", account_ref: "synthetic-a", currency: "USD", account_as_of: EARLIER, fetched_at: EARLIER, cash: "100", net_assets: "2000", warning_codes: [] };
const B = { ...A, snapshot_id: "snapshot_combined_synthetic_b", account_ref: "synthetic-b", account_as_of: AT, fetched_at: AT, cash: "1000", buying_power: "2890", margin_used: null };
const C = { ...B, snapshot_id: "snapshot_combined_synthetic_c", account_ref: "synthetic-c" };
const D = { ...B, snapshot_id: "snapshot_combined_synthetic_d", account_ref: "synthetic-d" };
const MANUAL = { ...B, snapshot_id: "snapshot_combined_synthetic_manual", environment: "manual", account_ref: "synthetic-manual" };
const CNY = { ...B, snapshot_id: "snapshot_combined_synthetic_cny", currency: "CNY", account_ref: "synthetic-cny" };
const INSTRUMENT = { instrument_id: "equity:US:SYNMULTI", symbol: "SYNMULTI", name: "Synthetic Multiple Accounts", market: "US", currency: "USD", asset_type: "equity" };
const OTHER_INSTRUMENT = { ...INSTRUMENT, instrument_id: "equity:US:SYNOTHER", symbol: "SYNOTHER", name: "Synthetic Other" };
const RATE = {
  version: "a".repeat(64), document: "C/2026/1",
  source_url: "https://publications.europa.eu/resource/cellar/01234567-0123-0123-0123-0123456789ab.0001.01/DOC_1",
  rate_date: "2026-10-22", published_on: "2026-10-22", observed_at: AT,
  units_per_eur: { EUR: "1", CNY: "8", USD: "1" },
};
type Item = { snapshot_id: string; instrument_id: string; price: string; quantity: string };
type Body = { accounts: { snapshot_id: string; provider: string; environment: string; account_ref: string }[]; items: Item[] };
const stage = (value: string, denominator: string, status = "WITHIN_THRESHOLD") => ({ value_percent: value, denominator_value: denominator, status });
function policy(combined: boolean) { return { scope: combined ? "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS" : "SINGLE_ACCOUNT_BUDGET_THRESHOLDS", status: "COMPARED", as_of: AT, policy: { policy_id: "risk_policy_synthetic_multi", version: 2, created_at: "2026-10-20T00:00:00Z", is_system_default: false, confirmed_by: "user" }, checks: [{ rule_code: "POSITION_CONCENTRATION", instrument_id: INSTRUMENT.instrument_id, direction: "MAX", basis: "GROSS_SECURITY_VALUE", limit_percent: "90", before: stage("100", "2000", "BREACH"), after: stage("100", "2500", "BREACH") }, { rule_code: "GROSS_SECURITY_EXPOSURE", instrument_id: null, direction: "MAX", basis: "REVALUED_NAV", limit_percent: "90", before: stage("50", "4000"), after: stage("62.5", "4000") }, ...(!combined ? [{ rule_code: "BOOK_CASH_RATIO", instrument_id: null, direction: "MIN", basis: "REVALUED_NAV", limit_percent: "5", before: stage("5", "2000"), after: stage("-20", "2000", "BREACH") }] : [])], warning_codes: ["FULL_PORTFOLIO_RISK_NOT_EVALUATED", "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON"], execution_effect: false }; }
function result(body: Body) {
  const accountResults = body.accounts.map(reference => {
    const account = [A, B, C, D].find(item => item.snapshot_id === reference.snapshot_id)!, inputs = body.items.filter(item => item.snapshot_id === reference.snapshot_id), selected = inputs.length > 0;
    return { account, inputs: inputs.map(({ instrument_id, price, quantity }) => ({ instrument_id, price, quantity })), status: "CALCULATED", funding_status: selected && account.snapshot_id === A.snapshot_id ? "EXCEEDS_BOOK_CASH" : "WITHIN_BOOK_CASH", revalued_nav: "2000", total_allocated: selected ? "500" : "0", residual_cash: selected && account.snapshot_id === A.snapshot_id ? "-400" : account.cash, execution_effect: false, warning_codes: [], policy_comparison: policy(false), assets: [{ instrument_id: INSTRUMENT.instrument_id, selected, assumed_price: body.items[0]?.price ?? null, valuation_basis: body.items.length ? "ASSUMED_PRICE" : "SNAPSHOT_VALUE", allocated: selected ? "500" : "0", quantity_added: selected ? body.items[0].quantity : "0", trade_unit_basis: selected ? "US_STANDARD_WHOLE_SHARE_SIMULATION" : "UNCHANGED", before: { quantity: "10", market_value: "1000", weight_percent: "50" }, after: { quantity: selected ? "15" : "10", market_value: selected ? "1500" : "1000", weight_percent: selected ? "75" : "50" } }] };
  });
  const sum = (values: string[]) => String(values.reduce((total, value) => total + Number(value), 0));
  const holding = !body.items.length;
  const combinedBefore = { quantity: String(body.accounts.length * 10), market_value: String(body.accounts.length * 1000), weight_percent: "50" };
  return { basis: holding ? "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS" : "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS", accounts: accountResults, inputs: body.items, currency: "USD", environment: "real", as_of: AT, account_as_of_min: body.accounts.some(account => account.snapshot_id === A.snapshot_id) ? EARLIER : AT, account_as_of_max: AT, fetched_at_min: body.accounts.some(account => account.snapshot_id === A.snapshot_id) ? EARLIER : AT, fetched_at_max: AT, status: "CALCULATED", funding_status: accountResults.some(account => account.funding_status === "EXCEEDS_BOOK_CASH") ? "ACCOUNT_DEFICIT" : "WITHIN_EACH_ACCOUNT_BOOK_CASH", revalued_nav: sum(accountResults.map(account => account.revalued_nav)), total_allocated: sum(accountResults.map(account => account.total_allocated)), original_cash: sum(accountResults.map(account => account.account.cash)), residual_cash: sum(accountResults.map(account => account.residual_cash)), assets: [{ ...accountResults[0].assets[0], selected: !holding, snapshot_ids: body.accounts.map(account => account.snapshot_id), before: combinedBefore, after: holding ? combinedBefore : { quantity: "25", market_value: "2500", weight_percent: "62.5" } }], policy_comparison: policy(true), warning_codes: ["SELECTED_REAL_SAME_CURRENCY_ACCOUNTS_ONLY", "CASH_NOT_TRANSFERRED_BETWEEN_ACCOUNTS", "SELECTED_ASSETS_REVALUED_AT_COMMON_ASSUMED_PRICES", "ACCOUNT_SNAPSHOT_TIMES_DIFFER"], execution_effect: false };
}
async function setup(page: Page, options: { failFirst?: boolean; partial?: boolean; previewGate?: Promise<void>; contextGate?: Promise<void> } = {}) {
  const bodies: Body[] = [], paths: string[] = []; let contexts = 0;
  await page.route("**/api/console/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/console", ""); paths.push(path);
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-combined-budget-console-token" } });
    if (path === "/api/portfolio/budget/context") {
      const through = new URL(request.url()).searchParams.get("through");
      if (through) {
        return route.fulfill({ json: { data: { accounts: [A, CNY], through, execution_effect: false } } });
      }
      contexts++; if (contexts > 1 && options.contextGate) { await options.contextGate; return route.fulfill({ json: { data: { accounts: [{ ...C, snapshot_id: "new_snapshot_synthetic_c" }], execution_effect: false } } }); } return route.fulfill({ json: { data: { accounts: [A, B, C, D, MANUAL, CNY], execution_effect: false } } }); }
    if (path === "/api/portfolio/budget/instruments") return route.fulfill({ json: { data: { items: [INSTRUMENT, OTHER_INSTRUMENT], basis: "LOCAL_INSTRUMENT_MASTER_ONLY" } } });
    if (path === "/api/portfolio/budget/combined-preview") {
      const body = request.postDataJSON() as Body; bodies.push(body); if (bodies.length === 1) { await options.previewGate; if (options.failFirst) return route.fulfill({ status: 409, json: { detail: "Synthetic unavailable" } }); }
      const data = result(body);
      if (options.partial) { data.status = "UNAVAILABLE"; data.accounts[0].status = "UNAVAILABLE"; data.accounts[0].assets = []; return route.fulfill({ json: { data: { ...data, revalued_nav: null, assets: [], policy_comparison: undefined, accounts: data.accounts.map((account, index) => index === 0 ? { ...account, revalued_nav: null, policy_comparison: undefined } : account) } } }); }
      return route.fulfill({ json: { data } });
    }
    if (path === "/api/portfolio/budget/reference-budget/USD") {
      const body = request.postDataJSON() as Body;
      bodies.push(body);
      const usd = result({ accounts: body.accounts.slice(0, 1), items: body.items }).accounts[0];
      const cny = { ...usd, account: CNY, inputs: [], assets: [], funding_status: "WITHIN_BOOK_CASH",
        total_allocated: "0", residual_cash: "1000", policy_comparison: undefined };
      return route.fulfill({ json: { data: {
        basis: "SELECTED_BUDGET_PRIOR_PUBLICATION_DAY_V1", target_currency: "USD", as_of: AT,
        execution_effect: false, reference_revalued_nav: "2250.00", reference_total_allocated: "500.00",
        accounts: [
          { native: usd, fx_status: "SAME_CURRENCY", rate: null,
            reference: { revalued_nav: "2000.00", total_allocated: "500.00", residual_cash: "-400.00" } },
          { native: cny, fx_status: "REFERENCE_RATE", rate: RATE,
            reference: { revalued_nav: "250.00", total_allocated: "0.00", residual_cash: "125.00" } },
        ],
      } } });
    }
    if (path === "/api/portfolio/budget/reference-holdings/USD") {
      const body = request.postDataJSON();
      bodies.push(body);
      return route.fulfill({ json: { data: {
        basis: "SELECTED_HOLDINGS_PRIOR_PUBLICATION_DAY_V1", target_currency: "USD", as_of: AT,
        status: "AVAILABLE", execution_effect: false, reference_nav: "2250", reference_gross_security_value: "1100",
        accounts: [
          { account: A, reference_nav: "2000", native_assets: [{ instrument_id: INSTRUMENT.instrument_id, market_value: "1000" }], status: "SAME_CURRENCY", holdings_status: "AVAILABLE", rate: null, warning_codes: [] },
          { account: CNY, reference_nav: "250", native_assets: [{ instrument_id: INSTRUMENT.instrument_id, market_value: "800" }], status: "REFERENCE_RATE", holdings_status: "AVAILABLE", warning_codes: [], rate: RATE },
        ],
        assets: [{ instrument_id: INSTRUMENT.instrument_id, reference_market_value: "1100",
          nav_weight_percent: "48.888889", security_concentration_percent: "100", snapshot_ids: [A.snapshot_id, CNY.snapshot_id] }],
      } } });
    }
    expect(request.method()).toBe("GET"); return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#budget"); await page.getByText("跨账户合并预算", { exact: true }).click();
  expect(paths.filter(path => path.startsWith("/api/portfolio/budget/"))).toEqual([]);
  await page.getByRole("button", { name: "读取跨账户快照", exact: true }).click();
  await page.getByRole("combobox", { name: "跨账户快照 1", exact: true }).selectOption(A.snapshot_id); await page.getByRole("combobox", { name: "跨账户快照 2", exact: true }).selectOption(B.snapshot_id);
  return { bodies, paths, contexts: () => contexts };
}
async function fill(page: Page) {
  await page.getByRole("button", { name: "增加跨账户买入", exact: true }).click();
  await page.getByRole("combobox", { name: "买入所属账户 1", exact: true }).selectOption(A.snapshot_id);
  await page.getByRole("textbox", { name: "跨账户本地代码或名称 1", exact: true }).fill("SYNMULTI"); await page.getByRole("button", { name: "搜索跨账户标的 1", exact: true }).click();
  await page.getByRole("combobox", { name: "跨账户确切标的 1", exact: true }).selectOption(INSTRUMENT.instrument_id);
  await page.getByRole("textbox", { name: "跨账户假设价 1", exact: true }).fill("100"); await page.getByRole("textbox", { name: "跨账户拟买股数 1", exact: true }).fill("5");
}

test("mixed-currency holdings show native sources and the dated reference-rate receipt", async ({ page }) => {
  const api = await setup(page);
  await page.getByRole("combobox", { name: "跨账户快照 2", exact: true }).selectOption(CNY.snapshot_id);
  await page.getByRole("combobox", { name: "持仓显示口径" }).selectOption("USD");
  expect(api.bodies).toEqual([]);
  await page.getByRole("button", { name: "核对参考币种持仓" }).click();
  const result = page.getByRole("region", { name: "参考币种持仓", exact: true });
  await expect(result.getByRole("region", { name: "合并参考持仓" })).toContainText("1100 USD");
  await expect(result.getByRole("region", { name: "逐账户参考汇率" })).toContainText("2000 CNY");
  await expect(result.getByRole("link", { name: "C/2026/1", exact: true })).toBeVisible();
  expect(api.bodies).toHaveLength(1);
  expect(api.bodies[0]).not.toHaveProperty("items");
});

test("reference-budget uses the assigned native account and preserves its deficit", async ({ page }) => {
  const api = await setup(page);
  await page.locator("section").filter({ has: page.getByRole("heading", { name: "跨账户资金预算", exact: true }) })
    .getByLabel("快照截止日（UTC）", { exact: true }).fill("2026-10-23");
  await page.getByRole("button", { name: "读取跨账户快照", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "跨账户快照 2", exact: true })).toHaveValue(B.snapshot_id);
  await expect(page.locator(`option[value="${D.snapshot_id}"]`).first()).toHaveCount(0);
  await page.getByRole("combobox", { name: "跨账户快照 2", exact: true }).selectOption(CNY.snapshot_id);
  await page.getByRole("combobox", { name: "持仓显示口径" }).selectOption("USD");
  await fill(page);
  await expect(page.getByRole("combobox", { name: "预算显示口径" })).toHaveValue("USD");
  await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click();
  const output = page.getByRole("region", { name: "参考币种预算", exact: true });
  await expect(output.getByRole("status")).toContainText("至少一个账户存在资金缺口");
  await expect(output.getByRole("row").filter({ hasText: A.account_ref })).toContainText("-400 USD");
  await expect(output.getByRole("row").filter({ hasText: CNY.account_ref })).toContainText("1000 CNY");
  await expect(output.getByRole("link", { name: RATE.document, exact: true })).toBeVisible();
  expect(api.bodies).toHaveLength(1);
  expect(api.bodies[0].items[0].snapshot_id).toBe(A.snapshot_id);
});

test("four selected accounts can be reviewed with no buy fields or assumed prices", async ({ page }) => {
  const api = await setup(page);
  for (const [index, account] of [[3, C], [4, D]] as const) {
    await page.getByRole("button", { name: "增加账户", exact: true }).click();
    await page.getByRole("combobox", { name: `跨账户快照 ${index}`, exact: true }).selectOption(account.snapshot_id);
  }
  await expect(page.getByRole("combobox", { name: "买入所属账户 1", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "核对所选账户", exact: true }).click();
  const result = page.getByRole("region", { name: "跨账户预算结果" });
  await expect(result.getByRole("region", { name: "逐账户快照" })).toContainText(D.snapshot_id);
  const holdings = result.getByRole("region", { name: "所选账户合并持仓" });
  await expect(holdings).toContainText("4000 USD");
  await expect(holdings).toContainText("快照市值");
  await expect(result.getByRole("region", { name: "快照政策阈值对照" })).toBeVisible();
  expect(api.bodies).toHaveLength(1);
  expect(api.bodies[0].items).toEqual([]);
  expect(api.bodies[0].accounts.map(account => account.snapshot_id)).toEqual([A, B, C, D].map(account => account.snapshot_id));
});

test("combined surplus never hides one account deficit and hold-only holdings use the same assumed price", async ({ page }) => {
  const api = await setup(page); await fill(page); expect(api.bodies).toHaveLength(0); await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click();
  const output = page.getByRole("region", { name: "跨账户预算结果", exact: true }); await expect(output.getByRole("heading", { name: "至少一个账户存在资金缺口", exact: true })).toBeVisible(); await expect(output).toContainText("600 USD");
  const funding = output.getByRole("region", { name: "逐账户资金预算", exact: true }); await expect(funding.getByRole("row").filter({ hasText: A.account_ref })).toContainText("-400 USD"); await expect(funding.getByRole("row").filter({ hasText: B.account_ref })).toContainText("1000 USD");
  await expect(output).toContainText(EARLIER);
  const thresholds = output.getByRole("region", { name: "政策阈值买入前后对照", exact: true });
  await expect(thresholds.getByRole("rowheader").filter({ hasText: "账面现金" })).toHaveCount(0);
  await page.getByText(`查看账户详情 · ${B.account_ref}`, { exact: true }).click(); const detail = page.getByRole("region", { name: `账户详情 ${B.account_ref}`, exact: true }); await expect(detail).toContainText("本账户未安排买入"); await expect(detail).toContainText("统一假设价重估 · 本账户未买入");
  await detail.getByText("核对资金与已有买单", { exact: true }).click();
  await expect(detail.getByText("2890 USD", { exact: true })).toBeVisible();
  await expect(detail.getByText("已用融资", { exact: true }).locator("..").locator("dd")).toHaveText("未知");
  await expect(detail.getByRole("region", { name: "同向未完成买单" })).toHaveCount(0);
  expect(api.bodies).toHaveLength(1); expect(api.bodies[0].accounts.map(account => account.snapshot_id)).toEqual([A.snapshot_id, B.snapshot_id]); expect(api.bodies[0].items[0]).toMatchObject({ snapshot_id: A.snapshot_id, price: "100", quantity: "5" }); expect(api.paths.some(path => /invoke|sync|refresh/.test(path))).toBe(false);
});
test("failed calculation preserves account assignments and values for explicit retry", async ({ page }) => {
  const api = await setup(page, { failFirst: true }); await fill(page); await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click(); await expect(page.getByRole("alert").filter({ hasText: "暂未取得匹配的跨账户预算" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "买入所属账户 1", exact: true })).toHaveValue(A.snapshot_id); await expect(page.getByRole("textbox", { name: "跨账户拟买股数 1", exact: true })).toHaveValue("5");
  await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click(); await expect(page.getByRole("region", { name: "跨账户预算结果", exact: true })).toBeVisible(); expect(api.bodies).toHaveLength(2); expect(api.bodies[1]).toEqual(api.bodies[0]);
});
test("changing inputs invalidates late combined results and waits for another explicit calculation", async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const api = await setup(page, { previewGate: gate }); await fill(page);
  await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click(); await expect.poll(() => api.bodies.length).toBe(1); await page.getByRole("textbox", { name: "跨账户拟买股数 1", exact: true }).fill("6"); release();
  await expect(page.getByRole("region", { name: "跨账户预算结果", exact: true })).toHaveCount(0); expect(api.bodies).toHaveLength(1); await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click(); await expect(page.getByRole("region", { name: "跨账户预算结果", exact: true })).toBeVisible(); expect(api.bodies[1].items[0].quantity).toBe("6");
  const instrument = page.getByRole("combobox", { name: "跨账户确切标的 1", exact: true });
  await instrument.selectOption(OTHER_INSTRUMENT.instrument_id);
  await expect(page.getByRole("textbox", { name: "跨账户假设价 1", exact: true })).toHaveValue("");
  await expect(page.getByRole("textbox", { name: "跨账户拟买股数 1", exact: true })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "买入所属账户 1", exact: true })).toHaveValue(A.snapshot_id);
  await expect(page.getByRole("region", { name: "跨账户预算结果", exact: true })).toHaveCount(0);
});
test("unavailable valuation keeps reliable cash deficits and the other account detail visible", async ({ page }) => {
  const api = await setup(page, { partial: true }); await fill(page); await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click();
  const output = page.getByRole("region", { name: "跨账户预算结果", exact: true }); await expect(output).toContainText("合并结果不可用"); await expect(output).toContainText("至少一个账户存在资金缺口"); await expect(output).toContainText("-400 USD"); await expect(output.getByRole("region", { name: "所选账户合并持仓", exact: true })).toHaveCount(0);
  await page.getByText(`查看账户详情 · ${B.account_ref}`, { exact: true }).click(); await expect(page.getByRole("region", { name: `账户详情 ${B.account_ref}`, exact: true })).toContainText(INSTRUMENT.instrument_id); expect(api.bodies).toHaveLength(1);
});
test("account selection rejects stale context replies, mixed currencies and navigation that discards drafts", async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const api = await setup(page, { contextGate: gate }); await fill(page);
  await page.getByRole("button", { name: "读取跨账户快照", exact: true }).click(); await expect.poll(api.contexts).toBe(2); await page.getByRole("combobox", { name: "跨账户快照 2", exact: true }).selectOption(C.snapshot_id); release();
  await expect(page.getByRole("combobox", { name: "跨账户快照 2", exact: true })).toHaveValue(C.snapshot_id); await expect(page.getByRole("combobox", { name: "买入所属账户 1", exact: true })).toHaveValue(A.snapshot_id);
  await page.getByRole("combobox", { name: "跨账户快照 2", exact: true }).selectOption(CNY.snapshot_id); await page.getByRole("button", { name: "测算跨账户预算", exact: true }).click(); await expect(page.getByRole("alert").filter({ hasText: "所选账户必须使用同一币种" })).toBeVisible(); expect(api.bodies).toHaveLength(0);
  const research = page.locator('a[href="/research"]').first();
  page.once("dialog", dialog => dialog.dismiss());
  await research.click();
  await expect(page).toHaveURL(/\/portfolio#budget$/);
  await expect(page.getByRole("textbox", { name: "跨账户拟买股数 1", exact: true })).toHaveValue("5");
  await page.getByRole("textbox", { name: "本地代码或名称 1", exact: true }).fill("AAPL");
  const prompts: string[] = [];
  page.on("dialog", async dialog => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.accept();
    else await dialog.dismiss();
  });
  await research.click();
  await expect(page).toHaveURL(/\/research$/);
  expect(prompts).toHaveLength(1);
});
