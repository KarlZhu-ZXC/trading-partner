import { expect, test, type Page } from "@playwright/test";

const SUBJECT = "case_verification_synthetic";
const OTHER = "case_verification_other";
const REVISION = "external_note_revision_verification";
const INSTRUMENT = "equity:US:VERIFY";
const AT = "2026-10-01T08:00:00Z";
const envelope = (data: unknown) => ({ ok: true, data, warnings: [], errors: [] });
function note() {
  return {
    identity: { note_id: "note_verification", title: "Synthetic Verification Note", primary_instrument_id: INSTRUMENT },
    revision: { note_revision_id: REVISION, coverage: "FULL", version: 3, observed_at: AT, blocks: [
      { ordinal: 7, speaker_kind: "USER", speaker_label: "USER", body: "I bought after operating margins recovered, not because of the analyst target.", section_date: "2026-10-01" },
      { ordinal: 9, speaker_kind: "NAMED_PERSON", speaker_label: "Synthetic Analyst", body: "My target is speculative.", section_date: "2026-09-28" },
    ] },
    review: { status: "PENDING", review_id: "review_verification_synthetic", version: 1 },
    interpretation: { note_revision_id: REVISION, status: "SUCCEEDED", payload: {
      material_change_summary: "Check the source of the trade rationale.",
      viewpoints: [
        { speaker_kind: "USER", speaker_label: "USER", summary: "Bought on improving margins.", structure: "Operating recovery", holding_horizon: "LONG_TERM", source_block_ordinals: [7] },
        { speaker_kind: "NAMED_PERSON", speaker_label: "Synthetic Analyst", summary: "A speculative target.", holding_horizon: "SWING", source_block_ordinals: [9] },
      ], contradictions: ["Owner and analyst use different horizons."], missing_evidence: ["Next quarter remains unknown."], user_scenarios: [],
    } },
  };
}
function subject(id: string) { return { subject_id: id, title: id === SUBJECT ? "Operating Recovery" : "Tactical View", primary_instrument_id: INSTRUMENT, status: "ACTIVE" }; }
function research(id: string) {
  const thesis = { subject_id: id, thesis_id: `thesis_${id}`, latest_revision_id: `thesis_revision_${id}`, current_revision_no: 2, title: subject(id).title, role: "primary", status: "active" };
  return { subjects: [{ subject: { subject_id: id }, state: envelope({ subject: subject(id), theses: [thesis], latest_revisions: [{
    subject_id: id, thesis_id: thesis.thesis_id, revision_id: thesis.latest_revision_id, revision_no: 2,
    statement: id === SUBJECT ? "Wait for sustained margin improvement." : "Tactical momentum only.", rationale: "Synthetic rationale", invalidation_check_note: "Review if margins reverse.", confirmed_at: AT,
  }] }) }] };
}
async function mock(page: Page, multiple = false) {
  const writes: string[] = [], reads: string[] = [];
  let blockA = false, release: (() => void) | undefined, failPage = false, mismatch = false, mismatchedAccount = false;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/console/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/console", "");
    if (route.request().method() !== "GET") {
      writes.push(path); return route.fulfill({ status: 403, json: { detail: "Unexpected write" } });
    }
    reads.push(path + url.search);
    if (path === "/api/decision-workbench") return route.fulfill({ json: {
      scope: "notes", selected_subject_id: SUBJECT, subjects: [SUBJECT, ...(multiple ? [OTHER] : [])].map(id => ({ subject: subject(id) })), accounts: envelope({ accounts: [] }), partial_failures: [],
    } });
    if (path === "/api/observations") return route.fulfill({ json: { data: { external_notes: [note()], observation_sources: [] } } });
    if (path === `/api/observations/${REVISION}/revision`) return route.fulfill({ json: { data: note() } });
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [{ note_id: "note_verification", note_revision_id: REVISION, title: "Synthetic Verification Note", instrument_id: INSTRUMENT, version: 3, coverage: "FULL", change: "NEW_USER_NOTE", observed_at: AT }], has_more: false } } });
    if (path === "/api/research") {
      const id = url.searchParams.get("subject_id")!;
      expect(url.searchParams.get("scope")).toBe("subject");
      if (blockA && id === SUBJECT) await pending;
      return route.fulfill({ json: research(mismatch ? OTHER : id) });
    }
    if (path === `/api/note-desk/${REVISION}` && !url.searchParams.has("include_content")) {
      expect(url.searchParams.get("scope")).toBe("account_context");
      expect(url.searchParams.has("include_content")).toBe(false);
      const cursor = url.searchParams.get("context_cursor");
      if (cursor && failPage) return route.fulfill({ status: 422, json: { detail: "Synthetic changed context" } });
      return route.fulfill({ json: { data: { note_revision_id: mismatchedAccount ? "another_revision" : REVISION, instrument_id: INSTRUMENT, portfolio_context: {
        instrument_id: INSTRUMENT, status: "AVAILABLE", positions_status: "AVAILABLE", transactions_status: "AVAILABLE", history_coverage: "UNVERIFIED", cursor, next_cursor: cursor ? null : "synthetic-page-2",
        items: cursor ? [{ kind: "TRANSACTION", provider: "SCHWAB", account_ref: "Shared Reference", transaction: { instrument_id: INSTRUMENT, provider_transaction_id: "synthetic_fill", side: "BUY", quantity: "3", price: "101.50", fees: "0", currency: "USD", occurred_at: AT } }] : ["SCHWAB", "FUTU"].map((provider, index) => ({ kind: "POSITION", provider, account_ref: "Shared Reference", fetched_at: AT, position: { instrument_id: INSTRUMENT, quantity: String(index + 1), average_cost: "100", market_value: "200", currency: index ? "HKD" : "USD" } })),
        transaction_coverage: { receipts: [], warning_codes: [] }, warning_codes: ["TRANSACTION_WINDOW_COVERAGE_UNVERIFIED"],
      } } } });
    }
    if (path === "/api/agent/status") return route.fulfill({ json: { enabled: false, configured: false, available: false, providers: [], models: [], components: {} } });
    return route.fulfill({ json: {} });
  });
  return { reads, writes, delayFirstSubject: () => { blockA = true; }, release: () => release?.(), failPage: () => { failPage = true; }, mismatch: () => { mismatch = true; }, mismatchAccount: () => { mismatchedAccount = true; }, recover: () => { mismatch = false; failPage = false; mismatchedAccount = false; } };
}
async function open(page: Page) {
  await page.goto("/decision-workbench#notes");
  await expect(page.getByRole("heading", { name: "Synthetic Verification Note" })).toBeVisible();
}

