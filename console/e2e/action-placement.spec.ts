import { expect, test } from "@playwright/test";

test("page entries stay visible and editor actions keep reading and keyboard order", async ({ page }) => {
  await page.route("**/api/console/**", route => route.fulfill({ json: { items: [], subjects: [], count: 0 } }));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/research");
    const heading = page.getByRole("heading", { name: "研究档案", exact: true });
    await expect(heading).toBeVisible();
    expect((await heading.boundingBox())!.width).toBeGreaterThan(40);
    const create = page.getByRole("button", { name: "新建研究档案", exact: true });
    await expect(create).toBeVisible();
    await create.click();
    const footer = page.locator(".research-editor-card .research-form-actions");
    await expect(footer.getByRole("button")).toHaveText(["取消", "新建研究档案"]);
    const cancel = footer.getByRole("button", { name: "取消", exact: true });
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(footer.getByRole("button", { name: "新建研究档案", exact: true })).toBeFocused();
    await cancel.click();
    const menu = page.getByRole("button", { name: "Open Research Page Actions", exact: true });
    await menu.click();
    await expect(page.getByRole("menuitem", { name: /^刷新/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
});
