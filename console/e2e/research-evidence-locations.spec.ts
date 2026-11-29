import { expect, test, type Page } from "@playwright/test";

const SUBJECT = "case_00000000-0000-7000-8000-000000000081", OTHER = "case_00000000-0000-7000-8000-000000000082";
const THESIS = "thesis_00000000-0000-7000-8000-000000000083", REVISION = "revision_00000000-0000-7000-8000-000000000084";
const AT = "2026-10-12T00:00:00Z", LATER = "2026-10-13T00:00:00Z", SAVED_AT = "2026-10-10T00:00:00Z", HISTORY_AT = "2026-10-09T00:00:00Z";
const OBS = { kind: "OBSERVATION", source_id: "external_note_revision_00000000-0000-7000-8000-000000000085" };
const EVIDENCE = { kind: "EVIDENCE", source_id: "evidence_00000000-0000-7000-8000-000000000086" };
const locator = (ordinal: number) => ({ kind: "OBSERVATION_BLOCK", fingerprint: ordinal.toString(16).padStart(64, "0"), block_ordinal: ordinal, path: [], field: null });
const FIELD = { kind: "EVIDENCE_FIELD", fingerprint: "f".repeat(64), block_ordinal: null, path: ["metrics", 0, "margin"], field: null };
const SYNTHETIC_TEXT = "Synthetic private field body";
type Body = Record<string, unknown>;

