import { expect, test, type Page } from "@playwright/test";

const A = "case_019ff000-0000-7000-8000-000000000001";
const B = "case_019ff000-0000-7000-8000-000000000002";
const AT = "2026-09-14T10:00:00Z";
const source = { instrument_id: "equity:US:TEST", source: "sec_edgar", eps_diluted: "2.25", currency: "USD", unit: "USD/share", share_basis: "reported diluted EPS", period_start: "2025-01-01", period_end: "2025-12-31", filed_at: "2026-02-01T10:00:00Z", accession: "synthetic-sec-accession", filing_form: "10-K", as_of: AT, shares_outstanding: null, shares_period_end: null, warning_codes: ["SYNTHETIC_AS_REPORTED"] };
const assumptions = { normalization_factor: "1", normalization_step: "0.1", pe_multiple: "20", pe_step: "2", business_model: "operating_company", rationale: "Synthetic normalized earnings assumption" };
const snapshot = { method: "normalized_diluted_eps_pe_v1", normalized_eps: "2.25", per_share_value: "45", sensitivity: ["0.9", "1", "1.1"].flatMap((normalization_factor) => ["18", "20", "22"].map((pe_multiple) => ({ normalization_factor, pe_multiple, per_share_value: "45" }))), value_basis: "AS_REPORTED_DILUTED_EPS", enterprise_value: null, aggregate_equity_value: null, source, assumptions, warnings: ["USER_ASSUMPTIONS_NOT_CONFIRMED_JUDGMENT"] };
const oldVersion = { version_id: "journal_synthetic_prior", created_at: AT, supersedes_version_id: null as string | null, snapshot };

function calibration(subjectId: string) {
  return { subject_id: subjectId, as_of: AT,
    baseline: subjectId === B ? null : { decision_id: "decision_synthetic_wait", decision_type: "no_action", title: "Wait for evidence", recorded_at: AT, thesis_revision_ids: ["rev_synthetic_exact"], trade_plan_id: null, trade_plan_version: null, review_due_at: "2099-01-01T00:00:00Z" },
    review_status: subjectId === B ? "NO_BASELINE" : "NOT_DUE",
    dimensions: [["FACTUAL_OUTCOME", "事实预测与结果"], ["PLAN_CONDITIONS", "计划条件观察"], ["ADHERENCE", "执行纪律"], ["ATTRIBUTABLE_TRADE_OUTCOME", "可归因交易结果"]].map(([code, title]) => ({ code, title, status: "UNKNOWN", summary: "未知不等于失败；未交易不是错误。", cards: [], observations: [], limitation_codes: [code === "ATTRIBUTABLE_TRADE_OUTCOME" ? "ATTRIBUTION_NOT_AVAILABLE" : "NO_ELIGIBLE_EVIDENCE"] })),
    coverage: { SCORECARD: "COMPLETE", AGENDA: "COMPLETE", RETRO: "COMPLETE" }, warning_codes: subjectId === B ? ["NO_REVIEWED_BASELINE"] : ["NO_MATCHING_SCORECARD", "REVIEW_NOT_DUE"], execution_effect: false };
}

