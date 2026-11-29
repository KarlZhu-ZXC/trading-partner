import { expect, test, type Page } from "@playwright/test";
import { syntheticPriorAction } from "../tests/fixtures/prior-review-actions";
import { syntheticHistoricalPlan } from "../tests/fixtures/historical-trade-plan";
import { RESEARCH_SAMPLE, syntheticResearchWorkspace, syntheticResearchLinks, syntheticResearchChanges } from "../dev/research-workflow-fixtures";

async function mock(page: Page, options: { unavailable?: boolean; changedPlan?: boolean; withReview?: boolean; withHistory?: boolean; overview?: boolean } = {}) {
  const workspace = syntheticResearchWorkspace();
  const current = workspace.subjects[0].state.data.current_trade_plan;
  current.status = "ACTIVE";
  if (options.withHistory) {
    Object.assign(current, syntheticHistoricalPlan(RESEARCH_SAMPLE, { plan_id: current.plan_id }));
    const versions = workspace.subjects[0].state.data.trade_plan_versions;
    versions.push(syntheticHistoricalPlan(RESEARCH_SAMPLE, { plan_id: current.plan_id, version: 1,
      notes: "Saved version-one notes about the original entry." }));
  }
  if (options.withReview) {
    const original = syntheticHistoricalPlan(RESEARCH_SAMPLE);
    Object.assign(current, original, { plan_id: current.plan_id, instrument_id: current.instrument_id,
      thesis_id: workspace.subjects[0].state.data.theses[0].thesis_id, valid_from: "2026-08-01T03:11:27.012345+08:00",
      conditions: original.conditions.map(condition => condition.mode === "MONITORABLE" ? { ...condition, instrument_id: "equity:US:BENCHMARK" } : condition) });
  }
  const writes: Array<Record<string, unknown>> = [];
  await page.route("**/api/console/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({ json: value, status });
    if (path === "/api/investment-process/lessons/read") {
      const data = syntheticPriorAction(RESEARCH_SAMPLE, current.instrument_id);
      data.lessons.push({ ...data.lessons[0], action_index: 1, action: "Review the exit conditions." });
      return json({ data });
    }
    if (req.method() === "POST") {
      const body = req.postDataJSON(); writes.push(body);
      return json({ result: { ok: true, data: { overall_status: "INCOMPLETE", as_of: "2026-10-03T00:00:00Z", position_sizing: { plan_id: current.plan_id, plan_version: options.changedPlan ? 3 : 2, data_quality_codes: ["NAV_UNAVAILABLE", "CASH_UNAVAILABLE"], constraints: [{ constraint_code: "CASH", status: "NOT_EVALUATED", message: "Durable cash snapshot unavailable." }] } } } });
    }
    if (path === "/api/session") return json({ token: "synthetic-plan-workflow-console-session-token" });
    if (path === "/api/capabilities") return json({ count: 1, items: [{ name: "broker_order_manage", group: "Execution", description: "Synthetic gated order preview", operations: ["preview", "submit"], read_only: false, open_world: false, destructive: false, effect: "WRITE", confirmation_required: true, input_schema: {} }] });
    if (path === "/api/research") return json(workspace);
    if (path.endsWith("/evidence-links")) return json({ data: syntheticResearchLinks() });
    if (path.endsWith("/changes")) return json({ data: syntheticResearchChanges() });
    if (path.endsWith("/workflow")) return options.unavailable ? json({ detail: "Unavailable" }, 409) : json({ data: {
      plan_version: 2, as_of: "2026-10-03T00:00:00Z", previous_version: 1, previous_version_available: true,
      thesis: { revision_at_plan_creation: "rev_old", current_revision_id: "rev_new", review_needed: true },
      field_changes: [], condition_changes: [{ condition_code: "ENTRY", change: "CHANGED", before: { threshold: "99" }, after: { threshold: "100" } }],
      coverage: { unavailable: false, conditions: [{ condition_code: "ENTRY", state: "UNCONFIGURED", configured: false, observed: false }, { condition_code: "REVIEW", state: "MANUAL", configured: false, observed: false }], source_refs: [] },
      monitors_available: true, monitors: [{ monitor_id: "monitor_synthetic", version: 1, plan_version: 1, status: "ACTIVE", binding: "OTHER_VERSION" }],
    } });
    return json({ items: [] });
  });
  await page.goto(`/research?subject_id=${RESEARCH_SAMPLE}&section=${options.overview ? "overview" : "trade-plan"}`);
  return writes;
}

