import { expect, test, type Page } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

type Dict = Record<string, unknown>;
const instrument = "equity:A_SHARE:000001.SZ";
const observed = "2026-10-23T11:00:00+00:00";
const limitations = [
  "CNINFO_RESERVATION_CURRENT_ONLY", "CNINFO_RESERVATION_RECENT_FOUR_PERIODS",
  "CNINFO_RESERVATION_OBSERVED_TIME_ONLY", "CNINFO_RESERVATION_REVISION_HISTORY_INCOMPLETE",
];
const item = {
  agenda_item_id: "agenda_synthetic_cninfo", version: 2, subject_id: null,
  instrument_id: instrument, status: "UPCOMING", kind: "FILING",
  title: "Synthetic Quarterly Report Appointment", fiscal_period: "2026-09-30",
  window_start: "2026-10-29T16:00:00+00:00", window_end: "2026-10-30T15:59:59.999999+00:00",
  timezone: "Asia/Shanghai", date_certainty: "ESTIMATED", source_vendor: "cninfo",
  source_type: "PROVIDER", source_reference: "https://www.cninfo.com.cn/new/commonUrl?url=data/yypl",
  source_visible_at: observed, last_verified_at: observed, recorded_at: observed,
  historical_vintage: false, limitation_codes: [], scope_reasons: ["EXPLICIT"],
};
const receipt = {
  receipt_id: "agenda_sync_synthetic_cninfo", status: "COMPLETE", as_of: observed,
  window_start: "2026-10-23T00:00:00+08:00", window_end: "2026-11-22T23:59:59+08:00",
  scope_count: 3, eligible_instrument_count: 2, succeeded_scope_count: 3, failed_scope_count: 0,
  candidate_count: 1, appended_count: 0, revised_count: 0, date_drift_count: 0, unchanged_count: 1,
  provider_results: [
    { vendor: "cninfo", scope_ref: instrument, status: "SUCCESS", candidate_count: 1, error_code: null, warning_codes: limitations },
    { vendor: "yfinance", scope_ref: "equity:US:AAPL", status: "SUCCESS", candidate_count: 0, error_code: null, warning_codes: [] },
    { vendor: "fred", scope_ref: "fred:10", status: "SUCCESS", candidate_count: 0, error_code: null, warning_codes: [] },
  ],
  limitation_codes: limitations, started_at: observed, completed_at: observed, schema_version: 1, execution_effect: false,
};

