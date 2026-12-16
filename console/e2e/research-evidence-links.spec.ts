import { expect, test, type Page, type Route } from "@playwright/test";

const SUBJECT_ID = "case_019ff000-0000-7000-8000-000000000101";
const THESIS_ID = "thesis_019ff000-0000-7000-8000-000000000102";
const REVISION_ID = "revision_019ff000-0000-7000-8000-000000000103";
const ASSUMPTION_ID = "assumption_019ff000-0000-7000-8000-000000000104";
const IMPACT_ID = "impact_019ff000-0000-7000-8000-000000000105";
const QUESTION_ID = "question_019ff000-0000-7000-8000-000000000106";
const SOURCE_ID = "evidence_019ff000-0000-7000-8000-000000000107";
const DECISION_ID = "decision_019ff000-0000-7000-8000-000000000108";
const AT = "2026-09-20T10:00:00Z";
const FORECAST_TEXT = "Event: Synthetic margin exceeds 40%\nPrior probability: 60%\nObservation deadline (UTC): 2026-09-30 end of day\nResolution rule: Compare the published quarterly margin with 40%.";

const source = {
  source: { kind: "EVIDENCE", source_id: SOURCE_ID },
  title: "Synthetic revenue guidance",
  fact_at: AT,
  recorded_at: AT,
  origin: "Synthetic fixture",
  warning_codes: [],
};

const target = {
  thesis_id: THESIS_ID,
  thesis_revision_id: REVISION_ID,
  revision_no: 4,
  thesis_title: "Demand remains resilient",
  assumption_id: ASSUMPTION_ID,
  statement: "Gross margin remains above the planning threshold.",
  is_current: true,
};

const openQuestion = {
  subject_id: SUBJECT_ID,
  question_id: QUESTION_ID,
  text: "Will the next report confirm the margin assumption?",
  status: "OPEN",
  version: 3,
  evidence_requirements: ["A reported gross margin above 40%"],
  due_at: "2026-10-01T23:59:59Z",
  progress_note: "Waiting for the next report.",
  source_refs: [] as Array<typeof source.source>,
  decision_ids: [],
};

function researchState(includeCandidate = true) {
  return {
    subjects: [{
      subject: {
        subject_id: SUBJECT_ID,
        subject_type: "company",
        title: "Synthetic Evidence Subject",
        summary: "Synthetic research scope.",
        primary_instrument_id: "equity:US:SYNTH",
        status: "active",
        topic_tags: [],
        linked_subject_ids: [],
        created_at: AT,
        updated_at: AT,
      },
      state: {
        ok: true,
        data: {
          theses: [{ thesis_id: THESIS_ID, title: "Demand remains resilient", status: "active", role: "primary", current_revision_no: 4 }],
          latest_revisions: [{ thesis_id: THESIS_ID, revision_id: REVISION_ID, revision_no: 4, statement: target.statement }],
          assumptions: [{ thesis_id: THESIS_ID, assumption_id: ASSUMPTION_ID, statement: target.statement, revision_no: 4 }],
          invalidations: [],
          open_questions: [{ ...openQuestion }],
          watchlist_items: [],
          pending_candidates: includeCandidate ? [{
            candidate_id: "run_019ff000-0000-7000-8000-000000000109",
            subject_id: SUBJECT_ID,
            kind: "evidence_impact",
            status: "proposed",
            proposed_at: AT,
            expires_at: "2026-10-01T10:00:00Z",
            proposed_by: "user",
            proposed_by_rationale: "Synthetic candidate rationale",
            confirmation_mode: "strict_review",
            payload: {
              kind: "evidence_impact",
              action: "create",
              thesis_revision_id: REVISION_ID,
              assumption_id: ASSUMPTION_ID,
              source: { kind: "EVIDENCE", source_id: SOURCE_ID },
              stance: "supports",
              rationale: "The report supports the margin premise.",
            },
          }] : [],
          trade_plan_versions: [],
        },
      },
    }],
  };
}

