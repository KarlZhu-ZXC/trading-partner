import { expect, test, type Page } from "@playwright/test";
const SUBJECT = "case_019ff000-0000-7000-8000-000000000081";
const INSTRUMENT = "equity:US:TEST";
const completion = { decision_recorded: true, observation_reviews_changed: false,
  remaining_observation_reviews_at_review: 2, materials_status: "AVAILABLE",
  materials_journal_id: "journal_synthetic_materials", materials: {
    prepared_at: "2026-09-15T10:00:00Z", reference_count: 2, references_complete: true,
    references: [{ kind: "ACCOUNT_SNAPSHOT", source_id: "snapshot_synthetic", version: null, as_of: "2026-09-11T10:00:00Z" }],
    coverage: { MONITOR: "UNAVAILABLE" }, pending_observation_reviews: 2,
  } };
async function mock(page: Page, failFirst = false, receipt: "NOT_FOUND" | "RECORDED" = "NOT_FOUND") {
  const posts: Record<string, unknown>[] = [];
  const reads: string[] = [];
  await page.route("**/api/console/api/**", async (route) => {
    const request = route.request(); const path = new URL(request.url()).pathname.replace("/api/console", "");
    const json = (value: unknown) => route.fulfill({ json: value });
    if (request.method() === "POST") {
      posts.push(request.postDataJSON());
      if (!path.endsWith("/quick-review")) return route.fulfill({ status: 403, json: { detail: "Unexpected write" } });
      if (failFirst && posts.length === 1) return route.fulfill({ status: 500, json: { detail: "Synthetic unknown outcome; retry same intent" } });
      return json({ data: { decision_id: "decision_synthetic_recorded", action: posts.at(-1)!.action, status: "RECORDED", review_due_at: posts.at(-1)!.review_due_at, completion } });
    }
    reads.push(path);
    if (path.includes("/quick-review/submissions/")) return json({ data: receipt === "RECORDED" ? { status: "RECORDED", decision_id: "decision_recovered", action: "maintain", review_due_at: null, completion } : { status: "NOT_FOUND" } });
    if (path === "/api/session") return json({ token: "synthetic-quick-review-session-token-0000000000000" });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, providers: [], models: [], components: {} });
    if (path === "/api/research") return json({ subjects: [{ subject: { subject_id: SUBJECT, title: "Synthetic Quick Subject", subject_type: "company", primary_instrument_id: INSTRUMENT, summary: "Synthetic research", status: "active", topic_tags: [], linked_subject_ids: [] }, state: { ok: true, data: { theses: [], latest_revisions: [], assumptions: [], invalidations: [], pending_candidates: [], trade_plan_versions: [], open_questions: [], watchlist_items: [] } } }].flatMap((item) => [{ ...item, subject: { ...item.subject, subject_id: "case_019ff000-0000-7000-8000-000000000082", title: "Other Subject Listed First" } }, item]) });
    if (path.endsWith("/quick-review")) return json({ data: { subject_id: SUBJECT, title: "Synthetic Quick Subject", instrument_id: INSTRUMENT, draft_baseline: null, review_token: "synthetic-pinned-token", expires_at: new Date(Date.now() + 600000).toISOString(), baseline: { decision_id: "decision_synthetic_baseline", title: "Prior reviewed judgment", decided_at: "2026-09-10T10:00:00Z", recorded_at: "2026-09-10T10:01:00Z", theses: [{ thesis_id: "thesis_synthetic", revision_id: "revision_synthetic", statement: "Prior synthetic statement" }], plan: { plan_id: "plan_synthetic", version: 2 } }, changes: [{ change_id: "change_synthetic", title: "Demand changed", kind: "OBSERVATION", old_value: "Stable demand", new_value: "Weaker demand", occurred_at: "2026-09-12T10:00:00Z" }], coverage: { observations: "COMPLETE", monitors: "UNAVAILABLE" }, warnings: ["MONITOR_READ_FAILED"], positions: [{ account_ref: "Synthetic Account", quantity: "10", currency: "USD", as_of: "2026-09-11T10:00:00Z", snapshot_id: "snapshot_synthetic" }], pending_observation_reviews: 2, can_maintain: true, latest_thinking: [{ note_id: "note_synthetic", note_revision_id: "note_revision_synthetic", version: 4, title: "Latest synthetic thinking", source_timestamp: "2026-09-12T10:00:00Z", observed_at: "2026-09-12T10:01:00Z", status: "EXTRACTED", thinking_date: "2026-09-11", thinking_date_basis: "INFERRED_YEAR", previous_revision_id: "previous_synthetic", comparison_basis: "PREVIOUS_SYNCED_USER_SECTION", added_lines: ["Investigate demand"], removed_lines: ["Demand stable"], comparison_truncated: false, user_excerpt: "I want to investigate demand.", user_summary: "Investigate demand before changing judgment.", other_viewpoints: [{ speaker: "Quoted Analyst", summary: "An independent opinion." }], warnings: [] }] } });
    if (path.endsWith("/changes")) return json({ data: { subject_id: SUBJECT, baseline: null, items: [], coverage: {}, warning_codes: [], total: 0, offset: 0, has_more: false } });
    if (path.startsWith("/api/monitors")) return json({ dashboard: { ok: true, data: { items: [] } } });
    return json({ items: [] });
  });
  return { posts, reads };
}
async function open(page: Page) {
  await page.goto(`/research?subject_id=${SUBJECT}&section=quick-review`);
  await expect(page.getByText("Prior synthetic statement", { exact: true })).toBeVisible();
  const close = page.getByRole("button", { name: "关闭 Copilot 面板", exact: true });
  if (await close.isVisible()) await close.click();
}
test("Quick Review pins evidence, recovers same intent and never resubmits on reload", async ({ page }) => {
  const api = await mock(page, true); await open(page);
  await expect(page.getByText("Investigate demand before changing judgment.", { exact: true })).toBeVisible();
  await expect(page.getByText(/部分证据缺失或不可用。在考虑该空白处的情况下复核变更，或安排后续跟进/)).toBeVisible();
  await expect(page.getByText(/2 笔记仍需单独复核/)).toBeVisible();
  expect(api.posts).toHaveLength(0);
  await page.getByRole("button", { name: "确认不行动", exact: true }).click();
  await expect(page.getByRole("button", { name: "重试相同复核" })).toBeVisible();
  await page.getByRole("button", { name: "重试相同复核" }).click();
  await expect(page.getByText(/已记录 不行动/)).toBeVisible();
  expect(api.posts).toHaveLength(2);
  expect(api.posts[1]).toEqual(api.posts[0]);
  expect(api.posts[0].baseline_decision_id).toBe("decision_synthetic_baseline");
  expect(api.posts[0].confirmed).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
  await expect(page.getByText("您的决策已保存。个别观察的复核保持独立状态。")).toBeVisible();
  await expect(page.getByText(/注意刷新已完成。使用“刷新复核上下文”来检查新的精确修订内容，你的当前复核仍保持固定/)).toHaveCount(0);
  expect(api.reads.filter((path) => path.endsWith("/quick-review"))).toHaveLength(1);
  await page.reload(); await expect(page.getByRole("button", { name: "确认不行动", exact: true })).toBeVisible();
  expect(api.posts).toHaveLength(2);
});
test("Follow-up requires gap and future date; adjustment preserves quick draft and does not propose", async ({ page }) => {
  const api = await mock(page); await open(page);
  await page.getByRole("combobox", { name: /复核操作/ }).selectOption("defer");
  await expect(page.getByRole("button", { name: "保存跟进" })).toBeDisabled();
  await page.getByRole("textbox", { name: /证据缺口\/跟进原因/ }).fill("Need fresh demand evidence.");
  await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
  await expect(page.getByText("笔记已更新，草稿已保存。确认前请先查看刷新后的上下文。")).toBeVisible();
  await expect(page.getByRole("textbox", { name: /证据缺口\/跟进原因/ })).toHaveValue("Need fresh demand evidence.");
  expect(api.reads.filter((path) => path.endsWith("/quick-review"))).toHaveLength(2);
  await page.getByRole("button", { name: "调整投资判断", exact: true }).click();
  await expect(page.getByRole("region", { name: "新建研究判断", exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
  await page.getByRole("button", { name: "返回快速回顾" }).click();
  await expect(page.getByText(/注意刷新已完成。使用“刷新复核上下文”来检查新的精确修订内容，你的当前复核仍保持固定/)).toBeVisible();
  expect(api.reads.filter((path) => path.endsWith("/quick-review"))).toHaveLength(2);
  await expect(page.getByRole("textbox", { name: /证据缺口\/跟进原因/ })).toHaveValue("Need fresh demand evidence.");
  const future = new Date(Date.now() + 86400000); future.setMinutes(future.getMinutes() - future.getTimezoneOffset());
  await page.getByLabel(/跟进日期（本地时间）/).fill(future.toISOString().slice(0, 16));
  await page.getByRole("button", { name: "保存跟进" }).click();
  await expect(page.getByText(/已记录 后续跟进/)).toBeVisible();
  expect(api.posts).toHaveLength(1); expect(api.posts[0].action).toBe("defer");
});

test("latest USER thinking prefills only on request and never replaces an open draft", async ({ page }) => {
  const api = await mock(page); await open(page);
  await page.getByRole("button", { name: "复核投资判断中的思考", exact: true }).click();
  await page.getByRole("button", { name: "使用修订草稿", exact: true }).click();
  const editor = page.getByRole("region", { name: "新建研究判断", exact: true });
  await expect(editor).toBeVisible();
  const statement = editor.getByRole("textbox", { name: /判断内容/ });
  await expect(statement).toHaveValue("Investigate demand before changing judgment.");
  expect(await editor.getByRole("textbox", { name: /判断依据/ }).inputValue()).toContain("note_revision_synthetic");
  await statement.fill("My edited working draft");
  expect(api.reads.filter(path => path.startsWith("/api/note-desk/"))).toHaveLength(0);
  const noteRevision = "note_revision_synthetic";
  const noteReads: URL[] = [];
  await page.route(`**/api/console/api/note-desk/${noteRevision}?*`, async route => {
    noteReads.push(new URL(route.request().url()));
    const matches = noteReads.length > 1;
    await route.fulfill({ json: { data: {
      note_revision_id: noteRevision, instrument_id: matches ? INSTRUMENT : "equity:US:OTHER",
      coverage: "FULL", blocks: [], content: { block_index: 0, text_offset: 0,
        speaker_kind: "USER", text: matches ? "Original synthetic passage" : "Wrong instrument passage" },
    } } });
  });
  await editor.locator("summary").filter({ hasText: "阅读笔记原文" }).press("Enter");
  const retry = editor.getByRole("button", { name: "重试读取原文", exact: true });
  await expect(retry).toBeVisible();
  await expect(editor.getByText("Wrong instrument passage")).toHaveCount(0);
  await retry.click();
  await expect(editor.getByText("Original synthetic passage")).toBeVisible();
  expect(noteReads.map(url => url.href)).toEqual(Array(2).fill(noteReads[0].href));
  await page.getByRole("button", { name: "返回快速回顾" }).click();
  await page.getByRole("button", { name: "复核投资判断中的思考", exact: true }).click();
  await page.getByRole("button", { name: "使用修订草稿", exact: true }).click();
  await expect(page.getByText(/正式投资判断编辑器已经打开/)).toBeVisible();
  await page.getByRole("button", { name: "调整投资判断", exact: true }).click();
  await expect(statement).toHaveValue("My edited working draft");
  expect(api.posts).toHaveLength(0);
});

test("Saved Quick draft restores on reload without a POST", async ({ page }) => {
  const api = await mock(page); await open(page);
  await page.getByRole("textbox", { name: /复核理由/ }).fill("Keep my hand-written review.");
  await page.reload();
  await expect(page.getByText(/你的保存的快速复核草稿已恢复。未自动提交任何内容/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: /复核理由/ })).toHaveValue("Keep my hand-written review.");
  expect(api.posts).toHaveLength(0);
});
test("Unknown submission reload checks status and retries the exact saved key only explicitly", async ({ page }) => {
  const api = await mock(page, true); await open(page);
  await page.getByRole("button", { name: "确认不行动", exact: true }).click();
  await expect(page.getByRole("button", { name: "重试相同复核" })).toBeVisible();
  const original = api.posts[0]; await page.reload();
  await expect(page.getByText(/未找到/)).toBeVisible();
  expect(api.posts).toHaveLength(1);
  await expect(page.getByRole("textbox", { name: /复核理由/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "刷新复核上下文" })).toBeDisabled();
  await page.getByRole("button", { name: "重试相同复核" }).click();
  await expect(page.getByText(/已记录 不行动/)).toBeVisible();
  expect(api.posts[1]).toEqual(original);
});
test("Recovered receipt shows outcome without resubmitting", async ({ page }) => {
  const api = await mock(page, true, "RECORDED"); await open(page);
  await page.getByRole("button", { name: "确认不行动", exact: true }).click();
  await expect(page.getByRole("button", { name: "重试相同复核" })).toBeVisible();
  const prepareReads = api.reads.filter((path) => path.endsWith("/quick-review")).length;
  await page.reload(); await expect(page.getByText(/已记录 不行动/)).toBeVisible();
  await expect(page.getByText(/2 此时笔记仍处于待处理状态/)).toBeVisible();
  await expect(page.getByText(/保留已披露的证据缺口/)).toBeVisible();
  await expect(page.getByRole("link", { name: "打开剩余笔记" })).toHaveAttribute("href", `/decision-workbench?subject_id=${SUBJECT}#notes`);
  expect(api.reads.filter((path) => path.endsWith("/quick-review"))).toHaveLength(prepareReads);
  expect(api.posts).toHaveLength(1);
});
test("Thinking date and edited before-after draft open formal editor only on acceptance", async ({ page }) => {
  const api = await mock(page); await open(page);
  await expect(page.getByText(/思考日期： 2026-09-11 （年份推断）/)).toBeVisible();
  await page.getByRole("button", { name: "复核投资判断中的思考" }).click();
  await expect(page.getByRole("textbox", { name: /拟议声明/ })).toHaveValue("Investigate demand before changing judgment.");
  await page.getByRole("textbox", { name: /拟议声明/ }).fill("My edited synthetic statement.");
  await expect(page.getByRole("region", { name: "新建研究判断", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "使用修订草稿" }).click();
  const editor = page.getByRole("region", { name: "新建研究判断", exact: true });
  await expect(editor.getByRole("textbox", { name: /判断内容/ })).toHaveValue("My edited synthetic statement.");
  expect(api.posts).toHaveLength(0);
});
