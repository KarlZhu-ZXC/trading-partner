import { expect, test, type Page } from "@playwright/test";

const A = "case_synthetic_library_a";
const B = "case_synthetic_library_b";
const AT = "2026-09-01T00:00:00Z";

async function mockLibrary(page: Page, blockFirst = false) {
  const details: string[] = [];
  const evidence: string[] = [];
  const writes: string[] = [];
  let libraries = 0;
  let fail = false;
  let release: (() => void) | undefined;
  const blocked = blockFirst ? new Promise<void>((resolve) => { release = resolve; }) : null;
  const subject = (id: string) => ({
    subject_id: id, title: id === A ? "First Synthetic Subject" : "Second Synthetic Subject",
    subject_type: "theme", summary: `Scope for ${id}`, status: "active", primary_instrument_id: null,
    topic_tags: [], linked_subject_ids: [], created_at: AT, updated_at: AT,
  });
  await page.route("**/api/console/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/console", "");
    if (route.request().method() !== "GET") {
      writes.push(path);
      return route.fulfill({ status: 403, json: { detail: "Unexpected synthetic write" } });
    }
    if (path === "/api/research") {
      const scope = url.searchParams.get("scope");
      if (scope === "library") {
        libraries += 1;
        return route.fulfill({ json: { scope, subjects: [A, B].map((id) => ({
          subject: subject(id), summary: { thesis_count: 0, available: true,
            search_text: `${subject(id).title} ${id === A ? "high margin conviction" : "cash durability"}` },
        })) } });
      }
      expect(scope).toBe("subject");
      const id = url.searchParams.get("subject_id") ?? "";
      details.push(id);
      if (id === A && blocked) await blocked;
      if (fail) return route.fulfill({ status: 500, json: { detail: "Synthetic detail read failed" } });
      return route.fulfill({ json: { scope, subjects: [{ subject: { subject_id: id }, state: {
        ok: true, data: { theses: [], latest_revisions: [], assumptions: [], invalidations: [],
          open_questions: [], watchlist_items: [], pending_candidates: [], trade_plan_versions: [] },
      } }] } });
    }
    if (path.startsWith("/api/monitors")) return route.fulfill({ json: { dashboard: { ok: true, data: { items: [] } } } });
    const linked = /^\/api\/research\/([^/]+)\/evidence-links$/.exec(path);
    if (linked) {
      evidence.push(linked[1]);
      return route.fulfill({ json: { data: { subject_id: linked[1], sources: [], decisions: [] } } });
    }
    if (path === "/api/agent/status") return route.fulfill({ json: { enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} } });
    return route.fulfill({ json: {} });
  });
  return { details, evidence, writes, libraryCount: () => libraries, release: () => release?.(), fail: () => { fail = true; }, recover: () => { fail = false; } };
}

test("library searches latest judgment summaries without loading unselected full states", async ({ page }) => {
  const api = await mockLibrary(page);
  await page.goto(`/research#subject-${A}`);
  await expect(page.getByRole("heading", { name: "First Synthetic Subject", exact: true })).toBeVisible();
  expect(api.details).toEqual([A]);
  await page.getByRole("searchbox", { name: "Filter Research Subjects" }).fill("cash durability");
  await expect(page.getByRole("option", { name: /Second Synthetic Subject/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /First Synthetic Subject/ })).toHaveCount(0);
  expect(api.details).toEqual([A]);
  await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
  await expect(page.getByRole("heading", { name: "Second Synthetic Subject", exact: true })).toBeVisible();
  expect(api.details).toEqual([A, B]);
  expect(api.evidence).toEqual([]);
  await page.getByRole("tab", { name: "Evidence", exact: true }).click();
  await expect.poll(() => api.evidence).toEqual([B]);
  await page.getByRole("tab", { name: "Thesis", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Research Questions", exact: true })).toBeVisible();
  expect(api.evidence).toEqual([B]);
  expect(api.libraryCount()).toBe(1);
  expect(api.writes).toEqual([]);
});

test("selection discards a delayed previous Subject state", async ({ page }) => {
  const api = await mockLibrary(page, true);
  try {
    await page.goto(`/research#subject-${A}`);
    await expect.poll(() => api.details).toEqual([A]);
    await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
    await expect(page.getByRole("heading", { name: "Second Synthetic Subject", exact: true })).toBeVisible();
    api.release();
    await expect(page.getByRole("heading", { name: "First Synthetic Subject", exact: true })).toHaveCount(0);
    expect(api.details).toEqual([A, B]);
    expect(api.writes).toEqual([]);
  } finally { api.release(); }
});

test("failed detail refresh preserves the open editor and retries independently", async ({ page }) => {
  const api = await mockLibrary(page);
  await page.goto(`/research#subject-${A}`);
  await page.getByRole("button", { name: "Edit Research Subject", exact: true }).click();
  await page.getByLabel("Title").fill("Unsaved synthetic draft");
  api.fail();
  await page.getByRole("button", { name: "Research Page Actions" }).click();
  await page.getByRole("menuitem", { name: /^Refresh/ }).click();
  await expect(page.getByRole("button", { name: "Retry Research Detail" })).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Unsaved synthetic draft");
  api.recover();
  await page.getByRole("button", { name: "Retry Research Detail" }).click();
  await expect(page.getByRole("button", { name: "Retry Research Detail" })).toHaveCount(0);
  await expect(page.getByLabel("Title")).toHaveValue("Unsaved synthetic draft");
  expect(api.details).toEqual([A, A, A]);
  expect(api.libraryCount()).toBe(2);
  expect(api.writes).toEqual([]);
});