async function mock(page: Page, delayedSource = false) {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const versions = [oldVersion];
  let release: (() => void) | undefined;
  const blocked = delayedSource ? new Promise<void>((resolve) => { release = resolve; }) : null;
  await page.route("**/api/console/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    const json = (data: unknown) => route.fulfill({ json: data });
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      posts.push({ path, body });
      if (path === `/api/research/${A}/valuation/source`) {
        if (blocked) await blocked;
        if (body.purpose === "bank_book" || body.purpose === "insurance_book") return json({ data: { source_token: body.purpose === "bank_book" ? "source_bank" : "source_insurer",
          source: { ...source, book_source: { parent_stockholders_equity: "1000", preferred_stock_carrying_amount: "100", common_shares_outstanding: "100",
            ...(body.purpose === "insurance_book" ? { accumulated_other_comprehensive_income: "-25" } : {}) } },
          expires_at: "2099-01-01T00:00:00Z" } });
        if (body.purpose === "reit_ffo") return json({ data: { source_token: "source_ffo",
          source: { ...source, ffo_source: { ffo_per_diluted_common_share: "4.25",
            diluted_ffo_reported: "425000", diluted_common_shares_reported: "100000000",
            ffo_reported_multiplier: "1000", shares_reported_multiplier: "1", dilution_basis: "if_converted_preferred_shares",
            document_url: "https://www.sec.gov/Archives/edgar/data/123/000000012326000010/issuer.htm" } },
          expires_at: "2099-01-01T00:00:00Z" } });
        const selected = body.filings_through ? { ...source, ...body, accession: "synthetic-historical-filing" } : source;
        return json({ data: { source_token: "source_synthetic", source: selected, expires_at: "2099-01-01T00:00:00Z" } });
      }
      if (path === `/api/research/${A}/valuation/compare-filings`) {
        const report = (cutoff: unknown, eps: string, shares: string, accession: string) => ({
          filings_through: cutoff, source: { ...source, period_end: body.period_end, filings_through: cutoff,
            eps_diluted: eps, shares_outstanding: shares, accession, net_income: "29760000000" },
        });
        return json({ data: { instrument_id: source.instrument_id, period_end: body.period_end, share_basis: "DOCUMENTED_SPLIT",
          split_evidence: { new_shares: 10, old_shares: 1, first_possible_date: "2024-06-01", last_possible_date: "2024-06-30",
            original_xbrl_url: "https://www.sec.gov/Archives/edgar/data/123/000000012324000010/issuer_htm.xml",
            restated_xbrl_url: "https://www.sec.gov/Archives/edgar/data/123/000000012325000010/issuer_htm.xml",
            trading_basis: { last_pre_split_session: "2024-06-07", first_post_split_session: "2024-06-10",
              pre_split_close_as_traded: "125", pre_split_close_on_new_basis: "12.5", post_split_close_as_traded: "13",
              source: "moomoo", source_reports: ["RequestHistoryKL", "RequestRehab"], retrieved_at: AT } },
          earlier: report(body.earlier_through, "11.93", "2464000000", "early-synthetic-filing"),
          later: report(body.later_through, "1.19", "24643000000", "later-synthetic-filing") } });
      }
      if (path === `/api/research/${A}/valuation/compare-prices`) {
        const disagrees = body.start_session === "2020-01-02";
        return json({ data: {
          ...body, instrument_id: source.instrument_id, currency: "USD",
          status: disagrees ? "SOURCE_DISAGREEMENT" : "COMPARABLE",
          original_close: "751.19", comparison_close: "121.79",
          close_on_end_share_basis: disagrees ? null : "18.77975",
          cumulative_new_shares: disagrees ? null : "40", cumulative_old_shares: disagrees ? null : "1",
          events: [{ session: "2021-07-20", shares_before: 1, shares_after: 4, independent_factor: "4", verified: true },
            { session: "2024-06-10", shares_before: 1, shares_after: 10, independent_factor: disagrees ? null : "10", verified: !disagrees }],
          price_source: "moomoo", price_reports: ["RequestHistoryKL", "RequestRehab"],
          price_retrieved_at: AT, independent_retrieved_at: AT,
        } });
      }
      if (path.endsWith("/valuation/calculate")) {
        const method = (body.assumptions as { method?: string })?.method;
        if (method === "reit_reported_diluted_ffo_multiple_v1") return json({ data: { ...snapshot, method,
          reported_ffo_per_share: "4.2500", per_share_value: "51.0000",
          assumptions: body.assumptions, sensitivity: [{ pffo_multiple: "12", per_share_value: "51.0000" }] } });
        const excludesAoci = method === "insurance_common_book_excluding_aoci_price_to_book_v1";
        const book = method === "bank_common_book_price_to_book_v1" || method === "insurance_common_book_price_to_book_v1" || excludesAoci;
        return json({ data: { ...snapshot, assumptions: body.assumptions, ...(book ? {
          method, common_book_per_share: excludesAoci ? "9.2500" : "9.0000",
          per_share_value: excludesAoci ? "13.8750" : "13.5000",
          sensitivity: [{ pb_multiple: "1.5", per_share_value: excludesAoci ? "13.8750" : "13.5000" }],
        } : {}) } });
      }
      if (path.endsWith("/valuation/versions")) {
        const saved = { ...oldVersion, version_id: "journal_synthetic_saved", supersedes_version_id: body.supersedes_version_id as string | null };
        versions.unshift(saved); return json({ data: saved });
      }
      return route.fulfill({ status: 403, json: { detail: "Unexpected synthetic write" } });
    }
    reads.push(path);
    if (path === "/api/session") return json({ token: "synthetic-session-token-0000000000000" });
    if (path === "/api/agent/status") return json({ enabled: false, configured: false, available: false, state: "DISABLED", diagnostics: [], providers: [], models: [], components: {} });
    if (path === "/api/research") return json({ subjects: [A, B].map((id) => ({ subject: { subject_id: id, title: id === A ? "First Synthetic Subject" : "Second Synthetic Subject", subject_type: "company", summary: "Synthetic scope", status: "active", primary_instrument_id: "equity:US:TEST", topic_tags: [], linked_subject_ids: [], created_at: AT, updated_at: AT }, state: { ok: true, data: { theses: [], latest_revisions: [], assumptions: [], invalidations: [], open_questions: [], watchlist_items: [], pending_candidates: [], trade_plan_versions: [] } } })) });
    if (path.endsWith("/valuation")) return json({ data: { items: path.includes(A) ? versions : [], version_identity: "immutable journal_id; revisions may branch" } });
    if (path.endsWith("/calibration")) return json({ data: calibration(path.includes(A) ? A : B) });
    if (path.endsWith("/changes")) return json({ data: { subject_id: path.includes(A) ? A : B, as_of: AT, baseline: null, coverage: {}, warning_codes: ["NO_REVIEWED_BASELINE"], total: 0, offset: 0, limit: 25, has_more: false, items: [] } });
    if (path.startsWith("/api/monitors")) return json({ dashboard: { ok: true, data: { items: [] } } });
    return json({});
  });
  return { posts, reads, release: () => release?.() };
}