async function mockResearch(page: Page, options: { sourceFailure?: boolean; writeFailure?: boolean; probability?: boolean; questionVersion?: number; savedSourceOnly?: boolean; questionDueAt?: string } = {}) {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.route("**/api/console/api/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (path === "/api/session") return json({ token: "synthetic-session-token-0000000000000000" });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (path === "/api/research") {
      const workspace = researchState();
      if (options.probability) workspace.subjects[0].state.data.open_questions[0].text = FORECAST_TEXT;
      if (options.questionVersion) workspace.subjects[0].state.data.open_questions[0].version = options.questionVersion;
      if (options.questionDueAt) workspace.subjects[0].state.data.open_questions[0].due_at = options.questionDueAt;
      if (options.savedSourceOnly) workspace.subjects[0].state.data.open_questions[0].source_refs = [source.source];
      return json(workspace);
    }
    if (path.endsWith("/probability-calibration")) return json({ data: {
      subject_id: SUBJECT_ID, as_of: "2026-10-03T10:00:00Z", coverage: "COMPLETE", question_count: 4,
      forecast_count: 4, eligible_count: 1, excluded_count: 3, pending_count: 1,
      bins: [0, 20, 40, 60, 80].map(lower => ({ lower_percent: lower, upper_percent: lower + 20,
        upper_inclusive: lower === 80, count: lower === 60 ? 1 : 0, occurred_count: lower === 60 ? 1 : 0,
        mean_probability_percent: lower === 60 ? "60.00" : null,
        observed_frequency_percent: lower === 60 ? "100.00" : null })),
      forecasts: [{ question_id: `${QUESTION_ID}-included`, question_version: 3, event: "Synthetic confirmed forecast",
        rule: "Inspect the original margin disclosure.", asked_at: AT, deadline_exclusive: "2026-10-01T00:00:00Z",
        probability_percent: "60", outcome: "OCCURRED", observed_at: "2026-09-25T10:00:00Z", answered_at: "2026-10-02T10:00:00Z",
        source_refs: [source.source], exclusion: null },
      { question_id: QUESTION_ID, question_version: 3, event: "Synthetic non-occurrence forecast",
        rule: "Inspect the original margin disclosure.", asked_at: AT, deadline_exclusive: "2026-10-01T00:00:00Z",
        probability_percent: "60", outcome: "DID_NOT_OCCUR", observed_at: "2026-10-01T00:00:00Z", answered_at: "2026-10-02T10:00:00Z",
        answer_explanation: "I reviewed the original observation window.",
        source_refs: [{ ...source.source, available_at_answer: true, fact_at: "2026-09-29T10:00:00Z", recorded_at: "2026-09-29T11:00:00Z" }],
        exclusion: "WINDOW_END_EVIDENCE_REQUIRED" },
      { question_id: `${QUESTION_ID}-early-source`, question_version: null, event: "Synthetic event with an early source",
        rule: "Check the actual publication time.", asked_at: AT, deadline_exclusive: "2026-10-01T00:00:00Z",
        probability_percent: "60", outcome: "OCCURRED", observed_at: "2026-09-25T10:00:00Z", answered_at: "2026-10-02T10:00:00Z",
        source_refs: [], exclusion: "EVENT_TIME_EVIDENCE_REQUIRED" },
      { question_id: `${QUESTION_ID}-pending`, question_version: 1, event: "Synthetic forecast awaiting an answer",
        rule: "Check the scheduled disclosure.", asked_at: AT, deadline_exclusive: "2026-10-01T00:00:00Z",
        probability_percent: "60", outcome: null, observed_at: null, answered_at: null,
        source_refs: [], exclusion: "UNRESOLVED", pending: true }],
    } });
    if (path === `/api/research/${SUBJECT_ID}/evidence-links`) {
      if (options.sourceFailure) return json({ detail: "SYNTHETIC_SOURCE_FAILURE" }, 500);
      return json({ data: {
        subject_id: SUBJECT_ID,
        as_of: AT,
        sources: options.savedSourceOnly ? [] : [source],
        sources_has_more: false,
        impacts: [{ impact_id: IMPACT_ID, version: 2, subject_id: SUBJECT_ID, thesis_id: THESIS_ID, thesis_revision_id: REVISION_ID, assumption_id: ASSUMPTION_ID, source: source.source, stance: "supports", rationale: "The report supports the margin premise.", state: "ACTIVE", confirmed_at: AT, confirmed_by: "user", candidate_id: null, source_available: true }],
        impacts_has_more: false,
        targets: [target],
        decisions: [{ decision_id: DECISION_ID, decided_at: AT, title: "Wait for margin confirmation" }],
        coverage: { sources: "COMPLETE", impacts: "COMPLETE" },
      } });
    }
    if (request.method() === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      writes.push({ path, body });
      if (options.writeFailure) return json({ result: { ok: false, errors: [{ code: "VERSION_CONFLICT", message: "Expected question version is stale." }] } });
      return json({ result: { ok: true, data: { candidate_id: "run_synthetic_candidate" } } });
    }
    if (path.startsWith("/api/monitors")) return json({ dashboard: { ok: true, data: { items: [] } } });
    return json({});
  });
  return { writes };
}

