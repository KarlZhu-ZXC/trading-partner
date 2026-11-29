import { expect, test, type Page } from "@playwright/test";
import { syntheticHistoricalPlan } from "../tests/fixtures/historical-trade-plan";
type Dict = Record<string, unknown>;
const SUBJECT = "case_due_synthetic", DECISION = "decision_due_synthetic";
const envelope = (data: Dict) => ({ ok: true, data, warnings: [], errors: [], degraded: false });
function replay(): Dict {
  return { subject_id: SUBJECT, decision_id: DECISION, title: "Original reviewed Decision", rationale: "Original saved rationale", cutoff: "2026-08-01T00:00:00Z", recorded_at: "2026-10-01T00:00:00Z", generated_at: "2026-10-24T00:00:00Z", revisions: [{ revision_id: "revision_due_original", thesis_id: "thesis_due_original", subject_id: SUBJECT, revision_no: 1, statement: "Original pinned Thesis statement", rationale: "Original Thesis rationale", confirmed_at: "2026-07-01T00:00:00Z", confirmed_by: "user", invalidation_check_note: "Original invalidation check", assumptions: [{ assumption_id: "assumption_due_original", thesis_id: "thesis_due_original", subject_id: SUBJECT, revision_no: 1, confirmed_at: "2026-07-02T00:00:00Z", statement: "Original assumption", basis: "Original basis", falsifiability: "Original falsification condition", status: null }],
    invalidations: [
      { invalidation_id: "inv_due_original", description: "Original risk condition", observable: "Original risk observable", severity: "hard", confirmed_at: "2026-08-01T00:00:00Z" },
      { invalidation_id: "inv_due_later", description: "Later risk condition", observable: "Later risk observable", severity: "hard", confirmed_at: "2026-08-02T00:00:00Z" },
    ],
  }], coverage: { revisions: "COMPLETE", assumptions: "PARTIAL", sources: "UNAVAILABLE" }, warnings: ["ASSUMPTION_STATUS_UNAVAILABLE"], excluded_references: [{ reference_id: "source_missing", reason: "SOURCE_UNAVAILABLE" }] };
}
function workbench(subjectState: Dict = {}): Dict {
  return { scope: "full", selected_subject_id: null, subjects: [{ subject: { subject_id: SUBJECT, title: "Synthetic due review", subject_type: "company", status: "ACTIVE" }, state: envelope(subjectState) }], partial_failures: [],
    review_items: [{ review_item_id: "review_due_synthetic", version: 2, source_type: "DECISION_REVIEW_DUE", source_key: `decision-review-due-${DECISION}`, source_ref: DECISION, subject_id: SUBJECT, first_seen_at: "2026-10-23T00:00:00Z", title: "Decision review due · Original judgment", detail: "Review the original decision", severity: "ATTENTION", status: "OPEN", href: `/decision-workbench?subject_id=${SUBJECT}&capture=decision&supersedes_decision_id=${DECISION}` }], review_item_metrics: { open_count: 1, acknowledged_count: 0 }, behavior_review_runs: [], activity_annotations: [], order_intents: [],
    accounts: envelope({ accounts: [] }), monitors: envelope({ items: [] }), agenda: envelope({ items: [] }), timeline: envelope({ items: [] }), transactions: envelope({ transactions: [] }), trade_cycles: envelope({ cycles: [] }), behavior: envelope({}), performance_series: envelope({ series: [] }), scorecards: envelope({ runs: [] }), retro: envelope({ runs: [] }),
  };
}
async function setup(page: Page, source: () => Promise<{ status: number; data: Dict }> = async () => ({ status: 200, data: replay() }), initial = "/decision-workbench#reviews", subjectState?: Dict) {
  const reads: string[] = [], allReads: string[] = [], writes: string[] = [];
  await page.route("**/api/{console,design-preview}/api/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/(?:console|design-preview)/, "");
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (request.method() !== "GET") writes.push(path); else allReads.push(path);
    if (path === "/api/decision-workbench") return json({ ...workbench(subjectState), scope: url.searchParams.get("scope") ?? "full" });
    if (path === "/api/review-digest") return json({ data: {
      as_of: "2026-10-24T00:00:00Z", timezone: "UTC", unscoped: [], warnings: [], coverage: { decisions: "COMPLETE" },
      groups: [{ group_id: "equity:US:SYN", instrument_id: "equity:US:SYN", title: "Synthetic investment",
        status: "ACTIVE", priority: "DUE", review_due_at: "2026-10-24T00:00:00Z",
        subjects: [{ subject_id: SUBJECT, title: "Synthetic due review", href: `/research?subject_id=${SUBJECT}` }],
        reasons: [{ reason_id: `DECISION_REVIEW_DUE:${DECISION}`, source_type: "DECISION_REVIEW_DUE",
          source_id: DECISION, subject_id: SUBJECT, title: "Reviewed Decision follow-up", detail: "Original judgment",
          occurred_at: "2026-10-01T00:00:00Z", due_at: "2026-10-24T00:00:00Z", severity: "ATTENTION",
          href: `/decision-workbench?subject_id=${SUBJECT}&capture=decision&supersedes_decision_id=${DECISION}&reminder_observed_at=2026-10-23T00%3A00%3A00Z`,
        }],
      }],
    } });
    if (path === "/api/session") return json({ token: "review-source-synthetic-session-0000" });
    if (path.endsWith(`/decisions/${DECISION}/replay`)) { reads.push(path); const result = await source(); return json({ data: result.data }, result.status).catch(() => undefined); }
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    return json({ items: [], data: {} });
  });
  await page.goto(initial);
  const panel = page.getByRole("tabpanel", { name: "Reviews", exact: false });
  return { reads, allReads, writes, panel, reader: panel.getByRole("region", { name: `Original Decision ${DECISION}`, exact: true }) };
}
test("Today Review opens the original Decision inside the follow-up without changing the draft", async ({ page }) => {
  const plan = syntheticHistoricalPlan(SUBJECT);
  let failReload = false;
  let recordedAt = "2026-10-23T00:00:00.000001Z";
  const result = await setup(page, async () => failReload ? { status: 409, data: {} } : ({ status: 200, data: {
    ...replay(), recorded_at: recordedAt, trade_plan_id: plan.plan_id, trade_plan_version: 2, trade_plan: plan,
    coverage: { trade_plan: "COMPLETE" },
  } }), "/?review_window=today", { current_trade_plan: { plan_id: plan.plan_id, version: 3, instrument_id: plan.instrument_id } });
  const today = page.locator("#today-review");
  await today.getByText("Review Items", { exact: true }).click();
  await today.getByRole("link", { name: /Reviewed Decision follow-up/ }).click();
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  await expect(editor).toBeVisible();
  await page.reload();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("checkbox", { name: "Link Current Trade Plan v3" })).not.toBeChecked();
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("Keep this separately drafted follow-up.");
  expect(result.reads).toEqual([]);
  await editor.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("does not match this source");
  recordedAt = "2026-10-23T00:00:00Z";
  await editor.getByRole("button", { name: "Reload Original Decision", exact: true }).click();
  await expect(editor.getByRole("region", { name: "Historical Trade Plan" })).toContainText(`${plan.plan_id} · v2`);
  await expect(editor).toContainText("Original saved rationale");
  await expect(reason).toHaveValue("Keep this separately drafted follow-up.");
  failReload = true;
  await editor.getByRole("button", { name: "Reload Original Decision", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("The last verified original Decision is still shown");
  await expect(editor.getByRole("region", { name: "Historical Trade Plan" })).toContainText(`${plan.plan_id} · v2`);
  await expect(editor).toContainText("Original saved rationale");
  await editor.getByRole("button", { name: "Close Original Decision", exact: true }).click();
  await expect(reason).toHaveValue("Keep this separately drafted follow-up.");
  expect(result.reads).toEqual(Array(3).fill(`/api/research/${SUBJECT}/decisions/${DECISION}/replay`));
  expect(result.writes).toEqual([]);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).not.toHaveURL(/capture=decision/);
  await page.reload();
  await expect(editor).toHaveCount(0);
});
test("a due reminder explicitly reads its original Decision and pinned Thesis without opening an editor", async ({ page }) => {
  const result = await setup(page);
  await expect(result.reader.getByRole("button", { name: "Review Original Decision", exact: true })).toBeVisible();
  expect(result.reads).toEqual([]);
  await result.reader.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(result.reader).toContainText("Original saved rationale");
  await result.reader.getByText("Original pinned Thesis statement", { exact: true }).click();
  await result.reader.locator("summary").filter({ hasText: /^Historical Invalidation Conditions$/ }).press("Enter");
  await expect(result.reader.getByText("Original risk observable", { exact: true })).toBeVisible();
  await expect(result.reader.getByText("Later risk observable", { exact: true })).toHaveCount(0);
  await expect(result.reader).toContainText("Original falsification condition");
  await expect(result.reader).toContainText("Historical status unavailable");
  await expect(result.reader).toContainText("Historical coverage is incomplete");
  await expect(result.reader).toContainText("does not include historical Trade Plan coverage");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(result.panel.getByRole("link", { name: /Decision review due/ })).toHaveAttribute("href", `/decision-workbench?subject_id=${SUBJECT}&capture=decision&supersedes_decision_id=${DECISION}`);
  expect(result.reads).toEqual([`/api/research/${SUBJECT}/decisions/${DECISION}/replay`]);
  expect(result.writes).toEqual([]);
});

