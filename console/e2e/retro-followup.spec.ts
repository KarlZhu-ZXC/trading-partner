import { expect, test, type Page } from "@playwright/test";
import { syntheticResearchWorkspace, syntheticResearchLinks, syntheticResearchChanges, RESEARCH_SAMPLE } from "../dev/research-workflow-fixtures";
const RUN = "retro_synthetic";
const FINDING = "finding_" + "a".repeat(64);
const AT = "2026-10-04T00:00:00Z";
const workspace = syntheticResearchWorkspace();
const subject = workspace.subjects[0].subject;
const question = workspace.subjects[0].state.data.open_questions[0];
const finding = { finding_key: FINDING, code: "NO_PRETRADE_PLAN", title: "Verify the missing plan", detail: "Original audit has no pre-period snapshot", severity: "HIGH", instrument_id: subject.primary_instrument_id };
const workflow = { run_id: RUN, as_of: AT, original_run_status: "INCOMPLETE", metrics: { recorded_trade_references: 2, new_plan_versions_during_period: 1 }, warning_codes: ["NO_ELIGIBLE_PREPERIOD_SNAPSHOT"], findings: [{ ...finding, subjects: [{ subject_id: RESEARCH_SAMPLE, title: subject.title, questions_complete: true, questions: [{ ...question, version: 1 }] }] }] };
async function mock(page: Page, progress?: Record<string, unknown>, loss?: "committed" | "not_committed" | "receipt_unavailable" | "conflict" | "mismatched_success", initialReview: Record<string, unknown> | null = null) {
  const writes: Record<string, unknown>[] = [];
  let latestReview = initialReview;
  let receipt: Record<string, unknown> | null = null;
  const savedRun = () => ({ run_id: RUN, subject_ids: [RESEARCH_SAMPLE], status: "INCOMPLETE",
    period_start: "2026-09-27T00:00:00Z", period_end: AT, generated_at: AT,
    findings: [finding], latest_review: latestReview,
    review_history: latestReview !== receipt && receipt ? [latestReview, receipt] : [] });
  let receiptReads = 0;
  await page.route("**/api/console/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/console", "");
    const json = (data: unknown) => route.fulfill({ json: data });
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON(); writes.push(body);
      const request = body.arguments?.request;
      if (loss === "conflict" && request?.action === "review" && writes.length === 1) {
        latestReview = { run_id: RUN, version: 1, status: "DISPUTED", note_markdown: "Concurrent saved note", action_items: ["Different saved action"], finding_reviews: [] };
        return json({ result: { ok: false, errors: [{ code: "TRADE_RETRO_REVIEW_VERSION_CONFLICT", message: "Review version changed" }] } });
      }
      if (request?.action === "review" && !(loss === "not_committed" && writes.length === 1)) {
        receipt = { run_id: RUN, review_id: "retro_review_synthetic", version: Number(request.expected_version) + 1, created_at: AT,
          note_markdown: request.note_markdown, action_items: request.action_items, status: request.review_status,
          finding_reviews: request.finding_reviews, idempotency_key: request.idempotency_key, reviewed_by: request.confirmed_by, authorization_note: request.authorization_note };
        latestReview = receipt;
      }
      if (loss === "mismatched_success" && writes.length === 1) {
        return json({ result: { ok: true, data: { ...latestReview, note_markdown: "Different review rationale" } } });
      }
      if (loss && loss !== "conflict" && writes.length === 1) return route.abort("failed");
      return json({ result: { ok: true, data: { candidate_id: "candidate_synthetic", ...latestReview }, errors: [] } });
    }
    if (path.endsWith("/review-receipt")) {
      receiptReads++;
      if (loss === "receipt_unavailable" && receiptReads === 1) return route.fulfill({ status: 409, json: { detail: "Synthetic receipt unavailable" } });
      const requestId = url.searchParams.get("idempotency_key");
      if (loss === "committed" && receiptReads === 1) {
        latestReview = { ...receipt, review_id: "retro_review_newer", version: 2, created_at: "2026-10-05T00:00:00Z", note_markdown: "Newer concurrent rationale" };
        return json({ data: { ...receipt, action_items: ["Unsubmitted action"] }, request_id: requestId });
      }
      return json({ data: receipt, request_id: requestId });
    }
    if (path === `/api/retro/${RUN}/review-versions/1` && loss === "committed") {
      return json({ data: receipt });
    }
    if (path === "/api/retro/retro_later/detail") return json({ data: { run_id: "retro_later", period_start: AT, period_end: "2026-10-08T00:00:00Z", generated_at: "2026-10-09T00:00:00Z", status: "INCOMPLETE", plan_snapshot_id: "retro_plan_later", findings: [finding], latest_review: { status: "DISPUTED", note_markdown: "Later review rationale" } } });
    if (path === "/api/session") return json({ token: "synthetic-retro-workflow-session-token" });
    if (path === "/api/research") return json(workspace);
    if (path.endsWith("/evidence-links")) return json({ data: syntheticResearchLinks() });
    if (path.endsWith("/changes")) return json({ data: syntheticResearchChanges() });
    if (path === `/api/retro/${RUN}/workflow`) return json({ data: { ...workflow, followup_progress: progress } });
    if (path === `/api/retro/${RUN}/detail`) return json({ data: savedRun() });
    if (path === "/api/decision-workbench") return json({ subjects: workspace.subjects, subject_list: { total: workspace.subjects.length, ok: true }, retro: { ok: true, data: { runs: [savedRun()] } }, partial_failures: [], review_items: [] });
    if (path === "/api/retro") return json({});
    return json({ items: [] });
  });
  return writes;
}

