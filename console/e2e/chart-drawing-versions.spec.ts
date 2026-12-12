import { expect, test, type Page } from "@playwright/test";
import { syntheticTechnicalChartScene } from "../dev/chart-fixtures";

const INSTRUMENT = "equity:US:TTWO";
function snapshot() {
  const scene = syntheticTechnicalChartScene();
  return { ...scene, as_of: scene.bars.at(-1)!.timestamp, algorithm_version: "tp_technical_v3",
    fetched_at: "2026-10-22T20:00:00Z", freshness: "stale",
    sources: [{ name: "Synthetic verified source", retrieved_at: "2026-10-22T20:00:00Z" }],
    warnings: [{ code: "TECHNICAL_DATA_NOT_FRESH", message: "Synthetic older source" }] };
}
async function setup(page: Page, loseFirstResponse = false) {
  const writes: Record<string, unknown>[] = [];
  const versions: Array<Record<string, unknown>> = [];
  let captures = 0;
  let reads = 0;
  await page.route("**/api/console/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/console", "");
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-chart-version-token-000000000000000" } });
    if (path === "/api/agent/status") return route.fulfill({ json: { enabled: false, configured: false, available: false, state: "DISABLED", providers: [], models: [], components: {} } });
    if (path === "/api/chart-drawings/prepare") {
      captures += 1;
      expect(request.postDataJSON()).toEqual({ instrument_id: INSTRUMENT, subject_id: null, interval: "1d" });
      return route.fulfill({ json: { data: { preparation_id: `prepared-${captures}`, expires_at: "2026-10-24T00:00:00Z", snapshot: snapshot() } } });
    }
    if (path === "/api/chart-drawings/versions" && request.method() === "POST") {
      const payload = request.postDataJSON(); writes.push(payload);
      let version = versions.find((entry) => entry.idempotency_key === payload.idempotency_key);
      if (!version) {
        version = { ...payload, journal_id: `journal_synthetic_${versions.length + 1}`, created_at: `2026-10-23T00:0${versions.length}:00Z`,
          drawing_count: payload.drawings.length, interval: "1d", price_basis: snapshot().price_basis,
          snapshot_as_of: snapshot().as_of, snapshot: snapshot() };
        versions.unshift(version!);
      }
      if (loseFirstResponse && writes.length === 1) return route.fulfill({ status: 503, json: { detail: "Synthetic save response was interrupted. Retry the same save." } });
      return route.fulfill({ json: { data: version } });
    }
    if (path === "/api/chart-drawings/versions" && request.method() === "GET") {
      expect(new URL(request.url()).searchParams.get("instrument_id")).toBe(INSTRUMENT);
      return route.fulfill({ json: { data: { items: versions, has_more: false } } });
    }
    if (path.startsWith("/api/chart-drawings/versions/")) {
      reads += 1;
      const version = versions.find((item) => path.endsWith(String(item.journal_id)));
      return route.fulfill({ json: { data: { ...version, preparation_id: `restored-${reads}`, expires_at: "2026-10-24T00:00:00Z" } } });
    }
    if (request.method() !== "GET") throw new Error(`Unexpected write: ${path}`);
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`/charts?instrument_id=${encodeURIComponent(INSTRUMENT)}`);
  const close = page.getByRole("button", { name: "Close Copilot Panel", exact: true });
  if (await close.isVisible()) await close.click();
  await expect(page.getByRole("textbox", { name: /标的代码/ })).toHaveValue(INSTRUMENT);
  return { writes, versions, captures: () => captures, reads: () => reads };
}
async function draw(page: Page) {
  const chart = page.getByRole("img", { name: /交互价格图/ });
  await expect(chart.locator("canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "画线", exact: true }).click();
  await page.getByLabel("画线工具").selectOption("horizontalStraightLine");
  await page.getByRole("button", { name: "开始绘制", exact: true }).click();
  const box = await chart.boundingBox();
  await chart.click({ position: { x: box!.width * 0.55, y: box!.height * 0.35 } });
  await expect(page.getByText("1 个图形", { exact: true })).toBeVisible();
}

test("explicit drawing save reloads original snapshot locally and appends an empty child version", async ({ page }) => {
  const api = await setup(page);
  expect(api.captures()).toBe(0);
  await page.getByRole("button", { name: "读取本地版本" }).click();
  await expect(page.getByText("当前范围内暂无已存画线版本。")).toBeVisible();
  expect(api.captures()).toBe(0);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await draw(page);
  await page.getByLabel("保存理由").fill("Preserve this synthetic support level");
  await page.getByRole("button", { name: "保存画线版本", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存 1 个图形" })).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0]).toMatchObject({ confirmed: true, preparation_id: "prepared-1", parent_journal_id: null });
  expect(api.writes[0]).not.toHaveProperty("snapshot");
  const drawing = (api.writes[0].drawings as Array<{ points: Array<{ value: unknown }> }>)[0];
  expect(typeof drawing.points[0].value).toBe("string");
  await page.reload();
  await page.getByRole("button", { name: "读取本地版本" }).click();
  await page.getByRole("button", { name: /打开版本/ }).click();
  await expect(page.getByText("1 个图形", { exact: true })).toBeVisible();
  await expect(page.getByText(/来源 Synthetic verified source/)).toBeVisible();
  await expect(page.getByText("采集时效 stale")).toBeVisible();
  await expect(page.getByText("本地历史快照")).toBeVisible();
  expect(api.captures()).toBe(1); expect(api.reads()).toBe(1);
  await page.getByRole("button", { name: "画线", exact: true }).click();
  await page.getByRole("button", { name: "清空画线", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText("1 个图形", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清空画线", exact: true }).click();
  await page.getByRole("button", { name: "确认清空 1 个图形" }).click();
  await page.getByLabel("保存理由").fill("Record the cleared canvas");
  await page.getByRole("button", { name: "保存画线版本", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存 0 个图形" })).toBeVisible();
  expect(api.writes[1]).toMatchObject({ parent_journal_id: "journal_synthetic_1", drawings: [] });
  expect(api.versions).toHaveLength(2);
});

test("unknown save outcome retains draft and exact retry receipt without discarding newer changes", async ({ page }) => {
  const api = await setup(page, true);
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await draw(page);
  await page.getByLabel("保存理由").fill("Synthetic retry reason");
  await page.getByRole("button", { name: "保存画线版本", exact: true }).click();
  await expect(page.getByText("Synthetic save response was interrupted. Retry the same save.")).toBeVisible();
  await expect(page.getByLabel("保存理由")).toHaveValue("Synthetic retry reason");
  await expect(page.getByText("1 个图形", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清空画线", exact: true }).click();
  await page.getByRole("button", { name: "确认清空 1 个图形" }).click();
  await page.getByRole("button", { name: "重试原保存请求", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存 1 个图形" })).toBeVisible();
  expect(api.writes).toHaveLength(2); expect(api.writes[1]).toEqual(api.writes[0]);
  expect(api.versions).toHaveLength(1);
  await expect(page.getByText(/有未保存的修改/)).toBeVisible();
  await expect(page.getByText("0 个图形", { exact: true })).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  expect(api.captures()).toBe(1);
  await expect(page.getByText(/有未保存的修改/)).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "读取行情", exact: true }).click();
  await expect.poll(api.captures).toBe(2);
  await expect(page.getByText("0 个图形", { exact: true })).toBeVisible();
});