test("a pinned revision has exactly one comparison through both the Notes handoff and a direct reload", async ({ page }) => {
  const api = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByRole("link", { name: "Review This Note in Journal", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`note_revision_id=${REVISION}#notes`));
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const trigger = page.locator("summary").filter({ hasText: "Check Interpretation, Thesis and Trades" });
    await expect(trigger).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Note Verification", exact: true })).toHaveCount(0);
    await trigger.focus();
    await trigger.press("Enter");
    const comparison = page.getByRole("region", { name: "Note Verification", exact: true });
    await expect(comparison).toHaveCount(1);
    await expect(comparison).toContainText("Wait for sustained margin improvement.");
    await trigger.click();
    await expect(comparison).toHaveCount(0);
  }
  expect(api.writes).toEqual([]);
});

test("one comparison keeps cited note, Thesis and paged broker facts together without writes", async ({ page }, testInfo) => {
  const api = await mock(page);
  await open(page);
  expect(api.reads.some(path => path.startsWith("/api/research?") || path.startsWith("/api/note-desk/"))).toBe(false);
  const started = performance.now();
  await page.getByText("Check Interpretation, Thesis and Trades", { exact: true }).click();
  const comparison = page.getByRole("region", { name: "Note Verification", exact: true });
  const owner = comparison.getByRole("article", { name: "Viewpoint 1" });
  await expect(owner).toContainText("Bought on improving margins.");
  await expect(owner).toContainText("I bought after operating margins recovered, not because of the analyst target.");
  await expect(owner).not.toContainText("My target is speculative.");
  await expect(comparison.getByRole("region", { name: "Current Thesis Comparison" })).toContainText("Wait for sustained margin improvement.");
  const accounts = comparison.getByRole("region", { name: "Saved Trades and Holdings" });
  await expect(accounts.getByRole("article")).toHaveCount(2);
  await expect(accounts.getByRole("article").nth(0)).toContainText("SCHWAB · Shared Reference");
  await expect(accounts.getByRole("article").nth(1)).toContainText("FUTU · Shared Reference");
  await expect(accounts.getByRole("article").nth(1)).toContainText("HKD");
  await accounts.getByRole("button", { name: "More Trades and Holdings" }).click();
  await expect(accounts).toContainText("101.50");
  await expect(accounts).not.toContainText("FUTU · Shared Reference");
  expect(api.writes).toEqual([]);
  await testInfo.attach("workflow-acceptance", { contentType: "application/json", body: JSON.stringify({
    schema_version: 1, journey: "note_interpretation_thesis_trades", fixture: "synthetic_mocked_api",
    boundary: "open_comparison_to_checked_next_account_page", elapsed_ms: performance.now() - started,
    page_switches: 0, research_reads: api.reads.filter(path => path.startsWith("/api/research?")).length,
    account_reads: api.reads.filter(path => path.startsWith("/api/note-desk/")).length, writes: api.writes.length,
    human_active_time_ms: null, semantic_acceptance: "HUMAN_REVIEW_REQUIRED",
  }) });
  await comparison.evaluate(element => { element.scrollIntoView({ block: "start" }); window.scrollBy(0, -90); });
  await testInfo.attach("verification-desktop", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Open navigation panel", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(comparison.getByRole("region", { name: "Current Thesis Comparison" })).toContainText("Wait for sustained margin improvement.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await comparison.evaluate(element => { element.scrollIntoView({ block: "start" }); window.scrollBy(0, -90); });
  await testInfo.attach("verification-narrow", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
});

test("explicit Subject selection ignores a late response from the previously selected Thesis", async ({ page }) => {
  const api = await mock(page, true); api.delayFirstSubject();
  try {
    await open(page);
    await page.getByText("Check Interpretation, Thesis and Trades", { exact: true }).click();
    expect(api.reads.some(path => path.startsWith("/api/research?"))).toBe(false);
    const selector = page.getByLabel("Research Subject for This Note", { exact: true });
    await selector.selectOption(SUBJECT);
    await expect.poll(() => api.reads.some(path => path.includes(`subject_id=${SUBJECT}`) && path.startsWith("/api/research?"))).toBe(true);
    await selector.selectOption(OTHER);
    const current = page.getByRole("region", { name: "Current Thesis Comparison" });
    await expect(current).toContainText("Tactical momentum only.");
    api.release();
    await expect(current).not.toContainText("Wait for sustained margin improvement.");
    expect(api.writes).toEqual([]);
  } finally { api.release(); }
});

test("a failed account page preserves verified facts and retries the same cursor", async ({ page }) => {
  const api = await mock(page); api.mismatch(); api.failPage();
  await open(page);
  await page.getByText("Check Interpretation, Thesis and Trades", { exact: true }).click();
  const comparison = page.getByRole("region", { name: "Note Verification", exact: true });
  await expect(comparison).toContainText("Current judgment could not be verified");
  await expect(comparison).not.toContainText("Tactical momentum only.");
  const accounts = comparison.getByRole("region", { name: "Saved Trades and Holdings" });
  await accounts.getByRole("button", { name: "More Trades and Holdings" }).click();
  await expect(accounts).toContainText("Showing the last verified account page.");
  await expect(accounts.getByRole("article")).toHaveCount(2);
  await expect(accounts).not.toContainText("101.50");
  await expect(comparison.getByRole("article", { name: "Viewpoint 1" })).toContainText("Bought on improving margins.");
  api.recover();
  await comparison.getByRole("button", { name: "Reload Current Thesis" }).click();
  await expect(comparison).toContainText("Wait for sustained margin improvement.");
  await accounts.getByRole("button", { name: "Retry Account Page" }).click();
  await expect(accounts).toContainText("101.50");
  expect(api.reads.filter(path => path.startsWith(`/api/note-desk/${REVISION}?`))
    .map(path => new URL(path, "http://localhost").searchParams.get("context_cursor")))
    .toEqual([null, "synthetic-page-2", "synthetic-page-2"]);
  expect(api.writes).toEqual([]);
});

test("account facts from a different note revision never enter the comparison", async ({ page }) => {
  const api = await mock(page); api.mismatchAccount();
  await open(page);
  await page.getByText("Check Interpretation, Thesis and Trades", { exact: true }).click();
  const accounts = page.getByRole("region", { name: "Saved Trades and Holdings" });
  await expect(accounts.getByRole("button", { name: "Retry Account Page" })).toBeVisible();
  await expect(accounts.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Current Thesis Comparison" })).toContainText("Wait for sustained margin improvement.");
  expect(api.writes).toEqual([]);
});

test("reads the selected fill cycle beside an unlinked note without recording a Decision", async ({ page }) => {
  const api = await mock(page);
  const fill = { kind: "trade", provider: "schwab", account_ref: "synthetic-ledger", provider_transaction_id: "fill-a", instrument_id: INSTRUMENT,
    side: "buy", quantity: "2", price: "100", fees: "1", currency: "USD", occurred_at: AT };
  const closing = "2026-10-04T08:00:00Z", observed = "2026-10-05T08:00:00Z";
  const sell = { ...fill, provider_transaction_id: "fill-b", side: "sell", price: "111", occurred_at: closing };
  const anchor = { kind: "activity", provider: fill.provider, account_ref: fill.account_ref, provider_transaction_id: fill.provider_transaction_id };
  const review = { anchor, transaction: fill, read_at: observed, execution_effect: false, cycle_id: "synthetic-cycle", cycle_status: "CLOSED",
    opened_at: AT, closed_at: closing, algorithm_version: "trade_cycle_v1", activity_ids: ["fill-a", "fill-b"], fills: [fill, sell],
    receipts: [{ receipt_id: "receipt-source", effective_start: AT, effective_end: closing, fetched_at: observed }],
    recorded_fees: "2", gross_realized_pnl: "22", net_realized_pnl: "20", maximum_deployed_capital: "200", cycle_return: "0.1", warning_codes: [] };
  let reads = 0;
  await page.route("**/api/console/api/session", route => route.fulfill({ json: { token: "c".repeat(40) } }));
  await page.route(`**/api/console/api/note-desk/${REVISION}*`, route => route.fulfill({ json: { data: {
    note_revision_id: REVISION, instrument_id: INSTRUMENT, version: 3, coverage: "FULL", portfolio_context: {
      status: "AVAILABLE", positions_status: "AVAILABLE", transactions_status: "AVAILABLE", cursor: null, items: [{ kind: "TRANSACTION", transaction: fill }],
    },
  } } }));
  await page.route("**/api/console/api/investment-process/fill-cycle/read", route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual(anchor);
    reads++;
    return route.fulfill({ json: { data: reads === 1 ? review : reads === 3 ? {
      ...review, warning_codes: ["CYCLE_RECEIPT_COVERAGE_MISSING"],
      coverage_gap: { start: AT, end: closing },
    } : {
      ...review, net_realized_pnl: null, cycle_return: null,
      warning_codes: ["CYCLE_SEPARATE_FEE_UNALLOCATED", "CYCLE_FEE_RECEIPT_COVERAGE_MISSING"],
      fee_coverage_gap: { start: AT, end: closing },
      coverage_diagnosis: { reason: "ACTIVITY_TYPES", receipt_warning_codes: ["TRANSACTION_FEES_UNAVAILABLE"],
        activity_kinds_without_continuous_coverage: ["fee"] },
    } } });
  });
  await open(page);
  await page.getByText("Check Interpretation, Thesis and Trades", { exact: true }).click();
  const facts = page.getByRole("region", { name: "Note Verification" }).getByRole("region", { name: "Saved Trades and Holdings" });
  await expect(facts.getByRole("button", { name: "查看成交复盘" })).toBeVisible();
  expect(reads).toBe(0);
  await facts.getByRole("button", { name: "查看成交复盘" }).click();
  const cycle = facts.getByRole("region", { name: "成交所属交易周期" });
  await expect(cycle).toContainText("20 USD");
  await expect(cycle).toContainText("10%");
  await cycle.getByText("核对周期成交与来源", { exact: true }).click();
  await expect(cycle.getByRole("row").filter({ hasText: "当前成交" })).toContainText("fill-a");
  await expect(cycle).toContainText("receipt-source");
  await cycle.getByText("带到投研对话", { exact: true }).click();
  const draft = await cycle.getByRole("textbox", { name: "Selected Review Materials" }).inputValue();
  expect(JSON.parse(draft.split("\n").find(line => line.startsWith("{"))!)).toEqual({
    provider: fill.provider, account_ref: fill.account_ref, provider_transaction_id: fill.provider_transaction_id,
  });
  expect(draft).not.toContain(INSTRUMENT);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => { document.documentElement.dataset.syntheticCopy = value; },
    } });
  });
  await cycle.getByRole("button", { name: "Copy for External Discussion" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-synthetic-copy", draft);
  await expect(cycle.getByRole("button", { name: "Prefill Copilot Draft" })).toBeVisible();
  await facts.getByRole("button", { name: "收起成交复盘" }).click();
  await expect(cycle).toHaveCount(0);
  await facts.getByRole("button", { name: "查看成交复盘" }).click();
  await expect(cycle).toContainText("22 USD");
  await expect(cycle).toContainText("200 USD");
  await expect(cycle).toContainText("存在无法归属到具体成交的独立费用。");
  await expect(cycle).toContainText("首段缺少费用覆盖回执的区间");
  await expect(cycle).toContainText(`${AT} → ${closing}`);
  await expect(cycle).toContainText("已有回执缺少所需的流水类别。");
  await expect(cycle.getByText("未连续覆盖的流水类别", { exact: true })).toBeVisible();
  await expect(cycle.getByText("费用", { exact: true }).first()).toBeVisible();
  await cycle.getByText("查看回执警告", { exact: true }).click();
  await expect(cycle.getByText("TRANSACTION_FEES_UNAVAILABLE", { exact: true })).toBeVisible();
  await expect(cycle).toContainText("无法计算");
  await expect(cycle.getByText("20 USD", { exact: true })).toHaveCount(0);
  await facts.getByRole("button", { name: "收起成交复盘" }).click();
  await facts.getByRole("button", { name: "查看成交复盘" }).click();
  await expect(cycle.getByRole("button", { name: "重新核对成交" })).toBeVisible();
  await expect(cycle.getByText("22 USD", { exact: true })).toHaveCount(0);
  await cycle.getByRole("button", { name: "重新核对成交" }).click();
  await expect(cycle).toContainText("首段缺少费用覆盖回执的区间");
  expect(reads).toBe(4);
  expect(api.writes).toEqual([]);
});
