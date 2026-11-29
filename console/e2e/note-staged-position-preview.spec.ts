import { expect, test } from "@playwright/test";
import type { StageInput } from "../app/lib/note-staged-position-preview";

test("ordered stages retain failed inputs, invalidate changed results and save only explicitly reviewed exact-note prose", async ({ page }) => {
  const revision = "external_note_revision_synthetic_staged";
  const instrument = "equity:US:SYNST";
  const at = "2026-10-10T00:00:00Z";
  const account = { snapshot_id: "snapshot_staged_synthetic", account_ref: "synthetic-staged-account", provider: "synthetic", environment: "real", currency: "USD", account_as_of: at, fetched_at: at, quantity: "100", market_value: "10000", net_assets: "100000", cash: "30000", sellable_quantity: "100", positions_coverage: "COMPLETE", market_price: "100", market_price_at: at };
  const calls: Array<{ path: string; body: { stages?: StageInput[] } }> = [];
  const accountReads: (string | null)[] = [];
  let saved = "";
  await page.route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    const note = { note_revision_id: revision, note_id: "synthetic-staged-note", version: 1, title: "Synthetic staged thought", instrument_id: instrument, coverage: "FULL", change: "NEW_USER_NOTE", observed_at: at };
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-staged-session-token-for-browser-fixture" } });
    if (request.method() === "POST") {
      const body = request.postDataJSON(); calls.push({ path, body });
      if (path.endsWith("/staged-position-preview")) {
        if (calls.length === 1) return route.fulfill({ status: 503, json: { detail: "Synthetic unavailable" } });
        const first = { quantity: "100", weight_percent: "10", market_value: "10000", cash: "30000", remaining_value: "90000", stress_loss: null, stress_percent: null };
        const next = { quantity: "150", weight_percent: "15", market_value: "15000", cash: "25000", remaining_value: "85000", stress_loss: null, stress_percent: null };
        const last = { quantity: "43", weight_percent: "5.0097", market_value: "5160", cash: "37840", remaining_value: "97840", stress_loss: "5160", stress_percent: "5.0097" };
        return route.fulfill({ json: { data: {
          note_revision_id: revision, instrument_id: instrument, snapshot_id: account.snapshot_id, account, status: "CALCULATED", execution_effect: false, basis: "ORDERED_ONE_ACCOUNT_HYPOTHETICAL_STAGES", total_delta_value: "-7840", final_quantity: "43", final_cash: "37840", warning_codes: ["NEW_SHARES_NOT_ASSUMED_SETTLED"],
          stages: body.stages.map((inputs: StageInput, index: number) => ({ index: index + 1, inputs, status: "CALCULATED", before: index ? { ...next, market_value: "18000" } : first, after: index ? last : next, revalued_nav: index ? "103000" : "100000", theoretical_target_quantity: index ? "42.916666" : "150", theoretical_delta_quantity: index ? "-107.083333" : "50", theoretical_delta_value: index ? "-12850" : "5000", delta_quantity: index ? "-107" : "50", delta_value: index ? "-12840" : "5000", total_delta_value: index ? "-7840" : "5000", cash_deficit: "0", original_sellable_remaining: index ? "0" : "100", trade_unit: "1", trade_unit_basis: "US_STANDARD_WHOLE_SHARE_SIMULATION", warning_codes: index ? ["EXCEEDS_SELLABLE_QUANTITY"] : [] })),
        } } });
      }
      expect(path).toBe("/api/tools/invoke");
      expect(body.tool_name).toBe("research_memory_append");
      expect(body.arguments.request.related_entity_id).toBe(revision);
      saved = body.arguments.request.body_markdown;
      return route.abort("failed");
    }
    if (path.endsWith("/position-context")) {
      const through = url.searchParams.get("through");
      accountReads.push(through);
      return route.fulfill({ json: { data: { note_revision_id: revision, instrument_id: instrument, currency: "USD", as_of: at,
        execution_effect: false, ...(through ? { through, accounts: [account] } : {
          accounts: [{ ...account, snapshot_id: "snapshot_staged_latest", account_as_of: "2026-10-12T00:00:00Z" }],
        }),
      } } });
    }
    if (path.endsWith("/conclusion-receipt")) return route.fulfill({ json: { data: { note_revision_id: revision, status: saved ? "RECORDED" : "NOT_FOUND", ...(saved ? { journal_id: "journal_staged_synthetic" } : {}) } } });
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [note], offset: 0, has_more: false } } });
    if (path.startsWith("/api/note-desk/")) return route.fulfill({ json: { data: { ...note, blocks: [], portfolio_context: { status: "UNAVAILABLE", items: [] } } } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByText("顺序分阶段假设（A3）", { exact: true }).click();
  const through = page.getByLabel("分阶段账户快照截止日 (UTC)", { exact: true });
  await through.fill("2026-10-10");
  await page.getByRole("button", { name: "读取分阶段账户快照", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "分阶段账户快照", exact: true })).toHaveValue(account.snapshot_id);
  await page.getByRole("textbox", { name: "阶段 1 假设价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "阶段 1 目标仓位 %", exact: true }).fill("15");
  await page.getByRole("textbox", { name: "阶段 1 用户条件", exact: true }).fill("Synthetic first-stage condition");
  await page.getByRole("button", { name: "添加下一阶段", exact: true }).click();
  await page.getByRole("textbox", { name: "阶段 2 假设价", exact: true }).fill("120");
  await page.getByRole("textbox", { name: "阶段 2 目标仓位 %", exact: true }).fill("5");
  await page.getByRole("textbox", { name: "阶段 2 压力价", exact: true }).fill("0");
  await page.getByRole("textbox", { name: "阶段 2 用户条件", exact: true }).fill("Synthetic second-stage condition");
  await through.fill("");
  await page.getByRole("button", { name: "读取分阶段账户快照", exact: true }).click();
  await expect(page.locator('option[value="snapshot_staged_latest"]')).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "分阶段账户快照", exact: true })).toHaveValue(account.snapshot_id);
  expect(accountReads).toEqual(["2026-10-10", null]);
  await page.getByRole("button", { name: "测算顺序阶段", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "未取得匹配" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "阶段 2 假设价", exact: true })).toHaveValue("120");
  await expect(page.getByRole("combobox", { name: "分阶段账户快照", exact: true })).toHaveValue(account.snapshot_id);
  await page.getByText("My Conclusion", { exact: true }).first().click();
  const append = page.getByRole("button", { name: "附到我的结论", exact: true });
  await expect(append).toBeDisabled();
  await page.getByRole("button", { name: "测算顺序阶段", exact: true }).click();
  await expect(page.getByRole("region", { name: "分阶段测算结果", exact: true })).toBeVisible();
  expect(calls[1].body).toEqual(calls[0].body);
  expect(calls[1].body.stages?.map(stage => stage.stress_price)).toEqual([null, "0"]);
  await append.click();
  const editor = page.getByRole("textbox", { name: "My Conclusion", exact: true });
  await expect(editor).toHaveValue(/原始净资产：100000[\s\S]*阶段 1[\s\S]*阶段 2[\s\S]*37840/);
  await page.getByRole("textbox", { name: "阶段 2 用户条件", exact: true }).fill("Synthetic changed condition");
  await expect(append).toBeDisabled();
  await expect(page.getByRole("region", { name: "分阶段测算结果", exact: true })).toHaveCount(0);
  await expect(page.getByText("分析已更新，结论中的摘要尚未同步。", { exact: false })).toBeVisible();
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: /^Close Note ·/ }).click();
  await expect(page.getByRole("textbox", { name: "阶段 2 用户条件", exact: true })).toHaveValue("Synthetic changed condition");
  await page.getByRole("button", { name: "测算顺序阶段", exact: true }).click();
  await expect(append).toBeEnabled();
  await editor.fill("Synthetic reviewed staged scenario");
  await append.click();
  await page.getByRole("button", { name: "Save My Conclusion", exact: true }).click();
  await expect(page.getByText("Your conclusion is saved for this note version.")).toBeVisible();
  expect(saved).toContain("Synthetic changed condition");
  expect(saved).toContain(account.snapshot_id);
  expect(calls.filter(call => call.path === "/api/tools/invoke")).toHaveLength(1);
  expect(await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage }))).not.toMatch(/Synthetic changed condition|37840|synthetic-staged-account/);
});
