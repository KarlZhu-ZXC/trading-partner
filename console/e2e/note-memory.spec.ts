import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_00000000-0000-7000-8000-000000000001";
const olderRevision = "external_note_revision_00000000-0000-7000-8000-000000000002";
const item = { note_id: "synthetic", note_revision_id: revision, version: 2, title: "Synthetic thinking", instrument_id: "equity:US:SYNM", coverage: "FULL", observed_at: "2026-10-10T00:00:00Z", change: "NEW_USER_NOTE" };

async function setup(page: Page, withAccounts = false) {
  const writes: Record<string, unknown>[] = [];
  const privateReads: string[] = [];
  const historyReads: string[] = [];
  let saved = false;
  let failures = 0;
  let savedBody = "";
  let savedTags: string[] = [];
  await page.route("**/api/console/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-note-memory-session-token" } });
    if (req.method() === "POST") {
      expect(path).toBe("/api/tools/invoke");
      const body = req.postDataJSON(); writes.push(body);
      if (failures > 0) { failures--; return route.fulfill({ status: 500, json: { detail: "Synthetic save failure" } }); }
      saved = true; savedBody = body.arguments.request.body_markdown; savedTags = body.arguments.request.topic_tags;
      // Simulate a committed write followed by a lost HTTP response.
      return route.abort("failed");
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [item], offset: 0, has_more: false } } });
    if (path.endsWith("/conclusion-receipt")) return route.fulfill({ json: { data: {
      status: saved ? "RECORDED" : "NOT_FOUND", note_revision_id: revision,
      ...(saved ? { journal_id: "journal_synthetic", title: "Synthetic conclusion", formal_judgment_updated: false } : {}),
    } } });
    if (path.endsWith("/history")) {
      historyReads.push(path);
      return route.fulfill({ json: { data: {
        note_revision_id: revision, scope: "INSTRUMENT", instrument_id: item.instrument_id,
        cursor: null, next_cursor: null, journals_status: "AVAILABLE", coverage: "COMPLETE",
        window_start: "2026-10-01T00:00:00Z", window_end: "2026-10-10T00:00:00Z",
        items: [
          { ...item, observed_at: undefined, event_id: revision, kind: "NOTE_REVISION", at: item.observed_at },
          { event_id: "journal_synthetic", kind: "PERSONAL_CONCLUSION", journal_id: "journal_synthetic", note_revision_id: olderRevision, title: "Earlier personal conclusion", at: "2026-10-03T00:00:00Z" },
          { ...item, observed_at: undefined, note_id: "another_note", note_revision_id: olderRevision, event_id: olderRevision, title: "Earlier separate note", kind: "NOTE_REVISION", version: 1, at: "2026-10-01T00:00:00Z" },
        ],
      } } });
    }
    if (path.endsWith("/history-trades")) {
      expect(url.searchParams.get("start")).toBe("2026-10-01T00:00:00Z");
      expect(url.searchParams.get("end")).toBe("2026-10-10T00:00:00Z");
      return route.fulfill({ json: { data: { cursor: null, next_cursor: null, transactions_status: "AVAILABLE", history_coverage: "UNVERIFIED", items: [{ kind: "TRANSACTION", transaction: { instrument_id: item.instrument_id, occurred_at: "2026-10-02T00:00:00Z", side: "buy", quantity: "2", price: "12", fees: null, currency: "USD", provider: "synthetic", account_ref: "fixture-account", source_type: "SYNTHETIC" } }] } } });
    }
    if (path.startsWith("/api/note-desk/")) {
      const selected = path.split("/").at(-1);
      const include = url.searchParams.get("include_content") === "true";
      if (include) privateReads.push(req.url());
      return route.fulfill({ json: { data: { ...item, note_revision_id: selected,
        blocks: [{ index: 0, speaker_kind: "USER", speaker_label: "USER" }],
        content: include && !url.searchParams.has("journal_id") ? { block_index: 0, text_offset: 0, speaker_kind: "USER", text: "Exact historical private source" } : null,
        discussion_content: url.searchParams.has("journal_id") ? { journal_id: "journal_synthetic", note_revision_id: selected, text_offset: 0, next_text_offset: null, topic_tags: savedTags, text: savedBody || "Earlier personal conclusion body" } : null,
        portfolio_context: withAccounts ? { status: "AVAILABLE", cursor: null, positions_status: "AVAILABLE", transactions_status: "AVAILABLE", history_coverage: "UNVERIFIED", items: [{
          kind: "POSITION", provider: "schwab", account_ref: "synthetic-account", fetched_at: item.observed_at,
          position: { instrument_id: item.instrument_id, quantity: "20", average_cost: "180.00", market_value: "4200.00", currency: "USD" },
        }] } : { status: "UNMAPPED", items: [] },
      } } });
    }
    if (path === "/api/overview") return route.fulfill({ json: { scope: "notes", partial_failures: [], facts: [], priorities: [], exceptions: [] } });
    return route.fulfill({ json: {} });
  });
  return { writes, privateReads, historyReads, failNext: () => { failures++; } };
}

