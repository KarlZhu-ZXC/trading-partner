import { expect, test } from "@playwright/test";

test("health summary distinguishes missing scheduler reads from successful recovery", async ({ page }) => {
  const writes: string[] = [];
  await page.route("**/api/console/**", route => {
    if (route.request().method() !== "GET") writes.push(route.request().method());
    return route.fulfill({ json: new URL(route.request().url()).pathname.endsWith("/operations") ? {
      runtime_identity: { python_source_changed_since_start: true, schema_compatible: false },
      health: { ok: true, data: { data_quality: { account_snapshots: [{ age_seconds: 7200 }],
        issues: [{ code: "STALE_FACTS", scope: "monitor", automatic_recovery_expected: true }] } } },
      unavailable: ["monitor_read"], notifications: { configured: true, dead_letter: 2 },
    } : {} });
  });
  await page.goto("/operations");
  await expect(page.getByText(/启动后源码已变动/)).toBeVisible();
  await expect(page.getByText("迁移版本不匹配")).toBeVisible();
  await expect(page.getByText("最旧快照 120 分钟前")).toBeVisible();
  await expect(page.getByText(/投递失败待处理 2 条/)).toBeVisible();
  await expect(page.getByText("Monitor status unavailable.")).toBeVisible();
  await expect(page.getByText("READY", { exact: true })).toHaveCount(0);
  await page.getByText("查看异常和恢复依据").click();
  await expect(page.getByText(/预计自动恢复，仍需后续回执/)).toBeVisible();
  expect(writes).toEqual([]);
});

test("Operations refreshes current Schwab health independently of the last successful flow", async ({ page }) => {
  let requiresReauthorization = true;
  const writes: string[] = [];
  await page.route("**/api/console/**", async route => {
    const request = route.request();
    if (request.method() !== "GET") writes.push(request.method());
    if (new URL(request.url()).pathname.endsWith("/api/schwab/oauth")) {
      return route.fulfill({ json: {
        configured: true,
        flow: { state: "SUCCEEDED" },
        token_health: {
          state: requiresReauthorization ? "REAUTH_REQUIRED" : "VALID",
          action_required: requiresReauthorization,
        },
      } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/operations");
  await expect(page.getByText("Schwab requires reauthorization to resume API access.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reauthorize Manually" })).toBeEnabled();
  requiresReauthorization = false;
  await page.getByRole("button", { name: "Operations Page Actions" }).click();
  await page.getByRole("menuitem", { name: /Refresh/ }).click();
  await expect(page.getByText("The last reauthorization completed successfully.")).toBeVisible();
  expect(writes).toEqual([]);
});

test("Operations loads local status before an explicitly requested backup scan", async ({ page }) => {
  let scans = 0;
  let releaseScan = () => {};
  const scan = new Promise<void>(resolve => { releaseScan = resolve; });
  await page.route("**/api/console/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/api/operations")) {
      expect(url.searchParams.get("include_backups")).toBe("false");
      return route.fulfill({ json: { runtime_identity: { schema_compatible: true }, maintenance: {
        database_filename: "synthetic-local.db", database_bytes: 1024, backup_files: null,
      } } });
    }
    if (url.pathname.endsWith("/api/maintenance/backups")) {
      scans++;
      await scan;
      return route.fulfill({ json: { data: { backup_files: 7, latest_backup_at: "2026-11-12T09:00:00Z" } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/operations");
  await expect(page.getByRole("heading", { name: "Build & Database Identity" })).toBeVisible();
  await expect(page.getByText("synthetic-local.db", { exact: true })).toBeVisible();
  expect(scans).toBe(0);
  await page.getByRole("button", { name: "Read Backup Inventory" }).click();
  try {
    await expect(page.getByRole("status").filter({ hasText: "Reading backup inventory" })).toBeVisible();
    await expect(page.getByText("synthetic-local.db", { exact: true })).toBeVisible();
  } finally {
    releaseScan();
  }
  await expect(page.getByText("SQLite Backups", { exact: true })).toBeVisible();
  await expect(page.getByText("7", { exact: true })).toBeVisible();
  expect(scans).toBe(1);
});