test("Research load and evidence inspection do not write", async ({ page }) => {
  const api = await mockResearch(page);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  await expect(page.getByRole("tab", { name: /^概览/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "研究证据", exact: true }).click();
  const evidence = page.getByRole("region", { name: "支持证据", exact: true });
  await expect(evidence.getByRole("strong").filter({ hasText: /^Synthetic revenue guidance$/ })).toBeVisible();
  await evidence.getByText("来源详情", { exact: true }).click();
  await expect(evidence.getByText(`证据 · ${SOURCE_ID}`, { exact: true })).toBeVisible();
  expect(api.writes).toEqual([]);
});

test("probability calibration exposes cohort denominators, unknown bins and exact exclusions without writes", async ({ page }) => {
  const api = await mockResearch(page, { probability: true, questionVersion: 4 });
  await page.goto(`/research?subject_id=${SUBJECT_ID}&section=calibration`);
  const panel = page.locator("section.card").filter({ has: page.getByRole("heading", { name: "概率校准", exact: true }) });
  await expect(panel.getByRole("row", { name: /60–80%/ })).toContainText("100.00%");
  await expect(panel.getByRole("row", { name: /0–20%/ })).toContainText("不可用");
  await panel.locator("summary").filter({ hasText: "预测记录及排除项" }).click();
  const cohort = panel.getByRole("combobox", { name: "预测样本", exact: true });
  await cohort.selectOption("60");
  await expect(panel.getByText("Synthetic confirmed forecast", { exact: true })).toBeVisible();
  await expect(panel.getByText("Synthetic non-occurrence forecast", { exact: true })).toHaveCount(0);
  await cohort.selectOption("40");
  await expect(panel.getByText("此选择中无预测记录。", { exact: true })).toBeVisible();
  await cohort.selectOption("awaiting-answer");
  await expect(panel.getByText("Synthetic forecast awaiting an answer", { exact: true })).toBeVisible();
  await expect(panel.getByText("Synthetic non-occurrence forecast", { exact: true })).toHaveCount(0);
  await cohort.selectOption("excluded");
  await expect(panel.getByText("Synthetic forecast awaiting an answer", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("Synthetic confirmed forecast", { exact: true })).toHaveCount(0);
  const earlySource = panel.locator("summary").filter({ hasText: "Synthetic event with an early source" });
  await earlySource.press("Enter");
  await expect(panel).toContainText("引用的证据时间早于报告事件时间");
  await expect(earlySource.locator("..")).toContainText("版本不可用");
  await expect(earlySource.locator("..").getByRole("link", { name: "打开此研究问题" })).toHaveCount(0);
  await earlySource.press("Enter");
  await panel.locator("summary").filter({ hasText: "Synthetic non-occurrence forecast" }).click();
  await expect(panel).toContainText("所引用的证据早于观察窗口的结束时间");
  await expect(panel).toContainText("I reviewed the original observation window.");
  await expect(panel).toContainText("2026-09-29T10:00:00Z");
  await expect(panel).toContainText(QUESTION_ID);
  await expect(panel).toContainText(SOURCE_ID);
  let reads = 0;
  await page.route("**/evidence-source?*", route => {
    reads++;
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("source_id")).toBe(SOURCE_ID);
    expect(query.get("as_of")).toBe("2026-10-02T10:00:00Z");
    return route.fulfill({ json: { data: { subject_id: SUBJECT_ID, source: source.source, as_of: query.get("as_of"),
      metadata: source, block_count: 1, content: { block_index: 0, text_offset: 0,
        offset_basis: "REDACTED_DISPLAY_TEXT", text: "A report from before the window ended." } } } });
  });
  await panel.getByRole("button", { name: "读取来源", exact: true }).click();
  await expect(panel).toContainText("A report from before the window ended.");
  expect(reads).toBe(1);
  const sourceLink = panel.getByRole("link", { name: "打开此研究问题" });
  await sourceLink.focus();
  await sourceLink.press("Enter");
  const question = page.locator(`#question-${QUESTION_ID}`);
  await expect(question).toBeFocused();
  await expect(question).toContainText("复核链接指向 v3当前问题为 v4.");
  let versionReads = 0;
  await page.route(`**/questions/${QUESTION_ID}/versions/3`, route => {
    versionReads++;
    return route.fulfill({ json: { data: { subject_id: SUBJECT_ID, question_id: QUESTION_ID,
      version: versionReads === 1 ? 4 : 3, text: "Saved question text", status: "answered",
      source_refs: [source.source], sources_as_of: "2026-10-02T10:00:00Z",
      confirmed_at: "2026-10-02T10:00:00Z", details: {
        evidence_requirements: [], answer_summary: versionReads === 1 ? "Wrong version" : "Saved answer at v3",
      },
    } } });
  });
  const history = page.locator("summary").filter({ hasText: "阅读已保存的问题 · v3" });
  expect(versionReads).toBe(0);
  await history.press("Enter");
  await expect(page.getByText("请求的问题版本无法验证。")).toBeVisible();
  await expect(page.getByText("Wrong version", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "重试已保存的问题版本" }).click();
  await expect(page.getByText("Saved answer at v3", { exact: true })).toBeVisible();
  expect(reads).toBe(1);
  const savedVersion = history.locator("..");
  await savedVersion.getByRole("button", { name: "读取来源", exact: true }).click();
  await expect(savedVersion).toContainText("A report from before the window ended.");
  expect(reads).toBe(2);
  await page.goBack();
  await expect(sourceLink).toBeVisible();
  await expect(cohort).toHaveValue("excluded");
  await expect(panel).toContainText("A report from before the window ended.");
  await page.route("**/probability-calibration", route => route.fulfill({ status: 409, json: { detail: "Synthetic read failure" } }));
  await panel.getByRole("button", { name: "刷新概率校准", exact: true }).click();
  await expect(panel).toContainText("显示最近一次成功的快照。");
  await expect(panel.getByRole("row", { name: /60–80%/ })).toContainText("100.00%");
  await page.route("**/probability-calibration", route => route.fulfill({ json: {
    data: { subject_id: "another-subject", bins: [], forecasts: [] },
  } }));
  await panel.getByRole("button", { name: "刷新概率校准", exact: true }).click();
  await expect(panel).toContainText("概率记录与该研究标的不匹配。请刷新后重试。");
  await expect(panel).toContainText("显示最近一次成功的快照。");
  await expect(panel.getByRole("row", { name: /60–80%/ })).toContainText("100.00%");
  await expect(cohort).toHaveValue("excluded");
  await expect(panel).toContainText("A report from before the window ended.");
  await sourceLink.click();
  await page.reload();
  await expect(question).toBeFocused();
  expect(api.writes).toEqual([]);
});

test("a forecast defaults to the end of its window and progress retains the exact saved reminder", async ({ page }) => {
  const savedReminder = "2026-10-01T00:00:00Z";
  const api = await mockResearch(page, { probability: true, questionDueAt: savedReminder });
  await page.clock.setFixedTime(new Date("2026-09-20T10:00:00Z"));
  await page.goto(`/research?subject_id=${SUBJECT_ID}&section=thesis`);
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "添加研究问题" }).click();
  await panel.getByText("准备一个概率问题", { exact: true }).click();
  await panel.getByLabel("需观察事件").fill("The issuer releases an update.");
  await panel.getByLabel("先验概率（%）").fill("60");
  await panel.getByLabel("观察截止时间（UTC）").fill("2026-09-30");
  await panel.getByLabel("事件处理规则").fill("Check the publication timestamp.");
  await panel.getByRole("button", { name: "在问题草稿中使用预测" }).click();
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect((api.writes[0].body.arguments as Record<string, unknown>).request).toMatchObject({
    payload: { action: "create", due_at: "2026-10-01T00:00:00.000Z", text: expect.stringContaining("2026-09-30 end of day") },
  });

  await panel.getByRole("button", { name: "更新计划", exact: true }).click();
  await expect(panel.getByLabel("提醒日期（UTC）")).toHaveValue("2026-09-30");
  await panel.getByLabel("进展笔记").fill("Reviewed the observation window.");
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(2);
  expect((api.writes[1].body.arguments as Record<string, unknown>).request).toMatchObject({
    payload: { action: "update_research", question_id: QUESTION_ID, expected_version: 3, due_at: savedReminder },
  });
});