test("a pending save takes precedence over reopening a reminder from its link", async ({ page }) => {
  await page.addInitScript(() => {
    if (!new URLSearchParams(location.search).has("capture")) return;
    sessionStorage.setItem("trading-partner:journal-receipt:decision", JSON.stringify({
      kind: "decision", id: "console-journal-decision-00000000-0000-4000-8000-000000000000",
      scope: "a".repeat(64),
    }));
  });
  const result = await setup(page, undefined,
    `/decision-workbench?subject_id=${SUBJECT}&capture=decision&supersedes_decision_id=${DECISION}`);
  await expect(page.getByRole("region", { name: "Recovered decision request" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(result.writes.filter(path => path !== "/api/investment-process/receipts/read")).toEqual([]);
});

test("the original Decision note reads only its saved revision and cutoff inside the follow-up", async ({ page }) => {
  const revision = "external_note_revision_due_original";
  const saved = replay();
  const result = await setup(page, async () => ({ status: 200, data: {
    ...saved, external_note_revision_id: revision,
    sources: [{ source: { kind: "OBSERVATION", source_id: revision }, fact_at: saved.cutoff, recorded_at: saved.cutoff }],
  } }));
  const offsets: string[] = [];
  await page.route(`**/api/console/api/note-desk/${revision}?*`, route => {
    const params = new URL(route.request().url()).searchParams;
    expect(route.request().method()).toBe("GET");
    expect(params.get("cutoff_decision_id")).toBe(DECISION);
    expect(params.get("include_content")).toBe("true");
    expect(params.get("include_portfolio")).toBe("false");
    const offset = params.get("text_offset")!;
    offsets.push(offset);
    const wrongCutoff = offsets.length === 2;
    return route.fulfill({ json: { data: {
      note_revision_id: revision, coverage: "FULL", cutoff_decision_id: DECISION,
      cutoff: wrongCutoff ? saved.recorded_at : "2026-07-31T20:00:00-04:00",
      content: { block_index: 0, text_offset: Number(offset), speaker_kind: "USER",
        text: wrongCutoff ? "Later note must not be displayed." : `Original note passage ${offset}`,
        next_text_offset: offset === "0" ? 20 : null },
    } } });
  });
  await result.panel.getByRole("link", { name: /Decision review due/ }).click();
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("Keep the separate follow-up draft.");
  await editor.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  const source = editor.locator("summary").filter({ hasText: "Read Original Decision Note" });
  await expect(source).toBeVisible();
  expect(offsets).toEqual([]);
  await source.press("Enter");
  await expect(editor).toContainText("Original note passage 0");
  await editor.getByRole("button", { name: "Continue This Section" }).click();
  await expect(editor).not.toContainText("Later note must not be displayed.");
  await editor.getByRole("button", { name: "Retry Original Passage" }).click();
  await expect(editor).toContainText("Original note passage 20");
  await expect(reason).toHaveValue("Keep the separate follow-up draft.");
  expect(offsets).toEqual(["0", "20", "20"]);
  expect(result.writes).toEqual([]);
});

test("a follow-up opened from the queue keeps the reminder's first-seen cutoff", async ({ page }) => {
  let saved = { ...replay(), recorded_at: "2026-10-23T00:00:00.000001Z" };
  const result = await setup(page, async () => ({ status: 200, data: saved }));
  await result.panel.getByRole("link", { name: /Decision review due/ }).click();
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("Keep the follow-up draft during source recovery.");
  await editor.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("does not match this source");
  await expect(editor.getByText("Original saved rationale")).toHaveCount(0);
  saved = { ...saved, recorded_at: "2026-10-23T00:00:00Z" };
  await editor.getByRole("button", { name: "Reload Original Decision", exact: true }).click();
  await expect(editor.getByText("Original saved rationale")).toBeVisible();
  await expect(reason).toHaveValue("Keep the follow-up draft during source recovery.");
  expect(result.writes).toEqual([]);
});

test("Journal opens a due reminder in place and reopens it with a fresh follow-up draft", async ({ page }) => {
  const result = await setup(page);
  const reminder = result.panel.getByRole("link", { name: /Decision review due/ });
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  const date = editor.getByLabel("Review Date");
  const action = editor.getByRole("combobox", { name: "Action", exact: true });
  const scenario = editor.getByRole("combobox", { name: "Current Scenario" });
  const record = page.getByRole("button", { name: "Record Decision", exact: true });
  await reminder.focus();
  await reminder.press("Enter");
  await expect(editor.getByRole("region", { name: `Original Decision ${DECISION}`, exact: true })).toBeVisible();
  await expect(date).toHaveValue("");
  await reason.fill("Discard this first draft.");
  await date.fill("2099-01-09");
  await action.selectOption("watch");
  await scenario.selectOption("UPSIDE");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(reminder).toBeFocused();
  await record.click();
  await expect(reason).toHaveValue("");
  await expect(date).toHaveValue("");
  await expect(action).toHaveValue("no_action");
  await expect(scenario).toHaveValue("SIDEWAYS");
  await expect(editor.getByRole("region", { name: `Original Decision ${DECISION}`, exact: true })).toHaveCount(0);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await reminder.press("Enter");
  await expect(reason).toHaveValue("");
  await expect(date).toHaveValue("");
  await editor.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(editor).toContainText("Original saved rationale");
  expect(result.reads).toEqual([`/api/research/${SUBJECT}/decisions/${DECISION}/replay`]);
  expect(result.writes).toEqual([]);
  const saves: Dict[] = [];
  await page.route("**/api/console/api/tools/invoke", route => {
    const request = route.request().postDataJSON().arguments.request;
    saves.push(request);
    return route.fulfill({ json: { result: { ok: true, data: {
      ...request, decision_id: "decision_completed_synthetic", subject_id: request.case_id,
    } } } });
  });
  await reason.fill("The original condition remains unmet.");
  await editor.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({
    decision_type: "no_action", supersedes_decision_id: DECISION, review_due_at: null,
    trade_plan_id: null, trade_plan_version: null,
  });
  await record.click();
  await expect(date).toHaveValue("");
  await date.fill("2099-01-16");
  await reason.fill("Revisit after the next dated release.");
  await action.selectOption("watch");
  await editor.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(saves).toHaveLength(2);
  expect(saves[1]).toMatchObject({ supersedes_decision_id: null });
  expect(String(saves[1].review_due_at)).toMatch(/^2099-01-16T/);
  await record.click();
  await expect(action).toHaveValue("no_action");
});

test("an unsaved review date is protected when no reason has been entered", async ({ page }) => {
  const result = await setup(page);
  await result.panel.getByRole("link", { name: /Decision review due/ }).press("Enter");
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const date = editor.getByLabel("Review Date");
  await date.fill("2099-01-09");
  const prompt = page.waitForEvent("dialog", { timeout: 3500 }).then(async dialog => {
    await dialog.dismiss();
    return dialog.type();
  });
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  expect(await prompt).toBe("beforeunload");
  await expect(date).toHaveValue("2099-01-09");
  expect(result.writes).toEqual([]);
});
test("a due reminder displays its exact old Plan as historical intent without current-plan reads", async ({ page }) => {
  const plan = syntheticHistoricalPlan(SUBJECT);
  const result = await setup(page, async () => ({ status: 200, data: { ...replay(), trade_plan_id: plan.plan_id, trade_plan_version: 2, trade_plan: plan, coverage: { trade_plan: "COMPLETE" } } }));
  await result.reader.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  const historical = result.reader.getByRole("region", { name: "Historical Trade Plan", exact: true });
  await expect(historical).toContainText(`${plan.plan_id} · v2`);
  await expect(historical).toContainText("9007199254740993.000000000000000001 USD");
  await expect(historical.getByText("ACTIVE", { exact: true })).toBeVisible();
  await historical.getByText("Original manual invalidation", { exact: true }).click();
  await expect(historical.getByText("Manual review was required; no historical outcome is inferred.", { exact: true })).toBeVisible();
  await expect(result.reader).toContainText("Original saved rationale");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(result.reads).toEqual([`/api/research/${SUBJECT}/decisions/${DECISION}/replay`]);
  expect(result.allReads.filter(path => /trade[-_]plans|readiness/u.test(path))).toEqual([]);
  expect(result.writes).toEqual([]);
});

test("a due follow-up links the current Plan only when explicitly selected", async ({ page }) => {
  const currentPlan = { plan_id: "plan_current_synthetic", version: 3, instrument_id: "equity:US:SYN" };
  const result = await setup(page, undefined, undefined, { current_trade_plan: currentPlan });
  const saves: Dict[] = [];
  await page.route("**/api/console/api/tools/invoke", route => {
    const request = route.request().postDataJSON().arguments.request;
    saves.push(request);
    return route.fulfill({ json: { result: { ok: true, data: {
      ...request, decision_id: `decision_completed_synthetic_${saves.length}`, subject_id: request.case_id,
    } } } });
  });
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const reminder = result.panel.getByRole("link", { name: /Decision review due/ });
  const linkPlan = editor.getByRole("checkbox", { name: "Link Current Trade Plan v3" });
  await reminder.press("Enter");
  await expect(editor.getByText("No exact Plan linked", { exact: true })).toBeVisible();
  await expect(linkPlan).not.toBeChecked();
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  const action = editor.getByRole("combobox", { name: "Action", exact: true });
  const save = editor.getByRole("button", { name: "Save Decision", exact: true });
  await reason.fill("The trigger remains unmet.");
  await action.selectOption("add_intent");
  await save.click();
  await expect(editor.getByRole("alert")).toContainText("Select the exact Trade Plan version");
  expect(saves).toHaveLength(0);
  await action.selectOption("no_action");
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(saves[0]).toMatchObject({ supersedes_decision_id: DECISION, trade_plan_id: null, trade_plan_version: null });

  await reminder.press("Enter");
  await linkPlan.check();
  await reason.fill("Review against the current plan.");
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(saves[1]).toMatchObject({ supersedes_decision_id: DECISION, trade_plan_id: currentPlan.plan_id, trade_plan_version: 3 });
  await reminder.press("Enter");
  await expect(linkPlan).not.toBeChecked();
});

test("an uncertain due follow-up reads the original receipt in place", async ({ page }) => {
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "trading-partner:journal-receipt:decision") {
        throw new DOMException("Synthetic storage restriction", "QuotaExceededError");
      }
      return write.call(this, key, value);
    };
  });
  const result = await setup(page);
  const saves: Dict[] = [];
  const receiptReads: string[] = [];
  await page.route("**/api/console/api/tools/invoke", async route => {
    const submitted = route.request().postDataJSON().arguments.request;
    saves.push(submitted);
    await route.fulfill({ json: { result: { ok: true, data: {
      ...submitted, subject_id: submitted.case_id, decision_id: "decision_wrong_scope",
      supersedes_decision_id: "decision_wrong",
    } } } });
  });
  await page.route("**/api/console/api/investment-process/receipts/read", route => {
    const request = saves[0];
    const { request_id } = route.request().postDataJSON();
    receiptReads.push(request_id);
    return route.fulfill({ json: { request_id, status: "RECORDED", receipt: {
      ...request, subject_id: request.case_id, decision_id: "decision_followup_saved",
      supersedes_decision_id: receiptReads.length === 1 ? "decision_wrong" : DECISION,
    } } });
  });
  await result.panel.getByRole("link", { name: /Decision review due/ }).click();
  const editor = page.getByRole("dialog", { name: "Record Decision", exact: true });
  const reason = editor.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("Keep the same Decision while checking its receipt.");
  await editor.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(editor).toContainText("Save outcome is unconfirmed.");
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner:journal-receipt:decision"))).toBeNull();
  const check = editor.getByRole("button", { name: "Check Original Receipt", exact: true });
  await check.click();
  await expect(editor).toContainText("The original receipt could not be verified.");
  await expect(reason).toHaveValue("Keep the same Decision while checking its receipt.");
  await check.click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Saved record verified · decision_followup_saved" })).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(saves[0].supersedes_decision_id).toBe(DECISION);
  expect(receiptReads).toEqual([saves[0].idempotency_key, saves[0].idempotency_key]);
});