async function fixture(page: Page, options: { failRead?: boolean; lateCatalog?: boolean; failWrite?: boolean } = {}) {
  const reads: { path: string; body: Body }[] = [], writes: Body[] = [];
  let asOf = AT, release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const sources = [OBS, EVIDENCE].map((source) => ({ source, title: `Synthetic ${source.kind}`, origin: "Synthetic", fact_at: HISTORY_AT, recorded_at: HISTORY_AT, warning_codes: [] }));
  const target = { thesis_id: THESIS, thesis_revision_id: REVISION, revision_no: 1, thesis_title: "Synthetic thesis", assumption_id: "synthetic_assumption", statement: "Synthetic premise", is_current: true };
  const impact = { impact_id: "impact_synthetic", version: 2, subject_id: SUBJECT, thesis_id: THESIS, thesis_revision_id: REVISION, assumption_id: target.assumption_id, source: OBS, stance: "supports", rationale: "Saved synthetic interpretation", state: "ACTIVE", confirmed_at: SAVED_AT, confirmed_by: "user", source_locator: locator(7), source_reviewed_as_of: SAVED_AT, source_available: true };
  const state = { theses: [{ thesis_id: THESIS, title: "Synthetic thesis", status: "active", role: "primary", current_revision_no: 1 }], latest_revisions: [{ thesis_id: THESIS, revision_id: REVISION, revision_no: 1, statement: target.statement }], assumptions: [], invalidations: [], open_questions: [], watchlist_items: [], trade_plan_versions: [], pending_candidates: [{ candidate_id: "run_synthetic", subject_id: SUBJECT, kind: "evidence_impact", status: "proposed", proposed_at: SAVED_AT, proposed_by: "user", confirmation_mode: "strict_review", payload: { kind: "evidence_impact", action: "create", thesis_revision_id: REVISION, assumption_id: target.assumption_id, source: EVIDENCE, source_locator: FIELD, source_reviewed_as_of: SAVED_AT, stance: "uncertain", rationale: "Synthetic proposed interpretation" } }] };
  const subject = (id: string) => ({ subject_id: id, subject_type: "company", title: id === SUBJECT ? "Synthetic Location Subject" : "Other Synthetic Subject", summary: "Synthetic scope", primary_instrument_id: "equity:US:SYNTH", status: "active", created_at: HISTORY_AT, updated_at: AT, topic_tags: [], linked_subject_ids: [] });
  await page.route("**/api/console/api/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (path === "/api/session") return json({ token: "synthetic-session-token-0000000000000000" });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (path === "/api/research") return json({ subjects: [SUBJECT, OTHER].map((id) => ({ subject: subject(id), state: { ok: true, data: state } })) });
    if (path === `/api/research/${SUBJECT}` || path === `/api/research/${OTHER}`) return json({ subject: subject(path.endsWith(OTHER) ? OTHER : SUBJECT), state: { ok: true, data: state } });
    if (path.endsWith("/evidence-links")) return json({ data: { subject_id: path.includes(OTHER) ? OTHER : SUBJECT, as_of: asOf, sources, sources_has_more: false, impacts: [impact], impact_history: [{ ...impact, version: 1, source_locator: locator(2), source_reviewed_as_of: HISTORY_AT, confirmed_at: HISTORY_AT }], impacts_has_more: false, targets: [target], decisions: [], coverage: { sources: "COMPLETE", impacts: "COMPLETE", impact_history: "COMPLETE" } } });
    if (path.endsWith("/evidence-locations")) {
      const body = request.postDataJSON() as Body; reads.push({ path, body });
      if (options.lateCatalog && reads.length === 1) await waiting;
      const offset = body.offset as number, source = body.source as typeof OBS;
      const entries = source.kind === "OBSERVATION" ? Array.from({ length: 21 }, (_, index) => ({ locator: locator(index + 23), label: `Original block ${index + 23}` })) : [{ locator: FIELD, label: "Margin field" }];
      return json({ data: { subject_id: SUBJECT, source, as_of: body.as_of, offset, has_more: offset + 20 < entries.length, items: entries.slice(offset, offset + 20).map((item) => ({ ...item, preview: "Synthetic bounded preview", author: source.kind === "OBSERVATION" ? "NAMED_PERSON" : null, recorded_by: source.kind === "EVIDENCE" ? "user" : null, warning_codes: [] })), warning_codes: ["BOUNDED_CATALOG"] } });
    }
    if (path.endsWith("/evidence-location")) {
      const body = request.postDataJSON() as Body; reads.push({ path, body });
      if (options.failRead) { options.failRead = false; return json({ detail: "Exact field unavailable" }, 409); }
      return json({ data: { subject_id: SUBJECT, source: body.source, as_of: body.as_of, source_locator: body.source_locator, author: "NAMED_PERSON", recorded_by: null, block_count: 1, content: { label: "Exact stored field", block_index: 0, text: body.text_offset ? "Synthetic continuation" : SYNTHETIC_TEXT, text_offset: body.text_offset, next_text_offset: body.text_offset ? null : 6000, next_block_index: null, offset_basis: "REDACTED_DISPLAY_TEXT", content_redacted: true }, warning_codes: [] } });
    }
    if (request.method() === "POST") { writes.push(request.postDataJSON() as Body); return options.failWrite ? json({ result: { ok: false, errors: [{ code: "VERSION_CONFLICT", message: "Synthetic stale version" }] } }) : json({ result: { ok: true, data: { candidate_id: "run_new_synthetic" } } }); }
    return json({});
  });
  await page.goto(`/research#subject-${SUBJECT}`);
  return { reads, writes, newerSnapshot: () => { asOf = LATER; }, release: () => release?.() };
}
async function openDraft(page: Page) {
  await page.getByRole("tab", { name: "Evidence", exact: true }).click();
  const panel = page.locator("#research-section-evidence-impact");
  await panel.getByRole("button", { name: "Link Evidence to Thesis" }).click();
  const draft = panel.getByRole("region", { name: "Create Evidence Impact" });
  await draft.getByLabel("Thesis Revision and Assumption").selectOption({ index: 1 });
  await draft.getByLabel("Evidence Source").selectOption({ index: 1 });
  await draft.getByLabel("Rationale").fill("My unsaved synthetic interpretation");
  return { panel, draft };
}
function payload(write: Body) { return ((write.arguments as Body).request as Body).payload as Body; }

