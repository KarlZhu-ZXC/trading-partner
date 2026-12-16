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
  await expect(page.getByText("监控状态不可用。")).toBeVisible();
  await expect(page.getByText("已就绪", { exact: true })).toHaveCount(0);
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
  await expect(page.getByText("Schwab 需重新授权才能恢复 API 访问。")).toBeVisible();
  await expect(page.getByRole("button", { name: "手动重新授权" })).toBeEnabled();
  requiresReauthorization = false;
  await page.getByRole("button", { name: "系统页操作" }).click();
  await page.getByRole("menuitem", { name: /刷新/ }).click();
  await expect(page.getByText("上次重新授权已成功。")).toBeVisible();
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
  await expect(page.getByRole("heading", { name: "构建与数据库身份" })).toBeVisible();
  await expect(page.getByText("synthetic-local.db", { exact: true })).toBeVisible();
  expect(scans).toBe(0);
  await page.getByRole("button", { name: "读取备份库存" }).click();
  try {
    await expect(page.getByRole("status").filter({ hasText: "正在读取备份库存…" })).toBeVisible();
    await expect(page.getByText("synthetic-local.db", { exact: true })).toBeVisible();
  } finally {
    releaseScan();
  }
  await expect(page.getByText("SQLite 备份", { exact: true })).toBeVisible();
  await expect(page.getByText("7", { exact: true })).toBeVisible();
  expect(scans).toBe(1);
});

test("configured but disabled delivery stays distinct from pending, expired and failed rows", async ({ page }) => {
  const writes: string[] = [];
  let enabled = false;
  const stamp = "2026-12-10T12:00:00Z";
  await page.route("**/api/console/**", route => {
    const request = route.request();
    if (request.url().endsWith("/session")) return route.fulfill({ json: { token: "synthetic".repeat(6) } });
    if (request.method() !== "GET") {
      writes.push(request.postDataJSON().action);
      return route.fulfill({ json: { action: "notification_flush", result: { disposition: "NO_PENDING" } } });
    }
    return route.fulfill({ json: request.url().includes("/api/operations") ? {
      notifications: { enabled, configured: true, pending: 4, delivered: 1, dead_letter: 1, expired: 0 },
      outbox_entries: ["FIRST_ATTEMPT_DUE", "RETRY_SCHEDULED", "AWAITING_EXPIRY", "DEAD_LETTER"].map((state, i) => ({
        notification_id: "n" + i, source_id: "s" + i, title: "合成提醒 " + i, source_type: "MONITOR_EVENT",
        checked_at: stamp, created_at: stamp, next_attempt_at: stamp, effective_expires_at: stamp,
        status: i === 3 ? "DEAD_LETTER" : "PENDING", attempt_count: i, delivery_state: state,
      })),
    } : {} });
  });
  await page.goto("/operations");
  const send = page.getByRole("button", { name: "发送待处理通知" });
  await expect(send).toBeDisabled();
  await expect(page.getByRole("button", { name: "发送测试消息" })).toBeDisabled();
  await expect(page.getByText("发送已关闭", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "查看投递明细" }).click();
  const queue = page.locator("#notification-queue");
  await expect(queue.getByRole("heading", { name: "通知投递明细" })).toBeInViewport();
  await expect.poll(() => queue.evaluate(node => {
    const title = node.querySelector("h2, h3");
    const header = document.querySelector(".global-header");
    return !!title && !!header && title.getBoundingClientRect().top >= header.getBoundingClientRect().bottom;
  })).toBe(true);
  await queue.getByRole("button", { name: "显示编号" }).click();
  await expect(queue.getByText("通知编号 n0", { exact: true })).toBeVisible();
  const table = queue.getByRole("table", { name: "通知投递记录" });
  expect(await table.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(page.getByText(/本页仅包含其中 3 条/)).toBeVisible();
  await expect(page.getByText("待首次投递", { exact: true })).toBeVisible();
  await expect(page.getByText("等待重试", { exact: true })).toBeVisible();
  await expect(page.getByText("已超时，待标记过期", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "投递失败 1" }).click();
  await expect(page.getByText("合成提醒 0")).toHaveCount(0);
  await expect(page.getByText("合成提醒 3")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 850 });
  enabled = true;
  await page.getByRole("button", { name: "系统页操作" }).click();
  await page.getByRole("menuitem", { name: /刷新/ }).click();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByRole("dialog")).toContainText("筛选以外");
  await page.keyboard.press("Escape");
  expect(writes).toEqual([]);
  await send.click(); await page.getByRole("button", { name: "确认发送" }).click();
  await expect(page.getByText("当前没有到达投递时间的通知。")).toBeVisible();
  expect(writes).toEqual(["notification_flush"]);
});
