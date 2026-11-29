import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_synthetic_boundaries";
const olderRevision = "external_note_revision_synthetic_history";
const journalId = "journal_synthetic_attributed_history";
const at = "2026-10-22T02:00:00Z";

async function setup(page: Page, coverage = "FULL", mapped = true) {
  const note = { note_revision_id: revision, note_id: "synthetic-boundary-note", title: "Synthetic boundary note", version: 2, coverage, instrument_id: mapped ? "equity:US:SYNTH" : null, observed_at: at, change: "NEW_USER_NOTE" };
  const journalReads: string[] = [];
  const writes: Array<{ arguments: { request: Record<string, unknown> } }> = [];
  let saved = false;
  await page.route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-boundary-session-token-only" } });
    if (request.method() === "POST") {
      const body = request.postDataJSON(); writes.push(body);
      expect(path).toBe("/api/tools/invoke");
      expect(body.tool_name).toBe("research_memory_append");
      saved = true;
      return route.fulfill({ json: { result: { ok: true } } });
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [note], has_more: false } } });
    if (path.endsWith("/conclusion-receipt")) return route.fulfill({ json: { data: { note_revision_id: revision, status: saved ? "RECORDED" : "NOT_FOUND", ...(saved ? { journal_id: "journal_synthetic_saved", note_revision_id: revision } : {}) } } });
    if (path.endsWith("/history")) return route.fulfill({ json: { data: {
      note_revision_id: revision, cursor: null, scope: "INSTRUMENT", journals_status: "AVAILABLE",
      items: [
        { event_id: journalId, journal_id: journalId, note_revision_id: olderRevision, title: "Synthetic saved perspective", kind: "SAVED_DISCUSSION", at },
        { ...note, event_id: olderRevision, note_revision_id: olderRevision, title: "Synthetic older note", kind: "NOTE_REVISION", version: 1, at },
      ],
    } } });
    if (path.startsWith("/api/note-desk/")) {
      const sourceRevision = path.split("/").at(-1)!;
      const content = url.searchParams.get("include_content") === "true" && url.searchParams.get("journal_id") === journalId;
      const offset = Number(url.searchParams.get("text_offset") ?? 0);
      if (content) journalReads.push(url.search);
      return route.fulfill({ json: { data: {
        ...note, note_revision_id: sourceRevision, blocks: [], portfolio_context: { status: "UNAVAILABLE", items: [] },
        ...(content ? { discussion_content: { journal_id: journalId, note_revision_id: olderRevision, authored_by: "codex", text_offset: offset, next_text_offset: offset === 0 ? 512 : null, text: offset === 0 ? "Synthetic first source window." : "Synthetic second source window." } } : {}),
      } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  return { journalReads, writes };
}

test("summary-only notes never expose analysis or conclusion controls", async ({ page }) => {
  const state = await setup(page, "SUMMARY_ONLY");
  const reader = page.getByRole("region", { name: "Note Context", exact: true });
  await expect(reader.getByText("分析与仓位", { exact: true })).toHaveCount(0);
  await expect(reader.getByText("My Conclusion", { exact: true })).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "Read Private Note Text", exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
  expect(state.journalReads).toEqual([]);
});

test("an unmapped full note supports up to three manual assumptions and an independent saved conclusion", async ({ page }) => {
  const state = await setup(page, "FULL", false);
  await page.getByText("分析与仓位", { exact: true }).click();
  await expect(page.getByRole("button", { name: "读取技术摘要", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "读取已保存账户", exact: true })).toHaveCount(0);
  const add = page.getByRole("button", { name: "添加关键假设", exact: true });
  for (let number = 1; number <= 3; number += 1) {
    await add.click();
    await page.getByRole("textbox", { name: `关键假设 ${number}`, exact: true }).fill(`Synthetic independent assumption ${number}`);
  }
  await expect(add).toBeDisabled();
  await expect(page.getByRole("textbox", { name: /^关键假设 / })).toHaveCount(3);
  await page.getByText("My Conclusion", { exact: true }).click();
  await page.getByRole("textbox", { name: "关键假设 3", exact: true }).fill("");
  const append = page.getByRole("button", { name: "附到我的结论", exact: true });
  await expect(append).toBeDisabled();
  await page.getByRole("button", { name: "移除假设 3", exact: true }).click();
  await expect(add).toBeEnabled();
  await append.click();
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].arguments.request.related_entity_id).toBe(revision);
  expect(state.writes[0].arguments.request.body_markdown).toContain("Synthetic independent assumption 2");
  expect(state.journalReads).toEqual([]);
});

test("same-name accounts in different environments remain distinguishable when selecting a snapshot", async ({ page }) => {
  const state = await setup(page);
  const base = { account_ref: "synthetic-shared-name", provider: "schwab", currency: "USD", account_as_of: at, fetched_at: at, quantity: "0", market_value: "0", market_price: null, market_price_at: null, net_assets: "100000", cash: "30000", sellable_quantity: "0", positions_coverage: "COMPLETE" };
  await page.route("**/api/console/api/note-desk/*/position-context", route => route.fulfill({ json: { data: {
    note_revision_id: revision, instrument_id: "equity:US:SYNTH", accounts: [
      { ...base, snapshot_id: "snapshot_synthetic_real", environment: "real" },
      { ...base, snapshot_id: "snapshot_synthetic_manual", environment: "manual" },
    ],
  } } }));
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByRole("button", { name: "读取已保存账户", exact: true }).click();
  const account = page.getByRole("combobox", { name: "账户快照", exact: true });
  await expect(account.getByRole("option").filter({ hasText: "synthetic-shared-name" }).filter({ hasText: "real" })).toHaveCount(1);
  await expect(account.getByRole("option").filter({ hasText: "synthetic-shared-name" }).filter({ hasText: "manual" })).toHaveCount(1);
  await account.selectOption("snapshot_synthetic_manual");
  await expect(account).toHaveValue("snapshot_synthetic_manual");
  const preview = page.getByRole("region", { name: "仓位调整预览", exact: true });
  await expect(preview.getByRole("definition").filter({ hasText: "manual" })).toContainText("snapshot_synthetic_manual");
  expect(state.writes).toEqual([]);
});

test("history citations retain original author and exact source window while only discarded child drafts require confirmation", async ({ page }) => {
  const state = await setup(page);
  const dialogs: string[] = [];
  const dismissUnexpected = async (dialog: import("@playwright/test").Dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); };
  page.on("dialog", dismissUnexpected);
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  const parentAssumption = page.getByRole("textbox", { name: "关键假设 1", exact: true }).first();
  await parentAssumption.fill("Synthetic parent reasoning stays in place");
  await page.getByText("Thinking History", { exact: true }).click();
  const history = page.getByRole("region", { name: "Thinking History", exact: true });
  await expect(history.getByRole("button", { name: /^Read Saved Record ·/ })).toBeVisible();
  expect(state.journalReads).toEqual([]);
  await history.getByRole("button", { name: /^Read Saved Record ·/ }).click();
  await expect(history.getByText("Synthetic first source window.", { exact: true })).toBeVisible();
  await history.getByRole("button", { name: "Continue Saved Discussion", exact: true }).click();
  await expect(history.getByText("Synthetic second source window.", { exact: true })).toBeVisible();
  await history.getByRole("button", { name: "选为分析引用来源", exact: true }).click();
  await page.getByRole("combobox", { name: "已读来源", exact: true }).selectOption(`${journalId}:512`);
  await history.getByRole("button", { name: /^Close History Entry ·/ }).click();
  await expect(parentAssumption).toHaveValue("Synthetic parent reasoning stays in place");
  expect(dialogs).toEqual([]);
  expect(state.journalReads).toHaveLength(2);
  await page.getByText("My Conclusion", { exact: true }).click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const body = await page.getByRole("textbox", { name: "My Conclusion", exact: true }).inputValue();
  for (const value of ["原作者：codex", olderRevision, journalId, "文本偏移 512"]) expect(body).toContain(value);
  expect(body).not.toContain("原作者：未提供");

  await history.getByRole("button", { name: /^Open Note Version ·/ }).click();
  await history.getByText("分析与仓位", { exact: true }).click();
  await history.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await history.getByRole("textbox", { name: "关键假设 1", exact: true }).fill("Synthetic nested draft must be protected");
  await history.getByRole("button", { name: /^Close History Entry ·/ }).click();
  await expect(history.getByRole("textbox", { name: "关键假设 1", exact: true })).toHaveValue("Synthetic nested draft must be protected");
  expect(dialogs).toHaveLength(1);
  page.off("dialog", dismissUnexpected);
  page.once("dialog", dialog => dialog.accept());
  await history.getByRole("button", { name: /^Close History Entry ·/ }).click();
  await expect(history.getByRole("textbox", { name: "关键假设 1", exact: true })).toHaveCount(0);
  await expect(parentAssumption).toHaveValue("Synthetic parent reasoning stays in place");
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(parentAssumption).toHaveValue("Synthetic parent reasoning stays in place");
  expect(state.writes).toEqual([]);
});
