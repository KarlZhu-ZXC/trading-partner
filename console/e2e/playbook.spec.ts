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
  await page.getByRole("button", { name: "New Playbook", exact: true }).click();
  await page.getByLabel("Playbook Name").fill("Synthetic reusable process");
  await page.getByLabel("Applicability").fill("Review a dated company release.");
  await page.getByLabel("Rules").fill("Read the original release.\nState the invalidation condition.");
  await page.getByLabel("Reason for Saving").fill("Owner reviewed this synthetic version.");
  await expect(page.getByRole("button", { name: "Confirm and Save Playbook Version", exact: true })).toBeDisabled();
  await page.getByLabel("Confirm This Exact Version").check();
}

test("independent Playbook saves immutable revisions through explicit owner confirmation", async ({ page }) => {
  const api = await mock(page);
  await page.goto("/playbook");
  await draft(page);
  expect(api.requests).toHaveLength(0);
  await page.getByRole("button", { name: "Confirm and Save Playbook Version", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playbook Version Saved", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  await page.locator("summary").filter({ hasText: "Synthetic reusable process" }).click();
  await page.getByRole("button", { name: "Revise This Version", exact: true }).click();
  await page.getByLabel("Rules").fill("Inspect original evidence and contrary facts.");
  await page.getByLabel("Reason for Saving").fill("Revise after explicit owner review.");
  await page.getByLabel("Confirm This Exact Version").check();
  await page.getByRole("button", { name: "Confirm and Save Playbook Version", exact: true }).click();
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
  await page.getByRole("button", { name: "Confirm and Save Playbook Version", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playbook Save Recovery", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Save outcome is unconfirmed" })).toBeVisible();
  const clear = page.getByRole("button", { name: "Clear Recovery Marker After Reviewing History", exact: true });
  await clear.scrollIntoViewIfNeeded();
  await expect(clear).toBeInViewport({ ratio: 1 });
  const marker = await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"));
  expect(marker).toBe(api.requests[0].idempotency_key);
  await page.reload();
  await page.route("**/api/playbook/receipts/*", route => route.fulfill({
    json: { request_id: "console-playbook-00000000-0000-4000-8000-000000000002", data: api.versions[0] },
  }), { times: 1 });
  await page.getByRole("button", { name: "Check Playbook Receipt", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The receipt could not be read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Recovered Playbook Receipt", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"))).toBe(marker);
  await page.getByRole("button", { name: "Check Playbook Receipt", exact: true }).click();
  await expect(page.getByRole("button", { name: "Use Recovered Playbook Receipt", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  await page.getByRole("button", { name: "Use Recovered Playbook Receipt", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playbook Version Saved", exact: true })).toBeVisible();
  expect(api.requests).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner-playbook-recovery"))).toBeNull();
});

test("edited Playbook requires reconfirmation and a mismatched response preserves the request", async ({ page }) => {
  const api = await mock(page, "mismatched");
  await page.goto("/playbook");
  await draft(page);
  await page.getByLabel("Playbook Name").fill("Revised synthetic title");
  const save = page.getByRole("button", { name: "Confirm and Save Playbook Version", exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel("Confirm This Exact Version").check();
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: "Save outcome is unconfirmed" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Playbook Version Saved" })).toHaveCount(0);
  await page.getByRole("button", { name: "Check Playbook Receipt" }).click();
  await page.getByRole("button", { name: "Use Recovered Playbook Receipt" }).click();
  await expect(page.getByRole("heading", { name: "Playbook Version Saved" })).toBeVisible();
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
  await page.getByRole("button", { name: "Next 100" }).click();
  await expect(page.getByText("Original first page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry Playbook Page" }).click();
  await expect(page.getByText("Original second page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Previous 100" }).click();
  await expect(page.getByText("Original first page", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Refresh Playbook", exact: true }).click();
  await expect(page.getByText("Refreshed first page", { exact: true })).toBeVisible();
  expect(reads).toEqual([null, original, original, original, null]);
  expect(api.requests).toEqual([]);
});