test("exact follow-up keeps its cited action and appends against the latest review", async ({ page }) => {
  const writes = await mock(page, undefined, undefined, {
    run_id: RUN, version: 2, status: "ACCEPTED", note_markdown: "Latest review rationale", action_items: ["Revised action"],
  });
  const reviewId = "retro_review_original";
  const requests: string[] = [];
  const actionWrites: Record<string, unknown>[] = [];
  const actionSource = { run_id: RUN, review_id: reviewId, version: 1, action: 1 };
  let actionReceipt: Record<string, unknown> | null = null;
  let deadline: Record<string, unknown> | null = null;
  let actionKey = "";
  let showReceipt = false;
  const citedPages: (string | null)[] = [];
  await page.route(/\/api\/retro\/action-follow-ups(?:\?|$)/, route => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      actionWrites.push(body);
      if (body.operation === "DEADLINE") {
        deadline = { journal_id: "journal_deadline", due_on: body.due_on, created_at: AT };
        return route.fulfill({ json: { data: { source: actionSource, request_id: body.idempotency_key, receipt: deadline } } });
      }
      actionKey = body.idempotency_key;
      actionReceipt = { journal_id: "journal_followup", status: body.status, note: body.note, created_at: AT };
      return route.abort();
    }
    const query = new URL(request.url()).searchParams;
    const requestId = query.get("request_id");
    if (query.get("through") === AT) {
      const before = query.get("before");
      citedPages.push(before);
      const stale = citedPages.length === 2;
      return route.fulfill({ json: { data: {
        source: actionSource, as_of: AT, next_before: before ? null : "journal_original", deadline: null,
        items: [{ journal_id: before ? "journal_earlier" : "journal_original",
          created_at: stale ? "2026-10-03T23:59:59.999999Z" : AT, status: "APPLIED",
          note: stale ? "Follow-up before acceptance" : before ? "Earlier accepted follow-up" : "Evidence at the original cutoff" }],
      } } });
    }
    return route.fulfill({ json: { data: { source: actionSource, as_of: AT, items: [],
      next_before: null, deadline, request_id: requestId, receipt: showReceipt && requestId === actionKey ? actionReceipt : null } } });
  });
  await page.route(`**/api/retro/${RUN}/review-versions/1?*`, route => route.fulfill({ json: { data: {
    run_id: RUN, review_id: reviewId, version: 1, status: "ACCEPTED", created_at: AT, reviewed_by: "user",
    note_markdown: "Original review rationale", action_items: ["Original action", "Other action"],
  } } }));
  const summaryReads: Record<string, string>[] = [];
  await page.route("**/api/retro/action-summary?*", route => {
    summaryReads.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    return route.fulfill({ json: { data: {
      source: { run_id: RUN, review_id: reviewId, version: 1 }, as_of: AT, total: 2,
      counts: { APPLIED: 0, REVISED: 0, RESOLVED: 1, UNRECORDED: 1, UNAVAILABLE: 0 },
      actions: [{ action: summaryReads.length === 1 ? 2 : 1, status: "RESOLVED",
        recorded_at: AT, due_on: "2026-10-04", is_due: true },
        { action: 2, status: "UNRECORDED", recorded_at: null, due_on: null, is_due: null }], due_count: null,
      known_due_count: 1, known_open_due_count: 0, unknown_due_date_count: 1,
    } } });
  });
  page.on("request", req => { requests.push(new URL(req.url()).pathname); });
  await page.goto("/retro?" + new URLSearchParams({ run_id: RUN, review_id: reviewId, version: "1", cutoff: AT, action: "1" }));
  await page.locator("summary").filter({ hasText: "阅读引用的复核操作 1" }).click();
  await expect(page.getByText("Original action", { exact: true })).toBeVisible();
  const action = page.getByRole("region", { name: "行动跟进", exact: true });
  await action.getByLabel("操作结果").selectOption("RESOLVED");
  await action.getByLabel("行动跟进笔记").fill("Verified the action in the synthetic sample.");
  await action.getByLabel("行动截止日期（UTC）").fill("2026-10-04");
  await action.getByRole("button", { name: "保存操作截止日期", exact: true }).click();
  await expect(action.getByText("行动截止日期已更新。")).toBeVisible();
  await expect(action.getByLabel("行动跟进笔记")).toHaveValue("Verified the action in the synthetic sample.");
  expect(actionWrites[0]).toMatchObject({ source: actionSource, operation: "DEADLINE", due_on: "2026-10-04", confirmed: true });
  await action.getByRole("button", { name: "保存行动跟进", exact: true }).click();
  await expect(action.getByText(/保存结果尚未确认/)).toBeVisible();
  await page.reload();
  await page.locator("summary").filter({ hasText: "阅读引用的复核操作 1" }).click();
  await expect(action.getByRole("button", { name: "检查行动跟进回执" })).toBeVisible();
  showReceipt = true;
  await action.getByRole("button", { name: "检查行动跟进回执" }).click();
  await expect(action.getByRole("article", { name: "确认行动回执" }))
    .toContainText("Verified the action in the synthetic sample.");
  expect(actionWrites).toHaveLength(2);
  expect(actionWrites[1]).toMatchObject({ source: actionSource, status: "RESOLVED", confirmed: true });
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "修订复核", exact: true }).click();
  await expect(page.getByLabel("复核笔记")).toHaveValue("Latest review rationale");
  await page.getByLabel("复核状态").selectOption("RESOLVED");
  await page.getByLabel("复核笔记").fill("Synthetic completion evidence");
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "附注复核修订", exact: true }).click();
  await expect(page.locator(`#review-${RUN}`).getByText("已解决", { exact: true })).toBeVisible();
  await expect(page.locator(`#review-${RUN}`).getByText("阅读已保存的复核", { exact: true })).toBeVisible();
  await expect(page.getByText("Original action", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ arguments: { request: {
    run_id: RUN, expected_version: 2, review_status: "RESOLVED", note_markdown: "Synthetic completion evidence",
  } } });
  expect(requests).not.toContain("/api/console/api/decision-workbench");
  await page.goto("/retro?" + new URLSearchParams({ run_id: RUN, review_id: reviewId, version: "1", cutoff: AT }));
  await page.locator("summary").filter({ hasText: "读取精确周期复核" })
    .filter({ has: page.getByText("v1", { exact: true }) }).click();
  expect(summaryReads).toEqual([]);
  await page.getByRole("button", { name: "阅读操作结果" }).click();
  await expect(page.getByText("操作结果不可用。")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Original action" })).not.toContainText("Due 2026-10-04");
  await page.getByRole("button", { name: "重试操作结果" }).click();
  await expect(page.getByText("明确已解决", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Original action" })).toContainText("到期 2026-10-04 (UTC)");
  await expect(page.getByRole("listitem").filter({ hasText: "Other action" })).toContainText("未记录");
  expect(summaryReads).toEqual(Array.from({ length: 2 }, () => ({ run_id: RUN, review_id: reviewId, version: "1", through: AT })));
  const followUp = page.getByRole("link", { name: "对行动进行跟进 1", exact: true });
  await expect(followUp).toHaveAttribute("href", "/retro?" + new URLSearchParams({
    run_id: RUN, review_id: reviewId, version: "1", cutoff: AT, action: "1",
  }));
  await followUp.click();
  await page.locator("summary").filter({ hasText: "阅读引用的复核操作 1" }).click();
  await expect(action.getByLabel("行动跟进笔记")).toBeVisible();
  await page.getByText("在引用截止点后的跟进事项", { exact: true }).click();
  await expect(page.getByRole("region", { name: "在引用截止点后的跟进事项" }))
    .toContainText("Evidence at the original cutoff");
  const history = page.getByRole("region", { name: "在引用截止点后的跟进事项" });
  await history.getByRole("button", { name: "阅读此前引用的跟进内容" }).click();
  await expect(history.getByRole("button", { name: "重试提及的跟进事项" })).toBeVisible();
  await expect(history).toContainText("Evidence at the original cutoff");
  await expect(history).not.toContainText("Follow-up before acceptance");
  await history.getByRole("button", { name: "重试提及的跟进事项" }).click();
  await expect(history).toContainText("Earlier accepted follow-up");
  expect(citedPages).toEqual([null, "journal_original", "journal_original"]);
  await expect(action.getByText("Evidence at the original cutoff")).toHaveCount(0);
  expect(actionWrites).toHaveLength(2);
});

test("Journal period outcomes read the requested range and link the exact accepted review", async ({ page }) => {
  const writes = await mock(page);
  const queries: string[] = [];
  const source = { run_id: RUN, review_id: "retro_review_original", version: 2 };
  await page.route(/\/api\/retro\/action-period-summary\?/, route => {
    const url = new URL(route.request().url());
    queries.push(url.search);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const totals = { total: 2, counts: { APPLIED: 0, REVISED: 0, RESOLVED: 1, UNRECORDED: 1, UNAVAILABLE: 0 },
      known_due_count: 1, known_open_due_count: 0, unknown_due_date_count: 1 };
    const hasRows = url.searchParams.get("start") === "2026-10-04";
    return route.fulfill({ json: { data: {
      ...totals, start: url.searchParams.get("start"), end: url.searchParams.get("end"),
      as_of: AT, offset, total_runs: hasRows ? 51 : 0, has_more: hasRows && offset === 0,
      runs: hasRows ? [{ ...totals, source, period_start: offset === 0
        ? "2026-09-27T00:00:00Z" : "2026-09-26T00:00:00Z", period_end: AT }] : [],
    } } });
  });
  await page.goto("/decision-workbench#reviews");
  await page.getByText("各时期行动结果", { exact: true }).click();
  await page.getByLabel(/开始日期$/).fill("2026-10-04");
  await page.getByLabel(/结束日期$/).fill("2026-10-05");
  expect(queries).toEqual([]);
  const submit = page.getByRole("button", { name: "阅读周期结果" });
  await submit.click();
  const review = page.getByRole("link", { name: "2026-09-27 → 2026-10-04 · v2" });
  await expect(review).toHaveAttribute("href", "/retro?" + new URLSearchParams({
    run_id: RUN, review_id: source.review_id, version: "2", cutoff: AT,
  }));
  await expect(page.getByRole("row").filter({ has: review })).toHaveText(/v2\s*2\s*1\s*1\s*0\s*1/);
  await expect(page.getByText("51 次已保存的运行", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "后 50 条" }).click();
  await expect(page.getByRole("link", { name: "2026-09-26 → 2026-10-04 · v2" })).toBeVisible();
  await expect(page.getByText("运行记录 51–51 共 51")).toBeVisible();
  await page.getByRole("button", { name: "前 50 条" }).click();
  await expect(review).toBeVisible();
  await page.getByLabel(/开始日期$/).fill("2026-10-05");
  await submit.click();
  await expect(page.getByText("此日期范围内无已接受的复核。")).toBeVisible();
  await expect(review).toHaveCount(0);
  expect(queries).toEqual([
    "?start=2026-10-04&end=2026-10-05",
    `?start=2026-10-04&end=2026-10-05&offset=50&through=${encodeURIComponent(AT)}`,
    `?start=2026-10-04&end=2026-10-05&offset=0&through=${encodeURIComponent(AT)}`,
    "?start=2026-10-05&end=2026-10-05",
  ]);
  expect(writes).toEqual([]);
});

test("action history retries the same cutoff and keeps the previous page and draft", async ({ page }) => {
  const writes = await mock(page);
  const reviewId = "retro_review_original";
  const source = { run_id: RUN, review_id: reviewId, version: 1, action: 1 };
  const newer = "2026-10-05T00:00:00Z";
  const queries: URLSearchParams[] = [];
  await page.route(`**/api/retro/${RUN}/review-versions/1?*`, route => route.fulfill({ json: { data: {
    ...source, status: "ACCEPTED", created_at: AT, reviewed_by: "user", action_items: ["Original action"],
  } } }));
  await page.route("**/api/retro/action-follow-ups?*", route => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    const before = query.get("before");
    if (queries.length === 5) return route.fulfill({ status: 409, json: {} });
    const replay = queries.length === 2;
    const asOf = query.get("through") ?? (queries.length === 1 ? AT : newer);
    return route.fulfill({ json: { data: {
      source, as_of: asOf, deadline: null, request_id: null, receipt: null,
      items: [{ journal_id: before && !replay ? "journal_earlier" : "journal_first", created_at: AT,
        status: "APPLIED", note: replay ? "Repeated boundary" : before ? "Earlier follow-up" : asOf === newer ? "New follow-up" : "First follow-up" }],
      next_before: before ? null : "journal_first",
    } } });
  });
  await page.goto("/retro?" + new URLSearchParams({ run_id: RUN, review_id: reviewId, version: "1", cutoff: AT, action: "1" }));
  await page.getByText("阅读引用的复核操作 1", { exact: true }).click();
  const action = page.getByRole("region", { name: "行动跟进", exact: true });
  const draft = action.getByLabel("行动跟进笔记");
  await draft.fill("Unsubmitted evidence");
  await action.getByRole("button", { name: "后 20 条", exact: true }).click();
  const retry = action.getByRole("button", { name: "重试操作历史" });
  await expect(retry).toBeVisible();
  await expect(action.getByText("First follow-up", { exact: true })).toBeVisible();
  await expect(action.getByText("Repeated boundary", { exact: true })).toHaveCount(0);
  await expect(action.getByRole("button", { name: "保存行动跟进", exact: true })).toBeDisabled();
  await expect(draft).toHaveValue("Unsubmitted evidence");
  await retry.click();
  await expect(action.getByText("Earlier follow-up", { exact: true })).toBeVisible();
  await action.getByRole("button", { name: "前 20 条", exact: true }).click();
  await expect(action.getByText("First follow-up", { exact: true })).toBeVisible();
  expect(queries.map(query => [query.get("through"), query.get("before")])).toEqual([
    [null, null], [AT, "journal_first"], [AT, "journal_first"], [AT, null],
  ]);
  await action.getByRole("button", { name: "刷新操作历史" }).click();
  await expect(retry).toBeVisible();
  await expect(action.getByText("First follow-up", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue("Unsubmitted evidence");
  await expect(action.getByRole("button", { name: "保存行动跟进", exact: true })).toBeDisabled();
  await retry.click();
  await expect(action.getByText("New follow-up", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue("Unsubmitted evidence");
  expect(writes).toEqual([]);
});

test("Retro coverage stays unknown and linking a question needs an explicit review save", async ({ page }) => {
  const writes = await mock(page);
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  const coverage = page.getByRole("region", { name: "回顾覆盖基础" });
  await coverage.getByText("覆盖范围和时间安排", { exact: true }).click();
  await expect(coverage.getByRole("row", { name: "仅匹配一份期初前有效计划的交易 未知" })).toBeVisible();
  await page.getByLabel("NO_PRETRADE_PLAN 处理结果").selectOption("ACCEPTED");
  await page.getByLabel("跟进选择").selectOption("QUESTION");
  await page.getByLabel("已确认后续问题", { exact: true }).selectOption(`${question.question_id}|1`);
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "接受全部", exact: true }).click();
  await expect(page.getByLabel("已确认后续问题", { exact: true })).toHaveValue(`${question.question_id}|1`);
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ tool_name: "research_workflow_run", arguments: { request: { action: "review", expected_version: 0, finding_reviews: [{ finding_key: FINDING, followup: "QUESTION", question_id: question.question_id, question_version: 1 }] } } });
  await page.reload();
  await page.getByText("保存后续选择", { exact: true }).click();
  await expect(page.getByText(`${FINDING} · QUESTION`, { exact: false })).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("no-follow-up requires rationale and source handoff only opens an editable question draft", async ({ page }) => {
  const writes = await mock(page);
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("NO_PRETRADE_PLAN 处理结果").selectOption("ACCEPTED");
  await page.getByLabel("跟进选择").selectOption("NO_FOLLOWUP");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByText("请选择发现的处理方式，并完成其后续跟进或理由说明。")).toBeVisible();
  expect(writes).toEqual([]);
  await page.getByLabel("新问题对应标的").selectOption(RESEARCH_SAMPLE);
  await page.getByRole("link", { name: "从发现中生成问题" }).click();
  await page.getByRole("button", { name: "在问题草稿中使用回溯发现" }).click();
  await expect(page.getByRole("region", { name: "创建研究问题" }).getByLabel("问题", { exact: false }).first()).toBeVisible();
  await expect(page.getByLabel("进展笔记")).toHaveValue(new RegExp(RUN));
  expect(writes).toEqual([]);
});


test("follow-up next step explains changed versions without claiming completion or writing", async ({ page }) => {
  const writes = await mock(page, { coverage: "PARTIAL", selected_count: 1, known_selected_count: 1,
    due_count: null, resolved_due_count: null, known_due_count: 0, unknown_deadline_count: 1,
    rows: [{ finding_key: FINDING, title: "Verify the missing plan", state: "QUESTION_CHANGED",
      question_id: question.question_id, subject_id: RESEARCH_SAMPLE, question_version: 1,
      due_at: null, later_similar_runs: [] }], warning_codes: [] });
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "检查覆盖范围并重新加载跟进事项" }).click();
  const next = page.getByRole("region", { name: "后续跟进下一步" });
  await expect(next.getByText("问题已更改，请查看其新版", { exact: true })).toBeVisible();
  await expect(next).toContainText("待办数量不完整");
  await expect(page.getByRole("row", { name: "仅匹配一份期初前有效计划的交易 未知" })).not.toBeVisible();
  await next.getByRole("link", { name: "打开问题与证据" }).click();
  await expect(page).toHaveURL(new RegExp(`question_id=${question.question_id}`));
  expect(writes).toEqual([]);
});


