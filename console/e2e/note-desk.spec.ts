import { expect, test, type Page } from "@playwright/test";
const revision = "external_note_revision_00000000-0000-7000-8000-000000000001";
const item = { note_id: "note_synthetic", note_revision_id: revision, version: 1, title: "My Moomoo thinking", instrument_id: "equity:US:SYNM", coverage: "FULL", observed_at: "2026-10-10T00:00:00Z", change: "NEW_USER_NOTE", requires_status_update: false };
const savedCoverage = {
  status: "AVAILABLE", has_more: false, warning_codes: [],
  receipts: [{ receipt_id: "synthetic_receipt", provider: "moomoo", account_ref: "synthetic-one",
    requested_start: "2026-09-01T00:00:00Z", requested_end: "2026-10-01T00:00:00Z",
    effective_start: "2026-09-15T00:00:00Z", effective_end: "2026-10-01T00:00:00Z",
    fetched_at: "2026-10-01T00:00:00Z", status: "INCOMPLETE",
    unavailable_kinds: ["dividend"], gap_codes: [] }],
};
async function mock(page: Page, discussed = false, partial = false, master = false) {
  const writes: Record<string, unknown>[] = [];
  const contentReads: string[] = [];
  const accountReads: (string | null)[] = [];
  const reads: string[] = [];
  const overviewScopes: string[] = [];
  await page.route("**/api/console/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/console", "");
    if (req.method() === "GET") reads.push(path);
    if (req.method() === "POST") { writes.push(req.postDataJSON()); return route.fulfill({ json: { result: { ok: true, data: { status: partial ? "PARTIAL" : "SUCCEEDED", warning_codes: partial ? ["MOOMOO_NOTES_REMOTE_AUTH_REQUIRED"] : [] } } } }); }
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-note-desk-session-token-only" } });
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [{ ...item, discussion: discussed ? { journal_id: "journal_synthetic" } : null }], coverage: "COMPLETE", has_more: false } } });
    if (path.startsWith("/api/note-desk/")) {
      const optionId = master ? "option:US:SYNM1261218C00120000" : "option:US:SYNM261218C00120000";
      const option = {
        option_root: master ? "SYNM1" : "SYNM", option_type: "call", expiration_date: "2026-12-18", strike: "120",
        identity_basis: master ? "DURABLE_INSTRUMENT_MASTER" : "CANONICAL_SYMBOL_DERIVED_UNVERIFIED",
        terms_basis: "SYMBOL_HINTS_ONLY", metadata_version: master ? 3 : null, multiplier: master ? "25" : null,
      };
      const holding = {
        kind: "POSITION", provider: "moomoo", account_ref: "synthetic-one", fetched_at: "2026-10-01T00:00:00Z",
      };
      const accountItems = url.searchParams.has("context_cursor")
        ? [{ kind: "TRANSACTION", transaction: { instrument_id: item.instrument_id, provider: "schwab", account_ref: "synthetic-two",
          quantity: "4", price: "120", currency: "USD", side: "buy", occurred_at: "2026-10-01T00:00:00Z" } }]
        : [
          { ...holding, position: { instrument_id: optionId, quantity: "1", currency: "USD", side: "long" }, option, warning_codes: [] },
          { ...holding, position: { instrument_id: item.instrument_id, quantity: "3", average_cost: "100", market_value: "330",
            unrealized_pnl: "17", currency: "USD", side: "long" }, warning_codes: ["BROKER_COST_PNL_BASIS_MISMATCH"] },
        ];
      const include = url.searchParams.get("include_content") === "true";
      if (include) contentReads.push(path);
      if (url.searchParams.get("scope") === "account_context") {
        const cursor = url.searchParams.get("context_cursor");
        accountReads.push(cursor);
        return route.fulfill({ json: { data: {
          note_revision_id: revision, instrument_id: item.instrument_id,
          portfolio_context: { status: "AVAILABLE", cursor, history_coverage: "UNVERIFIED", transaction_coverage: savedCoverage, positions_status: "AVAILABLE", transactions_status: "AVAILABLE", next_cursor: cursor ? null : "synthetic-next", items: accountItems },
        } } });
      }
      return route.fulfill({ json: { data: { ...item, blocks: [{ index: 0, speaker_kind: "USER", speaker_label: "USER", section_date: null }], content: include ? { block_index: 0, text_offset: 0, speaker_kind: "USER", text: "Synthetic private thought, not a formal judgment." } : null, discussion_history: [], discussion_coverage: "COMPLETE" } } });
    }
    if (path === "/api/overview") overviewScopes.push(url.searchParams.get("scope") ?? "full");
    if (path === "/api/overview") return route.fulfill({ json: { review_items: [], workflow_attention_projection: [{ source_ref: "order_synthetic", review_item_id: "review_pending", source_type: "BROKER_ORDER_INTENT", status: "OPEN", title: "Unresolved Synthetic Order", href: "/decision-workbench#timeline" }], partial_failures: [] } });
    return route.fulfill({ json: { items: [], enabled: false, configured: false } });
  });
  return { writes, contentReads, accountReads, reads, overviewScopes };
}

