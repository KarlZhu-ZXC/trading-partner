import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_synthetic_preview";
const instrument = "equity:US:SYNM";
const at = "2026-10-10T00:00:00Z";
const account = { snapshot_id: "snapshot_fixture", account_ref: "synthetic-account", provider: "synthetic", environment: "real", currency: "USD", account_as_of: at, fetched_at: at, quantity: "100", market_value: "10000", market_price: "100", market_price_at: at, net_assets: "100000", cash: "30000", sellable_quantity: "100", positions_coverage: "COMPLETE", warning_codes: [] };
async function setup(page: Page, delayed = false) {
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  const calls: Array<{ path: string; body: {
    snapshot_id?: string;
    tool_name?: string;
    arguments?: { request: { related_entity_id: string } };
  } }> = [];
  const sourceReads: string[] = [];
  let saved: string | null = null;
  await page.route("**/api/console/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-position-preview-session-token" } });
    const note = { note_revision_id: revision, note_id: "synthetic-note", version: 1, title: "Synthetic position thought", instrument_id: instrument, coverage: "FULL", change: "NEW_USER_NOTE", observed_at: at };
    if (req.method() === "POST") {
      const body = req.postDataJSON(); calls.push({ path, body });
      if (path.endsWith("/position-preview")) {
        if (delayed) await hold;
        return route.fulfill({ json: { data: {
        note_revision_id: revision, instrument_id: instrument, snapshot_id: account.snapshot_id, inputs: { price: body.price, target_percent: body.target_percent, stress_price: body.stress_price }, account,
        status: "CALCULATED", revalued_nav: "100000", theoretical_target_quantity: "50", theoretical_delta_quantity: "-50", theoretical_delta_value: "-5000", delta_quantity: "-50", delta_value: "-5000", stress_loss_delta: "-1000", trade_unit: "1", trade_unit_basis: "WHOLE_SHARE_SCENARIO", warning_codes: ["HISTORICAL_SNAPSHOT_HYPOTHESIS", "FEES_TAX_SLIPPAGE_NOT_INCLUDED"], execution_effect: false,
        before: { quantity: "100", weight_percent: "10", market_value: "10000", cash: "30000", stress_loss: "2000", stress_percent: "2" },
        after: { quantity: "50", weight_percent: "5", market_value: "5000", cash: "35000", stress_loss: "1000", stress_percent: "1" },
      } } });
      }
      expect(path).toBe("/api/tools/invoke");
      expect(body.tool_name).toBe("research_memory_append");
      saved = body.arguments.request.body_markdown;
      return route.abort("failed");
    }
    if (path.endsWith("/position-context")) return route.fulfill({ json: { data: { note_revision_id: revision, instrument_id: instrument, accounts: [account] } } });
    if (path.endsWith("/conclusion-receipt")) return route.fulfill({ json: { data: { note_revision_id: revision, status: saved ? "RECORDED" : "NOT_FOUND", ...(saved ? { journal_id: "journal_fixture" } : {}) } } });
    if (path.endsWith("/conclusion-snapshot")) {
      sourceReads.push(url.searchParams.get("snapshot_id") ?? "");
      expect(url.searchParams.get("journal_id")).toBe("journal_fixture");
      return route.fulfill({ json: { data: { note_revision_id: revision, journal_id: "journal_fixture",
        instrument_id: instrument, cutoff_decision_id: null, cutoff: null, account } } });
    }
    if (url.searchParams.get("journal_id") === "journal_fixture") {
      const { snapshot_id, account_ref, provider, environment, currency, account_as_of, fetched_at } = account;
      return route.fulfill({ json: { data: { note_revision_id: revision, discussion_content: {
        journal_id: "journal_fixture", note_revision_id: revision, text_offset: 0, text: saved,
        position_sources: [{ snapshot_id, account_ref, provider, environment, currency,
          account_as_of, fetched_at, instrument_id: instrument }],
      } } } });
    }
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [note], offset: 0, has_more: false } } });
    if (path.startsWith("/api/note-desk/")) return route.fulfill({ json: { data: { ...note, blocks: [], portfolio_context: { status: "UNAVAILABLE", items: [] } } } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByRole("button", { name: "读取已保存账户", exact: true }).click();
  return { calls, sourceReads, saved: () => saved, release };
}

test("position preview appends reviewed historical values to one exact-revision conclusion and restores its receipt", async ({ page }, testInfo) => {
  const state = await setup(page);
  // Filled against the actual shared field labels below; no technical fetch is required.
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true }).fill("5");
  await page.getByLabel("压力价", { exact: true }).fill("80");
  await page.route("**/api/console/api/note-desk/*/position-context", route => route.fulfill({
    json: { data: { note_revision_id: revision, instrument_id: instrument,
      accounts: [{ ...account, snapshot_id: "newer_synthetic_snapshot" }] } },
  }));
  await page.getByRole("button", { name: "重新读取已保存账户", exact: true }).click();
  const snapshots = page.getByRole("combobox", { name: "账户快照", exact: true });
  await expect(snapshots.locator("option[value=newer_synthetic_snapshot]")).toHaveCount(1);
  await expect(snapshots).toHaveValue(account.snapshot_id);
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByText("35000", { exact: false }).first()).toBeVisible();
  await page.getByRole("region", { name: "仓位调整预览", exact: true }).screenshot({ path: testInfo.outputPath("position-desktop.png") });
  await page.getByText("My Conclusion", { exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  await editor.fill("Synthetic personal reason stays first.");
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  await expect(editor).toHaveValue(/^Synthetic personal reason stays first\.[\s\S]*snapshot_fixture/);
  await expect(editor).toHaveValue(/35000/);
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  expect(state.calls.map(call => call.path)).toEqual([`/api/note-desk/${revision}/position-preview`, "/api/tools/invoke"]);
  expect(state.calls[0].body.snapshot_id).toBe(account.snapshot_id);
  expect(state.calls[1].body.arguments?.request.related_entity_id).toBe(revision);
  expect(state.saved()).toContain(at);
  await page.getByLabel("方案名称", { exact: true }).fill("Synthetic unsaved scenario name");
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(page.getByLabel("方案名称", { exact: true })).toHaveValue("Synthetic unsaved scenario name");
  await page.getByLabel("方案名称", { exact: true }).fill("");
  expect(await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage })) ).not.toMatch(/35000|Synthetic personal reason|synthetic-account/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Close Note · Synthetic position thought", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  await page.getByRole("button", { name: "Read Saved Conclusion" }).click();
  const source = page.getByRole("region", { name: "Saved Conclusion Text" });
  await expect(source).toContainText("Synthetic personal reason stays first.");
  expect(state.sourceReads).toEqual([]);
  await source.getByText("核对结论引用的账户快照", { exact: true }).click();
  await expect(source.getByText("100000 USD", { exact: true })).toBeVisible();
  expect(state.sourceReads).toEqual([account.snapshot_id]);
  expect(state.calls).toHaveLength(2);
});