test("Plan availability failures leave the original Decision readable in its reminder", async ({ page }) => {
  const original = syntheticHistoricalPlan(SUBJECT);
  const variants = [
    { trade_plan_id: null, trade_plan_version: null, trade_plan: null, coverage: { trade_plan: "NOT_APPLICABLE" } },
    { trade_plan_id: original.plan_id, trade_plan_version: 2, trade_plan: null, coverage: { trade_plan: "UNAVAILABLE" } },
    { trade_plan_id: original.plan_id, trade_plan_version: 2, trade_plan: { ...original, notes: "Unverified Plan content", reference_price_at: "2026-08-01T00:00:00.000001Z" }, coverage: { trade_plan: "COMPLETE" } },
    { trade_plan_id: original.plan_id, trade_plan_version: 2, trade_plan: { ...original, notes: "Unverified Plan content", subject_id: "case_wrong" }, coverage: { trade_plan: "COMPLETE" } },
  ];
  let read = 0;
  const result = await setup(page, async () => ({ status: 200, data: { ...replay(), ...variants[read++] } }));
  for (let index = 0; index < variants.length; index += 1) {
    await result.reader.getByRole("button", { name: index === 0 ? "Review Original Decision" : "Reload Original Decision", exact: true }).click();
    await expect.poll(() => read).toBe(index + 1);
    await expect(result.reader).toContainText("Original saved rationale");
    const historical = result.reader.getByRole("region", { name: "Historical Trade Plan", exact: true });
    await expect(historical).toContainText(index === 0 ? "did not bind a Trade Plan version" : index === 1 ? "exact Trade Plan version bound to this Decision is unavailable" : "could not be verified");
    await expect(result.reader).not.toContainText("Unverified Plan content");
  }
  expect(new Set(result.reads)).toEqual(new Set([`/api/research/${SUBJECT}/decisions/${DECISION}/replay`]));
  expect(result.allReads.filter(path => /trade[-_]plans|readiness/u.test(path))).toEqual([]);
  expect(result.writes).toEqual([]);
});
test("failed or mismatched original reads retain the reminder and retry the same source", async ({ page }) => {
  let attempt = 0;
  const result = await setup(page, async () => {
    attempt += 1;
    return attempt === 1 ? { status: 409, data: {} } : attempt === 2 ? { status: 200, data: { ...replay(), decision_id: "decision_wrong", title: "Must remain hidden" } } : { status: 200, data: replay() };
  });
  await result.reader.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(result.reader).toContainText("original Decision is unavailable");
  await result.reader.getByRole("button", { name: "Reload Original Decision", exact: true }).click();
  await expect.poll(() => result.reads.length).toBe(2);
  await expect(result.reader).toContainText("original Decision is unavailable");
  await expect(result.reader).not.toContainText("Must remain hidden");
  await result.reader.getByRole("button", { name: "Reload Original Decision", exact: true }).click();
  await expect(result.reader).toContainText("Original saved rationale");
  expect(result.reads).toHaveLength(3); expect(new Set(result.reads).size).toBe(1); expect(result.writes).toEqual([]);
});
test("closing an in-flight original read prevents its late response from reappearing", async ({ page }) => {
  let release: (() => void) | undefined;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const result = await setup(page, async () => { count += 1; if (count === 1) await hold; return { status: 200, data: replay() }; });
  await result.reader.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect.poll(() => result.reads.length).toBe(1);
  await result.reader.getByRole("button", { name: "Close Original Decision", exact: true }).click();
  release?.();
  await expect(result.reader).not.toContainText("Original saved rationale");
  await result.reader.getByRole("button", { name: "Review Original Decision", exact: true }).click();
  await expect(result.reader).toContainText("Original saved rationale");
  expect(result.reads).toHaveLength(2); expect(result.writes).toEqual([]);
});
