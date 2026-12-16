import { expect, test, type Page } from "@playwright/test";

const at = "2026-10-03T00:00:00Z";
const monitor = { monitor_id: "monitor_synthetic_bound", version: 3, name: "Synthetic Bound Monitor", status: "ACTIVE", primary_instrument_id: "equity:US:REFERENCE", subject_id: "case_synthetic_bound", trade_plan_id: "trade_plan_synthetic_bound", trade_plan_version: 1, cadence: "ON_DEMAND", created_at: at, rules: [] };

function response() {
  return { data: {
    subject_id: monitor.subject_id, plan_id: monitor.trade_plan_id, plan_version: 1,
    monitor: { monitor_id: monitor.monitor_id, version: 3, primary_instrument_id: monitor.primary_instrument_id },
    as_of: at, is_current: false, execution_effect: false,
    current_plan: { plan_id: monitor.trade_plan_id, version: 2, status: "ACTIVE" },
    plan: { plan_id: monitor.trade_plan_id, version: 1, subject_id: monitor.subject_id, thesis_id: "thesis_synthetic", instrument_id: "equity:US:EXECUTION", status: "ACTIVE", created_at: at, confirmed_by: "user", reference_price: "100.123456789123456789", reference_price_at: at, currency: "USD", target_position_percent: "5", max_position_percent: "10", risk_budget_percent: "1", stop_price: null, valid_from: at, valid_until: null, notes: "Synthetic historical Plan notes", conditions: [{ condition_code: "REVIEW", phase: "REVIEW", mode: "MANUAL", description: "Synthetic original review condition", severity: "INFO" }] },
  } };
}

async function setup(page: Page, options: { mismatch?: boolean; failure?: boolean; delay?: boolean } = {}) {
  const reads: string[] = [], writes: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let fail = options.failure;
  await page.route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    if (request.method() !== "GET") { writes.push(path); return route.fulfill({ json: {}, status: 409 }); }
    if (path === "/api/monitors") return route.fulfill({ json: {
      dashboard: { data: { items: [
        { monitor, rule_states: [] },
        { monitor: { ...monitor, monitor_id: "monitor_synthetic_other", name: "Synthetic Other Monitor", trade_plan_id: null, trade_plan_version: null }, rule_states: [] },
      ] } }, runs: { data: { runs: [] } }, events: { data: { events: [] } },
    } });
    if (path.endsWith("/review")) {
      reads.push(url.pathname + url.search);
      if (options.delay) await gate;
      if (fail) { fail = false; return route.fulfill({ status: 409, json: { detail: "Exact version unavailable" } }); }
      const body = response();
      if (options.mismatch) body.data.plan.version = 2;
      return route.fulfill({ json: body });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`/monitors?monitor_id=${monitor.monitor_id}`);
  await expect(page.getByRole("button", { name: "复核计划", exact: true })).toBeVisible();
  return { reads, writes, release };
}

test("explicit Monitor review reads its original Plan and distinguishes current intent", async ({ page }) => {
  const state = await setup(page);
  expect(state.reads).toEqual([]);
  const panel = page.getByRole("region", { name: "计划复核" });
  await panel.getByRole("button", { name: "复核计划", exact: true }).click();
  await expect(panel.getByText("Synthetic historical Plan notes", { exact: true })).toBeVisible();
  await expect(panel).toContainText("当前计划为 trade_plan_synthetic_bound · v2");
  await expect(panel).toContainText("100.123456789123456789 USD");
  await expect(panel).toContainText("equity:US:REFERENCE");
  await expect(panel).toContainText("equity:US:EXECUTION");
  await panel.getByText("待复核 · 复核 · 手动", { exact: true }).click();
  await expect(panel.getByText("Synthetic original review condition", { exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "复核当前研究" })).toHaveAttribute("href", "/research?subject_id=case_synthetic_bound&section=trade-plan");
  const requested = new URL(state.reads[0], "http://synthetic.local");
  expect(Object.fromEntries(requested.searchParams)).toEqual({ version: "1", monitor_id: monitor.monitor_id, monitor_version: "3" });
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(state.writes).toEqual([]);
});

test("missing history permits only an explicit retry and never substitutes the current Plan", async ({ page }) => {
  const state = await setup(page, { failure: true });
  await page.getByRole("button", { name: "复核计划", exact: true }).click();
  const panel = page.getByRole("region", { name: "计划复核" });
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText("Synthetic historical Plan notes")).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "复核当前研究" })).toHaveCount(0);
  expect(state.reads).toHaveLength(1);
  await panel.getByRole("button", { name: "重新加载计划" }).click();
  await expect(panel.getByText("Synthetic historical Plan notes", { exact: true })).toBeVisible();
  expect(state.reads).toHaveLength(2);
  expect(state.writes).toEqual([]);
});

test("a returned different Plan version is refused", async ({ page }) => {
  const state = await setup(page, { mismatch: true });
  await page.getByRole("button", { name: "复核计划", exact: true }).click();
  await expect(page.getByRole("region", { name: "计划复核" }).getByRole("alert")).toBeVisible();
  await expect(page.getByText("Synthetic historical Plan notes", { exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("changing the selected Monitor discards a pending historical read", async ({ page }) => {
  const state = await setup(page, { delay: true });
  await page.getByRole("button", { name: "复核计划", exact: true }).click();
  await expect.poll(() => state.reads.length).toBe(1);
  await page.getByRole("option", { name: /Synthetic Other Monitor/ }).click();
  state.release();
  await expect(page.getByRole("heading", { name: "Synthetic Other Monitor", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "计划复核" })).toHaveCount(0);
  await expect(page.getByText("Synthetic historical Plan notes", { exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("monitor history requests only the selected monitor, including the next page", async ({page}) => {
  const {writes} = await setup(page);
  const paths: string[] = [];
  await page.route("**/api/console/api/monitors/*/history?*", route => {
    const url = new URL(route.request().url());
    paths.push(url.pathname);
    const offset = Number(url.searchParams.get("offset"));
    return route.fulfill({json: {total: 21, events: [{
      event_id: String(offset), monitor_id: monitor.monitor_id, rule_code: "Rule " + offset,
      event_type: "TRIGGERED", created_at: at, severity: "MEDIUM",
    }]}});
  });
  await page.getByRole("tab", {name: "事件", exact:true}).click();
  await expect(page.getByText("Rule 0", {exact:true})).toBeVisible();
  await page.getByRole("button", {name:"后 20 条", exact:true}).click();
  await expect(page.getByText("Rule 20", {exact:true})).toBeVisible();
  expect(paths).toEqual(Array(2).fill("/api/console/api/monitors/" + monitor.monitor_id + "/history"));
  expect(writes).toEqual([]);
});
