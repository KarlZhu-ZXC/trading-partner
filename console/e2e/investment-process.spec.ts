import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { syntheticHistoricalPlan } from "../tests/fixtures/historical-trade-plan";
import { syntheticPlaybookVersion } from "../dev/playbook-fixtures";

type Row = Record<string, unknown>;
const NOTE = "external_note_revision_process_one", OTHER = "external_note_revision_process_two";
const SUBJECT = "case_process_synthetic", DECISION = "decision_process_synthetic";
const AT = "2026-10-01T08:00:00Z", NOW = "2026-11-06T08:00:00Z";
const envelope = (data: unknown) => ({ ok: true, data, warnings: [], errors: [] });
const noteAnchor = (id = NOTE) => ({ kind: "note", note_revision_id: id });
const activityAnchor = (account = "synthetic-a", id = "fill-one") => ({ kind: "activity", provider: "schwab", account_ref: account, provider_transaction_id: id });
const decision = { decision_id: DECISION, subject_id: SUBJECT, title: "Reviewed synthetic investment", decision_type: "initiate_intent", primary_instrument_id: "equity:US:SAMPLE", decided_at: AT, recorded_at: AT, external_note_revision_id: NOTE,
  trade_plan_id: syntheticHistoricalPlan(SUBJECT).plan_id, trade_plan_version: 2 };
function tx(account: string, id: string, side = "BUY") {
  return { ...activityAnchor(account, id), kind: "trade", instrument_id: "equity:US:SAMPLE", side: side.toLowerCase(),
    quantity: "2", price: "101.125", fees: id === "fill-two" ? null : "0", currency: account === "synthetic-a" ? "USD" : "HKD", occurred_at: id === "fill-three" ? "2026-10-04T08:00:00Z" : "2026-10-02T08:00:00Z", source_type: "synthetic_saved_broker" };
}
function processDetail(anchor: Row = noteAnchor()): Row {
  return { anchor, generated_at: NOW,
    note: { note_revision_id: NOTE, title: "Original synthetic thinking", version: 1, observed_at: AT, source_timestamp: null, coverage: "FULL" },
    decisions: [decision], activities: [
      ["synthetic-a", "fill-one", "BUY"], ["synthetic-a", "fill-two", "BUY"],
      ["synthetic-a", "fill-three", "SELL"], ["synthetic-b", "fill-one", "BUY"],
    ].map(([account, id, side]) => ({ identity: activityAnchor(account, id), transaction: tx(account, id, side),
      ...(account === "synthetic-a" && id === "fill-one" ? {
        provider_order_id: "12345",
        execution_quote: { order_intent_id: "synthetic-intent", audit_id: "synthetic-audit",
          quote_at: "2026-10-02T07:59:59Z", quote_price: "101", quote_side: "ask",
          adverse_price_difference: "0.125", adverse_basis_points: "12.3762376" },
      } : {}),
      annotation: { annotation_id: `annotation-${account}-${id}`, version: 1, status: "LINKED_DECISION_PLAN", decision_id: DECISION, subject_id: SUBJECT, created_at: NOW, note: id === "fill-three" ? "Reduced after contrary evidence" : null } })),
    reviews: [{ run_id: "retro_process", period_start: "2026-10-02T00:00:00Z", period_end: NOW, generated_at: NOW,
      status: "COMPLETE", decision_ids: [DECISION], review_status: "ACCEPTED", reviewed_at: NOW,
      review_note: "Separate judgment quality from execution", action_items: ["Check the next filing"] }],
    coverage: { note: "COMPLETE", decisions: "COMPLETE", annotations: "COMPLETE", activities: "COMPLETE", reviews: "COMPLETE" }, warnings: [],
  };
}
function note(id = NOTE) {
  return { identity: { note_id: `note-${id}`, title: id === NOTE ? "First process note" : "Second process note", primary_instrument_id: "equity:US:SAMPLE" },
    revision: { note_revision_id: id, version: 1, observed_at: AT, coverage: "FULL", blocks: [] }, interpretation: null, review: null };
}
function replay(planOverrides: Row = {}) {
  const plan = syntheticHistoricalPlan(SUBJECT, planOverrides);
  return { subject_id: SUBJECT, decision_id: DECISION, title: decision.title, rationale: "Original rationale before execution", cutoff: AT, recorded_at: AT,
    generated_at: NOW, trade_plan_id: plan.plan_id, trade_plan_version: plan.version, trade_plan: plan,
    revisions: [], sources: [], coverage: { trade_plan: "COMPLETE", sources: "PARTIAL" }, warnings: [] };
}

async function setup(page: Page, start = "/decision-workbench#notes") {
  const processReads: Row[] = [], contentReads: string[] = [], writes: string[] = [], replayReads: string[] = [];
  const ranges = new Map<string, Row>(), navigation: string[] = [];
  const state = {
    detail: (anchor: Row): Row => processDetail(anchor),
    processStatus: 200, replayStatus: 200,
    replay: () => replay(),
    notes: [note(), note(OTHER)],
    hold: null as Promise<void> | null,
  };
  await page.route("**/api/console/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/console", "");
    const json = (data: unknown, status = 200) => route.fulfill({ status, json: data }).catch(() => undefined);
    if (path === "/api/session") return json({ token: "process-synthetic-console-session-only" });
    if (path.startsWith("/api/investment-process/sessions")) {
      navigation.push(path); expect(req.method()).toBe("POST");
      if (path.endsWith("/sessions")) {
        const id = String(navigation.length).padStart(32, "r");
        ranges.set(id, req.postDataJSON()); return json({ session_id: id });
      }
      const id = path.split("/").at(-2)!;
      if (path.endsWith("/close")) { ranges.delete(id); return json({ closed: true }); }
      return ranges.has(id) ? json({ session_id: id, ...ranges.get(id) }) : json({ detail: "Expired" }, 404);
    }
    if (path === "/api/investment-process/read") {
      expect(req.method()).toBe("POST");
      const anchor = req.postDataJSON().anchor;
      processReads.push(anchor);
      const body = state.detail(anchor), status = state.processStatus;
      if (state.hold) await state.hold;
      return json({ data: body }, status);
    }
    if (path === "/api/investment-process/plan-history/read") {
      const scope = req.postDataJSON();
      expect(scope).toEqual({ anchor: { kind: "decision", subject_id: SUBJECT, decision_id: DECISION }, plan_id: decision.trade_plan_id, bound_version: 2, after_version: 2 });
      navigation.push(path);
      return json({ data: { scope, cutoff: AT, as_of: NOW, has_more: false, versions: [{
        subject_id: SUBJECT, plan_id: decision.trade_plan_id, version: 3, status: "PAUSED", created_at: NOW,
        confirmed_by: "user", instrument_id: decision.primary_instrument_id, notes: "Paused after the later filing",
        proposed_by: "user", proposal_reason: `The revised guidance changed the risk limit\n来源：retro_previous / retro_review_previous v1 #1 · 原判断 ${DECISION}`,
      }] } });
    }
    if (req.method() !== "GET") { writes.push(path); return json({ detail: "Unexpected mutation" }, 403); }
    if (path === "/api/decision-workbench") return json({
      scope: url.searchParams.get("scope"), selected_subject_id: null, subjects: [], partial_failures: [],
      transactions: envelope({ transactions: [tx("synthetic-a", "fill-one"), tx("synthetic-b", "fill-one")] }),
      accounts: envelope({ accounts: [] }), timeline: envelope({ items: [] }), trade_cycles: envelope({ status: "COMPLETE", cycles: [{
        cycle_id: "cycle-synthetic-b", provider: "schwab", account_ref: "synthetic-b", instrument_id: "equity:US:SAMPLE",
        currency: "HKD", activity_ids: ["fill-one"], opened_at: AT, status: "OPEN", classification: "ACTIVE_TRADE", quality: "COMPLETE",
      }] }),
      activity_annotations: [], review_items: [], retro: envelope({ runs: [] }),
    });
    if (path === "/api/observations") return json({ data: { external_notes: state.notes, observation_sources: [] } });
    if (path === "/api/note-desk") return json({ data: { items: [
      { note_id: "note-home", note_revision_id: NOTE, title: "First process note", coverage: "FULL", version: 1, observed_at: AT, change: "NEW_USER_NOTE", instrument_id: "equity:US:SAMPLE" },
    ], has_more: false } });
    if (path.startsWith("/api/note-desk/")) {
      const revision = path.split("/").at(-1)!;
      const include = url.searchParams.get("include_content") === "true";
      if (include) {
        contentReads.push(revision);
        expect(url.searchParams.get("include_portfolio")).toBe("false");
      }
      return json({ data: { note_revision_id: revision, coverage: "FULL", version: 1,
        blocks: [{ index: 0, speaker_label: "Synthetic Author", speaker_kind: "NAMED_PERSON" }],
        content: include ? { block_index: 0, text_offset: 0, speaker_kind: "NAMED_PERSON", text: "Explicitly read original private passage" } : null,
      } });
    }
    if (path.endsWith("/replay")) { replayReads.push(path); return json({ data: state.replay() }, state.replayStatus); }
    if (path === "/api/agent/status") return json({ enabled: false, configured: false });
    return json({ items: [], data: {}, enabled: false, configured: false });
  });
  await page.goto(start);
  return { processReads, contentReads, writes, replayReads, state, ranges, navigation };
}

test("continuous review freezes exact membership, restores range and position, and returns focus to the source", async ({ page }) => {
  const result = await setup(page);
  result.state.detail = anchor => ({ ...processDetail(anchor), note: { note_revision_id: anchor.note_revision_id, title: String(anchor.note_revision_id), version: 1, coverage: "FULL", observed_at: AT },
    decisions: [], activities: [], reviews: [] });
  const session = page.getByRole("region", { name: "Continuous Review", exact: true });
  await page.getByLabel("搜索笔记").fill("process note");
  await session.getByLabel("回看顺序").selectOption("oldest");
  await session.getByRole("button", { name: "开始连续回看" }).click();
  await expect(session).toContainText("第 1 / 2 项");
  await session.getByRole("button", { name: "下一项" }).focus(); await page.keyboard.press("Enter");
  await expect(session).toContainText("第 2 / 2 项");
  await expect.poll(() => result.processReads.at(-1)).toEqual(noteAnchor(OTHER));
  result.state.notes.push(note("external_note_revision_process_third"));
  await session.getByRole("button", { name: "核对已存列表" }).click();
  await expect(session).toContainText("当前列表已变化");
  await expect(session.getByRole("button", { name: "下一项" })).toBeDisabled();
  const browserState = await page.evaluate(() => JSON.stringify(sessionStorage));
  expect(browserState).not.toMatch(/process note|external_note_revision|synthetic-a|private passage/u);
  await page.reload();
  await session.getByRole("button", { name: "继续上次回看" }).click();
  await expect(session).toContainText("第 2 / 2 项"); await expect(page.getByLabel("搜索笔记")).toHaveValue("process note");
  await session.getByRole("button", { name: "返回列表" }).click();
  await expect(page.getByRole("option", { name: /Second process note/ }).first()).toBeFocused();
  await expect(session.getByLabel("回看顺序")).toHaveValue("oldest");
  await session.getByRole("button", { name: "继续上次回看" }).click();
  await expect(session).toContainText("第 2 / 2 项");
  const newer = "external_note_revision_process_two_v2";
  result.state.notes[1] = {
    identity: { ...note(OTHER).identity, title: "Second process note updated" },
    revision: { ...note(OTHER).revision, note_revision_id: newer, version: 2 },
    interpretation: null, review: null,
  };
  await session.getByRole("button", { name: "核对已存列表" }).click();
  await expect(page.getByRole("option", { name: /Second process note updated/ })).toBeVisible();
  await session.getByRole("button", { name: "返回列表" }).click();
  const original = session.getByRole("region", { name: "Original Review Item" });
  await expect(original).toBeFocused();
  await expect(original).toContainText("The original note revision is outside the current list.");
  const readsBeforeReopen = result.processReads.length;
  await original.getByRole("button", { name: "View Investment Process" }).click();
  await expect.poll(() => result.processReads.slice(readsBeforeReopen)).toEqual([noteAnchor(OTHER)]);
  const [id] = result.ranges.keys();
  result.ranges.delete(id);
  await session.getByRole("button", { name: "继续上次回看" }).click();
  await expect(session).toContainText("This reading session expired");
  await expect(session.getByRole("button", { name: "开始连续回看" })).toBeVisible();
  expect(result.navigation.filter(path => path.endsWith("/sessions"))).toHaveLength(1);
  expect(result.contentReads).toEqual([]); expect(result.writes).toEqual([]);
});