test("notes support keyboard reading at narrow width with private text only after Open Note", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mock(page);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Your Notes", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("My Moomoo thinking", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Unresolved Synthetic Order", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Update Review Queue", exact: true })).not.toBeVisible();
  const open = page.getByRole("button", { name: /^Open Note ·/ });
  await open.focus();
  await page.keyboard.press("Enter");
  expect(state.writes).toEqual([]);
  await expect(page.getByText("Synthetic private thought, not a formal judgment.")).toBeVisible();
  expect(state.contentReads).toHaveLength(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(state.writes).toEqual([]);
});

test("sync only requests notes and discussion receipts do not hide owner changes", async ({ page }) => {
  const state = await mock(page, true);
  await page.goto("/");
  await expect(page.getByText(/Discussion recorded/)).toBeVisible();
  await expect(page.getByText("My Moomoo thinking", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sync Moomoo Notes" }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toMatchObject({ tool_name: "external_state_sync", arguments: { request: { operation: "notes" } }, confirmation: "external_state_sync" });
  expect(state.contentReads).toEqual([]);
});

test("cancelled home tab and browser history navigation preserve the note conclusion", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/portfolio");
  await page.getByRole("navigation", { name: "Console Navigation", exact: true })
    .getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByText("Synthetic private thought, not a formal judgment.")).toBeVisible();
  await page.getByText("My Conclusion", { exact: true }).click();
  const draft = page.getByRole("textbox", { name: "My Conclusion" });
  await draft.fill("Synthetic unsaved conclusion.");
  let prompts = 0;
  page.on("dialog", async dialog => { prompts++; await dialog.dismiss(); });

  await page.getByRole("tab", { name: "Changes and Risks" }).click();
  await expect(page.getByRole("tab", { name: "Your Notes" })).toHaveAttribute("aria-selected", "true");
  await expect(draft).toHaveValue("Synthetic unsaved conclusion.");
  await page.evaluate(() => history.back());
  await expect.poll(() => prompts).toBe(2);
  await expect(page).toHaveURL(url => url.pathname === "/" && url.searchParams.get("note_revision_id") === revision);
  await expect(draft).toHaveValue("Synthetic unsaved conclusion.");

  await draft.clear();
  await page.getByRole("tab", { name: "Changes and Risks" }).click();
  await expect(page.getByRole("tab", { name: "Changes and Risks" })).toHaveAttribute("aria-selected", "true");
  expect(prompts).toBe(2);
  expect(state.writes).toEqual([]);
});


