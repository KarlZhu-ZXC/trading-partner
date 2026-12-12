import { expect, test, type Page, type Locator } from "@playwright/test";

const at = "2026-12-08T12:00:00.000001Z";
const id = "equity:US:EXAMPLE";
const items = Array.from({ length: 8 }, (_, index) => ({
  note_id: "note_sample_" + index, note_revision_id: "revision_" + index, version: 2,
  title: "合成笔记第 " + (index + 1) + " 篇 · 核对新增证据与原假设", instrument_id: id,
  coverage: "FULL", observed_at: at, change: "USER_TEXT_CHANGED",
}));
const passage = "这是一段合成的私密原文，仅供界面测试。";
const group = (rows: unknown[]) => ({ items: rows, offset: 0, next: null });

async function fixture(page: Page) {
  const writes: string[] = [];
  const reads: string[] = [];
  await page.route("**/api/console/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname.split("/api/console/api/")[1];
    const send = (json: object) => route.fulfill({ json });
    if (p === "session") return send({ token: "mocked-".repeat(7) });
    if (p === "workspace/read") {
      const scope = request.postDataJSON();
      expect(scope.instrument_id).toBe(id);
      return send({ data: { instrument_id: id, as_of: at, holdings: [], unavailable: [], groups: {
        note: group([{ ...items[0], kind: "note", ref: items[0].note_revision_id, at, status: "FULL" }]),
        decision: group([{ kind: "decision", ref: "decision_2", title: "合成判断", instrument_id: id,
          status: "hold", at: "2026-12-08T12:00:00Z" }]),
      } } });
    }
    if (request.method() !== "GET") { writes.push(p); return route.fulfill({ status: 403, json: {} }); }
    if (p === "note-desk") return send({ data: { items, coverage: "COMPLETE" } });
    if (p?.startsWith("note-desk/")) {
      const item = items.find(r => r.note_revision_id === p.split("/")[1]);
      if (!item) return send({});
      if (url.searchParams.get("scope") === "account_context") return send({
        data: { ...item, portfolio_context: { items: [], cursor: null, status: "AVAILABLE" } },
      });
      if (!url.searchParams.has("include_content")) return send({ data: item });
      const block = Number(url.searchParams.get("block_index"));
      reads.push(item.note_revision_id + "/" + block);
      return send({ data: { ...item, block_count: 2,
        blocks: [0, 1].filter(i => i >= block).map(index => ({ index, speaker_kind: "USER", speaker_label: "USER" })),
        content: { text: block ? "第二段合成测试" : passage, speaker_kind: "USER", text_offset: 0, block_index: block, next_block_index: block ? null : 1 },
      } });
    }
    return send({ items: [], enabled: false });
  });
  return { reads, writes };
}

async function inReadingArea(page: Page, target: Locator) {
  await expect(target).toBeInViewport();
  await expect.poll(async () => {
    const header = await page.locator(".global-header").boundingBox();
    const box = await target.boundingBox();
    return Boolean(box && header && box.y >= header.y + header.height &&
      box.y + Math.min(box.height, 60) <= (page.viewportSize()?.height ?? 0));
  }).toBe(true);
}

test("phone starts at the selected text, remembers only an exact page and returns keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { reads, writes } = await fixture(page);
  await page.goto("/");
  const item = page.getByRole("button", { name: "打开笔记 · " + items[0].title });
  await item.press("Enter");
  await inReadingArea(page, page.getByText(passage));
  await expect(page.getByRole("button", { name: /^打开笔记 ·/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^收藏版本/ }).click();
  await page.getByRole("button", { name: "下一段", exact: true }).click();
  await expect(page.getByText("第二段合成测试")).toBeVisible();
  await page.getByRole("button", { name: "返回列表" }).click();
  await expect(item).toBeFocused();
  await inReadingArea(page, item);
  await expect(page.getByRole("button", { name: "收藏 · 1" })).toBeVisible();
  await page.getByRole("button", { name: "继续上次阅读" }).click();
  await page.getByRole("button", { name: /回到上次读到的位置/ }).click();
  await inReadingArea(page, page.getByText("第二段合成测试"));
  const saved = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
  expect(saved).not.toContain(items[0].title);
  expect(saved).not.toContain(passage);
  expect(reads).toEqual(["revision_0/0", "revision_0/1", "revision_0/0", "revision_0/1"]);
  expect(writes).toEqual([]);
});

test("return from the instrument preserves reading and commands stay navigable by keyboard", async ({ page }) => {
  const { reads, writes } = await fixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开笔记 · " + items[0].title }).click();
  await inReadingArea(page, page.getByText(passage));
  const handle = page.getByRole("separator", { name: "调整笔记目录宽度" });
  const width = Number(await handle.getAttribute("aria-valuenow"));
  await handle.press("ArrowRight");
  await expect.poll(async () => Number(await handle.getAttribute("aria-valuenow"))).toBeGreaterThan(width);
  const opener = page.getByRole("button", { name: "打开标的工作区" });
  await opener.click();
  const panel = page.locator("#saved-workspace");
  await expect(panel.getByRole("heading", { name: /EXAMPLE/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("button", { name: "切换标的" })).toBeFocused();
  await panel.getByRole("button", { name: "时间线与判断对照" }).click();
  const line = page.getByRole("region", { name: "标的时间线" });
  await expect(line.getByRole("article")).toHaveCount(2);
  await expect(line.getByRole("article").first()).toContainText(items[0].title);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await inReadingArea(page, opener);
  await page.keyboard.press("Control+k");
  const field = page.getByLabel("标的、笔记或复盘关键词");
  await expect(field).toBeFocused();
  await field.fill(">账户");
  await field.press("ArrowDown");
  await expect(panel.getByRole("link", { name: "账户持仓" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  expect(reads).toEqual(["revision_0/0"]);
  expect(writes).toEqual([]);
});

test("display preferences persist and reduced motion cancels transitions", async ({ page }) => {
  await fixture(page);
  await page.goto("/");
  const display = page.getByRole("button", { name: "显示与动效" });
  await display.click();
  await page.getByRole("button", { name: "舒适", exact: true }).click();
  await page.getByRole("button", { name: /^减少动态效果/ }).click();
  await page.keyboard.press("Escape");
  await expect(display).toBeFocused();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-density", "relaxed");
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced");
  await page.getByRole("button", { name: "卡片视图" }).click();
  await page.getByRole("button", { name: "打开笔记 · " + items[0].title }).click();
  await expect(page.getByText(passage)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  await page.getByRole("button", { name: "专注阅读" }).click();
  await expect(page.getByRole("separator", { name: "调整笔记目录宽度" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("separator", { name: "调整笔记目录宽度" })).toBeVisible();
});
