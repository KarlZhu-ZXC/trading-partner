import { expect, test, type Page } from "@playwright/test";

const revision = "external_note_revision_synthetic_validation";
const instrument = "equity:US:SYNV";
const at = "2026-10-10T00:00:00Z";
const account = { snapshot_id: "snapshot_validation_fixture", account_ref: "synthetic-validation-account", provider: "synthetic", currency: "USD", account_as_of: at, fetched_at: at, quantity: "100", market_value: "10000", market_price: "100", market_price_at: at, net_assets: "100000", cash: "30000", sellable_quantity: "100", positions_coverage: "COMPLETE", warning_codes: [] };

async function setup(page: Page, failFirst = false) {
  const previews: Array<{ price: string; target_percent: string; stress_price: string | null }> = [];
  const state = { previewAccount: account, listedAccount: account };
  await page.route("**/api/console/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-position-validation-session-token" } });
    const note = { note_revision_id: revision, note_id: "synthetic-validation-note", version: 1, title: "Synthetic position validation", instrument_id: instrument, coverage: "FULL", change: "NEW_USER_NOTE", observed_at: at };
    if (req.method() === "POST") {
      expect(path).toBe(`/api/note-desk/${revision}/position-preview`);
      const body = req.postDataJSON();
      previews.push(body);
      if (failFirst && previews.length === 1) return route.fulfill({ status: 503, json: { detail: "Synthetic service unavailable" } });
      const values = { quantity: "100", weight_percent: "10", market_value: "10000", cash: "30000", stress_loss: null, stress_percent: null };
      return route.fulfill({ json: { data: {
        note_revision_id: revision, instrument_id: instrument, snapshot_id: account.snapshot_id,
        inputs: { price: body.price, target_percent: body.target_percent, stress_price: body.stress_price }, account: state.previewAccount,
        status: "CALCULATED", revalued_nav: "100000", theoretical_target_quantity: "50", theoretical_delta_quantity: "-50", theoretical_delta_value: "-5000", delta_quantity: "-50", delta_value: "-5000", stress_loss_delta: null, trade_unit: "1", trade_unit_basis: "WHOLE_SHARE_SCENARIO", warning_codes: [], execution_effect: false,
        before: values, after: { ...values, quantity: "50", weight_percent: "5", market_value: "5000", cash: "35000" },
      } } });
    }
    if (path.endsWith("/position-context")) return route.fulfill({ json: { data: { note_revision_id: revision, instrument_id: instrument, accounts: [state.listedAccount] } } });
    if (path === "/api/note-desk") return route.fulfill({ json: { data: { items: [note], offset: 0, has_more: false } } });
    if (path.startsWith("/api/note-desk/")) return route.fulfill({ json: { data: { ...note, blocks: [], portfolio_context: { status: "UNAVAILABLE", items: [] } } } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByRole("button", { name: "读取已保存账户", exact: true }).click();
  return { previews, state };
}

test("invalid position inputs remain local with linked field feedback and recover without losing other values", async ({ page }) => {
  const { previews } = await setup(page);
  const price = page.getByRole("textbox", { name: "假设成交价", exact: true });
  const target = page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true });
  const stress = page.getByRole("textbox", { name: "压力价", exact: true });
  await price.fill("-1");
  await target.fill("100.00000000000000000001");
  await stress.fill("not-a-price");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(price).toBeFocused();
  for (const field of [price, target, stress]) await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(price).toHaveAccessibleDescription(/USD[\s\S]*大于 0/);
  await expect(target).toHaveAccessibleDescription(/调整后[\s\S]*0–100%/);
  await expect(stress).toHaveAccessibleDescription(/填 0[\s\S]*有效数字/);
  expect(previews).toHaveLength(0);

  await price.fill("100");
  await expect(price).toHaveAttribute("aria-invalid", "false");
  await expect(target).toHaveValue("100.00000000000000000001");
  await expect(stress).toHaveValue("not-a-price");
  await target.fill("5");
  await stress.fill("100.00000000000000000001");
  await expect(stress).toHaveAccessibleDescription(/不能高于/);
  await page.getByRole("button", { name: "测算", exact: true }).click();
  expect(previews).toHaveLength(0);
  await stress.fill("0");
  for (const field of [price, target, stress]) await expect(field).toHaveAttribute("aria-invalid", "false");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByRole("region", { name: "仓位前后对比", exact: true })).toBeVisible();
  expect(previews).toHaveLength(1);
  expect(previews[0]).toMatchObject({ price: "100", target_percent: "5", stress_price: "0" });
});

test("service failure preserves valid inputs and snapshot for an explicit calculation retry", async ({ page }) => {
  const { previews } = await setup(page, true);
  const price = page.getByRole("textbox", { name: "假设成交价", exact: true });
  const target = page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true });
  await price.fill("100");
  await target.fill("5");
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "连接或服务异常" })).toBeVisible();
  await expect(price).toHaveValue("100");
  await expect(target).toHaveValue("5");
  await expect(page.getByRole("combobox", { name: "账户快照", exact: true })).toHaveValue(account.snapshot_id);
  await expect(price).toHaveAttribute("aria-invalid", "false");
  await expect(target).toHaveAttribute("aria-invalid", "false");
  await expect(page.getByRole("region", { name: "仓位前后对比", exact: true })).toHaveCount(0);
  expect(previews).toHaveLength(1);
  await page.getByRole("button", { name: "测算", exact: true }).click();
  await expect(page.getByRole("region", { name: "仓位前后对比", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "连接或服务异常" })).toHaveCount(0);
  expect(previews).toHaveLength(2);
  expect(previews[1]).toEqual(previews[0]);
});

test("conflicting facts under the same snapshot cannot replace the selected account or supply a new preview", async ({ page }) => {
  const { state } = await setup(page);
  const calculate = page.getByRole("button", { name: "测算", exact: true });
  const result = page.getByRole("region", { name: "仓位前后对比", exact: true });
  await page.getByRole("textbox", { name: "假设成交价", exact: true }).fill("100");
  await page.getByRole("textbox", { name: "目标仓位（占账户净资产 %）", exact: true }).fill("5");
  await calculate.click();
  await expect(result).toBeVisible();

  state.listedAccount = { ...account, cash: "99000" };
  await page.getByRole("button", { name: "重新读取已保存账户", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "重读的账户事实与已选快照不一致" })).toBeVisible();
  await expect(page.getByRole("region", { name: "仓位调整预览", exact: true })).toContainText("100000 / 30000");
  await expect(result).toBeVisible();

  state.previewAccount = state.listedAccount;
  await calculate.click();
  await expect(page.getByRole("alert").filter({ hasText: "未取得有效测算结果" })).toBeVisible();
  await expect(result).toHaveCount(0);
});
