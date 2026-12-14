import { expect, test } from "@playwright/test";

const fill = {
  provider: "schwab", account_ref: "sample", provider_transaction_id: "sample-fill",
  instrument_id: "equity:US:DEMO", kind: "trade", side: "buy", quantity: "4", price: "10",
  fees: null, currency: "USD", occurred_at: "2026-10-15T16:35:00Z",
};
const counts = { fill_count: 1, cash_fill_count: 0, action_count: 1, instruments: 1, by_action: { REENTER: 1 } };
const data = {
  window_start: "2026-10-09T04:00:00Z", window_end: "2026-10-15T21:00:00Z",
  prior_start: "2026-10-02T04:00:00Z", account_count: 1, current: counts, previous: counts,
  closed_cycles: 0, verified_net_cycles: 0, warning_codes: ["TRADE_WINDOW_UNVERIFIED"],
  top_instruments_by_fills: [{ instrument_id: fill.instrument_id, fills: 1, prior_fills: 1 }],
  questions: [{ scope: fill.instrument_id, code: "REENTRY", question: "Synthetic prompt" }],
  actions: [{
    ...fill, first_fill: fill, last_fill_at: fill.occurred_at, fill_count: 1, action: "REENTER",
    seconds_since_exit: 1200, cycle_status: "OPEN", fingerprint: "a".repeat(64),
  }],
};

test("activity opens independently of notes and confirms only the selected fill", async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  let fail = false;
  let saved = false;
  await page.route("**/api/console/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (route.request().method() === "POST") {
      expect(url.pathname).toMatch(/activity-review\/reasons$/);
      const body = route.request().postDataJSON();
      requests.push(body);
      if (requests.length === 1) return route.fulfill({ status: 409, json: {} });
      saved = true;
      return route.fulfill({ json: { request_id: body.request_id, scope: body.fingerprint, purpose: body.purpose, version_id: "journal_example" } });
    }
    if (!url.pathname.endsWith("/activity-review")) return route.fulfill({ json: {} });
    if (fail) return route.fulfill({ status: 400, json: {} });
    if (url.searchParams.get("days") === "1") return route.fulfill({ json: {
      ...data, actions: [], questions: [], top_instruments_by_fills: [],
      current: { ...counts, fill_count: 0, action_count: 0, by_action: {} },
    } });
    return route.fulfill({ json: saved ? { ...data, actions: [{ ...data.actions[0],
      reason: { label: "新信号", purpose: "NEW_SIGNAL", version_id: "journal_example" },
    }] } : data });
  });
  await page.goto("/?review_window=activity");
  const card = page.locator("#activity-review");
  await expect(card.getByText("Synthetic prompt", { exact: false })).toBeVisible();
  await expect(card.getByText(/回执未完整覆盖/)).toBeVisible();
  await card.getByText("DEMO · 同日再入场 · 4").click();
  await card.getByLabel("这笔成交的原因").selectOption("NEW_SIGNAL");
  await card.getByRole("button", { name: "核对原因" }).click();
  expect(requests).toHaveLength(0);
  await page.getByRole("dialog").getByRole("button", { name: "确认保存" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "重试原请求" }).click();
  await expect(card.locator("summary").getByText("新信号")).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].anchor).toEqual({ kind: "activity", provider: fill.provider,
    account_ref: fill.account_ref, provider_transaction_id: fill.provider_transaction_id });
  fail = true;
  await card.getByRole("button", { name: "刷新记录" }).click();
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(card.getByText("DEMO · 同日再入场 · 4")).toBeVisible();
  fail = false;
  await card.getByLabel("Activity Window").selectOption("1");
  await expect(card.getByText(/没有可展示/)).toBeVisible();
  await expect(card.getByText("DEMO · 同日再入场 · 4")).toHaveCount(0);
  await expect(card.getByText(/回执未完整覆盖/)).toBeVisible();
  await page.getByRole("tab", { name: "我的笔记" }).click();
  await expect(card).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