test("reading fields alone keeps whole-source default; explicit selection freezes original ordinal and cutoff", async ({ page }) => {
  const api = await fixture(page), { panel, draft } = await openDraft(page);
  expect(api.reads).toEqual([]); expect(api.writes).toEqual([]);
  await draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await draft.getByRole("button", { name: "Next Fields", exact: true }).click();
  const item = draft.getByRole("article", { name: "Original block 43" });
  await item.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(item.getByText(SYNTHETIC_TEXT, { exact: true })).toBeVisible();
  await item.getByRole("button", { name: "Next Field Passage" }).click();
  await expect(item.getByText("Synthetic continuation", { exact: true })).toBeVisible();
  expect(api.reads.at(-1)?.body).toMatchObject({ source_locator: locator(43), text_offset: 6000, as_of: AT });
  await expect(draft.getByText("Reference scope: whole source.", { exact: true })).toBeVisible();
  await item.getByRole("button", { name: "Use This Field" }).click();
  api.newerSnapshot(); await panel.getByRole("button", { name: "Refresh Evidence Links" }).click();
  await expect(draft.getByRole("region", { name: "Selected Source Location" })).toContainText("Original observation block 43");
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain(SYNTHETIC_TEXT); expect(storage).not.toContain("My unsaved synthetic interpretation"); expect(page.url()).not.toContain(locator(43).fingerprint);
  await draft.getByRole("button", { name: "Propose Candidate" }).click();
  await expect(panel.getByText("Candidate proposal created", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(1); expect(payload(api.writes[0])).toMatchObject({ action: "create", source: OBS, source_locator: locator(43), source_reviewed_as_of: AT });
  expect(api.writes[0].tool_name).toBe("research_judgment_propose");
});

test("read and write failure preserve selected location; changing source clears it; cancelled navigation preserves hash and draft", async ({ page }) => {
  const api = await fixture(page, { failRead: true, failWrite: true }), { panel, draft } = await openDraft(page);
  await draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await draft.getByRole("article", { name: "Original block 23" }).getByRole("button", { name: "Use This Field" }).click();
  const selected = draft.getByRole("region", { name: "Selected Source Location" });
  await selected.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(selected.getByRole("alert")).toContainText("retained");
  await selected.getByRole("button", { name: "Retry Field Read" }).click();
  await expect(selected.getByText(SYNTHETIC_TEXT, { exact: true })).toBeVisible();
  await draft.getByRole("button", { name: "Propose Candidate" }).click();
  await expect(panel.getByRole("alert")).toContainText("VERSION_CONFLICT");
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await expect(selected).toContainText("Original observation block 23");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("option", { name: /Other Synthetic Subject/ }).click();
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT}$`));
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await page.getByRole("button", { name: "Create Research Subject", exact: true }).click();
  const editor = page.locator(".research-editor-card");
  await editor.getByLabel("Research Subject Type").selectOption("theme");
  await editor.getByLabel(/^\*?\s*Title$/).fill("Synthetic new theme");
  await editor.getByLabel(/^\*?\s*Summary$/).fill("Synthetic summary");
  page.once("dialog", (dialog) => dialog.dismiss());
  await editor.getByRole("button", { name: "Create Research Subject", exact: true }).click();
  expect(api.writes).toHaveLength(1);
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT}$`));
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await draft.getByLabel("Evidence Source").selectOption({ index: 2 });
  await expect(draft.getByText("Reference scope: whole source.", { exact: true })).toBeVisible();
  await expect(draft.getByText(SYNTHETIC_TEXT, { exact: true })).toHaveCount(0);
  await draft.getByRole("button", { name: "Propose Candidate" }).click();
  await expect.poll(() => api.writes.length).toBe(2);
  expect(payload(api.writes[1])).not.toHaveProperty("source_locator"); expect(payload(api.writes[1])).not.toHaveProperty("source_reviewed_as_of");
  expect(((api.writes[1].arguments as Body).request as Body).idempotency_key).not.toBe(((api.writes[0].arguments as Body).request as Body).idempotency_key);
});

