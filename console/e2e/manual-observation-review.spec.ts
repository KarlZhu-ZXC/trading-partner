import { expect, test, type Page } from "@playwright/test";

const SUBJECT_A = "case_manual_observation_a";
const SUBJECT_B = "case_manual_observation_b";
const REVISION = "external_note_revision_manual_full";
const NOTE = "external_note_manual";
const INSTRUMENT = "equity:US:AAPL";

function envelope(data: Record<string, unknown>) {
  return { ok: true, data, warnings: [], errors: [], degraded: false };
}

function workbench(includeSecondSubject = true) {
  const subject = (subjectId: string, title: string) => ({
    subject: {
      subject_id: subjectId,
      subject_type: "company",
      title,
      summary: "Synthetic Subject",
      primary_instrument_id: INSTRUMENT,
      status: "ACTIVE",
    },
    state: envelope({
      theses: [],
      latest_revisions: [],
      pending_candidates: [],
      open_questions: [],
      current_trade_plan: null,
    }),
  });
  return {
    selected_subject_id: SUBJECT_A,
    subjects: [subject(SUBJECT_A, "Apple Long Horizon"), ...(includeSecondSubject ? [subject(SUBJECT_B, "Apple Tactical Scope")] : [])],
    accounts: envelope({ accounts: [] }),
    transactions: envelope({ transactions: [] }),
    trade_cycles: envelope({ status: "COMPLETE", cycles: [] }),
    behavior: envelope({}),
    performance_series: envelope({ series: [] }),
    daily_equity: envelope({ items: [] }),
    monitors: envelope({ items: [] }),
    agenda: envelope({ items: [] }),
    retro: envelope({ runs: [] }),
    scorecards: envelope({ runs: [] }),
    timeline: envelope({ items: [] }),
    review_items: [],
    review_item_metrics: { open_count: 0 },
    partial_failures: [],
    external_notes: [],
    order_intents: [],
    behavior_review_runs: [],
    activity_annotations: [],
  };
}

function note(mode: "failed-full" | "summary-only") {
  return {
    identity: { note_id: NOTE, title: "Apple Manual Source", primary_instrument_id: INSTRUMENT, source: "Moomoo" },
    revision: {
      note_revision_id: REVISION,
      version: 4,
      coverage: mode === "summary-only" ? "SUMMARY_ONLY" : "FULL",
      observed_at: "2026-09-20T08:00:00Z",
      summary: "Manual source summary remains available.",
      blocks: mode === "summary-only" ? [] : [{ ordinal: 0, speaker_label: "USER", body: "Review the operating evidence." }],
    },
    interpretation: { status: mode === "summary-only" ? "PENDING" : "FAILED", error_code: "SYNTHETIC_ANALYSIS_FAILED", payload: {} },
    review: { status: "PENDING", review_id: "review_manual", version: 2 },
  };
}

async function mockJournal(page: Page, mode: "failed-full" | "summary-only" = "failed-full", includeSecondSubject = false, planVersion?: () => number) {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.route("**/api/{console,design-preview}/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/(?:console|design-preview)/, "");
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (request.method() !== "GET") {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      writes.push({ path, body });
      if (path === "/api/tools/invoke") {
        const submitted = (body.arguments as { request: Record<string, unknown> }).request;
        return json({ result: { ok: true, data: { ...submitted, subject_id: submitted.case_id, decision_id: "decision_manual" } } });
      }
      return json({ detail: "Unexpected Observation write" }, 403);
    }
    if (path === "/api/session") return json({ token: "manual-observation-session-token-000000" });
    if (path.startsWith("/api/decision-workbench")) {
      const payload = workbench(includeSecondSubject);
      if (planVersion) Object.assign(payload.subjects[0].state.data, { current_trade_plan: {
        plan_id: "plan_manual_review", version: planVersion(), instrument_id: INSTRUMENT, status: "active",
      } });
      return json(payload);
    }
    if (path === "/api/observations") return json({ data: { external_notes: [note(mode)], observation_sources: [], review_workflow_enabled: true } });
    if (path === "/api/current-view") return json({ data: {} });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (path.startsWith("/api/monitors")) return json({ dashboard: { ok: true, data: { items: [] } } });
    if (path === "/account-aliases") return json({ aliases: {} });
    return json({ items: [] });
  });
  return writes;
}

