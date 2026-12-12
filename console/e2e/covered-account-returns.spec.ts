import { expect, test } from "@playwright/test";

test("shows a supported subperiod beside unavailable full-period returns and traces its coverage locally", async ({ page }) => {
  const start = "2026-01-01T00:00:00Z", opening = "2026-09-01T12:00:00Z", closing = "2026-10-01T12:00:00Z";
  const scope = { account_ref: "synthetic-return-account", provider: "schwab", currency: "USD", algorithm_version: "performance_returns_v3" };
  const earlyOpen = "2026-08-01T12:00:00Z", earlyClose = "2026-08-29T12:00:00Z";
  const points = [
    { source_snapshot_id: "source-early", valuation_at: earlyOpen, equity_value: "980" },
    { source_snapshot_id: "source-before-transfer", valuation_at: earlyClose, equity_value: "999.6" },
    { source_snapshot_id: "source-open", valuation_at: opening, equity_value: "1000" },
    { source_snapshot_id: "source-close", valuation_at: closing, equity_value: "1050" },
  ].map(point => ({ ...point, account_ref: scope.account_ref, currency: scope.currency }));
  const coveredPoints = points.slice(2);
  const transfers = Array.from({ length: 21 }, (_, i) => ({
    provider_transaction_id: i === 0 ? "synthetic-deposit" : `synthetic-deposit-${i}`,
    occurred_at: `2026-09-${10 + i}T12:00:00Z`, cash_amount: i === 0 ? "50" : "0", currency: "USD",
  }));
  const measured = { ...scope, window_id: "b".repeat(64), period_start: opening, period_end: closing, opening_snapshot_id: "source-open", closing_snapshot_id: "source-close",
    valuation_count: coveredPoints.length, coverage_receipt_ids: ["synthetic-transfer-coverage"], external_flow_ids: transfers.map(row => row.provider_transaction_id),
    transfers: transfers.slice(0, 20),
    recorded_flow_difference_count: 1, recorded_flow_differences: [{ source_snapshot_id: "source-close", valuation_at: closing, recorded: "0", verified: "50" }],
    twr: null, xirr: null, maximum_drawdown: null, twr_status: "UNAVAILABLE", xirr_status: "NOT_COMPUTABLE", drawdown_status: "UNAVAILABLE",
    warning_codes: ["TWR_CASH_FLOW_BOUNDARY_MISSING", "EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED"],
    transfer_free_return: { window_id: "a".repeat(64), period_start: earlyOpen, period_end: earlyClose, opening_snapshot_id: "source-early",
      closing_snapshot_id: "source-before-transfer", valuation_count: 2, coverage_receipt_ids: ["synthetic-subperiod-coverage"], twr: "0.02" } };
  const windowRequest = { provider: scope.provider, account_ref: scope.account_ref, currency: scope.currency,
    window_id: measured.window_id, opening_snapshot_id: "source-open", closing_snapshot_id: "source-close" };
  const series = { ...scope, points, period_start: start, period_end: closing, twr: null, xirr: null, maximum_drawdown: null, covered_window: measured };
  const requests: string[] = [];
  const referenceReads: string[] = [];
  const combinedAccounts = ["first", "second"].map(name => ({
    snapshot_id: `snapshot_combined_${name}`, account_ref: `combined_${name}`, provider: "schwab",
    environment: "real", currency: "USD", account_as_of: closing,
  }));
  const cutoff = "2026-10-01";
  const latestAccounts = combinedAccounts.map(account => ({
    ...account, snapshot_id: `${account.snapshot_id}_latest`, account_as_of: "2026-11-01T12:00:00Z",
  }));
  const cutoffReads: (string | null)[] = [];
  let badPage = true;
  const cashOffsets: number[] = [];
  const combinedCashOffsets: number[] = [];
  let internalPageReads = 0;
  const scopes: (string | null)[] = [];
  await page.route("**/api/console/**", route => {
    const url = new URL(route.request().url()), path = url.pathname; requests.push(path);
    if (path.endsWith("/api/session")) return route.fulfill({ json: { token: "s".repeat(40) } });
    if (path.endsWith("/portfolio/budget/context")) {
      const through = url.searchParams.get("through");
      cutoffReads.push(through);
      return route.fulfill({ json: { data: {
        accounts: through === cutoff ? combinedAccounts : latestAccounts,
        execution_effect: false, ...(through ? { through } : {}),
      } } });
    }
    if (path.endsWith("/performance/combined-cash-evidence")) {
      const body = route.request().postDataJSON();
      if (body.internal_movements) {
        expect(body.offset).toBe(20);
        expect(body.evidence_id).toBe("a".repeat(64));
        internalPageReads++;
        return route.fulfill({ json: { data: { ...body, total: 21, items: [{
          account_snapshot_id: combinedAccounts[0].snapshot_id, provider_transaction_id: "internal-older",
          occurred_at: start, kind: "other", cash_amount: "15", currency: "USD",
          source_type: "JOURNAL", mapping_version: internalPageReads === 1
            ? "schwab_activity_v1" : "schwab_subaccount_transfer_v1",
        }] } } });
      }
      combinedCashOffsets.push(body.offset);
      expect(body.offset).toBe(20);
      expect(body.evidence_id).toBe("a".repeat(64));
      return route.fulfill({ json: { data: { ...body, total: 21, items: [{
        account_snapshot_id: combinedAccounts[combinedCashOffsets.length === 2 ? 1 : 0].snapshot_id,
        provider_transaction_id: "synthetic-blocker-0",
        occurred_at: start, kind: "transfer", cash_amount: "10", currency: "USD",
        interrupted_intervals: combinedCashOffsets.length === 1 ? [{ start: opening, end: closing }] : [],
      }] } } });
    }
    if (path.endsWith("/performance/combined-transfer-free")) {
      const body = route.request().postDataJSON();
      expect(body.accounts.map((row: { snapshot_id: string }) => row.snapshot_id)).toEqual(combinedAccounts.map(row => row.snapshot_id));
      const currency = body.reference_currency ?? "USD";
      const openingEquity = currency === "EUR" ? "150" : "300";
      const closingEquity = currency === "EUR" ? "140" : "315";
      const fx = [earlyOpen, earlyClose].map((at, index) => {
        const prior = index ? "2026-08-28" : "2026-07-31";
        const rate = { version: String(index + 1).repeat(64), document: `C/2026/${index + 1}`,
          source_url: `https://publications.europa.eu/resource/cellar/00000000-1111-1111-1111-00000000000${index + 1}.0006.02/DOC_1`,
          rate_date: prior, published_on: prior, observed_at: closing, units_per_eur: { EUR: "1", USD: index ? "2.25" : "2" } };
        const source = index ? "closing" : "opening";
        const native = ["90", index ? "225" : "210"];
        const converted = index ? ["40", "100"] : ["45", "105"];
        return { rate, valuation: { at, equity: index ? closingEquity : openingEquity,
          rate_version: currency === "EUR" ? rate.version : null, gaps: [],
          accounts: native.map((source_amount, i) => ({ source_id: `source-${source}-${i}`,
            source_currency: "USD", source_amount, reference_amount: currency === "EUR" ? converted[i] : source_amount,
            valuation_uses_fetch_time: i === 1,
            rate_version: currency === "EUR" ? rate.version : null, status: currency === "EUR" ? "REFERENCE_RATE" : "SAME_CURRENCY" })),
        } };
      });
      return route.fulfill({ json: { data: {
        accounts: body.accounts, currency, reference_currency: body.reference_currency, execution_effect: false, start, end: closing,
        common_valuation_count: 4, gaps: { TRANSFER_OR_UNVERIFIED_ACTIVITY: 1, ACTIVITY_COVERAGE_GAP: 1, UNVERIFIED_COMMON_VALUATION: 1 },
        reporting_currency_boundaries: {
          [combinedAccounts[0].snapshot_id]: { snapshot_id: "old-hkd-source", at: "2026-07-28T12:00:00Z",
            previous_currency: "HKD", selected_currency: "USD" },
        },
        requested_activity_coverage_gaps: {
          [combinedAccounts[0].snapshot_id]: { start, end: earlyOpen, reason: "TIME_WINDOW", receipt_warning_codes: [] },
        },
        first_common_valuation_gaps: {
          [combinedAccounts[0].snapshot_id]: { at: opening, candidate_count: 1, candidate_snapshot_id: "source-unverified", reason: "DAILY_EQUITY_NOT_VISIBLE" },
          [combinedAccounts[1].snapshot_id]: { at: opening, candidate_count: 2, candidate_snapshot_id: null },
        },
        first_activity_coverage_gaps: {
          [combinedAccounts[0].snapshot_id]: { start: "2026-09-01T12:00:00Z", end: "2026-09-03T12:00:00Z",
            reason: "SPLIT_ACTIVITY_TYPES", receipt_warning_codes: [] },
          [combinedAccounts[1].snapshot_id]: { start: "2026-09-03T12:00:00Z", end: "2026-09-09T12:00:00Z",
            reason: "RECEIPT_INCOMPLETE", receipt_warning_codes: ["SYNTHETIC_TRUNCATED"] },
        },
        blocking_cash_total: 21, blocking_cash_id: "a".repeat(64),
        internal_cash_total: 21,
        internal_cash: Array.from({ length: 20 }, (_, i) => ({ account_snapshot_id: combinedAccounts[0].snapshot_id,
          provider_transaction_id: `internal-${i}`, occurred_at: opening, kind: "other",
          cash_amount: "20", currency: "USD", source_type: "JOURNAL", mapping_version: "schwab_bank_sweep_v1" })),
        blocking_cash: Array.from({ length: 20 }, (_, i) => ({ account_snapshot_id: combinedAccounts[1].snapshot_id,
          provider_transaction_id: `synthetic-blocker-${i}`, occurred_at: closing, kind: "other",
          interrupted_intervals: [{ start: opening, end: closing }],
          cash_amount: "-25", currency: "USD", source_type: "CASH_RECEIPT", mapping_version: "synthetic_v1",
          ...(i === 3 ? { kind: "transfer", counterpart_search: { candidate_count: 1, candidates: [{
            account_snapshot_id: combinedAccounts[0].snapshot_id, provider_transaction_id: "candidate-other-ledger",
            occurred_at: closing, cash_amount: "25", currency: "USD",
          }] } } : {}),
          ...(i === 1 ? { kind: "transfer", unresolved_security: true, quantity: "2", cash_amount: "0" } : {}),
          ...(i === 2 ? { kind: "transfer", unresolved_security: true, instrument_id: "equity:US:SYNTH", cash_amount: null } : {}) })),
        window: { period_start: earlyOpen, period_end: earlyClose, valuation_count: 2,
          twr: currency === "EUR" ? "-0.066667" : "0.05", opening_equity: openingEquity, closing_equity: closingEquity,
          ...(currency === "EUR" ? { rates: fx.map(row => row.rate), fx_valuations: fx.map(row => row.valuation) }
            : { valuations: fx.map(row => row.valuation) }),
          sources: combinedAccounts.map((row, index) => ({
            account_snapshot_id: row.snapshot_id, opening_snapshot_id: `source-opening-${index}`,
            closing_snapshot_id: `source-closing-${index}`, coverage_receipt_ids: [`source-coverage-${index}`],
          })),
        },
      } } });
    }
    if (path.endsWith("/performance/transfer-evidence")) {
      expect(route.request().method()).toBe("POST");
      if (url.searchParams.get("transfer_free") === "true") {
        const short = measured.transfer_free_return;
        expect(route.request().postDataJSON()).toEqual({ ...windowRequest, window_id: short.window_id,
          opening_snapshot_id: short.opening_snapshot_id, closing_snapshot_id: short.closing_snapshot_id });
        return route.fulfill({ json: { data: { offset: 0, window_id: short.window_id, total: 1, transfers: [{
          provider_transaction_id: "short-window-sweep", occurred_at: earlyOpen, cash_amount: "3",
          currency: "USD", classification: "INTERNAL_MOVEMENT", source_type: "JOURNAL", mapping_version: "schwab_bank_sweep_v1",
        }] } } });
      }
      expect(route.request().postDataJSON()).toEqual(windowRequest);
      const offset = Number(url.searchParams.get("offset"));
      cashOffsets.push(offset);
      const duplicate = offset && badPage;
      if (offset) badPage = false;
      expect(url.searchParams.get("include_cash_context")).toBe("true");
      const context = [
        ...transfers.map(row => ({ ...row, classification: "EXTERNAL_TRANSFER", source_type: "JOURNAL", mapping_version: "synthetic_v1" })),
        { ...transfers[20], provider_transaction_id: "synthetic-sweep", classification: "INTERNAL_MOVEMENT", source_type: "JOURNAL", mapping_version: "schwab_bank_sweep_v1" },
        { ...transfers[20], provider_transaction_id: "synthetic-receipt", classification: "UNVERIFIED", source_type: "CASH_RECEIPT", mapping_version: "synthetic_v1" },
        { ...transfers[20], provider_transaction_id: "synthetic-security", cash_amount: "0", instrument_id: "equity:US:SYN", quantity: "2", classification: "UNVERIFIED_SECURITY", source_type: "JOURNAL", mapping_version: "synthetic_v1" },
        { ...transfers[20], provider_transaction_id: "synthetic-cash-action", cash_amount: "1.25", classification: "CASH_CORPORATE_ACTION", source_type: "CORPORATE_ACTION", mapping_version: "synthetic_v1" },
      ];
      const rows = context.slice(offset, offset + 20);
      if (duplicate) rows[0] = context[0];
      return route.fulfill({ json: { data: { offset, window_id: measured.window_id, total: context.length,
        transfers: rows,
      } } });
    }
    if (path.includes("/performance/reference-currency/")) {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual(windowRequest);
      const target = path.split("/").at(-1)!;
      referenceReads.push(target);
      const rawRows = [
        ...coveredPoints.map(p => ({ source_id: p.source_snapshot_id, at: p.valuation_at, source_amount: p.equity_value })),
        ...transfers.map(row => ({ source_id: row.provider_transaction_id, at: row.occurred_at, source_amount: row.cash_amount })),
      ];
      const rows = rawRows.map(r => ({ ...r, source_currency: "USD", reference_amount: null, rate_version: null, status: "CORRECTION_UNVERIFIED" }));
      return route.fulfill({ json: { data: { ...measured, basis: "EU_OFFICIAL_JOURNAL_PRIOR_PUBLICATION_DAY_V1", execution_effect: false,
        source_currency: "USD", target_currency: target, return_algorithm: scope.algorithm_version, rates: [], valuations: rows.slice(0, coveredPoints.length),
        transfers: rows.slice(coveredPoints.length), xirr: null, xirr_status: "NOT_COMPUTABLE" } } });
    }
    expect(route.request().method()).toBe("GET");
    if (path.endsWith("/api/portfolio")) scopes.push(url.searchParams.get("scope"));
    return route.fulfill({ json: path.endsWith("/api/portfolio") ? { performance_series: { ok: true, data: { series: [series] } } } : {} });
  });
  await page.goto("/portfolio#performance");
  const interval = page.getByRole("region", { name: "可核对区间收益" });
  await expect(interval.getByRole("heading", { name: "可核对区间收益" })).toBeVisible();
  await expect(interval).toContainText(opening);
  await expect(interval).toContainText(closing);
  const reads = requests.length;
  await expect(interval.getByText("无法计算", { exact: true }).first()).toBeVisible();
  const transferFree = interval.getByRole("region", { name: "未见转账的可核对区间" });
  await expect(transferFree).toContainText(earlyClose);
  await expect(transferFree).toContainText("2%");
  await transferFree.getByText("查看该区间来源", { exact: true }).click();
  await expect(transferFree.getByText("synthetic-subperiod-coverage", { exact: true })).toBeVisible();
  await interval.getByText("查看收益计算依据", { exact: true }).click();
  await expect(interval).toContainText("转账时缺少对应估值");
  await expect(interval).toContainText("区间内有资金归属未核实的现金流水");
  await expect(interval.getByText("synthetic-transfer-coverage", { exact: true })).toBeVisible();
  await expect(interval.getByText("synthetic-deposit", { exact: true })).toBeVisible();
  await expect(interval.getByText("1000 USD", { exact: true })).toBeVisible();
  await expect(interval.getByRole("list", { name: "历史转账小计差异" })).toContainText("原记录 0 USD · 流水核对 50 USD");
  await interval.getByText("逐期核对净值与转账", { exact: true }).click();
  await expect(interval.getByRole("listitem").filter({ hasText: "期初估值" })).toContainText("source-open");
  expect(requests).toHaveLength(reads);
  await transferFree.getByRole("button", { name: "核对逐笔流水来源" }).click();
  await expect(transferFree.getByRole("list", { name: "区间现金流水" })).toContainText("short-window-sweep");
  await interval.getByRole("button", { name: "核对逐笔流水来源" }).click();
  const evidence = interval.getByRole("list", { name: "区间现金流水" }).filter({ hasText: "synthetic-deposit" });
  await expect(evidence.getByText("JOURNAL · synthetic_v1", { exact: false }).first()).toBeVisible();
  await interval.getByRole("button", { name: "Next 20" }).click();
  await expect(interval.getByRole("alert")).toContainText("无法核对流水");
  await expect(evidence.getByText("synthetic-deposit", { exact: true })).toBeVisible();
  await interval.getByRole("button", { name: "重试流水页" }).click();
  await expect(evidence.getByText("synthetic-deposit-20", { exact: true })).toBeVisible();
  await expect(evidence.getByRole("listitem").filter({ hasText: "synthetic-cash-action" })).toContainText("1.25 USD · synthetic-cash-action · 涉及现金的公司行动");
  await expect(evidence.getByRole("listitem").filter({ hasText: "synthetic-sweep" })).toContainText("账户内现金移动 · JOURNAL · schwab_bank_sweep_v1");
  await expect(evidence.getByRole("listitem").filter({ hasText: "synthetic-receipt" })).toContainText("资金归属待核实 · CASH_RECEIPT");
  await expect(evidence.getByRole("listitem").filter({ hasText: "synthetic-security" }))
    .toContainText(/0 USD.*证券归属待核实.*equity:US:SYN.*股数 2/);
  await interval.getByRole("button", { name: "Previous 20" }).click();
  await expect(evidence.getByText("synthetic-deposit", { exact: true })).toBeVisible();
  expect(cashOffsets).toEqual([0, 20, 20]);
  expect(referenceReads).toEqual([]);
  await interval.getByText("按历史参考汇率复盘", { exact: true }).click();
  expect(referenceReads).toEqual([]);
  await interval.getByRole("button", { name: "读取公报并计算收益" }).click();
  const projection = interval.getByRole("region", { name: "参考币种收益结果" });
  await expect(projection.getByRole("columnheader", { name: "参考币种 CNY" })).toBeVisible();
  await expect(projection).toContainText("区间内有资金归属未核实的现金流水");
  await projection.getByText("查看各时点的金额与汇率", { exact: true }).click();
  await expect(projection.getByRole("row").filter({ hasText: transfers[0].occurred_at })).toContainText("公报有更正");
  await interval.getByRole("combobox", { name: "收益显示币种" }).selectOption("HKD");
  await expect(projection).toHaveCount(0);
  expect(referenceReads).toEqual(["CNY"]);
  for (const [name, scope] of [["持仓", "holdings"], ["流水", "activity"], ["风险", "risk"], ["收益", "returns"]]) {
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/api/portfolio") && new URL(r.url()).searchParams.get("scope") === scope),
      page.getByRole("tab", { name, exact: true }).click(),
    ]);
  }
  await expect(interval.getByRole("heading", { name: "可核对区间收益" })).toBeVisible();
  expect(scopes).toEqual(["returns", "holdings", "activity", "risk", "returns"]);
  expect(requests.some(path => path.endsWith("/portfolio/budget/context"))).toBe(false);
  await page.getByText("Combined Return Between Transfers", { exact: true }).click();
  const cutoffInput = page.getByLabel("Combined Return Snapshot Cutoff (UTC)");
  const readAccounts = page.getByRole("button", { name: "Read Saved Return Accounts", exact: true });
  await cutoffInput.fill(cutoff);
  await readAccounts.click();
  for (const account of combinedAccounts) {
    await page.getByRole("combobox", { name: "Saved Account Snapshots", exact: true }).fill(account.snapshot_id);
    await page.getByRole("listbox", { name: "Saved Account Snapshots Suggestions" }).getByRole("option").click();
  }
  expect(requests.some(path => path.endsWith("/performance/combined-transfer-free"))).toBe(false);
  await page.getByRole("button", { name: "Check Combined Return", exact: true }).click();
  const combined = page.getByRole("region", { name: "Combined Return Result" });
  await expect(combined).toContainText("5%");
  await expect(combined.getByText(/Last HKD snapshot.*old-hkd-source/)).toBeVisible();
  await combined.getByText("Requested Period Activity Coverage Gaps", { exact: true }).click();
  await expect(combined.getByRole("listitem").filter({ hasText: `${start} → ${earlyOpen}` })).toBeVisible();
  await expect(combined).toContainText("Intervals with transfers or unresolved activity · 1");
  await combined.locator("summary").filter({ hasText: "First Unverified Common Valuations" }).press("Enter");
  await expect(combined).toContainText("No Daily Equity record visible at the read time · source-unverified");
  await expect(combined).toContainText("2 snapshots at the same time");
  await combined.locator("summary").filter({ hasText: "First Activity Coverage Gaps" }).press("Enter");
  await expect(combined.getByText("Each required type has coverage on its own, but the saved receipts do not cover them together.")).toBeVisible();
  await expect(combined.getByRole("listitem").filter({ hasText: "2026-09-09T12:00:00Z" }))
    .toContainText("2026-09-09T12:00:00Z");
  await expect(combined.getByText("Saved receipts cover the required types but did not pass completeness checks.")).toBeVisible();
  await combined.locator("summary").filter({ hasText: "Saved Receipt Warnings" }).press("Enter");
  await expect(combined.getByText("SYNTHETIC_TRUNCATED", { exact: true })).toBeVisible();
  await combined.getByText("Activity That Can Interrupt Returns", { exact: true }).click();
  await combined.getByText("Compare Other Account Entries", { exact: true }).click();
  await expect(combined.getByText(/candidate-other-ledger/)).toContainText("25 USD");
  const securities = combined.getByRole("listitem").filter({ hasText: "Unresolved security activity" });
  await expect(securities.filter({ hasText: "synthetic-blocker-1" })).toContainText("0 USD · Quantity 2");
  await expect(securities.filter({ hasText: "synthetic-blocker-2" })).toContainText("Amount unavailable USD · equity:US:SYNTH");
  const blocking = combined.getByRole("listitem").filter({ hasText: "synthetic-blocker-0" });
  await expect(blocking).toContainText("Unresolved cash activity");
  await expect(blocking).toContainText("-25 USD");
  await expect(blocking).toContainText("CASH_RECEIPT · synthetic_v1");
  await expect(blocking).toContainText(`Interrupted interval · ${opening} → ${closing}`);
  await combined.getByRole("button", { name: "Next 20" }).click();
  await expect(combined.getByRole("button", { name: "Retry Cash Page" })).toBeVisible();
  await expect(blocking).toContainText("-25 USD");
  await combined.getByRole("button", { name: "Retry Cash Page" }).click();
  await expect.poll(() => combinedCashOffsets.length).toBe(2);
  await expect(combined.getByRole("button", { name: "Retry Cash Page" })).toBeVisible();
  await combined.getByRole("button", { name: "Retry Cash Page" }).click();
  await expect(combined).toContainText("10 USD");
  await expect(combined).toContainText("No verified valuation interval spans this activity.");
  await expect(combined).toContainText("5%");
  await combined.getByRole("button", { name: "Previous 20" }).click();
  await expect(blocking).toContainText("-25 USD");
  await combined.getByRole("button", { name: "Next 20" }).click();
  await expect(combined).toContainText("10 USD");
  expect(combinedCashOffsets).toEqual([20, 20, 20]);
  await combined.getByText("Activity That Can Interrupt Returns", { exact: true }).click();
  await combined.getByText("Verified Movements Within Accounts", { exact: true }).click();
  await expect(combined.getByText("Account cash movement", { exact: true }).first()).toBeVisible();
  await combined.getByRole("button", { name: "Next 20" }).click();
  await expect(combined.getByRole("button", { name: "Retry Cash Page" })).toBeVisible();
  await expect(combined.getByText(/Showing 1–20 of 21/)).toBeVisible();
  await combined.getByRole("button", { name: "Retry Cash Page" }).click();
  await expect(combined.getByText(/internal-older.*schwab_subaccount_transfer_v1/)).toBeVisible();
  await combined.getByText("Combined Return Sources", { exact: true }).click();
  await expect(combined).toContainText("source-coverage-1");
  await combined.getByText("Historical Valuations", { exact: true }).click();
  await expect(combined).toContainText("Some valuations use local retrieval time.");
  const valuation = combined.getByRole("row").filter({ hasText: earlyClose });
  await valuation.getByText("Account Valuations", { exact: true }).click();
  await expect(valuation).toContainText("225 USD");
  await expect(valuation).toContainText("source-closing-1");
  await expect(valuation).toContainText("source-closing-1 · Local Retrieval Time");
  await page.route("**/performance/combined-transfer-free", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.getByRole("button", { name: "Check Combined Return", exact: true }).click();
  await expect(page.getByText("This comparison could not be verified.", { exact: false })).toBeVisible();
  await expect(combined).toContainText("5%");
  await expect(valuation).toContainText("225 USD");
  await page.getByRole("button", { name: "Check Combined Return", exact: true }).click();
  await expect(page.getByText("This comparison could not be verified.", { exact: false })).toHaveCount(0);
  await expect(combined).toContainText("5%");
  await cutoffInput.clear();
  await readAccounts.click();
  await expect.poll(() => cutoffReads).toEqual([null, cutoff, null]);
  await expect(combined).toContainText("5%");
  const overlapCutoff = "2026-10-02";
  await page.route(`**/portfolio/budget/context?through=${overlapCutoff}`, (route) => route.fulfill({
    json: { data: { accounts: [combinedAccounts[0], latestAccounts[1]], execution_effect: false, through: overlapCutoff } },
  }));
  await cutoffInput.fill(overlapCutoff);
  await readAccounts.click();
  await expect(readAccounts).toBeEnabled();
  await page.getByRole("button", { name: "Check Combined Return", exact: true }).click();
  await expect(page.getByRole("button", { name: "Check Combined Return", exact: true })).toBeEnabled();
  await expect(page.getByText("This comparison could not be verified.", { exact: false })).toHaveCount(0);
  await expect(combined).toContainText("5%");
  const conflictCutoff = "2026-10-03";
  await page.route(`**/portfolio/budget/context?through=${conflictCutoff}`, (route) => route.fulfill({
    json: { data: { accounts: [{ ...combinedAccounts[0], account_ref: "conflicting-account" }],
      execution_effect: false, through: conflictCutoff } },
  }));
  await cutoffInput.fill(conflictCutoff);
  await readAccounts.click();
  await expect(page.getByText("Account read did not match a selected snapshot. The previous comparison and selection are still available.")).toBeVisible();
  await expect(combined).toContainText("5%");
  await page.getByRole("combobox", { name: "Combined Return Currency" }).selectOption("EUR");
  await expect(combined).toHaveCount(0);
  await page.getByRole("button", { name: "Check Combined Return", exact: true }).click();
  await expect(combined).toContainText("150 → 140 EUR");
  await combined.getByText("Historical Reference Rates", { exact: true }).click();
  await expect(combined.getByRole("link", { name: "C/2026/2" })).toBeVisible();
  await valuation.getByText("Account Valuations", { exact: true }).click();
  await expect(valuation).toContainText("225 USD → 100 EUR");
});