async function openValuation(page: Page) {
  await page.goto(`/research#subject-${A}`);
  await page.getByRole("tab", { name: "Valuation", exact: true }).click();
  return page.locator("#research-panel-valuation");
}

async function fillAssumptions(page: Page) {
  const panel = page.locator("#research-panel-valuation");
  await panel.getByLabel("Business Model").selectOption("operating_company");
  for (const [label, value] of [["EPS Normalization Factor", "1"], ["Normalization Sensitivity Step", "0.1"], ["P/E Multiple", "20"], ["P/E Sensitivity Step", "2"], ["Assumption Rationale", assumptions.rationale]]) await panel.getByLabel(label).fill(value);
}

test("historical valuation explicitly requests the fiscal year and filing cutoff", async ({ page }) => {
  const api = await mock(page);
  const panel = await openValuation(page);
  await panel.getByText("Historical Filing", { exact: true }).click();
  const retrieve = panel.getByRole("button", { name: "Retrieve Historical Filing", exact: true });
  await panel.getByLabel("Fiscal Year End").fill("2024-01-28");
  await expect(retrieve).toBeDisabled();
  await panel.getByLabel(/^\*?\s*Filings Through/).fill("2025-02-26");
  await retrieve.click();
  await expect(panel.getByText("synthetic-historical-filing", { exact: true })).toBeVisible();
  await expect(panel.getByText("2025-02-26 (UTC)", { exact: true })).toBeVisible();
  expect(api.posts).toEqual([{ path: `/api/research/${A}/valuation/source`, body: { period_end: "2024-01-28", filings_through: "2025-02-26" } }]);
});