async function openComposer(page: Page) {
  await page.getByRole("button", { name: /^打开笔记 ·/ }).click();
  return openConclusion(page);
}

async function openConclusion(page: Page) {
  await page.getByText("我的结论", { exact: true }).first().click();
  return page.getByRole("region", { name: "Personal Conclusion" });
}

test("one sentence and optional reflection tags stay with the original note through receipt recovery", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/");
  const composer = await openComposer(page);
  await composer.locator("summary").filter({ hasText: "复盘提示" }).click();
  await composer.getByLabel("复盘问题").selectOption("reflection_next_change");
  await composer.getByLabel("情境标签").selectOption("review_without_trade");
  await composer.getByRole("textbox", { name: "我的结论" }).fill("等下一份季报验证这个假设。");
  expect(state.writes).toEqual([]);
  await composer.getByRole("button", { name: "保存我的结论" }).click();
  await expect(composer.getByText("本次结论已保存并关联到当前笔记版本。")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({ arguments: { request: { case_id: null, entry_type: "note", authored_by: "user", related_entity_id: revision,
    body_markdown: "等下一份季报验证这个假设。", topic_tags: ["personal_conclusion_v1", "reflection_next_change", "review_without_trade"] } } });
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  await composer.getByRole("button", { name: "阅读已存结论" }).click();
  await expect(composer.getByRole("region", { name: "Saved Conclusion Text" })).toContainText("下次准备改变什么？ · 没有交易");
});

test("personal conclusion has an explicit save and recovers a lost response and reload without private storage", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/");
  const composer = await openComposer(page);
  expect(state.writes).toEqual([]);
  await composer.getByLabel("我的结论").fill("Synthetic personal uncertainty, no formal Decision.");
  await composer.getByRole("button", { name: "保存我的结论", exact: true }).click();
  await expect(composer.getByText("本次结论已保存并关联到当前笔记版本。")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({ tool_name: "research_memory_append", confirmation: "research_memory_append", arguments: { request: {
    operation: "journal", case_id: null, authored_by: "user", confirmed_by: "user",
    related_entity_type: "external_note_revision", related_entity_id: revision, topic_tags: ["personal_conclusion_v1"],
  } } });
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("Synthetic personal");
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  await page.reload();
  const restored = await openConclusion(page);
  await expect(restored.getByText("本次结论已保存并关联到当前笔记版本。")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  await restored.getByRole("button", { name: "阅读已存结论", exact: true }).click();
  await expect(restored.getByRole("region", { name: "Saved Conclusion Text" })).toContainText("Synthetic personal uncertainty");
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toHaveLength(1);
  await restored.getByRole("link", { name: "从结论进入正式审阅", exact: true }).click();
  await expect(page).toHaveURL(`/decision-workbench?note_revision_id=${revision}&conclusion_id=journal_synthetic#notes`);
  expect(page.url()).not.toContain("Synthetic personal");
  expect(state.writes).toHaveLength(1);
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toHaveLength(1);
});

test("blocked browser storage does not prevent saving and recovering a personal conclusion in place", async ({ page }) => {
  await page.addInitScript(() => {
    const keyBlocked = (key: string) => {
      if (key.startsWith("note-conclusion-request:")) throw new DOMException("Storage unavailable", "SecurityError");
    };
    const original = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: {
        getItem(key: string) { keyBlocked(key); return original.getItem(key); },
        setItem(key: string, value: string) { keyBlocked(key); original.setItem(key, value); },
        removeItem(key: string) { keyBlocked(key); original.removeItem(key); },
      },
    });
  });
  const state = await setup(page);
  await page.goto("/");
  const composer = await openComposer(page);
  await expect(composer.getByText(/浏览器无法保存恢复信息/)).toBeVisible();
  await composer.getByRole("textbox", { name: "我的结论" }).fill("An unsent response can still have a saved receipt.");
  await composer.getByRole("button", { name: "保存我的结论", exact: true }).click();
  await expect(composer.getByText("本次结论已保存并关联到当前笔记版本。")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  await composer.getByRole("button", { name: "另写一条结论" }).click();
  await expect(composer.getByRole("textbox", { name: "我的结论" })).toBeEditable();
  expect(state.writes).toHaveLength(1);
});

