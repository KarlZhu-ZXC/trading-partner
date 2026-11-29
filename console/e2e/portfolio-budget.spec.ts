import { expect, test, type Page } from "@playwright/test";
const at = "2026-10-23T00:00:00Z";
const account = { snapshot_id: "snapshot_budget_synthetic", account_ref: "synthetic-budget", provider: "schwab", environment: "real", currency: "USD", account_as_of: at, fetched_at: at, cash: "1500", buying_power: "4375", margin_used: "0", cash_basis: "REPORTED_ACCOUNT_CASH", net_assets: "10000", warning_codes: [] };
const manual = { ...account, snapshot_id: "snapshot_budget_manual", environment: "manual" };
const historical = { ...account, snapshot_id: "snapshot_budget_historical", account_as_of: "2026-10-01T00:00:00Z", fetched_at: "2026-10-01T00:00:00Z" };
const instruments = [
  { instrument_id: "equity:US:BUD1", symbol: "BUD1", name: "Synthetic One", market: "US", currency: "USD", asset_type: "equity" },
  { instrument_id: "etf:US:BUD2", symbol: "BUD2", name: "Synthetic Two", market: "US", currency: "USD", asset_type: "etf" },
];
type Input = { instrument_id: string; price: string; quantity: string };
type Body = { snapshot_id: string; provider: string; environment: string; account_ref: string; items: Input[]; policy_at_snapshot?: boolean };
function preview(body: Body) {
  return { account: body.environment === "manual" ? manual : body.snapshot_id === historical.snapshot_id ? historical : account, inputs: body.items, status: "CALCULATED", funding_status: "EXCEEDS_BOOK_CASH", revalued_nav: "10400", total_allocated: "2400", residual_cash: "-900", execution_effect: false,
    observed_open_buy_instruments: [body.items[0].instrument_id],
    observed_open_buy_count: 2,
    account_open_buy_summary: { observed_count: 3, priced_count: 2, priced_limit_notional: "597.50" },
    observed_open_buy_orders: [{ snapshot_id: body.snapshot_id, provider_order_id: "synthetic-working", instrument_id: body.items[0].instrument_id,
      status: "partial", quantity: "7", filled_quantity: "2", remaining_quantity: "5", limit_price: "99.50", remaining_limit_notional: "497.50", price_currency: "USD", submitted_at: null },
      { snapshot_id: body.snapshot_id, provider_order_id: "synthetic-old", instrument_id: body.items[0].instrument_id,
        status: "pending", quantity: "4", filled_quantity: null, remaining_quantity: null, limit_price: null, price_currency: "USD", submitted_at: null }],
    warning_codes: ["COMBINED_BUYS_EXCEED_BOOK_CASH", "BOOK_CASH_NOT_EXECUTABLE_BUYING_POWER"],
    assets: body.items.map(item => ({ instrument_id: item.instrument_id, selected: true, assumed_price: item.price, allocated: "1200", quantity_added: item.quantity, trade_unit_basis: "US_STANDARD_WHOLE_SHARE_SIMULATION", before: { quantity: "10", market_value: "1200", weight_percent: "11.538462" }, after: { quantity: "20", market_value: "2400", weight_percent: "23.076923" } })),
  };
}
async function setup(page: Page, onPreview: (body: Body) => Promise<{ status?: number; data?: unknown }>, selectedAccount = account) {
  const paths: string[] = [];
  await page.route("**/api/console/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/console", "");
    paths.push(path);
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-budget-console-session-token" } });
    if (path === "/api/portfolio/budget/context") {
      const through = url.searchParams.get("through");
      return route.fulfill({ json: { data: through
        ? { accounts: [historical, manual], through, execution_effect: false }
        : { accounts: [selectedAccount, manual], execution_effect: false } } });
    }
    if (path === "/api/portfolio/budget/instruments") return route.fulfill({ json: { data: { items: instruments, basis: "LOCAL_INSTRUMENT_MASTER_ONLY" } } });
    if (path === "/api/portfolio/budget/preview") {
      const reply = await onPreview(route.request().postDataJSON());
      return route.fulfill({ status: reply.status ?? 200, json: reply.status ? { detail: "Synthetic unavailable" } : { data: reply.data } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#budget");
  await expect(page.getByRole("heading", { name: "组合资金预算", exact: true })).toBeVisible();
  expect(paths.some(path => path === "/api/portfolio" || path.startsWith("/api/portfolio/budget/"))).toBe(false);
  await page.getByRole("button", { name: "读取预算账户", exact: true }).click();
  await page.getByRole("combobox", { name: "预算账户快照", exact: true }).selectOption(selectedAccount.snapshot_id);
  return paths;
}
async function fillRow(page: Page, n: number) {
  await page.getByRole("textbox", { name: `本地代码或名称 ${n}`, exact: true }).fill(`BUD${n}`);
  await page.getByRole("button", { name: `搜索本地标的 ${n}`, exact: true }).click();
  await page.getByRole("combobox", { name: `确切标的 ${n}`, exact: true }).selectOption(instruments[n - 1].instrument_id);
  await page.getByRole("textbox", { name: `假设价 ${n}`, exact: true }).fill(n === 1 ? "120" : "60");
  await page.getByRole("textbox", { name: `拟买股数 ${n}`, exact: true }).fill(n === 1 ? "10" : "20");
}
test("explicit local setup, combined funding error, retry and tab draft retention", async ({ page }) => {
  const bodies: Body[] = [];
  const paths = await setup(page, async body => { bodies.push(body); return bodies.length === 1 ? { status: 503 } : { data: preview(body) }; });
  await fillRow(page, 1);
  await page.getByRole("button", { name: "增加一笔拟买入", exact: true }).click();
  await fillRow(page, 2);
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "暂未取得有效预算结果" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "拟买股数 2", exact: true })).toHaveValue("20");
  await page.getByRole("tab", { name: "Holdings", exact: true }).click();
  await page.getByRole("tab", { name: "Budget", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "假设价 1", exact: true })).toHaveValue("120");
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("heading", { name: "合计超出账面现金", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toContainText("-900 USD");
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toContainText("已有同向未完成买单：equity:US:BUD1");
  const reads = paths.length;
  await page.getByText("核对资金与已有买单", { exact: true }).click();
  await expect(page.getByText("4375 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("0 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("597.50 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("1 笔金额未知", { exact: true })).toBeVisible();
  const working = page.getByRole("region", { name: "同向未完成买单", exact: true });
  await expect(working).toContainText("7 / 2 / 5");
  await expect(working).toContainText("4 / 未知 / 未知");
  await expect(working).toContainText("99.50 USD");
  await expect(working).toContainText("497.50 USD");
  await expect(working).toContainText("未知");
  expect(paths).toHaveLength(reads);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[1]).toMatchObject({ snapshot_id: account.snapshot_id, provider: "schwab", environment: "real", account_ref: account.account_ref });
  expect(paths.some(path => path.includes("invoke") || path.includes("sync"))).toBe(false);
  const snapshot = page.getByRole("combobox", { name: "预算账户快照", exact: true });
  await page.getByLabel("单账户快照截止日（UTC）").fill("2026-10-01");
  await page.getByRole("button", { name: "重新读取预算账户", exact: true }).click();
  await expect(snapshot.locator(`option[value=${historical.snapshot_id}]`)).toHaveCount(1);
  await expect(snapshot).toHaveValue(account.snapshot_id);
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toBeVisible();
  await snapshot.selectOption(historical.snapshot_id);
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "拟买股数 2", exact: true })).toHaveValue("20");
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toBeVisible();
  expect(bodies.at(-1)).toMatchObject({ snapshot_id: historical.snapshot_id, items: bodies[0].items });
});
test("budget shows reported funds by native currency and preserves missing values", async ({ page }) => {
  const saved = { ...account, provider: "moomoo", funds_details: { cash_on_hold: "15.25", native_cash: [
    { currency: "HKD", cash: "33.50", withdrawable_cash: null, cash_buying_power: "20" },
    { currency: "USD", cash: "1500", withdrawable_cash: "0", cash_buying_power: null },
  ] } };
  const paths = await setup(page, async body => ({ data: { ...preview(body), account: saved } }), saved);
  const reads = paths.length;
  await page.getByText("核对快照资金", { exact: true }).click();
  await expect(page.getByText("15.25 USD", { exact: true })).toBeVisible();
  const rows = page.getByRole("region", { name: "原币资金" }).getByRole("row");
  await expect(rows.filter({ hasText: "HKD" }).getByRole("cell")).toHaveText(["33.50", "未知", "20"]);
  await expect(rows.filter({ hasText: "USD" }).getByRole("cell")).toHaveText(["1500", "0", "未知"]);
  expect(paths).toHaveLength(reads);
  expect(paths).not.toContain("/api/portfolio/budget/preview");
});
test("reference currency requires an explicit read and keeps the original budget visible", async ({ page }) => {
  await setup(page, async body => ({ data: preview(body) }));
  let reads = 0;
  await page.route("**/api/console/api/portfolio/budget/reference-currency/CNY", route => {
    reads++;
    const budget = preview(route.request().postDataJSON());
    return route.fulfill({ json: { data: { ...budget, currency: "CNY", rate_date: "2026-10-23", observed_at: at,
      usd_per_eur: "1.25", cny_per_eur: "8", amounts: { total_allocated: "15360.00", residual_cash: "-5760.00", revalued_nav: "66560.00" }
    } } });
  });
  await fillRow(page, 1);
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await page.locator("summary").filter({ hasText: "按参考汇率查看预算" }).click();
  expect(reads).toBe(0);
  await page.getByRole("button", { name: "读取 ECB 汇率并折算" }).click();
  await expect(page.getByText("-5760.00 CNY", { exact: true })).toBeVisible();
  await expect(page.getByText("-900 USD", { exact: true })).toBeVisible();
  expect(reads).toBe(1);
});

