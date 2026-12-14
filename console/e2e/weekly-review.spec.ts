import { expect, test, type Page } from "@playwright/test";
const href = "/research?subject_id=case_synthetic&section=thesis&revision_id=rev_exact";
const noteRevision = "external_note_revision_019ff000-0000-7000-8000-000000000004";
const data = { as_of: "2026-09-15T01:00:00Z", week_start: "2026-09-14T00:00:00+08:00", week_end: "2026-09-21T00:00:00+08:00", timezone: "Asia/Shanghai",
  confirmed_views: [{ subject_id: "case_synthetic", subject_title: "Synthetic Subject", thesis_id: "thesis_synthetic", revision_id: "rev_exact", revision_no: 2, confirmed_at: "2026-09-15T00:00:00Z", kind: "CHANGED", before_statement: "Synthetic prior statement", after_statement: "Synthetic confirmed statement", changed_fields: ["statement"], href }],
  decisions: [{ subject_id: "case_synthetic", subject_title: "Synthetic Subject", decision_id: "decision_wait", decision_type: "no_action", title: "Wait for evidence", rationale: "Synthetic review remains open", recorded_at: "2026-09-15T00:00:00Z", review_due_at: null, href: "/research?subject_id=case_synthetic&section=evidence&decision_id=decision_wait" }],
  open_questions: [{ subject_id: "case_synthetic", question_id: "question_synthetic", text: "What evidence changes this view?", asked_at: "2026-09-01T00:00:00Z", status: "OPEN", href: "/research?subject_id=case_synthetic&section=thesis&question_id=question_synthetic&question_version=2" }],
  due_groups: [], unresolved_groups: [], coverage: { CONFIRMED_VIEWS: "COMPLETE", TODAY: "COMPLETE" }, warnings: [] as string[] };