test("notes, holdings and trades work without opening a discussion, including reload", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByRole("button", { name: "Copy Codex Request" })).not.toBeVisible();
  await expect(page.getByRole("link", { name: "Review This Note in Journal" })).toHaveAttribute("href", `/decision-workbench?note_revision_id=${revision}#notes`);
  await expect(page.getByText("Synthetic private thought, not a formal judgment.")).toBeVisible();
  await page.getByRole("button", { name: "More Trades and Holdings" }).click();
  await expect(page.getByText(/synthetic-two/)).toBeVisible();
  await page.getByRole("button", { name: "Reload Note Context" }).click();
  await expect(page.getByText(/synthetic-one/).first()).toBeVisible();
  expect(state.accountReads).toEqual([null, "synthetic-next", null]);
  const privateReads = state.contentReads.length;
  await page.reload();
  await expect(page.getByRole("button", { name: /^Close Note ·/ })).toBeVisible();
  await expect(page.getByText("Synthetic private thought, not a formal judgment.")).toBeVisible();
  await page.getByRole("button", { name: "Reload Note Context" }).click();
  await expect(page.getByText(/synthetic-one/).first()).toBeVisible();
  await expect.poll(() => state.contentReads.length).toBeGreaterThan(privateReads);
  expect(state.reads.filter(path => path.startsWith("/api/agent/"))).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("returning from another page restores the original note even after the inbox advances", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).press("Enter");
  await expect(page.getByRole("region", { name: "Note Context" })).toBeVisible();
  await page.getByRole("link", { name: "Draft Thesis from Note" }).click();
  await expect(page).toHaveURL(/\/research\?/);
  const newer = { ...item, note_revision_id: "revision_newer", title: "Newer synthetic note" };
  await page.route("**/api/console/api/note-desk", route => route.fulfill({
    json: { data: { items: [newer], coverage: "COMPLETE", has_more: false } },
  }));
  const metadata = `**/api/console/api/note-desk/${revision}?include_portfolio=false`;
  await page.route(metadata, route => route.fulfill({ json: { data: newer } }), { times: 1 });
  await page.goBack();
  await expect(page.getByRole("button", { name: "Retry Saved Note" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Note Context" })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry Saved Note" }).press("Enter");
  await expect(page.getByText("Synthetic private thought, not a formal judgment.")).toBeVisible();
  const open = page.getByRole("button", { name: "Close Note · My Moomoo thinking" });
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Open Note · Newer synthetic note" })).toHaveAttribute("aria-expanded", "false");
  await open.click();
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes).toEqual([]);
});

test("unchanged notes remain available and discussion failure does not hide owner changes", async ({ page }) => {
  const state = await mock(page);
  await page.route("**/api/console/api/note-desk", route => route.fulfill({ json: { data: {
    items: [item, { ...item, note_revision_id: "revision_unchanged", title: "Unchanged synthetic note", change: "USER_TEXT_UNCHANGED" }],
    discussion_coverage: "UNAVAILABLE", has_more: false,
  } } }));
  await page.goto("/");
  await expect(page.getByText("My Moomoo thinking", { exact: true })).toBeVisible();
  await expect(page.getByText("Unchanged synthetic note", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show All Notes on This Page" }).click();
  await expect(page.getByText("Unchanged synthetic note", { exact: true })).toBeVisible();
  await expect(page.getByText(/Available notes remain readable/)).toBeVisible();
  expect(state.writes).toEqual([]);
});


test("compact navigation expands on request and resets safely across reload and narrow screens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("trading-partner-sidebar-collapsed", "false"));
  const state = await mock(page);
  await page.goto("/");
  const closeNavigation = page.getByRole("button", { name: "Close navigation panel", exact: true });
  const openNavigation = page.getByRole("button", { name: "Open navigation panel", exact: true });
  const label = page.locator(".nav-label").first();
  await expect(label).toBeHidden();
  await expect(openNavigation).toHaveAttribute("aria-expanded", "false");
  await openNavigation.click();
  await expect(closeNavigation).toHaveAttribute("aria-expanded", "true");
  await expect(label).toBeVisible();
  await page.reload();
  await expect(openNavigation).toBeVisible();
  await expect(label).toBeHidden();
  await page.keyboard.press("Control+Shift+l");
  await expect(label).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(openNavigation).toBeVisible();
  await expect(page.locator(".sidebar")).toBeHidden();
  await openNavigation.click();
  await expect(label).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(openNavigation).toBeVisible();
  await expect(label).toBeHidden();
  expect(state.writes).toEqual([]);
});

test("daily navigation is compact and Copilot only loads on request", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  await expect(page.getByText("My Moomoo thinking", { exact: true })).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Console Navigation", exact: true });
  await expect(navigation.getByRole("link")).toHaveCount(4);
  const advanced = page.getByRole("navigation", { name: "Advanced Navigation" });
  await expect(advanced).toBeVisible();
  await expect(advanced.getByRole("link", { name: "Playbook", exact: true })).toBeVisible();
  expect(state.reads.filter(path => path.startsWith("/api/agent/"))).toEqual([]);
  await expect.poll(async () => {
    const bounds = await advanced.boundingBox();
    const sidebar = await page.locator(".sidebar").boundingBox();
    return Boolean(bounds && sidebar && bounds.x >= sidebar.x
      && bounds.x + bounds.width <= sidebar.x + sidebar.width);
  }).toBe(true);
  await page.getByRole("button", { name: "Open navigation panel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Close navigation panel", exact: true })).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Research", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Copilot Panel", exact: true }).click();
  await expect.poll(() => state.reads.filter(path => path.startsWith("/api/agent/")).length).toBeGreaterThan(0);
  expect(state.writes).toEqual([]);
});