test("resume and skip keep only an opaque selection, draft import reads approved versions on demand", async ({ page }) => {
  const writes: string[] = [], reads: string[] = [];
  const versions = ["journal_activity_a", "journal_activity_b"];
  const actions = ["a", "b"].map((id, index) => ({
    ...data.actions[0], review_key: id.repeat(64), fingerprint: id.repeat(64), quantity: String(index + 4),
    provider_transaction_id: "private-fill-" + id, account_ref: "private-account",
  }));
  await page.route("**/api/console/**", route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === "POST") writes.push(url.pathname);
    if (url.pathname.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (url.pathname.endsWith("/activity-review")) return route.fulfill({ json: {
      ...data, actions, daily: { date: "2026-10-15", today: counts, yesterday: counts, unanswered: 2 },
      playbook_candidates: [{ instrument_id: fill.instrument_id, currency: "USD", action: "REENTER",
        scope: "INSTRUMENT", purpose: "经验", count: 2, versions }],
    } });
    const id = url.pathname.split("/").at(-1) ?? "";
    if (versions.includes(id)) {
      reads.push(id);
      return route.fulfill({ json: { version_id: id, applicability: "INSTRUMENT", lesson: "ADOPTED", sentence: "synthetic-" + id } });
    }
    if (url.pathname.endsWith("/playbook/versions")) return route.fulfill({ json: { data: {
      items: [], as_of: "2026-11-11T00:00:00Z", offset: 0, has_more: false, unavailable_count: 0,
    } } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/?review_window=activity");
  const card = page.locator("#activity-review");
  await card.getByText("DEMO · 同日再入场 · 4").click();
  await card.getByRole("button", { name: "暂时跳过" }).click();
  const second = card.locator('[id="review-' + "b".repeat(64) + '"]');
  await expect(second.getByText("核对原因")).toBeVisible();
  await expect(card.getByText("回看跳过的 1 条")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("tp-activity-position-v1"))).toEqual("7:" + "b".repeat(64));
  await page.reload();
  await card.getByText("从上次位置继续").click();
  await expect(second.getByText("核对原因")).toBeVisible();
  await card.getByText("标的时间线与个人经验").click();
  await card.getByText("整理为 Playbook 草稿").click();
  await expect(page.getByText("读取已采用的经验并建立草稿")).toBeVisible();
  expect(reads).toEqual([]);
  await page.getByText("读取已采用的经验并建立草稿").click();
  await expect(page.getByLabel("Rules", { exact: false }).first()).toHaveValue(versions.map(id => "synthetic-" + id).join("\n"));
  await expect(page.getByLabel("Confirm This Exact Version")).not.toBeChecked();
  expect(writes).toEqual([]);
});

test("date-bounded history stays read-only and jumps across pages without changing the fill", async ({ page }) => {
  const writes: string[] = [];
  const actions = Array.from({ length: 16 }, (_, index) => ({
    ...data.actions[0], provider_transaction_id: "fill" + index, quantity: String(index + 1),
    review_key: index.toString(16).repeat(64), fingerprint: index.toString(16).repeat(64),
  }));
  await page.route("**/api/console/**", route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === "POST") writes.push(url.pathname);
    if (url.pathname.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (!url.pathname.endsWith("/activity-review")) return route.fulfill({ json: {} });
    const past = url.searchParams.get("through") === "2026-10-15";
    return route.fulfill({ json: {
      ...data, actions, questions: [{ ...data.questions[0], question: past ? "Past scope" : "Latest scope", review_key: actions[14].review_key }],
    } });
  });
  await page.goto("/?review_window=activity");
  const card = page.locator("#activity-review");
  await expect(card.getByText(/Latest scope/)).toBeVisible();
  await card.getByLabel("截至美东日期").fill("2026-10-15");
  await expect(card.getByText(/Past scope/)).toBeVisible();
  await card.getByLabel(/问题反馈/).selectOption("attribution");
  await expect(card.getByText(/归属有误/)).toBeVisible();
  await card.getByText("恢复问题").click();
  await expect(card.getByText(/Past scope/)).toBeVisible();
  await card.getByText("定位操作").click();
  await expect(card.getByText("DEMO · 同日再入场 · 15")).toBeVisible();
  await expect(card.getByText("核对原因")).toHaveCount(0);
  await card.getByText("定位判断与计划").click();
  await expect(card.getByRole("group", { name: "判断与计划依据" })).toBeFocused();
  await card.getByText("定位交易周期").click();
  await expect(card.getByRole("group", { name: "交易周期依据" })).toBeFocused();
  await page.reload();
  await expect(card.getByLabel("截至美东日期")).toHaveValue("2026-10-15");
  await card.getByText("从上次位置继续").click();
  await expect(card.getByText("DEMO · 同日再入场 · 15")).toBeVisible();
  await expect(card.getByText("核对原因")).toHaveCount(0);
  await card.getByRole("button", { name: "返回最新" }).click();
  await expect(card.getByText(/Latest scope/)).toBeVisible();
  await card.getByText("定位操作").click();
  await card.getByLabel("这笔成交的原因").selectOption("NEW_SIGNAL");
  await card.getByText("补充原因与经验").click();
  await card.getByLabel("经验状态").selectOption("ADOPTED");
  await expect(card.getByText("核对原因")).toBeDisabled();
  await card.getByLabel("经验适用范围").selectOption("ACCOUNT");
  await card.getByLabel("一句话记录").fill("Synthetic private text");
  await card.getByText("核对原因").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/fill14/)).toBeVisible();
  await expect(dialog.getByText("Synthetic private text")).toBeVisible();
  expect(writes).toEqual([]);
});