test("lost save response opens the original saved review even after a newer version", async ({ page }) => {
  const writes = await mock(page, undefined, "committed");
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Synthetic recovery rationale");
  await page.getByLabel("NO_PRETRADE_PLAN 处理结果").selectOption("DISPUTED");
  await page.getByLabel("NO_PRETRADE_PLAN 备注").fill("Original disposition rationale");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByRole("region", { name: "复核保存恢复" })).toBeVisible();
  await expect(page.getByText("保存尚未确认。请再次检查，或使用相同的请求键重新提交原复核。", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "恢复了原始回执" })).toBeVisible();
  await expect(page.getByText("读取精确周期复核", { exact: true })).toBeVisible();
  const original = page.waitForRequest(request => new URL(request.url()).pathname.endsWith(`/retro/${RUN}/review-versions/1`));
  await page.getByText("阅读已保存的复核", { exact: true }).click();
  const query = new URL((await original).url()).searchParams;
  expect(query.get("review_id")).toBe("retro_review_synthetic");
  expect(query.get("cutoff")).toBe(AT);
  await expect(page.getByText("Synthetic recovery rationale", { exact: true })).toBeVisible();
  await page.reload();
  const reads: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/review-versions/")) reads.push(request.url());
  });
  await page.getByText("早期复核版本", { exact: true }).click();
  await page.getByRole("combobox", { name: "复核版本", exact: true }).selectOption("retro_review_synthetic");
  expect(reads).toHaveLength(0);
  await page.getByText("阅读之前的复核", { exact: true }).click();
  await expect(page.getByText("Synthetic recovery rationale", { exact: true })).toBeVisible();
  await page.getByText("查找处置情况", { exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Original disposition rationale" }))
    .toContainText("Verify the missing plan");
  expect(reads).toEqual([(await original).url()]);
  expect(writes).toHaveLength(1);
});