test("narrow navigation keeps keyboard focus inside and restores the opening control", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mock(page);
  await page.goto("/");
  const opener = page.getByRole("button", { name: "Open navigation panel", exact: true });
  await opener.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator("#console-navigation-panel");
  await expect.poll(() => panel.evaluate(node => node.contains(document.activeElement))).toBe(true);
  const first = panel.getByRole("link", { name: "Trading Partner Console Home", exact: true });
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(panel.getByRole("link", { name: "System", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Control+Shift+l");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  expect(state.writes).toEqual([]);
});

test("desktop header controls stay separate and reachable in Copilot focus view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const state = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open navigation panel", exact: true }).click();
  await page.getByRole("button", { name: "Open Copilot Panel", exact: true }).click();
  await page.getByRole("button", { name: "Expand Copilot Focus View", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/agent-focus-mode/);
  await expect.poll(() => page.locator(".global-header").evaluate(header => {
    const bounds = header.getBoundingClientRect();
    const rects = Array.from(header.querySelectorAll<HTMLElement>("button, h1, .workspace-wordmark, .environment-chip"))
      .filter(node => node.offsetWidth > 0 && node.offsetHeight > 0).map(node => node.getBoundingClientRect());
    return rects.every((rect, index) => rect.left >= bounds.left && rect.right <= bounds.right
      && rects.slice(index + 1).every(other => Math.min(rect.right, other.right) <= Math.max(rect.left, other.left)
        || Math.min(rect.bottom, other.bottom) <= Math.max(rect.top, other.top)));
  })).toBe(true);
  await page.getByRole("button", { name: "Dark Theme", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Close Copilot Panel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Copilot Panel", exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("partial sync exposes authentication failure rather than claiming fresh cloud notes", async ({ page }) => {
  await mock(page, false, true);
  await page.goto("/");
  await page.getByRole("button", { name: "Sync Moomoo Notes" }).click();
  const syncStatus = page.getByRole("status").filter({ hasText: /^Sync incomplete\./ });
  await expect(syncStatus).toContainText("Sync incomplete");
  await expect(syncStatus).toContainText("Cloud changes are not confirmed");
  await expect(syncStatus).not.toContainText("Notes synced.");
});

test("theme switches with the keyboard and persists across pages and reloads", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  const dark = page.getByRole("button", { name: "Dark Theme", exact: true });
  await dark.focus();
  await dark.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("navigation", { name: "Console Navigation", exact: true }).getByRole("link", { name: "Portfolio", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Portfolio" })).toBeVisible();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Light Theme", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(state.writes).toEqual([]);
});

test("note context includes paginated holdings and trades before private text", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByText(/Symbol-derived relation · recorded multiplier Unavailable/)).toBeVisible();
  await expect(page.getByText(/Broker cost and reported P.L do not reconcile/)).toBeVisible();
  await page.getByRole("button", { name: "More Trades and Holdings" }).click();
  await expect(page.getByText(`${item.instrument_id} · Recorded Transaction`, { exact: true })).toBeVisible();
  await expect(page.getByText(/synthetic-two/)).toBeVisible();
  await expect.poll(() => state.contentReads.length).toBe(1);
  expect(state.writes).toEqual([]);
});


test("adjusted option distinguishes recorded series and multiplier from unverified deliverables", async ({ page }) => {
  const state = await mock(page, false, false, true);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByText(/Saved instrument relation · recorded multiplier 25/)).toBeVisible();
  await expect(page.getByText(/Class SYNM1 · call · Expiry 2026-12-18 · Strike 120/)).toBeVisible();
  await expect(page.getByText(/Share and cash deliverables, exercise, settlement and Greeks require separate sources/)).toBeVisible();
  expect(state.writes).toEqual([]);
});