test("unconfirmed personal save locks the draft and retries the same request", async ({ page }) => {
  const state = await setup(page); state.failNext();
  await page.goto("/");
  const composer = await openComposer(page);
  await composer.getByLabel("我的结论").fill("Keep this exact draft.");
  await composer.getByRole("button", { name: "保存我的结论", exact: true }).click();
  await expect(composer.getByText(/尚未核实保存结果/)).toBeVisible();
  await expect(composer.getByLabel("我的结论")).toHaveValue("Keep this exact draft.");
  await expect(composer.getByLabel("我的结论")).toBeDisabled();
  await page.reload();
  const restored = await openConclusion(page);
  await expect(restored.getByText(/No saved receipt found yet/)).toBeVisible();
  expect(state.writes).toHaveLength(1);
  await restored.getByLabel("我的结论").fill("A different conclusion.");
  await restored.getByRole("button", { name: "重试原结论", exact: true }).click();
  await expect(restored.getByText(/differs from the original pending conclusion/)).toBeVisible();
  expect(state.writes).toHaveLength(1);
  await restored.getByLabel("我的结论").fill("Keep this exact draft.");
  await restored.getByRole("button", { name: "重试原结论", exact: true }).click();
  await expect(restored.getByText("本次结论已保存并关联到当前笔记版本。")).toBeVisible();
  expect(state.writes).toHaveLength(2);
  expect(state.writes[1]).toEqual(state.writes[0]);
});