test("changed preview cannot be appended until recalculated or explicitly omitted; narrow keyboard controls retain drafts", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await setup(page);
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true }).fill("5");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByText("35000", { exact: false }).first()).toBeVisible();
  await page.getByRole("region", { name: "仓位调整预览", exact: true }).screenshot({ path: testInfo.outputPath("position-narrow.png") });
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("120");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await expect(page.getByRole("button", { name: "附到我的结论", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "省略本次仓位预览", exact: true }).click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  await expect(editor).not.toHaveValue(/35000/);
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "假设成交价", exact: true })).toHaveValue("120");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(editor).toBeVisible();
});


test("late calculation is discarded after inputs change", async ({ page }) => {
  const state = await setup(page, true);
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true }).fill("5");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect.poll(() => state.calls.length).toBe(1);
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("120");
  state.release();
  await expect(page.getByRole("region", { name: "仓位前后对比", exact: true })).toHaveCount(0);
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await expect(page.getByRole("button", { name: "附到我的结论", exact: true })).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "假设成交价", exact: true })).toHaveValue("120");
});

test("independent scenarios keep one snapshot, remain available after draft changes and save an explicit preference", async ({ page }) => {
  const state = await setup(page);
  const price = page.getByRole("textbox", { name: "假设成交价", exact: true });
  const target = page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true });
  const calculate = page.getByRole("button", { name: "测算", exact: true });
  const add = page.getByRole("button", { name: "加入方案比较", exact: true });
  await price.fill("100"); await target.fill("5"); await calculate.click();
  await page.getByLabel("方案名称", { exact: true }).fill("Synthetic lower exposure"); await add.click();
  await expect(add).toBeDisabled();
  await price.fill("120"); await target.fill("8"); await calculate.click();
  await page.getByLabel("方案名称", { exact: true }).fill("Synthetic higher exposure"); await add.click();
  const comparison = page.getByRole("region", { name: "独立仓位方案比较", exact: true });
  await expect(comparison.getByRole("columnheader", { name: "Synthetic lower exposure" })).toBeVisible();
  await expect(comparison.getByRole("columnheader", { name: "Synthetic higher exposure" })).toBeVisible();
  await comparison.getByLabel("当前倾向").selectOption({ label: "2. Synthetic higher exposure" });
  await price.fill("130");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  const append = page.getByRole("button", { name: "附到我的结论", exact: true });
  await expect(append).toBeDisabled();
  await page.getByRole("button", { name: "省略本次仓位预览", exact: true }).click();
  await append.click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  await expect(editor).toHaveValue(/当前倾向：2\. Synthetic higher exposure/);
  await expect(editor).toHaveValue(/假设成交价：100[\s\S]*假设成交价：120/);
  await expect(editor).not.toHaveValue(/假设成交价：130/);
  await comparison.getByRole("button", { name: "移除方案：2. Synthetic higher exposure", exact: true }).click();
  await expect(comparison.getByLabel("当前倾向")).toHaveValue("");
  await expect(page.getByText("分析已更新，结论中的摘要尚未同步。", { exact: false })).toBeVisible();
  // The conclusion is independent editable prose: the user chooses the text to save.
  await editor.fill(""); await append.click();
  await expect(editor).toHaveValue(/当前倾向：待决定/);
  await expect(editor).not.toHaveValue(/Synthetic higher exposure/);
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  expect(state.saved()).toContain("Synthetic lower exposure");
  expect(state.calls.filter(call => call.path.endsWith("position-preview")).every(call => call.body.snapshot_id === account.snapshot_id)).toBe(true);
  expect(await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage }))).not.toMatch(/Synthetic lower exposure|Synthetic higher exposure/);
});