test("an explicit probability outcome stays in the separately reviewed question Candidate", async ({ page }) => {
  const api = await mockResearch(page, { probability: true, savedSourceOnly: true });
  await page.goto(`/research?subject_id=${SUBJECT_ID}&section=thesis`);
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "回答", exact: true }).click();
  await expect(panel.getByLabel("概率结果")).toHaveValue("");
  await panel.getByLabel("概率结果").selectOption("OCCURRED");
  await expect(panel.getByLabel("结果观察时间（UTC）")).toHaveAttribute("required", "");
  await panel.getByLabel("结果观察时间（UTC）").fill("2026-09-25T10:00");
  await panel.getByLabel("答案摘要").fill("The synthetic report establishes the original threshold.");
  const savedSource = panel.getByRole("group", { name: "来源引用" }).getByRole("checkbox");
  await expect(savedSource).toBeChecked();
  await savedSource.uncheck();
  await panel.getByText(/我已复核所述的证据要求，所选来源均符合这些要求/).locator("input").check();
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel).toContainText("至少需要一个来源来回答跟踪的问题。");
  expect(api.writes).toEqual([]);
  await savedSource.check();
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0].body.tool_name).toBe("research_judgment_propose");
  expect((api.writes[0].body.arguments as Record<string, unknown>).request).toMatchObject({ payload: {
    kind: "open_question", action: "answer", question_id: QUESTION_ID, expected_version: 3,
    answer_summary: "Forecast outcome v1: OCCURRED\nObserved at (UTC): 2026-09-25T10:00:00.000Z\n\nThe synthetic report establishes the original threshold.",
    criteria_met: true, source_refs: [source.source],
  } });
});