for (const recovery of ["refresh", "in-place"] as const) {
  test(`${recovery} after an uncertain execution save verifies its original receipt without replaying or persisting the draft`, async ({ page }) => {
    const result = await setup(page, "/decision-workbench#execution");
    const submissions: Row[] = [], receiptReads: Row[] = [];
    await page.route("**/api/console/api/activity-annotations", async route => {
      submissions.push(route.request().postDataJSON()); await route.abort();
    });
    await page.route("**/api/console/api/investment-process/receipts/read", async route => {
      const received = route.request().postDataJSON(); receiptReads.push(received);
      const original = submissions[0];
      const note = recovery === "refresh" && receiptReads.length === 1 ? "Wrong saved note" : original.note;
      await route.fulfill({ json: { request_id: received.request_id, status: "RECORDED", receipt: {
        ...original, actor: "user", version: 1, annotation_id: "activity_annotation_recovered", note: undefined,
        note_sha256: createHash("sha256").update(`${original.idempotency_key}\n${note}`).digest("hex"),
        ...(recovery === "in-place" && receiptReads.length === 1 ? { account_ref: "other-account" } : {}),
      } } });
    });
    await page.getByRole("button", { name: "Review This Fill" }).first().click();
    await page.getByRole("combobox", { name: "Relationship", exact: true }).selectOption("UNPLANNED");
    await page.getByLabel("Execution Note").fill("Synthetic private save draft");
    await page.getByRole("button", { name: "Confirm Execution Review" }).click();
    await expect(page.getByText(/Save outcome is unconfirmed/)).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toMatch(/private save draft|synthetic-a|fill-one/u);
    if (recovery === "refresh") {
      page.on("dialog", dialog => dialog.accept());
      await page.reload();
      const recovered = page.getByRole("region", { name: "Recovered execution request" });
      await expect(recovered.getByText(/The receipt could not be verified/)).toBeVisible();
      await recovered.getByRole("button", { name: "Check Original Receipt" }).click();
    } else {
      const review = page.getByRole("region", { name: "Review Selected Fill" });
      const check = review.getByRole("button", { name: "Check Original Receipt" });
      await check.click();
      await expect(page.getByText(/original receipt could not be verified/)).toBeVisible();
      await expect(review.getByLabel("Execution Note")).toHaveValue("Synthetic private save draft");
      await expect(review.getByRole("button", { name: "Retry Same Execution Review" })).toBeEnabled();
      await check.click();
    }
    await expect(page.getByText(/Saved record verified · activity_annotation_recovered/)).toBeVisible();
    expect(result.processReads).toEqual([]);
    if (recovery === "in-place") {
      await page.getByRole("button", { name: "Review This Fill" }).nth(1).click();
      const second = page.getByRole("region", { name: "Review Selected Fill" });
      await second.getByLabel("Execution Note").fill("Second fill draft");
      await expect(page.getByRole("region", { name: "Recovered Execution Review" })).toBeVisible();
    }
    const view = recovery === "refresh"
      ? page.getByRole("region", { name: "Recovered execution request" })
        .getByRole("button", { name: "View Investment Process" })
      : page.getByRole("button", { name: "View Recovered Fill" });
    await view.click();
    await expect.poll(() => result.processReads).toEqual([activityAnchor()]);
    if (recovery === "in-place") {
      await expect(page.getByRole("region", { name: "Review Selected Fill" }).getByLabel("Execution Note")).toHaveValue("Second fill draft");
    }
    expect(submissions).toHaveLength(1);
    expect(receiptReads).toEqual(Array.from({ length: 2 },
      () => ({ request_id: submissions[0].idempotency_key })));
    expect(await page.evaluate(() => sessionStorage.getItem("trading-partner:journal-receipt:execution"))).toBeNull();
  });
}

test("cancelling a pending Investment Process load keeps focus and defers the read", async ({ page }) => {
  const { processReads } = await setup(page);
  const open = page.getByRole("button", { name: "View Investment Process", exact: true });
  await open.focus();
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  const chunks = /\/_next\/static\/chunks\/.*\.js$/u;
  await page.route(chunks, async route => { await hold; await route.continue(); });
  const requested = page.waitForRequest(request => chunks.test(request.url()));
  try {
    await page.keyboard.press("Enter");
    await requested;
    const close = page.getByRole("button", { name: "Close Investment Process", exact: true });
    await expect(close).toHaveAttribute("aria-expanded", "true");
    expect(processReads).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(open).toBeFocused();
    await expect(open).toHaveAttribute("aria-expanded", "false");
  } finally {
    release();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Related Period Reviews" })).toBeVisible();
  expect(processReads).toEqual([noteAnchor()]);
});

test("Journal assembles the exact source, original Plan, separate accounts and later review on demand", async ({ page }) => {
  const result = await setup(page);
  const readAt = "2026-09-30T20:00:00+08:00";
  const citation = `来源：retro_previous / retro_review_original v1 #2 · 原判断 decision_earlier · 读取截止 ${readAt}`;
  result.state.replay = () => ({
    ...replay(), rationale: `Original rationale before execution\n${citation}\n${citation}\n来源：retro_previous / retro_review_original v1 #1 · 原判断 decision_earlier · 读取截止 ${NOW}`,
  });
  const citedReads: string[] = [];
  const actionReads: string[] = [];
  let olderAttempts = 0;
  await page.route("**/api/console/api/retro/action-follow-ups?*", route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("through")).toBe(readAt);
    expect(query.get("action")).toBe("2");
    actionReads.push(route.request().method());
    const earlier = query.get("before");
    if (earlier) {
      expect(earlier).toBe("journal_before");
      olderAttempts++;
    }
    return route.fulfill({ json: { data: { source: {
      run_id: "retro_previous", review_id: "retro_review_original", version: 1, action: 2,
    }, as_of: "2026-09-30T12:00:00Z", next_before: earlier ? null : "journal_before", deadline: null,
    items: earlier && olderAttempts > 1 ? [{ journal_id: "journal_older", created_at: "2026-09-30T08:00:00Z", status: "REVISED", note: "Earlier saved follow-up" }]
      : [{ journal_id: "journal_before", created_at: readAt, status: "APPLIED", note: "Checked before the Decision" }],
    } } });
  });
  await page.route("**/api/console/api/retro/retro_previous/review-versions/1?*", route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("review_id")).toBe("retro_review_original");
    expect(query.get("cutoff")).toBe(readAt);
    citedReads.push(route.request().method());
    return route.fulfill({ json: { data: {
      run_id: "retro_previous", review_id: "retro_review_original", version: 1, status: "ACCEPTED",
      reviewed_by: "user", created_at: "2026-09-28T08:00:00Z", note_markdown: "Original review note",
      action_items: ["Different action", "Read the dated source first"],
    } } });
  });
  const open = page.getByRole("button", { name: "View Investment Process", exact: true });
  await expect(open).toBeVisible();
  expect(result.processReads).toEqual([]); expect(result.contentReads).toEqual([]);
  await open.click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await expect(detail).toContainText("Original rationale before execution");
  await expect(detail).toContainText("The cited action’s read cutoff could not be verified.");
  expect(citedReads).toEqual([]);
  await detail.locator("summary").filter({ hasText: "Read Cited Review Action 2" }).click();
  await expect(detail).toContainText("Read the dated source first");
  expect(actionReads).toEqual([]);
  await detail.getByText("Follow-Ups at Cited Cutoff", { exact: true }).click();
  await expect(detail.getByRole("region", { name: "Follow-Ups at Cited Cutoff" }))
    .toContainText("Checked before the Decision");
  expect(actionReads).toEqual(["GET"]);
  const history = detail.getByRole("region", { name: "Follow-Ups at Cited Cutoff" });
  await history.getByRole("button", { name: "Read Earlier Cited Follow-Ups" }).click();
  await expect(history).toContainText("The requested follow-up page could not be verified.");
  await expect(history).toContainText("Checked before the Decision");
  await history.getByRole("button", { name: "Retry Cited Follow-Ups" }).click();
  await expect(history).toContainText("Earlier saved follow-up");
  expect(olderAttempts).toBe(2);
  await expect(detail.getByText("Different action", { exact: true })).toHaveCount(0);
  const followUp = detail.getByRole("link", { name: "Open Period Review Follow-Up", exact: true });
  const href = new URL(await followUp.getAttribute("href") ?? "", "http://localhost");
  expect(href.pathname).toBe("/retro");
  expect(Object.fromEntries(href.searchParams)).toEqual({
    run_id: "retro_previous", review_id: "retro_review_original", version: "1", cutoff: readAt, action: "2",
  });
  expect(citedReads).toEqual(["GET"]);
  await detail.locator("summary").filter({ hasText: "Historical Trade Plan" }).click();
  await expect(detail.getByRole("region", { name: "Historical Trade Plan" })).toContainText("9007199254740993.000000000000000001");
  const execution = detail.getByRole("region", { name: "Related Execution" });
  await expect(execution).toContainText("ETIC-A"); await expect(execution).toContainText("ETIC-B");
  await expect(execution).toContainText("USD"); await expect(execution).toContainText("HKD");
  await expect(execution).toContainText("Reduced after contrary evidence");
  await expect(execution).toContainText("Unavailable");
  await expect(detail).toContainText("Check the next filing");
  await expect(detail.getByRole("link", { name: "Review Portfolio Performance" })).toHaveAttribute("href", "/portfolio#performance");
  expect(result.contentReads).toEqual([]);
  await detail.getByRole("button", { name: "Read Original Private Note" }).click();
  await expect(detail).toContainText("Explicitly read original private passage");
  await expect(detail).toContainText("Synthetic Author");
  expect(result.contentReads).toEqual([NOTE]);
  expect(result.processReads).toEqual([noteAnchor()]);
  expect(result.replayReads).toEqual([`/api/research/${SUBJECT}/decisions/${DECISION}/replay`]);
  expect(result.writes).toEqual([]);
});