test("saved impact, history and pending Candidate reopen their saved cutoff; revise retains and retract omits location", async ({ page }) => {
  const api = await fixture(page);
  const candidate = page.locator(".research-candidate").first();
  await expect(candidate).toContainText('Evidence field path: ["metrics",0,"margin"]');
  await candidate.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(candidate.getByText(SYNTHETIC_TEXT, { exact: true })).toBeVisible();
  expect(api.reads.at(-1)?.body).toMatchObject({ source: EVIDENCE, source_locator: FIELD, as_of: SAVED_AT });
  await page.getByRole("tab", { name: "Evidence", exact: true }).click();
  const panel = page.locator("#research-section-evidence-impact"), saved = panel.locator("article.research-selection-item").last();
  await saved.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(saved.getByText(SYNTHETIC_TEXT, { exact: true })).toBeVisible();
  expect(api.reads.at(-1)?.body).toMatchObject({ source_locator: locator(7), as_of: SAVED_AT });
  await saved.getByText("Review History", { exact: true }).click();
  const history = saved.getByRole("listitem");
  await history.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(history.getByText(SYNTHETIC_TEXT, { exact: true })).toBeVisible();
  expect(api.reads.at(-1)?.body).toMatchObject({ source_locator: locator(2), as_of: HISTORY_AT });
  await saved.getByRole("button", { name: "Revise", exact: true }).click();
  await panel.getByRole("region", { name: "Revise Evidence Impact" }).getByRole("button", { name: "Propose Candidate" }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  expect(payload(api.writes[0])).toMatchObject({ action: "revise", expected_version: 2, source_locator: locator(7), source_reviewed_as_of: SAVED_AT });
  await saved.getByRole("button", { name: "Retract", exact: true }).click();
  const retract = panel.getByRole("region", { name: "Retract Evidence Impact" });
  await retract.getByLabel("Rationale").fill("Synthetic retract reason");
  await retract.getByRole("button", { name: "Propose Candidate" }).click();
  await expect.poll(() => api.writes.length).toBe(2);
  expect(payload(api.writes[1])).toEqual({ kind: "evidence_impact", action: "retract", impact_id: "impact_synthetic", expected_version: 2, rationale: "Synthetic retract reason" });
  expect(api.writes.every((write) => write.tool_name === "research_judgment_propose")).toBe(true);
});

test("changing source aborts late catalogs without replacing draft or selecting a location", async ({ page }) => {
  const api = await fixture(page, { lateCatalog: true }), { draft } = await openDraft(page);
  await draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await expect.poll(() => api.reads.length).toBe(1);
  await draft.getByLabel("Evidence Source").selectOption({ index: 2 }); api.release();
  await expect(draft.getByRole("article", { name: "Original block 23" })).toHaveCount(0);
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await expect(draft.getByText("Reference scope: whole source.", { exact: true })).toBeVisible();
  expect(api.writes).toEqual([]);
});


test("browser Back and Forward cancellation retain the field draft and Next history state", async ({ page }) => {
  const api = await fixture(page);
  await page.goto("/portfolio");
  await page.getByRole("link", { name: "Research", exact: true }).click();
  const { draft } = await openDraft(page);
  await draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await draft.getByRole("article", { name: "Original block 23" }).getByRole("button", { name: "Use This Field" }).click();
  const draftUrl = page.url();
  const originalState = await page.evaluate(() => JSON.stringify(history.state));
  let dialogs = 0;
  const decline = async (dialog: import("@playwright/test").Dialog) => { await dialog.dismiss(); dialogs += 1; };
  page.on("dialog", decline);
  await page.evaluate(() => history.back());
  await expect.poll(() => dialogs).toBe(1);
  await expect(page).toHaveURL(draftUrl);
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await expect(draft.getByRole("region", { name: "Selected Source Location" })).toContainText("Original observation block 23");
  expect(await page.evaluate(() => JSON.stringify(history.state))).toBe(originalState);
  await draft.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("link", { name: "Portfolio", exact: true }).click();
  await expect(page).toHaveURL(/\/portfolio$/);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(draftUrl);
  const next = await openDraft(page);
  await next.draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await next.draft.getByRole("article", { name: "Original block 23" }).getByRole("button", { name: "Use This Field" }).click();
  await page.evaluate(() => history.forward());
  await expect.poll(() => dialogs).toBe(2);
  await expect(page).toHaveURL(draftUrl);
  await expect(next.draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await expect(next.draft.getByRole("region", { name: "Selected Source Location" })).toContainText("Original observation block 23");
  page.off("dialog", decline);
  page.once("dialog", (dialog) => dialog.accept());
  await page.evaluate(() => history.forward());
  await expect(page).toHaveURL(/\/portfolio$/);
  expect(api.writes).toEqual([]);
});


test("legacy browser history fallback preserves draft and Next state before router restoration", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined, configurable: true }));
  const api = await fixture(page);
  await page.goto("/portfolio");
  await page.getByRole("link", { name: "Research", exact: true }).click();
  const { draft } = await openDraft(page);
  await draft.getByRole("button", { name: "Inspect Source Fields" }).click();
  await draft.getByRole("article", { name: "Original block 23" }).getByRole("button", { name: "Use This Field" }).click();
  const originalUrl = page.url(), originalState = await page.evaluate(() => JSON.stringify(history.state));
  let dialogs = 0;
  page.once("dialog", async (dialog) => { dialogs++; await dialog.dismiss(); });
  await page.evaluate(() => history.back());
  await expect.poll(() => dialogs).toBe(1);
  await expect(page).toHaveURL(originalUrl);
  await expect(draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic interpretation");
  await expect(draft.getByRole("region", { name: "Selected Source Location" })).toContainText("Original observation block 23");
  expect(await page.evaluate(() => JSON.stringify(history.state))).toBe(originalState);
  page.once("dialog", (dialog) => dialog.accept());
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/portfolio$/);
  expect(api.writes).toEqual([]);
});