async function setup(page: Page, responses: Array<{ status?: number; data: Dict }> = [{ data: { data: receipt } }]) {
  const calls: Array<{ path: string; method: string; body: Dict | null }> = [];
  let responseIndex = 0;
  await page.route("**/api/console/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    const body = request.method() === "GET" ? null : request.postDataJSON() as Dict;
    calls.push({ path, method: request.method(), body });
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-console-session-token-for-agenda" } });
    if (path === "/api/agenda") return route.fulfill({ json: { agenda: { data: {
      items: url.searchParams.has("include_history") ? [item, { ...item, version: 1, window_start: "2026-10-28T16:00:00+00:00", window_end: "2026-10-29T15:59:59+00:00" }] : [item],
      total: 1, has_more: false,
    } } } });
    if (path === "/api/agenda/sync" && body) {
      const response = responses[responseIndex++];
      return route.fulfill({ status: response?.status ?? 200, json: response?.data ?? {} });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/agenda");
  await expect(page.getByText(item.title, { exact: true })).toBeVisible();
  return calls;
}

test("calendar derives instrument and global scope when no subject or explicit reason is present", async ({ page }) => {
  await setup(page);
  const events = [
    { ...item, scope_reasons: [] },
    { ...item, agenda_item_id: "agenda_global", title: "Synthetic global event", scope_reasons: [], instrument_id: null },
  ];
  await page.route("**/api/console/api/agenda?*", route => route.fulfill({
    json: { agenda: { data: { items: events, total: events.length, has_more: false } } },
  }));
  await page.reload();
  await expect(page.locator(`#agenda-${item.agenda_item_id} .agenda-item-grid`).getByText("标的", { exact: true })).toBeVisible();
  await expect(page.locator("#agenda-agenda_global .agenda-item-grid").getByText("全局", { exact: true })).toBeVisible();
});

async function openSync(page: Page) {
  await page.getByText("配置服务商日历同步", { exact: true }).click();
  await expect(page.getByRole("button", { name: "同步服务商日历", exact: true })).toBeVisible();
}

test("saved CNINFO provenance remains date-only across timezones; sync explicitly includes A-share, US and FRED scopes", async ({ page }) => {
  const calls = await setup(page);
  const event = page.locator(`#agenda-${item.agenda_item_id}`);
  await expect(event).toContainText("2026-10-30 （仅日期，上海时区）");
  await expect(event.getByText("首次本地观测", { exact: true }).locator("..")).toContainText(observed);
  await expect(event).toContainText("此保存版本，并非原始发布时间");
  await expect(event).toContainText("无历史版本或完整的会议修订历史。本地版本仅保留观察到的变更");
  await expect(event).toContainText(item.source_reference);
  expect(calls.filter((call) => call.method === "POST")).toEqual([]);

  await event.getByRole("button", { name: "加载版本历史" }).click();
  await event.getByText("版本历史（1）", { exact: true }).click();
  await expect(event).toContainText("2026-10-29 （仅日期，上海时区）");
  expect(calls.filter((call) => call.method === "POST")).toEqual([]);

  await openSync(page);
  await page.getByLabel("标的代码（逗号/换行分隔）", { exact: true }).fill(`${instrument}\nequity:US:AAPL`);
  await page.getByLabel("FRED 发布 ID（可重复，逗号/换行分隔）", { exact: true }).fill("10");
  await page.getByRole("button", { name: "同步服务商日历", exact: true }).click();
  await expect(page.getByText("最后同步回执", { exact: true })).toBeVisible();
  await expect(page.locator(".agenda-sync-receipt")).toContainText("CNINFO 时间戳记录本地观测，而非来源发布");
  await expect(page.locator(".agenda-sync-receipt")).toContainText(`巨潮资讯 · ${instrument} · 成功`);
  const posts = calls.filter((call) => call.method === "POST");
  expect(posts.map((call) => call.path)).toEqual(["/api/agenda/sync"]);
  expect(posts[0].body).toMatchObject({ window_days: 30, instrument_ids: [instrument, "equity:US:AAPL"], fred_release_ids: ["10"] });
  expect(posts[0].body?.idempotency_key).toEqual(expect.any(String));
  await expect(event.getByText(item.title, { exact: true })).toBeVisible();
});

test("provider failure, empty results and transport errors keep saved appointments without implying no event", async ({ page }) => {
  const failed = { ...receipt, status: "FAILED", failed_scope_count: 1, succeeded_scope_count: 0, candidate_count: 0, unchanged_count: 0,
    provider_results: [{ ...receipt.provider_results[0], status: "FAILED", candidate_count: 0, error_code: "UPSTREAM_UNAVAILABLE" }] };
  const empty = { ...receipt, candidate_count: 0, unchanged_count: 0,
    provider_results: [{ ...receipt.provider_results[0], candidate_count: 0, warning_codes: [...limitations, "CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE"] }] };
  const calls = await setup(page, [
    { data: { data: failed } }, { data: { data: empty } },
    { status: 503, data: { detail: "Synthetic calendar service unavailable" } },
  ]);
  await openSync(page);
  const sync = page.getByRole("button", { name: "同步服务商日历", exact: true });
  await sync.click();
  await expect(page.locator(".agenda-sync-receipt")).toContainText("上游数据源暂不可用");
  await expect(page.getByText(item.title, { exact: true })).toBeVisible();
  await openSync(page);
  await expect(sync).toBeEnabled();
  await sync.click();
  await expect(page.locator(".agenda-sync-receipt")).toContainText("未返回可用的巨潮资讯预约日期，未来提交的文件仍可能存在");
  await expect(page.getByText(item.title, { exact: true })).toBeVisible();
  await openSync(page);
  await expect(sync).toBeEnabled();
  await sync.click();
  await expect(page.locator(".agenda-sync-disclosure .inline-error")).toContainText("Synthetic calendar service unavailable");
  await expect(page.getByText(item.title, { exact: true })).toBeVisible();
  await expect(page.getByText(/查询为空或失败不代表没有事件/)).toBeVisible();
  expect(calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual(Array(3).fill("/api/agenda/sync"));
});

test("an explicitly separate CNINFO meeting retains its original identity and Shanghai time when revised", async ({ page }) => {
  await setup(page);
  const original = "https://static.cninfo.com.cn/finalpage/2026-10-21/1234500000.PDF";
  const revision = "https://static.cninfo.com.cn/finalpage/2026-10-24/1234500001.PDF";
  const key = `cninfo-meeting:${instrument}:1234500000`;
  const requests: Dict[] = [];
  const noticeReads: Dict[] = [];
  let saved: Dict | null = null;
  await page.route(url => url.pathname === "/api/console/api/agenda", async route => {
    if (!saved) return route.fallback();
    return route.fulfill({ json: { agenda: { data: { items: [saved], total: 1 } } } });
  });
  await page.route("**/api/console/api/tools/invoke", async route => {
    const { arguments: { request } } = route.request().postDataJSON();
    requests.push(request);
    saved = { ...item, ...request.payload, agenda_item_id: "agenda_synthetic_meeting",
      source_type: "USER_CONFIRMED", source_vendor: "USER_CONFIRMED", version: requests.length };
    return route.fulfill({ json: { result: { ok: true, data: saved } } });
  });
  await page.route("**/api/console/api/agenda/agenda_synthetic_meeting/meeting-notices/read", async route => {
    noticeReads.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: {
      start: "2026-10-21", end: "2026-11-26", observed_at: observed, truncated: false,
      notices: [
        { announcement_id: "1234500000", disclosure_date: "2026-10-21", published_at: null, source_url: original },
        { announcement_id: "1234500001", disclosure_date: "2026-10-24",
          published_at: "2026-10-24T07:52:08+08:00", source_url: revision },
      ],
      revision_review: {
        original_id: "1234500000", original_notice_number: "2026-015", original_meeting_date: "2026-11-26",
        unverified_ids: [], revisions: [
          { announcement_id: "1234500001", predecessor_id: "1234500000", notice_number: "2026-017",
            change: "postponed", previous_meeting_date: "2026-11-26", meeting_date: "2026-11-30",
            matched_by: "issuer_notice_number" },
        ],
      },
    } } });
  });
  await page.getByRole("button", { name: "创建日历事项", exact: true }).click();
  const editor = page.locator(".agenda-editor");
  await editor.getByRole("textbox", { name: "标题", exact: true }).fill("Synthetic same-name meeting");
  await editor.getByRole("combobox", { name: "类型", exact: true }).selectOption("INVESTOR_EVENT");
  await editor.getByLabel("标的代码", { exact: true }).fill(instrument);
  await editor.getByRole("combobox", { name: "时区", exact: true }).selectOption("Asia/Shanghai");
  await editor.getByRole("combobox", { name: "日期确定性", exact: true }).selectOption("CONFIRMED");
  await editor.getByLabel(/窗口开始时间$/u).fill("2026-11-26T15:00");
  await editor.getByLabel(/窗口结束$/u).fill("2026-11-26T15:00");
  await editor.getByLabel("来源引用", { exact: true }).fill(original);
  const separate = page.getByRole("checkbox", { name: "作为单独会议跟踪" });
  await expect(separate).not.toBeChecked();
  await separate.check();
  expect(requests).toEqual([]);
  await editor.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByText("Synthetic same-name meeting", { exact: true })).toBeVisible();
  expect(requests[0]).toMatchObject({ action: "CREATE", payload: {
    instrument_id: instrument, source_reference: original, upstream_event_key: key,
    timezone: "Asia/Shanghai", window_start: "2026-11-26T07:00:00.000Z",
  } });

  const savedItem = page.locator("#agenda-agenda_synthetic_meeting");
  await savedItem.getByRole("button", { name: "修订", exact: true }).click();
  await expect(editor.getByLabel(/窗口开始时间$/u)).toHaveValue("2026-11-26T15:00");
  await editor.getByLabel("来源引用", { exact: true }).fill(revision);
  await editor.getByRole("button", { name: "修订", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({ action: "REVISE", expected_version: 1, payload: {
    source_reference: revision, upstream_event_key: key, window_start: "2026-11-26T07:00:00.000Z",
  } });
  expect(noticeReads).toEqual([]);
  await savedItem.getByText(/v2/).first().waitFor();
  await savedItem.getByRole("button", { name: "复核会议通知" }).click();
  await expect(savedItem.getByRole("link", { name: "原通知 2026-015" })).toHaveAttribute("href", original);
  await expect(savedItem.getByRole("link", { name: "延期 2026-017" })).toHaveAttribute("href", revision);
  await expect(savedItem).toContainText("2026-10-21 （仅日期）");
  await expect(savedItem).toContainText("2026-10-24 07:52:08 中国时间");
  expect(noticeReads).toEqual([{ version: 2 }]);
  expect(requests).toHaveLength(2);
});
