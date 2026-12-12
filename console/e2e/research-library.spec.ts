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
  await page.getByRole("searchbox", { name: "搜索研究档案" }).fill("cash durability");
  await expect(page.getByRole("option", { name: /Second Synthetic Subject/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /First Synthetic Subject/ })).toHaveCount(0);
  expect(api.details).toEqual([A]);
  await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
  await expect(page.getByRole("heading", { name: "Second Synthetic Subject", exact: true })).toBeVisible();
  expect(api.details).toEqual([A, B]);
  expect(api.evidence).toEqual([]);
  await page.getByRole("tab", { name: "研究证据", exact: true }).click();
  await expect.poll(() => api.evidence).toEqual([B]);
  await page.getByRole("tab", { name: "研究判断", exact: true }).click();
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
  await page.getByRole("button", { name: "编辑档案", exact: true }).click();
  await page.getByLabel("标题").fill("Unsaved synthetic draft");
  api.fail();
  await page.getByRole("button", { name: "Research Page Actions" }).click();
  await page.getByRole("menuitem", { name: /^刷新/ }).click();
  await expect(page.getByRole("button", { name: "重新读取档案详情" })).toBeVisible();
  await expect(page.getByLabel("标题")).toHaveValue("Unsaved synthetic draft");
  api.recover();
  await page.getByRole("button", { name: "重新读取档案详情" }).click();
  await expect(page.getByRole("button", { name: "重新读取档案详情" })).toHaveCount(0);
  await expect(page.getByLabel("标题")).toHaveValue("Unsaved synthetic draft");
  expect(api.details).toEqual([A, A, A]);
  expect(api.libraryCount()).toBe(2);
  expect(api.writes).toEqual([]);
});

test("linking a Subject respects IME composition, excludes self and protects cancelled edits", async ({ page }) => {
  const api = await mockLibrary(page);
  await page.goto(`/research#subject-${A}`);
  await page.getByRole("button", { name: "编辑档案", exact: true }).click();
  const find = page.getByRole("combobox", { name: "关联研究档案" });
  await find.focus();
  const list = page.getByRole("listbox", { name: "关联研究档案候选项" });
  await expect(list.getByRole("option")).toHaveCount(1);
  await find.fill("Second");
  await find.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await expect(find).toHaveValue("Second");
  await find.press("Enter");
  await expect(find).toHaveValue("");
  await find.press("Tab");
  await expect(list).toHaveCount(0);
  const card = page.locator(".research-editor-card");
  await expect(card.getByText("Second Synthetic Subject", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "继续编辑" }).click();
  await expect(card.getByText("Second Synthetic Subject", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "收起编辑器" }).click();
  await page.getByRole("button", { name: "放弃修改" }).click();
  await expect(card).toHaveCount(0);
  expect(api.writes).toEqual([]);
});

test("partial premise rows are not silently dropped and removing a row is reversible", async ({ page }) => {
  const api = await mockLibrary(page);
  await page.goto(`/research#subject-${A}`);
  await page.getByRole("tab", { name: "研究判断" }).click();
  await page.getByRole("button", { name: "新建研究判断" }).click();
  const editor = page.getByRole("region", { name: "新建研究判断" });
  await expect(editor.getByRole("textbox", { name: "标题", exact: true })).toBeFocused();
  for (const label of ["标题", "判断内容", "判断依据", "失效检查说明"]) {
    await editor.getByRole("textbox", { name: label, exact: true }).fill("Synthetic " + label);
  }
  await editor.getByRole("button", { name: "添加假设" }).click();
  const statement = editor.getByLabel("假设内容");
  await expect(statement).toBeFocused();
  await editor.getByLabel("证伪方式").fill("Synthetic boundary");
  await editor.getByRole("button", { name: "提交提议" }).click();
  await expect(statement).toBeFocused();
  await expect(editor.getByRole("alert")).toContainText("第 1 条假设");
  await editor.getByRole("button", { name: "移除假设 1" }).click();
  await editor.getByRole("button", { name: "撤销移除" }).click();
  await expect(editor.getByLabel("证伪方式")).toHaveValue("Synthetic boundary");
  await editor.getByRole("button", { name: "移除假设 1" }).click();
  await editor.getByRole("button", { name: "添加条件" }).click();
  await editor.getByLabel("可观测信号").fill("Synthetic signal");
  await editor.getByRole("button", { name: "提交提议" }).click();
  await expect(editor.getByLabel("条件描述")).toBeFocused();
  await expect(editor.getByRole("alert")).toContainText("第 1 个失效条件");
  expect(api.writes).toEqual([]);
});