test("position responsibilities save as personal prose and retain unsaved edits after a saved conclusion", async ({ page }) => {
  const state = await setup(page);
  await page.getByText("长期与战术仓位职责", { exact: true }).click();
  const longTerm = page.getByRole("textbox", { name: "长期仓位职责", exact: true });
  const tactical = page.getByRole("textbox", { name: "战术仓位职责", exact: true });
  await longTerm.fill("Synthetic: hold while the underlying thesis survives; review on counterevidence.");
  await tactical.fill("Synthetic: review the temporary allocation when the declared condition ends.");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  await expect(editor).toHaveValue(/Synthetic: hold[\s\S]*Synthetic: review[\s\S]*未建立分仓账本/);
  await expect(editor).toHaveValue(new RegExp(revision));
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0].body.tool_name).toBe("research_memory_append");
  await longTerm.fill("Synthetic changed duty, not yet saved");
  await expect(page.getByText("此前结论已保存；本次分析修改尚未保存。", { exact: false })).toBeVisible();
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(longTerm).toHaveValue("Synthetic changed duty, not yet saved");
  expect(state.saved()).not.toContain("Synthetic changed duty");
  expect(await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage }))).not.toMatch(/Synthetic: hold|Synthetic: review|Synthetic changed duty/);
});


test("saving unrelated prose does not mark the analysis draft as saved", async ({ page }) => {
  await setup(page);
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await page.getByLabel("关键假设 1").fill("Synthetic assumption not appended");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("textbox", { name: "My Conclusion", exact: true }).fill("Unrelated saved prose");
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  const dialog = page.waitForEvent("dialog");
  const click = page.getByRole("button", { name: /^Close Note ·/ }).click();
  await (await dialog).dismiss(); await click;
  await expect(page.getByLabel("关键假设 1")).toHaveValue("Synthetic assumption not appended");
});