test("invalid duplicate prices stay local and changing inputs discards a late result", async ({ page }) => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const bodies: Body[] = [];
  await setup(page, async body => { bodies.push(body); if (bodies.length === 1) await gate; return { data: preview(body) }; });
  await fillRow(page, 1);
  await page.getByRole("button", { name: "增加一笔拟买入", exact: true }).click();
  await fillRow(page, 2);
  const price = page.getByRole("textbox", { name: "假设价 2", exact: true });
  const quantity = page.getByRole("textbox", { name: "拟买股数 2", exact: true });
  await page.getByRole("textbox", { name: "本地代码或名称 2", exact: true }).fill("ALT");
  await expect(price).toHaveValue("60");
  await page.getByRole("button", { name: "搜索本地标的 2", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "确切标的 2", exact: true })).toHaveValue(instruments[1].instrument_id);
  await expect(price).toHaveValue("60");
  await expect(quantity).toHaveValue("20");
  await page.getByRole("combobox", { name: "确切标的 2", exact: true }).selectOption(instruments[0].instrument_id);
  await expect(price).toHaveValue("");
  await expect(quantity).toHaveValue("");
  await price.fill("60");
  await quantity.fill("20");
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "假设价 1", exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(bodies).toHaveLength(0);
  await page.getByRole("combobox", { name: "确切标的 2", exact: true }).selectOption(instruments[1].instrument_id);
  await price.fill("60");
  await quantity.fill("20");
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  await page.getByRole("textbox", { name: "拟买股数 1", exact: true }).fill("11");
  release!();
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("heading", { name: "合计超出账面现金", exact: true })).toBeVisible();
  expect(bodies[1].items[0].quantity).toBe("11");
});