test("prompt feedback follows the evidence version across open tabs and cohorts keep account scope", async ({ context, page }) => {
  let version = "1";
  const review_key = "b".repeat(64);
  const trend = { groups: 6, fills: 6, with_reason: 0, known_path: 6, purposes: {}, roles: {}, plan: {} };
  const part = { groups: 6, actions: { OPEN: 6 }, process: { UNKNOWN: 6 }, plan: { NO_PLAN: 6 } };
  await context.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (!path.endsWith("/activity-review")) return route.fulfill({ json: {} });
    return route.fulfill({ json: { ...data, actions: [{ ...data.actions[0], review_key }],
      questions: [{ ...data.questions[0], review_key, evidence_version: version.repeat(64) }],
      studies: { current: trend, previous: trend, weeks: [], months: [], paths: {}, process: [], reentries: [], funds: [], accounts: [],
        cohorts: [
          { provider: "schwab", account_ref: "sample", currency: "USD", current: part, previous: null, sample_keys: [review_key] },
          { provider: "schwab", account_ref: "former", currency: "USD", previous: part, current: null, sample_keys: [] },
        ] },
    } });
  });
  await page.goto("/?review_window=activity");
  await page.getByLabel(/问题反馈/).selectOption("answered");
  const other = await context.newPage();
  await other.goto("/?review_window=activity");
  await expect(other.getByText(/已经回答 ·/)).toBeVisible();
  await other.getByText("恢复问题").click();
  await expect(page.getByLabel(/问题反馈/)).toBeVisible();
  await page.getByLabel(/问题反馈/).selectOption("later");
  await expect(other.getByText(/稍后再看 ·/)).toBeVisible();
  version = "2";
  await other.reload();
  await expect(other.getByLabel(/问题反馈/)).toBeVisible();
  await expect(page.getByText(/稍后再看 ·/)).toBeVisible();
  await other.getByText("行为变化与样本").click();
  await expect(other.getByText(/暂不推断趋势/)).toBeVisible();
  await other.getByText("按账户与币种核对").click();
  await expect(other.getByText(/无可比记录/)).toHaveCount(2);
  await other.getByText("定位本期样本 1").click();
  await expect(other.getByText("这笔成交的原因")).toBeVisible();
  await other.close();
});