test("FULL failed interpretation opens manual review without prepare/model/adoption writes", async ({ page }, testInfo) => {
  const writes = await mockJournal(page, "failed-full", false, () => 2);
  const source = "The original note says to wait for operating evidence.";
  const wrongDraft = "The model incorrectly recommends buying immediately.";
  let sourceReads = 0;
  let wrongRevision = true;
  await page.route("**/api/console/api/observations", route => {
    const item = note("failed-full");
    return route.fulfill({ json: { data: { external_notes: [{
      ...item, interpretation: { status: "FAILED", error_code: "MODEL_UNAVAILABLE",
        payload: { material_change_summary: wrongDraft } },
    }], observation_sources: [], review_workflow_enabled: true } } });
  });
  await page.route(`**/api/console/api/note-desk/${REVISION}?*`, route => {
    sourceReads++;
    expect(route.request().method()).toBe("GET");
    expect(new URL(route.request().url()).searchParams.get("include_portfolio")).toBe("false");
    return route.fulfill({ json: { data: {
      note_revision_id: wrongRevision ? "external_note_revision_wrong" : REVISION,
      coverage: "FULL", instrument_id: INSTRUMENT,
      blocks: [{ index: 0, speaker_kind: "NAMED_PERSON", speaker_label: "Owner" }],
      content: { block_index: 0, text_offset: 0, speaker_kind: "NAMED_PERSON",
        text: wrongRevision ? "A different revision must remain hidden." : source },
    } } });
  });
  const started = performance.now();
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  const manual = page.getByRole("button", { name: "Record Independent Decision", exact: true });
  await expect(manual).toBeVisible();
  await manual.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Manual Source Review");
  await expect(dialog).toContainText("Observation remains in its current review status");
  await expect(dialog.getByRole("combobox", { name: /^\*?\s*Action/ })).toHaveValue("no_action");
  await expect(dialog.getByLabel("Reason")).toHaveValue("");
  await expect(dialog.getByLabel("Review Date")).toHaveValue("");
  await expect(dialog.getByRole("checkbox", { name: "Link Current Trade Plan v2" })).not.toBeChecked();
  expect(writes).toEqual([]);
  expect(sourceReads).toBe(0);

  const reason = dialog.getByLabel("Reason");
  await reason.fill("Wait for operating evidence before reviewing an entry.");
  await dialog.locator("summary").filter({ hasText: "Read Original Note" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Retry Original Passage" })).toBeVisible();
  await expect(dialog.getByText("A different revision must remain hidden.")).toHaveCount(0);
  wrongRevision = false;
  await dialog.getByRole("button", { name: "Retry Original Passage" }).click();
  await expect(dialog.getByText(source, { exact: true })).toBeVisible();
  await expect(reason).toHaveValue("Wait for operating evidence before reviewing an entry.");
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "Confirm & Record Independent Decision", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toBe("/api/tools/invoke");
  expect(writes[0].body.confirmation).toBe("research_memory_append");
  const request = (writes[0].body.arguments as { request?: Record<string, unknown> }).request;
  expect(request?.external_note_revision_id).toBe(REVISION);
  expect(request?.decision_type).toBe("no_action");
  expect(request).toMatchObject({ trade_plan_id: null, trade_plan_version: null, review_due_at: null });
  expect(request?.rationale).toContain("Manual Source Review");
  expect(request?.rationale).toContain("Wait for operating evidence before reviewing an entry.");
  expect(request?.rationale).not.toContain(wrongDraft);
  await testInfo.attach("workflow-acceptance", { contentType: "application/json", body: JSON.stringify({
    schema_version: 1, journey: "independent_formal_review_without_discussion",
    fixture: "synthetic_mocked_api", boundary: "open_journal_to_explicit_decision_request",
    elapsed_ms: performance.now() - started, writes: writes.length,
    model_calls: 0, discussion_prerequisite: false,
    human_active_time_ms: null, semantic_acceptance: "HUMAN_REVIEW_REQUIRED",
  }) });
});

test("an independent Add Decision requires explicit selection of the current Plan version", async ({ page }) => {
  let planVersion = 2;
  const writes = await mockJournal(page, "failed-full", false, () => planVersion);
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Confirm & Record Independent Decision", exact: true });
  await dialog.getByRole("combobox", { name: /^\*?\s*Action$/ }).selectOption("add_intent");
  await dialog.getByLabel("Reason").fill("The reviewed operating evidence supports an addition.");
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("Select the exact Trade Plan version");
  await dialog.getByRole("checkbox", { name: "Link Current Trade Plan v2" }).check();
  planVersion = 3;
  await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
  await expect(dialog.getByText("The selected Trade Plan version changed.", { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  await dialog.getByRole("checkbox", { name: "Link Current Trade Plan v3" }).check();
  await confirm.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toMatchObject({ confirmation: "research_memory_append", arguments: { request: {
    case_id: SUBJECT_A, external_note_revision_id: REVISION, decision_type: "add_intent",
    primary_instrument_id: INSTRUMENT, trade_plan_id: "plan_manual_review", trade_plan_version: 3,
  } } });
});

test("a full note can record a reduction against one explicitly reviewed earlier Decision", async ({ page }) => {
  const writes = await mockJournal(page);
  const prior = "decision_initial_buy";
  const cutoff = "2026-09-18T08:00:00Z";
  const reads: string[] = [];
  await page.route(`**/api/research/${SUBJECT_A}/evidence-links`, route => {
    reads.push("choices");
    return route.fulfill({ json: { data: { subject_id: SUBJECT_A, decisions: [
      { decision_id: prior, title: "Two planned entries", decided_at: cutoff },
      { decision_id: "decision_unrelated", title: "Separate tactical watch", decided_at: cutoff },
    ], coverage: { decisions: "COMPLETE" } } } });
  });
  await page.route(`**/api/research/${SUBJECT_A}/decisions/${prior}/replay`, route => {
    reads.push(prior);
    return route.fulfill({ json: { data: { subject_id: SUBJECT_A, decision_id: prior, title: "Two planned entries",
      rationale: "The initial forecast supported two entries.", cutoff, recorded_at: cutoff } } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  expect(reads).toEqual([]);
  await dialog.getByText("Link an Earlier Decision", { exact: true }).click();
  const selection = dialog.getByRole("combobox", { name: "Earlier Decision", exact: true });
  await expect(selection).toHaveValue("");
  await selection.selectOption(prior);
  await expect(dialog).toContainText("The initial forecast supported two entries.");
  await dialog.getByRole("button", { name: "Use as Earlier Decision" }).click();
  await expect(dialog).toContainText("Record a follow-up to Two planned entries");
  await dialog.getByRole("combobox", { name: /^\*?\s*Action$/ }).selectOption("reduce_intent");
  await dialog.getByLabel("Current Scenario").selectOption("INVALIDATION");
  await dialog.getByLabel("Reason").fill("The new filing invalidated the forecast and I reviewed reducing the position.");
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "Confirm & Record Follow-Up Decision", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(reads).toEqual(["choices", prior]);
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe("/api/tools/invoke");
  expect(writes[0].body).toMatchObject({ confirmation: "research_memory_append", arguments: { request: {
    case_id: SUBJECT_A, decision_type: "reduce_intent", confirmation_mode: "strict_review",
    external_note_revision_id: REVISION, supersedes_decision_id: prior, trade_plan_id: null,
  } } });
});

test("SUMMARY_ONLY source cannot open Manual Source Review", async ({ page }) => {
  await mockJournal(page, "summary-only");
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Full-note analysis and Decision review require/)).toBeVisible();
});

test("multiple active Subjects require explicit selection before manual review", async ({ page }) => {
  await mockJournal(page, "failed-full", true);
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toHaveCount(0);
  const selector = page.getByLabel("Research Subject for This Note", { exact: true });
  await expect(selector).toBeVisible();
  await selector.selectOption(SUBJECT_B);
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Apple Tactical Scope");
});

test("Notes opens an exact historical revision for independent review without discussion", async ({ page }) => {
  const writes = await mockJournal(page);
  const reads: string[] = [];
  page.on("request", request => { if (request.method() === "GET") reads.push(new URL(request.url()).pathname); });
  const exactRevision = "external_note_revision_historical_no_discussion";
  await page.route("**/api/console/api/note-desk", route => route.fulfill({ json: { data: { items: [{
    note_id: NOTE, note_revision_id: exactRevision, version: 2, title: "Standalone Moomoo note",
    instrument_id: INSTRUMENT, coverage: "FULL", observed_at: "2026-09-19T08:00:00Z", change: "USER_TEXT_CHANGED",
  }] } } }));
  await page.route(`**/api/console/api/observations/${exactRevision}/revision`, route => {
    expect(new URL(route.request().url()).searchParams.has("subject_id")).toBe(false);
    const historical = note("failed-full");
    return route.fulfill({ json: { data: { ...historical,
      identity: { ...historical.identity, title: "Exact historical standalone note" },
      revision: { ...historical.revision, note_revision_id: exactRevision, version: 2 },
      interpretation: null, review: null,
    } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByRole("link", { name: "Review This Note in Journal" }).click();
  const selected = page.getByRole("region", { name: "Selected Note" });
  await expect(selected.getByRole("heading", { name: "Exact historical standalone note" })).toBeVisible();
  await expect(selected).toContainText("v2");
  const source = selected.locator("summary").filter({ hasText: "Source & Attribution" });
  const original = selected.getByText("Review the operating evidence.", { exact: true });
  await expect(selected.locator("summary").first()).toHaveText("Source & Attribution");
  await expect(original).toBeVisible();
  await source.click();
  await expect(original).toBeHidden();
  await page.reload();
  await expect(selected.getByRole("heading", { name: "Exact historical standalone note" })).toBeVisible();
  await expect(original).toBeVisible();
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Reason")).toHaveValue("");
  expect(writes).toEqual([]);
  expect(reads.some(path => path.includes("/api/agent/"))).toBe(false);
  await dialog.getByLabel("Reason").fill("Reviewed directly from my Moomoo note.");
  await dialog.getByRole("button", { name: "Confirm & Record Independent Decision", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  const request = (writes[0].body.arguments as { request: Record<string, unknown> }).request;
  expect(request.external_note_revision_id).toBe(exactRevision);
  expect(writes[0].body.confirmation).toBe("research_memory_append");
});

for (const failure of ["missing", "mismatched"]) {
  test(`direct note review never substitutes latest when exact revision is ${failure}`, async ({ page }) => {
    const writes = await mockJournal(page);
    await page.route(`**/api/console/api/observations/${REVISION}/revision`, route => route.fulfill(failure === "missing"
      ? { status: 404, json: { detail: "Synthetic exact revision unavailable" } }
      : { json: { data: { ...note("failed-full"), revision: { ...note("failed-full").revision, note_revision_id: "wrong_revision" } } } }));
    await page.goto(`/decision-workbench?note_revision_id=${REVISION}#notes`);
    await expect(page.getByRole("button", { name: "Retry Exact Revision" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Selected Note" }).getByRole("heading", { name: "Apple Manual Source" })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("exact standalone note is readable without any Research Subject", async ({ page }) => {
  const writes = await mockJournal(page);
  await page.route("**/api/console/api/decision-workbench**", route => route.fulfill({ json: { ...workbench(false), selected_subject_id: null, subjects: [] } }));
  await page.route(`**/api/console/api/observations/${REVISION}/revision`, route => route.fulfill({ json: { data: { ...note("failed-full"), interpretation: null } } }));
  await page.goto(`/decision-workbench?note_revision_id=${REVISION}#notes`);
  await expect(page.getByRole("region", { name: "Selected Note" }).getByRole("heading", { name: "Apple Manual Source" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
});


test("direct note review loads notes scope and keeps Cycle read failures separate", async ({ page }) => {
  await mockJournal(page);
  const scopes: string[] = [];
  let failCycles = true;
  await page.route("**/api/console/api/decision-workbench?*", async route => {
    const scope = new URL(route.request().url()).searchParams.get("scope") ?? "full";
    scopes.push(scope);
    if (scope === "cycles" && failCycles) return route.fulfill({ status: 409, json: { detail: "Synthetic Cycle read failed" } });
    const value = workbench(false);
    return route.fulfill({ json: scope === "notes" ? {
      scope, selected_subject_id: value.selected_subject_id, subjects: value.subjects,
      accounts: value.accounts, partial_failures: [],
    } : { ...value, scope } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toBeVisible();
  expect(scopes.length).toBeGreaterThan(0);
  expect(scopes.every(scope => scope === "notes")).toBe(true);
  await page.getByRole("tab", { name: "Trade Cycles" }).click();
  await expect(page.getByRole("button", { name: "Retry Journal Read" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Trade Cycles", exact: true })).toHaveCount(0);
  failCycles = false;
  await page.getByRole("button", { name: "Retry Journal Read" }).click();
  await expect(page.getByRole("heading", { name: "Trade Cycles", exact: true })).toBeVisible();
  expect(scopes.at(-1)).toBe("cycles");
});

test("saved conclusion handoff reads exact complete text on demand and preserves an uncertain Decision request", async ({ page }) => {
  await mockJournal(page);
  const writes: Record<string, unknown>[] = [];
  const privateReads: number[] = [];
  const decisionId = "decision_conclusion";
  const priorFill = { provider: "schwab", account_ref: "account_existing", provider_transaction_id: "fill_prior",
    kind: "trade", instrument_id: INSTRUMENT, side: "BUY", price: "200", quantity: "2", currency: "USD",
    occurred_at: "2026-09-19T14:30:00Z" };
  const nextFill = { ...priorFill, account_ref: "account_unreviewed", provider_transaction_id: "fill_next" };
  let replayReads = 0;
  const executionWrites: Record<string, unknown>[] = [];
  await page.route("**/api/console/api/decision-workbench?*", route => route.fulfill({ json: {
    ...workbench(false), scope: new URL(route.request().url()).searchParams.get("scope"),
    transactions: envelope({ transactions: [priorFill, nextFill] }),
    activity_annotations: [{ ...priorFill, version: 1, status: "UNPLANNED", note: "Previous classification" }],
  } }));
  await page.route(`**/api/console/api/research/${SUBJECT_A}/decisions/${decisionId}/replay`, route => {
    replayReads++;
    return route.fulfill({ json: { data: { subject_id: SUBJECT_A, decision_id: decisionId, title: "Reviewed operating evidence",
      rationale: "Original 📝 conclusion.", cutoff: "2026-09-20T08:00:00Z", recorded_at: "2026-09-20T08:00:00Z",
      trade_plan_id: null, trade_plan_version: null, coverage: { trade_plan: "NOT_APPLICABLE" } } } });
  });
  await page.route("**/api/console/api/activity-annotations", route => {
    const body = route.request().postDataJSON();
    executionWrites.push(body);
    return route.fulfill({ json: { ...body, annotation_id: "activity_annotation_conclusion", version: 1,
      actor: "user", created_at: "2026-09-20T08:30:00Z" } });
  });
  await page.route(`**/api/console/api/observations/${REVISION}/revision?subject_id=${SUBJECT_A}`, route => route.fulfill({ json: { data: note("failed-full") } }));
  await page.route(`**/api/console/api/note-desk/${REVISION}?*`, route => {
    const offset = Number(new URL(route.request().url()).searchParams.get("text_offset")); privateReads.push(offset);
    return route.fulfill({ json: { data: { note_revision_id: REVISION, discussion_content: { journal_id: "journal_conclusion", note_revision_id: REVISION, authored_by: "user", text_offset: offset, text: offset === 0 ? "Original 📝 " : "conclusion.", next_text_offset: offset === 0 ? 11 : null } } } });
  });
  await page.route("**/api/console/api/tools/invoke", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { detail: "Synthetic uncertain Decision response" } });
  });
  const receiptReads: string[] = [];
  await page.route("**/api/console/api/investment-process/receipts/read", route => {
    const { request_id } = route.request().postDataJSON();
    receiptReads.push(request_id);
    const { request } = writes[0].arguments as { request: Record<string, unknown> };
    return route.fulfill({ json: { request_id, status: "RECORDED", receipt: {
      ...request, subject_id: SUBJECT_A, decision_id: decisionId,
      external_note_revision_id: receiptReads.length === 1 ? "external_note_revision_wrong" : REVISION,
    } } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}&note_revision_id=${REVISION}&conclusion_id=journal_conclusion#notes`);
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  expect(privateReads).toHaveLength(0); expect(writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "Read Conclusion for Decision" }).click();
  await expect(dialog.getByRole("button", { name: "Use as Decision Reason" })).toBeEnabled();
  expect(privateReads).toEqual([0, 11]);
  await dialog.getByRole("button", { name: "Use as Decision Reason" }).click();
  await expect(dialog.getByLabel("Reason")).toHaveValue(/Original 📝 conclusion/);
  await expect(dialog.getByRole("button", { name: "Use as Decision Reason" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Confirm & Record Independent Decision", exact: true }).click();
  await expect(dialog.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  await expect(dialog.getByLabel("Reason")).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Close Dialog", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  const checkReceipt = dialog.getByRole("button", { name: "Check Original Receipt", exact: true });
  await checkReceipt.click();
  await expect(dialog).toContainText("The original receipt could not be verified.");
  await expect(dialog.getByLabel("Reason")).toHaveValue(/Original 📝 conclusion/);
  await checkReceipt.click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(1);
  const request = (writes[0].arguments as { request: Record<string, unknown> }).request;
  expect(receiptReads).toEqual([request.idempotency_key, request.idempotency_key]);
  expect(request.external_note_revision_id).toBe(REVISION);
  expect(request.rationale).toContain("journal_conclusion");
  await page.getByRole("link", { name: "Review Related Fills", exact: true }).click();
  const panel = page.locator("#journal-panel-execution");
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  const fills = panel.getByRole("button", { name: "Review This Fill" });
  await fills.first().click();
  await expect(editor.getByLabel("Relationship")).toHaveValue("UNPLANNED");
  await expect(editor.getByLabel("Execution Note")).toHaveValue("Previous classification");
  await editor.getByRole("button", { name: "Close Fill Review" }).click();
  expect(replayReads).toBe(0);
  await fills.nth(1).click();
  await expect(editor.getByLabel("Original Decision")).toHaveValue(decisionId);
  await expect(editor.getByText("Original 📝 conclusion.", { exact: true })).toBeVisible();
  await expect(editor.getByText(/This Decision was recorded after the fill/)).toBeVisible();
  expect(executionWrites).toHaveLength(0);
  await editor.getByRole("button", { name: "Confirm Execution Review" }).click();
  await expect(panel.getByText(/Execution review saved/)).toBeVisible();
  expect(executionWrites).toHaveLength(1);
  expect(executionWrites[0]).toMatchObject({
    provider: nextFill.provider, account_ref: nextFill.account_ref, provider_transaction_id: nextFill.provider_transaction_id,
    decision_id: decisionId, subject_id: SUBJECT_A, trade_plan_id: null, trade_plan_version: null, expected_version: 0,
  });
});

test("conclusion handoff rejects another revision without changing an occupied reason", async ({ page }) => {
  const writes = await mockJournal(page);
  await page.route(`**/api/console/api/observations/${REVISION}/revision?subject_id=${SUBJECT_A}`, route => route.fulfill({ json: { data: note("failed-full") } }));
  await page.route(`**/api/console/api/note-desk/${REVISION}?*`, route => route.fulfill({ json: { data: { note_revision_id: REVISION, discussion_content: { journal_id: "journal_conclusion", note_revision_id: "another_revision", authored_by: "user", text_offset: 0, text: "Wrong source", next_text_offset: null } } } }));
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}&note_revision_id=${REVISION}&conclusion_id=journal_conclusion#notes`);
  await page.getByRole("button", { name: "Record Independent Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("Keep my current reason.");
  await dialog.getByRole("button", { name: "Read Conclusion for Decision" }).click();
  await expect(dialog.getByText(/complete saved conclusion could not be verified/)).toBeVisible();
  await expect(dialog.getByLabel("Reason")).toHaveValue("Keep my current reason.");
  expect(writes).toHaveLength(0);
});

test("authorized cached excerpt analysis is readable while formal source review stays gated", async ({ page }) => {
  const writes = await mockJournal(page, "summary-only");
  await page.route(/\/api\/console\/api\/observations(?:\?.*)?$/, route => route.fulfill({ json: { data: {
    external_notes: [{ ...note("summary-only"), interpretation: {
      status: "SUCCEEDED", schema_version: "note_excerpt_v1",
      payload: { material_change_summary: "Latest cached source plan", missing_evidence: ["Source ends before the full history."] },
    } }], observation_sources: [], review_workflow_enabled: true,
  } } }));
  await page.goto(`/decision-workbench?subject_id=${SUBJECT_A}#notes`);
  const analysis = page.getByRole("region", { name: "Cached Excerpt Analysis" });
  await expect(analysis).toContainText("Latest cached source plan");
  await expect(analysis).toContainText("Source ends before the full history.");
  await expect(page.getByRole("button", { name: "Record Independent Decision", exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
});