test("query-only and newly added rows guard internal navigation without losing inputs", async ({ page }) => {
  await setup(page, async body => ({ data: preview(body) }));
  const query = page.getByRole("textbox", { name: "本地代码或名称 1", exact: true });
  await query.fill("BUD");
  let prompts = 0;
  page.on("dialog", async dialog => {
    prompts += 1;
    await dialog.dismiss();
  });
  await page.locator('a[href="/research"]').first().click();
  await expect(page).toHaveURL(/\/portfolio#budget$/);
  await expect(query).toHaveValue("BUD");
  expect(prompts).toBe(1);
  await query.fill("");
  await page.getByRole("button", { name: "增加一笔拟买入", exact: true }).click();
  await page.locator('a[href="/research"]').first().click();
  await expect(page).toHaveURL(/\/portfolio#budget$/);
  await expect(page.getByRole("textbox", { name: "本地代码或名称 2", exact: true })).toBeVisible();
  expect(prompts).toBe(2);
});

function policyPreview(body: Body) {
  const result = preview(body);
  result.assets.push({ instrument_id: "equity:US:BUD_EXISTING", selected: false, assumed_price: "65", allocated: "0", quantity_added: "0", trade_unit_basis: "NOT_APPLICABLE", before: { quantity: "100", market_value: "6500", weight_percent: "62.500000" }, after: { quantity: "100", market_value: "6500", weight_percent: "62.500000" } });
  const stage = (value: string | null, denominator: string | null, status: string) => ({ value_percent: value, denominator_value: denominator, status });
  return { ...result, policy_comparison: { scope: "SINGLE_ACCOUNT_BUDGET_THRESHOLDS", status: "COMPARED", as_of: at, execution_effect: false,
    policy: { policy_id: "risk_policy_synthetic_budget", version: 7, created_at: "2026-10-22T00:00:00Z", is_system_default: false, confirmed_by: "user" },
    checks: [
      ...result.assets.map(asset => ({ rule_code: "POSITION_CONCENTRATION", instrument_id: asset.instrument_id, direction: "MAX", basis: "GROSS_SECURITY_VALUE", limit_percent: "20", before: stage(asset.selected ? "15.584416" : "84.415584", "7700", asset.selected ? "WITHIN_THRESHOLD" : "BREACH"), after: stage(asset.selected ? "26.966292" : "73.033708", "8900", "BREACH") })),
      { rule_code: "GROSS_SECURITY_EXPOSURE", instrument_id: null, direction: "MAX", basis: "REVALUED_NAV", limit_percent: "90", before: stage("74.038462", "10400", "WITHIN_THRESHOLD"), after: stage("85.576923", "10400", "WITHIN_THRESHOLD") },
      { rule_code: "BOOK_CASH_RATIO", instrument_id: null, direction: "MIN", basis: "REVALUED_NAV", limit_percent: "5", before: stage("14.423077", "10400", "WITHIN_THRESHOLD"), after: stage("-8.653846", "10400", "BREACH") },
    ], warning_codes: ["FULL_PORTFOLIO_RISK_NOT_EVALUATED", "OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON"],
  } };
}

test("saved policy thresholds show a crossing with securities denominators separately from NAV weights", async ({ page }) => {
  const bodies: Body[] = [];
  const paths = await setup(page, async body => { bodies.push(body); const result = policyPreview(body); result.policy_comparison.policy.is_system_default = true; result.policy_comparison.policy.confirmed_by = "system_default"; result.policy_comparison.warning_codes.push("RISK_POLICY_DEFAULT_UNCONFIRMED"); return { data: result }; });
  await fillRow(page, 1); expect(bodies).toHaveLength(0);
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  const policy = page.getByRole("region", { name: "与已保存风险政策对照", exact: true });
  await expect(policy).toContainText("risk_policy_synthetic_budget · v7"); await expect(policy).toContainText("系统默认 · 未确认");
  await expect(policy).toContainText("当前使用系统默认政策，尚未由你确认");
  const row = policy.getByRole("row").filter({ hasText: "equity:US:BUD1" });
  await expect(row).toContainText("单一证券占证券总市值比例（不含现金）"); await expect(row).toContainText("上限 · 20%");
  await expect(row).toContainText("15.584416%"); await expect(row).toContainText("在此项阈值内"); await expect(row).toContainText("26.966292%"); await expect(row).toContainText("超出此项阈值");
  await expect(row).toContainText("7700 USD"); await expect(row).toContainText("8900 USD");
  await expect(page.getByRole("region", { name: "合并买入前后集中度", exact: true })).toContainText("11.538462% → 23.076923%");
  await expect(policy).toContainText("未纳入挂单"); expect(bodies).toHaveLength(1); expect(paths.some(path => /policy|risk|invoke|sync|refresh/.test(path))).toBe(false);
});

test("missing cash retains security checks and absent policy retains known ratios without passing thresholds", async ({ page }) => {
  let calls = 0;
  await setup(page, async body => {
    const result = policyPreview(body); calls++;
    if (calls === 1) {
      result.policy_comparison.status = "PARTIAL";
      const cash = result.policy_comparison.checks.find(row => row.rule_code === "BOOK_CASH_RATIO")!;
      cash.before = { value_percent: null, denominator_value: "10400", status: "NOT_EVALUATED" }; cash.after = { ...cash.before };
      return { data: { ...result, account: { ...result.account, cash: null }, residual_cash: null, funding_status: "UNKNOWN" } };
    }
    expect(body.policy_at_snapshot).toBe(true);
    result.policy_comparison.status = "UNAVAILABLE";
    for (const row of result.policy_comparison.checks) { row.before.status = "NOT_EVALUATED"; row.after.status = "NOT_EVALUATED"; }
    return { data: { ...result, policy_cutoff: result.account.account_as_of, policy_comparison: { ...result.policy_comparison, policy: null, checks: result.policy_comparison.checks.map(row => ({ ...row, limit_percent: null })) } } };
  });
  await fillRow(page, 1); await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  const policy = page.getByRole("region", { name: "与已保存风险政策对照", exact: true });
  await expect(policy).toContainText("部分阈值可对照"); await expect(policy.getByRole("row").filter({ hasText: "账面现金 / 重估净资产" })).toContainText("未评估"); await expect(policy.getByRole("row").filter({ hasText: "equity:US:BUD1" })).toContainText("26.966292%");
  await expect(page.getByRole("heading", { name: "资金满足情况未知", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "使用快照时点的风险政策" }).check();
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(policy).toContainText("截至快照时点未取得有效政策"); await expect(policy).toContainText("阈值对照不可用"); await expect(policy).toContainText("26.966292%"); await expect(policy.getByText("在此项阈值内", { exact: true })).toHaveCount(0); await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toContainText("2400 USD"); expect(calls).toBe(2);
});

test("malformed or missing policy projections do not discard the valid budget", async ({ page }) => {
  let calls = 0;
  await setup(page, async body => { calls++; if (calls > 1) return { data: preview(body) }; const result = policyPreview(body); result.policy_comparison.checks[0].instrument_id = "equity:US:WRONG"; return { data: result }; });
  await fillRow(page, 1); await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  const policy = page.getByRole("region", { name: "与已保存风险政策对照", exact: true });
  await expect(policy).toContainText("政策对照的范围或数据不完整"); await expect(page.getByRole("heading", { name: "合计超出账面现金", exact: true })).toBeVisible(); await expect(page.getByRole("textbox", { name: "拟买股数 1", exact: true })).toHaveValue("10");
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click(); await expect(policy).toContainText("本次结果未提供政策对照"); await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toContainText("10400 USD"); expect(calls).toBe(2);
});

test("editing the scenario invalidates policy and budget together without automatic recalculation", async ({ page }) => {
  const bodies: Body[] = [];
  const paths = await setup(page, async body => { bodies.push(body); return { data: policyPreview(body) }; });
  await fillRow(page, 1); await page.getByRole("button", { name: "测算合并预算", exact: true }).click();
  await expect(page.getByRole("region", { name: "与已保存风险政策对照", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "假设价 1", exact: true }).fill("121");
  await expect(page.getByRole("region", { name: "合并预算结果", exact: true })).toHaveCount(0); await expect(page.getByRole("region", { name: "与已保存风险政策对照", exact: true })).toHaveCount(0); expect(bodies).toHaveLength(1);
  await page.getByRole("button", { name: "测算合并预算", exact: true }).click(); await expect(page.getByRole("region", { name: "与已保存风险政策对照", exact: true })).toBeVisible(); expect(bodies).toHaveLength(2); expect(bodies[1].items[0].price).toBe("121");
  await page.getByRole("combobox", { name: "预算账户快照", exact: true }).selectOption(manual.snapshot_id); await expect(page.getByRole("region", { name: "与已保存风险政策对照", exact: true })).toHaveCount(0); expect(bodies).toHaveLength(2); expect(paths.some(path => /policy|risk|invoke|sync|refresh/.test(path))).toBe(false);
});
