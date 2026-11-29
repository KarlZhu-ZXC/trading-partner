import { expect, test, type Page } from "@playwright/test";
import type { SleevePreview, SleeveProjection, SleeveRead, SleeveSave, SleeveTransfer, SleeveVersion } from "../app/lib/position-sleeves";

const scope_hash = "a".repeat(64), slot_key = `sleeve:${"b".repeat(64)}`;
const at = "2026-11-01T12:00:00Z";
const source: SleeveRead["source"] = {
  snapshot_id: "synthetic-sleeve-snapshot", scope_hash, quantity: "15", as_of: at, fetched_at: at,
  scope: { provider: "schwab", environment: "real", account_ref: "synthetic-sleeve-account", instrument_id: "equity:US:SYNTH", currency: "USD" },
  source_start: "2026-10-01T00:00:00Z", activity_count: 3, receipt_ids: ["synthetic-coverage"], coverage_complete: true,
  checkpoint_id: null, snapshot_warnings: [], fingerprint: "c".repeat(64),
};
function projection(transfers: SleeveTransfer[] = []): SleeveProjection {
  return { policy: "recorded_lifo_sleeves_v1", start: source.source_start, end: at, quantity: "15", expected_quantity: "15", reconciled: true, basis_verified: true, warning_codes: [],
    sleeves: [
      { sleeve: "LONG_TERM", quantity: "0", purchase_cost: "0", cost_basis: "0", realized_pnl_before_fees: "0", realized_pnl_after_fees: "0" },
      { sleeve: "TACTICAL", quantity: transfers.length ? "5" : "0", purchase_cost: transfers.length ? "1000" : "0", cost_basis: transfers.length ? "1005" : "0", realized_pnl_before_fees: "0", realized_pnl_after_fees: "0" },
      { sleeve: "UNASSIGNED", quantity: transfers.length ? "10" : "15", purchase_cost: "1000", cost_basis: "1010", realized_pnl_before_fees: "250", realized_pnl_after_fees: "240" },
    ], open_lots: [], transfers: transfers.map(move => ({ ...move, pieces: [{ lot_source_id: "synthetic-newest-buy", quantity: move.quantity, cost_basis: "1005" }] })),
    sale_batches: [{ occurred_at: at, sale_source_ids: ["synthetic-sale"],
      pieces: [{ lot_source_id: "synthetic-consumed-buy", sleeve: "UNASSIGNED", quantity: "5", cost_basis: "1000" }],
      realized_by_sleeve: [{ sleeve: "UNASSIGNED", realized_pnl_before_fees: "250", realized_pnl_after_fees: null }] }],
  };
}
async function mock(page: Page, options: { loseSave?: boolean; failPreview?: boolean; changedPreviewSource?: boolean; ambiguousFillOrder?: boolean; versionSourceTime?: string; wrongVersionAccount?: boolean; sourceStart?: string; coverageGap?: boolean; unsupportedEvent?: boolean } = {}) {
  const versions: SleeveVersion[] = [], saves: SleeveSave[] = [], previews: Record<string, unknown>[] = [], paths: string[] = [];
  let lastPreview: SleevePreview | null = null, inputs: { transfers: SleeveTransfer[]; opening_position_zero: boolean; expected_version_id: string | null } | null = null;
  let currentSource = options.coverageGap ? { ...source, coverage_complete: false } : source;
  await page.route("**/api/console/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/console", "");
    paths.push(path);
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "/api/session") return json({ token: "synthetic-sleeve-session-token-owner-only" });
    if (path === "/api/agent/status") return json({ enabled: false, providers: [], models: [] });
    if (path === "/api/portfolio/sleeves/context") {
      const through = new URL(request.url()).searchParams.get("through");
      return json({ data: { items: [source], unavailable_count: 0, through } });
    }
    if (path === "/api/portfolio/sleeves/read") {
      if (options.sourceStart) currentSource = { ...currentSource, source_start: options.sourceStart };
      const version = versions[0];
      const latest_version = version ? { ...version, document: { ...version.document, source: {
        ...version.document.source, as_of: options.versionSourceTime ?? version.document.source.as_of,
        scope: options.wrongVersionAccount
          ? { ...version.document.source.scope, account_ref: "different-synthetic-account" }
          : version.document.source.scope,
      } } } : null;
      return json({ data: { source: currentSource, latest_version, source_projection: projection() } });
    }
    if (path === "/api/portfolio/sleeves/source-item") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ scope_hash, fingerprint: source.fingerprint, snapshot_id: source.snapshot_id });
      return json({ data: { ...body, execution_effect: false, facts: {
        ...source.scope, provider_transaction_id: body.source_id, side: body.role,
        occurred_at: at, quantity: "5", price: body.role === "sell" ? "252.01" : "199.01",
        fees: null, source_type: "synthetic-ledger",
      } } });
    }
    if (path === "/api/portfolio/sleeves/preview") {
      inputs = request.postDataJSON(); previews.push(inputs!);
      if (options.failPreview) { options.failPreview = false; return route.fulfill({ status: 409, json: { detail: "Synthetic source conflict" } }); }
      if (options.changedPreviewSource) {
        currentSource = { ...source, fingerprint: "d".repeat(64), activity_count: 4 };
      }
      lastPreview = { preview_token: `synthetic-preview-${previews.length}`, slot_key, source: currentSource, projection: projection(inputs!.transfers), expires_at: "2027-01-01T00:00:00Z" };
      if (options.unsupportedEvent) {
        Object.assign(lastPreview.projection, {
          reconciled: false, basis_verified: false, warning_codes: ["UNSUPPORTED_POSITION_EVENT"],
          first_unsupported_event: { activity_id: "synthetic-opening-transfer", kind: "transfer", occurred_at: at, instrument_id: null, quantity: "8" },
        });
      }
      if (options.coverageGap) {
        lastPreview.source = { ...source, coverage_complete: false };
        const value = lastPreview.projection;
        value.basis_verified = false;
        value.sleeves = value.sleeves.map(row => ({ ...row, purchase_cost: null, cost_basis: null, realized_pnl_before_fees: null, realized_pnl_after_fees: null }));
        value.transfers = value.transfers.map(move => ({
          ...move, pieces: move.pieces.map(piece => ({ ...piece, cost_basis: null })),
        }));
        value.sale_batches = value.sale_batches?.map(batch => ({ ...batch,
          realized_by_sleeve: batch.realized_by_sleeve?.map(row => ({ ...row,
            realized_pnl_before_fees: null, realized_pnl_after_fees: null,
          })),
        }));
      }
      if (options.ambiguousFillOrder) {
        const value = lastPreview.projection;
        lastPreview = { ...lastPreview, projection: { ...value, reconciled: false, basis_verified: false,
          quantity: null, open_lots: [], transfers: [], sale_batches: [], warning_codes: ["FILL_ORDER_UNVERIFIED"],
          sleeves: value.sleeves.map(row => ({ ...row, quantity: null, cost_basis: null,
            purchase_cost: null, realized_pnl_before_fees: null, realized_pnl_after_fees: null })),
          fill_order_gap: { at, reason: "TIED_SALES_CROSS_SLEEVES" },
        } };
      }
      return json({ data: lastPreview });
    }
    if (path === "/api/portfolio/sleeves/versions") {
      const body: SleeveSave = request.postDataJSON(); saves.push(body);
      let version = versions.find(row => row.document.request_id === body.request_id);
      if (!version) {
        version = { version_id: `journal_00000000-0000-7000-8000-${String(9001 + versions.length).padStart(12, "0")}`, created_at: at,
          document: { format: "sleeve_ledger_v1", policy: "recorded_lifo_sleeves_v1", scope_hash, source: lastPreview!.source,
            transfers: inputs!.transfers, opening_position_zero: inputs!.opening_position_zero,
            projection: lastPreview!.projection, expected_version_id: inputs!.expected_version_id,
            request_id: body.request_id, authorization_note: body.authorization_note } };
        versions.unshift(version);
      }
      if (options.loseSave) { options.loseSave = false; return route.abort("failed"); }
      return json({ data: version });
    }
    if (path.startsWith("/api/portfolio/sleeves/receipts/")) {
      expect(path).toMatch(/^\/api\/portfolio\/sleeves\/receipts\/[a-f0-9]{64}\/console-sleeve-/);
      const version = versions.find(row => row.document.request_id === path.split("/").at(-1));
      return json({ data: { status: version ? "RECORDED" : "NOT_FOUND", version: version ?? null } });
    }
    if (path === `/api/portfolio/sleeves/${scope_hash}/versions`) {
      const params = new URL(request.url()).searchParams;
      return json({ data: { scope_hash, offset: Number(params.get("offset")), as_of: params.get("as_of") ?? at, items: versions, has_more: false } });
    }
    expect(request.method()).toBe("GET");
    return json({});
  });
  return { versions, saves, previews, paths };
}
async function draft(page: Page) {
  await page.goto("/portfolio#sleeves");
  await page.getByRole("combobox", { name: "Saved Position", exact: true }).selectOption(`${source.snapshot_id}|${scope_hash}`);
  await page.getByRole("button", { name: "Read Saved Position Source", exact: true }).click();
  await page.getByLabel("Opening Position Verification").check();
  await page.getByRole("textbox", { name: "Shares to Transfer", exact: true }).fill("5");
  await page.getByRole("button", { name: "Add Transfer to Draft", exact: true }).click();
}
async function confirm(page: Page) {
  await page.getByRole("textbox", { name: "Reason for Saving Sleeves", exact: true }).fill("Reviewed exact synthetic LIFO allocation.");
  await expect(page.getByRole("button", { name: "Confirm and Save Sleeve Version", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: "Confirm This Exact Sleeve Version", exact: true }).check();
  await page.getByRole("button", { name: "Confirm and Save Sleeve Version", exact: true }).click();
}

test("LIFO preview and immutable revisions use exact source and explicit owner save", async ({ page }) => {
  const api = await mock(page);
  await draft(page);
  await expect(page.getByText("Reconstructed Shares", { exact: true })).toBeVisible();
  const sourceLots = page.locator("summary").filter({ hasText: "Recorded Lots Before Transfers" });
  await sourceLots.press("Enter");
  await page.locator("summary").filter({ hasText: "Lots Consumed by Sales" }).press("Enter");
  await page.locator("summary").filter({ hasText: "synthetic-sale" }).press("Enter");
  await expect(page.getByText("252.01 USD", { exact: true })).toBeVisible();
  expect(api.previews).toHaveLength(0);
  expect(api.saves).toHaveLength(0);
  await sourceLots.press("Enter");
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review Sleeve Projection", exact: true })).toBeVisible();
  expect(api.saves).toHaveLength(0);
  const preview = page.getByRole("heading", { name: "Review Sleeve Projection", exact: true }).locator("xpath=ancestor::section[1]");
  await preview.locator("summary").filter({ hasText: "Original Lots and Transfer Costs" }).click();
  await expect(preview.getByText("synthetic-newest-buy", { exact: true })).toBeVisible();
  await preview.getByText("Lots Consumed by Sales", { exact: true }).click();
  await expect(preview.getByText("synthetic-sale", { exact: true })).toBeVisible();
  expect(api.paths.filter(path => path.endsWith("/source-item"))).toHaveLength(1);
  await preview.getByText("synthetic-sale", { exact: true }).click();
  await expect(preview.getByText("252.01 USD", { exact: true })).toBeVisible();
  await expect(preview.getByRole("row").filter({ hasText: "synthetic-consumed-buy" })).toContainText("Unassigned");
  await expect(preview.getByRole("region", { name: /Consumed Book Cost/ })
    .getByRole("cell", { name: "1,000", exact: true })).toBeVisible();
  const salePnl = preview.getByRole("region", { name: /Sale P\/L After Fees \(USD\)/ });
  await expect(salePnl.getByRole("cell", { name: "250", exact: true })).toBeVisible();
  await expect(salePnl.getByRole("cell", { name: "Unknown", exact: true })).toBeVisible();
  const confirmVersion = page.getByRole("checkbox", { name: "Confirm This Exact Sleeve Version", exact: true });
  const saveVersion = page.getByRole("button", { name: "Confirm and Save Sleeve Version", exact: true });
  const transferShares = page.getByRole("textbox", { name: "Shares to Transfer", exact: true });
  await page.getByRole("textbox", { name: "Reason for Saving Sleeves", exact: true }).fill("Reviewed the displayed allocation.");
  await confirmVersion.check();
  await expect(saveVersion).toBeEnabled();
  await transferShares.fill("2");
  await expect(saveVersion).toBeDisabled();
  await expect(confirmVersion).toBeDisabled();
  await expect(confirmVersion).not.toBeChecked();
  expect(api.saves).toHaveLength(0);
  await transferShares.clear();
  await expect(saveVersion).toBeDisabled();
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved", exact: true })).toBeVisible();
  const saved = page.getByRole("heading", { name: "Sleeve Version Saved", exact: true }).locator("xpath=ancestor::section[1]");
  await saved.getByText("Lots Consumed by Sales", { exact: true }).click();
  await saved.getByText("synthetic-consumed-buy", { exact: true }).click();
  await expect(saved.getByText("199.01 USD", { exact: true })).toBeVisible();
  expect(api.previews[0].transfers).toEqual([{ from_sleeve: "UNASSIGNED", to_sleeve: "TACTICAL", quantity: "5", effective_at: at }]);
  expect(api.versions[0].document.policy).toBe("recorded_lifo_sleeves_v1");
  await page.getByRole("button", { name: "Remove Transfer 1", exact: true }).click();
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await confirm(page);
  await expect.poll(() => api.saves.length).toBe(2);
  expect(api.previews[1].expected_version_id).toBe(api.versions[1].version_id);
  expect(api.versions[1].document.transfers).toHaveLength(1);
  expect(api.versions[0].document.transfers).toHaveLength(0);
});

test("lost save recovers after reload through an opaque receipt with one write", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mock(page, { loseSave: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Save Recovery", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Save outcome is unconfirmed" })).toBeVisible();
  const marker = await page.evaluate(() => sessionStorage.getItem("trading-partner-sleeve-recovery"));
  expect(JSON.parse(marker!)).toMatchObject({ slot_key, request_id: api.saves[0].request_id });
  await page.reload();
  await page.route("**/api/console/api/portfolio/sleeves/receipts/**", async route => {
    const version = api.versions[0];
    await route.fulfill({ json: { data: { status: "RECORDED", version: {
      ...version, document: { ...version.document, source: { ...version.document.source, fingerprint: "d".repeat(64) } },
    } } } });
  }, { times: 1 });
  await page.getByRole("button", { name: "Check Sleeve Receipt", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "exact sleeve receipt could not be read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Recovered Sleeve Version", exact: true })).toHaveCount(0);
  expect(JSON.parse(marker!)).toMatchObject({
    source_fingerprint: source.fingerprint, allocation_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  await page.route("**/api/console/api/portfolio/sleeves/receipts/**", async route => {
    const version = api.versions[0];
    const transfers = [{ ...version.document.transfers[0], quantity: "6" }];
    await route.fulfill({ json: { data: { status: "RECORDED", version: {
      ...version, document: { ...version.document, transfers, projection: projection(transfers) },
    } } } });
  }, { times: 1 });
  await page.getByRole("button", { name: "Check Sleeve Receipt", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "exact sleeve receipt could not be read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Recovered Sleeve Version", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-sleeve-recovery"))).toBe(marker);
  await page.getByRole("button", { name: "Check Sleeve Receipt", exact: true }).click();
  await page.getByRole("button", { name: "Use Recovered Sleeve Version", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Saved Position", exact: true })).toHaveValue(`${source.snapshot_id}|${scope_hash}`);
  expect(api.saves).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-sleeve-recovery"))).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("source conflict preserves draft across tabs and changes require a fresh preview", async ({ page }) => {
  const api = await mock(page, { failPreview: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "draft is preserved" })).toBeVisible();
  await page.getByRole("tab", { name: "Holdings", exact: true }).click();
  await page.getByRole("tab", { name: "Sleeves", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Transfer 1", exact: true })).toBeVisible();
  await page.route("**/api/console/api/portfolio/sleeves/preview", async route => {
    const transfers = (route.request().postDataJSON().transfers as SleeveTransfer[])
      .map(move => ({ ...move, quantity: "6" }));
    await route.fulfill({ json: { data: { source, projection: projection(transfers) } } });
  }, { times: 1 });
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "draft is preserved" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Review Sleeve Projection", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await page.getByRole("button", { name: "Remove Transfer 1", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review Sleeve Projection", exact: true })).toHaveCount(0);
  expect(api.saves).toHaveLength(0);
});

test("a preview cannot replace the ledger evidence already read for the same snapshot", async ({ page }) => {
  const api = await mock(page, { changedPreviewSource: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Saved activity changed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Transfer 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm and Save Sleeve Version", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Read Saved Position Source", exact: true }).click();
  await expect(page.getByText("4 records · Complete recorded window")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Transfer 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review Sleeve Projection", exact: true })).toBeVisible();
  expect(api.previews).toHaveLength(2);
  expect(api.previews[0]).toMatchObject({ source_fingerprint: source.fingerprint });
  expect(api.previews[1]).toEqual({ ...api.previews[0], source_fingerprint: "d".repeat(64) });
  expect(api.saves).toHaveLength(0);
});


test("historical choices keep an exact source selected when choices reload", async ({ page }) => {
  const api = await mock(page);
  await page.goto("/portfolio#sleeves");
  await page.getByLabel("Snapshot Cutoff Date (UTC)").fill("2026-11-01");
  const historical = page.waitForResponse(response => response.url().includes("/sleeves/context?through=2026-11-01"));
  await page.getByRole("button", { name: "Reload Saved Position Choices" }).click();
  await historical;
  const position = page.getByRole("combobox", { name: "Saved Position", exact: true });
  const identity = `${source.snapshot_id}|${scope_hash}`;
  await position.selectOption(identity);
  await page.getByRole("button", { name: "Read Saved Position Source" }).click();
  await expect(page.getByText(source.snapshot_id, { exact: true })).toBeVisible();
  await page.getByLabel("Snapshot Cutoff Date (UTC)").fill("");
  const latest = page.waitForResponse(response => response.url().endsWith("/sleeves/context"));
  await page.getByRole("button", { name: "Reload Saved Position Choices" }).click();
  await latest;
  await expect(position).toHaveValue(identity);
  expect(api.saves).toHaveLength(0);
});

test("a snapshot before the saved allocation remains readable and cannot stage a revision", async ({ page }) => {
  const options = { versionSourceTime: undefined as string | undefined };
  const api = await mock(page, options);
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved" })).toBeVisible();
  options.versionSourceTime = "2026-11-01T12:00:00.000001Z";
  await page.getByRole("button", { name: "Read Saved Position Source" }).click();
  await expect(page.getByRole("status").filter({ hasText: "This snapshot predates" })).toBeVisible();
  await expect(page.getByText("Reconstructed Shares", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview LIFO Sleeves" })).toHaveCount(0);
  expect(api.previews).toHaveLength(1);
  expect(api.saves).toHaveLength(1);
});

test("an earlier opening window needs fresh verification and retains saved transfers", async ({ page }) => {
  const options = { sourceStart: undefined as string | undefined, wrongVersionAccount: false };
  const api = await mock(page, options);
  await draft(page);
  const calculate = page.getByRole("button", { name: "Preview LIFO Sleeves" });
  await calculate.click();
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved" })).toBeVisible();
  const read = page.getByRole("button", { name: "Read Saved Position Source" });
  const opening = page.getByLabel("Opening Position Verification");
  await read.click();
  await expect(opening).toBeChecked();
  options.wrongVersionAccount = true;
  await read.click();
  await expect(page.getByRole("alert").filter({ hasText: "Saved source could not be read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Transfer 1", exact: true })).toBeVisible();
  options.wrongVersionAccount = false;
  options.sourceStart = "2026-09-30T00:00:00Z";
  await read.click();
  await expect(opening).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Remove Transfer 1", exact: true })).toBeVisible();
  await calculate.click();
  await expect.poll(() => api.previews.length).toBe(2);
  expect(api.previews[1]).toMatchObject({ opening_position_zero: false, transfers: api.previews[0].transfers });
  expect(api.saves).toHaveLength(1);
});

test("a coverage gap is disclosed before saving a share-only allocation", async ({ page }) => {
  const api = await mock(page, { coverageGap: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Share allocation only" })).toBeVisible();
  await expect(page.getByText("The activity window has a coverage gap.", { exact: true })).toBeVisible();
  expect(api.saves).toHaveLength(0);
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved" })).toBeVisible();
  expect(api.versions[0].document.projection.sleeves.every(row => row.cost_basis === null)).toBe(true);
});

test("sleeve history retries the same cutoff while keeping the last page visible", async ({ page }) => {
  const api = await mock(page);
  const attempts: string[] = [];
  await page.route(`**/api/portfolio/sleeves/${scope_hash}/versions?**`, route => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const cutoff = params.get("as_of");
    if (offset === 100) {
      attempts.push(cutoff ?? "");
      if (attempts.length === 1) return route.fulfill({ status: 409, json: {} });
    }
    const version = api.versions[0];
    const items = offset === 0 ? [version] : [{ ...version, version_id: "journal_older_sleeve" }];
    return route.fulfill({ json: { data: { scope_hash, offset, as_of: cutoff ?? at, items, has_more: offset === 0 } } });
  });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves" }).click();
  await confirm(page);
  await expect(page.getByRole("heading", { name: "Sleeve Version Saved" })).toBeVisible();
  await page.locator("summary").filter({ hasText: "Saved Sleeve Versions" }).click();
  await page.getByRole("button", { name: "More Versions" }).click();
  await expect(page.getByRole("button", { name: "Retry Sleeve History" })).toBeVisible();
  await expect(page.locator("summary").filter({ hasText: api.versions[0].version_id })).toBeVisible();
  await page.getByRole("button", { name: "Retry Sleeve History" }).click();
  await expect(page.locator("summary").filter({ hasText: "journal_older_sleeve" })).toBeVisible();
  expect(attempts).toEqual([at, at]);
});

test("unverified fill order shows the original timestamp and keeps save disabled", async ({ page }) => {
  const api = await mock(page, { ambiguousFillOrder: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves", exact: true }).click();
  await expect(page.getByText("Unverified Fill Order", { exact: true })).toBeVisible();
  await expect(page.getByText(at, { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Reason for Saving Sleeves" }).fill("Synthetic review.");
  await page.getByRole("checkbox", { name: "Confirm This Exact Sleeve Version" }).check();
  await expect(page.getByRole("button", { name: "Confirm and Save Sleeve Version" })).toBeDisabled();
  expect(api.saves).toHaveLength(0);
});

test("an unsupported position activity identifies the exact saved transfer", async ({ page }) => {
  const api = await mock(page, { unsupportedEvent: true });
  await draft(page);
  await page.getByRole("button", { name: "Preview LIFO Sleeves" }).click();
  const trigger = page.locator("summary").filter({ hasText: "First Position Activity to Verify" });
  await trigger.press("Enter");
  const detail = trigger.locator("xpath=parent::details");
  await expect(detail).toContainText("synthetic-opening-transfer");
  await expect(detail).toContainText(at);
  await expect(detail).toContainText("Unknown");
  await expect(page.getByRole("button", { name: "Confirm and Save Sleeve Version" })).toBeDisabled();
  expect(api.saves).toHaveLength(0);
});