test(`saved receipt windows retain gaps and full-history uncertainty at 390px`, async ({ page }, testInfo) => {
  const width = 390;
  await page.setViewportSize({ width, height: 900 });
  const state = await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  const summary = page.locator("summary").filter({ hasText: "Recorded Transaction Coverage" });
  await summary.focus();
  await summary.press("Enter");
  await expect(page.getByText("Saved source windows do not prove complete account history.")).toBeVisible();
  await expect(page.getByText(/Recorded window:.*INCOMPLETE/)).toBeVisible();
  await expect(page.getByText(/Requested window:/)).toBeVisible();
  await expect(page.getByText("Unavailable activity types: dividend")).toBeVisible();
  await expect(page.getByText(/History coverage: UNVERIFIED/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect.poll(() => state.contentReads.length).toBe(1);
  expect(state.writes).toEqual([]);
  if (process.env.TP_CAPTURE_NOTE_COVERAGE === "1") {
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`source-windows-${width}.png`), fullPage: true, animations: "disabled" });
  }
});


test("note home loads only recovery context until background details are opened", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Unresolved Synthetic Order", exact: true })).toBeVisible();
  expect(state.overviewScopes).toEqual(["notes"]);
  await expect(page.getByRole("heading", { name: "Operations & Workflow", exact: true })).toHaveCount(0);
  await page.getByText("Background Workspace Details", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Update Review Queue", exact: true })).toBeVisible();
  expect(state.overviewScopes).toEqual(["notes", "full"]);
  await expect(page.getByRole("link", { name: "System Health and Maintenance", exact: true })).toHaveAttribute("href", "/operations");
  await expect(page.getByRole("link", { name: "Monitor Status and Runs", exact: true })).toHaveAttribute("href", "/monitors");
  await page.getByText("Background Workspace Details", { exact: true }).click();
  await expect.poll(() => state.overviewScopes.at(-1)).toBe("notes");
  await expect(page.getByRole("link", { name: "Unresolved Synthetic Order", exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

for (const failure of ["partial", "failed"]) {
  test(`notes remain readable with visible ${failure} recovery coverage`, async ({ page }) => {
    const state = await mock(page);
    await page.route("**/api/console/api/overview?scope=notes", route => route.fulfill(failure === "failed"
      ? { status: 500, json: { detail: "Synthetic recovery read failed" } }
      : { json: { review_coverage: { scope: "operations", complete: false }, monitor_dashboard: { ok: false } } }));
    await page.goto("/");
    await expect(page.getByText("My Moomoo thinking", { exact: true })).toBeVisible();
    await expect(page.getByText(failure === "failed" ? /Risk and operational coverage is unavailable/ : /Some risk or recovery sources are incomplete/)).toBeVisible();
    expect(state.writes).toEqual([]);
  });
}


for (const clipboardWorks of [true, false]) {
  test(`Codex handoff copies only an exact reference with clipboard ${clipboardWorks ? "available" : "unavailable"}`, async ({ page }) => {
    const state = await mock(page);
    await page.addInitScript(works => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: async (value: string) => {
          if (!works) throw new Error("Synthetic clipboard unavailable");
          document.documentElement.dataset.copiedRequest = value;
        },
      } });
    }, clipboardWorks);
    await page.goto("/");
    await page.getByRole("button", { name: /^Open Note ·/ }).click();
    await page.getByText("Optional Discussion", { exact: true }).click();
    await page.getByRole("button", { name: "Copy Codex Request", exact: true }).click();
    const copied = clipboardWorks
      ? await page.locator("html").getAttribute("data-copied-request")
      : await page.getByRole("textbox", { name: "Codex Request", exact: true }).inputValue();
    expect(copied).toContain(revision);
    expect(copied).toContain("Record a conclusion only if I explicitly ask");
    expect(copied).not.toMatch(/My Moomoo thinking|synthetic-one|SYNM|Synthetic private thought/);
    await expect.poll(() => state.contentReads.length).toBe(1);
    expect(state.writes).toEqual([]);
    expect(state.reads.some(path => path.startsWith("/api/agent/"))).toBe(false);
  });
}

const previousRevision = "external_note_revision_00000000-0000-7000-8000-000000000002";
async function savedDiscussions(page: Page) {
  const state = await mock(page);
  const discussionReads: { journal: string; offset: number }[] = [];
  const historyReads: string[] = [];
  let failRead = false;
  let wrongRevision = false;
  await page.route("**/api/console/api/note-desk/*", async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("include_discussions") === "true") {
      expect(params.get("include_portfolio")).toBe("false");
      historyReads.push(route.request().url());
    }
    const journal = params.get("journal_id");
    const offset = Number(params.get("text_offset") ?? 0);
    if (journal) {
      expect(params.get("include_content")).toBe("true");
      discussionReads.push({ journal, offset });
      if (failRead) return route.fulfill({ status: 409, json: { detail: "Synthetic discussion unavailable" } });
    }
    return route.fulfill({ json: { data: { ...item,
      discussion_coverage: "PARTIAL",
      discussion_history: [
        { journal_id: "journal_one", title: "Earlier saved conversation", note_revision_id: previousRevision, created_at: "2026-10-09T00:00:00Z" },
        { journal_id: "journal_two", title: "Another saved conversation", note_revision_id: revision, created_at: item.observed_at },
      ],
      discussion_content: journal ? {
        journal_id: journal,
        note_revision_id: wrongRevision ? "wrong_revision" : journal === "journal_one" ? previousRevision : revision,
        text_offset: offset, next_text_offset: offset === 0 && journal === "journal_one" ? 6000 : null,
        text: journal === "journal_two" ? "Second saved discussion body" : offset === 0 ? "First saved discussion page" : "Remaining saved discussion text",
      } : null,
    } } });
  });
  return { ...state, discussionReads, historyReads, fail: (value: boolean) => { failRead = value; }, mismatch: () => { wrongRevision = true; } };
}