test("versioned review pages keep private drafts in memory and refuse mixed revisions", async ({ page }) => {
  const version = "c".repeat(64);
  const actions = Array.from({ length: 14 }, (_, index) => ({
    ...data.actions[0], provider_transaction_id: "item" + index, quantity: String(index + 1),
    review_key: index.toString(16).repeat(64), fingerprint: index.toString(16).repeat(64),
    prior_note: { coverage: "PARTIAL", owner_terms: [], observed_at: fill.occurred_at,
      version: 1, language: [{ term: "ADD", mode: "OBSERVATION" }, { term: "REDUCE", mode: "QUESTION" }] },
  }));
  const reads: string[] = [];
  const writes: string[] = [];
  let changed = false;
  await page.route("**/api/console/**", route => {
    const req = route.request();
    const { pathname, searchParams: query } = new URL(req.url());
    if (req.method() === "POST") writes.push(pathname);
    if (pathname.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (pathname.includes("/activity-review/position/")) {
      expect(query.get("page_version")).toEqual(version);
      const key = pathname.split("/").at(-1);
      const index = actions.findIndex(row => row.review_key === key);
      return changed ? route.fulfill({ status: 409, json: {} }) :
        route.fulfill({ json: { page_version: version, review_key: key, index: index < 0 ? null : index } });
    }
    if (!pathname.endsWith("/activity-review")) return route.fulfill({ json: {} });
    const view = query.get("view") ?? "review";
    reads.push(view);
    if (view === "timeline" || view === "cash" || query.has("offset")) {
      expect(query.get("page_version")).toEqual(version);
      if (changed) return route.fulfill({ status: 409, json: {} });
      if (view === "timeline") return route.fulfill({ json: { page_version: version, actions } });
      const cash = { ...actions[0], instrument_id: "etf:US:SGOV", cash_management: true, review_key: "e".repeat(64) };
      return route.fulfill({ json: { page_version: version, offset: Number(query.get("offset")),
        actions: view === "cash" ? [cash] : actions.slice(12) } });
    }
    expect(query.get("page_size")).toEqual("12");
    return route.fulfill({ json: {
      ...data, page_version: version, active_count: actions.length, cash_count: 1,
      actions: actions.slice(0, 12), questions: [{ ...data.questions[0], review_key: actions[13].review_key }],
    } });
  });
  await page.goto("/?review_window=activity");
  const card = page.locator("#activity-review");
  await card.getByText("DEMO · 同日再入场 · 1", { exact: true }).click();
  await expect(card.getByText("加仓 · 观察或分析")).toBeVisible();
  await expect(card.getByText("减仓 · 提问")).toBeVisible();
  expect(reads).toEqual(["review"]);
  await card.getByLabel("这笔成交的原因").selectOption("RETRY");
  await card.getByText("补充原因与经验").click();
  await card.getByLabel("一句话记录").fill("do-not-store");
  await card.getByText("定位操作").click();
  await expect(card.getByText("DEMO · 同日再入场 · 14", { exact: true })).toBeVisible();
  await expect(card.getByLabel("这笔成交的原因")).toHaveValue("");
  await card.getByText("返回原位置").click();
  await expect(card.getByLabel("这笔成交的原因")).toHaveValue("RETRY");
  await card.getByText("补充原因与经验").click();
  await expect(card.getByLabel("一句话记录")).toHaveValue("do-not-store");
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain("do-not-store");
  await card.getByText("放弃草稿", { exact: true }).click();
  await card.getByText("DEMO · 同日再入场 · 1", { exact: true }).click();
  await card.getByText("DEMO · 同日再入场 · 12", { exact: true }).click();
  await card.getByText("下一条", { exact: true }).click();
  const heading = card.getByText("DEMO · 同日再入场 · 13", { exact: true });
  await expect(heading).toBeInViewport();
  const summary = card.locator("summary").filter({ has: page.getByText("DEMO · 同日再入场 · 13", { exact: true }) });
  await expect(summary).toBeFocused();
  await expect.poll(async () => {
    const bar = await page.locator(".global-header").boundingBox();
    const title = await heading.boundingBox();
    return Boolean(bar && title && title.y >= bar.y + bar.height);
  }).toBe(true);
  await card.getByText("上一条", { exact: true }).click();
  await expect(card.getByText("DEMO · 同日再入场 · 12", { exact: true })).toBeVisible();
  await card.getByText("现金管理", { exact: true }).click();
  await expect(card.getByText(/SGOV ·/)).toBeVisible();
  await card.getByText("标的时间线与个人经验").click();
  await expect(card.getByLabel("查看标的")).toBeVisible();
  expect(reads).toContain("timeline");
  changed = true;
  await card.getByText("定位操作").click();
  await expect(card.getByText("重新读取首页")).toBeVisible();
  await expect(card.getByText("DEMO · 同日再入场 · 14", { exact: true })).toHaveCount(0);
  await card.getByText("重新读取首页").click();
  await expect(card.getByText("DEMO · 同日再入场 · 1", { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test("a lost response can be checked after reload without resubmission or persisting private fields", async ({ page }) => {
  let submissions = 0;
  let match = false;
  await page.route("**/api/console/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(5) } });
    if (path.endsWith("/activity-review")) return route.fulfill({ json: data });
    if (path.endsWith("/reasons")) {
      submissions++;
      return route.abort();
    }
    if (path.includes("/receipts/")) return route.fulfill({ json: {
      version_id: "journal_receipt", digest: match ? path.split("/").at(-1) : "f".repeat(64),
      recorded_at: fill.occurred_at, has_sentence: true,
    } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/?review_window=activity");
  const card = page.locator("#activity-review");
  await card.getByText("DEMO · 同日再入场 · 4").click();
  await card.getByLabel("这笔成交的原因").selectOption("TACTICAL");
  await card.getByText("补充原因与经验").click();
  await card.getByLabel("一句话记录").fill("synthetic private field");
  await card.getByRole("button", { name: "核对原因" }).click();
  await page.getByRole("dialog").getByText("确认保存").click();
  await expect(page.getByText("重试原请求")).toBeVisible();
  const pending = await page.evaluate(() => sessionStorage.getItem("tp-activity-recovery-v1"));
  expect(JSON.parse(pending!)).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
  page.on("dialog", async dialog => { await dialog.accept(); });
  await page.reload();
  await expect(card.getByText("再次查询回执")).toBeVisible();
  await expect(card.getByText(/journal_receipt/)).toHaveCount(0);
  match = true;
  await card.getByText("再次查询回执").click();
  await expect(card.getByText(/已找到原请求的保存回执/)).toBeVisible();
  await card.getByText("移除核对提示").click();
  await expect(card.getByText("成交原因保存回执")).toHaveCount(0);
  expect(submissions).toBe(1);
});
