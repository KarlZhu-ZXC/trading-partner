import { expect, test, type Page } from "@playwright/test";
import { RESEARCH_SAMPLE, DECISION_SAMPLE, syntheticResearchWorkspace, syntheticResearchLinks, syntheticDecisionReplay } from "../dev/research-workflow-fixtures";
import { syntheticHistoricalPlan } from "../tests/fixtures/historical-trade-plan";

async function setup(page: Page, wrongScope = false, replayPatch: () => Record<string, unknown> = () => ({}), location?: Record<string, unknown>) {
  const reads: string[] = [];
  const writes: string[] = [];
  const locations: unknown[] = [];
  await page.route("**/api/console/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (path === `/api/research/${RESEARCH_SAMPLE}/evidence-location` && location && route.request().method() === "POST") {
      locations.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: location } });
    }
    if (route.request().method() !== "GET") { writes.push(path); return route.fulfill({ status: 403, json: {} }); }
    reads.push(path);
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-replay-location-session" } });
    if (path === "/api/research") return route.fulfill({ json: syntheticResearchWorkspace() });
    if (path.endsWith("/evidence-links")) return route.fulfill({ json: { data: syntheticResearchLinks() } });
    if (path.endsWith("/replay")) return route.fulfill({ json: { data: { ...syntheticDecisionReplay(), ...replayPatch(), ...(wrongScope ? { subject_id: "case_other", title: "Wrong scope must stay hidden" } : {}) } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/research?subject_id=${RESEARCH_SAMPLE}&section=evidence`);
  return { reads, writes, locations };
}

test("Decision replay reads only the selected scope and discloses historical gaps", async ({ page }) => {
  const saved = syntheticDecisionReplay();
  const calls = await setup(page, false, () => ({ questions: [...saved.questions.map(question => ({
    ...question,
    history_availability: "COMPLETE", status_at_cutoff: "open", version_at_cutoff: 2,
    details_at_cutoff: { due_at: "2026-09-21T08:00:00Z",
      evidence_requirements: ["Requirement effective at the cutoff"] },
    confirmed_changes: [{ candidate_id: "synthetic-question-creation", reviewed_at: question.asked_at,
      action: "create", evidence_requirements: ["Original question requirement"] },
    { candidate_id: "synthetic-question-update", reviewed_at: saved.cutoff,
      action: "update_research", progress_note: "Original question progress" },
    { candidate_id: "synthetic-question-link", reviewed_at: saved.cutoff, action: "link_decision",
      decision_ids: [DECISION_SAMPLE], unavailable_decision_ids: ["synthetic-unavailable-decision"] },
    { candidate_id: "synthetic-later-answer", reviewed_at: "2027-01-01T00:00:00Z",
      action: "answer", answer_summary: "Later answer cannot appear" }],
  })), { question_id: "legacy-question", text: "Legacy question", asked_at: saved.cutoff }],
  revisions: saved.revisions.map(revision => ({
    ...revision, invalidations: [{
      invalidation_id: "inv_original", description: "Original risk condition",
      observable: "Original observable", severity: "hard", confirmed_at: saved.cutoff,
    }],
  })) }));
  const replay = page.locator("#research-decision-replay");
  await expect(replay.getByRole("heading", { name: "决策回放", exact: true })).toBeVisible();
  expect(calls.reads.some((path) => path.endsWith("/replay"))).toBe(false);
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  await expect(replay.getByText("历史状态不可用", { exact: true })).toBeVisible();
  await expect(replay.getByText(/v2 在决策截止时/)).toBeVisible();
  await expect(replay.getByText("Requirement effective at the cutoff", { exact: true })).toBeVisible();
  await replay.locator("summary").filter({ hasText: "问题已创建" }).press("Enter");
  await expect(replay.getByText("Original question requirement", { exact: true })).toBeVisible();
  await replay.locator("summary").filter({ hasText: "研究计划已更新" }).press("Enter");
  await expect(replay.getByText("Original question progress", { exact: true })).toBeVisible();
  await replay.locator("summary").filter({ hasText: "决策已关联" }).press("Enter");
  const linked = replay.getByRole("link", { name: "打开关联决策" });
  await expect(linked).toHaveAttribute("href", `/research?subject_id=${RESEARCH_SAMPLE}&section=evidence&decision_id=${DECISION_SAMPLE}`);
  await expect(linked).toHaveAttribute("target", "_blank");
  await expect(replay.getByText("关联决策不可用 · synthetic-unavailable-decision")).toBeVisible();
  await expect(replay.getByText(/Later answer cannot appear|Answer confirmed/)).toHaveCount(0);
  await expect(replay.getByText(/历史覆盖不完整/)).toBeVisible();
  await expect(replay.getByRole("region", { name: "历史假设" })).toContainText("Contracted demand supports");
  await replay.locator("summary").filter({ hasText: "历史失效条件" }).press("Enter");
  await expect(replay.getByText("Original observable", { exact: true })).toBeVisible();
  expect(calls.reads.filter((path) => path.endsWith("/replay"))).toEqual([`/api/research/${RESEARCH_SAMPLE}/decisions/${DECISION_SAMPLE}/replay`]);
  expect(calls.writes).toEqual([]);
});

test("a linked Decision opens its exact replay without disturbing the question draft", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const workspace = syntheticResearchWorkspace();
  const [subject, ...others] = workspace.subjects;
  const question = { ...subject.state.data.open_questions[0], status: "ANSWERED", decision_ids: [DECISION_SAMPLE] };
  const data = { ...subject.state.data, open_questions: [question] };
  const linkedWorkspace = { subjects: [{ ...subject, state: { ...subject.state, data } }, ...others] };
  const saved = syntheticDecisionReplay();
  const replayReads: string[] = [];
  const writes: string[] = [];
  await context.route("**/api/console/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/console", "");
    const send = (json: unknown) => route.fulfill({ json });
    if (request.method() !== "GET") {
      writes.push(path);
      return route.fulfill({ status: 403, json: {} });
    }
    if (path === "/api/research") return send(linkedWorkspace);
    if (path.endsWith("/evidence-links")) return send({ data: { ...syntheticResearchLinks(), decisions: [] } });
    if (path.endsWith("/replay")) {
      replayReads.push(path);
      return send({ data: saved });
    }
    return send({});
  });
  await page.goto(`/research?subject_id=${RESEARCH_SAMPLE}&section=thesis`);
  const panel = page.locator("#research-section-questions");
  await panel.getByRole("button", { name: "添加研究问题" }).click();
  const draft = panel.getByRole("textbox", { name: "问题", exact: true });
  await draft.fill("A separate question draft");
  const linked = panel.getByRole("link", { name: "历史决策", exact: true });
  await linked.focus();
  const opened = context.waitForEvent("page");
  await linked.press("Enter");
  const destination = await opened;
  const replay = destination.locator("#research-decision-replay");
  await expect(replay.getByRole("combobox", { name: "已复核决策" })).toHaveValue(DECISION_SAMPLE);
  await expect(replay).toContainText(saved.title);
  await replay.getByText("决策记录", { exact: true }).click();
  await expect(replay.getByText(saved.rationale, { exact: true })).toBeVisible();
  expect(replayReads).toEqual([`/api/research/${RESEARCH_SAMPLE}/decisions/${DECISION_SAMPLE}/replay`]);
  await destination.close();
  await expect(draft).toHaveValue("A separate question draft");
  expect(writes).toEqual([]);
});

test("a confirmed question change reads its source at the original confirmation time", async ({ page }) => {
  const source = { kind: "EVIDENCE", source_id: "synthetic-question-source" };
  const reviewedAt = "2026-09-18T09:00:00Z";
  const requests: URLSearchParams[] = [];
  const saved = syntheticDecisionReplay();
  await setup(page, false, () => ({ questions: saved.questions.map(question => ({
    ...question,
    confirmed_changes: [{ candidate_id: "question-confirmation", reviewed_at: reviewedAt,
      action: "update_research", source_refs: [source] }],
  })) }));
  await page.route(`**/api/console/api/research/${RESEARCH_SAMPLE}/evidence-source?**`, route => {
    requests.push(new URL(route.request().url()).searchParams);
    const first = requests.length === 1;
    return route.fulfill({ json: { data: {
      subject_id: RESEARCH_SAMPLE, source, as_of: first ? saved.cutoff : reviewedAt, block_count: 1,
      content: { block_index: 0, text_offset: 0, offset_basis: "REDACTED_DISPLAY_TEXT",
        text: first ? "Later source must stay hidden" : "Original question evidence" },
    } } });
  });
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  const questions = replay.getByRole("region", { name: "问题已存在" });
  await questions.locator("summary").filter({ hasText: "研究计划已更新" }).press("Enter");
  expect(requests).toHaveLength(0);
  await questions.getByRole("button", { name: "读取来源", exact: true }).click();
  await expect(questions.getByRole("alert")).toContainText("此段内容不可用");
  await expect(questions.getByText("Later source must stay hidden")).toHaveCount(0);
  await questions.getByRole("button", { name: "重试 源数据读取" }).click();
  await expect(questions.getByText("Original question evidence", { exact: true })).toBeVisible();
  expect(requests.map(query => [query.get("as_of"), query.get("source_id")])).toEqual([
    [reviewedAt, source.source_id], [reviewedAt, source.source_id],
  ]);
});

test("Research replay shows the exact saved Plan and preserves its decimal values and future intent", async ({ page }) => {
  const plan = syntheticHistoricalPlan(RESEARCH_SAMPLE);
  const calls = await setup(page, false, () => ({ trade_plan_id: plan.plan_id, trade_plan_version: plan.version, trade_plan: plan, coverage: { trade_plan: "COMPLETE" } }));
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  const historical = replay.getByRole("region", { name: "历史交易计划", exact: true });
  await expect(historical).toContainText(`${plan.plan_id} · v2`);
  await expect(historical).toContainText("9007199254740993.000000000000000001 USD");
  await expect(historical).toContainText("1.000000000000000001%");
  await expect(historical).toContainText("0.0000%");
  await expect(historical).toContainText("2027-01-01T00:00:00Z");
  await historical.getByText("原始计划笔记", { exact: true }).click();
  await expect(historical.getByText("Original Plan notes retained with this Decision.", { exact: true })).toBeVisible();
  await historical.getByText("Original entry threshold", { exact: true }).click();
  await expect(historical.getByText("0.000000010000000000001", { exact: true })).toBeVisible();
  await historical.getByText("Original future event intent", { exact: true }).click();
  await expect(historical.getByText("2027-06-01T00:00:00Z", { exact: true })).toBeVisible();
  expect(calls.reads.filter(path => /trade[-_]plans|readiness/u.test(path))).toEqual([]);
  expect(calls.writes).toEqual([]);
});

test("Research replay withholds missing, future and mismatched Plans while retaining the Decision", async ({ page }) => {
  const original = syntheticHistoricalPlan(RESEARCH_SAMPLE);
  const variants = [null, { ...original, notes: "Unverified Plan content", created_at: "2027-01-01T00:00:00Z" }, { ...original, notes: "Unverified Plan content", version: 3 }];
  let read = 0;
  const calls = await setup(page, false, () => ({ trade_plan_id: original.plan_id, trade_plan_version: 2, trade_plan: variants[read], coverage: { trade_plan: read++ === 0 ? "UNAVAILABLE" : "COMPLETE" } }));
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  for (let index = 0; index < variants.length; index += 1) {
    await replay.getByRole("button", { name: "加载回放", exact: true }).click();
    await expect.poll(() => read).toBe(index + 1);
    await expect(replay.getByRole("region", { name: "历史交易计划", exact: true })).toContainText(index === 0 ? "与该决策关联的精确交易计划版本不可用" : "无法与当前决策");
    await expect(replay.getByRole("region", { name: "历史假设" })).toContainText("Contracted demand supports");
    await expect(replay).not.toContainText("Unverified Plan content");
  }
  expect(calls.reads.filter(path => /trade[-_]plans|readiness/u.test(path))).toEqual([]);
  expect(calls.writes).toEqual([]);
});

test("A mismatched replay response never displays another Subject's historical data", async ({ page }) => {
  await setup(page, true);
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  await expect(replay.getByText(/未匹配所选的决策/)).toBeVisible();
  await expect(page.getByText("Wrong scope must stay hidden")).toHaveCount(0);
});

test("Decision replay rejects a changed cutoff for the same saved Decision", async ({ page }) => {
  const saved = syntheticDecisionReplay();
  let cutoff = saved.cutoff.replace("Z", ".000001Z");
  const calls = await setup(page, false, () => ({ cutoff }));
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  const load = replay.getByRole("button", { name: "加载回放", exact: true });
  await load.click();
  await expect(replay.getByText(/未匹配所选的决策/)).toBeVisible();
  await expect(replay.getByText("决策记录", { exact: true })).toHaveCount(0);
  cutoff = saved.cutoff;
  await load.click();
  await expect(replay.getByText("决策记录", { exact: true })).toBeVisible();
  expect(calls.reads.filter(path => path.endsWith("/replay"))).toEqual(
    Array(2).fill(`/api/research/${RESEARCH_SAMPLE}/decisions/${DECISION_SAMPLE}/replay`),
  );
  expect(calls.writes).toEqual([]);
});

test("Historical evidence opens the original field at the saved review cutoff", async ({ page }) => {
  const cutoff = syntheticDecisionReplay().cutoff;
  const asOf = "2026-09-01T08:00:00Z";
  const source = { kind: "OBSERVATION", source_id: "synthetic-observation-v1", monitor_id: null, rule_code: null };
  const locator = { kind: "OBSERVATION_BLOCK", fingerprint: "f".repeat(64), block_ordinal: 2, path: [], field: null };
  const original = { impact_id: "synthetic-historical-impact", version: 1, subject_id: RESEARCH_SAMPLE, source,
    assumption_id: "assumption_original", stance: "contradicts", rationale: "Original reviewed counterevidence",
    confirmed_at: cutoff, source_available: true, source_locator: locator, source_reviewed_as_of: asOf };
  const calls = await setup(page, false, () => ({ impacts: [
    original,
    { ...original, impact_id: "synthetic-future-impact", source_reviewed_as_of: cutoff.replace("Z", ".000001Z") },
    { ...original, impact_id: "synthetic-unavailable-impact", source_available: false },
  ] }), {
    subject_id: RESEARCH_SAMPLE, source, as_of: asOf, source_locator: locator, block_count: 1,
    author: "Original speaker", recorded_by: null, warning_codes: [],
    content: { block_index: 0, text_offset: 0, offset_basis: "REDACTED_DISPLAY_TEXT", next_block_index: null,
      next_text_offset: null, label: "原始观察段落 2", text: "Exact historical passage", content_redacted: false },
  });
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  const links = replay.getByRole("region", { name: "历史证据关联" });
  await expect(links).toContainText("在决策截止时间点无法验证已保存的位置。");
  await expect(links).toContainText("原始来源不可用。已保留复核链接。");
  expect(calls.locations).toEqual([]);
  await links.getByRole("button", { name: "读取选定字段", exact: true }).click();
  await expect(links.getByText("Exact historical passage", { exact: true })).toBeVisible();
  await expect(links.getByText("Original speaker", { exact: true })).toBeVisible();
  expect(calls.locations).toEqual([{ source, as_of: asOf, include_content: true, source_locator: locator, text_offset: 0 }]);
  expect(calls.writes).toEqual([]);
});

test("Replay remains readable at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  const replay = page.locator("#research-decision-replay");
  await replay.getByRole("combobox", { name: "已复核决策" }).selectOption(DECISION_SAMPLE);
  await replay.getByRole("button", { name: "加载回放", exact: true }).click();
  await expect(replay.getByText("历史状态不可用", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