test("Investment Process reads a summary-only revision's saved text on demand", async ({ page }) => {
  const result = await setup(page);
  result.state.detail = anchor => {
    const detail = processDetail(anchor);
    return { ...detail, note: { ...detail.note as Row, coverage: "SUMMARY_ONLY" },
      decisions: [], activities: [], reviews: [], coverage: { note: "PARTIAL" } };
  };
  const offsets: string[] = [];
  await page.route(`**/api/note-desk/${NOTE}?*`, route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("include_content")).toBe("true");
    expect(query.get("include_portfolio")).toBe("false");
    const offset = query.get("text_offset")!;
    offsets.push(offset);
    return route.fulfill({ json: { data: { note_revision_id: NOTE, coverage: "SUMMARY_ONLY",
      blocks: [{ index: 0, speaker_kind: "UNATTRIBUTED", speaker_label: "Cached original text" }],
      content: { block_index: 0, text_offset: Number(offset), speaker_kind: "UNATTRIBUTED",
        content_basis: "CACHED_LIST_TEXT", text: offset === "0" ? "First saved passage" : "Continued saved passage",
        next_text_offset: offset === "0" ? 20 : null } } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  const open = detail.getByRole("button", { name: "Read Cached Original Text" });
  await expect(open).toBeVisible();
  expect(offsets).toEqual([]);
  await open.click();
  const note = detail.getByRole("region", { name: "Cached Original Note" });
  await expect(note).toContainText("First saved passage");
  await expect(note).toContainText("完整及作者归属尚未核验");
  await note.getByRole("button", { name: "继续阅读本段" }).click();
  await expect(note).toContainText("Continued saved passage");
  await expect(detail.getByText("Saved Conclusions & Position Assumptions")).toHaveCount(0);
  expect(offsets).toEqual(["0", "20"]);
  expect(result.writes).toEqual([]);
});

test("a linked reduction opens its own note, rationale, sell and review from the original buy", async ({ page }) => {
  const result = await setup(page);
  const reduction = { ...decision, decision_id: "decision_process_reduction", title: "Reduce after contrary evidence",
    decision_type: "reduce_intent", external_note_revision_id: OTHER, trade_plan_id: null, trade_plan_version: null };
  const reductionAnchor = { kind: "decision", subject_id: SUBJECT, decision_id: reduction.decision_id };
  const originalAnchor = { ...reductionAnchor, decision_id: DECISION };
  result.state.detail = anchor => {
    const original = processDetail(anchor);
    const activities = original.activities as { identity: Row; transaction: Row; annotation: Row }[];
    if (anchor.decision_id !== reduction.decision_id) return { ...original, activities: activities.slice(0, 2), reviews: [] };
    const sell = activities[2];
    return { ...original, note: { ...original.note as Row, note_revision_id: OTHER, title: "Later evidence note" },
      decisions: [reduction], activities: [{ ...sell, annotation: { ...sell.annotation, decision_id: reduction.decision_id } }],
      reviews: (original.reviews as Row[]).map(row => ({ ...row, decision_ids: [reduction.decision_id] })) };
  };
  await page.route(`**/decisions/${reduction.decision_id}/replay`, route => route.fulfill({
    json: { data: { ...replay(), ...reduction, trade_plan: null, coverage: { trade_plan: "NOT_APPLICABLE" },
      rationale: "The filing invalidated the original forecast" } },
  }));
  const linkReads: string[] = [];
  await page.route(/\/investment-process\/decisions\/[^/]+\/[^/]+\/links(?:\?.*)?$/, route => {
    expect(route.request().method()).toBe("GET");
    const url = new URL(route.request().url());
    const id = url.pathname.split("/").at(-2)!;
    linkReads.push(id);
    const original = id === DECISION;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (offset) expect(url.searchParams.get("as_of")).toBe(NOW);
    return route.fulfill({ json: { data: { anchor: original ? originalAnchor : reductionAnchor,
      predecessor: original ? null : decision, follow_ups: original ? offset ? [reduction] : Array.from({ length: 20 }, (_, i) => ({
        ...decision, decision_id: `decision_fixture_${i}`, title: `Later judgment ${i}`,
      })) : [], coverage: "COMPLETE", as_of: NOW, offset, has_more: original && !offset } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await expect(detail).toContainText("Original rationale before execution");
  await expect(detail).toContainText("fill-one");
  await expect(detail).toContainText("fill-two");
  await expect(detail).not.toContainText("fill-three");
  expect(linkReads).toEqual([]);
  await detail.getByText("Linked Decisions", { exact: true }).click();
  await expect(detail.getByRole("button", { name: "View Later judgment 0", exact: true })).toBeVisible();
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  await expect(detail.getByText("Linked Decisions", { exact: true })).toHaveCount(0);
  await detail.getByLabel("Replay Period").selectOption("followup");
  await detail.getByText("Linked Decisions", { exact: true }).click();
  await detail.getByRole("button", { name: "Next 20", exact: true }).click();
  await detail.getByRole("button", { name: `View ${reduction.title}` }).click();
  await expect(detail).toBeFocused();
  await expect(detail).toContainText("Later evidence note");
  await expect(detail).toContainText("The filing invalidated the original forecast");
  await expect(detail).toContainText("fill-three");
  await expect(detail).toContainText("Check the next filing");
  await expect(detail).not.toContainText("fill-one");
  await detail.getByText("Linked Decisions", { exact: true }).click();
  await detail.getByRole("button", { name: `View ${decision.title}` }).click();
  await expect(detail).toContainText("Original rationale before execution");
  result.state.processStatus = 409;
  await detail.getByRole("button", { name: "Return to Starting Record" }).click();
  await expect(detail.getByText(/Previously loaded context remains below/)).toBeVisible();
  await expect(detail).toBeFocused();
  await expect(detail).toContainText("Original synthetic thinking");
  await expect(detail).toContainText("fill-one");
  await expect(detail).not.toContainText("Later evidence note");
  result.state.processStatus = 200;
  await detail.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(detail.getByRole("button", { name: "Reload Investment Process" })).toBeEnabled();
  await expect(detail.getByText(/Previously loaded context remains below/)).toHaveCount(0);
  expect(result.processReads).toEqual([noteAnchor(), reductionAnchor, originalAnchor, noteAnchor(), noteAnchor()]);
  expect(result.contentReads).toEqual([]);
  expect(result.writes).toEqual([]);
});

test("position assumptions open only from an explicitly read conclusion for the same note revision", async ({ page }) => {
  const result = await setup(page);
  const reads: string[] = [];
  await page.route(`**/api/console/api/note-desk/${NOTE}?*`, async route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("scope")).toBe("conclusions");
    expect(query.get("include_portfolio")).toBe("false");
    const cutoff = query.get("cutoff_decision_id");
    const scope = { note_revision_id: NOTE, cutoff_decision_id: cutoff, cutoff: cutoff ? AT : null };
    const earlier = { note_revision_id: NOTE, entry_kind: "PERSONAL_CONCLUSION", journal_id: "journal_earlier", title: "Original position estimate", created_at: AT };
    if (!query.has("journal_id")) {
      reads.push(cutoff ? "cutoff titles" : "titles");
      if (cutoff) expect(cutoff).toBe(DECISION);
      return route.fulfill({ json: { data: { ...scope, discussion_coverage: "PARTIAL", discussion_history: [
        ...(!cutoff ? [{ ...earlier, journal_id: "journal_scenario", title: "Two planned entries", created_at: NOW }] : []),
        earlier,
        { note_revision_id: OTHER, entry_kind: "PERSONAL_CONCLUSION", journal_id: "journal_other", title: "Different revision", created_at: NOW },
      ] } } });
    }
    const journal = cutoff ? "journal_earlier" : "journal_scenario";
    expect(query.get("journal_id")).toBe(journal);
    expect(query.get("include_content")).toBe("true");
    reads.push(cutoff ? "cutoff body" : "body");
    return route.fulfill({ json: { data: { ...scope, discussion_content: {
      note_revision_id: NOTE, journal_id: journal, created_at: cutoff ? AT : NOW, text_offset: 0,
      text: cutoff ? "Synthetic first entry estimate" : "Synthetic saved second entry at 95"
    } } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  const history = detail.locator("summary").filter({ hasText: "Saved Conclusions & Position Assumptions" });
  await expect(history).toBeVisible();
  expect(reads).toEqual([]);
  await history.click();
  await expect(detail.getByText("Two planned entries")).toBeVisible();
  await expect(detail.getByText("Different revision")).toHaveCount(0);
  expect(reads).toEqual(["titles"]);
  await detail.getByRole("article").filter({ hasText: "Two planned entries" }).getByRole("button", { name: "Read Saved Conclusion" }).click();
  await expect(detail).toContainText("Synthetic saved second entry at 95");
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  await expect(detail.getByText("Synthetic saved second entry at 95")).toHaveCount(0);
  expect(reads).toEqual(["titles", "body"]); expect(result.writes).toEqual([]);
  await history.click();
  await expect(detail.getByText("Original position estimate")).toBeVisible();
  await expect(detail.getByText("Two planned entries")).toHaveCount(0);
  expect(reads).toEqual(["titles", "body", "cutoff titles"]);
  await detail.getByRole("button", { name: "Read Saved Conclusion" }).click();
  await expect(detail).toContainText("Synthetic first entry estimate");
  expect(reads).toEqual(["titles", "body", "cutoff titles", "cutoff body"]);
});

test("original intent compares exact native-currency fills and opens later Plan notes separately", async ({ page }) => {
  const result = await setup(page);
  const changedPlan = syntheticHistoricalPlan(SUBJECT, { version: 3, reference_price: "103.25" });
  const planEnd = "2026-10-02T08:00:00.123456Z";
  const laterFill = "2026-10-02T04:00:00.123457-04:00";
  result.state.detail = anchor => {
    const detail = processDetail(anchor);
    const activities = (detail.activities as Row[]).map(activity => {
      const id = (activity.identity as Row).provider_transaction_id;
      if (id === "fill-three") return { ...activity, transaction: { ...activity.transaction as Row, occurred_at: laterFill } };
      if (id === "fill-two") return { ...activity, annotation: { ...activity.annotation as Row, trade_plan_id: changedPlan.plan_id, trade_plan_version: 3 } };
      return activity;
    });
    return { ...detail, activities: [...activities, {
      identity: activityAnchor("synthetic-a", "fill-missing"),
      transaction: null,
      annotation: { status: "LINKED_DECISION_PLAN", version: 1, subject_id: SUBJECT, decision_id: DECISION },
    }] };
  };
  result.state.replay = () => replay({
    valid_from: AT, valid_until: planEnd, reference_price: "100",
  });
  let linkedReads = 0;
  let reviewReads = 0;
  await page.route("**/api/console/api/retro/retro_previous/review-versions/1?*", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("review_id")).toBe("retro_review_previous");
    expect(params.get("cutoff")).toBe(NOW);
    reviewReads++;
    return route.fulfill({ json: { data: {
      run_id: "retro_previous", review_id: "retro_review_previous", version: 1,
      status: "ACCEPTED", reviewed_by: "user", created_at: AT,
      note_markdown: "Original accepted source", action_items: ["Recheck risk after the filing"],
    } } });
  });
  await page.route("**/api/console/api/investment-process/activity-plan/read", route => {
    linkedReads++;
    const scope = route.request().postDataJSON();
    expect(scope).toEqual({ anchor: activityAnchor("synthetic-a", "fill-two"), annotation_version: 1,
      recorded_at: NOW, subject_id: SUBJECT, plan_id: changedPlan.plan_id, plan_version: 3 });
    return route.fulfill({ json: { data: { scope, plan: changedPlan } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await detail.locator("summary").filter({ hasText: "Plan and Actual Execution" }).click();
  const comparison = detail.getByRole("region", { name: "Execution Comparison" });
  await expect(comparison).toContainText("4 comparable fill records");
  await comparison.getByText("Excluded Activities", { exact: true }).click();
  await expect(comparison.getByText(/fill-missing · The exact activity source is unavailable/)).toBeVisible();
  await expect(comparison).toContainText("USD · BUY · 4 observed units · 2 fills");
  await expect(comparison).toContainText("HKD · BUY · 2 observed units · 1 fill");
  await expect(comparison).toContainText("Decision direction BUY, recorded fill SELL");
  await expect(comparison).toContainText("No verified position denominator");
  await expect(comparison).toContainText("1.125 USD per unit · 112.50 bps");
  await expect(comparison).toContainText("Fill and Plan currencies differ.");
  await expect(comparison.getByText(planEnd, { exact: false })).toBeVisible();
  const lateFill = comparison.getByRole("article").filter({ hasText: "fill-three" });
  await expect(lateFill.getByText(laterFill, { exact: true })).toBeVisible();
  await expect(lateFill).toContainText("Outside the original active window");
  await expect(comparison.getByRole("article").filter({ hasText: "fill-two" }))
    .toContainText("Original Plan window · UNKNOWN The exact original Plan version could not be verified");
  expect(linkedReads).toBe(0);
  const execution = detail.getByRole("region", { name: "Related Execution" });
  await expect(execution.getByText(laterFill, { exact: true })).toBeVisible();
  await execution.getByRole("button", { name: "Read Linked Plan" }).click();
  await expect(execution.getByText("103.25 USD", { exact: true })).toBeVisible();
  expect(linkedReads).toBe(1);
  await expect(detail.getByRole("region", { name: "Related Execution" })).toContainText(
    "Slippage vs Saved Preview Quote · 0.125 USD per unit · 12.38 bps adverse · Schwab ask 101",
  );
  await expect(comparison).toContainText("Reduced after contrary evidence");
  expect(result.navigation).toEqual([]);
  await comparison.getByRole("button", { name: "Read Later Plan Versions" }).click();
  const changes = comparison.getByRole("region", { name: "Later Plan Versions" });
  await expect(changes).toContainText("v3 · PAUSED"); await expect(changes).toContainText("Paused after the later filing");
  await expect(changes).toContainText("Proposal reason (user) · The revised guidance changed the risk limit");
  expect(reviewReads).toBe(0);
  await changes.getByText("Read Cited Review Action 1", { exact: true }).click();
  await expect(changes.getByText("Recheck risk after the filing", { exact: true })).toBeVisible();
  expect(reviewReads).toBe(1);
  await expect(comparison).toContainText(decision.trade_plan_id + " · v2");
  await expect(comparison).toContainText("Outside the original active window");
  expect(result.writes).toEqual([]); expect(result.contentReads).toEqual([]);
});

test("later Plan pages keep their first read time until history is reopened", async ({ page }) => {
  await setup(page);
  const later = "2026-11-07T12:00:00Z";
  const scopes: Row[] = [];
  await page.route("**/api/console/api/investment-process/plan-history/read", route => {
    const scope = route.request().postDataJSON();
    scopes.push(scope);
    const first = scope.after_version === 2;
    const asOf = scope.as_of ?? (scopes.length === 1 ? NOW : later);
    const versions = Array.from({ length: first ? 10 : 1 }, (_, index) => ({
      subject_id: SUBJECT, plan_id: decision.trade_plan_id, version: scope.after_version + index + 1,
      status: "PAUSED", created_at: NOW, confirmed_by: "user",
      instrument_id: decision.primary_instrument_id, notes: "Saved revision",
    }));
    return route.fulfill({ json: { data: { scope, cutoff: AT, as_of: asOf, versions, has_more: first } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  await page.getByRole("region", { name: "Investment Process Details" })
    .locator("summary").filter({ hasText: "Plan and Actual Execution" }).click();
  const open = page.getByRole("button", { name: "Read Later Plan Versions" });
  await open.click();
  const changes = page.getByRole("region", { name: "Later Plan Versions" });
  await changes.getByRole("button", { name: "Next 10" }).click();
  await expect(changes.getByText("v13 · PAUSED")).toBeVisible();
  await changes.getByRole("button", { name: "Previous 10" }).click();
  await expect(changes.getByText("v3 · PAUSED", { exact: true })).toBeVisible();
  await changes.getByRole("button", { name: "Close Version History" }).click();
  await open.click();
  await expect(changes.getByText("v3 · PAUSED", { exact: true })).toBeVisible();
  expect(scopes.map(({ as_of, after_version }) => [as_of, after_version])).toEqual([
    [undefined, 2], [NOW, 12], [NOW, 2], [undefined, 2],
  ]);
});

test("fill entry keeps its exact account scope and tolerates independently missing sources", async ({ page }) => {
  const result = await setup(page, "/decision-workbench#execution");
  const orderId = "9007199254740993";
  const brokerReads: unknown[] = [];
  let failMarketRead = true;
  let wrongWindow = true;
  await page.route("**/api/investment-process/broker-execution-time/read", route => {
    const body = route.request().postDataJSON();
    brokerReads.push(body);
    if (body.confirmation === "read_broker_execution_and_sip" && failMarketRead) {
      failMarketRead = false;
      return route.fulfill({ status: 503, json: { detail: "Synthetic execution comparison unavailable" } });
    }
    const market = body.confirmation === "read_broker_execution_and_sip" ? {
      source: "alpaca_sip", side: "ask", low: "101.10", high: "101.15",
      adverse_price_difference_low: "-0.025", adverse_price_difference_high: "0.025",
      adverse_basis_points_low: "-2.4716", adverse_basis_points_high: "2.4728",
      window_start: "2026-10-02T08:00:00.122Z", window_end: wrongWindow ? "2026-10-02T08:00:00.125Z" : "2026-10-02T08:00:00.124Z",
      opening_quote_at: "2026-10-02T08:00:00.121999999Z", updates: 2,
    } : null;
    return route.fulfill({ json: { data: { anchor: body.anchor, source: "schwab_order_detail",
      executed_at: "2026-10-02T08:00:00.123Z", observed_at: NOW, fractional_digits: 3,
      matched_by: "SAME_SECOND", execution_effect: false, market_quote_range: market } } });
  });
  result.state.detail = anchor => ({ ...processDetail(anchor), note: null,
    activities: [{ identity: anchor, transaction: { ...tx(String(anchor.account_ref), "fill-one"), currency: "USD" }, provider_order_id: orderId,
      market_quote_configured: true,
      order_receipt: { order_intent_id: "synthetic_order", provider_order_id: orderId,
        preview_created_at: "2026-08-22T10:00:00Z", acknowledged_at: "2026-08-22T10:00:04Z",
        reference_price: "105.25", reference_at: "2026-08-22T09:59:59Z",
        reference_price_basis: null, reference_time_basis: null },
      execution_quote_gap: "PREVIEW_QUOTE_BASIS_UNAVAILABLE",
      annotation: { status: "LINKED_DECISION_PLAN", version: 1, decision_id: DECISION, subject_id: SUBJECT } }],
    reviews: [], coverage: { note: "UNAVAILABLE", decisions: "COMPLETE", activities: "PARTIAL", reviews: "UNAVAILABLE" } });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).nth(1).click();
  await expect(page.getByRole("heading", { name: "Investment Process", exact: true })).toBeVisible();
  await expect(page.getByText("The exact linked note is unavailable. Other saved records remain visible.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Related Execution" }).getByRole("button", { name: "查看成交复盘" })).toBeVisible();
  const execution = page.getByRole("region", { name: "Related Execution" });
  await expect(execution.getByText(orderId, { exact: true })).toBeVisible();
  const timeline = execution.locator("details").filter({ hasText: "Saved Order Timeline" });
  const readTime = timeline.getByRole("button", { name: "Read Schwab Execution Time" });
  await expect(readTime).toBeHidden();
  await timeline.getByText("Saved Order Timeline", { exact: true }).click();
  await expect(timeline.getByText("Local Submit Acknowledgment", { exact: true })).toBeVisible();
  await expect(execution.getByText("2026-08-22T10:00:04Z", { exact: true })).toBeVisible();
  await expect(execution.getByText("Unverified", { exact: true })).toHaveCount(2);
  expect(brokerReads).toEqual([]);
  await readTime.click();
  await expect(timeline.getByText("2026-10-02T08:00:00.123Z", { exact: true })).toBeVisible();
  expect(brokerReads).toEqual([{ anchor: activityAnchor("synthetic-b"), confirmation: "read_broker_execution" }]);
  await execution.getByRole("button", { name: "Compare with SIP Quotes" }).click();
  await expect(execution.getByText(/The SIP comparison could not be verified/)).toBeVisible();
  await expect(execution.getByText("2026-10-02T08:00:00.123Z", { exact: true })).toBeVisible();
  await expect(execution.getByText("101.10–101.15 USD", { exact: true })).toHaveCount(0);
  await execution.getByRole("button", { name: "Compare with SIP Quotes" }).click();
  await expect(execution.getByText("The SIP quote window could not be verified.")).toBeVisible();
  await expect(execution.getByText("2026-10-02T08:00:00.123Z", { exact: true })).toBeVisible();
  await expect(execution.getByText("101.10–101.15 USD", { exact: true })).toHaveCount(0);
  wrongWindow = false;
  await execution.getByRole("button", { name: "Compare with SIP Quotes" }).click();
  await expect(execution.getByText("101.10–101.15 USD", { exact: true })).toBeVisible();
  await expect(execution.getByText("-0.025 to 0.025 USD per share", { exact: true })).toBeVisible();
  expect(brokerReads[1]).toEqual({ anchor: activityAnchor("synthetic-b"), confirmation: "read_broker_execution_and_sip" });
  expect(brokerReads[2]).toEqual(brokerReads[1]);
  await page.route("**/api/investment-process/broker-execution-time/read", route =>
    route.fulfill({ status: 503, json: {
      detail: "Schwab authorization could not be verified. Check Schwab sign-in in Operations.",
    } }), { times: 1 });
  await execution.getByRole("button", { name: "Read Schwab Execution Time" }).click();
  await expect(execution.getByText(/Check Schwab sign-in in Operations/)).toBeVisible();
  await expect(execution.getByText("2026-10-02T08:00:00.123Z", { exact: true })).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toBeVisible();
  expect(result.processReads).toEqual([activityAnchor("synthetic-b")]);
  expect(result.contentReads).toEqual([]); expect(result.writes).toEqual([]);
});

test("Schwab execution remains readable for a source order without a local receipt", async ({ page }) => {
  const result = await setup(page, "/decision-workbench#execution");
  result.state.detail = anchor => ({ ...processDetail(anchor), note: null, decisions: [],
    activities: [{ identity: anchor, transaction: tx(String(anchor.account_ref), String(anchor.provider_transaction_id)),
      provider_order_id: "9007199254740993" }] });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).first().click();
  const execution = page.getByRole("region", { name: "Related Execution" });
  await expect(execution.getByRole("button", { name: "Read Schwab Execution Time" })).toBeVisible();
  await expect(execution.getByText("Saved Order Timeline", { exact: true })).toHaveCount(0);
});

test("primary Notes offers keyboard access at narrow width without requiring a formal Decision", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await setup(page, "/");
  result.state.detail = anchor => ({ ...processDetail(anchor), decisions: [], activities: [], reviews: [] });
  expect(result.contentReads).toEqual([]);
  await page.getByRole("button", { name: /^打开笔记 ·/ }).click();
  await expect.poll(() => result.contentReads).toEqual([NOTE]);
  await page.getByRole("button", { name: "View Investment Process", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/No Decision is linked to this note version/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Read Original Private Note" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(result.replayReads).toEqual([]); expect(result.contentReads).toEqual([NOTE]); expect(result.writes).toEqual([]);
  result.state.detail = anchor => ({ ...processDetail(anchor), note: { ...processDetail().note as Row, coverage: "SUMMARY_ONLY" },
    decisions: [], activities: [], reviews: [], coverage: { note: "PARTIAL", decisions: "COMPLETE" } });
  await page.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(page.getByRole("button", { name: "Read Original Private Note" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open Note Review in Journal" })).toBeVisible();
  expect(result.contentReads).toEqual([NOTE]);
});

test("a conflicting historical Plan or replay cutoff withholds only the affected context", async ({ page }) => {
  const result = await setup(page);
  result.state.detail = anchor => ({ ...processDetail(anchor), decisions: [{ ...decision, trade_plan_version: 1 }] });
  await page.getByRole("button", { name: "View Investment Process" }).click();
  await expect(page.getByText(/retrieved Plan reference differs/)).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toBeVisible();
  await expect(page.getByRole("region", { name: "Historical Trade Plan" })).toHaveCount(0);
  const earlier = "2026-09-30T08:00:00Z";
  result.state.detail = anchor => ({ ...processDetail(anchor), decisions: [{ ...decision, decided_at: earlier }] });
  await page.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(page.getByText(/original Decision could not be verified/)).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Related Execution" })
    .getByText("Reduced after contrary evidence", { exact: true })).toBeVisible();
  await page.getByText("Plan and Actual Execution", { exact: true }).click();
  const comparison = page.getByRole("region", { name: "Execution Comparison" });
  await expect(comparison).toContainText("4 comparable fill records");
  await expect(comparison).toContainText("Decision direction BUY, recorded fill SELL.");
  await expect(comparison).toContainText("The original Plan version is unavailable.");
  await expect(comparison.getByText(/Price Difference vs Plan/)).toHaveCount(0);
  result.state.replay = () => ({ ...replay({
    valid_from: earlier, valid_until: null, reference_price: "100",
  }), cutoff: earlier });
  await page.getByRole("button", { name: "Retry Original Decision" }).click();
  await expect(comparison).toContainText("1.125 USD per unit · 112.50 bps");
  expect(result.writes).toEqual([]);
});

test("switching notes rejects a late process response and mismatched source", async ({ page }) => {
  const result = await setup(page);
  let release: () => void = () => {};
  result.state.hold = new Promise(resolve => { release = resolve; });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  await expect.poll(() => result.processReads.length).toBe(1);
  await page.getByRole("option", { name: /Second process note/ }).click();
  release(); result.state.hold = null;
  await expect(page.getByRole("heading", { name: "Investment Process", exact: true })).toHaveCount(0);
  result.state.detail = () => processDetail(noteAnchor());
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  await expect(page.getByText("The process could not be refreshed.", { exact: false })).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toHaveCount(0);
  result.state.detail = anchor => ({ ...processDetail(anchor), note: { ...processDetail().note as Row, note_revision_id: OTHER }, decisions: [], activities: [], reviews: [] });
  await page.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(page.getByText(/No Decision is linked to this note version/)).toBeVisible();
  expect(result.contentReads).toEqual([]); expect(result.writes).toEqual([]);
});

test("Cycle Activity Path opens only the exact fill in that account", async ({ page }) => {
  const result = await setup(page, "/decision-workbench#cycles");
  const path = page.getByRole("region", { name: "Cycle Activity Path" });
  const open = path.getByRole("button", { name: "View Investment Process" });
  await expect(open).toHaveCount(1);
  await open.click();
  await expect(path.getByText("Original rationale before execution")).toBeVisible();
  expect(result.processReads).toEqual([activityAnchor("synthetic-b")]);
  expect(result.writes).toEqual([]);
});

test("a note with several judgments keeps their execution and reviews separate until selected", async ({ page }) => {
  const result = await setup(page);
  const other = {
    ...decision, decision_id: "decision_other", subject_id: "case_other", title: "Separate synthetic reason",
  };
  let choices = [decision, other];
  result.state.detail = anchor => ({ ...processDetail(anchor), decisions: choices });
  await page.getByRole("button", { name: "View Investment Process" }).click();
  await expect(page.getByText("Choose a Decision to see its execution and period reviews.")).toBeVisible();
  await expect(page.getByText("Check the next filing")).toHaveCount(0);
  expect(result.replayReads).toEqual([]);
  await page.getByRole("combobox", { name: "Saved Decision" }).selectOption(DECISION);
  await expect(page.getByText("Check the next filing")).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toBeVisible();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  choices = [other];
  await detail.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(detail.getByRole("status")).toContainText("The selected Decision is no longer available");
  await expect(detail.getByRole("combobox", { name: "Saved Decision" })).toHaveValue("");
  await expect(detail.getByRole("heading", { name: other.title })).toHaveCount(0);
  await expect(detail.getByText("Check the next filing")).toHaveCount(0);
  await detail.getByRole("combobox", { name: "Saved Decision" }).selectOption(other.decision_id);
  await expect(detail.getByRole("heading", { name: other.title })).toBeVisible();
  expect(result.writes).toEqual([]);
});

test("failed reload preserves the saved view and changed note relationships require a fresh private read", async ({ page }) => {
  const result = await setup(page, "/decision-workbench#execution");
  await page.getByRole("button", { name: "View Investment Process", exact: true }).first().click();
  await page.getByRole("button", { name: "Read Original Private Note" }).click();
  await expect(page.getByText("Explicitly read original private passage")).toBeVisible();
  result.state.processStatus = 409;
  await page.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(page.getByText(/Previously loaded context remains below/)).toBeVisible();
  await expect(page.getByText("Original rationale before execution")).toBeVisible();
  result.state.processStatus = 200;
  result.state.detail = anchor => ({ ...processDetail(anchor), note: { ...processDetail().note as Row, note_revision_id: OTHER },
    decisions: [{ ...decision, decision_id: "decision_relinked", external_note_revision_id: OTHER }], reviews: [],
    activities: [{ identity: anchor, transaction: tx(String(anchor.account_ref), "fill-one"),
      annotation: { status: "LINKED_DECISION_PLAN", version: 2, decision_id: "decision_relinked", subject_id: SUBJECT } }] });
  await page.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(page.getByRole("button", { name: "Read Original Private Note" })).toBeVisible();
  await expect(page.getByText("Explicitly read original private passage")).toHaveCount(0);
  expect(result.contentReads).toEqual([NOTE]); expect(result.writes).toEqual([]);
  await page.reload();
  await expect(page.getByRole("button", { name: "View Investment Process", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Investment Process", exact: true })).toHaveCount(0);
});

test("at-decision view removes later notes, backfilled rationale, execution and retracted evidence", async ({ page }) => {
  const state = await setup(page);
  const late = "2026-10-01T08:00:00.000001Z";
  state.state.detail = anchor => ({ ...processDetail(anchor), decisions: [{ ...decision, recorded_at: late }],
    note: { note_revision_id: NOTE, title: "Later private note title", version: 1, observed_at: late, source_timestamp: AT, coverage: "FULL" } });
  const revisions = [{ revision_id: "revision_1", confirmed_at: AT, confirmed_by: "owner", statement: "Original demand hypothesis",
    assumptions: [{ assumption_id: "assumption_1", statement: "Original supply assumption", confirmed_at: AT, status: null,
      basis: "Original assumption basis", falsifiability: "Original falsifier" }],
    invalidations: [
      { invalidation_id: "inv_original", description: "Original invalidation", observable: "Original observable", severity: "hard", confirmed_at: AT },
      { invalidation_id: "inv_late", description: "Late invalidation", observable: "Late observable", severity: "hard", confirmed_at: late },
    ] }];
  let followups = 0;
  const source = { kind: "EVIDENCE", source_id: "evidence_1", monitor_id: null, rule_code: null };
  await page.route("**/replay", route => route.fulfill({ json: { data: {
    ...replay(), recorded_at: late, revisions, sources: [
      { source, title: "Evidence available at the cutoff", fact_at: AT, recorded_at: AT },
      { source: { ...source, source_id: "evidence_late" }, title: "Late replay evidence", fact_at: AT, recorded_at: late },
    ],
  } } }));
  let sourceReads = 0;
  await page.route("**/evidence-source?*", route => {
    sourceReads++;
    const url = new URL(route.request().url());
    expect(url.pathname).toContain(`/research/${SUBJECT}/evidence-source`);
    expect(url.searchParams.get("source_id")).toBe(source.source_id);
    expect(url.searchParams.get("as_of")).toBe(AT);
    expect(url.searchParams.get("include_content")).toBe("true");
    return route.fulfill({ json: { data: { subject_id: SUBJECT, source, as_of: sourceReads === 1 ? late : AT,
      metadata: { title: "Evidence available at the cutoff", fact_at: AT, recorded_at: AT },
      block_count: 1, content: { block_index: 0, text_offset: 0,
        offset_basis: "REDACTED_DISPLAY_TEXT", text: "Saved historical passage" },
    } } });
  });
  const locator = { kind: "EVIDENCE_FIELD", fingerprint: "a".repeat(64), path: ["text"], block_ordinal: null, field: null };
  let fieldReads = 0;
  await page.route("**/evidence-location", route => {
    fieldReads++;
    expect(route.request().postDataJSON()).toMatchObject({ source, as_of: AT, source_locator: locator });
    return route.fulfill({ json: { data: {
      subject_id: SUBJECT, source, as_of: AT, source_locator: locator, block_count: 1,
      author: "Original author", recorded_by: null, warning_codes: [],
      content: { block_index: 0, text_offset: 0, offset_basis: "REDACTED_DISPLAY_TEXT",
        next_block_index: null, next_text_offset: null, label: "Original field",
        text: "Passage retained after withdrawal", content_redacted: false },
    } } });
  });
  await page.route("**/replay/followup", route => {
    followups++;
    return route.fulfill({ json: { data: { subject_id: SUBJECT, decision_id: DECISION, cutoff: AT, as_of: NOW, coverage: "PARTIAL",
      changes: [{ impact_id: "impact_1", version: 2, thesis_revision_id: "revision_1", assumption_id: "assumption_1", source,
        source_snapshot: { source, title: "Original report", origin: "SYNTHETIC", fact_at: AT, recorded_at: AT },
        source_locator: locator, source_reviewed_as_of: AT, stance: "supports", state: "RETRACTED",
        rationale: "Later correction of the report", confirmed_at: NOW, confirmed_by: "owner" }] } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await expect(detail).toContainText("Later private note title");
  await detail.getByRole("button", { name: "Read Original Private Note" }).click();
  await expect(detail).toContainText("Explicitly read original private passage");
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  await expect(detail).toContainText("entered after this cutoff");
  for (const hidden of ["Later private note title", "Explicitly read original private passage", "Original rationale before execution", "Reduced after contrary evidence", "Check the next filing", decision.title]) {
    await expect(detail).not.toContainText(hidden);
  }
  await expect(detail.getByRole("region", { name: "Related Execution" })).toHaveCount(0);
  await detail.getByText("Prepare Review Materials", { exact: true }).click();
  await expect(detail.getByLabel("Decision reference and record times")).toHaveCount(0);
  await expect(detail.getByLabel("Original Plan version")).toHaveCount(0);
  await detail.getByLabel("EVIDENCE · evidence_1").check();
  const historicalPrompt = await detail.getByRole("textbox", { name: "Selected Review Materials" }).inputValue();
  expect(historicalPrompt).toContain("判断后来才入库");
  expect(historicalPrompt).not.toContain(DECISION);
  await expect(detail.getByRole("button", { name: "查看成交复盘" })).toHaveCount(0);
  await detail.getByText("Original Thesis & Sources", { exact: true }).click();
  await expect(detail.getByText("Late replay evidence", { exact: true })).toHaveCount(0);
  await detail.getByText("Evidence available at the cutoff", { exact: true }).click();
  expect(sourceReads).toBe(0);
  const reader = detail.getByRole("region", { name: "Exact Source Reader" });
  await reader.getByRole("button", { name: "Read Source", exact: true }).press("Enter");
  await expect(reader.getByRole("alert")).toBeVisible();
  await expect(reader.getByText("Saved historical passage", { exact: true })).toHaveCount(0);
  await reader.getByRole("button", { name: "Retry Source Read" }).click();
  await expect(reader.getByText("Saved historical passage", { exact: true })).toBeVisible();
  await expect(detail).toContainText("Original supply assumption"); await expect(detail).toContainText("Historical status unavailable");
  await expect(detail.getByText("Original assumption basis", { exact: true })).toBeVisible();
  await detail.locator("summary").filter({ hasText: "Historical Invalidation Conditions" }).press("Enter");
  await expect(detail.getByText("Original observable", { exact: true })).toBeVisible();
  await expect(detail.getByText("Late observable", { exact: true })).toHaveCount(0);
  expect(followups).toBe(0);
  await detail.getByLabel("Replay Period").selectOption("followup");
  await detail.getByText("Later Evidence for Original Assumptions", { exact: true }).click();
  await detail.getByRole("button", { name: "Read Later Evidence" }).click();
  await expect(detail.getByRole("region", { name: "Later Assumption Changes" })).toContainText("Retracted · v2");
  await expect(detail).toContainText("Later correction of the report");
  expect(fieldReads).toBe(0);
  await detail.getByRole("button", { name: "Read Selected Field" }).click();
  await expect(detail.getByText("Passage retained after withdrawal", { exact: true })).toBeVisible();
  expect(fieldReads).toBe(1);
  await expect(detail.getByRole("region", { name: "Original Private Note" })).toHaveCount(0);
  expect(state.contentReads).toEqual([NOTE]); expect(state.writes).toEqual([]);
});

test("the original note reader verifies the Decision cutoff on each passage", async ({ page }) => {
  const { writes } = await setup(page);
  let reads = 0;
  await page.route(`**/api/note-desk/${NOTE}?*`, async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("include_content") !== "true") return route.fallback();
    expect(query.get("cutoff_decision_id")).toBe(DECISION);
    reads++;
    return route.fulfill({ json: { data: { note_revision_id: NOTE, cutoff_decision_id: DECISION,
      cutoff: reads === 1 ? "2026-10-01T08:00:00.000001Z" : AT,
      content: { block_index: 0, text_offset: 0, text: "Original passage bound to the Decision" },
    } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  expect(reads).toBe(0);
  await detail.getByRole("button", { name: "Read Original Private Note" }).click();
  await expect(detail.getByText("Original passage bound to the Decision")).toHaveCount(0);
  await detail.getByRole("button", { name: "重试读取原文" }).click();
  await expect(detail.getByText("Original passage bound to the Decision")).toBeVisible();
  expect(reads).toBe(2);
  expect(writes).toEqual([]);
});

test("saved chart uses the selected archive, exact price basis and read-only day labels", async ({ page }) => {
  const state = await setup(page), calls: Row[] = [];
  const observed = "equity:US:OBSERVATION";
  const [price, ...conditions] = syntheticHistoricalPlan(SUBJECT).conditions;
  state.state.replay = () => replay({ conditions: [{ ...price, instrument_id: observed }, ...conditions] });
  const receipt = { journal_id: "journal_archive", created_at: NOW, snapshot_as_of: NOW, cutoff: null, interval: "1d", price_basis: "synthetic_split_adjusted" };
  const firstPage = { ...receipt, journal_id: "journal_archive_first", interval: "1w" };
  await page.route("**/decision-archive/read", route => {
    const scope = route.request().postDataJSON(); calls.push(scope);
    expect(scope.through).toBe(NOW);
    const observing = scope.instrument_id === observed;
    const saved = observing ? { ...receipt, cutoff: "2026-10-01T16:00:00-04:00" } : receipt;
    const timestamps = observing
      ? ["2026-10-01T20:00:00Z", "2026-10-01T20:00:00.000001Z"]
      : ["2026-10-01T20:00:00Z", "2026-10-02T20:00:00Z"];
    const content = scope.journal_id ? { version: { ...saved, drawings: [],
      snapshot: { instrument_id: scope.instrument_id, bars_interval: "1d", as_of: NOW, fetched_at: NOW, price_basis: receipt.price_basis, algorithm_version: "synthetic_chart",
        sources: [{ name: "Saved archive provider" }], timeframes: [{ interval: "1d", trend_state: "unknown", smart_money: null }],
        bars: timestamps.map(timestamp => ({ timestamp, open: "101", high: "103", low: "99", close: "102", volume: "1000" })) } } }
      : scope.window === "cutoff" ? { has_more: false, partial: false, items: [] }
      : scope.instrument_id !== observed && scope.offset === 0 ? { has_more: true, partial: false, items: [firstPage] }
      : { has_more: false, partial: false, items: [saved] };
    return route.fulfill({ json: { data: { scope, cutoff: AT, as_of: NOW, ...content } } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await detail.getByText("Saved Charts", { exact: true }).click();
  await detail.getByLabel("Chart Library").selectOption("instrument");
  expect(calls).toEqual([]);
  await detail.getByRole("button", { name: "Read Saved Charts" }).click();
  await detail.getByRole("button", { name: "Next 10", exact: true }).click();
  await detail.getByRole("button", { name: /Open 1d Chart/ }).click();
  await expect(detail.getByRole("img", { name: /交互价格图，共 2 根 K 线/ })).toBeVisible();
  await expect(detail).toContainText("Saved archive provider"); await expect(detail).toContainText("synthetic_split_adjusted");
  await expect(detail).toContainText("Trading day 2026-10-02"); await expect(detail.getByRole("button", { name: "画线", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "开始绘制", exact: true })).toHaveCount(0);
  expect(calls.map(q => [q.window, q.library, q.offset, q.journal_id])).toEqual([
    ["followup", "instrument", 0, null], ["followup", "instrument", 10, null],
    ["followup", "instrument", 10, receipt.journal_id],
  ]);
  await detail.getByRole("button", { name: "Back to Saved Versions" }).click();
  const archiveRow = detail.getByRole("button", { name: /Open 1d Chart/ });
  await expect(archiveRow).toBeFocused();
  expect(calls).toHaveLength(3);
  await archiveRow.press("Enter");
  await expect(detail.getByRole("img", { name: /交互价格图，共 2 根 K 线/ })).toBeVisible();
  await detail.getByLabel("Chart Instrument").selectOption(observed);
  await expect(detail.getByRole("img")).toHaveCount(0);
  expect(calls).toHaveLength(4);
  await detail.getByRole("button", { name: "Read Saved Charts" }).click();
  await detail.getByRole("button", { name: /Open 1d Chart/ }).click();
  await expect(detail.getByRole("img", { name: /交互价格图，共 1 根 K 线/ })).toBeVisible();
  await expect(detail).toContainText(`The price scale belongs to ${observed}.`);
  await expect(detail.getByText(/BUY ·.*101\.125 USD · Different instrument\./).first()).toBeVisible();
  await expect(detail.getByText(/Trading day 2026-10-02/)).toHaveCount(0);
  expect(calls.slice(4).map(q => [q.instrument_id, q.library, q.journal_id])).toEqual([
    [observed, "instrument", null], [observed, "instrument", receipt.journal_id],
  ]);
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  await expect(detail.getByRole("img")).toHaveCount(0);
  await detail.getByText("Saved Charts", { exact: true }).click();
  await detail.getByLabel("Chart Instrument").selectOption(observed);
  await detail.getByRole("button", { name: "Read Saved Charts" }).click();
  await expect(detail).toContainText("No verified saved version"); expect(calls.at(-1)?.window).toBe("cutoff");
  expect(state.writes).toEqual([]); expect(state.contentReads).toEqual([]);
});

test("a behavior question keeps the exact cohort when opening a contributing cycle or a NO_ACTION Decision", async ({ page }) => {
  const state = await setup(page);
  const requests: URLSearchParams[] = [], cohortReads: Row[] = [];
  let rejectCohort = false;
  let followUpRecordedAt = NOW;
  let coverageRecordedAt = NOW;
  let reviewed = true;
  const cycleId = "synthetic_exact_cycle";
  const followUp = "decision_00000000-0000-7000-8000-000000000099";
  function behavior(criteria: Row) {
    const base = { availability: "AVAILABLE", excluded_count: 1, exclusion_reasons: ["OPEN_CYCLE"], cycle_ids: [cycleId], eligible_cycle_ids: [cycleId], excluded_cycle_ids: ["open_cycle"], native_currencies: ["USD"] };
    const scoped = criteria.strategy_version === "2";
    const evidence = (contributes: boolean) => ({ [cycleId]: { opening_fill_at: AT, review_flags: [],
      decisions: [{ decision_id: DECISION, subject_id: SUBJECT, decided_at: AT, recorded_at: coverageRecordedAt, contributes }] } });
    return { algorithm_version: "behavior_summary_v5", decision_subject_ids: { [DECISION]: SUBJECT }, return_basis: "net_cycle_return_on_peak_cost", native_currencies: ["USD"],
        no_action_review_sources: { [DECISION]: { decision_id: DECISION, subject_id: SUBJECT,
          review_due_at: AT, follow_up_decision_id: followUp, follow_up_decided_at: AT, follow_up_recorded_at: followUpRecordedAt } },
        cohort: { subject_ids: [], instrument_ids: [], classifications: [], currency: null, start: null, end: NOW, strategy_code: null, strategy_version: null, horizon: null, ...criteria },
        win_rate: { ...base, name: "win_rate", numerator: 1, denominator: scoped ? 1 : 2,
          value: scoped ? "1" : "0.5", excluded_cycles_by_reason: { OPEN_CYCLE: ["open_cycle"] } },
        entry_attempt_count: { ...base, name: "entry_attempt_count", numerator: 2, denominator: 1, value: "2" },
        same_day_reentry: { ...base, name: "same_day_reentry", numerator: 1, denominator: 1, value: "1" },
        recorded_pre_fill_decision_coverage: { ...base, name: "recorded_pre_fill_decision_coverage", numerator: 0, denominator: 1, value: "0", cycle_ids: [],
          note: "The original judgment was recorded later.", pre_fill_evidence: evidence(false) },
        pre_fill_decision_coverage: { ...base, name: "pre_fill_decision_coverage", numerator: 1,
          denominator: 1, value: "1", excluded_cycles_by_reason: { OPEN_CYCLE: ["open_cycle"] }, pre_fill_evidence: evidence(true) },
        plan_coverage: { ...base, name: "plan_coverage", numerator: 1, denominator: 1, value: "1",
          plan_coverage_evidence: { [cycleId]: [{ plan_id: "plan_original", plan_version: 1, activity_id: "fill-one", decision_id: DECISION, [scoped ? "case_id" : "subject_id"]: SUBJECT, annotation_version: 2, recorded_at: coverageRecordedAt }] } },
        no_action_review_completion: { ...base, name: "no_action_review_completion", eligible_cycle_ids: [], cycle_ids: [cycleId], eligible_decision_ids: [DECISION], decision_ids: reviewed ? [DECISION] : [], numerator: reviewed ? 1 : 0, denominator: 1, value: reviewed ? "1" : "0" } };
  }
  let planReads = 0;
  await page.route("**/api/console/api/investment-process/activity-plan/read", route => {
    const scope = route.request().postDataJSON();
    expect(scope).toEqual({ anchor: activityAnchor(), plan_id: "plan_original", plan_version: 1,
      subject_id: SUBJECT, annotation_version: 2, recorded_at: NOW });
    const plan = syntheticHistoricalPlan(SUBJECT, { plan_id: "plan_original", version: ++planReads === 1 ? 2 : 1 });
    return route.fulfill({ json: { data: { scope, plan } } });
  });
  await page.route("**/api/console/api/tools/invoke", route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ tool_name: "portfolio_get", preserve_full_result: true, arguments: { request: { operation: "behavior_summary" } } });
    const criteria = body.arguments.request; cohortReads.push(criteria);
    const result = behavior(rejectCohort ? { ...criteria, account_refs: ["another-account"] } : criteria);
    return route.fulfill({ json: { tool_name: "portfolio_get", result: envelope(result) } });
  });
  await page.route("**/api/console/api/decision-workbench?**", route => {
    const params = new URL(route.request().url()).searchParams; requests.push(params);
    return route.fulfill({ json: { scope: params.get("scope"), selected_subject_id: null, subjects: [],
      partial_failures: [], accounts: envelope({ accounts: [] }), transactions: envelope({
        transactions: [tx("synthetic-a", "fill-three", "SELL"), tx("synthetic-b", "fill-one", "SELL")],
        cycle_activities: [tx("synthetic-a", "fill-one"), tx("synthetic-a", "fill-two")],
      }), activity_annotations: [], review_items: [],
      trade_cycles: envelope({ status: "COMPLETE", cycles: [
        { cycle_id: cycleId, provider: "schwab", account_ref: "synthetic-a", instrument_id: decision.primary_instrument_id,
          activity_ids: ["fill-one", "fill-two", "fill-three"], opening_count: 1, add_count: 1, reentry_of_cycle_id: "prior-cycle",
          opened_at: AT, closed_at: NOW, net_realized_pnl: "18.125", currency: "USD", quality: "COMPLETE", status: "CLOSED" },
        { cycle_id: "prior-cycle", provider: "schwab", account_ref: "synthetic-a", instrument_id: decision.primary_instrument_id,
          activity_ids: ["prior-buy", "prior-sell"], closed_at: "2026-10-01T07:30:00Z", currency: "USD", status: "CLOSED" },
      ] }),
      behavior: envelope(behavior({})),
      timeline: envelope({ items: [] }), retro: envelope({ runs: [] }),
    } });
  });
  await page.getByRole("tab", { name: "交易行为", exact: true }).click();
  const panel = page.getByRole("region", { name: "Behavior Questions" });
  await panel.getByLabel("Review Question").selectOption({ label: "How did this method perform?" });
  await panel.getByText("Method and Horizon Filters", { exact: true }).click();
  await panel.getByLabel("Method Code").fill("sample"); await panel.getByLabel("Method Version").fill("2"); await panel.getByLabel("Recorded Horizon").fill("swing");
  await panel.getByRole("button", { name: "Apply Method Filters" }).click();
  await expect(panel).toContainText("sample · Version 2 · Horizon swing");
  await panel.getByLabel("Source Sample").selectOption(cycleId); await expect(panel).toContainText("18.125 USD"); await expect(panel).toContainText(/open cycle/i);
  rejectCohort = true;
  await panel.getByRole("button", { name: "Reload Cohort" }).click();
  await expect(panel.getByRole("alert")).toContainText("Showing the last verified result for this scope.");
  await expect(panel.getByLabel("Source Sample")).toHaveValue(cycleId);
  rejectCohort = false;
  await panel.getByRole("button", { name: "Retry Cohort Read" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByLabel("Source Sample")).toHaveValue(cycleId);
  await panel.getByLabel("Source Activity").selectOption("fill-one"); await panel.getByRole("button", { name: "View Investment Process" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual(activityAnchor());
  await panel.getByRole("button", { name: "Close Investment Process" }).click();
  await expect(panel.getByLabel("Review Question")).toHaveValue("How did this method perform?");
  await panel.getByLabel("Sample Membership").selectOption("excluded"); await panel.getByLabel("Source Sample").selectOption("open_cycle");
  await expect(panel).toContainText("Sample excluded · OPEN CYCLE");
  await expect(panel).toContainText("This exact Cycle is unavailable"); await expect(panel).not.toContainText("18.125 USD");
  await panel.getByLabel("Review Question").selectOption({ label: "Which trades had a Decision before the first fill?" });
  coverageRecordedAt = NOW.replace("Z", ".000001Z");
  await panel.getByRole("button", { name: "Reload Cohort" }).click();
  await expect(panel.getByLabel("Question Metric")).toHaveValue("recorded_pre_fill_decision_coverage");
  await expect(panel).toContainText("Numerator 0 · Denominator 1");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  const preFill = panel.getByRole("region", { name: "Pre-Fill Decision Sources" });
  await preFill.getByLabel("Linked Pre-Fill Decision").selectOption(DECISION);
  await expect(preFill).toContainText("The exact Decision source is unavailable at the statistics cutoff.");
  await expect(preFill.getByRole("button", { name: "View Linked Pre-Fill Decision" })).toHaveCount(0);
  await panel.getByLabel("Question Metric").selectOption("plan_coverage");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  await expect(panel).toContainText("The exact Plan link is unavailable at the statistics cutoff.");
  await expect(panel.getByText("plan_original · v1", { exact: true })).toHaveCount(0);
  coverageRecordedAt = NOW;
  await panel.getByRole("button", { name: "Reload Cohort" }).click();
  await expect(panel.getByText("plan_original · v1", { exact: true })).toBeVisible();
  await panel.getByLabel("Question Metric").selectOption("recorded_pre_fill_decision_coverage");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  await preFill.getByLabel("Linked Pre-Fill Decision").selectOption(DECISION);
  await expect(preFill).toContainText("Recorded after the opening fill");
  const originalDetail = state.state.detail;
  let sourceRecordedAt = NOW.replace("Z", ".000001Z");
  state.state.detail = anchor => anchor.kind === "decision" && anchor.decision_id === DECISION
    ? { ...processDetail(anchor), decisions: [{ ...decision, recorded_at: sourceRecordedAt }] }
    : originalDetail(anchor);
  await preFill.getByRole("button", { name: "View Linked Pre-Fill Decision" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual({ kind: "decision", subject_id: SUBJECT, decision_id: DECISION });
  await expect(preFill.getByText(/The process could not be refreshed/)).toBeVisible();
  await expect(preFill.getByRole("heading", { name: decision.title })).toHaveCount(0);
  sourceRecordedAt = NOW;
  await preFill.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(preFill.getByRole("heading", { name: decision.title })).toBeVisible();
  state.state.detail = originalDetail;
  await panel.getByLabel("Question Metric").selectOption("pre_fill_decision_coverage");
  await expect(panel).toContainText("Numerator 1 · Denominator 1");
  await panel.getByLabel("Sample Membership").selectOption("matched");
  await expect(panel.getByLabel("Source Sample").locator("option")).toHaveCount(2);
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  await preFill.getByLabel("Linked Pre-Fill Decision").selectOption(DECISION);
  await expect(preFill.getByText("Counted", { exact: true })).toBeVisible();
  await panel.getByLabel("Sample Membership").selectOption("excluded");
  await panel.getByLabel("Source Sample").selectOption("open_cycle");
  await expect(panel).toContainText("Sample excluded · OPEN CYCLE");
  await panel.getByLabel("Question Metric").selectOption("plan_coverage");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  const plans = panel.getByRole("region", { name: "Counted Plan Links" });
  await plans.locator("summary").filter({ hasText: "plan_original · v1" }).press("Enter");
  await expect(plans.getByText("Recorded after the opening fill.", { exact: true })).toBeVisible();
  expect(planReads).toBe(0);
  await plans.getByRole("button", { name: "Read Linked Plan" }).click();
  await expect(plans.getByText("The exact linked Plan version is unavailable.")).toBeVisible();
  await plans.getByRole("button", { name: "Retry Linked Plan" }).click();
  await expect(plans.getByText("9007199254740993.000000000000000001 USD", { exact: true })).toBeVisible();
  await plans.getByRole("button", { name: "View Source Activity" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual(activityAnchor());
  await plans.getByRole("button", { name: "View Linked Decision" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual({ kind: "decision", subject_id: SUBJECT, decision_id: DECISION });
  await panel.getByLabel("Review Question").selectOption({ label: "Did I revisit my NO_ACTION decisions?" });
  await panel.getByLabel("Sample Membership").selectOption("matched");
  await expect(panel.getByLabel("Source Sample").locator("option")).toHaveCount(2);
  await panel.getByLabel("Source Sample").selectOption(DECISION); await panel.getByRole("button", { name: "View Investment Process" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual({ kind: "decision", subject_id: SUBJECT, decision_id: DECISION });
  const review = panel.getByRole("region", { name: "Counted Follow-Up Decision" });
  await expect(review).toContainText("Follow-Up Recorded At");
  const earlierDetail = state.state.detail;
  let predecessor = "decision_wrong_predecessor";
  state.state.detail = anchor => anchor.decision_id === followUp
    ? { ...processDetail(anchor), note: null, activities: [], decisions: [{
      ...decision, title: "Exact counted successor", decision_id: followUp, external_note_revision_id: null,
      supersedes_decision_id: predecessor, recorded_at: NOW,
    }] }
    : earlierDetail(anchor);
  await review.getByRole("button", { name: "View Counted Follow-Up" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual({ kind: "decision", subject_id: SUBJECT, decision_id: followUp });
  await expect(review.getByText(/The process could not be refreshed/)).toBeVisible();
  await expect(review.getByText("Exact counted successor")).toHaveCount(0);
  predecessor = DECISION;
  await review.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(review.getByRole("heading", { name: "Exact counted successor" })).toBeVisible();
  await review.getByRole("button", { name: "Close Investment Process" }).click();
  await expect(panel.getByLabel("Source Sample")).toHaveValue(DECISION);
  await panel.getByLabel("Sample Membership").selectOption("eligible");
  await panel.getByLabel("Source Sample").selectOption(DECISION);
  await expect(review).toContainText("Original Review Due");
  await panel.getByLabel("Sample Membership").selectOption("related");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  await expect(panel).toContainText("18.125 USD");
  expect(cohortReads).toHaveLength(5);
  expect(cohortReads[0]).toMatchObject({ strategy_code: "sample", strategy_version: "2", horizon: "swing", account_refs: [], end: NOW });
  expect(cohortReads.every(request => JSON.stringify(request) === JSON.stringify(cohortReads[0]))).toBe(true);
  await page.getByRole("tab", { name: "交易周期", exact: true }).click();
  await page.getByRole("tab", { name: "交易行为", exact: true }).click();
  await expect(panel.getByLabel("Review Question")).toHaveValue("Did I revisit my NO_ACTION decisions?");
  await expect(panel.getByLabel("Sample Membership")).toHaveValue("related");
  await expect(panel.getByLabel("Source Sample")).toHaveValue(cycleId);
  await page.getByRole("button", { name: "Open Journal Page Actions" }).click();
  const readsBeforeRefresh = cohortReads.length;
  await page.getByRole("menuitem", { name: /^刷新/ }).click();
  await expect.poll(() => cohortReads.length).toBeGreaterThan(readsBeforeRefresh);
  await expect(panel.getByLabel("Source Sample")).toHaveValue(cycleId);
  await expect(panel).toContainText("18.125 USD");
  await panel.getByLabel("Review Question").selectOption({ label: "What do the records show about adding or re-entering?" });
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  await expect(panel.getByText("Opening / Adding Buys", { exact: true })).toBeVisible();
  const countedBuys = panel.getByLabel("Counted Buy");
  await expect(countedBuys.locator("option")).toHaveText(["Choose an exact activity", "fill-one", "fill-two"]);
  await countedBuys.selectOption("fill-two");
  await panel.getByRole("button", { name: "View Investment Process" }).click();
  await expect.poll(() => state.processReads.at(-1)).toEqual(activityAnchor("synthetic-a", "fill-two"));
  await panel.getByLabel("Question Metric").selectOption("same_day_reentry");
  await panel.getByLabel("Sample Membership").selectOption("matched");
  await panel.getByLabel("Source Sample").selectOption(cycleId);
  const reentry = panel.getByRole("region", { name: "Counted Reentry" });
  await reentry.getByRole("button", { name: "View Prior Close" }).press("Enter");
  await expect.poll(() => state.processReads.at(-1)).toEqual(activityAnchor("synthetic-a", "prior-sell"));
  await reentry.getByRole("button", { name: "View Reopening" }).press("Enter");
  await expect.poll(() => state.processReads.at(-1)).toEqual(activityAnchor());
  const afterCutoff = new Date(Date.parse(NOW) + 1).toISOString();
  followUpRecordedAt = afterCutoff;
  await panel.getByLabel("Review Question").selectOption({ label: "Did I revisit my NO_ACTION decisions?" });
  await panel.getByLabel("Sample Membership").selectOption("matched");
  await panel.getByLabel("Source Sample").selectOption(DECISION);
  await panel.getByRole("button", { name: "Reload Cohort" }).click();
  await expect(panel.getByText("The exact follow-up used in this count is unavailable.")).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "View Investment Process" })).toBeVisible();
  reviewed = false;
  state.state.detail = anchor => ({ ...processDetail(anchor), note: null, activities: [],
    decisions: [{ ...decision, decision_type: "no_action", external_note_revision_id: null, review_due_at: AT }] });
  await panel.getByLabel("Sample Membership").selectOption("eligible");
  await panel.getByLabel("Source Sample").selectOption(DECISION);
  await panel.getByRole("button", { name: "Reload Cohort" }).click();
  await expect(panel.getByText("No follow-up was counted by the review cutoff.")).toBeVisible();
  await panel.getByRole("button", { name: "View Investment Process", exact: true }).click();
  await expect(panel.getByRole("region", { name: "Original Decision and Plan" })).toContainText("Original Review Due");
  expect(requests.every(q => !q.has("behavior_strategy"))).toBe(true);
  expect(state.writes).toEqual([]);
});

test("explicitly selected review references prefill locally and only Send starts a clean synthetic conversation", async ({ page }) => {
  const state = await setup(page), writes: { path: string; body: Row }[] = [];
  let readAt = NOW;
  state.state.detail = anchor => {
    const base = processDetail(anchor);
    return { ...base, generated_at: readAt, reviews: (base.reviews as Row[]).map(review => ({
      ...review, review_id: "retro_review_synthetic", review_version: 2,
    })) };
  };
  const old = "agent_conversation_existing", fresh = "agent_conversation_fresh";
  const conversation = (id: string) => ({ conversation_id: id, owner_principal: "local-console", title: id, status: "ACTIVE", rolling_summary: "", summary_through_sequence: 0, next_message_sequence: 1, version: 1, created_at: AT, updated_at: AT });
  await page.route("**/api/console/api/agent/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname.split("/api/console")[1];
    if (req.method() === "POST") {
      writes.push({ path, body: req.postDataJSON() });
      if (path.endsWith("/conversations")) return route.fulfill({ json: { conversation: conversation(fresh) } });
      if (path.endsWith("/messages/stream")) return route.fulfill({ contentType: "text/event-stream", body: `event: completed\ndata: ${JSON.stringify({ conversation_id: fresh })}\n\n` });
      return route.fulfill({ status: 403, json: {} });
    }
    if (path.endsWith("/status")) return route.fulfill({ json: { enabled: true, configured: true, available: true, state: "READY", diagnostics: [], default_model_id: "fixture",
      providers: [{ id: "fixture", provider: "fixture", model: "synthetic", api_style: "responses", reasoning_mode: "effort", reasoning_effort: "high", reasoning_efforts: ["high"], is_default: true }], models: [], components: {} } });
    if (path.endsWith("/conversations")) return route.fulfill({ json: { items: [conversation(old)] } });
    if (path === `/api/agent/conversations/${old}/messages`) return route.fulfill({ json: { items: [
      { message_id: "agent_message_old", conversation_id: old, role: "USER", content: "Earlier synthetic prompt",
        attachments: [], sequence: 1, created_at: AT },
      { message_id: "agent_message_reply", conversation_id: old, role: "ASSISTANT", content: "Earlier synthetic reply",
        attachments: [], sequence: 2, created_at: AT },
    ] } });
    if (path === `/api/agent/conversations/${old}/turns`) return route.fulfill({ json: { items: [{
      turn_id: "agent_turn_old", conversation_id: old, status: "COMPLETED",
      user_message_id: "agent_message_old", assistant_message_id: "agent_message_reply",
    }] } });
    return route.fulfill({ json: { items: [], latest_turn: null } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  await detail.getByText("Prepare Review Materials", { exact: true }).click();
  await expect(detail.getByRole("textbox", { name: "Selected Review Materials" })).toHaveCount(0);
  await detail.getByLabel("Period review · retro_review_synthetic · v2").check();
  const selectedReview = await detail.getByRole("textbox", { name: "Selected Review Materials" }).inputValue();
  expect(selectedReview).toContain(`retro_review_synthetic v2，记录于 ${NOW}，读取截止 ${NOW}`);
  expect(selectedReview).not.toContain("Check the next filing");
  expect(selectedReview).not.toContain(DECISION);
  const sourceTab = page.waitForEvent("popup");
  await detail.getByRole("link", { name: "Read Period Review v2 in New Tab" }).press("Enter");
  const reviewPage = await sourceTab;
  await expect(reviewPage).toHaveURL(/\/retro\?/);
  expect(Object.fromEntries(new URL(reviewPage.url()).searchParams)).toEqual({
    run_id: "retro_process", review_id: "retro_review_synthetic", version: "2", cutoff: NOW,
  });
  await reviewPage.close();
  await expect(detail.getByRole("textbox", { name: "Selected Review Materials" })).toHaveValue(selectedReview);
  await detail.getByLabel("Original Plan version").check();
  readAt = "2026-11-06T09:00:00Z";
  await detail.getByRole("button", { name: "Reload Investment Process" }).click();
  await expect(detail.getByText(/Some selected references changed/)).toBeVisible();
  await expect(detail.getByLabel("Period review · retro_review_synthetic · v2")).not.toBeChecked();
  await expect(detail.getByLabel("Original Plan version")).toBeChecked();
  await expect(detail.getByRole("textbox", { name: "Selected Review Materials" })).not.toHaveValue(/retro_review_synthetic/);
  await detail.getByLabel("Period review · retro_review_synthetic · v2").check();
  await expect(detail.getByRole("textbox", { name: "Selected Review Materials" }))
    .toHaveValue(new RegExp(`读取截止 ${readAt}`));
  await detail.getByLabel("Replay Period").selectOption("cutoff");
  await detail.getByText("Prepare Review Materials", { exact: true }).click();
  await expect(detail.getByLabel("Period review · retro_review_synthetic · v2")).toHaveCount(0);
  await expect(detail.getByRole("link", { name: "Read Period Review v2 in New Tab" })).toHaveCount(0);
  await detail.getByLabel("Replay Period").selectOption("followup");
  await detail.getByText("Prepare Review Materials", { exact: true }).click();
  await detail.getByLabel("Original Plan version", { exact: true }).check();
  const prompt = await detail.getByRole("textbox", { name: "Selected Review Materials" }).inputValue();
  expect(prompt).toContain(String(decision.trade_plan_id)); expect(prompt).not.toMatch(/synthetic-a|101\.125|Original entry threshold|Original rationale|Reduced after|Check the next filing/);
  expect(prompt).not.toContain(DECISION);
  await detail.getByRole("button", { name: "Prefill Copilot Draft" }).click();
  await expect(page.getByLabel("Message Copilot")).toHaveValue(prompt);
  await page.getByRole("button", { name: "Edit This Prompt and Resend" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Send or clear the prepared review draft" })).toBeVisible();
  await expect(page.getByLabel("Message Copilot")).toHaveValue(prompt);
  expect(writes).toEqual([]);
  await page.locator('#console-agent-panel input[type="file"]').setInputFiles({
    name: "review-fixture.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jYQAAAAASUVORK5CYII=", "base64"),
  });
  const removeImage = page.getByRole("button", { name: "Remove review-fixture.png" });
  await expect(removeImage).toBeVisible();
  await page.getByRole("button", { name: "Retry the Prompt for This Response" }).click();
  await expect.poll(() => writes.map(w => w.path)).toEqual([`/api/agent/conversations/${old}/messages/stream`]);
  expect(writes[0].body.content).toBe("Earlier synthetic prompt");
  expect(writes[0].body.attachments).toBeUndefined();
  await expect(page.getByLabel("Message Copilot")).toHaveValue(prompt);
  await removeImage.click();
  writes.length = 0;
  await page.getByLabel("Message Copilot").fill(prompt + "\nSynthetic correction.");
  await detail.getByText("Reduced after contrary evidence", { exact: true }).evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element); window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Send Message", exact: true }).evaluate(el => (el as HTMLButtonElement).click());
  await expect.poll(() => writes.map(w => w.path)).toEqual(["/api/agent/conversations", `/api/agent/conversations/${fresh}/messages/stream`]);
  expect(writes[1].body.content).toBe(prompt + "\nSynthetic correction.");
  expect(writes[1].body.ephemeral_context).toBeUndefined(); expect(writes[1].body.question_context_token).toBeUndefined();
  expect(state.contentReads).toEqual([]); expect(state.writes).toEqual([]);
});

test("a Decision reads its original Playbook version at the recorded Decision cutoff", async ({ page }) => {
  const result = await setup(page);
  const version = { ...syntheticPlaybookVersion(), created_at: "2026-09-30T10:00:00Z" };
  result.state.detail = anchor => ({ ...processDetail(anchor), decisions: [{ ...decision,
    strategy_code: version.snapshot.method_code, strategy_version: version.version_id }] });
  let reads = 0;
  let available = false;
  await page.route(`**/api/playbook/versions/${version.version_id}?*`, route => {
    reads++;
    expect(new URL(route.request().url()).searchParams.get("cutoff")).toBe(AT);
    if (!available) return route.fulfill({ status: 409, json: { detail: "Synthetic unavailable" } });
    return route.fulfill({ json: { data: version } });
  });
  await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
  const detail = page.getByRole("region", { name: "Investment Process Details" });
  expect(reads).toBe(0);
  const disclosure = detail.locator("summary").filter({ hasText: "Original Playbook Version" });
  await disclosure.click();
  await expect(detail.getByText("The exact historical method could not be read.")).toBeVisible();
  available = true;
  await detail.getByRole("button", { name: "Retry Original Playbook Read" }).click();
  await expect(detail).toContainText("Read the original release.");
  await expect(detail).toContainText(version.version_id);
  available = false;
  await disclosure.click();
  await disclosure.click();
  await expect(detail.getByText("Read the original release.")).toBeVisible();
  expect(reads).toBe(2);
  expect(result.writes).toEqual([]);
});

test("a late-page fill opens on its own account beside its original decision, note and plan", async ({ page }) => {
  const result = await setup(page, "/decision-workbench#cycles");
  result.state.detail = anchor => {
    const basis = processDetail(anchor);
    const activities = basis.activities as { identity: Row; transaction: Row; annotation: Row }[];
    const others = Array.from({ length: 7 }, (_, i) => ({ ...activities[0],
      identity: activityAnchor("synthetic-a", "other-" + i), transaction: tx("synthetic-a", "other-" + i),
    }));
    return { ...basis, activities: [...others, activities.at(-1)] };
  };
  const path = page.getByRole("region", { name: "Cycle Activity Path" });
  await path.getByRole("button", { name: "View Investment Process" }).click();
  const detail = path.getByRole("region", { name: "Investment Process Details" });
  await expect(detail.getByText("Selected Fill", { exact: true })).toBeVisible();
  await expect(detail.getByText("Selected Fill").locator("..")).toContainText("ETIC-B");
  await expect(detail).toContainText("Original rationale before execution");
  await detail.getByRole("button", { name: "Read Original Private Note" }).click();
  await expect(detail).toContainText("Explicitly read original private passage");
  await detail.locator("summary").filter({ hasText: "Historical Trade Plan" }).click();
  await expect(detail.getByRole("region", { name: "Historical Trade Plan" })).toContainText("9007199254740993");
  expect(result.processReads).toEqual([activityAnchor("synthetic-b")]); expect(result.writes).toEqual([]);
});

for (const timing of [
  { source: "2026-10-01T08:00:00.000001Z", observed: AT, reason: "The original source time is later", visible: false },
  { source: AT, observed: "2026-10-02T08:00:00Z", reason: "first observed this note version after", visible: false },
  { source: null, observed: AT, reason: "Eligibility uses the system observation time", visible: true },
]) {
  test(`source timing explains historical eligibility · ${timing.reason}`, async ({ page }) => {
    const result = await setup(page);
    result.state.detail = anchor => {
      const basis = processDetail(anchor);
      return { ...basis, note: { ...basis.note as Row, source_timestamp: timing.source, observed_at: timing.observed } };
    };
    await page.getByRole("button", { name: "View Investment Process", exact: true }).click();
    const detail = page.getByRole("region", { name: "Investment Process Details" });
    await detail.getByLabel("Replay Period").selectOption("cutoff");
    const original = detail.getByRole("region", { name: "Original Basis" });
    await expect(original).toContainText(timing.reason);
    await expect(original.getByRole("button", { name: "Read Original Private Note" })).toHaveCount(timing.visible ? 1 : 0);
    expect(result.contentReads).toEqual([]);
  });
}
