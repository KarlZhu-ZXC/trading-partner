import { expect, test, type Page, type Route } from "@playwright/test";
import { syntheticPriorAction } from "../tests/fixtures/prior-review-actions";
import { syntheticHistoricalPlan } from "../tests/fixtures/historical-trade-plan";
import { syntheticCycleOverridePreview, syntheticCycleOverrideReceipt } from "../dev/trade-cycle-override-fixtures";
import { syntheticPlaybookVersion } from "../dev/playbook-fixtures";

const SUBJECT = "case_00000000-0000-7000-8000-000000000001";
const DECISION = "decision_00000000-0000-7000-8000-000000000001";
const PLAN = "trade_plan_00000000-0000-7000-8000-000000000001";
const CYCLE = "trade_cycle_phase4_e2e";
const ORDER = "broker_order_00000000-0000-7000-8000-000000000001";
const REVIEW = "review_item_00000000-0000-7000-8000-000000000001";

function envelope(data: Record<string, unknown>) {
  return { ok: true, data, warnings: [], errors: [], degraded: false };
}

function workbench(includeReturnMetrics = true, legacySampleGate = false) {
  const staleSampleGate = legacySampleGate
    ? { sample_sufficient: false, minimum_sample_size: 3 }
    : {};
  return {
    selected_subject_id: SUBJECT,
    subjects: [{
      subject: {
        subject_id: SUBJECT,
        subject_type: "company",
        title: "Phase 4 Console E2E",
        summary: "Exercise the complete local Journal loop.",
        primary_instrument_id: "equity:US:AAPL",
        status: "ACTIVE",
      },
      state: envelope({
        theses: [{ thesis_id: "thesis_1", title: "AAPL structure", status: "ACTIVE", role: "PRIMARY" }],
        latest_revisions: [{ thesis_id: "thesis_1", statement: "Structure remains valid." }],
        pending_candidates: [],
        open_questions: [],
        current_trade_plan: {
          plan_id: PLAN,
          version: 1,
          instrument_id: "equity:US:AAPL",
          status: "ACTIVE",
          conditions: [],
        },
      }),
    }],
    subject_list: { total: 1, page_size: 200, ok: true },
    monitors: envelope({ items: [] }),
    agenda: envelope({ items: [] }),
    timeline: envelope({
      items: [{
        entity_type: "decision",
        entity_id: DECISION,
        title: "Wait for confirmation",
        summary: "Recorded before the Fill.",
        occurred_at: "2026-08-18T13:00:00Z",
      }],
    }),
    accounts: envelope({ accounts: [] }),
    transactions: envelope({
      transactions: [{
        provider: "schwab",
        account_ref: "account_1",
        provider_transaction_id: "fill-buy",
        instrument_id: "equity:US:AAPL",
        kind: "TRADE",
        side: "BUY",
        quantity: "10",
        price: "100",
        currency: "USD",
        occurred_at: "2026-08-18T14:00:00Z",
      }, {
        provider: "schwab",
        account_ref: "account_1",
        provider_transaction_id: "fill-msft",
        instrument_id: "equity:US:MSFT",
        kind: "TRADE",
        side: "BUY",
        quantity: "1",
        price: "500",
        currency: "USD",
        occurred_at: "2026-08-18T15:00:00Z",
      }],
    }),
    trade_cycles: envelope({
      status: "COMPLETE",
      cycles: [{
        cycle_id: CYCLE,
        account_ref: "synthetic_cycle", provider: "schwab",
        instrument_id: "equity:US:AAPL",
        currency: "USD",
        activity_ids: ["fill-buy", "fill-sell"],
        opened_at: "2026-08-18T14:00:00Z",
        closed_at: "2026-08-19T14:00:00Z",
        status: "CLOSED",
        classification: "ACTIVE_TRADE",
        net_realized_pnl: "98",
        ending_quantity: "0",
        add_count: 0,
        reduce_count: 1,
        quality: "COMPLETE",
      }, ...Array.from({ length: 9 }, (_, index) => ({
        cycle_id: `trade_cycle_responsive_${index}`,
        instrument_id: "equity:US:AAPL",
        currency: "USD",
        activity_ids: [],
        opened_at: `2026-08-${String(index + 1).padStart(2, "0")}T14:00:00Z`,
        closed_at: `2026-08-${String(index + 2).padStart(2, "0")}T14:00:00Z`,
        status: index === 0 ? "OPEN" : index === 1 ? "UNRESOLVED" : "CLOSED",
        classification: "ACTIVE_TRADE",
        net_realized_pnl: String(index + 1),
        ending_quantity: "0",
        add_count: 0,
        reduce_count: 1,
        quality: index === 1 ? "INCOMPLETE" : "COMPLETE",
      }))],
      override_revisions: [],
    }),
    performance_series: envelope({
      series: [{
        account_ref: "account_1",
        currency: "USD",
        twr: "0.01",
        xirr: "0.02",
        maximum_drawdown: "-0.005",
        status: "COMPLETE",
        dividends: "0",
        interest: "0",
        known_fees: "2",
        cycle_performance: [],
      }],
    }),
    daily_equity: envelope({
      journal_activation_at: "2026-08-18T00:00:00Z",
      items: [{ quality_status: "COMPLETE" }, { quality_status: "COMPLETE" }],
    }),
    behavior: envelope({
      algorithm_version: "behavior_summary_v3",
      closed_active_trade_cycles: { numerator: 2, denominator: 2, value: 2, excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      wins: { numerator: 1, denominator: 2, value: 1, excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      losses: { numerator: 1, denominator: 2, value: 1, excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      flat: { numerator: 0, denominator: 2, value: 0, excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      win_rate: { numerator: 1, denominator: 2, value: "0.5", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      avg_win: { numerator: "100", denominator: 1, value: "100", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE", native_currencies: ["USD"] },
      avg_loss: { numerator: "-50", denominator: 1, value: "-50", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE", native_currencies: ["USD"] },
      payoff_ratio: { numerator: "100", denominator: 1, value: "2", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE", native_currencies: ["USD"] },
      ...(includeReturnMetrics ? {
        avg_win_return: { numerator: "0.20", denominator: 1, value: "0.20", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
        avg_loss_return: { numerator: "-0.05", denominator: 1, value: "-0.05", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
        return_payoff_ratio: { numerator: "0.20", denominator: 1, value: "4", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
        return_basis: "NET_PNL_OVER_MAXIMUM_DEPLOYED_CAPITAL",
      } : {}),
      plan_coverage: { numerator: 1, denominator: 2, value: "0.5", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      pre_fill_decision_coverage: { numerator: 1, denominator: 2, value: "0.5", excluded_count: 0, ...staleSampleGate, availability: "AVAILABLE" },
      no_action_review_completion: { numerator: 0, denominator: 0, value: null, excluded_count: 0, availability: "UNAVAILABLE", unavailable_reason: "NO_ACTION_SAMPLE_EMPTY" },
    }),
    retro: envelope({ runs: [] }),
    scorecards: envelope({ runs: [] }),
    partial_failures: [],
    review_items: [{
      review_item_id: REVIEW,
      source_key: "retro:test",
      source_ref: "retro_test",
      source_type: "TRADE_RETRO",
      subject_id: SUBJECT,
      title: "Review exact period finding",
      detail: "A durable finding still needs human review.",
      severity: "ATTENTION",
      status: "OPEN",
      version: 1,
      href: "#reviews",
    }],
    review_item_metrics: { open_count: 1, acknowledged_count: 0, total_items: 1 },
    activity_annotations: [],
    order_intents: [{
      order_intent_id: ORDER,
      case_id: SUBJECT,
      decision_id: DECISION,
      trade_plan_id: PLAN,
      trade_plan_version: 1,
      instrument_id: "equity:US:AAPL",
      account_ref: "account_1",
      instruction: "BUY",
      quantity: 10,
      order_type: "LIMIT",
      limit_price: "100",
      status: "SUBMITTED",
      broker_order_id: "schwab-order-1",
      created_at: "2026-08-18T13:55:00Z",
      submitted_at: "2026-08-18T13:56:00Z",
    }],
    behavior_review_runs: [],
    external_notes: [{
      identity: {
        note_id: "external_note_aapl",
        title: "AAPL Living Note",
        primary_instrument_id: "equity:US:AAPL",
      },
      revision: {
        note_revision_id: "external_note_revision_aapl_2",
        version: 2,
        coverage: "FULL",
        observed_at: "2026-08-27T12:00:00Z",
        summary: "AAPL remains near the top of its range.",
        blocks: [
          { ordinal: 0, speaker_label: "USER", body: "08/28" },
          { ordinal: 1, speaker_label: "USER", body: "Range-top observation." },
          { ordinal: 2, speaker_label: "USER", body: "Wait for confirmation." },
          { ordinal: 3, speaker_label: "External Analyst", body: "Outside viewpoint." },
        ],
      },
      interpretation: {
        status: "SUCCEEDED",
        payload: {
          material_change_summary: "Range-top evidence remains inconclusive.",
          viewpoints: [{
            speaker_label: "USER",
            direction: "SIDEWAYS",
            summary: "No confirmed breakout yet.",
          }],
          user_scenarios: [
            { scenario: "UPSIDE", action: "REVIEW", condition: "Confirm breakout." },
            { scenario: "SIDEWAYS", action: "NO_ACTION", condition: "Remain in range." },
            { scenario: "PULLBACK", action: "REVIEW", condition: "Reassess support." },
            { scenario: "INVALIDATION", action: "REVIEW", condition: "Exit thesis range." },
          ],
        },
      },
    }],
    observation_sources: [
      { source_code: "MOOMOO_NOTE", display_name: "Moomoo Private Notes" },
      { source_code: "LOCAL_OBSERVATION_BRIDGE", display_name: "Local Observation Bridge" },
    ],
  };
}

async function mockApi(page: Page, includeReturnMetrics = true, legacySampleGate = false, interruptReview?: "response-lost" | "another-review") {
  const writes: Array<{ path: string; body: unknown }> = [];
  let deepReviewed = false;
  let savedDecision: Record<string, unknown> | null = null;
  let reviewReceiptReads = 0;
  const reviewIdentity = { review_id: "external_note_review_aapl_2", note_revision_id: "external_note_revision_aapl_2", subject_id: SUBJECT };
  let savedReview: Record<string, unknown> = { ...reviewIdentity, version: 1, status: "PENDING", decision_id: null };
  let reviewAttempts = 0;
  await page.route("**/api/{console,design-preview}/api/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/(?:console|design-preview)/, "");
    const json = (value: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(value),
    });
    if (path === "/api/session") return json({ token: "e2e-session-token-0000000000000000" });
    if (path.startsWith("/api/decision-workbench")) return json(workbench(includeReturnMetrics, legacySampleGate));
    if (path === "/api/observations") {
      const value = workbench(includeReturnMetrics, legacySampleGate);
      const summary = new URL(request.url()).searchParams.get("view") === "summary";
      return json({ data: {
        external_notes: summary ? value.external_notes.map(item => ({
          identity: item.identity,
          revision: { note_revision_id: item.revision.note_revision_id, summary: item.revision.summary, coverage: item.revision.coverage },
          interpretation: { status: item.interpretation.status },
        })) : value.external_notes,
        observation_sources: value.observation_sources,
      } });
    }
    if (path === "/api/observations/external_note_revision_aapl_2/review") return json({ data: {
      material_change_summary: deepReviewed ? "Max review confirms that range-top evidence remains inconclusive." : "Range-top evidence remains inconclusive.",
      thesis: { statement: "Wait for a confirmed breakout." },
      latest_decision: { title: "No action while range-bound" },
      deterministic_flags: ["REVIEW_THESIS_IMPACT"],
      requires_deep_review: true,
      deep_review: deepReviewed ? { status: "SUCCEEDED", model: "qwen3.8-max", payload: {
        material_change_summary: "Max review confirms that range-top evidence remains inconclusive.",
        user_scenarios: [
          { scenario: "UPSIDE", action: "REVIEW", condition: "Confirm breakout." },
          { scenario: "SIDEWAYS", action: "NO_ACTION", condition: "Remain in range." },
          { scenario: "PULLBACK", action: "REVIEW", condition: "Reassess support." },
          { scenario: "INVALIDATION", action: "REVIEW", condition: "Exit thesis range." },
        ],
      } } : null,
    } });
    if (path === "/api/current-view") return json({ data: {
      subject_title: "Phase 4 Console E2E",
      source_note_revision_id: "external_note_revision_aapl_1",
      review: { status: "NO_ACTION" },
      decision: { title: "Wait for confirmation", rationale: "Range evidence is incomplete." },
      thesis: { title: "AAPL primary", statement: "Wait for a confirmed breakout." },
      trade_plan: { plan_id: "trade_plan_1", version: 2, status: "ACTIVE", instrument_id: "equity:US:AAPL" },
    } });
    if (path === "/api/retro") return json({ console_windows: { previous: { start: "2026-08-17T00:00:00Z", end: "2026-08-22T00:00:00Z" }, next: { start: "2026-08-31T00:00:00Z", end: "2026-09-05T00:00:00Z" } } });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (request.method() === "POST") {
      writes.push({ path, body: request.postDataJSON() });
      if (path === "/api/tools/invoke") {
        const submitted = request.postDataJSON().arguments?.request ?? {};
        savedDecision = { ...submitted, subject_id: submitted.case_id, decision_id: "decision_note_review" };
        return json({ result: { ok: true, data: savedDecision } });
      }
      if (path === "/api/investment-process/receipts/read") {
        const review = interruptReview === "response-lost" && ++reviewReceiptReads === 1 ? null : savedReview;
        return json({ request_id: request.postDataJSON().request_id, status: "RECORDED", receipt: savedDecision, observation_review: review });
      }
      if (path.endsWith("/review/ensure")) return json({ data: savedReview });
      if (path.endsWith("/deep-review")) { deepReviewed = true; return json({ data: { status: "SUCCEEDED", model: "qwen3.8-max" } }); }
      if (path === "/api/observation-reviews/external_note_review_aapl_2") {
        reviewAttempts++;
        if (interruptReview && reviewAttempts === 1) {
          if (interruptReview === "another-review") {
            savedReview = { ...reviewIdentity, version: 2, status: "ADOPTED", decision_id: "decision_other_window", idempotency_key: "other-review" };
          }
          return route.abort("connectionreset");
        }
        const submitted = request.postDataJSON();
        savedReview = { ...reviewIdentity, version: 2, status: submitted.status, decision_id: submitted.decision_id, idempotency_key: submitted.idempotency_key };
        if (interruptReview && reviewAttempts === 2) return route.abort("connectionreset");
        return json({ data: savedReview });
      }
      if (path === "/api/trade-cycle-overrides/preview") return json(syntheticCycleOverridePreview(request.postDataJSON()));
      if (path === "/api/trade-cycle-overrides") return json(syntheticCycleOverrideReceipt(request.postDataJSON()));
      if (path === "/api/behavior-reviews") return json({ status: "COMPLETE" });
    }
    return json({ items: [] });
  });
  return writes;
}

test("an interrupted Observation review recovers the same confirmation across reloads", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await mockApi(page, true, false, "response-lost");
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#notes`);
  await page.getByRole("button", { name: "Review View Change" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm & Record Decision" }).click();
  const recovery = page.getByRole("region", { name: "Recovered decision request" });
  await expect(recovery.getByText("Saved record verified · decision_note_review")).toBeVisible();
  await expect(recovery.getByText("The original Observation review version could not be verified.", { exact: false })).toBeVisible();
  await expect(recovery.getByRole("button", { name: "Finish Observation Review" })).toHaveCount(0);
  await recovery.getByRole("button", { name: "Check Original Receipt" }).click();
  await expect(recovery.getByRole("button", { name: "Finish Observation Review" })).toBeVisible();
  await page.reload();
  const finish = recovery.getByRole("button", { name: "Finish Observation Review" });
  await expect(finish).toBeVisible();
  const reviewWrites = () => writes.filter(item => item.path === "/api/observation-reviews/external_note_review_aapl_2");
  expect(reviewWrites()).toHaveLength(1);
  await finish.click();
  await expect(recovery.getByText("The review response could not be verified.", { exact: false })).toBeVisible();
  await page.reload();
  await expect(recovery.getByText("Observation review verified.")).toBeVisible();
  expect(reviewWrites()).toHaveLength(2);
  expect(reviewWrites()[1]).toEqual(reviewWrites()[0]);
  expect(writes.filter(item => item.path === "/api/tools/invoke" && (item.body as { tool_name?: string }).tool_name === "research_memory_append")).toHaveLength(1);
});

test("Observation recovery displays a competing confirmed Decision without another write", async ({ page }) => {
  const writes = await mockApi(page, true, false, "another-review");
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#notes`);
  await page.getByRole("button", { name: "Review View Change" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm & Record Decision" }).click();
  const recovery = page.getByRole("region", { name: "Recovered decision request" });
  await expect(recovery.getByText("This Observation already has a confirmed review.")).toBeVisible();
  await expect(recovery.getByText("Saved record verified · decision_note_review")).toBeVisible();
  await recovery.getByRole("button", { name: "Open Review's Linked Decision" }).click();
  await expect.poll(() => writes.some(({ path, body }) => path === "/api/investment-process/read"
    && (body as { anchor?: { decision_id?: string } }).anchor?.decision_id === "decision_other_window")).toBe(true);
  await expect(recovery.getByRole("button", { name: "Finish Observation Review" })).toHaveCount(0);
  await recovery.getByRole("button", { name: "Dismiss Receipt" }).click();
  await page.reload();
  await expect(recovery).toHaveCount(0);
  expect(writes.filter(item => item.path === "/api/observation-reviews/external_note_review_aapl_2")).toHaveLength(1);
});

test("Journal timeline keeps identical transaction references separate by broker and account", async ({ page }) => {
  const writes = await mockApi(page);
  const reads: unknown[] = [];
  const anchor = { kind: "activity", provider: "schwab", account_ref: "shared-reference", provider_transaction_id: "shared-fill" };
  const recordedAt = "2026-08-18T15:00:00Z";
  const plan = syntheticHistoricalPlan(SUBJECT, { plan_id: PLAN, instrument_id: "equity:US:AAPL" });
  let linksUnavailable = false;
  await page.route("**/api/{console,design-preview}/api/decision-workbench**", route => {
    const payload = workbench();
    payload.timeline = envelope({ items: [] });
    payload.order_intents = [];
    payload.transactions = envelope({ transactions: ["schwab", "futu"].map((provider, index) => ({
      provider, account_ref: "shared-reference", provider_transaction_id: "shared-fill", instrument_id: "equity:US:AAPL",
      kind: "TRADE", side: "BUY", quantity: String(index + 1), price: index ? "702" : "101", currency: index ? "HKD" : "USD", occurred_at: "2026-08-18T14:00:00Z",
    })) });
    return route.fulfill({ json: {
      ...payload,
      activity_annotations_complete: !linksUnavailable,
      partial_failures: linksUnavailable ? ["activity_annotations"] : [],
      activity_annotations: linksUnavailable ? [] : [{
        provider: "schwab", account_ref: "shared-reference", provider_transaction_id: "shared-fill",
        status: "LINKED_DECISION_PLAN", order_intent_id: "order-synthetic",
      }],
    } });
  });
  await page.route("**/api/console/api/investment-process/read", route => {
    const submitted = route.request().postDataJSON();
    reads.push(submitted);
    expect(submitted).toEqual({ anchor });
    return route.fulfill({ json: { data: { anchor, note: null, generated_at: recordedAt,
      decisions: [{ decision_id: DECISION, subject_id: SUBJECT, title: "Saved Decision for this fill",
        decided_at: recordedAt, recorded_at: recordedAt, trade_plan_id: PLAN, trade_plan_version: 2 }],
      activities: [{ identity: anchor, transaction: {
        ...anchor, kind: "trade", instrument_id: plan.instrument_id, side: "buy",
        occurred_at: "2026-08-18T14:00:00Z", price: "101", quantity: "1", currency: "USD",
      }, annotation: { decision_id: DECISION, subject_id: SUBJECT, status: "LINKED_DECISION_PLAN",
        trade_plan_id: PLAN, trade_plan_version: 2, version: 1, created_at: recordedAt } }],
      reviews: [], warnings: [], coverage: { activities: "COMPLETE", annotations: "COMPLETE", decisions: "COMPLETE" },
    } } });
  });
  await page.route("**/api/console/api/investment-process/activity-plan/read", route => {
    const scope = route.request().postDataJSON();
    reads.push(scope);
    expect(scope).toEqual({ anchor, plan_id: PLAN, plan_version: 2, subject_id: SUBJECT, annotation_version: 1, recorded_at: recordedAt });
    return route.fulfill({ json: { data: { scope, plan } } });
  });
  await page.goto("/decision-workbench#timeline");
  const timeline = page.getByRole("region", { name: "Journal Timeline", exact: true });
  await expect(timeline.getByRole("listitem")).toHaveCount(2);
  const schwab = timeline.getByRole("article").filter({ hasText: "schwab · shared-reference" });
  const futu = timeline.getByRole("article").filter({ hasText: "futu · shared-reference" });
  await expect(schwab).toContainText("1 @ 101 USD");
  await expect(schwab).not.toContainText("HKD");
  await expect(futu).toContainText("2 @ 702 HKD");
  await expect(futu).not.toContainText("USD");
  await expect(schwab).toContainText("Exact order link");
  await expect(futu).toContainText("Unlinked");
  expect(reads).toEqual([]);
  await schwab.getByRole("button", { name: "Open Saved Fill" }).click();
  await expect(schwab.getByRole("heading", { name: "Saved Decision for this fill" })).toBeVisible();
  await schwab.getByRole("button", { name: "Read Linked Plan" }).click();
  await expect(schwab).toContainText("Original Plan notes retained with this Decision.");
  expect(reads).toHaveLength(2);
  linksUnavailable = true;
  await page.reload();
  await expect(schwab).toContainText("Activity links unavailable");
  await expect(schwab).toContainText("1 @ 101 USD");
  await expect(futu).not.toContainText("Unlinked");
  expect(writes).toEqual([]);
});

test("a Journal deep link keeps its Subject until the owner clears it, even with a partial catalogue", async ({ page }) => {
  await mockApi(page);
  const requests: URLSearchParams[] = [];
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    const ids = query.getAll("subject_ids");
    const count = ids.includes(SUBJECT) ? 1 : 3;
    return route.fulfill({ json: {
      ...workbench(), selected_subject_id: query.get("subject_id"), subjects: [], partial_failures: ["research_subjects"],
      behavior: envelope({ algorithm_version: "behavior_summary_v5", cohort: { subject_ids: ids },
        no_action_count: { name: "no_action_count", availability: "AVAILABLE", numerator: count, denominator: count, value: count, excluded_count: 0 } }),
    } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#behavior`);
  const panel = page.getByRole("region", { name: "Behavior Questions" });
  await panel.getByLabel("Review Question").selectOption({ label: "Did I revisit my NO_ACTION decisions?" });
  await panel.getByLabel("Question Metric").selectOption("no_action_count");
  await expect(panel).toContainText("Numerator 1 · Denominator 1");
  await page.getByRole("tab", { name: "Execution", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry Journal Read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review This Fill" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start Continuous Review" })).toBeDisabled();
  expect(requests.length).toBeGreaterThan(0);
  for (const query of requests) {
    expect(query.get("subject_id")).toBe(SUBJECT);
    expect(query.getAll("subject_ids")).toEqual([SUBJECT]);
  }
  await page.getByRole("button", { name: `Remove ${SUBJECT}`, exact: true }).click();
  await page.getByRole("tab", { name: "Behavior", exact: true }).click();
  await panel.getByLabel("Review Question").selectOption({ label: "Did I revisit my NO_ACTION decisions?" });
  await panel.getByLabel("Question Metric").selectOption("no_action_count");
  await expect(panel).toContainText("Numerator 3 · Denominator 3");
  expect(requests.at(-1)!.has("subject_id")).toBe(false);
  expect(requests.at(-1)!.has("subject_ids")).toBe(false);
});

test("a linked Decision editor waits for its original Subject when the catalogue needs a retry", async ({ page }) => {
  const writes = await mockApi(page);
  let recovered = false;
  const requests: string[] = [];
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query.get("subject_id") ?? "");
    const data = workbench();
    return route.fulfill({ json: { ...data, selected_subject_id: query.get("subject_id") ?? SUBJECT,
      subjects: recovered ? data.subjects : [], partial_failures: recovered ? [] : ["research_subjects"] } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}&capture=decision`);
  await expect(page.getByRole("button", { name: `Remove ${SUBJECT}`, exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Journal Page Actions" }).click();
  recovered = true;
  await page.getByRole("menuitem", { name: /Refresh/ }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Save Decision" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("subject_id")).toBe(SUBJECT);
  expect(new URL(page.url()).searchParams.has("capture")).toBe(false);
  expect(new Set(requests)).toEqual(new Set([SUBJECT]));
  const missing = "case_00000000-0000-7000-8000-000000000099";
  await page.goto(`/decision-workbench?subject_id=${missing}&capture=decision&supersedes_decision_id=decision_unavailable`);
  await expect(page.getByText(/requested Research Subject is unavailable or archived/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests.at(-1)).toBe(missing);
  await page.getByRole("button", { name: "Clear Filters", exact: true }).click();
  await page.getByRole("button", { name: "Record Decision", exact: true }).click();
  const fresh = page.getByRole("dialog", { name: "Record Decision", exact: true });
  await expect(fresh).toBeVisible();
  await expect(fresh.getByRole("button", { name: "Review Original Decision", exact: true })).toHaveCount(0);
  await expect(page.getByText(/requested Research Subject is unavailable or archived/)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("Journal filters preserve controls and scope Behavior by account and custom dates", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/{console,design-preview}/account-aliases", (route) => route.fulfill({ json: {
    aliases: { account_1: "Schwab IRA", account_2: "Schwab Brokerage" },
  } }));
  const queries: URLSearchParams[] = [];
  let holdResponse = false;
  let releaseResponse: (() => void) | undefined;
  await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    if (holdResponse) await new Promise<void>((resolve) => { releaseResponse = resolve; });
    const payload = workbench();
    payload.accounts = envelope({ accounts: [
      { account_ref: "account_1", provider: "schwab", positions: [] },
      { account_ref: "account_2", provider: "schwab", positions: [] },
    ] });
    const numerator = query.has("account_refs") ? 1 : 2;
    const denominator = query.has("behavior_end") ? 4 : 3;
    payload.behavior.data = {
      ...payload.behavior.data,
      cohort: { account_refs: query.getAll("account_refs") },
      win_rate: { numerator, denominator, value: numerator / denominator, availability: "AVAILABLE", excluded_count: 0 },
    };
    await route.fulfill({ json: payload });
  });
  await page.goto("/decision-workbench#behavior");
  const winRate = page.getByRole("article").filter({ hasText: "Win Rate" });
  await expect(winRate.getByText("2 ÷ 3 = 66.7%", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Account", exact: true }).click();
  holdResponse = true;
  await page.getByRole("option", { name: /Schwab IRA/ }).click();
  await expect.poll(() => releaseResponse !== undefined).toBe(true);
  await expect(page.getByRole("combobox", { name: "Period", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Schwab IRA" })).toBeVisible();
  holdResponse = false;
  releaseResponse?.();
  await expect(winRate.getByText("1 ÷ 3 = 33.3%", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Period", exact: true }).selectOption("CUSTOM");
  const filters = page.getByRole("region", { name: "Journal Filters" });
  await filters.getByLabel("Start Date").fill("2026-08-01");
  await filters.getByLabel("End Date").fill("2026-08-31");
  await expect(winRate.getByText("1 ÷ 4 = 25.0%", { exact: true })).toBeVisible();
  const applied = queries.at(-1)!;
  expect(applied.getAll("account_refs")).toEqual(["account_1"]);
  expect(Date.parse(applied.get("behavior_start")!)).toBeGreaterThan(0);
  expect(Date.parse(applied.get("behavior_end")!)).toBeGreaterThan(Date.parse(applied.get("behavior_start")!));
  const requestCount = queries.length;
  await filters.getByLabel("Start Date").fill("2026-10-01");
  await expect(page.getByRole("alert").filter({ hasText: "Enter both dates." })).toContainText("Start Date must not be after End Date");
  expect(queries).toHaveLength(requestCount);
  await expect(winRate.getByText("1 ÷ 4 = 25.0%", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear Filters", exact: true }).click();
  await expect(winRate.getByText("2 ÷ 3 = 66.7%", { exact: true })).toBeVisible();
  expect(queries.at(-1)!.has("account_refs")).toBe(false);
  expect(queries.at(-1)!.has("behavior_start")).toBe(false);
  await page.getByRole("tab", { name: /Overview/ }).click();
  await expect(page.getByRole("heading", { name: "Results", exact: true })).toHaveCount(0);
});

test("Journal Overview opens the exact displayed note even when a newer revision exists", async ({ page }) => {
  await mockApi(page);
  const [listed] = workbench().external_notes;
  const other = { ...listed, identity: { ...listed.identity, note_id: "external_note_other", title: "Another Note" },
    revision: { ...listed.revision, note_revision_id: "external_note_revision_other" } };
  const newer = { ...listed, revision: { ...listed.revision, note_revision_id: "external_note_revision_aapl_3",
    version: 3, blocks: [{ ordinal: 0, speaker_label: "USER", body: "Newer revision text." }] } };
  await page.route("**/api/console/api/observations?*", route => {
    const summary = new URL(route.request().url()).searchParams.get("view") === "summary";
    return route.fulfill({ json: { data: { external_notes: summary ? [other, listed].map(item => ({
      identity: item.identity, revision: { note_revision_id: item.revision.note_revision_id, summary: item.revision.summary },
    })) : [other, newer], observation_sources: [] } } });
  });
  const exactUrl = "**/api/console/api/observations/external_note_revision_aapl_2/revision";
  await page.route(exactUrl, route => route.fulfill({ json: { data: listed } }));
  const views: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/api/observations")) views.push(url.searchParams.get("view") ?? "full");
  });
  await page.goto("/decision-workbench#overview");
  const card = page.getByRole("link", { name: /AAPL Living Note/ });
  await expect(card).toBeVisible();
  expect(views).toEqual(["summary"]);
  await card.focus();
  await page.keyboard.press("Enter");
  const original = page.locator(".notes-attribution-sections").getByText(/Range-top observation/);
  await expect(original).toBeVisible();
  await page.reload();
  await expect(original).toBeVisible();
  expect(views).toEqual(["summary"]);
  await page.goBack();
  await expect(card).toBeVisible();
  await page.route(exactUrl, route => route.fulfill({ status: 404, json: { detail: "Observation revision was not found" } }), { times: 1 });
  await card.click();
  await expect(page.getByRole("button", { name: "Retry Exact Revision" })).toBeVisible();
  await expect(page.getByText("Newer revision text.")).toHaveCount(0);
  await page.getByRole("button", { name: "Retry Exact Revision" }).click();
  await expect(original).toBeVisible();
});

test("Journal Overview retains native currency, fee basis and missing cycle results", async ({ page }) => {
  const writes = await mockApi(page);
  const base = workbench();
  const [cycle] = base.trade_cycles.data.cycles as Record<string, unknown>[];
  await page.route("**/api/console/api/decision-workbench?*", route => route.fulfill({ json: {
    ...base, trade_cycles: envelope({ status: "COMPLETE", cycles: [
      { ...cycle, holding_duration_seconds: 3600, net_realized_pnl: "10", gross_realized_pnl: "11" },
      { ...cycle, cycle_id: "gross-only", holding_duration_seconds: 3600, net_realized_pnl: null, gross_realized_pnl: "100" },
      { ...cycle, cycle_id: "hkd-zero", holding_duration_seconds: 3600, currency: "HKD", net_realized_pnl: "0" },
      { ...cycle, cycle_id: "missing-duration", holding_duration_seconds: null, net_realized_pnl: "7" },
      { ...cycle, cycle_id: "missing-net", holding_duration_seconds: 86400, net_realized_pnl: null },
    ] }),
  } }));
  await page.goto("/decision-workbench#overview");
  const instruments = page.locator(".journal-instrument-card");
  const aapl = instruments.getByRole("row").filter({ hasText: "equity:US:AAPL" });
  await expect(aapl).toContainText("0 HKD");
  await expect(aapl).toContainText("17 USD");
  await expect(aapl).toContainText("111 USD");
  await expect(aapl).toContainText("Before fees · 2 / 5 closed");
  const buckets = page.locator(".journal-pattern-list > div");
  const sameDay = buckets.filter({ hasText: "Same Day" });
  await expect(sameDay).toContainText("3 closed cycles");
  await expect(sameDay).toContainText("10 USD");
  await expect(sameDay).toContainText("0 HKD");
  await expect(buckets.filter({ hasText: "1–5 Days" })).toContainText("Unavailable");
  await expect(buckets.filter({ hasText: "Duration Unknown" })).toContainText("7 USD");
  expect(writes).toHaveLength(0);
});

test("Journal Console connects Decision, Timeline, Cycle preview, and Review", async ({ page }) => {
  const writes = await mockApi(page);
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}`);
  await expect(page.getByRole("heading", { name: "Phase 4 Console E2E" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Data Confidence" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Results", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Current Confirmed View" })).toBeVisible();
  await page.getByRole("link", { name: "Open Notes", exact: true }).click();
  await expect(page.getByRole("tab", { name: /View Inbox/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.getByRole("button", { name: "Clear Filters", exact: true }).click();
  const tradedInstruments = page.locator(".journal-instrument-card");
  await expect(tradedInstruments.getByRole("heading", { name: "Traded Instruments" })).toBeVisible();
  await expect(tradedInstruments.locator("tbody tr")).toHaveCount(2);
  const tradedInstrumentFilter = tradedInstruments.getByRole("combobox", { name: "Instrument Filter" });
  await tradedInstrumentFilter.fill("MSFT");
  await tradedInstruments.getByRole("option", { name: /^MSFT/ }).click();
  await expect(tradedInstruments.locator("tbody tr")).toHaveCount(1);
  await expect(tradedInstruments.locator("tbody tr")).toContainText("MSFT");
  const lastTradeHeader = tradedInstruments.locator("th").filter({ hasText: "Last Trade" });
  await expect(lastTradeHeader).toHaveAttribute("aria-sort", "descending");
  await lastTradeHeader.getByRole("button").click();
  await expect(lastTradeHeader).toHaveAttribute("aria-sort", "ascending");
  await tradedInstruments.getByRole("button", { name: /Remove MSFT/ }).click();

  const instrumentFilter = page.getByRole("combobox", { name: "Instrument", exact: true });
  await instrumentFilter.fill("AAPL");
  await page.getByRole("option", { name: /^AAPL/ }).click();
  await expect(page.getByRole("button", { name: "Remove AAPL" })).toBeVisible();
  await instrumentFilter.fill("MSFT");
  await page.getByRole("option", { name: /^MSFT/ }).click();
  await expect(page.getByRole("button", { name: "Remove AAPL" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove MSFT" })).toBeVisible();
  await instrumentFilter.fill("NOT_A_REAL_INSTRUMENT");
  await expect(page.getByText("No matching suggestions.")).toBeVisible();
  await instrumentFilter.press("Escape");

  await page.getByRole("tab", { name: "Behavior" }).click();
  await page.getByRole("combobox", { name: "Period" }).selectOption("CUSTOM");
  const filters = page.getByRole("region", { name: "Journal Filters" });
  await filters.getByLabel("Start Date").fill("2026-08-01");
  await filters.getByLabel("End Date").fill("2026-08-20");
  await expect(filters.getByLabel("Start Date")).toHaveValue("2026-08-01");
  await expect(filters.getByLabel("End Date")).toHaveValue("2026-08-20");
  await expect(page.getByText("Win Rate", { exact: true })).toHaveCount(1);
  const winRateCard = page.getByRole("article").filter({ hasText: "Win Rate" });
  await expect(winRateCard.getByText("1 ÷ 2 = 50.0%", { exact: true })).toBeVisible();
  const amountPayoffCard = page.getByRole("article").filter({ hasText: "Payoff Ratio · Amount" });
  await expect(amountPayoffCard.getByText("2.00x", { exact: true })).toBeVisible();
  await expect(amountPayoffCard.getByText(/Amount: \$100\.00 avg win \(1 win\) ÷ \$50\.00 abs avg loss \(1 loss\) = 2\.00x/)).toBeVisible();
  const returnPayoffCard = page.getByRole("article").filter({ hasText: "Payoff Ratio · Return %" });
  await expect(returnPayoffCard.getByText("4.00x", { exact: true })).toBeVisible();
  await expect(returnPayoffCard.getByText(/Return %: 20\.0% avg win return \(1 win\) ÷ 5\.0% abs avg loss return \(1 loss\) = 4\.00x/)).toBeVisible();
  await page.getByText("Other Metrics & Audit Details", { exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "Avg Win Return" })).toContainText("20.0%");
  await expect(page.getByRole("row").filter({ hasText: "Avg Loss Return" })).toContainText("-5.0%");

  await page.getByRole("tab", { name: /View Inbox/ }).click();
  await expect(page.getByRole("heading", { name: "Latest Thinking" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "AAPL Living Note" })).toBeVisible();
  await expect(page.getByText("2 SOURCES")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Account", exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Period", exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Note Scope", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Filter Notes", exact: true })).toHaveCount(0);
  const notesSearch = page.getByRole("textbox", { name: "Search Notes", exact: true });
  await notesSearch.fill("does not match any synthetic note");
  await expect(page.getByRole("listbox", { name: "Filtered Notes" })).toHaveCount(0);
  await notesSearch.fill("");
  const attribution = page.locator(".notes-attribution-sections");
  await expect(attribution.getByText("08/28", { exact: true })).toBeVisible();
  await expect(attribution.getByText("USER", { exact: true })).toHaveCount(1);
  await expect(attribution.getByText(/Range-top observation/)).toContainText("Wait for confirmation.");

  await page.getByRole("button", { name: "Review View Change" }).click();
  const noteDecisionDialog = page.getByRole("dialog");
  await expect(noteDecisionDialog.getByLabel("Current Scenario")).toHaveValue("SIDEWAYS");
  await expect(noteDecisionDialog.getByRole("combobox").first()).toHaveValue("no_action");
  await expect(noteDecisionDialog.getByLabel("Reason")).toHaveValue(/Max review confirms that range-top evidence remains inconclusive\./);
  await expect(noteDecisionDialog.getByText("Wait for a confirmed breakout.")).toBeVisible();
  await expect(noteDecisionDialog.getByText("qwen3.8-max")).toBeVisible();
  await noteDecisionDialog.getByRole("button", { name: "Confirm & Record Decision" }).click();
  await expect.poll(() => writes.some((item) => item.path === "/api/tools/invoke")).toBe(true);
  const decisionWrite = writes.find((item) => item.path === "/api/tools/invoke" && (item.body as { tool_name?: string }).tool_name === "research_memory_append")?.body as { arguments?: { request?: { external_note_revision_id?: string } } };
  expect(decisionWrite.arguments?.request?.external_note_revision_id).toBe("external_note_revision_aapl_2");
  await expect.poll(() => writes.some(
    (item) => item.path === "/api/observation-reviews/external_note_review_aapl_2",
  )).toBe(true);

  await page.getByRole("tab", { name: "Timeline" }).click();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unlinked Activity" })).toHaveCount(0);

  const cyclesRead = page.waitForRequest(request =>
    new URL(request.url()).pathname.endsWith("/api/decision-workbench")
    && new URL(request.url()).searchParams.get("scope") === "cycles"
  );
  await page.getByRole("tab", { name: "Trade Cycles" }).click();
  expect(new URL((await cyclesRead).url()).searchParams.get("cycle_view")).toBe("effective");
  const cycleList = page.getByRole("list", { name: "Trade Cycles" });
  await expect(cycleList.getByRole("listitem")).toHaveCount(4);
  await page.setViewportSize({ width: 1280, height: 960 });
  await expect(cycleList.getByRole("listitem")).toHaveCount(8);
  await expect(cycleList.getByRole("listitem").first()).toContainText("08/19");
  const cycleSort = page.getByRole("combobox", { name: "Sort Cycles" });
  await cycleSort.selectOption("LATEST_ASC");
  await expect(cycleList.getByRole("listitem").first()).toContainText("08/01");
  await cycleSort.selectOption("LATEST_DESC");
  const statusFilter = page.getByRole("combobox", { name: "Status", exact: true });
  await statusFilter.fill("Open");
  await page.getByRole("option", { name: /^Open Position quantity/ }).click();
  await expect(cycleList.getByRole("listitem")).toHaveCount(1);
  await statusFilter.fill("Unresolved");
  await page.getByRole("option", { name: /^Unresolved/ }).click();
  await expect(cycleList.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("combobox", { name: "Quality", exact: true }).selectOption("INCOMPLETE");
  await expect(cycleList.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Remove Open" }).click();
  await page.getByRole("button", { name: "Remove Unresolved" }).click();
  await page.getByRole("combobox", { name: "Quality", exact: true }).selectOption("ALL");
  await expect(cycleList.getByRole("listitem")).toHaveCount(8);
  await page.getByText("Cycle Adjustments", { exact: true }).click();
  const sourceCycle = page.getByRole("combobox", { name: "Source Cycle" });
  await sourceCycle.fill("08/18");
  await page.getByRole("option", { name: /AAPL · 08\/18/ }).click();
  const assignmentGroups = page.locator(".cycle-assignment-buttons");
  await assignmentGroups.nth(0).getByRole("button", { name: "Earlier Cycle" }).click();
  await assignmentGroups.nth(1).getByRole("button", { name: "Later Cycle" }).click();
  await page.getByRole("button", { name: "Preview Impact" }).click();
  await expect(page.getByText("Proposed Effective Projection", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Apply Revision" }).click();

  await page.getByRole("tab", { name: "Reviews" }).click();
  await page.getByRole("button", { name: "Acknowledge" }).click();
  const acknowledgement = page.getByRole("dialog", { name: "Acknowledge Review Item" });
  await expect(acknowledgement).toBeVisible();
  expect(writes.some((item) => item.path.includes(`/api/review-items/${REVIEW}/transition`))).toBe(false);
  await acknowledgement.getByRole("button", { name: "Cancel" }).click();
  const windowRead = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/api/retro") && url.searchParams.get("windows_only") === "true";
  });
  await page.getByRole("button", { name: "Preview Weekly Review" }).click();
  expect((await windowRead).method()).toBe("GET");
  await page.getByRole("dialog", { name: "Create Weekly Review" }).getByRole("button", { name: "Run 3-Step Review" }).click();
  await expect.poll(() => writes.map((item) => item.path)).toEqual(expect.arrayContaining([
    "/api/trade-cycle-overrides/preview",
    "/api/trade-cycle-overrides",
    "/api/behavior-reviews",
  ]));
});

test("Behavior rejects inconsistent rates and counts the supplied numerator", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
    const payload = workbench();
    payload.behavior.data.win_rate = {
      availability: "AVAILABLE", numerator: 1, denominator: 4, value: "0.9",
    };
    payload.behavior.data.closed_active_trade_cycles = {
      availability: "AVAILABLE", numerator: 3, denominator: 5, value: "99",
    };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(payload) });
  });
  await page.goto("/decision-workbench#behavior");
  const rate = page.getByRole("article").filter({ hasText: "Win Rate" });
  await expect(rate).toContainText("INCONSISTENT");
  await expect(rate).toContainText("payload value does not match");
  await expect(rate.getByText("—", { exact: true })).toBeVisible();
  const count = page.getByRole("article").filter({ hasText: "Closed Active Cycles" });
  await expect(count.getByText("3", { exact: true })).toBeVisible();
  await expect(count).toContainText("3 counted ÷ 5 selected");
});

test("Behavior marks the return payoff unavailable when percent facts are absent", async ({ page }) => {
  await mockApi(page, false);
  await page.goto("/decision-workbench#behavior");
  const returnPayoffCard = page.getByRole("article").filter({ hasText: "Payoff Ratio · Return %" });
  await expect(returnPayoffCard).toContainText("UNAVAILABLE");
  await expect(returnPayoffCard.getByText("—", { exact: true })).toBeVisible();
  await expect(returnPayoffCard).toContainText("Return %: — avg win return");
  await page.getByText("Other Metrics & Audit Details", { exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "Avg Win Return" })).toContainText("—");
  await expect(page.getByRole("row").filter({ hasText: "Avg Loss Return" })).toContainText("—");
});

test("Behavior traces each side of return payoff to its exact cycles and capital", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/{console,design-preview}/api/decision-workbench**", route => {
    const payload = workbench();
    const [cycle] = payload.trade_cycles.data.cycles as Record<string, unknown>[];
    payload.trade_cycles.data.cycles = [
      Object.assign({ ...cycle, cycle_id: "winning-cycle", net_realized_pnl: "100" }, { maximum_deployed_capital: "500" }),
      Object.assign({ ...cycle, cycle_id: "losing-cycle", net_realized_pnl: "-50" }, { maximum_deployed_capital: "1000" }),
    ];
    Object.assign(payload.behavior.data.return_payoff_ratio!, {
      name: "return_payoff_ratio", cycle_ids: ["winning-cycle"], eligible_cycle_ids: ["losing-cycle", "winning-cycle"],
    });
    return route.fulfill({ json: payload });
  });
  await page.goto("/decision-workbench#behavior");
  const panel = page.getByRole("region", { name: "Behavior Questions" });
  await panel.getByLabel("Review Question").selectOption({ label: "How did this method perform?" });
  await panel.getByLabel("Question Metric").selectOption("return_payoff_ratio");
  await expect(panel.getByText("4.00x", { exact: true })).toBeVisible();
  const membership = panel.getByLabel("Sample Membership");
  const sample = panel.getByLabel("Source Sample");
  await membership.selectOption({ label: "Losing cycles" });
  await expect(sample.getByRole("option", { name: "Cycle · winning-cycle", exact: true })).toHaveCount(0);
  await sample.selectOption("losing-cycle");
  await expect(panel).toContainText("-50 USD");
  await expect(panel).toContainText("1000 USD");
  await membership.selectOption({ label: "Winning cycles" });
  await expect(sample.getByRole("option", { name: "Cycle · losing-cycle", exact: true })).toHaveCount(0);
  await sample.selectOption("winning-cycle");
  await expect(panel).toContainText("500 USD");
});

test("Behavior keeps valid legacy values despite a stale sample gate", async ({ page }) => {
  await mockApi(page, true, true);
  await page.goto("/decision-workbench#behavior");
  const amountPayoffCard = page.getByRole("article").filter({ hasText: "Payoff Ratio · Amount" });
  const returnPayoffCard = page.getByRole("article").filter({ hasText: "Payoff Ratio · Return %" });
  await expect(amountPayoffCard.getByText("2.00x", { exact: true })).toBeVisible();
  await expect(returnPayoffCard.getByText("4.00x", { exact: true })).toBeVisible();
  await expect(amountPayoffCard).toContainText("AVAILABLE");
  await expect(returnPayoffCard).toContainText("AVAILABLE");
});

test("Trade Cycle numeric counts align with P/L and preserve unavailable data", async ({ page }, testInfo) => {
  await mockApi(page);
  let overrides: Record<string, unknown> = { add_count: 2, reduce_count: 3 };
  await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
    const payload = workbench();
    const cycles = payload.trade_cycles.data.cycles as Record<string, unknown>[];
    const cycle = { ...cycles[0], ...overrides };
    await route.fulfill({ json: {
      ...payload,
      trade_cycles: envelope({ status: "COMPLETE", cycles: [cycle] }),
    } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/decision-workbench#cycles");
  const metrics = page.locator(".journal-cycle-detail .cycle-metrics");
  const counts = metrics.locator(":scope > span").filter({ hasText: "Adds / Reductions" });
  await expect(counts.locator("strong")).toHaveText("2 / 3");
  await expect(metrics.locator(":scope > span")).toHaveCount(5);
  const tops = await metrics.locator(":scope > span").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
  await metrics.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("cycle-metrics.png") });

  overrides = { add_count: 0, reduce_count: 0, status: "OPEN", closed_at: null, ending_quantity: "10" };
  await page.reload();
  await expect(counts.locator("strong")).toHaveText("0 / 0");
  overrides = { add_count: null, reduce_count: null };
  await page.reload();
  await expect(counts.locator("strong")).toHaveText("— / —");
  overrides = { add_count: 0, reduce_count: 0, status: "UNRESOLVED", warning_codes: ["MANUAL_RECOMPUTE_REQUIRED"] };
  await page.reload();
  await expect(counts.locator("strong")).toHaveText("— / —");
  await page.setViewportSize({ width: 390, height: 1000 });
  await expect(counts).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

async function prepareCycleSplit(page: Page) {
  await page.goto("/decision-workbench#cycles");
  await page.getByText("Cycle Adjustments", { exact: true }).click();
  await page.getByRole("combobox", { name: "Source Cycle" }).fill("08/18");
  await page.getByRole("option", { name: /AAPL · 08\/18/ }).click();
  const assignments = page.locator(".cycle-assignment-buttons");
  await assignments.nth(0).getByRole("button", { name: "Earlier Cycle" }).click();
  await assignments.nth(1).getByRole("button", { name: "Later Cycle" }).click();
  await page.getByLabel("Revision Note").fill("Reviewed structural correction");
}

for (const edit of ["note", "operation", "scope"] as const) {
  test(`Cycle Preview discards a delayed response after ${edit} changes`, async ({ page }) => {
    const writes = await mockApi(page);
    let releasePreview: (() => void) | undefined;
    let previewReceived = false;
    let contextChanged = false;
    let changedContextReads = 0;
    const gate = new Promise<void>((resolve) => { releasePreview = resolve; });
    await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides/preview", async (route) => {
      previewReceived = true;
      await gate;
      await route.fulfill({ json: syntheticCycleOverridePreview(route.request().postDataJSON()) });
    });
    if (edit === "scope") {
      await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
        const response = workbench();
        if (contextChanged) {
          const cycles = response.trade_cycles.data.cycles as Array<{ activity_ids: string[] }>;
          cycles[0].activity_ids.push("scope-added-fill");
          changedContextReads += 1;
        }
        await route.fulfill({ json: response });
      });
    }
    await prepareCycleSplit(page);
    await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
    await expect.poll(() => previewReceived).toBe(true);
    if (edit === "note") await page.getByLabel("Revision Note").fill("Changed without a preview");
    else if (edit === "operation") await page.getByRole("tab", { name: "Merge", exact: true }).click();
    else {
      contextChanged = true;
      await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
      await expect.poll(() => changedContextReads).toBeGreaterThan(0);
      await expect(page.locator(".cycle-assignment-buttons")).toHaveCount(3);
    }
    expect(writes.filter((write) => write.path === "/api/trade-cycle-overrides")).toEqual([]);
    releasePreview?.();
    await expect(page.getByRole("button", { name: "Preview Impact", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
    await expect(page.getByText("Proposed Effective Projection", { exact: true })).toHaveCount(0);
    if (edit === "note") await expect(page.getByLabel("Revision Note")).toHaveValue("Changed without a preview");
    if (edit === "operation") await expect(page.getByRole("tab", { name: "Merge", exact: true })).toHaveAttribute("aria-selected", "true");
  });
}

test("Cycle Apply uses the exact previewed request and blocks duplicate clicks", async ({ page }) => {
  const writes = await mockApi(page);
  const applies: Record<string, unknown>[] = [];
  let releaseApply: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseApply = resolve; });
  await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
    applies.push(route.request().postDataJSON());
    await gate;
    await route.fulfill({ json: syntheticCycleOverrideReceipt(route.request().postDataJSON()) });
  });
  await prepareCycleSplit(page);
  expect(applies).toEqual([]);
  await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
  expect(applies).toEqual([]);
  const reviewed = writes.find((write) => write.path === "/api/trade-cycle-overrides/preview")?.body;
  expect(reviewed).toBeDefined();
  const applyButton = await page.getByRole("button", { name: "Apply Revision", exact: true }).elementHandle();
  await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
  await expect.poll(() => applies.length).toBe(1);
  expect(applies[0]).toEqual(reviewed);
  expect(await applyButton?.isDisabled()).toBe(true);
  await applyButton?.evaluate((button) => (button as HTMLButtonElement).click());
  expect(applies).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Preview Impact", exact: true })).toBeDisabled();
  releaseApply?.();
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Revision Note")).toHaveValue("");
});

test("Cycle Apply preserves a later edited draft when its original response completes", async ({ page }) => {
  await mockApi(page);
  const applies: Record<string, unknown>[] = [];
  let releaseApply: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseApply = resolve; });
  await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
    applies.push(route.request().postDataJSON());
    await gate;
    await route.fulfill({ json: syntheticCycleOverrideReceipt(route.request().postDataJSON()) });
  });
  await prepareCycleSplit(page);
  await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
  await expect.poll(() => applies.length).toBe(1);
  await page.getByLabel("Revision Note").fill("A later draft stays editable");
  releaseApply?.();
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeVisible();
  await expect(page.getByLabel("Revision Note")).toHaveValue("A later draft stays editable");
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
  expect(applies).toHaveLength(1);
});

test("Cycle Apply failure retains the reviewed draft and its original request key", async ({ page }) => {
  await mockApi(page);
  const applies: Record<string, unknown>[] = [];
  await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
    applies.push(route.request().postDataJSON());
    await route.fulfill(applies.length === 1 ? { status: 503, json: { detail: "Synthetic response unavailable" } } : { json: syntheticCycleOverrideReceipt(route.request().postDataJSON()) });
  });
  await prepareCycleSplit(page);
  await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
  await expect(page.getByText("Synthetic response unavailable", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Revision Note")).toHaveValue("Reviewed structural correction");
  expect(applies).toHaveLength(1);
  await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
  await expect.poll(() => applies.length).toBe(2);
  expect(applies[1]).toEqual(applies[0]);
  await expect(page.getByLabel("Revision Note")).toHaveValue("");
});

for (const receiptKind of ["empty", "foreign root", "foreign key", "wrong version", "preview identity", "wrong note", "wrong authorization"] as const) {
  test(`Cycle Apply preserves its draft and key after a ${receiptKind} receipt`, async ({ page }) => {
    await mockApi(page);
    let contextReads = 0;
    const applies: Record<string, unknown>[] = [];
    await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
      contextReads += 1;
      await route.fulfill({ json: workbench() });
    });
    await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
      const request = route.request().postDataJSON();
      applies.push(request);
      const overrides = receiptKind === "foreign root" ? { root_cycle_id: "cycle_foreign" }
        : receiptKind === "foreign key" ? { idempotency_key: "different-synthetic-key" }
          : receiptKind === "wrong version" ? { version: 99 }
            : receiptKind === "wrong note" ? { note: "An unreviewed rationale" }
              : receiptKind === "wrong authorization" ? { authorization_note: "Unreviewed authorization" }
                : { override_id: "trade_cycle_override_preview" };
      await route.fulfill({ json: applies.length === 1
        ? receiptKind === "empty" ? {} : syntheticCycleOverrideReceipt(request, overrides)
        : syntheticCycleOverrideReceipt(request) });
    });
    await prepareCycleSplit(page);
    await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
    const readsBeforeApply = contextReads;
    await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
    await expect(page.getByText(/The saved revision could not be verified/)).toBeVisible();
    const notice = page.getByRole("alert", { name: "Apply Result Unconfirmed" });
    await expect(notice).toBeVisible();
    await expect(notice.getByText(String(applies[0].idempotency_key), { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Preview Impact", exact: true })).toBeDisabled();
    await expect(page.getByLabel("Revision Note")).toHaveValue("Reviewed structural correction");
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
    expect(contextReads).toBe(readsBeforeApply);
    expect(applies).toHaveLength(1);
    // The user explicitly retries the original reviewed request. No new key,
    // additional preview, refresh, or automatic submission has been generated.
    await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
    await expect.poll(() => applies.length).toBe(2);
    expect(applies[1]).toEqual(applies[0]);
    await expect(page.getByLabel("Revision Note")).toHaveValue("");
    await expect.poll(() => contextReads).toBeGreaterThan(readsBeforeApply);
  });
}

for (const previewKind of ["empty", "foreign revision", "missing projection"] as const) {
  test(`Cycle Preview refuses a ${previewKind} response without enabling Apply`, async ({ page }) => {
    const writes = await mockApi(page);
    await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides/preview", async (route) => {
      const preview = syntheticCycleOverridePreview(route.request().postDataJSON());
      if (previewKind === "foreign revision") preview.applied_revisions[0].root_cycle_id = "cycle_foreign";
      if (previewKind === "missing projection") preview.effective_projection.cycles = [];
      await route.fulfill({ json: previewKind === "empty" ? {} : preview });
    });
    await prepareCycleSplit(page);
    await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
    await expect(page.getByText(/The preview did not match/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
    await expect(page.getByText("Proposed Effective Projection", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Revision Note")).toHaveValue("Reviewed structural correction");
    expect(writes.filter((write) => write.path === "/api/trade-cycle-overrides")).toEqual([]);
  });
}

for (const failure of ["empty receipt", "503"] as const) {
  test(`Cycle Apply retains its original request after editing and ${failure}`, async ({ page }) => {
    const writes = await mockApi(page);
    const applies: Record<string, unknown>[] = [];
    let contextReads = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
      contextReads += 1;
      await route.fulfill({ json: workbench() });
    });
    await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
      applies.push(route.request().postDataJSON());
      if (applies.length === 1) {
        await gate;
        await route.fulfill(failure === "503" ? { status: 503, json: { detail: "Synthetic response unavailable" } } : { json: {} });
      } else await route.fulfill({ json: syntheticCycleOverrideReceipt(route.request().postDataJSON()) });
    });
    await prepareCycleSplit(page);
    await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
    const readsBeforeApply = contextReads;
    await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
    await expect.poll(() => applies.length).toBe(1);
    await page.getByLabel("Revision Note").fill("A newer draft must survive original-request recovery");
    release?.();
    const notice = page.getByRole("alert", { name: "Apply Result Unconfirmed" });
    await expect(notice).toBeVisible();
    await expect(notice.getByText(String(applies[0].idempotency_key), { exact: true })).toBeVisible();
    await expect(notice).toContainText("Original Revision Note: Reviewed structural correction");
    await expect(page.getByLabel("Revision Note")).toHaveValue("A newer draft must survive original-request recovery");
    await expect(page.getByRole("button", { name: "Preview Impact", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Preview Impact", exact: true }).evaluate((button) => (button as HTMLButtonElement).click());
    expect(writes.filter((write) => write.path === "/api/trade-cycle-overrides/preview")).toHaveLength(1);
    expect(applies).toHaveLength(1);
    expect(contextReads).toBe(readsBeforeApply);
    await page.getByRole("button", { name: "Retry Original Request", exact: true }).click();
    await expect.poll(() => applies.length).toBe(2);
    expect(applies[1]).toEqual(applies[0]);
    await expect(notice).toHaveCount(0);
    await expect(page.getByLabel("Revision Note")).toHaveValue("A newer draft must survive original-request recovery");
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeDisabled();
  });
}

for (const receipt of ["foreign", "wrong note", "wrong authorization", "exact"] as const) {
  test(`Cycle unconfirmed Apply with changed context resolves only a ${receipt} durable receipt`, async ({ page }) => {
    await mockApi(page);
    const applies: Record<string, unknown>[] = [];
    let contextChanged = false;
    let includeReceipt = false;
    let changedContextReads = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/{console,design-preview}/api/decision-workbench**", async (route) => {
      const payload = workbench();
      if (contextChanged) {
        const cycles = payload.trade_cycles.data.cycles as Array<{ activity_ids: string[] }>;
        cycles[0].activity_ids.push("scope-added-fill");
        changedContextReads += 1;
      }
      if (includeReceipt) {
        Object.assign(payload.trade_cycles.data, { override_revisions: [syntheticCycleOverrideReceipt(applies[0] as Parameters<typeof syntheticCycleOverrideReceipt>[0], receipt === "foreign" ? { cycle_ids: ["foreign"] } : receipt === "wrong note" ? { note: "An unreviewed durable rationale" } : receipt === "wrong authorization" ? { authorization_note: "Unreviewed durable authorization" } : {})] });
      }
      await route.fulfill({ json: payload });
    });
    await page.route("**/api/{console,design-preview}/api/trade-cycle-overrides", async (route) => {
      applies.push(route.request().postDataJSON());
      await gate;
      await route.fulfill({ json: {} });
    });
    await prepareCycleSplit(page);
    await page.getByRole("button", { name: "Preview Impact", exact: true }).click();
    await expect(page.getByRole("button", { name: "Apply Revision", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Apply Revision", exact: true }).click();
    await expect.poll(() => applies.length).toBe(1);
    await page.getByLabel("Revision Note").fill("A newer draft survives changed durable context");
    contextChanged = true;
    await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
    await expect.poll(() => changedContextReads).toBeGreaterThan(0);
    await expect(page.locator(".cycle-assignment-buttons")).toHaveCount(3);
    release?.();
    const notice = page.getByRole("alert", { name: "Apply Result Unconfirmed" });
    await expect(notice).toBeVisible();
    await expect(notice.getByText(String(applies[0].idempotency_key), { exact: true })).toBeVisible();
    await expect(notice).toContainText("Durable Cycle context changed");
    await expect(page.getByRole("button", { name: "Retry Original Request", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Retry Original Request", exact: true }).evaluate((button) => (button as HTMLButtonElement).click());
    expect(applies).toHaveLength(1);
    includeReceipt = true;
    const readsBeforeReceipt = changedContextReads;
    await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
    await expect.poll(() => changedContextReads).toBeGreaterThan(readsBeforeReceipt);
    if (receipt === "exact") await expect(notice).toHaveCount(0);
    else {
      await expect(notice).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry Original Request", exact: true })).toBeDisabled();
    }
    await expect(page.getByLabel("Revision Note")).toHaveValue("A newer draft survives changed durable context");
    expect(applies).toHaveLength(1);
  });
}

test("execution review reads the original Decision and retries an uncertain save with the same exact request", async ({ page }) => {
  await mockApi(page);
  const writes: Record<string, unknown>[] = [];
  let annotation: Record<string, unknown> | null = null;
  let replayReads = 0;
  await page.route("**/api/console/api/decision-workbench?*", route => route.fulfill({ json: { ...workbench(), activity_annotations: annotation ? [annotation] : [] } }));
  await page.route(`**/api/console/api/research/${SUBJECT}/decisions/${DECISION}/replay`, route => {
    replayReads++;
    const plan = syntheticHistoricalPlan(SUBJECT, { plan_id: PLAN, version: 1, instrument_id: "equity:US:AAPL" });
    return route.fulfill({ json: { data: { subject_id: SUBJECT, decision_id: DECISION, title: "Original decision", rationale: "Original reason before this fill.",
      cutoff: "2026-08-18T13:00:00Z", recorded_at: "2026-08-18T13:00:00Z", generated_at: "2026-10-24T00:00:00Z",
      coverage: { trade_plan: replayReads === 1 ? "UNAVAILABLE" : "COMPLETE" },
      trade_plan_id: PLAN, trade_plan_version: 1, trade_plan: replayReads === 1 ? null : plan } } });
  });
  await page.route("**/api/console/api/activity-annotations", route => {
    const body = route.request().postDataJSON(); writes.push(body);
    annotation = { ...body, annotation_id: "activity_annotation_synthetic", version: 1, actor: "user", created_at: "2026-10-24T00:00:00Z" };
    if (writes.length === 1) return route.fulfill({ status: 500, json: { detail: "Synthetic lost response after commit" } });
    return route.fulfill({ json: annotation });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#execution`);
  const panel = page.locator("#journal-panel-execution");
  await panel.getByRole("button", { name: "Review This Fill" }).first().click();
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  await expect(editor.getByRole("button", { name: "Confirm Execution Review" })).toBeDisabled();
  expect(replayReads).toBe(0); expect(writes).toHaveLength(0);
  await editor.getByLabel("Original Decision").selectOption(DECISION);
  await expect(editor.getByText("Original reason before this fill.")).toBeVisible();
  await editor.getByLabel("Execution Note").fill("Executed the first planned stage.");
  await expect(editor.getByRole("button", { name: "Confirm Execution Review" })).toBeDisabled();
  expect(writes).toHaveLength(0);
  await editor.getByRole("button", { name: "Retry Decision and Plan Read" }).press("Enter");
  await expect(editor).toContainText(`Plan saved with this fill · ${PLAN} · v1`);
  await expect(editor.getByLabel("Execution Note")).toHaveValue("Executed the first planned stage.");
  await editor.getByRole("button", { name: "Confirm Execution Review" }).click();
  await expect(panel.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  await expect(editor.getByLabel("Original Decision")).toBeDisabled();
  let leavePrompts = 0;
  page.once("dialog", async dialog => { expect(dialog.message()).toContain("save outcome is unconfirmed"); leavePrompts++; await dialog.dismiss(); });
  await panel.getByRole("link", { name: "Review Portfolio Performance" }).click();
  expect(leavePrompts).toBe(1);
  await expect(editor.getByLabel("Execution Note")).toHaveValue("Executed the first planned stage.");
  await editor.getByRole("button", { name: "Retry Same Execution Review" }).click();
  await expect(panel.getByText(/Execution review saved/)).toBeVisible();
  expect(writes).toHaveLength(2); expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({ decision_id: DECISION, subject_id: SUBJECT, provider: "schwab", account_ref: "account_1", provider_transaction_id: "fill-buy", expected_version: 0, trade_plan_id: PLAN, trade_plan_version: 1 });
  await panel.getByRole("link", { name: "Review Outcomes & Follow-Up" }).click();
  await expect(page.locator("#journal-panel-reviews")).toBeVisible();
});

test("execution review compares the winning version and preserves the draft note after a conflict", async ({ page }) => {
  await mockApi(page);
  const writes: Record<string, unknown>[] = [];
  let latest: Record<string, unknown> | null = null;
  await page.route("**/api/console/api/decision-workbench?*", route =>
    route.fulfill({ json: { ...workbench(), activity_annotations: latest ? [latest] : [] } }));
  await page.route("**/api/console/api/activity-annotations", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) {
      latest = { ...body, version: 1, status: "PROVIDER_CORRECTION", note: "Saved by the other review." };
      return route.fulfill({ status: 409, json: { detail: { code: "ACTIVITY_ANNOTATION_VERSION_CONFLICT" } } });
    }
    return route.fulfill({ json: { ...body, annotation_id: "activity_annotation_new", version: 2, actor: "user" } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#execution`);
  const panel = page.locator("#journal-panel-execution");
  await panel.getByRole("button", { name: "Review This Fill" }).first().click();
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  const note = editor.getByLabel("Execution Note");
  const save = editor.getByRole("button", { name: "Confirm Execution Review" });
  await editor.getByLabel("Relationship").selectOption("UNPLANNED");
  await note.fill("Keep my execution explanation.");
  await save.click();
  const comparison = editor.getByRole("region", { name: "Saved Fill Review Changed" });
  await expect(comparison).toContainText("Saved by the other review.");
  await expect(note).toHaveValue("Keep my execution explanation.");
  await expect(save).toBeDisabled();
  await comparison.getByRole("button", { name: "Use Saved Relationship and Keep Draft Note" }).press("Enter");
  await expect(editor.getByLabel("Relationship")).toHaveValue("PROVIDER_CORRECTION");
  await expect(note).toHaveValue("Keep my execution explanation.");
  expect(writes).toHaveLength(1);
  await save.click();
  await expect(panel.getByText(/Execution review saved/)).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({
    expected_version: 1, status: "PROVIDER_CORRECTION", note: "Keep my execution explanation.",
    provider_transaction_id: "fill-buy",
  });
  expect(writes[1].idempotency_key).not.toBe(writes[0].idempotency_key);
});

test("execution review blocks mismatched replay and incomplete annotations, and supports explicit classification", async ({ page }) => {
  await mockApi(page);
  const writes: Record<string, unknown>[] = [];
  let failed = true;
  await page.route("**/api/console/api/decision-workbench?*", route => route.fulfill({ json: {
    ...workbench(), scope: new URL(route.request().url()).searchParams.get("scope"), review_item_metrics: null,
    partial_failures: failed ? ["activity_annotations", "review_item_metrics"] : ["review_item_metrics"],
  } }));
  await page.route(`**/api/console/api/research/${SUBJECT}/decisions/${DECISION}/replay`, route => route.fulfill({ json: { data: { subject_id: SUBJECT, decision_id: "decision_wrong", rationale: "Wrong decision", cutoff: "2026-08-18T13:00:00Z", recorded_at: "2026-08-18T13:00:00Z" } } }));
  await page.route("**/api/console/api/activity-annotations", route => {
    const body = route.request().postDataJSON(); writes.push(body);
    return route.fulfill({ json: { ...body, annotation_id: "activity_annotation_synthetic", version: 1, actor: "user" } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}#execution`);
  const panel = page.locator("#journal-panel-execution");
  await expect(panel.getByRole("button", { name: "Review This Fill" }).first()).toBeDisabled();
  failed = false; await page.reload();
  await panel.getByRole("button", { name: "Review This Fill" }).first().click();
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  await editor.getByLabel("Original Decision").selectOption(DECISION);
  await expect(editor.getByText("The exact Decision could not be verified.")).toBeVisible();
  await expect(editor.getByRole("button", { name: "Confirm Execution Review" })).toBeDisabled();
  expect(writes).toHaveLength(0);
  await editor.getByLabel("Relationship").selectOption("UNPLANNED");
  await editor.getByRole("button", { name: "Confirm Execution Review" }).click();
  await expect(panel.getByText(/Execution review saved/)).toBeVisible();
  expect(writes[0]).toMatchObject({ status: "UNPLANNED", decision_id: null, subject_id: null });
  await page.getByRole("tab", { name: "Reviews", exact: true }).click();
  await expect(page.locator("#journal-panel-reviews .decision-metrics").getByText(/Active Queue/).locator("strong")).toHaveText("—");
});

test("same-symbol research scopes preserve an exact fill's existing Decision and Plan", async ({ page }) => {
  await mockApi(page);
  const otherSubject = "case_other_aapl_scope";
  const writes: Record<string, unknown>[] = [];
  const replays: string[] = [];
  const key = { provider: "schwab", account_ref: "account_1", provider_transaction_id: "fill-buy" };
  let annotation = { ...key, annotation_id: "annotation_linked_fill", actor: "user", status: "LINKED_DECISION_PLAN",
    subject_id: SUBJECT, decision_id: DECISION, trade_plan_id: PLAN, trade_plan_version: 2, version: 1,
    created_at: "2026-10-24T00:00:00Z", note: "Existing long-horizon rationale" };
  await page.route("**/api/investment-process/activity-plan/read", route => {
    const scope = route.request().postDataJSON();
    expect(scope).toEqual({ anchor: { kind: "activity", ...key }, plan_id: PLAN, plan_version: 2,
      subject_id: SUBJECT, annotation_version: 1, recorded_at: annotation.created_at });
    const plan = syntheticHistoricalPlan(SUBJECT, { plan_id: PLAN, version: 2, instrument_id: "equity:US:AAPL", reference_price: "102.50" });
    return route.fulfill({ json: { data: { scope, plan } } });
  });
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const query = new URL(route.request().url()).searchParams;
    const base = workbench();
    const [fill] = base.transactions.data.transactions as Record<string, unknown>[];
    return route.fulfill({ json: { ...base, scope: query.get("scope"), selected_subject_id: query.get("subject_id"),
      subjects: [...base.subjects, { ...base.subjects[0], subject: { ...base.subjects[0].subject, subject_id: otherSubject, title: "Tactical AAPL" } }],
      transactions: envelope({ transactions: [fill, { ...fill, account_ref: "account_2", currency: "HKD" }] }),
      activity_annotations: [annotation],
    } });
  });
  await page.route("**/api/console/api/research/*/decisions/*/replay", route => {
    const path = new URL(route.request().url()).pathname;
    replays.push(path);
    return route.fulfill({ json: { data: {
      subject_id: SUBJECT, decision_id: DECISION, title: "Long-horizon Decision", rationale: "Original reviewed evidence.",
      cutoff: "2026-08-18T13:00:00Z", recorded_at: "2026-08-18T13:00:00Z", generated_at: "2026-10-24T00:00:00Z",
      trade_plan_id: PLAN, trade_plan_version: 1, coverage: { trade_plan: "COMPLETE" },
      trade_plan: syntheticHistoricalPlan(SUBJECT, { plan_id: PLAN, version: 1, instrument_id: "equity:US:AAPL" }),
    } } });
  });
  await page.route("**/api/console/api/activity-annotations", route => {
    const request = route.request().postDataJSON(); writes.push(request);
    annotation = { ...request, annotation_id: "activity_annotation_updated_fill", actor: "user", version: 2 };
    return route.fulfill({ json: annotation });
  });
  await page.goto(`/decision-workbench?subject_id=${otherSubject}#execution`);
  const panel = page.locator("#journal-panel-execution");
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  const fills = panel.getByRole("button", { name: "Review This Fill" });
  await fills.nth(1).click();
  await expect(editor).toContainText("100 HKD");
  await expect(editor.getByLabel("Original Decision")).toHaveValue("");
  await editor.getByRole("button", { name: "Close Fill Review" }).click();
  expect(replays).toHaveLength(0);
  await fills.first().click();
  await expect(editor).toContainText("Original reviewed evidence.");
  await expect(editor.getByLabel("Original Decision")).toHaveValue(DECISION);
  await expect(editor.getByRole("region", { name: "Historical Trade Plan" })).toContainText(`${PLAN} · v1`);
  await editor.getByText("Existing Fill Plan Link", { exact: true }).click();
  await editor.getByRole("button", { name: "Read Linked Plan" }).click();
  await expect(editor.getByText("102.50 USD", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("Execution Note")).toBeDisabled();
  await expect(editor.getByRole("button", { name: "Confirm Execution Review" })).toBeDisabled();
  expect(replays).toEqual([`/api/console/api/research/${SUBJECT}/decisions/${DECISION}/replay`]);
  expect(writes).toHaveLength(0);
  await editor.getByRole("button", { name: "Open Linked Research Subject" }).click();
  await editor.getByLabel("Execution Note").fill("Clarified execution note");
  await editor.getByRole("button", { name: "Confirm Execution Review" }).click();
  await expect(panel.getByText(/Execution review saved/)).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ ...key, subject_id: SUBJECT, decision_id: DECISION,
    trade_plan_id: PLAN, trade_plan_version: 2, expected_version: 1, note: "Clarified execution note" });
});

test("execution drafts survive rejected navigation and history while closed drafts open performance directly", async ({ page }, testInfo) => {
  const writes = await mockApi(page);
  const scopes: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/api/decision-workbench")) scopes.push(url.searchParams.get("scope") ?? "full");
  });
  await page.goto("/portfolio");
  await page.getByRole("navigation", { name: "Console Navigation", exact: true }).getByRole("link", { name: "Journal", exact: true }).click();
  await page.getByRole("tab", { name: "Execution", exact: true }).click();
  const panel = page.locator("#journal-panel-execution");
  await panel.getByRole("button", { name: "Review This Fill" }).first().click();
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  await editor.getByLabel("Execution Note").fill("Retain this unsaved execution explanation.");
  expect(scopes.at(-1)).toBe("execution");
  let prompts = 0;
  page.once("dialog", async dialog => { prompts++; await dialog.dismiss(); });
  await page.evaluate(() => history.back());
  await expect.poll(() => prompts).toBe(1);
  await expect(page).toHaveURL(/decision-workbench.*#execution$/);
  await expect(editor.getByLabel("Execution Note")).toHaveValue("Retain this unsaved execution explanation.");
  await panel.getByRole("link", { name: "Review Outcomes & Follow-Up" }).click();
  await expect(page.locator("#journal-panel-reviews")).toBeVisible();
  await expect.poll(() => scopes.at(-1)).toBe("reviews");
  await page.evaluate(() => history.back());
  await expect(panel).toBeVisible();
  await expect.poll(() => scopes.at(-1)).toBe("execution");
  await expect(editor.getByLabel("Execution Note")).toHaveValue("Retain this unsaved execution explanation.");
  await page.screenshot({ path: testInfo.outputPath("execution-review.png"), fullPage: true });
  await editor.getByRole("button", { name: "Close Fill Review" }).click();
  await panel.getByRole("link", { name: "Review Portfolio Performance" }).click();
  await expect(page).toHaveURL(/\/portfolio#performance$/);
  await expect(page.getByRole("tab", { name: "Performance", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(writes).toHaveLength(0);
});

test("a prior accepted action enters only the explicitly chosen Decision draft with its exact review version", async ({ page }) => {
  await mockApi(page);
  const lesson = syntheticPriorAction(SUBJECT, "equity:US:AAPL").lessons[0];
  let reads = 0;
  const writes: Record<string, unknown>[] = [];
  let saved: { case_id: string; title: string; decided_at: string; rationale: string;
    primary_instrument_id: string; decision_type: string; trade_plan_id: string; trade_plan_version: number };
  const anchor = { kind: "decision", subject_id: SUBJECT, decision_id: DECISION };
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const data = workbench();
    if (saved) Object.assign(data.timeline.data, { items: [{
      entity_type: "decision", entity_id: DECISION, case_id: saved.case_id,
      title: saved.title, summary: saved.rationale, occurred_at: saved.decided_at,
    }] });
    return route.fulfill({ json: data });
  });
  await page.route("**/api/console/api/investment-process/lessons/read", route => {
    reads++;
    expect(route.request().postDataJSON()).toEqual({ subject_id: SUBJECT, instrument_id: "equity:US:AAPL" });
    return route.fulfill({ json: { data: syntheticPriorAction(SUBJECT, "equity:US:AAPL") } });
  });
  await page.route("**/api/console/api/tools/invoke", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    saved = body.arguments.request;
    return route.fulfill({ json: { result: { ok: true, data: { ...saved, decision_id: DECISION } } } });
  });
  await page.route("**/api/console/api/investment-process/read", route => {
    expect(route.request().postDataJSON()).toEqual({ anchor });
    return route.fulfill({ json: { data: {
      anchor, note: null, decisions: [{ ...saved, ...anchor, recorded_at: saved.decided_at, external_note_revision_id: null }],
      activities: [], reviews: [], warnings: [], coverage: { decisions: "COMPLETE" }, generated_at: saved.decided_at,
    } } });
  });
  await page.route(`**/api/console/api/research/${SUBJECT}/decisions/${DECISION}/replay`, route =>
    route.fulfill({ json: { data: {
      ...anchor, rationale: saved.rationale, cutoff: saved.decided_at, recorded_at: saved.decided_at,
    } } }));
  await page.route(`**/api/console/api/retro/${lesson.run_id}/review-versions/2?*`, route => {
    expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({
      review_id: lesson.review_id, cutoff: "2026-10-10T12:00:00Z",
    });
    return route.fulfill({ json: { data: {
      run_id: lesson.run_id, review_id: lesson.review_id, version: 2, status: "ACCEPTED",
      reviewed_by: "user", created_at: lesson.reviewed_at, note_markdown: lesson.review_note,
      action_items: [lesson.action, "Unrelated action"],
    } } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}`);
  await page.getByRole("button", { name: "Record Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  expect(reads).toBe(0);
  await dialog.getByRole("button", { name: "Find Prior Review Actions" }).click();
  await dialog.locator("summary").filter({ hasText: "Original Review and Sample" }).click();
  await expect(dialog).toContainText("retro_review_synthetic_period v2");
  await expect(dialog).toContainText("Latest follow-up: resolved");
  await expect(dialog).toContainText("Due date cleared");
  await expect(dialog).toContainText("The filing was checked.");
  await expect(dialog.getByRole("button", { name: "Add to Decision Draft" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Reason", exact: true }).fill(
    "Compare retro_synthetic_period / retro_review_synthetic_period v2 #1 with this draft.",
  );
  const followUp = dialog.getByRole("link", { name: "Open Action Follow-Up in New Tab" });
  const newTab = page.waitForEvent("popup");
  await followUp.press("Enter");
  const actionPage = await newTab;
  await expect(actionPage).toHaveURL(/\/retro\?/);
  expect(Object.fromEntries(new URL(actionPage.url()).searchParams)).toEqual({
    run_id: "retro_synthetic_period", review_id: "retro_review_synthetic_period",
    version: "2", cutoff: "2026-10-10T12:00:00Z", action: "1",
  });
  await actionPage.close();
  await expect(dialog.getByRole("textbox", { name: "Reason", exact: true }))
    .toHaveValue("Compare retro_synthetic_period / retro_review_synthetic_period v2 #1 with this draft.");
  expect(writes).toHaveLength(0);
  await dialog.getByLabel("本次适用性").selectOption("SKIP");
  await dialog.getByRole("button", { name: "Add to Decision Draft" }).click();
  await expect(dialog.getByRole("textbox", { name: "Reason", exact: true })).toHaveValue(/本次不适用[\s\S]*Check the filing/);
  await expect(dialog.getByRole("button", { name: "Added to Decision Draft" })).toBeDisabled();
  expect(writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ arguments: { request: { rationale: expect.stringContaining("retro_review_synthetic_period v2 #1") } } });
  expect(writes[0]).toMatchObject({ arguments: { request: { rationale: expect.stringContaining("读取截止 2026-10-10T12:00:00Z") } } });
  await page.getByRole("button", { name: "Open Saved Decision", exact: true }).click();
  const decision = page.getByRole("region", { name: "Original Decision and Plan" });
  await decision.getByText("Read Cited Review Action 1", { exact: true }).click();
  await expect(decision.getByText(lesson.action, { exact: true })).toBeVisible();
  await expect(decision.getByText("Unrelated action", { exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: "Timeline", exact: true }).click();
  const history = page.getByRole("region", { name: "Journal Timeline" });
  await history.getByRole("button", { name: "Open Saved Decision", exact: true }).click();
  const historicalDecision = history.getByRole("region", { name: "Original Decision and Plan" });
  await historicalDecision.getByText("Read Cited Review Action 1", { exact: true }).click();
  await expect(historicalDecision.getByText(lesson.action, { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("uncertain Decision retry retains its original Plan after context is reloaded", async ({ page }) => {
  await mockApi(page);
  const writes: Record<string, unknown>[] = [];
  let planRemoved = false;
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const data = workbench();
    if (planRemoved) Object.assign(data.subjects[0].state.data, { current_trade_plan: null });
    return route.fulfill({ json: data });
  });
  await page.route("**/api/console/api/tools/invoke", route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) { planRemoved = true; return route.fulfill({ status: 500, json: { detail: "Synthetic response lost" } }); }
    const submitted = route.request().postDataJSON().arguments.request;
    return route.fulfill({ json: { result: { ok: true, data: { ...submitted, subject_id: submitted.case_id, decision_id: DECISION } } } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}`);
  await page.getByRole("button", { name: "Record Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Action", exact: true }).selectOption("add_intent");
  await dialog.getByRole("textbox", { name: "Reason", exact: true }).fill("Explicit planned addition for synthetic verification.");
  await dialog.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(dialog.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  // A server refresh can replace the current Plan while the original write is unresolved.
  await page.evaluate(() => window.dispatchEvent(new Event("tp-observation-data-changed")));
  await expect(dialog.getByText("No exact Plan linked", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Retry Same Decision", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(((writes[1].arguments as Record<string, unknown>).request as Record<string, unknown>).trade_plan_id).toBe(PLAN);
});

test("a selected Cycle reads excursions on request and identifies daily, minute, dividend and unavailable paths", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/console/api/decision-workbench*", route => {
    const payload = workbench();
    const cycles = payload.trade_cycles.data.cycles as { opened_at: string }[];
    cycles[0].opened_at = "2026-08-17T14:00:00Z";
    return route.fulfill({ json: payload });
  });
  let calls = 0;
  const readAt = "2026-08-26T12:00:00Z";
  const firstDividend = {
    ex_date: "2026-08-19", payment_date: "2026-08-25", paid_at: "2026-08-25T15:00:00Z",
    cash_amount: "1.40", eligible_shares: "4", per_share: "0.35",
    provider_transaction_id: "synthetic-dividend-credit", coverage_receipt_ids: ["synthetic-payout-coverage"],
    declaration_source: "alpha_vantage", declaration_report: "DIVIDENDS", declaration_fetched_at: readAt,
  };
  await page.route("**/api/journal/cycles/excursions/read", async route => {
    calls++;
    const scope = route.request().postDataJSON();
    expect(scope).toMatchObject({ cycle_id: CYCLE, provider: "schwab", account_ref: "synthetic_cycle", activity_ids: ["fill-buy", "fill-sell"] });
    const data = { adverse: { observed: "2", upper_bound: "7", exact: false },
      favorable: { observed: "101", upper_bound: "101", exact: true }, currency: "USD", net_realized: "98",
      start: "2026-08-17", end: "2026-08-19", session_count: 3, full_holding_sessions: 1, sessions_with_fills: 2,
      source: "alpha_vantage", read_at: readAt, fetched_at: readAt,
      source_reports: ["TIME_SERIES_DAILY", "SPLITS", "DIVIDENDS"],
      coverage_receipt_ids: ["synthetic-coverage-a", "synthetic-coverage-b"],
      algorithm_version: "cycle_excursions_v2" };
    if (calls === 2) Object.assign(data, {
      source: "moomoo", source_reports: ["RequestHistoryKL", "RequestRehab"],
      algorithm_version: "cycle_excursions_v3", minute_sessions: ["2026-08-18"],
      minute_fallbacks: [{ date: "2026-08-19", reason: "FILL_OUTSIDE_MATCHING_MINUTE" }],
    });
    if (calls === 3) Object.assign(data, {
      source: "moomoo", algorithm_version: "cycle_excursions_v4",
      net_including_verified_dividend: "99.40",
      verified_cash_dividend: firstDividend,
    });
    if (calls === 4) Object.assign(data, {
      source: "moomoo", algorithm_version: "cycle_excursions_v6",
      net_including_verified_dividend: "100.80",
      verified_cash_dividends: [
        { ...firstDividend, ex_date: "2026-08-18", payment_date: "2026-08-20",
          paid_at: "2026-08-20T15:00:00Z", provider_transaction_id: "synthetic-first-credit" },
        { ...firstDividend, ex_date_fill_count: 1 },
      ],
    });
    if (calls === 5) Object.assign(data, { algorithm_version: "cycle_excursions_v7",
      fee_basis: "EXCLUDES_FEES", net_realized: null, gross_realized: "105" });
    if (calls === 8) Object.assign(data, { end: "2026-08-20", net_realized: "999" });
    if (calls === 10) Object.assign(data, { read_at: readAt.replace("Z", ".000001Z"), net_realized: "999" });
    if (calls >= 11) Object.assign(data, {
      source: "moomoo", algorithm_version: "cycle_excursions_v7", fee_basis: "EXCLUDES_FEES",
      net_realized: null, gross_realized: "105", gross_including_verified_dividend: calls === 11 ? "999" : "106.4",
      verified_cash_dividend: { ...firstDividend, cash_amount: "14e-1",
        ...(calls === 12 ? { payment_date: "2026-08-26", paid_at: "2026-08-26T11:00:00Z" } : {}) },
    });
    if (calls >= 8) return route.fulfill({ json: { scope, status: "AVAILABLE", data } });
    await route.fulfill({ json: calls <= 5 ? { scope, status: "AVAILABLE", data }
      : calls === 6 ? { scope, status: "UNAVAILABLE", gap: "Saved receipts do not continuously cover this Cycle",
        evidence: { coverage_gap: { start: "2026-08-18T14:30:00Z", end: "2026-08-19T14:30:00Z" },
          coverage_diagnosis: { reason: "ACTIVITY_TYPES", receipt_warning_codes: ["DIVIDEND_ACTIVITY_UNAVAILABLE"],
            activity_kinds_without_continuous_coverage: ["dividend"] } } }
      : { scope, status: "UNAVAILABLE", gap: "Corporate action requires reconciliation.",
        evidence: { corporate_action_dates: ["2026-08-19"], source: "moomoo",
          source_reports: ["RequestRehab"], fetched_at: scope.closed_at,
          ledger_warning_codes: ["CYCLE_UNRESOLVED_SECURITY_ACTIVITY"],
          first_unresolved_security_activity: {
            provider: scope.provider, account_ref: scope.account_ref, instrument_id: scope.instrument_id,
            provider_transaction_id: "synthetic-share-movement", kind: "corporate_action",
            occurred_at: "2026-08-19T14:00:00Z", source_type: "RECEIVE_AND_DELIVER",
            quantity: "36", cash_amount: "0", currency: "USD",
          },
          reported_splits: [{ effective_date: "2026-08-19", shares_before: 1, shares_after: 10 }],
          reported_cash_dividends: [{ ex_date: "2026-08-19", per_share: "0.35" }] } } });
  });
  await page.goto("/decision-workbench#cycles");
  await page.getByRole("list", { name: "Trade Cycles" }).getByRole("listitem").filter({ hasText: "08/19" }).first().click();
  await page.locator("summary").filter({ hasText: "Adverse and Favorable Excursions" }).click();
  expect(calls).toBe(0);
  const read = page.getByRole("button", { name: "Read Price Path" });
  await read.click();
  await expect(page.getByText("2 to 7 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("101 USD", { exact: true })).toBeVisible();
  await expect(page.getByText(/cycle_excursions_v2/)).toBeVisible();
  await expect(page.getByText(/TIME_SERIES_DAILY · SPLITS · DIVIDENDS/)).toBeVisible();
  await expect(page.getByText(/synthetic-coverage-a, synthetic-coverage-b/)).toBeVisible();
  await read.click();
  await expect(page.getByText(/Moomoo OpenD as-traded OHLC/)).toBeVisible();
  await expect(page.getByText(/Verified minute sessions · 2026-08-18/)).toBeVisible();
  await expect(page.getByText(/cycle_excursions_v3/)).toBeVisible();
  await page.getByText("Daily Fallback on Fill Dates", { exact: true }).click();
  await expect(page.getByText("2026-08-19 · A fill price fell outside its matching minute range")).toBeVisible();
  await read.click();
  await expect(page.getByText("Result Including Verified Dividend", { exact: true })).toBeVisible();
  await expect(page.getByText("99.40 USD", { exact: true })).toBeVisible();
  await expect(page.getByText(/2026-08-25.*synthetic-dividend-credit/)).toBeVisible();
  await expect(page.getByText(/Alpha Vantage DIVIDENDS.*synthetic-payout-coverage/)).toBeVisible();
  await read.click();
  await expect(page.getByText("Result Including Verified Dividends", { exact: true })).toBeVisible();
  await expect(page.getByText("100.80 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("1 · Entitlement uses shares held before the ex-date", { exact: true })).toBeVisible();
  await expect(page.getByText(/2026-08-20.*synthetic-first-credit/)).toBeVisible();
  await expect(page.getByText(/2026-08-25.*synthetic-dividend-credit/)).toBeVisible();
  await read.click();
  await expect(page.getByText("Trading Result Before Fees at Exit", { exact: true })).toBeVisible();
  await expect(page.getByText("105 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("Net Result at Exit", { exact: true })).toHaveCount(0);
  await read.click();
  await expect(page.getByText("First Uncovered Activity Interval", { exact: true })).toBeVisible();
  await expect(page.getByText("2026-08-18T14:30:00Z → 2026-08-19T14:30:00Z", { exact: true })).toBeVisible();
  await expect(page.getByText("Saved receipts do not cover all required activity types.")).toBeVisible();
  await expect(page.getByText("Activity Types Without Continuous Coverage", { exact: true })).toBeVisible();
  await expect(page.getByText("Dividends", { exact: true })).toBeVisible();
  await page.getByText("Saved Receipt Warnings", { exact: true }).click();
  await expect(page.getByText("DIVIDEND_ACTIVITY_UNAVAILABLE", { exact: true })).toBeVisible();
  await expect(page.getByText("101 USD", { exact: true })).toHaveCount(0);
  await read.click();
  await expect(page.getByText("Corporate action requires reconciliation.")).toBeVisible();
  await expect(page.getByText("Corporate Action Dates", { exact: true })).toBeVisible();
  await expect(page.getByText("2026-08-19", { exact: true })).toBeVisible();
  await expect(page.getByText(/Moomoo OpenD · RequestRehab/)).toBeVisible();
  await expect(page.getByText("2026-08-19 · 1 → 10 shares", { exact: true })).toBeVisible();
  await expect(page.getByText("2026-08-19 · 0.35 per share", { exact: true })).toBeVisible();
  await expect(page.getByText("synthetic-share-movement", { exact: true })).toBeVisible();
  await expect(page.getByText("101 USD", { exact: true })).toHaveCount(0);
  await read.click();
  await expect(page.getByText("The selected Cycle and price path could not be verified.")).toBeVisible();
  await expect(page.getByText("999 USD", { exact: true })).toHaveCount(0);
  await read.click();
  await expect(page.getByText("101 USD", { exact: true })).toBeVisible();
  await read.click();
  await expect(page.getByText("The selected Cycle and price path could not be verified.")).toBeVisible();
  await expect(page.getByText("Showing the last verified price path.")).toBeVisible();
  await expect(page.getByText("98 USD", { exact: true })).toBeVisible();
  await expect(page.getByText("999 USD", { exact: true })).toHaveCount(0);
  for (let attempt = 0; attempt < 2; attempt++) {
    await read.click();
    await expect(page.getByText("The selected Cycle and price path could not be verified.")).toBeVisible();
    await expect(page.getByText("Showing the last verified price path.")).toBeVisible();
    await expect(page.getByText("98 USD", { exact: true })).toBeVisible();
    await expect(page.getByText(/synthetic-dividend-credit/)).toHaveCount(0);
  }
  await read.click();
  await expect(page.getByText("106.4 USD", { exact: true })).toBeVisible();
});

test("a reviewed Playbook Decision keeps its exact version through an interrupted save", async ({ page }) => {
  const otherWrites = await mockApi(page);
  const otherSubject = "case_other_aapl_context";
  const executionScopes: (string | null)[] = [];
  await page.route("**/api/console/api/decision-workbench?*", route => {
    const query = new URL(route.request().url()).searchParams;
    const payload = workbench();
    if (query.get("scope") === "execution") executionScopes.push(query.get("subject_id"));
    return route.fulfill({ json: {
      ...payload, scope: query.get("scope"), selected_subject_id: query.get("subject_id") || SUBJECT,
      subjects: [...payload.subjects, { ...payload.subjects[0], subject: {
        ...payload.subjects[0].subject, subject_id: otherSubject, title: "Another AAPL Decision scope",
      } }],
    } });
  });
  const version = syntheticPlaybookVersion();
  const writes: Record<string, unknown>[] = [];
  const processReads: unknown[] = [];
  const original = () => (writes[0].arguments as { request: Record<string, unknown> }).request;
  const cutoff = "2026-11-11T00:00:00Z";
  const superseded = { ...version, version_id: "journal_superseded", title: "Superseded method" };
  const successor = { ...version, version_id: "journal_successor", instrument_ids: ["equity:US:MSFT"],
    supersedes_version_id: superseded.version_id };
  let pageReads = 0;
  let refreshReads = 0;
  let refreshed = false;
  const revised = { ...version, version_id: "journal_revised_method", title: "Revised method",
    supersedes_version_id: version.version_id };
  await page.route(/\/api\/console\/api\/playbook\/versions(?:\?|$)/, route => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset") ?? 0);
    if (!offset && refreshed) {
      expect(query.has("cutoff")).toBe(false);
      if (++refreshReads === 1) return route.fulfill({ status: 409 });
      return route.fulfill({ json: { data: {
        items: [revised, version], as_of: "2026-11-12T00:00:00Z",
        offset: 0, has_more: false, unavailable_count: 0,
      } } });
    }
    if (offset) {
      expect(offset).toBe(100);
      expect(query.get("cutoff")).toBe(cutoff);
      if (++pageReads === 1) return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: { data: {
      items: offset ? [version, superseded] : [successor],
      as_of: cutoff, offset, has_more: offset === 0, unavailable_count: 0,
    } } });
  });
  await page.route("**/api/console/api/tools/invoke", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { detail: "Synthetic response lost" } });
  });
  await page.route("**/api/console/api/investment-process/receipts/read", route => {
    const request = original();
    expect(route.request().postDataJSON()).toEqual({ request_id: request.idempotency_key });
    return route.fulfill({ json: { request_id: request.idempotency_key, status: "RECORDED", receipt: {
      ...request, rationale: undefined, case_id: undefined, subject_id: request.case_id, decision_id: DECISION,
    } } });
  });
  await page.route("**/api/console/api/investment-process/read", route => {
    const { anchor } = route.request().postDataJSON();
    processReads.push(anchor);
    const request = original();
    return route.fulfill({ json: { data: {
      anchor, note: null, decisions: [{ ...request, subject_id: SUBJECT, decision_id: DECISION, recorded_at: request.decided_at }],
      activities: [], reviews: [], warnings: [], coverage: { decisions: "COMPLETE" }, generated_at: request.decided_at,
    } } });
  });
  await page.route(`**/api/console/api/research/${SUBJECT}/decisions/${DECISION}/replay`, route => {
    const request = original();
    return route.fulfill({ json: { data: {
      subject_id: SUBJECT, decision_id: DECISION, title: request.title, rationale: request.rationale,
      cutoff: request.decided_at, recorded_at: request.decided_at, generated_at: request.decided_at,
      trade_plan_id: PLAN, trade_plan_version: 1, coverage: { trade_plan: "COMPLETE" },
      trade_plan: syntheticHistoricalPlan(SUBJECT, { plan_id: PLAN, version: 1, instrument_id: "equity:US:AAPL" }),
    } } });
  });
  await page.goto(`/decision-workbench?subject_id=${SUBJECT}`);
  await page.getByRole("button", { name: "Record Decision", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Action", exact: true }).selectOption("add_intent");
  await dialog.locator("summary").filter({ hasText: "Use a Playbook Version" }).click();
  await dialog.getByRole("button", { name: "Load More Playbook Versions" }).click();
  await dialog.getByRole("button", { name: "Retry Playbook Read" }).click();
  const picker = dialog.getByRole("combobox", { name: "Playbook Version", exact: true });
  await picker.selectOption(version.version_id);
  await expect(picker.getByRole("option", { name: /Superseded method/ })).toHaveCount(0);
  const add = dialog.getByRole("button", { name: "Add Playbook Review to Decision Draft", exact: true });
  await expect(add).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Read the original release.", exact: true }).selectOption("CHECKED");
  await dialog.getByRole("combobox", { name: "State the invalidation condition.", exact: true }).selectOption("REVISE");
  const reason = dialog.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("Keep my own rationale.");
  await add.click();
  await reason.fill(await reason.inputValue() + "\n\nKeep my later note.");
  await dialog.getByRole("button", { name: "Remove Playbook from Decision Draft" }).click();
  await expect(reason).toHaveValue("Keep my own rationale.\n\nKeep my later note.");
  await expect(picker).toBeEnabled();
  await add.click();
  refreshed = true;
  await dialog.getByRole("button", { name: "Refresh Playbook Versions" }).click();
  await expect(picker.getByRole("option", { name: /Revised method/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Retry Playbook Read" }).click();
  await expect(picker.getByRole("option", { name: /Revised method/ })).toHaveCount(1);
  await expect(dialog.getByText(`Selected method ${version.title} · ${version.version_id}`, { exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(dialog.getByRole("textbox", { name: "Reason", exact: true })).toHaveValue(/Needs a method revision/);
  await dialog.getByRole("button", { name: "Save Decision", exact: true }).click();
  await expect(dialog.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ arguments: { request: {
    strategy_code: version.snapshot.method_code, strategy_version: version.version_id,
    rationale: expect.stringContaining(version.version_id),
  } } });
  page.on("dialog", dialog => dialog.accept());
  await page.evaluate(subject => history.replaceState(null, "", `?subject_id=${subject}#overview`), otherSubject);
  await page.reload();
  const recovered = page.getByRole("region", { name: "Recovered decision request" });
  await expect(recovered.getByRole("status")).toContainText(DECISION);
  await expect(page.getByRole("heading", { name: "Another AAPL Decision scope", exact: true })).toBeVisible();
  expect(processReads).toEqual([]);
  await recovered.getByRole("button", { name: "View Investment Process" }).click();
  await expect.poll(() => processReads).toEqual([{ kind: "decision", subject_id: SUBJECT, decision_id: DECISION }]);
  await recovered.locator("summary").filter({ hasText: "Historical Trade Plan" }).click();
  await expect(recovered.getByRole("region", { name: "Historical Trade Plan" })).toContainText("Original Plan notes retained with this Decision.");
  await recovered.getByRole("link", { name: "Review Related Fills" }).click();
  const panel = page.locator("#journal-panel-execution");
  await panel.getByRole("button", { name: "Review This Fill", exact: true }).click();
  const editor = panel.getByRole("region", { name: "Review Selected Fill" });
  await expect(editor.getByLabel("Original Decision")).toHaveValue(DECISION);
  await expect(editor.getByRole("button", { name: "Confirm Execution Review" })).toBeEnabled();
  expect(executionScopes).toEqual([SUBJECT]);
  expect(otherWrites).toHaveLength(0);
  expect(writes).toHaveLength(1);
});
