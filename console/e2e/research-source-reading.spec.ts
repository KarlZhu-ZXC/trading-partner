import { expect, test, type Page } from "@playwright/test";

const SUFFIX = "00000000-0000-7000-8000-000000000099";
const SUBJECT = `case_${SUFFIX}`, THESIS = `thesis_${SUFFIX}`, REVISION = `rev_${SUFFIX}`;
const OBSERVATION = { kind: "OBSERVATION", source_id: `external_note_revision_${SUFFIX}` };
const EVIDENCE = { kind: "EVIDENCE", source_id: `evidence_${SUFFIX}` };
const AT = "2026-10-10T00:00:00Z";
const PRIVATE_PASSAGE = "Synthetic private source passage";

async function setup(page: Page, options: { failFirst?: boolean; delayed?: boolean } = {}) {
  const reads: URL[] = [], writes: string[] = [];
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const sources = [OBSERVATION, EVIDENCE].map((source) => ({ source, title: source.kind === "OBSERVATION" ? "Synthetic attributed note" : "Synthetic filing", origin: "Synthetic", fact_at: AT, recorded_at: AT, warning_codes: [] }));
  await page.route("**/api/console/api/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (path === "/api/session") return json({ token: "synthetic-session-token-0000000000000000" });
    if (request.method() !== "GET") { writes.push(path); return json({}); }
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (path === "/api/research") return json({ subjects: [{ subject: { subject_id: SUBJECT, subject_type: "company", title: "Synthetic Source Reader", summary: "Synthetic scope", primary_instrument_id: "equity:US:SYNTH", status: "active", created_at: AT, updated_at: AT, topic_tags: [], linked_subject_ids: [] }, state: { ok: true, data: { theses: [{ thesis_id: THESIS, title: "Synthetic thesis", status: "active", role: "primary", current_revision_no: 1 }], latest_revisions: [{ thesis_id: THESIS, revision_id: REVISION, revision_no: 1, statement: "Synthetic assumption" }], assumptions: [], invalidations: [], open_questions: [], watchlist_items: [], pending_candidates: [], trade_plan_versions: [] } } }] });
    if (path.endsWith("/evidence-links")) return json({ data: { subject_id: SUBJECT, as_of: AT, sources, sources_has_more: false, impacts: [{ impact_id: `impact_${SUFFIX}`, version: 2, subject_id: SUBJECT, thesis_id: THESIS, thesis_revision_id: REVISION, assumption_id: "synthetic_assumption", source: OBSERVATION, stance: "uncertain", rationale: "Saved synthetic association retained", state: "ACTIVE", confirmed_at: AT, confirmed_by: "user", source_available: true }], impact_history: [], impacts_has_more: false, targets: [{ thesis_id: THESIS, thesis_revision_id: REVISION, revision_no: 1, thesis_title: "Synthetic thesis", assumption_id: "synthetic_assumption", statement: "Synthetic assumption", is_current: true }], decisions: [], coverage: { sources: "COMPLETE", impacts: "COMPLETE", impact_history: "COMPLETE" } } });
    if (path.endsWith("/evidence-source")) {
      reads.push(url);
      if (options.failFirst && reads.length === 1) return json({ detail: "Exact source unavailable" }, 409);
      if (options.delayed && reads.length === 1) await waiting;
      const block = Number(url.searchParams.get("block_index")), offset = Number(url.searchParams.get("text_offset"));
      const source = url.searchParams.get("kind") === "EVIDENCE" ? EVIDENCE : OBSERVATION;
      return json({ data: { subject_id: SUBJECT, source, as_of: AT, metadata: sources.find((item) => item.source.kind === source.kind), author: source.kind === "OBSERVATION" ? "NAMED_PERSON" : null, recorded_by: source.kind === "EVIDENCE" ? "user" : null, block_count: 2, content: { label: "Observation passage", block_index: block, text_offset: offset, text: block ? "Second attributed block" : offset ? "Exact continuation" : PRIVATE_PASSAGE, speaker_label: "Synthetic quoted speaker", offset_basis: "REDACTED_DISPLAY_TEXT", next_text_offset: block === 0 && offset === 0 ? 6000 : null, next_block_index: block === 0 && offset > 0 ? 1 : null, content_redacted: false }, warning_codes: ["SOURCE_ATTRIBUTION_REQUIRES_REVIEW"] } });
    }
    return json({});
  });
  await page.goto(`/research#subject-${SUBJECT}`);
  await page.getByRole("tab", { name: "Evidence", exact: true }).click();
  const panel = page.locator("#research-section-evidence-impact");
  await panel.getByRole("button", { name: "Link Evidence to Thesis" }).click();
  const draft = panel.getByRole("region", { name: "Create Evidence Impact" });
  await draft.getByLabel("Thesis Revision and Assumption").selectOption({ index: 1 });
  await draft.getByLabel("Evidence Source").selectOption({ index: 1 });
  await draft.getByLabel("Rationale").fill("My unsaved synthetic rationale");
  return { panel, draft, reads, writes, release: () => release?.() };
}