test("insufficient forecast evidence can be proposed without attesting the criteria", async ({ page }) => {
  const api = await mockResearch(page, { probability: true });
  await page.goto(`/research?subject_id=${SUBJECT_ID}&section=thesis`);
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "回答", exact: true }).click();
  await panel.getByLabel("概率结果").selectOption("INSUFFICIENT_EVIDENCE");
  await expect(panel.getByLabel("结果观察时间（UTC）")).toHaveCount(0);
  await expect(panel.getByText(/我已复核所述的证据要求，所选来源均符合这些要求/)).toHaveCount(0);
  await panel.getByLabel("答案摘要").fill("The original filing archive has a coverage gap.");
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0].body.tool_name).toBe("research_judgment_propose");
  expect((api.writes[0].body.arguments as Record<string, unknown>).request).toMatchObject({
    payload: {
      action: "answer", question_id: QUESTION_ID, expected_version: 3,
      answer_summary: "Forecast outcome v1: INSUFFICIENT_EVIDENCE\n\nThe original filing archive has a coverage gap.",
      criteria_met: false, source_refs: [],
    },
  });
});

test("creating an evidence impact proposes one exact Candidate and never confirms it", async ({ page }) => {
  const api = await mockResearch(page);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  await page.getByRole("tab", { name: "研究证据", exact: true }).click();
  const panel = page.locator("#research-section-evidence-impact");
  await panel.getByRole("button", { name: "将证据关联到投资判断" }).click();
  await panel.getByLabel("投资判断修订与假设").selectOption({ label: "Demand remains resilient · v4 · 当前版本 · Gross margin remains above the planning threshold." });
  await panel.getByLabel("证据来源").selectOption({ label: "Synthetic revenue guidance · 证据 · evidence_019ff000-0000-7000-8000-000000000107" });
  await panel.getByLabel("判断依据").fill("The reported margin supports the assumption.");
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(1);
  const request = api.writes[0];
  expect(request.path).toBe("/api/tools/invoke");
  expect(request.body.tool_name).toBe("research_judgment_propose");
  expect((request.body.arguments as Record<string, unknown>).request).toMatchObject({
    operation: "research_state",
    case_id: SUBJECT_ID,
    payload: {
      kind: "evidence_impact",
      action: "create",
      thesis_revision_id: REVISION_ID,
      assumption_id: ASSUMPTION_ID,
      source: { kind: "EVIDENCE", source_id: SOURCE_ID },
      stance: "uncertain",
      rationale: "The reported margin supports the assumption.",
    },
    proposed_by: "user",
  });
  expect(request.body.confirmation).toBe("research_judgment_propose");
  expect(api.writes.some((item) => item.body.tool_name === "research_judgment_confirm")).toBe(false);
});