test("analysis edits flag an attached summary without rewriting prose, and edits after saving remain unsaved", async ({ page }) => {
  const state = await setup(page);
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  const assumption = page.getByLabel("关键假设 1");
  await assumption.fill("Original synthetic assumption");
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true }).fill("5");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByRole("region", { name: "仓位前后对比", exact: true })).toBeVisible();
  await page.getByText("My Conclusion", { exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  const append = page.getByRole("button", { name: "附到我的结论", exact: true });
  const outdated = page.getByText("分析已更新，结论中的摘要尚未同步。", { exact: false });
  const unsaved = page.getByText("此前结论已保存；本次分析修改尚未保存。", { exact: false });
  await editor.fill("My independent prose stays untouched.");
  await append.click();
  const original = await editor.inputValue();
  await assumption.fill("Updated synthetic assumption");
  await expect(outdated).toBeVisible();
  await expect(editor).toHaveValue(original);
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("120");
  await expect(append).toBeDisabled();
  await expect(outdated).toBeVisible();
  await expect(editor).toHaveValue(original);
  // Explicitly omitting the invalidated preview permits a new summary; the old prose is still the user's to edit.
  await page.getByRole("button", { name: "省略本次仓位预览", exact: true }).click();
  await append.click();
  await expect(outdated).toHaveCount(0);
  const updated = await editor.inputValue();
  expect(updated.startsWith(`${original}\n\n`)).toBe(true);
  expect(updated).toContain("Updated synthetic assumption");
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  await expect(unsaved).toHaveCount(0);
  await assumption.fill("Changed again after saving");
  await expect(unsaved).toBeVisible();
  expect(state.saved()).not.toContain("Changed again after saving");
  expect(state.calls.filter(call => call.path === "/api/tools/invoke")).toHaveLength(1);
  await page.getByRole("button", { name: "Write Another Conclusion", exact: true }).click();
  await expect(editor).toHaveValue("");
  await expect(outdated).toHaveCount(0);
  await expect(unsaved).toHaveCount(0);
  await append.click();
  await expect(editor).toHaveValue(/Changed again after saving/);
  expect(await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage }))).not.toMatch(/synthetic assumption|independent prose|Changed again/);
});

test("saving an older attached summary retains the unsaved warning and the exact pending request", async ({ page }) => {
  const state = await setup(page);
  let confirmReceipt = false;
  await page.route("**/api/console/api/note-desk/*/conclusion-receipt?**", route => route.fulfill({ json: { data: {
    note_revision_id: revision, status: confirmReceipt ? "RECORDED" : "NOT_FOUND", ...(confirmReceipt ? { journal_id: "journal_fixture" } : {}),
  } } }));
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await page.getByLabel("关键假设 1").fill("Assumption in the exact pending request");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  await page.getByRole("button", { name: "附到我的结论", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  const pendingBody = await editor.inputValue();
  await page.getByLabel("关键假设 1").fill("");
  await expect(page.getByText("分析已更新，结论中的摘要尚未同步。", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "附到我的结论", exact: true })).toBeDisabled();
  // The independent conclusion can still save its older text, including through receipt recovery.
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry Same Conclusion", exact: true })).toBeEnabled();
  await expect(editor).toBeDisabled();
  await expect(editor).toHaveValue(pendingBody);
  await page.getByRole("button", { name: "Retry Same Conclusion", exact: true }).click();
  await expect.poll(() => state.calls.length).toBe(2);
  expect(state.calls[1].body).toEqual(state.calls[0].body);
  // Let the retry finish its own NOT_FOUND receipt check before changing the fixture outcome.
  await expect(page.getByRole("button", { name: "Retry Same Conclusion", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Check Saved Receipt", exact: true })).toBeEnabled();
  confirmReceipt = true;
  await page.getByRole("button", { name: "Check Saved Receipt", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  await expect(page.getByText("此前结论已保存；本次分析修改尚未保存。", { exact: false })).toBeVisible();
  expect(state.saved()).toBe(pendingBody);
});

test("saving a parent conclusion preserves an open historical analysis draft", async ({ page }) => {
  await setup(page);
  await page.route("**/api/console/api/note-desk/*/history", route => route.fulfill({ json: { data: {
    note_revision_id: revision, cursor: null, next_cursor: null, scope: "INSTRUMENT", journals_status: "AVAILABLE",
    items: [{ event_id: "older-note", kind: "NOTE_REVISION", note_revision_id: "external_note_revision_older_fixture", title: "Synthetic older source", version: 1, coverage: "FULL", instrument_id: instrument, at }],
  } } }));
  await page.getByText("Thinking History", { exact: true }).click();
  await page.getByRole("button", { name: /^Open Note Version ·/ }).click();
  const history = page.getByRole("region", { name: "Thinking History", exact: true });
  await history.getByText("分析与仓位", { exact: true }).click();
  await history.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await history.getByLabel("关键假设 1").fill("Synthetic historical draft must survive");
  await page.getByText("My Conclusion", { exact: true }).first().click();
  const parent = page.getByRole("region", { name: "Personal Conclusion", exact: true }).first();
  await parent.getByLabel("My Conclusion").fill("Parent conclusion only");
  await parent.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(parent.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  await expect(history.getByLabel("关键假设 1")).toHaveValue("Synthetic historical draft must survive");
});