test("source reading is explicit, exactly paged and leaves association drafts unchanged", async ({ page }) => {
  const api = await setup(page);
  expect(api.reads).toHaveLength(0);
  await api.draft.getByRole("button", { name: "Read Source", exact: true }).click();
  await expect(api.draft.getByText(PRIVATE_PASSAGE, { exact: true })).toBeVisible();
  await expect(api.draft.getByText("NAMED_PERSON · Synthetic quoted speaker", { exact: true })).toBeVisible();
  await api.draft.getByRole("button", { name: "Next Passage" }).click();
  await expect(api.draft.getByText("Exact continuation", { exact: true })).toBeVisible();
  expect(api.reads[1].searchParams.get("text_offset")).toBe("6000");
  await api.draft.getByRole("button", { name: "Next Passage" }).click();
  await expect(api.draft.getByText("Second attributed block", { exact: true })).toBeVisible();
  expect(api.reads[2].searchParams.get("block_index")).toBe("1");
  expect(api.reads[2].searchParams.get("text_offset")).toBe("0");
  expect(api.reads.every((url) => url.searchParams.get("source_id") === OBSERVATION.source_id && url.searchParams.get("as_of") === AT)).toBe(true);
  await expect(api.draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic rationale");
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain(PRIVATE_PASSAGE);
  expect(storage).not.toContain("My unsaved synthetic rationale");
  expect(api.writes).toEqual([]);
  await page.reload();
  await expect(page.getByText(PRIVATE_PASSAGE, { exact: true })).toHaveCount(0);
  expect(api.reads).toHaveLength(3);
});

test("read failures retain draft and saved link; retry only repeats the read", async ({ page }) => {
  const api = await setup(page, { failFirst: true });
  await api.draft.getByRole("button", { name: "Read Source", exact: true }).click();
  await expect(api.draft.getByRole("alert")).toContainText("Your draft and saved links are retained");
  await expect(api.panel.getByText("Saved synthetic association retained", { exact: true }).first()).toBeVisible();
  await expect(api.draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic rationale");
  await api.draft.getByRole("button", { name: "Retry Source Read" }).click();
  await expect(api.draft.getByText(PRIVATE_PASSAGE, { exact: true })).toBeVisible();
  expect(api.reads[0].toString()).toBe(api.reads[1].toString());
  expect(api.writes).toEqual([]);
});

test("changing selected source hides and rejects a late private response", async ({ page }) => {
  const api = await setup(page, { delayed: true });
  await api.draft.getByRole("button", { name: "Read Source", exact: true }).click();
  await expect.poll(() => api.reads.length).toBe(1);
  await api.draft.getByLabel("Evidence Source").selectOption({ index: 2 });
  api.release();
  await expect(api.draft.getByRole("button", { name: "Read Source", exact: true })).toBeVisible();
  await expect(api.draft.getByText(PRIVATE_PASSAGE, { exact: true })).toHaveCount(0);
  await expect(api.draft.getByLabel("Rationale")).toHaveValue("My unsaved synthetic rationale");
  expect(api.reads).toHaveLength(1);
  expect(api.writes).toEqual([]);
});