test(`saved discussions read exact historical revisions on demand at 390px`, async ({ page }, testInfo) => {
  const width = 390;
  await page.setViewportSize({ width, height: 900 });
  const state = await savedDiscussions(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  expect(state.historyReads).toEqual([]);
  await page.getByText("Optional Discussion", { exact: true }).click();
  expect(state.historyReads).toEqual([]);
  await page.getByText("Saved Discussions", { exact: true }).click();
  await expect(page.getByText("Earlier saved conversation", { exact: true })).toBeVisible();
  expect(state.historyReads).toHaveLength(1);
  expect(state.discussionReads).toEqual([]);
  await page.getByRole("button", { name: "Read Saved Discussion", exact: true }).first().click();
  const reader = page.getByRole("region", { name: "Saved Discussion Text" });
  await expect(reader.getByText("First saved discussion page", { exact: true })).toBeVisible();
  await expect(reader).toContainText(previousRevision);
  await reader.getByRole("button", { name: "Continue Saved Discussion" }).click();
  await expect(reader.getByText("Remaining saved discussion text", { exact: true })).toBeVisible();
  await expect(reader.getByText("First saved discussion page", { exact: true })).toHaveCount(0);
  await reader.getByRole("button", { name: "Back to Discussion Start" }).click();
  await expect(reader.getByText("First saved discussion page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Read Saved Discussion", exact: true }).click();
  await expect(reader.getByText("Second saved discussion body", { exact: true })).toBeVisible();
  await expect(reader.getByText("First saved discussion page", { exact: true })).toHaveCount(0);
  expect(state.discussionReads).toEqual([
    { journal: "journal_one", offset: 0 }, { journal: "journal_one", offset: 6000 },
    { journal: "journal_one", offset: 0 }, { journal: "journal_two", offset: 0 },
  ]);
  expect(state.writes).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (process.env.TP_CAPTURE_NOTE_CONVERSATION === "1") {
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`note-conversation-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await page.reload();
  await expect(page.getByRole("button", { name: /^Close Note ·/ })).toBeVisible();
  await page.getByText("Optional Discussion", { exact: true }).click();
  await page.getByText("Saved Discussions", { exact: true }).click();
  await expect(reader).toHaveCount(0);
  expect(state.discussionReads).toHaveLength(4);
});

test("failed saved discussion read retries without a duplicate save and rejects mismatched source", async ({ page }) => {
  const state = await savedDiscussions(page);
  state.fail(true);
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("Optional Discussion", { exact: true }).click();
  await page.getByText("Saved Discussions", { exact: true }).click();
  await page.getByRole("button", { name: "Read Saved Discussion", exact: true }).first().click();
  await expect(page.getByText(/Saved discussion unavailable. Retry this read/)).toBeVisible();
  state.fail(false);
  await page.getByRole("button", { name: "Retry Discussion Read" }).click();
  await expect(page.getByText("First saved discussion page", { exact: true })).toBeVisible();
  state.mismatch();
  await page.getByRole("button", { name: "Continue Saved Discussion" }).click();
  await expect(page.getByText(/Saved discussion unavailable. Retry this read/)).toBeVisible();
  await expect(page.getByText("Remaining saved discussion text", { exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});


test("summary-only handoff requests cached text without claiming complete content", async ({ page }) => {
  const state = await mock(page);
  await page.route("**/api/console/api/note-desk", route => route.fulfill({ json: { data: {
    items: [{ ...item, coverage: "SUMMARY_ONLY", change: "CONTENT_UNAVAILABLE" }], has_more: false,
  } } }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => { document.documentElement.dataset.copiedRequest = value; },
    } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByRole("button", { name: "Read Private Note Text" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Review This Note in Journal" })).toHaveCount(0);
  await page.getByText("Optional Discussion", { exact: true }).click();
  await page.getByRole("button", { name: "Copy Codex Request" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-request", /read the available cached original text/);
  await expect(page.locator("html")).toHaveAttribute("data-copied-request", /not verified as the complete note/);
  await expect.poll(() => state.contentReads.length).toBe(1);
  expect(state.writes).toEqual([]);
});


test("older notes and private title searches have real paging with no URL leakage", async ({ page }) => {
  const state = await mock(page);
  const searches: Record<string, unknown>[] = [];
  await page.route("**/api/console/api/note-desk{,?*,/search}", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    if (body) { searches.push(body); expect(url.search).toBe(""); }
    const offset = body?.offset ?? Number(url.searchParams.get("offset") ?? 0);
    const providerMatch = body?.query === "clmain";
    const title = providerMatch ? "Synthetic energy note" : body ? "Private synthetic match" : offset ? "Older synthetic note" : item.title;
    const result = providerMatch
      ? { ...item, title, instrument_id: null, related_provider_codes: ["NYMEX.CLmain"] }
      : { ...item, title };
    return route.fulfill({ json: { data: { items: [result], offset, has_more: !body && offset === 0 } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Older Notes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Note · Older synthetic note", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Newer Notes", exact: true }).click();
  await expect(page.getByRole("button", { name: `Open Note · ${item.title}`, exact: true })).toBeVisible();
  await page.getByLabel("Find Saved Notes").fill("Private synthetic");
  await page.getByRole("button", { name: "Search Notes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Note · Private synthetic match", exact: true })).toBeVisible();
  expect(page.url()).not.toContain("Private");
  await page.getByLabel("Find Saved Notes").fill("clmain");
  await page.getByRole("button", { name: "Search Notes", exact: true }).click();
  const providerCard = page.getByRole("button", { name: "Open Note · Synthetic energy note" });
  await expect(providerCard).toContainText("NYMEX.CLmain");
  await providerCard.click();
  await expect(page.getByRole("link", { name: "Moomoo CLmain Contract Specs" })).toHaveAttribute(
    "href", "https://www.moomoo.com/hans/futures/CLMAIN-US/contract-specs",
  );
  await expect(page.getByRole("link", { name: "CME CL Expiration Calendar" })).toHaveAttribute(
    "href", "https://www.cmegroup.com/markets/energy/crude-oil/light-sweet-crude.calendar.html",
  );
  expect(searches).toEqual([{ query: "Private synthetic", offset: 0 }, { query: "clmain", offset: 0 }]);
  await page.getByRole("button", { name: "Clear Search", exact: true }).click();
  await expect(page.getByRole("button", { name: `Open Note · ${item.title}`, exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("Open Note reads cached original pages and opens the latest revision after sync", async ({ page }) => {
  let version = 1;
  const textReads: string[] = [];
  const writes: unknown[] = [];
  const current = () => ({ ...item, note_revision_id: `cached_revision_${version}`, version,
    coverage: "SUMMARY_ONLY", change: "CACHED_TEXT_AVAILABLE" });
  await page.route("**/api/console/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-cached-note-session-token" } });
    if (req.method() === "POST") {
      writes.push(req.postDataJSON()); version = 2;
      return route.fulfill({ json: { result: { ok: true, data: { status: "PARTIAL", warning_codes: ["MOOMOO_NOTES_REMOTE_AUTH_REQUIRED"] } } } });
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [current()], has_more: false } } });
    if (path.startsWith("/api/note-desk/")) {
      const include = url.searchParams.get("include_content") === "true";
      const offset = Number(url.searchParams.get("text_offset") ?? 0);
      if (include) textReads.push(path);
      return route.fulfill({ json: { data: { ...current(), blocks: [{ index: 0, speaker_kind: "UNATTRIBUTED", speaker_label: "Cached original", section_date: null }],
        content: include ? { block_index: 0, text_offset: offset, next_text_offset: offset === 0 ? 12 : null,
          speaker_kind: "UNATTRIBUTED", content_basis: "CACHED_LIST_TEXT", text: offset === 0 ? `Latest original revision ${version}` : "Remaining cached original text" } : null } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Open Note ·/ })).toBeVisible();
  expect(textReads).toEqual([]);
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByText("Latest original revision 1", { exact: true })).toBeVisible();
  await expect(page.getByText(/以下为已保存的缓存原文/)).toBeVisible();
  await page.getByRole("button", { name: "Continue This Section", exact: true }).click();
  await expect(page.getByText("Remaining cached original text", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review This Note in Journal" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sync Moomoo Notes", exact: true }).click();
  await expect(page.getByText(/Moomoo remote authentication is unavailable/)).toBeVisible();
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await expect(page.getByText("Latest original revision 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Latest original revision 1", { exact: true })).toHaveCount(0);
  expect(writes).toEqual([expect.objectContaining({ tool_name: "external_state_sync" })]);
});

test("note card surface opens the reader while inner content never toggles it", async ({ page }, testInfo) => {
  const state = await mock(page);
  await page.goto("/");
  const card = page.getByRole("button", { name: /^Open Note ·/ });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText("Open Note");
  expect(state.contentReads).toEqual([]);
  await card.getByText("My Moomoo thinking", { exact: true }).click();
  const close = page.getByRole("button", { name: /^Close Note ·/ });
  await expect(close).toHaveAttribute("aria-expanded", "true");
  const original = page.getByText("Synthetic private thought, not a formal judgment.", { exact: true });
  await expect(original).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("whole-note-card.png"), animations: "disabled" });
  await original.click();
  await expect(close).toHaveAttribute("aria-expanded", "true");
  await close.focus();
  await page.keyboard.press("Space");
  await expect(original).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Open Note ·/ })).toHaveAttribute("aria-expanded", "false");
  expect(state.writes).toEqual([]);
});
