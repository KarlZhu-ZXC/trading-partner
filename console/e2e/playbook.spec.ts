import { expect, test, type Page } from "@playwright/test";
import { syntheticPlaybookVersion } from "../dev/playbook-fixtures";
import type { PlaybookVersion } from "../app/lib/playbook";

async function mock(page: Page, interrupted?: "lost" | "mismatched") {
  const versions: PlaybookVersion[] = [];
  const requests: Record<string, unknown>[] = [];
  const receipts = new Map<string, PlaybookVersion>();
  await page.route("**/api/console/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/console", "");
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "/api/session") return json({ token: "synthetic-playbook-session-token-owner-only" });
    if (path === "/api/agent/status") return json({ enabled: false, providers: [], models: [] });
    if (path.startsWith("/api/playbook/receipts/")) {
      const request_id = path.split("/").at(-1)!;
      return json({ request_id, data: receipts.get(request_id) ?? null });
    }
    if (path === "/api/playbook/versions" && request.method() === "GET") return json({ data: {
      items: versions, as_of: "2026-11-11T00:00:00Z", offset: 0, has_more: false, unavailable_count: 0,
    } });
    if (path === "/api/playbook/versions" && request.method() === "POST") {
      const body = request.postDataJSON(); requests.push(body);
      let version = receipts.get(body.idempotency_key);
      if (!version) {
        version = { ...syntheticPlaybookVersion(), version_id: `journal_00000000-0000-7000-8000-${String(9001 + versions.length).padStart(12, "0")}`,
          title: body.title, supersedes_version_id: body.supersedes_version_id, instrument_ids: body.instrument_ids,
          snapshot: { ...syntheticPlaybookVersion().snapshot, applicability: body.applicability,
            rules: body.rules, status: body.status, authorization_note: body.authorization_note } };
        receipts.set(body.idempotency_key, version); versions.unshift(version);
      }
      if (interrupted) {
        const mode = interrupted;
        interrupted = undefined;
        if (mode === "lost") return route.abort("failed");
        return json({ request_id: body.idempotency_key, data: { ...version, title: "Different receipt title" } });
      }
      return json({ request_id: body.idempotency_key, data: version });
    }
    return json({ items: [] });
  });
  return { versions, requests };
}

async function draft(page: Page) {
  await page.getByRole("button", { name: "新建经验手册", exact: true }).click();
  await page.getByLabel("经验手册名称").fill("Synthetic reusable process");
  await page.getByLabel("适用范围").fill("Review a dated company release.");
  await page.getByLabel("规则").fill("Read the original release.\nState the invalidation condition.");
  await page.getByLabel("保存原因").fill("Owner reviewed this synthetic version.");
  await expect(page.getByRole("button", { name: "确认并保存经验手册版本", exact: true })).toBeDisabled();
  await page.getByLabel("确认此版本").check();
}