test("pending evidence Candidate shows exact source, pinned revision, assumption, stance, and action", async ({ page }) => {
  await mockResearch(page);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  const candidate = page.locator(".research-candidate").first();
  await expect(candidate).toContainText("证据影响 · 创建");
  await expect(candidate).toContainText(SOURCE_ID);
  await expect(candidate).toContainText(REVISION_ID);
  await expect(candidate).toContainText(ASSUMPTION_ID);
  await expect(candidate).toContainText("支持");
});

test("answering a tracked question requires criteria and source, while source failure blocks submit", async ({ page }) => {
  const api = await mockResearch(page);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  await page.getByRole("tab", { name: "研究判断", exact: true }).click();
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "回答", exact: true }).click();
  await panel.getByLabel("答案摘要").fill("The next report confirms the required margin.");
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByRole("alert")).toContainText("标准");
  await panel.locator("input[type=checkbox]").first().check();
  await panel.getByText(/我已复核所述的证据要求，所选来源均符合这些要求/).locator("input").check();
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByText("已生成候选提案", { exact: false })).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect((api.writes[0].body.arguments as Record<string, unknown>).request).toMatchObject({ payload: { kind: "open_question", action: "answer", question_id: QUESTION_ID, expected_version: 3, criteria_met: true, source_refs: [{ kind: "EVIDENCE", source_id: SOURCE_ID }] } });

  const failedPage = await page.context().newPage();
  await mockResearch(failedPage, { sourceFailure: true });
  await failedPage.goto(`/research#subject-${SUBJECT_ID}`);
  await failedPage.getByRole("tab", { name: "研究判断", exact: true }).click();
  const failedPanel = failedPage.locator("#research-section-questions");
  await expect(failedPanel.getByRole("alert")).toContainText("暂时无法读取来源和决策选项。数据恢复后可继续编写问题");
  await failedPanel.getByRole("button", { name: "回答", exact: true }).click();
  await expect(failedPanel.getByText("数据恢复后可继续编写问题", { exact: false })).toBeVisible();
  await expect(failedPanel.getByRole("button", { name: "提交提议" })).toBeDisabled();
  await failedPage.close();
});

test("question version conflict preserves the answer draft", async ({ page }) => {
  await mockResearch(page, { writeFailure: true });
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  await page.getByRole("tab", { name: "研究判断", exact: true }).click();
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "回答", exact: true }).click();
  await panel.getByLabel("答案摘要").fill("Keep this draft after a version conflict.");
  await panel.locator("input[type=checkbox]").first().check();
  await panel.getByText(/我已复核所述的证据要求，所选来源均符合这些要求/).locator("input").check();
  await panel.getByRole("button", { name: "提交提议" }).click();
  await expect(panel.getByRole("alert")).toContainText("VERSION_CONFLICT");
  await expect(panel.getByLabel("答案摘要")).toHaveValue("Keep this draft after a version conflict.");
});

test("lost journal save reads the original receipt before any repeat write", async ({page}) => {
  await mockResearch(page);
  let writes = 0, key = "";
  await page.route("**/api/console/api/tools/invoke", route => {
    const body = route.request().postDataJSON();
    if (body.tool_name === "research_get") return route.fulfill({json: {result: {ok: true, data: {items: []}}}});
    if (body.tool_name !== "research_memory_append") return route.fallback();
    writes++;
    key = body.arguments.request.idempotency_key;
    return route.abort();
  });
  await page.route("**/api/console/api/investment-process/receipts/read", route => {
    expect(route.request().postDataJSON().request_id).toBe(key);
    return route.fulfill({json: {request_id: key, status: "RECORDED",
      receipt: {subject_id: SUBJECT_ID, entry_type: "observation", journal_id: "journal_test"}}});
  });
  await page.goto("/research?subject_id=" + SUBJECT_ID + "&section=history");
  const panel = page.locator("#research-panel-history");
  await panel.getByRole("button", {name:"展开", exact:true}).first().click();
  await panel.getByRole("button", {name:"添加日志条目"}).click();
  await panel.getByLabel("标题").first().fill("Synthetic observation");
  await panel.getByLabel(/正文/).first().fill("Synthetic body");
  const save = panel.getByRole("button", {name:"保存", exact:true});
  await save.click();
  await expect(panel.getByText(/暂未核实保存结果/)).toBeVisible();
  await save.click();
  await expect(save).toBeHidden();
  expect(writes).toBe(1);
});
