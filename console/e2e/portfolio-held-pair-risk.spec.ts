import { expect, test } from "@playwright/test";

test("held pair correlation reads an exact saved pair on request and shows missing history", async ({ page }) => {
  const snapshot = "snapshot_pair_synthetic";
  const at = "2026-10-23T00:00:00Z";
  const first = "equity:US:SYN";
  const second = "etf:US:PAIR";
  const account = {
    snapshot_id: snapshot, account_ref: "synthetic-correlation", provider: "schwab",
    account_as_of: at, fetched_at: at, base_currency: "USD", environment: "real",
    positions: [
      { instrument_id: first, side: "long", quantity: "5", currency: "USD" },
      { instrument_id: second, side: "long", quantity: "10", currency: "USD" },
    ],
  };
  const requests: unknown[] = [];
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-held-pair-session-token" } });
    if (path === "/api/portfolio") return route.fulfill({ json: { accounts: { ok: true, data: { accounts: [account] } } } });
    if (path === "/api/portfolio/risk/held-pair") {
      const scope = route.request().postDataJSON();
      requests.push(scope);
      const complete = scope.window === 20;
      return route.fulfill({ json: { data: {
        scope, snapshot_as_of: at, execution_effect: false, correlation: complete ? "-0.92" : null,
        aligned_observations: complete ? 20 : null,
        missing_reason: complete ? null : "Both holdings require the same complete adjusted-close window",
        policy: { version: 7, system_default: false, max_absolute: "0.85", above_limit: complete ? true : null },
        market_evidence: { adjustment: "split_and_dividend_adjusted", start_date: "2026-09-24",
          end_date: "2026-10-22", calendar: "XNYS", subject: { source: "yfinance", fetched_at: at },
          benchmark: { source: "yfinance", fetched_at: at, missing_dates: complete ? [] : ["2026-10-22"] } },
      } } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#risk");
  await page.getByText("Held Pair Correlation", { exact: true }).click();
  await page.getByRole("combobox", { name: /Saved Account Snapshot/ }).selectOption(snapshot);
  await page.getByRole("combobox", { name: /First Holding/ }).selectOption(first);
  await page.getByRole("combobox", { name: /Second Holding/ }).selectOption(second);
  expect(requests).toHaveLength(0);
  const submit = page.getByRole("button", { name: "Compare Held Pair", exact: true });
  await submit.click();
  await expect(page.getByText("-0.92", { exact: true })).toBeVisible();
  await expect(page.getByText("0.85 · v7 · Above Limit", { exact: true })).toBeVisible();
  expect(requests).toEqual([{ snapshot_id: snapshot, instrument_id: first, benchmark_id: second, window: 20 }]);
  await page.getByRole("combobox", { name: "Daily Return Window", exact: true }).selectOption("60");
  await expect(page.getByText("-0.92", { exact: true })).toHaveCount(0);
  await submit.click();
  await expect(page.getByText(/Missing closes on 2026-10-22/)).toBeVisible();
  await expect(page.getByText("0.85 · v7 · Above Limit", { exact: true })).toHaveCount(0);
});

test("held liquidity opens exact turnover evidence and keeps gaps distinct from zero", async ({ page }) => {
  const at = "2026-10-23T00:00:00Z";
  const account = {
    snapshot_id: "snapshot_liquidity_synthetic", account_ref: "synthetic-liquidity",
    provider: "schwab", account_as_of: at, fetched_at: at, base_currency: "USD", environment: "real",
    positions: [{ instrument_id: "equity:US:SYN", side: "long", quantity: "5", currency: "USD" }],
  };
  const requests: unknown[] = [];
  const bookRequests: unknown[] = [];
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-held-liquidity-session-token" } });
    if (path === "/api/portfolio") return route.fulfill({ json: { accounts: { ok: true, data: { accounts: [account] } } } });
    if (path === "/api/portfolio/risk/held-order-book") {
      const scope = route.request().postDataJSON();
      bookRequests.push(scope);
      return route.fulfill({ json: { data: { scope, execution_effect: false, currency: "USD",
        book: { source: "moomoo", report: "OpenD NORMAL order book", fetched_at: at, source_as_of: null,
          spread: "0.02", bids: [["12.15", "2"], ["12.10", "1"]], asks: [["12.17", "80"], ["12.20", "90"]],
          ...(scope.sell_quantity ? { sale: {
            requested_shares: "5", displayed_shares_used: "3", unpriced_shares: "2",
            displayed_proceeds: "36.40", displayed_average_price: "12.1333333333", best_bid: "12.15",
            difference_per_share: "0.0166666667", difference_basis_points: "13.7174211248",
            levels: [["12.15", "2"], ["12.1", "1"]],
          } } : {}),
        },
      } } });
    }
    if (path === "/api/portfolio/risk/held-liquidity") {
      const scope = route.request().postDataJSON();
      requests.push(scope);
      const complete = requests.length === 1;
      return route.fulfill({ json: { data: {
        scope, snapshot_as_of: at, currency: "USD", market_value: "1000", execution_effect: false,
        participation_percent: complete ? "10" : null, above_limit: complete ? false : null,
        average_daily_turnover: complete ? "10000" : null,
        policy: { version: 3, system_default: false, limit_percent: "10" },
        gap: complete ? null : "Complete regular-session turnover could not be verified",
        market_evidence: complete ? { source: "moomoo", report: "RequestHistoryKL K_1M RTH turnover",
          fetched_at: at, sessions: [{ date: "2026-10-22", turnover: "10000" }] } : null,
      } } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#risk");
  await page.getByText("Held Position Liquidity", { exact: true }).click();
  await page.getByRole("combobox", { name: /Saved Account Snapshot/ }).selectOption(account.snapshot_id);
  await page.getByRole("combobox", { name: "Holding", exact: true }).selectOption("equity:US:SYN");
  expect(requests).toHaveLength(0);
  const submit = page.getByRole("button", { name: "Compare With Turnover", exact: true });
  await submit.click();
  await expect(page.getByText("10% · v3 · Within Limit", { exact: true })).toBeVisible();
  expect(requests).toEqual([{ snapshot_id: account.snapshot_id, instrument_id: "equity:US:SYN" }]);
  await page.getByText("Turnover by Session", { exact: true }).click();
  await expect(page.getByRole("rowheader", { name: "2026-10-22" })).toBeVisible();
  await submit.click();
  await expect(page.getByText("Complete regular-session turnover could not be verified", { exact: true })).toBeVisible();
  await expect(page.getByText("10% · v3 · Within Limit", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/1,000 USD/)).toBeVisible();
  expect(bookRequests).toHaveLength(0);
  await page.getByRole("button", { name: "Read Displayed Order Book", exact: true }).click();
  const book = page.getByRole("region", { name: "Displayed Order Book", exact: true });
  await expect(book.getByText("0.02 USD", { exact: true })).toBeVisible();
  await expect(book.getByRole("rowheader", { name: "2", exact: true })).toBeVisible();
  await expect(book.getByText("Unavailable", { exact: true })).toBeVisible();
  expect(bookRequests).toEqual([{ snapshot_id: account.snapshot_id, instrument_id: "equity:US:SYN" }]);
  const quantity = page.getByRole("textbox", { name: "Shares to Test Selling" });
  const readBook = page.getByRole("button", { name: "Read Displayed Order Book", exact: true });
  await expect(quantity).toHaveAccessibleDescription("Saved Holding: 5 shares");
  await quantity.fill("5.000000000001");
  await expect(readBook).toBeDisabled();
  await expect(page.getByText("Enter a quantity within the saved holding.")).toBeVisible();
  await page.getByRole("button", { name: "Use Saved Shares", exact: true }).click();
  await expect(quantity).toHaveValue("5");
  expect(bookRequests).toHaveLength(1);
  await expect(book).toHaveCount(0);
  await readBook.click();
  const scenario = book.getByRole("region", { name: "Displayed Sale Scenario" });
  await expect(scenario.getByText("3 of 5", { exact: true })).toBeVisible();
  await expect(scenario.getByText("36.4 USD", { exact: true })).toBeVisible();
  await expect(book.getByRole("columnheader", { name: "Shares Used" })).toBeVisible();
  expect(bookRequests[1]).toEqual({ snapshot_id: account.snapshot_id, instrument_id: "equity:US:SYN", sell_quantity: "5" });
  expect(requests).toHaveLength(2);
});

test("cross-account portfolio correlation retains sources and pairs when one holding lacks closes", async ({ page }) => {
  const at = "2026-10-23T00:00:00Z";
  const holdings = ["equity:US:ONE", "equity:US:TWO", "equity:US:THREE"];
  const identities = [
    { snapshot_id: "snapshot_portfolio_first", account_ref: "synthetic-first", provider: "schwab", environment: "real" },
    { snapshot_id: "snapshot_portfolio_second", account_ref: "synthetic-second", provider: "moomoo", environment: "real" },
    { snapshot_id: "snapshot_portfolio_unknown", account_ref: "synthetic-unknown", provider: "moomoo", environment: "real" },
  ];
  const accounts = identities.map((identity, i) => ({ ...identity, account_as_of: at,
    fetched_at: at, base_currency: "USD", positions: (i < 2 ? holdings.slice(i, i + 2) : []).map(instrument_id =>
      ({ instrument_id, side: "long", quantity: "1", currency: "USD" })) }));
  const requests: unknown[] = [];
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-held-portfolio-session-token" } });
    if (path === "/api/portfolio") return route.fulfill({ json: { accounts: { ok: true, data: { accounts } } } });
    if (path === "/api/portfolio/risk/held-portfolio") {
      const scope = route.request().postDataJSON();
      requests.push(scope);
      const selected = accounts.filter(account => scope.accounts.some(
        (identity: typeof identities[number]) => identity.snapshot_id === account.snapshot_id,
      ));
      const unknown = selected.length === 3;
      return route.fulfill({ json: { data: {
        scope, accounts: selected, currency: "USD", execution_effect: false, weighted_correlation: null,
        above_limit_pair_weight_percent: null, evaluated_pair_weight_percent: unknown ? null : "40",
        incomplete_position_snapshots: unknown ? [identities[2].snapshot_id] : [], excluded_positions: [],
        policy: { version: 4, max_absolute: "0.85", system_default: false },
        market_values: Object.fromEntries(holdings.map((id, i) => [id, i === 1 ? "200" : "100"])),
        position_sources: Object.fromEntries(holdings.map(id => [id, accounts.filter(account =>
          account.positions.some(row => row.instrument_id === id)).map(account =>
          ({ snapshot_id: account.snapshot_id, market_value: "100" }))])),
        pairs: [[0, 1], [0, 2], [1, 2]].map(([a, b]) => ({ instrument_ids: [holdings[a], holdings[b]],
          correlation: b === 1 ? "0.93" : null, above_limit: b === 1 ? true : null,
          missing_reason: b === 1 ? null : "Complete adjusted closes are required for both holdings" })),
        market_evidence: { adjustment: "split_and_dividend_adjusted", calendar: "XNYS",
          session_dates: ["2026-09-24", "2026-10-22"],
          sources: holdings.map((instrument_id, i) => ({
            instrument_id, source: "yfinance", fetched_at: at, missing_dates: i === 2 ? ["2026-10-22"] : [],
          })) },
      } } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#risk");
  await page.getByText("Portfolio Correlation", { exact: true }).click();
  for (const identity of identities.slice(0, 2)) {
    await page.getByRole("combobox", { name: "Saved Account Snapshots", exact: true }).fill(identity.snapshot_id);
    await page.getByRole("listbox", { name: "Saved Account Snapshots Suggestions" }).getByRole("option").click();
  }
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Compare Portfolio Correlation", exact: true }).click();
  await expect(page.getByText("40%", { exact: true })).toBeVisible();
  await page.getByText("Holding Pairs", { exact: true }).click();
  await expect(page.getByRole("row", { name: /ONE \/ TWO/ })).toContainText("0.93");
  await page.getByText("Holding Sources", { exact: true }).click();
  await expect(page.getByText(/Missing closes on 2026-10-22/)).toBeVisible();
  await page.getByRole("combobox", { name: "Daily Return Window", exact: true }).selectOption("60");
  await expect(page.getByText("40%", { exact: true })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Saved Account Snapshots", exact: true }).fill(identities[2].snapshot_id);
  await page.getByRole("listbox", { name: "Saved Account Snapshots Suggestions" }).getByRole("option").click();
  await page.getByRole("button", { name: "Compare Portfolio Correlation", exact: true }).click();
  await expect(page.getByText(/Holding coverage is unverified for/)).toBeVisible();
  await expect(page.getByText(/Holding coverage is unverified for/)).toContainText("Moomoo · NKNOWN");
  expect(requests).toEqual([
    { accounts: identities.slice(0, 2), market: "US", window: 20 },
    { accounts: identities, market: "US", window: 60 },
  ]);
});

test("theme exposure compares only selected holdings and shows native-currency coverage", async ({ page }) => {
  const at = "2026-10-23T00:00:00Z";
  const id = "equity:US:SYN";
  const first = { snapshot_id: "snapshot_theme_one", account_ref: "synthetic-one", provider: "schwab", environment: "real" };
  const second = { ...first, snapshot_id: "snapshot_theme_two", account_ref: "synthetic-two" };
  const accounts = [first, second].map(account => ({ ...account, account_as_of: at, fetched_at: at,
    base_currency: "USD", positions: [{ instrument_id: id, side: "long", quantity: "1", currency: "USD" }] }));
  const requests: unknown[] = [];
  await page.route("**/api/console/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-theme-exposure-session-token" } });
    if (path === "/api/portfolio") return route.fulfill({ json: { accounts: { ok: true, data: { accounts } } } });
    if (path === "/api/portfolio/risk/theme-exposure") {
      const input = route.request().postDataJSON();
      requests.push(input);
      return route.fulfill({ json: { data: {
        snapshot_ids: [first.snapshot_id, second.snapshot_id], instrument_ids: [id], execution_effect: false,
        accounts, policy: { version: 4, limit_percent: "40", is_system_default: false },
        groups: [
          { currency: "USD", selected_value: "80", denominator_value: "200", value_percent: "40.000000",
            status: "WITHIN_THRESHOLD", missing_value_instrument_ids: [], members: accounts.map(account =>
              ({ snapshot_id: account.snapshot_id, instrument_id: id, side: "long", market_value: "40" })) },
          { currency: "CNY", selected_value: "0", denominator_value: null, value_percent: null,
            status: "NOT_EVALUATED", missing_value_instrument_ids: ["equity:A_SHARE:600000"], members: [] },
        ],
      } } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  await page.goto("/portfolio#risk");
  await page.getByText("Theme Exposure Scenario", { exact: true }).click();
  const snapshots = page.getByRole("combobox", { name: "Saved Account Snapshots", exact: true });
  const choices = page.getByRole("listbox", { name: "Saved Account Snapshots Suggestions" });
  for (const account of accounts) {
    await snapshots.fill(account.snapshot_id);
    await choices.getByRole("option").click();
  }
  await page.getByRole("combobox", { name: "Theme Holdings", exact: true }).fill(id);
  await page.getByRole("option", { name: "SYN", exact: true }).click();
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Compare Theme Exposure", exact: true }).click();
  const usd = page.getByRole("region", { name: "USD Theme Exposure" });
  await expect(usd.getByText("40% · v4 · Within Limit", { exact: true })).toBeVisible();
  await usd.getByText("Selected Holding Sources", { exact: true }).click();
  await expect(usd.getByRole("rowheader", { name: "SYN · long" })).toHaveCount(2);
  const cny = page.getByRole("region", { name: "CNY Theme Exposure" });
  await expect(cny.getByText("40% · v4 · Not Evaluated", { exact: true })).toBeVisible();
  expect(requests).toEqual([{ accounts: [first, second], instrument_ids: [id] }]);
});

test("a Theme membership survives an uncertain save and can be reused by exact version", async ({ page }) => {
  const at = "2026-10-23T00:00:00Z";
  const instrument = "equity:US:SYN";
  const scope = { snapshot_id: "snapshot_membership", account_ref: "synthetic-membership", provider: "schwab", environment: "real" };
  const account = { ...scope, account_as_of: at, fetched_at: at, base_currency: "USD",
    positions: [{ instrument_id: instrument, side: "long", quantity: "1", currency: "USD" }] };
  const theme = { theme_subject_id: "case_synthetic_theme", title: "Synthetic Theme" };
  const version = { theme_subject_id: theme.theme_subject_id, version_id: "journal_synthetic_membership",
    expected_version_id: null, created_at: at, confirmed_by: "user", instrument_ids: [instrument] };
  let requestId: string | undefined;
  let saveCount = 0;
  const exposureRequests: unknown[] = [];
  await page.route("**/api/console/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-theme-membership-session-token" } });
    if (path === "/api/portfolio") return route.fulfill({ json: { accounts: { ok: true, data: { accounts: [account] } } } });
    if (path === "/api/portfolio/risk/themes") return route.fulfill({ json: { data: { items: [theme], has_more: false } } });
    if (path === `/api/portfolio/risk/themes/${theme.theme_subject_id}/membership`) {
      return route.fulfill({ json: { data: { ...theme, status: "active", current: requestId ? version : null,
        items: requestId ? [version] : [], has_more: false } } });
    }
    if (path === "/api/portfolio/risk/themes/membership") {
      saveCount++;
      const body = request.postDataJSON();
      requestId = body.request_id;
      expect(body).toEqual({ theme_subject_id: theme.theme_subject_id, expected_version_id: null,
        request_id: expect.stringMatching(/^console-theme-/), instrument_ids: [instrument], confirmed: true });
      return route.fulfill({ status: 502, json: {} });
    }
    if (path === "/api/portfolio/risk/themes/membership-receipt") {
      expect(request.postDataJSON()).toEqual({ theme_subject_id: theme.theme_subject_id,
        expected_version_id: null, request_id: requestId });
      return route.fulfill({ json: { data: { status: "RECORDED", version } } });
    }
    if (path === "/api/portfolio/risk/theme-exposure") {
      exposureRequests.push(request.postDataJSON());
      return route.fulfill({ json: { data: { snapshot_ids: [scope.snapshot_id], instrument_ids: [instrument],
        execution_effect: false, accounts: [account], groups: [], theme_membership: { ...version, unheld_instrument_ids: [] },
        policy: { version: 4, limit_percent: "40", is_system_default: false } } } });
    }
    expect(request.method()).toBe("GET");
    return route.fulfill({ json: {} });
  });
  async function openMembership() {
    await page.getByText("Theme Exposure Scenario", { exact: true }).click();
    await page.getByText("Saved Theme Membership", { exact: true }).click();
  }
  async function selectSnapshot() {
    await page.getByRole("combobox", { name: "Saved Account Snapshots", exact: true }).fill(scope.snapshot_id);
    await page.getByRole("listbox", { name: "Saved Account Snapshots Suggestions" }).getByRole("option").click();
  }
  await page.goto("/portfolio#risk");
  await openMembership();
  await selectSnapshot();
  await page.getByRole("combobox", { name: "Theme Research Subject" }).selectOption(theme.theme_subject_id);
  await page.getByRole("combobox", { name: "Membership Instruments" }).fill(instrument);
  await page.getByRole("option", { name: "SYN", exact: true }).click();
  expect(saveCount).toBe(0);
  await page.getByRole("button", { name: "Confirm and Save Membership" }).click();
  await expect(page.getByText("Save outcome is unconfirmed. Check the exact receipt.")).toBeVisible();
  await page.reload();
  await openMembership();
  await page.getByRole("button", { name: "Check Membership Save Receipt" }).click();
  await expect(page.getByText(/Membership saved/)).toBeVisible();
  expect(saveCount).toBe(1);
  await selectSnapshot();
  await page.getByRole("button", { name: "Use Saved Membership" }).click();
  await page.getByRole("button", { name: "Compare Theme Exposure" }).click();
  await expect.poll(() => exposureRequests).toEqual([{ accounts: [scope], theme_version_id: version.version_id }]);
});

test("pending buy values disclose the verified subtotal and the order missing its price", async ({ page }) => {
  await page.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    const order = { snapshot_id: "snapshot-test", instrument_id: "equity:US:SYN", remaining_quantity: "3", currency: "USD" };
    const payload = path.endsWith("/api/portfolio") ? {
      risk_check: { ok: true, data: { overall_status: "INCOMPLETE", checks: [], buy_order_valuations: [
        { ...order, provider_order_id: "known-order", limit_price: "11", value: "33", reasons: [] },
        { ...order, provider_order_id: "unknown-order", limit_price: null, value: null, reasons: ["OPEN_ORDER_PRICE_UNAVAILABLE"] },
      ] } },
    } : {};
    return route.fulfill({json:payload});
  });
  await page.goto("/portfolio#risk");
  await page.getByText("Pending Buy Order Values",{exact:true}).click();
  await expect(page.getByText("Verified buy subtotal · 33 USD")).toBeVisible();
  const unknown = page.getByRole("row").filter({hasText:"unknown-order"});
  await expect(unknown).toContainText("Limit price unavailable");
  await expect(unknown).toContainText("Unknown");
});