test("thinking history joins exact notes and records with independently requested period transactions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await setup(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^打开笔记 ·/ }).click();
  expect(state.historyReads).toEqual([]);
  await page.getByText("思考历史", { exact: true }).click();
  const history = page.getByRole("region", { name: "思考历史" });
  await expect(history.getByText("Earlier separate note", { exact: true })).toBeVisible();
  const diary = history.getByRole("region", { name: "Note Diary", exact: true });
  await expect(diary.getByRole("listitem")).toHaveCount(3);
  await expect(diary.getByRole("heading", { level: 3 })).toHaveText(["10 Oct 2026", "3 Oct 2026", "1 Oct 2026"]);
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  await history.getByRole("button", { name: /^Read Saved Record ·/ }).click();
  await expect(history.getByRole("region", { name: "Saved Conclusion Text" })).toContainText("Earlier personal conclusion body");
  expect(state.privateReads.find(url => new URL(url).searchParams.has("journal_id"))).toContain(olderRevision);
  await history.getByRole("button", { name: /^Open Note Version ·/ }).last().click();
  await expect(history.getByRole("region", { name: "笔记原文与相关记录", exact: true })).toContainText(/第 1 版 · 编辑时间未知 · 同步 10\/01,/);
  await expect(history.getByText("Exact historical private source", { exact: true })).toBeVisible();
  expect(state.privateReads.at(-1)).toContain(olderRevision);
  await history.getByRole("button", { name: "查看同期流水", exact: true }).click();
  const trades = history.getByRole("region", { name: "Transactions in This Period" });
  await expect(trades).toContainText("fixture-account");
  await expect(trades).toContainText("Fees Unavailable");
  await expect(trades).toContainText("UNVERIFIED");
  expect(state.writes).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("historical account facts stay inside the diary when desktop side panels reduce reading width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const state = await setup(page, true);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Close navigation panel", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Copilot Panel", exact: true }).click();
  await expect(page.getByRole("separator", { name: "Resize Copilot Panel" })).toBeVisible();
  await page.getByRole("button", { name: /^打开笔记 ·/ }).click();
  await page.getByText("思考历史", { exact: true }).click();
  const diary = page.getByRole("region", { name: "Note Diary", exact: true });
  await diary.getByRole("button", { name: /^Open Note Version ·/ }).first().click();
  const accounts = diary.getByRole("region", { name: "Saved Trades and Holdings", exact: true });
  await expect(accounts).toContainText("4200.00");
  await expect.poll(() => accounts.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect.poll(() => diary.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Expand Copilot Focus View", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/agent-focus-mode/);
  await expect.poll(() => diary.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(accounts).toContainText("4200.00");
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("diary pagination clears an open private entry and reload restores the newest dates", async ({ page }, testInfo) => {
  const state = await setup(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/console/api/note-desk/*/history{,?*}", route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({ json: { data: {
      note_revision_id: revision, cursor, next_cursor: cursor ? null : "older-synthetic", scope: "INSTRUMENT", journals_status: "AVAILABLE",
      items: cursor ? [{ ...item, event_id: olderRevision, kind: "NOTE_REVISION", note_revision_id: olderRevision, title: "Older synthetic diary page", at: "2026-10-01T00:00:00Z" }] : [
        { ...item, event_id: revision, kind: "NOTE_REVISION", at: item.observed_at },
        { event_id: "journal_synthetic", kind: "PERSONAL_CONCLUSION", journal_id: "journal_synthetic", note_revision_id: olderRevision, title: "Earlier personal conclusion", at: "2026-10-03T00:00:00Z" },
      ],
    } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^打开笔记 ·/ }).click();
  await page.getByText("思考历史", { exact: true }).click();
  const history = page.getByRole("region", { name: "思考历史", exact: true });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toEqual([]);
  await history.getByRole("button", { name: /^Read Saved Record ·/ }).click();
  await expect(history.getByRole("region", { name: "Saved Conclusion Text" })).toBeVisible();
  await history.getByRole("button", { name: "更早的思考", exact: true }).click();
  await expect(history.getByRole("button", { name: "Open Note Version · Older synthetic diary page", exact: true })).toBeVisible();
  await expect(history.getByRole("region", { name: "Saved Conclusion Text" })).toHaveCount(0);
  await history.getByRole("button", { name: "重新读取历史首页", exact: true }).click();
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(history.getByRole("button", { name: "Open Note Version · Older synthetic diary page", exact: true })).toHaveCount(0);
  expect(state.privateReads.filter(url => new URL(url).searchParams.has("journal_id"))).toHaveLength(1);
  expect(state.writes).toEqual([]);
  for (const theme of ["Dark", "Light"]) {
    await page.getByRole("button", { name: `${theme} Theme`, exact: true }).click();
    await history.scrollIntoViewIfNeeded();
    await testInfo.attach(`diary-${theme.toLowerCase()}`, { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  }
});

test("another tab's saved conclusion leaves the current draft and receipt independent", async ({ page, context }) => {
  const other = await context.newPage();
  const own = await setup(page), peer = await setup(other);
  await page.goto("/"); await other.goto("/");
  const draft = await openComposer(page), writer = await openComposer(other);
  await draft.getByLabel("我的结论").fill("Keep this independent draft");
  await writer.getByLabel("我的结论").fill("Synthetic second-tab conclusion");
  await writer.getByRole("button", { name: "保存我的结论" }).click();
  await expect(draft).toContainText("另一个标签页已为此版本保存结论");
  await expect(draft.getByLabel("我的结论")).toHaveValue("Keep this independent draft");
  expect(own.privateReads.filter(url => url.includes("journal_id="))).toEqual([]);
  await draft.getByRole("button", { name: "查看另一条结论" }).click();
  await expect(draft.getByRole("region", { name: "Saved Conclusion Text" })).toBeVisible();
  expect(own.writes).toHaveLength(0); expect(peer.writes).toHaveLength(1);
});