test("a reviewed action prepares an editable Plan proposal and preserves the saved condition instruments and source times", async ({ page }) => {
  const writes = await mock(page, { withReview: true });
  await page.getByRole("button", { name: "Find Prior Review Actions" }).click();
  const source = page.getByRole("region", { name: "Prior Review Actions" });
  const filing = source.locator("article").filter({ hasText: "Check the filing before another addition." });
  const exit = source.locator("article").filter({ hasText: "Review the exit conditions." });
  await filing.getByText("Original Review and Sample", { exact: true }).click();
  await page.route("**/api/investment-process/lessons/read", route => route.fulfill({
    status: 409, json: { detail: "Synthetic read failure" },
  }), { times: 1 });
  await source.getByRole("button", { name: "Reload Prior Review Actions" }).click();
  await expect(source).toContainText("The previous read is available for review.");
  await expect(source.getByText(/retro_review_synthetic_period v2 #1/)).toBeVisible();
  await expect(filing.getByRole("button", { name: "Draft Plan Revision" })).toBeDisabled();
  await source.getByRole("button", { name: "Reload Prior Review Actions" }).click();
  await filing.getByRole("button", { name: "Draft Plan Revision" }).click();
  const reason = page.getByRole("textbox", { name: "Reason for This Revision" });
  await expect(reason).toHaveValue(/Check the filing[\s\S]*retro_review_synthetic_period v2 #1/);
  await expect(reason).toHaveValue(/读取截止 \d{4}-\d{2}-\d{2}T/);
  expect(writes).toEqual([]);
  await reason.fill(`${await reason.inputValue()}\n\nRecheck filings after each period.`);
  await exit.getByRole("button", { name: "Draft Plan Revision" }).click();
  const combined = /Check the filing[\s\S]*#1[\s\S]*Recheck filings after each period\.[\s\S]*Review the exit conditions[\s\S]*#2/;
  await expect(reason).toHaveValue(combined);
  for (const action of [filing, exit]) {
    await expect(action.getByRole("button", { name: "Added to Plan Draft" })).toBeDisabled();
  }
  await page.getByRole("button", { name: "Propose Trade Plan Candidate" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ tool_name: "research_judgment_propose", arguments: { request: {
    proposed_by_rationale: expect.stringMatching(combined),
    payload: { expected_version: 2, valid_from: "2026-08-01T03:11:27.012345+08:00", conditions: expect.arrayContaining([
      expect.objectContaining({ condition_code: "REVIEW_EVENT", instrument_id: "equity:US:BENCHMARK", max_fact_age_seconds: 86400, event_after: "2027-06-01T00:00:00Z" }),
    ]) },
  } } });
});

test("new Plan retains old Monitor and requires explicit readiness action", async ({ page }) => {
  const dependencyReads: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/workflow")) dependencyReads.push(url.searchParams.get("version") ?? "");
  });
  const writes = await mock(page, { overview: true });
  await expect(page.getByRole("tab", { name: /^Overview/ })).toHaveAttribute("aria-selected", "true");
  expect(dependencyReads).toEqual([]);
  const tradePlan = page.getByRole("tab", { name: "Trade Plan", exact: true });
  await tradePlan.click();
  const panel = page.getByRole("region", { name: "Plan Dependency Review" });
  await expect(panel.getByText("UNCONFIGURED", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /^Overview/ }).click();
  await tradePlan.click();
  await expect(panel.getByText("UNCONFIGURED", { exact: true })).toBeVisible();
  expect(dependencyReads).toEqual(["2"]);
  await expect(panel.getByRole("link", { name: "Review Rules or Pause" })).toHaveAttribute("href", "/monitors?monitor_id=monitor_synthetic&version=1");
  await panel.getByRole("button", { name: "Keep Existing Rules" }).click();
  await expect(panel.getByRole("status")).toContainText("no Monitor was changed");
  await panel.getByRole("button", { name: "Defer Review" }).click();
  expect(writes).toEqual([]);
  await panel.getByRole("button", { name: "Check Sizing and Risk" }).click();
  await expect(panel.getByText("Durable cash snapshot unavailable.", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ tool_name: "portfolio_risk_get", arguments: { request: { refresh_accounts: false } } });
  await expect(panel.getByRole("link", { name: "Prepare Separate Order Preview" })).toHaveAttribute("href", /workflow=order-preview.*plan_version=2/);
  await expect(panel).toContainText("UNKNOWN submit outcome");
  await expect(panel.getByRole("link", { name: "Review Fills and Unattributed Activity" })).toHaveAttribute("href", /#cycles$/);
});

test("dependency failure preserves the confirmed Plan and does not invoke a write", async ({ page }) => {
  const writes = await mock(page, { unavailable: true });
  await expect(page.getByText("Dependencies unavailable; the confirmed Plan remains saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Propose New Version", exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test("Research opens the selected saved Plan notes and conditions without a Decision", async ({ page }) => {
  const writes = await mock(page, { withHistory: true });
  let reasonReads = 0;
  await page.route("**/versions/*/reason", route => {
    reasonReads++;
    const path = new URL(route.request().url()).pathname;
    const [, planId] = /\/plans\/([^/]+)\/versions\/1\/reason$/.exec(path)!;
    return route.fulfill({ json: { data: { subject_id: RESEARCH_SAMPLE, plan_id: planId,
      version: reasonReads === 1 ? 2 : 1, proposal_reason: "Original proposal rationale." } } });
  });
  await page.getByLabel("Compare with History").selectOption("1");
  const history = page.locator("summary").filter({ hasText: "Read Saved Plan v1" });
  await expect(history).toBeVisible();
  expect(reasonReads).toBe(0);
  await history.press("Enter");
  const version = history.locator("..");
  await version.getByText("Original Plan Notes", { exact: true }).click();
  await expect(version.getByText("Saved version-one notes about the original entry.", { exact: true })).toBeVisible();
  await version.getByText("Original entry threshold", { exact: true }).click();
  await expect(version.getByText("0.000000010000000000001", { exact: true })).toBeVisible();
  await expect(version.getByText("Original proposal rationale.", { exact: true })).toHaveCount(0);
  await version.getByRole("button", { name: "Retry Proposal Reason" }).click();
  await expect(version.getByText("Original proposal rationale.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Compare with History")).toHaveValue("1");
  await expect(history).toBeVisible();
  expect(reasonReads).toBe(2);
  await page.goBack();
  await expect(page.getByLabel("Compare with History")).toHaveValue("");
  await page.goForward();
  await expect(page.getByLabel("Compare with History")).toHaveValue("1");
  expect(writes).toEqual([]);
});

test("readiness result for a newer Plan is refused", async ({ page }) => {
  await mock(page, { changedPlan: true });
  await page.getByRole("button", { name: "Check Sizing and Risk" }).click();
  await expect(page.getByText("Plan version changed. Reload Research before checking readiness again.")).toBeVisible();
  await expect(page.getByText("Durable cash snapshot unavailable.", { exact: true })).not.toBeVisible();
});


test("order preview handoff preserves exact Plan but never runs or confirms a tool", async ({ page }) => {
  const writes = await mock(page);
  await page.getByRole("link", { name: "Prepare Separate Order Preview" }).click();
  const draft = JSON.parse(await page.getByLabel("Arguments JSON").inputValue());
  expect(draft.request).toMatchObject({ operation: "preview", case_id: RESEARCH_SAMPLE, trade_plan_version: 2 });
  expect(writes).toEqual([]);
  await expect(page.getByRole("button", { name: "Run Tool" })).toBeVisible();
});


test("narrow Plan readiness remains keyboard-operable without automatic writes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await mock(page);
  const button = page.getByRole("button", { name: "Check Sizing and Risk" });
  await button.focus();
  await expect(button).toBeFocused();
  expect(writes).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("cell", { name: "Durable cash snapshot unavailable.", exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