async function setup(page: Page, partial = false) {
  const writes: string[] = []; const reads: string[] = [];
  await page.route("**/api/console/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (route.request().method() !== "GET") { writes.push(path); return route.fulfill({ status: 403, json: { detail: "Unexpected write" } }); }
    reads.push(path);
    if (path === "/api/research") return route.fulfill({ json: { subjects: [{
      subject: { subject_id: "case_synthetic", subject_type: "company", title: "Synthetic Subject", status: "active", primary_instrument_id: "equity:US:AAPL" },
      state: { ok: true, data: {
        theses: [{ thesis_id: "thesis_synthetic", title: "Current Thesis", role: "primary", status: "active" }],
        latest_revisions: [{ thesis_id: "thesis_synthetic", revision_id: "rev_new", revision_no: 3, statement: "Newer Thesis statement" }],
        open_questions: [{ ...data.open_questions[0], version: 2 }, { ...data.open_questions[0], question_id: "question_other", text: "Different question", version: 1 }],
      } },
    }] } });
    if (path.endsWith("/thesis-revisions/rev_exact")) return route.fulfill({ json: { data: {
      ...data.confirmed_views[0], confirmed_by: "user", statement: "Exact older statement", rationale: "Exact older rationale",
      rating: "WATCH", confidence_band: "MEDIUM", invalidation_check_note: "Exact recorded check",
      proposed_at: "2026-09-14T23:00:00Z",
      assumptions: [{ statement: "Original premise", basis: "Original basis", falsifiability: "Original falsifier" }],
      invalidations: [{ description: "Original condition", observable: "Original trigger", severity: "hard" }],
      source_note: { revision_id: noteRevision, instrument_id: "equity:US:AAPL", candidate_id: "run_synthetic" },
    } } });
    if (path.endsWith("/thesis-revisions/rev_new")) return route.fulfill({ json: { data: {
      ...data.confirmed_views[0], revision_id: "rev_new", revision_no: 3, statement: "Current confirmed statement",
      supersedes_revision_no: 2, previous_revision_id: "rev_exact",
      assumptions: [{ statement: "New premise", basis: "New basis", falsifiability: "New falsifier" }],
      invalidations: [],
    } } });
    if (path === `/api/note-desk/${noteRevision}`) return route.fulfill({ json: { data: {
      note_revision_id: noteRevision, coverage: "FULL", instrument_id: "equity:US:AAPL",
      observed_at: "2026-09-14T21:00:00Z",
      content: { block_index: 0, text_offset: 0, text: "Original note for v2.", speaker_kind: "USER" },
    } } });
    if (path.endsWith("/decisions/decision_wait/replay")) return route.fulfill({ json: { data: {
      ...data.decisions[0], cutoff: data.decisions[0].recorded_at, coverage: {}, revisions: [],
    } } });
    if (path.endsWith("/evidence-links")) return route.fulfill({ json: { data: {
      subject_id: "case_synthetic", decisions: [{ decision_id: "decision_other", title: "Newer Decision" }], coverage: { decisions: "PARTIAL" },
    } } });
    if (path === "/api/weekly-review") return route.fulfill({ json: { data: partial ? { ...data, confirmed_views: [], coverage: { CONFIRMED_VIEWS: "UNAVAILABLE", TODAY: "COMPLETE" }, warnings: ["CONFIRMED_VIEWS_SOURCE_UNAVAILABLE"] } : data } });
    return route.fulfill({ json: {} });
  });
  return { reads, writes };
}
async function openWeekly(page: Page) {
  await page.goto("/");
  const tab = page.getByRole("tab", { name: "每周回顾", exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
  return page.locator("#weekly-review");
}
test("weekly review exposes exact differences and scoped links with only durable GETs", async ({ page }) => {
  const api = await setup(page); const card = await openWeekly(page);
  await expect(card.getByRole("heading", { name: "周度复核", exact: true })).toBeVisible();
  await expect(card.getByText(/Asia\/Shanghai/)).toBeVisible();
  await expect(card.getByText("Synthetic confirmed statement", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "打开已确认修订" })).toHaveAttribute("href", href);
  await card.getByText("精确修订差异", { exact: true }).click();
  await expect(card.getByText("之前： Synthetic prior statement", { exact: true })).toBeVisible();
  await expect(card.getByText("之后： Synthetic confirmed statement", { exact: true })).toBeVisible();
  await expect(card.getByText("What evidence changes this view?", { exact: true })).toBeVisible();
  await expect(card.getByText("Wait for evidence", { exact: false })).not.toBeVisible();
  await card.getByText("已记录决策 · 1", { exact: true }).click();
  await expect(card.getByText("不行动", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "刷新周度复核" }).click();
  await expect.poll(() => api.reads.filter((path) => path === "/api/weekly-review").length).toBe(2);
  await card.getByRole("link", { name: "打开已确认修订" }).click();
  const thesis = page.locator("#research-panel-thesis");
  await expect(thesis.getByRole("heading", { name: "确认投资判断修订" })).toBeVisible();
  await expect(thesis.getByText("Exact older rationale", { exact: true })).toBeVisible();
  await expect(thesis.getByText("Newer Thesis statement", { exact: true })).toBeVisible();
  await thesis.locator("summary").filter({ hasText: "已确认假设" }).press("Enter");
  await expect(thesis.getByText("Original basis", { exact: true })).toBeVisible();
  await expect(thesis.getByText("Original falsifier", { exact: true })).toBeVisible();
  await thesis.locator("summary").filter({ hasText: "已确认的失效条件" }).press("Enter");
  await expect(thesis.getByText("Original trigger", { exact: true })).toBeVisible();
  expect(api.reads).not.toContain(`/api/note-desk/${noteRevision}`);
  await thesis.locator("summary").filter({ hasText: "阅读笔记原文" }).press("Enter");
  await expect(thesis.getByText("Original note for v2.", { exact: true })).toBeVisible();
  await thesis.getByRole("button", { name: "读取已确认版本" }).click();
  await expect(thesis.getByText("Current confirmed statement", { exact: true })).toBeVisible();
  await expect(thesis.getByText("Original basis", { exact: true })).toHaveCount(0);
  await expect(thesis.getByText("Original trigger", { exact: true })).toHaveCount(0);
  await thesis.locator("summary").filter({ hasText: "已确认假设" }).press("Enter");
  await expect(thesis.getByText("New basis", { exact: true })).toBeVisible();
  await expect(thesis.getByText("阅读笔记原文", { exact: true })).toHaveCount(0);
  await thesis.getByRole("button", { name: "阅读前次修订" }).click();
  await expect(thesis.getByText("Exact older rationale", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(thesis.getByText("Current confirmed statement", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(thesis.getByText("Exact older rationale", { exact: true })).toBeVisible();
  await page.goBack();
  await card.getByRole("link", { name: "打开研究问题" }).click();
  await expect(page.locator("#question-question_synthetic")).toBeFocused();
  await page.goBack();
  await card.getByText("已记录决策 · 1", { exact: true }).click();
  await card.getByRole("link", { name: "开放决策回放" }).click();
  const replay = page.locator("#research-decision-replay");
  await expect(replay.getByRole("combobox", { name: "已复核决策" })).toHaveValue("decision_wait");
  await expect(replay.getByText("Wait for evidence", { exact: true })).toBeVisible();
  expect(api.writes).toEqual([]);
});
test("missing weekly source is explicit instead of an all-clear result", async ({ page }) => {
  await setup(page, true); const card = await openWeekly(page);
  await expect(card.getByText(/部分来源不完整或不可用/)).toBeVisible();
  await expect(card.getByText(/本周可用记录中无确认的投资判断修订/)).toHaveCount(0);
});