test("a successful response for a different review request requires the original receipt", async ({ page }) => {
  const writes = await mock(page, undefined, "mismatched_success");
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Synthetic original rationale");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByRole("status").filter({ hasText: "恢复了原始回执" })).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("unconfirmed save retries only the frozen original request after explicit selection", async ({ page }) => {
  const writes = await mock(page, undefined, "not_committed");
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Do not change this submitted draft");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByText("保存尚未确认。请再次检查，或使用相同的请求键重新提交原复核。")).toBeVisible();
  expect(writes).toHaveLength(1);
  await page.getByRole("button", { name: "检查已保存复核" }).click();
  await expect(page.getByRole("button", { name: "重试原始复核" })).toBeEnabled();
  expect(writes).toHaveLength(1);
  await page.getByRole("button", { name: "重试原始复核" }).click();
  await expect(page.getByRole("button", { name: "修订复核", exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});


test("version conflict preserves edits and requires explicit comparison before a new save", async ({ page }) => {
  const writes = await mock(page, undefined, "conflict");
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("My unsaved rationale");
  await page.getByLabel("待办事项").fill("My planned follow-up");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  const conflict = page.getByRole("region", { name: "复核版本冲突" });
  await expect(conflict).toContainText("Concurrent saved note");
  await expect(page.getByLabel("复核笔记")).toHaveValue("My unsaved rationale");
  await expect(page.getByRole("button", { name: "附注复核修订" })).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("待办事项")).toHaveValue("My planned follow-up");
  await page.getByRole("button", { name: "保留我的草稿并对照版本1" }).click();
  expect(writes).toHaveLength(1);
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByRole("button", { name: "修订复核", exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ arguments: { request: { expected_version: 1, note_markdown: "My unsaved rationale" } } });
});

test("navigation and partial question proposal preserve the unsubmitted Retro draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await mock(page);
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Retain while I investigate");
  await page.getByLabel("新问题对应标的").selectOption(RESEARCH_SAMPLE);
  await page.getByRole("link", { name: "从发现中生成问题" }).click();
  await page.getByRole("button", { name: "在问题草稿中使用回溯发现" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("region", { name: "创建研究问题" }).getByRole("button", { name: "提交提议" }).click();
  await expect(page.getByText("已生成候选提案。请在“待确认候选”中复核。")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ tool_name: "research_judgment_propose" });
  await page.goBack();
  await expect(page.getByLabel("复核笔记")).toHaveValue("Retain while I investigate");
  await page.reload();
  await expect(page.getByLabel("复核笔记")).toHaveValue("Retain while I investigate");
  expect(writes).toHaveLength(1);
});

test("reload of an unresolved submission reads the receipt and never replays the POST", async ({ page }) => {
  const writes = await mock(page, undefined, "receipt_unavailable");
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Persist my exact submitted request");
  await page.getByRole("button", { name: "附注复核修订" }).click();
  await expect(page.getByText(/回执读取不可用。您的原始复核仍被保留，未提交新的申请/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "恢复了原始回执" })).toBeVisible();
  expect(writes).toHaveLength(1);
});

for (const theme of ["light", "dark"]) test(`populated review is usable by keyboard at narrow width in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(value => localStorage.setItem("trading-partner-theme", value), theme);
  const writes = await mock(page);
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  const open = page.getByRole("button", { name: "复查发现", exact: true });
  await open.focus(); await page.keyboard.press("Enter");
  await expect(page.getByLabel("复核笔记")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const note = page.getByLabel("复核笔记");
  await note.focus(); await page.keyboard.type("Keyboard draft");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("待办事项")).toBeFocused();
  await page.getByLabel("跟进选择").selectOption("QUESTION");
  const questionSelect = page.getByLabel("已确认后续问题", { exact: true });
  await questionSelect.scrollIntoViewIfNeeded();
  await questionSelect.focus();
  await expect(questionSelect).toBeFocused();
  const bounds = await questionSelect.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await expect.poll(() => questionSelect.evaluate(node => {
    const r = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("新问题对应标的")).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath(`retro-${theme}-390.png`) });
  expect(writes).toEqual([]);
});


test("later reviews open in place and preserve the current draft without writes", async ({ page }) => {
  const writes = await mock(page, { coverage: "COMPLETE", due_count: 1, resolved_due_count: 0,
    rows: [{ finding_key: FINDING, title: "Current finding", finding_code: finding.code, instrument_id: finding.instrument_id, state: "DUE", later_similar_runs: ["retro_later"] }], warning_codes: [] });
  await page.goto(`/decision-workbench?subject_id=${RESEARCH_SAMPLE}#reviews`);
  await page.getByRole("button", { name: "复查发现", exact: true }).click();
  await page.getByLabel("复核笔记").fill("Keep my current interpretation");
  const entry = page.getByText("检查历史复核 · retro_later", { exact: true });
  await entry.click();
  await expect(page.getByRole("region", { name: "历史复核对比" })).toContainText("Later review rationale");
  await entry.click();
  await expect(page.getByLabel("复核笔记")).toHaveValue("Keep my current interpretation");
  expect(writes).toEqual([]);
  await expect(page).toHaveURL(new RegExp(`#reviews$`));
});