test("independent Playbook saves immutable revisions through explicit owner confirmation", async ({ page }) => {
  const api = await mock(page);
  await page.goto("/playbook");
  await draft(page);
  expect(api.requests).toHaveLength(0);
  await page.getByRole("button", { name: "确认并保存经验手册版本", exact: true }).click();
  await expect(page.getByRole("heading", { name: "经验手册版本保存", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  await page.locator("summary").filter({ hasText: "Synthetic reusable process" }).click();
  await page.getByRole("button", { name: "修订此版本", exact: true }).click();
  await page.getByLabel("规则").fill("Inspect original evidence and contrary facts.");
  await page.getByLabel("保存原因").fill("Revise after explicit owner review.");
  await page.getByLabel("确认此版本").check();
  await page.getByRole("button", { name: "确认并保存经验手册版本", exact: true }).click();
  await expect.poll(() => api.requests.length).toBe(2);
  expect(api.requests[1].supersedes_version_id).toBe(api.versions[1].version_id);
  expect(api.versions[1].snapshot.rules).toContain("Read the original release.");
  expect(api.versions[0].snapshot.rules).toEqual(["Inspect original evidence and contrary facts."]);
});

test("a lost save response recovers its exact receipt after reload without another write", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mock(page, "lost");
  await page.goto("/playbook");
  await draft(page);
  await page.getByRole("button", { name: "确认并保存经验手册版本", exact: true }).click();
  await expect(page.getByRole("heading", { name: "经验手册保存恢复", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "保存结果尚未确认" })).toBeVisible();
  const clear = page.getByRole("button", { name: "复核历史后清除恢复标记", exact: true });
  await clear.scrollIntoViewIfNeeded();
  await expect(clear).toBeInViewport({ ratio: 1 });
  const marker = await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"));
  expect(marker).toBe(api.requests[0].idempotency_key);
  await page.reload();
  await page.route("**/api/playbook/receipts/*", route => route.fulfill({
    json: { request_id: "console-playbook-00000000-0000-4000-8000-000000000002", data: api.versions[0] },
  }), { times: 1 });
  await page.getByRole("button", { name: "检查经验手册回执", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "回执无法读取。原始请求仍处于待处理状态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用已恢复的经验手册回执", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"))).toBe(marker);
  await page.getByRole("button", { name: "检查经验手册回执", exact: true }).click();
  await expect(page.getByRole("button", { name: "使用已恢复的经验手册回执", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  await page.getByRole("button", { name: "使用已恢复的经验手册回执", exact: true }).click();
  await expect(page.getByRole("heading", { name: "经验手册版本保存", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"))).toBeNull();
});

test("edited Playbook requires reconfirmation and a mismatched response preserves the request", async ({ page }) => {
  const api = await mock(page, "mismatched");
  await page.goto("/playbook");
  await draft(page);
  await page.getByLabel("经验手册名称").fill("Revised synthetic title");
  const save = page.getByRole("button", { name: "确认并保存经验手册版本", exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel("确认此版本").check();
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: "保存结果尚未确认" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "经验手册版本保存" })).toHaveCount(0);
  await page.getByRole("button", { name: "检查经验手册回执" }).click();
  await page.getByRole("button", { name: "使用已恢复的经验手册回执" }).click();
  await expect(page.getByRole("heading", { name: "经验手册版本保存" })).toBeVisible();
  expect(api.requests).toHaveLength(1);
});

test("Playbook history keeps the original cutoff when a newer version arrives between pages", async ({ page }) => {
  const api = await mock(page);
  const original = "2026-11-11T00:00:00Z", later = "2026-11-12T00:00:00Z";
  const reads: (string | null)[] = [];
  let olderReads = 0;
  await page.route("**/api/playbook/versions?*", route => {
    const query = new URL(route.request().url()).searchParams;
    const cutoff = query.get("cutoff");
    const offset = Number(query.get("offset"));
    reads.push(cutoff);
    if (offset === 100 && ++olderReads === 1) return route.fulfill({ status: 409, json: {} });
    const title = offset ? "Original second page" : cutoff || reads.length === 1 ? "Original first page" : "Refreshed first page";
    return route.fulfill({ json: { data: {
      items: [{ ...syntheticPlaybookVersion(), title }], as_of: cutoff ?? (reads.length === 1 ? original : later),
      offset, has_more: offset === 0, unavailable_count: 0,
    } } });
  });
  await page.goto("/playbook");
  await expect(page.getByText("Original first page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "后 100 条" }).click();
  await expect(page.getByText("Original first page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重试经验手册页面" }).click();
  await expect(page.getByText("Original second page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "前 100 条" }).click();
  await expect(page.getByText("Original first page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "刷新经验手册", exact: true }).click();
  await expect(page.getByText("Refreshed first page", { exact: true })).toBeVisible();
  expect(reads).toEqual([null, original, original, original, null]);
  expect(api.requests).toEqual([]);
});