test("filing comparison preserves both reported share bases and the active valuation source", async ({ page }) => {
  const api = await mock(page);
  const panel = await openValuation(page);
  await panel.getByRole("button", { name: "Retrieve SEC Annual EPS", exact: true }).click();
  await expect(panel.getByText("synthetic-sec-accession", { exact: true }).first()).toBeVisible();
  await panel.getByText("Historical Filing", { exact: true }).click();
  await panel.getByLabel("Fiscal Year End").fill("2024-01-28");
  await panel.getByLabel(/^\*?\s*Filings Through/).fill("2025-02-26");
  await panel.getByText("Compare With Earlier Filing", { exact: true }).click();
  await panel.getByLabel("Earlier Filings Through (UTC)").fill("2024-02-21");
  await panel.getByRole("button", { name: "Compare Filing Cutoffs", exact: true }).click();
  const comparison = panel.getByRole("region", { name: "Historical Filing Comparison" });
  await expect(comparison).toContainText("10-for-1 split");
  await expect(comparison.getByRole("link", { name: "Earlier filing" })).toHaveAttribute("href", /issuer_htm\.xml$/);
  await comparison.getByText("Split-Day Price Basis", { exact: true }).click();
  await expect(comparison).toContainText("2024-06-10");
  await expect(comparison).toContainText("12.5 USD");
  await expect(comparison).toContainText("RequestRehab");
  for (const value of ["11.93", "1.19", "2464000000", "24643000000", "early-synthetic-filing", "later-synthetic-filing"]) {
    await expect(comparison.getByRole("cell", { name: value, exact: true })).toBeVisible();
  }
  await expect(panel.getByText("synthetic-sec-accession", { exact: true }).first()).toBeVisible();
  expect(api.posts).toEqual([
    { path: `/api/research/${A}/valuation/source`, body: {} },
    { path: `/api/research/${A}/valuation/compare-filings`,
      body: { period_end: "2024-01-28", earlier_through: "2024-02-21", later_through: "2025-02-26" } },
  ]);
});

test("historical price comparison converts an agreed chain and withholds a disputed one", async ({ page }) => {
  const api = await mock(page);
  const panel = await openValuation(page);
  expect(api.posts).toHaveLength(0);
  await panel.getByText("Compare Historical Prices", { exact: true }).click();
  const earlier = panel.getByLabel("Earlier Trading Session");
  await earlier.fill("2021-07-19");
  await panel.getByLabel("Later Trading Session").fill("2024-06-10");
  const compare = panel.getByRole("button", { name: "Compare Prices", exact: true });
  await compare.click();
  const result = panel.getByRole("region", { name: "Historical Price Comparison" });
  await expect(result).toContainText("40-for-1");
  await expect(result).toContainText("18.77975 USD");
  await expect(result.getByRole("row", { name: /2024-06-10/ })).toContainText("Agrees");
  expect(api.posts[0].body).toEqual({ start_session: "2021-07-19", end_session: "2024-06-10" });
  await earlier.fill("2020-01-02");
  await expect(result).toHaveCount(0);
  await compare.click();
  await expect(result).toContainText("The split reports disagree");
  await expect(result).not.toContainText("18.77975");
});

test("valuation separates explicit source, string assumptions, compute, and reviewed save", async ({ page }) => {
  const api = await mock(page);
  await page.goto(`/research#subject-${A}`);
  await expect(page.getByRole("tab", { name: "Valuation", exact: true })).toBeVisible();
  expect(api.posts).toHaveLength(0);
  expect(api.reads.some((path) => path.endsWith("/valuation"))).toBe(false);
  await page.getByRole("tab", { name: "Valuation", exact: true }).click();
  const panel = page.locator("#research-panel-valuation");
  await expect(panel.getByText("No source loaded. Retrieval occurs only when requested.")).toBeVisible();
  expect(api.posts).toHaveLength(0);
  await expect(panel.getByLabel("P/E Multiple")).toHaveValue("");
  await panel.getByRole("button", { name: "Retrieve SEC Annual EPS", exact: true }).click();
  await expect(panel.getByText("synthetic-sec-accession", { exact: true }).first()).toBeVisible();
  await expect(panel.getByText("reported diluted EPS", { exact: false }).first()).toBeVisible();
  await fillAssumptions(page);
  await panel.getByRole("button", { name: "Calculate Scenarios", exact: true }).click();
  const computed = panel.locator("summary").filter({ hasText: "Computed Scenarios" }).locator("xpath=..");
  await expect(computed.locator("tbody tr")).toHaveCount(9);
  expect(api.posts.find((request) => request.path.endsWith("/calculate"))?.body.assumptions).toEqual(assumptions);
  await expect(panel.getByRole("button", { name: "Save Valuation Version", exact: true })).toBeDisabled();
  await panel.getByLabel("Save Authorization Note").fill("Save these synthetic assumptions only");
  await expect(panel.getByRole("button", { name: "Save Valuation Version", exact: true })).toBeDisabled();
  await panel.getByRole("checkbox", { name: /I reviewed these source facts/ }).check();
  await panel.getByRole("button", { name: "Save Valuation Version", exact: true }).click();
  await expect(panel.getByText(/Saved an immutable valuation version/)).toBeVisible();
  const saved = api.posts.find((request) => request.path.endsWith("/versions"));
  expect(saved?.body.confirmed).toBe(true);
  expect(saved?.body.supersedes_version_id).toBeNull();
  expect(saved?.body.idempotency_key).toEqual(expect.any(String));
  expect(api.posts.map((request) => request.path.split("/").at(-1))).toEqual(["source", "calculate", "versions"]);
});

