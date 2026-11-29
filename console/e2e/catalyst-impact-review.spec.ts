import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const at = "2026-10-20T12:00:00+00:00";
const event = { agenda_item_id: "agenda_synthetic_impact", version: 2, subject_id: null, instrument_id: "equity:A_SHARE:600519.SH", status: "OCCURRED", title: "Synthetic Catalyst Outcome", expected_question: "Did the margin assumption hold?", outcome_note: "Synthetic margin weakened", outcome_occurred_at: "2026-10-19T10:00:00+00:00", recorded_at: "2026-10-20T08:00:00+00:00", source_vendor: "USER_CONFIRMED", source_type: "USER_CONFIRMED", source_reference: "Synthetic report source", linked_event_id: "event_synthetic", linked_report_id: null, linked_evidence_id: null, kind: "EARNINGS", date_certainty: "UNKNOWN", timezone: "UTC" };
type Dict = Record<string, unknown>;
function digest(body: Dict, id = event.agenda_item_id) {
  return createHash("sha256").update(JSON.stringify([id, body.event_version, body.subject_id, body.instrument_id, body.as_of, body.valuation_journal_id, body.affected_assumption, body.valuation_impact, body.review_condition, body.authorization_note, body.confirmed, body.idempotency_key])).digest("hex");
}
async function setup(page: Page, mode: "normal" | "lost" | "mismatch" | "retry" | "preflight" | "rejected" = "normal") {
  const calls: { path: string; method: string; body: Dict | null }[] = [];
  let saved: Dict | null = null, failures = 0;
  await page.route("**/api/console/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/console", "");
    const body = request.method() === "GET" ? null : request.postDataJSON() as Dict;
    calls.push({ path, method: request.method(), body });
    if (path === "/api/session") return route.fulfill({ json: { token: "synthetic-console-session-token-for-impact" } });
    if (path === "/api/agenda") return route.fulfill({ json: { agenda: { data: { items: [event, { ...event, agenda_item_id: "agenda_synthetic_other", title: "Other Synthetic Catalyst" }], total: 2, has_more: false } } } });
    if (path.endsWith("/impact") && request.method() === "GET") return route.fulfill({ json: { data: { event: path.includes("agenda_synthetic_other") ? { ...event, agenda_item_id: "agenda_synthetic_other", title: "Other Synthetic Catalyst" } : event, as_of: at, valuation_versions: [], history: saved ? [saved] : [], history_truncated: false, execution_effect: false } } });
    if (path.endsWith("/impact/receipt")) {
      if (mode === "preflight" && failures++ === 0) return route.fulfill({ status: 503, json: { detail: "Synthetic receipt read unavailable" } });
      return route.fulfill({ json: { data: saved } });
    }
    if (path.endsWith("/impact") && body) {
      if (mode === "rejected" && failures++ === 0) return route.fulfill({ status: 409, json: { detail: { message: "Synthetic source validation rejected before append", save_state: "NOT_SAVED" } } });
      if (mode === "retry" && failures++ === 0) return route.fulfill({ status: 503, json: { detail: "Synthetic temporary interruption" } });
      saved = { journal_id: "journal_synthetic_impact", created_at: at, authored_by: "user", confirmed_by: "user", request_digest: digest(body), event: { ...event, version: mode === "mismatch" ? 99 : 2 }, as_of: body.as_of, valuation: null, user_note: { affected_assumption: body.affected_assumption, valuation_impact: body.valuation_impact, review_condition: body.review_condition }, execution_effect: false };
      if (mode === "lost") return route.abort("failed");
      return route.fulfill({ json: { data: saved } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/agenda");
  await expect(page.getByRole("button", { name: "Review Outcome Impact", exact: true })).toHaveCount(2);
  return { calls };
}
async function open(page: Page) {
  await page.locator(`#agenda-${event.agenda_item_id}`).getByRole("button", { name: "Review Outcome Impact" }).click();
  const panel = page.getByRole("region", { name: "Catalyst Outcome Impact Review" });
  await expect(panel.getByLabel("Affected Assumption")).toBeVisible();
  return panel;
}
async function fill(page: Page) {
  const panel = await open(page);
  await panel.getByLabel("Affected Assumption").fill("Recheck synthetic margins");
  await panel.getByLabel("Valuation Impact").fill("Keep assumptions until the next filing");
  await panel.getByLabel("Recheck or Action Condition").fill("Review next earnings before changing exposure");
  await panel.getByLabel("Save Reason").fill("Preserve my personal interpretation");
  return panel;
}

test("explicit review preserves exact A-share event and saves a personal note without valuation", async ({ page }) => {
  const { calls } = await setup(page);
  expect(calls.filter(call => call.path.includes("/impact"))).toEqual([]);
  const panel = await fill(page);
  await expect(panel).toContainText("Did the margin assumption hold?");
  await expect(panel).toContainText("Synthetic margin weakened");
  await expect(panel.getByLabel("Saved Valuation Version")).toHaveValue("");
  await panel.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(panel.getByRole("status")).toContainText("Personal impact note saved");
  const posts = calls.filter(call => call.method === "POST");
  expect(posts.map(call => call.path)).toEqual([`/api/agenda/${event.agenda_item_id}/impact/receipt`, `/api/agenda/${event.agenda_item_id}/impact`]);
  expect(posts[0].body).toEqual(posts[1].body);
  expect(posts[1].body).toMatchObject({ event_version: 2, subject_id: null, instrument_id: event.instrument_id, as_of: at, valuation_journal_id: null, confirmed: true });
  expect(posts[1].body).not.toHaveProperty("outcome_note");
  await expect(panel.getByLabel("Affected Assumption")).toHaveValue("");
  await panel.getByRole("button", { name: "Close Impact Review" }).click();
  await expect(panel).toHaveCount(0);
});

test("lost save response recovers exact receipt without submitting twice", async ({ page }) => {
  const { calls } = await setup(page, "lost");
  const panel = await fill(page);
  await panel.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(panel.getByRole("button", { name: "Check Save Receipt" })).toBeEnabled();
  await expect(panel.getByLabel("Affected Assumption")).toBeDisabled();
  await panel.getByRole("button", { name: "Check Save Receipt" }).click();
  await expect(panel.getByRole("status")).toContainText("Personal impact note saved");
  expect(calls.filter(call => call.path.endsWith("/impact") && call.method === "POST")).toHaveLength(1);
  const bodies = calls.filter(call => call.method === "POST").map(call => call.body);
  expect(bodies.every(body => JSON.stringify(body) === JSON.stringify(bodies[0]))).toBe(true);
});

test("failed save retries original payload and rejects a mismatched receipt", async ({ page }) => {
  const { calls } = await setup(page, "retry");
  const panel = await fill(page);
  await panel.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(panel.getByRole("button", { name: "Retry Same Save" })).toBeEnabled();
  await expect(panel.getByLabel("Affected Assumption")).toHaveValue("Recheck synthetic margins");
  await panel.getByRole("button", { name: "Retry Same Save" }).click();
  await expect(panel.getByRole("status")).toContainText("Personal impact note saved");
  const writes = calls.filter(call => call.method === "POST" && call.path.endsWith("/impact"));
  expect(writes).toHaveLength(2);
  expect(writes[0].body).toEqual(writes[1].body);

  await setup(page, "mismatch");
  const mismatch = await fill(page);
  await mismatch.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(mismatch.getByRole("alert")).toContainText("does not match");
  await expect(mismatch.getByRole("status")).toHaveCount(0);
  await expect(mismatch.getByLabel("Affected Assumption")).toHaveValue("Recheck synthetic margins");
});

test("draft survives filters and requires confirmation before switching or leaving", async ({ page }) => {
  await setup(page);
  const panel = await fill(page);
  await page.getByRole("combobox", { name: "Time Bucket", exact: true }).selectOption("FUTURE");
  await expect(panel.getByLabel("Affected Assumption")).toHaveValue("Recheck synthetic margins");
  await page.getByRole("combobox", { name: "Time Bucket", exact: true }).selectOption("ALL");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator("#agenda-agenda_synthetic_other").getByRole("button", { name: "Review Outcome Impact" }).click();
  await expect(panel.getByLabel("Affected Assumption")).toHaveValue("Recheck synthetic margins");
  page.once("dialog", dialog => dialog.dismiss());
  await panel.getByRole("button", { name: "Close Impact Review" }).click();
  await expect(panel).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#agenda-agenda_synthetic_other").getByRole("button", { name: "Review Outcome Impact" }).click();
  await expect(panel).toContainText("Other Synthetic Catalyst");
  await expect(panel.getByLabel("Affected Assumption")).toHaveValue("");
});

for (const mode of ["preflight", "rejected"] as const) test(`${mode} failure preserves editable text when no write can have succeeded`, async ({ page }) => {
  const { calls } = await setup(page, mode);
  const panel = await fill(page);
  await panel.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(panel.getByRole("alert")).toContainText(mode === "preflight" ? "receipt read unavailable" : "before append");
  await expect(panel.getByLabel("Affected Assumption")).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Check Save Receipt" })).toHaveCount(0);
  if (mode === "preflight") expect(calls.filter(call => call.method === "POST" && call.path.endsWith("/impact"))).toHaveLength(0);
  await panel.getByLabel("Affected Assumption").fill("Edited after a known unsaved attempt");
  await panel.getByRole("button", { name: "Save Personal Impact Note" }).click();
  await expect(panel.getByRole("status")).toContainText("Personal impact note saved");
});
