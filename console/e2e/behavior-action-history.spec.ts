import { expect, test, type Page } from "@playwright/test";
type Dict = Record<string, unknown>;
const SUBJECT = "case_behavior_synthetic", DECISION = "decision_behavior_synthetic";
const envelope = (data: Dict) => ({ ok: true, data, errors: [], warnings: [], degraded: false });
function run(index: number): Dict {
  const observed = new Date(Date.UTC(2026, 9, 23 - index * 7)).toISOString();
  const start = new Date(Date.UTC(2026, 9, 16 - index * 7)).toISOString();
  return {
    run_id: `behavior_run_${index}`, status: "COMPLETE", source_read_complete: true, generated_at: observed, algorithm_version: "behavior_review_v1", warning_codes: [],
    cohort: { period_kind: "WEEKLY", period_start: start, period_end: observed, subject_ids: [index % 2 ? "case_prior_scope" : SUBJECT], instrument_ids: [index % 2 ? "equity:US:PRIOR" : "equity:US:CURRENT"], strategy_code: "synthetic", strategy_version: "1", horizon: "LONG_TERM", currency: "USD", cycle_ids: [`cycle_${index}`], decision_ids: [DECISION], retro_run_ids: ["retro_synthetic"], retro_review_ids: ["review_original"], review_item_source_keys: ["retro:synthetic"] },
    action_observations: [{ observation_id: `action_observation_${index}`, run_id: `behavior_run_${index}`, stable_key: index < 4 ? "stable_synthetic_action" : `stable_action_${index}`, action_text: index < 4 ? "Record the invalidation condition before acting" : `Additional saved action ${index}`, action_code: "RECORD_INVALIDATION", status: ["RECURRED", "RESOLVED", "PERSISTENT", "NEW"][index] ?? "NEW", occurrence_count: [3, 2, 2, 1][index] ?? 1, observed_at: observed, previous_observation_id: index < 3 ? `action_observation_${index + 1}` : null, period_key: `period_${index}`, cohort_key: `cohort_${index}`, retro_review_ids: ["review_original"], decision_ids: [DECISION], cycle_ids: [`cycle_${index}`], review_item_source_keys: ["retro:synthetic"] }],
  };
}
function workbench(runs: Dict[], partialFailures: string[] = []) {
  const original = { review_id: "review_original", run_id: "retro_synthetic", version: 1, created_at: "2026-07-01T00:00:00Z", reviewed_by: "synthetic_owner", status: "OPEN", note_markdown: "Original source review note", action_items: ["Original source action"] };
  const latest = { ...original, review_id: "review_newer", version: 2, note_markdown: "Newer review must not replace the original source" };
  return {
    scope: "full", selected_subject_id: null, subjects: [{ subject: { subject_id: SUBJECT, title: "Synthetic behavior scope", status: "ACTIVE", subject_type: "company", decision_ids: [DECISION] }, state: envelope({}) }],
    partial_failures: partialFailures, behavior_review_runs: runs, review_items: [], review_item_metrics: { open_count: 0, acknowledged_count: 0 },
    retro: envelope({ runs: [{ run_id: "retro_synthetic", status: "COMPLETE", period_start: "2026-07-01T00:00:00Z", period_end: "2026-07-08T00:00:00Z", findings: [], latest_review: latest, review_history: [latest, original] }] }),
    accounts: envelope({ accounts: [] }), monitors: envelope({ items: [] }), agenda: envelope({ items: [] }), timeline: envelope({ items: [] }), transactions: envelope({ transactions: [] }), trade_cycles: envelope({ cycles: [] }), behavior: envelope({}), performance_series: envelope({ series: [] }), scorecards: envelope({ runs: [] }), activity_annotations: [], order_intents: [],
  };
}
const decision = { subject_id: SUBJECT, decision_id: DECISION, title: "Exact historical decision", rationale: "Saved rationale", cutoff: "2026-07-01T00:00:00Z", recorded_at: "2026-07-02T00:00:00Z", coverage: { revisions: "PARTIAL" }, warnings: ["SOURCE_UNAVAILABLE"] };
async function mock(page: Page, payload: () => Dict, replay: () => { status: number; data: Dict } = () => ({ status: 200, data: decision })) {
  const writes: string[] = [], reads: string[] = [];
  await page.route("**/api/{console,design-preview}/api/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace(/^\/api\/(?:console|design-preview)/, "");
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (request.method() !== "GET") writes.push(path);
    if (path === "/api/decision-workbench") return json({ ...payload(), scope: new URL(request.url()).searchParams.get("scope") });
    if (path === "/api/session") return json({ token: "behavior-synthetic-session-token-0000" });
    if (path.endsWith(`/decisions/${DECISION}/replay`)) { reads.push(path); const result = replay(); return json({ data: result.data }, result.status); }
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    return json({ items: [], data: {} });
  });
  return { writes, reads };
}
test("history preserves all lifecycle states, original scopes and exact sources beyond eight runs", async ({ page }) => {
  const activity = await mock(page, () => workbench(Array.from({ length: 10 }, (_, index) => run(index))));
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await expect(history.getByRole("article")).toHaveCount(8);
  await expect(history).toContainText("10 returned runs, up to 50");
  for (const status of ["NEW", "PERSISTENT", "RESOLVED", "RECURRED"]) await expect(history.getByText(status, { exact: true }).first()).toBeVisible();
  await history.getByRole("button", { name: "Next 8", exact: true }).click();
  await expect(history.getByRole("article")).toHaveCount(2);
  await expect(history).toContainText("Additional saved action 9");
  await history.getByRole("button", { name: "Previous 8", exact: true }).click();
  const latest = history.getByRole("article", { name: "Behavior run behavior_run_0", exact: true });
  await latest.getByText("Inspect Saved Cohort", { exact: true }).click();
  await expect(latest).toContainText("equity:US:CURRENT");
  expect(activity.reads).toEqual([]);
  await latest.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  await expect(latest).toContainText("Original source review note");
  await expect(latest).not.toContainText("Newer review must not replace");
  await latest.getByText("Read Previous Observation", { exact: true }).click();
  await expect(latest).toContainText("case_prior_scope");
  await expect(latest).toContainText("equity:US:PRIOR");
  expect(activity.reads).toEqual([]);
  await latest.getByRole("button", { name: "Read Exact Decision", exact: true }).click();
  await expect(latest).toContainText("Exact historical decision");
  await expect(latest).toContainText("revisions: PARTIAL");
  expect(activity.reads).toHaveLength(1); expect(activity.writes).toEqual([]);
});
test("incomplete runs and missing source mappings remain unavailable", async ({ page }) => {
  const incomplete = { ...run(0), status: "INCOMPLETE", source_read_complete: false, source_error_code: "SOURCE_READ_FAILED", action_observations: [] };
  const missing = run(1);
  (missing.action_observations as Dict[])[0] = { ...(missing.action_observations as Dict[])[0], retro_review_ids: ["review_missing"], decision_ids: ["decision_missing"], review_item_source_keys: ["source_missing"] };
  const activity = await mock(page, () => workbench([incomplete, missing], ["retro", "review_items"]));
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await expect(history).toContainText("Source read incomplete");
  await expect(history).toContainText("No action lifecycle conclusion is available");
  await history.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  await history.getByText("Read Previous Observation", { exact: true }).click();
  await history.getByText("Read Exact Retro Review", { exact: true }).click();
  await history.getByText("Read Saved Review Item", { exact: true }).click();
  for (const text of ["Exact Retro review unavailable", "The saved Review Item source is unavailable", "exact Research Subject mapping unavailable", "Previous observation is unavailable"]) await expect(history).toContainText(text);
  expect(activity.reads).toEqual([]); expect(activity.writes).toEqual([]);
});
test("a Review Item outside the queue slice is read by its saved observation position", async ({ page }) => {
  const activity = await mock(page, () => workbench([run(0)]));
  const queries: string[] = [];
  await page.route("**/api/console/api/behavior-reviews/observations/action_observation_0/review-item?*", route => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { data: {
      observation_id: "action_observation_0", source_index: 0, observed_at: "2026-10-22T20:00:00-04:00",
      observed_status: "OPEN",
      item: { source_key: queries.length === 1 ? "wrong" : "retro:synthetic", review_item_id: "queue_older",
        version: 4, title: "Older saved queue item", status: "RESOLVED", source_ref: "retro_synthetic",
        first_seen_at: "2026-10-01T00:00:00Z", last_seen_at: "2026-10-24T00:00:00Z" },
    } } });
  });
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await history.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  expect(queries).toEqual([]);
  await history.getByText("Read Saved Review Item", { exact: true }).click();
  await expect(history).toContainText("The saved Review Item source is unavailable");
  await expect(history).not.toContainText("Older saved queue item");
  await history.getByRole("button", { name: "Retry Review Item" }).click();
  await expect(history).toContainText("Older saved queue item");
  await expect(history.getByText("Status at observation")).toContainText("OPEN");
  await expect(history).toContainText("Current saved queue state");
  expect(queries).toEqual(["?source_index=0", "?source_index=0"]);
  expect(activity.writes).toEqual([]);
});
test("an older Retro review can be read at the saved observation cutoff", async ({ page }) => {
  const recent = run(0);
  const [observation] = recent.action_observations as Dict[];
  const activity = await mock(page, () => workbench([recent], ["retro"]));
  const cutoffs: (string | null)[] = [];
  await page.route("**/api/retro/review-by-id/review_original?*", route => {
    cutoffs.push(new URL(route.request().url()).searchParams.get("cutoff"));
    return route.fulfill({ json: { data: {
      review_id: "review_original", run_id: "retro_older", version: 1, status: "OPEN",
      created_at: cutoffs.length === 1 ? "2026-10-23T00:00:00.000001Z" : "2026-10-22T23:00:00Z",
      note_markdown: "Original review from an earlier run",
    } } });
  });
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await history.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  expect(cutoffs).toEqual([]);
  await history.getByText("Read Exact Retro Review", { exact: true }).click();
  await expect(history).toContainText("Exact Retro review unavailable at the observation time");
  await expect(history.getByText("Original review from an earlier run")).toHaveCount(0);
  await history.getByRole("button", { name: "Retry Retro Review" }).click();
  await expect(history).toContainText("Original review from an earlier run");
  expect(cutoffs).toEqual([observation.observed_at, observation.observed_at]);
  expect(activity.writes).toEqual([]);
});
test("an observation outside the returned history is read by its saved link on demand", async ({ page }) => {
  const activity = await mock(page, () => workbench([run(0)]));
  const prior = run(1);
  const [observation] = prior.action_observations as Dict[];
  let requests = 0;
  await page.route("**/api/behavior-reviews/observations/action_observation_0/previous", route =>
    route.fulfill({ json: { data: { cohort: prior.cohort, observation: {
      ...observation, ...(++requests === 1 ? { observation_id: "action_observation_unrelated" } : {}),
    } } } }));
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await history.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  expect(requests).toBe(0);
  await history.getByText("Read Previous Observation", { exact: true }).click();
  await expect(history).toContainText("Previous observation is unavailable");
  await history.getByRole("button", { name: "Retry Previous Observation" }).click();
  await expect(history).toContainText("equity:US:PRIOR");
  expect(requests).toBe(2);
  expect(activity.writes).toEqual([]);
});
test("a Decision recorded after the observation stays unreadable until the exact source is returned", async ({ page }) => {
  let recordedAt = "2026-10-23T00:00:00.000001Z";
  const activity = await mock(page, () => workbench([run(0)]), () => ({
    status: 200, data: { ...decision, recorded_at: recordedAt },
  }));
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await history.getByRole("button", { name: "Inspect Action Sources", exact: true }).click();
  await history.getByRole("button", { name: "Read Exact Decision", exact: true }).click();
  await expect(history).toContainText("Exact Decision source unavailable");
  await expect(history).toContainText("Record the invalidation condition before acting");
  await expect(history.getByText("Exact historical decision")).toHaveCount(0);
  recordedAt = "2026-10-22T20:00:00-04:00";
  await history.getByRole("button", { name: "Reload Exact Decision", exact: true }).click();
  await expect(history).toContainText("Exact historical decision");
  expect(activity.reads).toHaveLength(2); expect(new Set(activity.reads).size).toBe(1); expect(activity.writes).toEqual([]);
});
test("history read failure is distinct from a successful empty read", async ({ page }) => {
  let failed = true;
  const activity = await mock(page, () => workbench([], failed ? ["behavior_reviews"] : []));
  await page.goto("/decision-workbench#reviews");
  const history = page.getByRole("region", { name: "Behavior Action History", exact: true });
  await expect(history).toContainText("Behavior history read failed");
  await expect(history).not.toContainText("No period Behavior Review has been recorded");
  failed = false;
  await history.getByRole("button", { name: "Retry Behavior History Read", exact: true }).click();
  await expect(history).toContainText("No period Behavior Review has been recorded");
  await expect(history).not.toContainText("Behavior history read failed");
  expect(activity.writes).toEqual([]);
});