test("saved assumption restore pins exact prior version and switching subjects clears it", async ({ page }) => {
  const api = await mock(page); const panel = await openValuation(page);
  const previous = panel.locator("summary").filter({ hasText: oldVersion.version_id }).locator("xpath=..");
  await previous.locator("summary").first().click();
  await previous.getByRole("button", { name: "Restore Assumptions From This Version" }).click();
  await expect(panel.getByLabel("P/E Multiple")).toHaveValue("20");
  await expect(panel.getByText(`New version will supersede exactly ${oldVersion.version_id}.`)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Calculate Scenarios", exact: true })).toBeDisabled();
  expect(api.posts).toHaveLength(0);
  await panel.getByRole("button", { name: "Retrieve SEC Annual EPS", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Calculate Scenarios", exact: true })).toBeEnabled();
  await panel.getByRole("button", { name: "Calculate Scenarios", exact: true }).click();
  await panel.getByLabel("Save Authorization Note").fill("Append to exact restored version");
  await panel.getByRole("checkbox", { name: /I reviewed these source facts/ }).check();
  await panel.getByRole("button", { name: "Save Valuation Version", exact: true }).click();
  await expect.poll(() => api.posts.find((request) => request.path.endsWith("/versions"))?.body.supersedes_version_id).toBe(oldVersion.version_id);
  await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
  await page.getByRole("tab", { name: "Valuation", exact: true }).click();
  await expect(panel.getByLabel("P/E Multiple")).toHaveValue("");
  await expect(panel.getByText("No source loaded. Retrieval occurs only when requested.")).toBeVisible();
  await expect(panel.getByText(oldVersion.version_id, { exact: true })).toHaveCount(0);
});

test("a newer valuation method remains readable as an exact archived result", async ({ page }) => {
  const api = await mock(page);
  const future = {
    ...oldVersion, version_id: "journal_synthetic_future", supersedes_version_id: oldVersion.version_id,
    snapshot: { ...snapshot, method: "synthetic_future_valuation_v2", per_share_value: "123.456789012345",
      assumptions: { future_growth_basis: "synthetic" }, sensitivity: [{ future_input: "42", per_share_value: "123.456789012345" }] },
  };
  await page.route(`**/api/console/api/research/${A}/valuation`, route => route.fulfill({
    json: { data: { items: [future, oldVersion] } },
  }));
  const panel = await openValuation(page);
  const summary = panel.locator("summary").filter({ hasText: future.version_id });
  await summary.click();
  const archive = summary.locator("xpath=..");
  await expect(archive.getByText("123.456789012345 USD", { exact: true })).toBeVisible();
  await expect(archive.getByRole("button", { name: "Restore Assumptions From This Version" })).toHaveCount(0);
  await archive.getByText("Saved Source, Assumptions & Sensitivity", { exact: true }).click();
  await expect(archive.locator("pre")).toContainText('"future_input": "42"');
  expect(api.posts).toEqual([]);
});

test("late source response cannot populate another subject", async ({ page }) => {
  const api = await mock(page, true); const panel = await openValuation(page);
  await panel.getByRole("button", { name: "Retrieve SEC Annual EPS", exact: true }).click();
  await expect.poll(() => api.posts.length).toBe(1);
  await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
  await page.getByRole("tab", { name: "Valuation", exact: true }).click();
  api.release();
  await expect(panel.getByText("No source loaded. Retrieval occurs only when requested.")).toBeVisible();
  await expect(panel.getByText("synthetic-sec-accession", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Calculate Scenarios", exact: true })).toBeDisabled();
});

test("calibration keeps not-due NO_ACTION and missing baseline separate from failure verdicts", async ({ page }) => {
  const api = await mock(page); await page.goto(`/research#subject-${A}`);
  await page.getByRole("tab", { name: "Calibration", exact: true }).click();
  const panel = page.locator("#research-panel-calibration");
  await expect(panel.getByText("NOT_DUE", { exact: true })).toBeVisible();
  await expect(panel.getByText("Wait for evidence · no_action", { exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Open Scorecards" })).toHaveAttribute("href", `/scorecards?subject_id=${A}`);
  for (const title of ["事实预测与结果", "计划条件观察", "执行纪律", "可归因交易结果"]) await panel.locator("summary").filter({ hasText: title }).click();
  await expect(panel.getByText("UNKNOWN", { exact: true })).toHaveCount(4);
  await expect(panel.getByText("ATTRIBUTION_NOT_AVAILABLE", { exact: true })).toBeVisible();
  await expect(panel.getByText(/^(FAILED|PASS|WIN|LOSS)$/)).toHaveCount(0);
  await page.getByRole("option", { name: /Second Synthetic Subject/ }).click();
  await page.getByRole("tab", { name: "Calibration", exact: true }).click();
  await expect(panel.getByText(/No user-reviewed Decision yet/)).toBeVisible();
  await expect(panel.getByText("NOT_DUE", { exact: true })).toHaveCount(0);
  expect(api.posts).toHaveLength(0);
});


test("bank valuation uses a dedicated SEC source and explicit common-share confirmation", async ({ page }) => {
  const api = await mock(page);
  const panel = await openValuation(page);
  await panel.getByLabel("Valuation Method").selectOption("bank");
  await panel.getByRole("button", { name: "Retrieve SEC Common Book" }).click();
  await expect(panel.getByText("Preferred Stock Carrying Amount", { exact: true })).toBeVisible();
  await panel.getByLabel("Business Model").selectOption("bank");
  await panel.getByLabel("Price-to-Book Multiple").fill("1.5");
  await panel.getByLabel("Multiple Sensitivity Step").fill("0.5");
  await panel.getByLabel("Assumption Rationale").fill("Synthetic bank scenario");
  const calculate = panel.getByRole("button", { name: "Calculate Scenarios" });
  await expect(calculate).toBeDisabled();
  await panel.getByLabel("I confirm the common shares have the same economic rights.").check();
  await calculate.click();
  await expect(panel.getByText("9.0000 USD", { exact: true })).toBeVisible();
  expect(api.posts[0].body).toEqual({ purpose: "bank_book" });
  expect(api.posts[1].body).toMatchObject({ source_token: "source_bank", assumptions: { common_share_basis_confirmed: true, pb_multiple: "1.5" } });
  await panel.getByLabel("Valuation Method").selectOption("insurance");
  await expect(panel.getByText("Preferred Stock Carrying Amount", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Retrieve SEC Common Book" }).click();
  await expect(panel.getByText("Accumulated Other Comprehensive Income (Loss)", { exact: true })).toBeVisible();
  expect(api.posts[2].body).toEqual({ purpose: "insurance_book" });
  await panel.getByLabel("Valuation Method").selectOption("insurance_ex_aoci");
  await panel.getByLabel("Business Model").selectOption("insurance");
  await panel.getByLabel("Price-to-Book Multiple").fill("1.5");
  await panel.getByLabel("Multiple Sensitivity Step").fill("0.5");
  await panel.getByLabel("I confirm the common shares have the same economic rights.").check();
  await calculate.click();
  await expect(panel.getByText("Common Book per Share Excluding AOCI", { exact: true })).toBeVisible();
  await expect(panel.getByText("9.2500 USD", { exact: true })).toBeVisible();
  expect(api.posts[3].body).toMatchObject({ source_token: "source_insurer", assumptions: {
    method: "insurance_common_book_excluding_aoci_price_to_book_v1",
  } });
});

test("REIT valuation links the annual filing and computes from reported diluted FFO", async ({ page }) => {
  const api = await mock(page);
  const panel = await openValuation(page);
  await panel.getByLabel("Valuation Method").selectOption("reit");
  await panel.getByRole("button", { name: "Retrieve SEC Annual FFO" }).click();
  await expect(panel.getByRole("link", { name: "SEC Annual Report" })).toBeVisible();
  await expect(panel.getByText("425000 thousand USD", { exact: true })).toBeVisible();
  await expect(panel.getByText("100000000 shares", { exact: true })).toBeVisible();
  await expect(panel.getByText("Assumes conversion of the dilutive preferred shares", { exact: true })).toBeVisible();
  await panel.getByLabel("Business Model").selectOption("reit");
  await panel.getByLabel("Price-to-FFO Multiple").fill("12");
  await panel.getByLabel("Multiple Sensitivity Step").fill("1");
  await panel.getByLabel("Assumption Rationale").fill("Synthetic REIT scenario");
  await panel.getByRole("button", { name: "Calculate Scenarios" }).click();
  await expect(panel.getByText("51.0000 USD", { exact: true })).toBeVisible();
  expect(api.posts[0].body).toEqual({ purpose: "reit_ffo" });
  expect(api.posts[1].body).toMatchObject({ source_token: "source_ffo", assumptions: { pffo_multiple: "12" } });
});

test("REIT evidence shows the numerator bridge and combined share and unit denominator", async ({ page }) => {
  await mock(page);
  const document = "https://www.sec.gov/Archives/edgar/data/123/000000012326000010/issuer.htm";
  await page.route(`**/api/console/api/research/${A}/valuation/source`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ purpose: "reit_ffo" });
    return route.fulfill({ json: { data: {
      source_token: "source_units", expires_at: "2099-01-01T00:00:00Z",
      source: { ...source, ffo_source: {
        ffo_per_diluted_common_share: "5.00", diluted_ffo_reported: "500",
        diluted_common_shares_reported: "100", ffo_reported_multiplier: "1000",
        shares_reported_multiplier: "1000", dilution_basis: "assumed_share_settled_put",
        ffo_before_dilution_reported: "440", ffo_add_back_reported: "60",
        basic_shares_and_units_reported: "90", dilutive_shares_and_units_reported: "10",
        document_url: document,
      } },
    } } });
  });
  const panel = await openValuation(page);
  await panel.getByLabel("Valuation Method").selectOption("reit");
  await panel.getByRole("button", { name: "Retrieve SEC Annual FFO" }).click();
  await expect(panel.getByText("Reported Diluted FFO per Share and Unit")).toBeVisible();
  await expect(panel.getByText("440 before dilution + 60 Teraco minority FFO")).toBeVisible();
  await expect(panel.getByText("100 thousand shares and units")).toBeVisible();
  await expect(panel.getByText("90 basic + 10 dilutive")).toBeVisible();
  await expect(panel.getByRole("link", { name: "SEC Annual Report" })).toHaveAttribute("href", document);
});

test("REIT evidence links both the annual report and the checked earnings exhibit", async ({ page }) => {
  await mock(page);
  const root = "https://www.sec.gov/Archives/edgar/data/123";
  const exhibit = `${root}/000000012326000009/earnings.htm`;
  await page.route(`**/api/console/api/research/${A}/valuation/source`, route => route.fulfill({ json: {
    data: { source_token: "source_exhibit", expires_at: "2099-01-01T00:00:00Z", source: {
      ...source, ffo_source: { ffo_per_diluted_common_share: "5.50", diluted_ffo_reported: "550",
        diluted_common_shares_reported: "100", ffo_reported_multiplier: "1000",
        shares_reported_multiplier: "1000", document_url: `${root}/000000012326000010/issuer.htm`,
        ffo_exhibit_url: exhibit, ffo_exhibit_accession: "0000000123-26-000009",
        ffo_exhibit_accepted_at: "2026-02-01T10:00:00+00:00", operating_unit_ffo_reported: "7" },
    } },
  } }));
  const panel = await openValuation(page);
  await panel.getByLabel("Valuation Method").selectOption("reit");
  await panel.getByRole("button", { name: "Retrieve SEC Annual FFO" }).click();
  await expect(panel.getByRole("link", { name: "SEC Annual Report" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "SEC Earnings Exhibit" })).toHaveAttribute("href", exhibit);
  await expect(panel.getByText(/Accepted 2026-02-01T10:00:00/)).toBeVisible();
  await expect(panel.getByText(/7 thousand USD from exchangeable operating partnership units/)).toBeVisible();
});

test("discounted cash flow uses a matched filing and explicit equity assumptions", async ({ page }) => {
  await mock(page);
  const cash = { operating_cash_flow: "150", capital_expenditure: "50", capital_expenditure_concept: "us-gaap:PaymentsToAcquireProductiveAssets", accession: source.accession };
  const filed = { ...source, shares_outstanding: "100", shares_period_end: source.period_end };
  await page.route("**/valuation/source", route => route.fulfill({ json: { data: {
    source_token: "dcf_synthetic", source: filed, cash_source: cash, expires_at: "2099-01-01T00:00:00Z" } } }));
  await page.route("**/valuation/calculate", route => {
    const body = route.request().postDataJSON();
    expect(body.assumptions).toMatchObject({ method: "operating_cash_less_capex_per_share_dcf_v1", equity_cash_flow_assumptions_confirmed: true, growth_percent: "0" });
    expect(body).not.toHaveProperty("cash_source");
    return route.fulfill({ json: { data: { ...snapshot, method: body.assumptions.method, source: filed, cash_source: cash,
      assumptions: body.assumptions, starting_cash_per_share: "1", annual_cash_per_share: ["1","1","1","1","1"],
      per_share_value: "10.0000", sensitivity: [{ discount_percent: "10", terminal_percent: "0", per_share_value: "10.0000" }]
    } } });
  });
  await page.goto(`/research#subject-${A}`);
  await page.getByRole("tab", { name: "Valuation", exact: true }).click();
  const panel = page.locator("#research-panel-valuation");
  await panel.getByRole("button", { name: "Retrieve SEC Annual EPS" }).click();
  await panel.getByLabel("Valuation Method").selectOption("dcf");
  await panel.getByLabel("Business Model").selectOption("operating_company");
  await panel.getByLabel("Annual Growth (%)").fill("0");
  await panel.getByLabel("Cost of Equity (%)").fill("10");
  await panel.getByLabel("Terminal Growth (%)").fill("0");
  await panel.getByLabel("Assumption Rationale").fill("Synthetic stable cash flow");
  const calculate = panel.getByRole("button", { name: "Calculate Scenarios" });
  await expect(calculate).toBeDisabled();
  await panel.getByRole("checkbox", { name: /Equity Cash Flow Assumptions/ }).check();
  await calculate.click();
  await expect(panel.getByText("10.0000 USD", { exact: true })).toBeVisible();
  await expect(panel.getByText("Productive asset purchases (including reported intangibles)", { exact: true })).toHaveCount(2);
});


test("the insurance book source links the matched SEC preferred-share exhibit", async ({ page }) => {
  await mock(page);
  const accession = "0000000123-26-000010";
  const url = "https://www.sec.gov/Archives/edgar/data/123/000000012326000010/exhibit.htm";
  await page.route("**/api/console/api/research/*/valuation/source", route => route.fulfill({ json: { data: {
    source_token: "source_insurer", expires_at: "2099-01-01T00:00:00Z",
    source: { ...source, accession, book_source: {
      parent_stockholders_equity: "1000", preferred_stock_carrying_amount: "0",
      common_shares_outstanding: "100", accumulated_other_comprehensive_income: "-25",
      preferred_stock_concept: "SEC 10-K Exhibit 4.1 · No preferential shares",
      preferred_stock_evidence_url: url,
    } },
  } } }));
  const panel = await openValuation(page);
  await panel.getByLabel("Valuation Method").selectOption("insurance_ex_aoci");
  await panel.getByRole("button", { name: "Retrieve SEC Common Book" }).click();
  await expect(panel.getByRole("link", { name: /No preferential shares/ })).toHaveAttribute("href", url);
});
