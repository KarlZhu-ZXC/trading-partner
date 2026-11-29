import { expect, test, type Page } from "@playwright/test";

const SUBJECT = "case_00000000-0000-7000-8000-000000000091", THESIS = "thesis_00000000-0000-7000-8000-000000000092", REVISION = "revision_00000000-0000-7000-8000-000000000093";
const CONVERSATION = "agent_conversation_synthetic_association", MESSAGE = "agent_message_synthetic_association", AT = "2026-10-10T00:00:00Z";
const SOURCE = { kind: "EVIDENCE", source_id: "evidence_synthetic_association", monitor_id: null, rule_code: null };
const LOCATOR = { kind: "EVIDENCE_FIELD", fingerprint: "a".repeat(64), block_ordinal: null, path: ["synthetic", "margin"], field: null };
const PROMPT = "Prepare associations for this synthetic field only.\nSYNTHETIC_PRIVATE_ASSOCIATION\n";
const TARGETS = [1, 2, 3].map(index => ({ thesis_id: THESIS, thesis_revision_id: REVISION, revision_no: 1, thesis_title: "Synthetic Thesis", assumption_id: `synthetic_${index}`, statement: `Synthetic premise ${index}`, is_current: true }));
type Body = Record<string, unknown>;
async function fixture(page: Page, options: { disabled?: boolean; zero?: boolean; unavailable?: boolean; failRead?: boolean; shortExpiry?: boolean; saved?: boolean; ordinary?: boolean } = {}) {
  const reads: string[] = [], writes: { path: string; body: Body }[] = []; let context = makeContext([TARGETS[0]]), messages: Body[] = [], version = 8;
  function makeContext(targets: typeof TARGETS) { return { schema_version: 1, subject_id: SUBJECT, owner_principal: "local-console", source: SOURCE, source_locator: LOCATOR, source_reviewed_as_of: AT, targets: targets.map((target, index) => ({ target_index: index + 1, thesis_id: target.thesis_id, thesis_revision_id: target.thesis_revision_id, revision_no: target.revision_no, assumption_id: target.assumption_id, fingerprint: String(index + 1).repeat(64) })), material_fingerprint: "b".repeat(64) }; }
  function envelope() { return { schema_version: 1, suggestions: options.zero ? [] : context.targets.map(target => ({ target_index: target.target_index, stance: "uncertain", rationale: `Synthetic suggested rationale ${target.target_index}`, limitations: "Synthetic missing evidence remains a gap" })), explanation: options.zero ? "Synthetic completed review found no association" : "Synthetic interpretation for human review" }; }
  function restoreMessages() { messages = [{ message_id: "agent_message_synthetic_request", conversation_id: CONVERSATION, role: "USER", content: PROMPT, sequence: 1, created_at: AT, model_receipt: { association: { kind: "request", context } } }, { message_id: MESSAGE, conversation_id: CONVERSATION, role: "ASSISTANT", content: "Synthetic associations ready for review", sequence: 2, created_at: AT, model_receipt: { association: { kind: "result", context, result: envelope() } } }]; }
  if (options.saved) restoreMessages();
  if (options.ordinary) messages = [{ message_id: "ordinary_user_synthetic", conversation_id: CONVERSATION, role: "USER", content: "Ordinary synthetic question", sequence: 1, created_at: AT, model_receipt: {} }, { message_id: "ordinary_answer_synthetic", conversation_id: CONVERSATION, role: "ASSISTANT", content: "Ordinary synthetic response", sequence: 2, created_at: AT, model_receipt: {} }];
  const subject = { subject_id: SUBJECT, subject_type: "company", title: "Synthetic Association Subject", summary: "Synthetic scope", primary_instrument_id: "equity:US:SYNTH", status: "active", created_at: AT, updated_at: AT, topic_tags: [], linked_subject_ids: [] };
  const state = { theses: [{ thesis_id: THESIS, title: "Synthetic Thesis", status: "active", role: "primary", current_revision_no: 1 }], latest_revisions: [{ thesis_id: THESIS, revision_id: REVISION, revision_no: 1, statement: "Synthetic premise" }], assumptions: [], invalidations: [], open_questions: [], watchlist_items: [], trade_plan_versions: [], pending_candidates: [] };
  await page.route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/console", ""); const json = (value: unknown, status = 200) => route.fulfill({ json: value, status });
    if (request.method() === "POST") {
      const body = request.postDataJSON() as Body; writes.push({ path, body });
      if (path.endsWith("/association-context")) { const selected = body.targets as { assumption_id: string }[]; context = makeContext(TARGETS.filter(target => selected.some(item => item.assumption_id === target.assumption_id))); return json({ data: { association_context_token: "synthetic-association-token", context, prompt: PROMPT, expires_at: new Date(Date.now() + (options.shortExpiry ? 1200 : 60000)).toISOString() } }); }
      if (path.endsWith("/evidence-locations")) return json({ data: { subject_id: SUBJECT, source: SOURCE, as_of: AT, offset: 0, has_more: false, items: [{ locator: LOCATOR, label: "Synthetic Margin Field", preview: "Synthetic bounded preview", author: null, recorded_by: "user", warning_codes: [] }], warning_codes: [] } });
      if (path.endsWith("/messages/stream")) { restoreMessages(); return route.fulfill({ contentType: "text/event-stream", body: `event: completed\ndata: ${JSON.stringify({ conversation_id: CONVERSATION })}\n\n` }); }
      if (path === "/api/tools/invoke") return json({ result: { ok: true, data: { candidate_id: "run_synthetic_association" } } });
      return json({ detail: "Unexpected write" }, 403);
    }
    reads.push(path);
    if (path === "/api/session") return json({ token: "synthetic-console-token-association-0000000" });
    if (path === "/api/research") return json({ subjects: [{ subject, state: { ok: true, data: state } }] });
    if (path === `/api/research/${SUBJECT}`) return json({ subject, state: { ok: true, data: state } });
    if (path.endsWith("/evidence-links")) return json({ data: { subject_id: SUBJECT, as_of: AT, sources: [{ source: SOURCE, title: "Synthetic Source", origin: "Synthetic", fact_at: AT, recorded_at: AT, warning_codes: [] }], sources_has_more: false, impacts: [], impact_history: [], impacts_has_more: false, targets: TARGETS, decisions: [], coverage: { sources: "COMPLETE", impacts: "COMPLETE", impact_history: "COMPLETE" } } });
    if (path.endsWith("/association-suggestions")) {
      if (options.failRead) { options.failRead = false; return json({ detail: "Synthetic result unavailable" }, 409); }
      const rows = envelope().suggestions.filter(item => !url.searchParams.has("target_index") || String(item.target_index) === url.searchParams.get("target_index"));
      return json({ data: { conversation_id: CONVERSATION, message_id: MESSAGE, turn_id: "agent_turn_synthetic_association", context, result: envelope(), targets: rows.map(item => ({ target_index: item.target_index, available: !options.unavailable, reason: options.unavailable ? "ASSOCIATION_CONTEXT_CHANGED" : null, draft: options.unavailable ? null : { subject_id: SUBJECT, source: SOURCE, source_locator: LOCATOR, source_reviewed_as_of: AT, target: TARGETS.find(target => target.assumption_id === context.targets[item.target_index - 1].assumption_id), action: "revise", impact_id: "impact_synthetic_association", expected_version: version } })) } });
    }
    if (path === "/api/agent/status") return json({ enabled: !options.disabled, configured: !options.disabled, available: !options.disabled, state: options.disabled ? "DISABLED" : "READY", diagnostics: [], default_model_id: "fixture", providers: options.disabled ? [] : [{ id: "fixture", provider: "fixture", model: "synthetic", api_style: "responses", reasoning_mode: "effort", reasoning_effort: "high", reasoning_efforts: ["high"], is_default: true }], models: [], components: {} });
    if (path === "/api/agent/providers/fixture/models") return json({ provider_id: "fixture", default_model: "synthetic", reasoning_mode: "effort", models: ["synthetic", "synthetic-contributor"].map(id => ({ id, label: id, is_default: id === "synthetic", reasoning_efforts: ["high"] })), fetched_at: AT });
    if (path === "/api/agent/conversations") return json({ items: [{ conversation_id: CONVERSATION, owner_principal: "local-console", title: "Synthetic association session", status: "ACTIVE", rolling_summary: "", summary_through_sequence: 0, next_message_sequence: 3, version: 1, created_at: AT, updated_at: AT }] });
    if (path.endsWith("/messages")) return json({ items: messages });
    if (path.endsWith("/turns")) return json({ items: [], latest_turn: null });
    if (path.endsWith("/metrics")) return json({ metrics: { conversation_id: CONVERSATION, turn_statuses: {} } });
    return json({ items: [] });
  });
  await page.goto(`/research?subject_id=${SUBJECT}&section=evidence${options.saved ? `&association_conversation_id=${CONVERSATION}&association_message_id=${MESSAGE}` : ""}#research-section-evidence-impact`);
  return { reads, writes, context: () => context, advanceVersion: () => { version++; }, sends: () => writes.filter(item => item.path.endsWith("/messages/stream")), candidates: () => writes.filter(item => item.path === "/api/tools/invoke") };
}
async function prepare(page: Page, count = 1) {
  const panel = page.locator("#research-section-evidence-impact");
  await panel.getByRole("button", { name: "Link Evidence to Thesis" }).click();
  await panel.getByLabel("Thesis Revision and Assumption").selectOption({ index: 1 }); await panel.getByLabel("Evidence Source").selectOption({ index: 1 }); await panel.getByLabel("Rationale").fill("Original synthetic draft");
  await panel.getByRole("button", { name: "Inspect Source Fields" }).click(); await panel.getByRole("button", { name: "Use This Field" }).click();
  await panel.getByText("Prepare Association Suggestions", { exact: true }).click();
  for (let index = 1; index <= count; index++) await panel.getByRole("checkbox", { name: new RegExp(`Synthetic premise ${index}$`) }).check();
  await panel.getByRole("button", { name: "Read and Prepare Material", exact: true }).click(); await expect(panel.getByLabel("Exact Association Material")).toHaveValue(PROMPT);
  return panel;
}
async function send(page: Page) {
  await page.getByRole("button", { name: "Prepare Copilot Draft", exact: true }).click();
  await expect(page.getByLabel("Message Copilot")).toHaveValue(PROMPT); await expect(page.getByRole("button", { name: "Send Message", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: /Allow this exact private material/ }).check(); await page.getByRole("button", { name: "Send Message", exact: true }).click();
  await page.getByRole("button", { name: "Review Link Suggestions" }).click(); await page.getByRole("button", { name: "Read Saved Suggestions" }).click();
}

test("exact private material needs separate consent; three suggestions import one server-bound draft then only Propose", async ({ page }) => {
  const api = await fixture(page), panel = await prepare(page, 3);
  expect(api.sends()).toEqual([]); expect(api.candidates()).toEqual([]); await send(page);
  expect(api.sends()).toHaveLength(1); const body = api.sends()[0].body;
  expect(body).toMatchObject({ content: PROMPT, association_context_token: "synthetic-association-token", private_content_authorized: true, contributor_training_opt_in: false, model_id: "fixture", model: "synthetic", research_mode: "research" });
  expect(body).not.toHaveProperty("ephemeral_context"); expect(body).not.toHaveProperty("external_message_ref"); expect(body).not.toHaveProperty("attachments");
  await expect(page.getByRole("article", { name: /Association Suggestion/ })).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Edit This Prompt and Resend" })).toHaveCount(0); await expect(page.getByRole("button", { name: "Retry the Prompt for This Response" })).toHaveCount(0);
  let dialogs = 0; page.on("dialog", async dialog => { dialogs++; await dialog.dismiss(); });
  await page.getByRole("article", { name: "Association Suggestion 2", exact: true }).getByRole("button", { name: "Use Suggestion in Link Draft" }).click();
  await expect(panel.getByLabel("Rationale")).toHaveValue("Synthetic suggested rationale 2"); expect(dialogs).toBe(0); expect(api.candidates()).toEqual([]);
  await panel.getByLabel("Rationale").fill("Owner reviewed the synthetic suggestion"); await panel.getByRole("button", { name: "Propose Candidate" }).click();
  await expect.poll(() => api.candidates().length).toBe(1); const candidate = api.candidates()[0].body;
  expect(candidate.tool_name).toBe("research_judgment_propose"); expect(((candidate.arguments as Body).request as Body).payload).toMatchObject({ action: "revise", impact_id: "impact_synthetic_association", expected_version: 8, assumption_id: "synthetic_2", source_locator: LOCATOR, source_reviewed_as_of: AT, rationale: "Owner reviewed the synthetic suggestion" });
  expect(JSON.stringify(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })))).not.toContain("SYNTHETIC_PRIVATE_ASSOCIATION"); expect(page.url()).not.toContain("SYNTHETIC_PRIVATE_ASSOCIATION");
});

test("edited drafts require explicit replacement; a newer server version blocks Propose without losing text", async ({ page }) => {
  const api = await fixture(page), panel = await prepare(page); await send(page); await panel.getByLabel("Rationale").fill("Owner changed the draft while waiting");
  const dismissHandled = new Promise<void>(resolve => page.once("dialog", async dialog => { await dialog.dismiss(); resolve(); })); await page.getByRole("button", { name: "Use Suggestion in Link Draft" }).click(); await dismissHandled; await expect(panel.getByLabel("Rationale")).toHaveValue("Owner changed the draft while waiting");
  const acceptHandled = new Promise<void>(resolve => page.once("dialog", async dialog => { await dialog.accept(); resolve(); })); await page.getByRole("button", { name: "Use Suggestion in Link Draft" }).click(); await acceptHandled; await expect(panel.getByLabel("Rationale")).toHaveValue("Synthetic suggested rationale 1");
  api.advanceVersion(); await panel.getByRole("button", { name: "Propose Candidate" }).click(); await expect(panel.getByRole("alert")).toContainText("active link changed"); await expect(panel.getByLabel("Rationale")).toHaveValue("Synthetic suggested rationale 1"); expect(api.candidates()).toEqual([]);
});

test("Contributor consent is separate and model changes clear both consents; clearing preparation sends nothing", async ({ page }) => {
  const api = await fixture(page); await prepare(page); await page.getByRole("button", { name: "Prepare Copilot Draft" }).click();
  const model = page.getByRole("combobox", { name: "Copilot Model", exact: true }); await expect(model).toHaveValue("synthetic");
  await page.getByRole("checkbox", { name: /Allow this exact private material/ }).check(); await model.selectOption("synthetic-contributor"); await expect(page.getByRole("checkbox", { name: /Allow this exact private material/ })).not.toBeChecked();
  await page.getByRole("checkbox", { name: /Allow this exact private material/ }).check(); await expect(page.getByRole("button", { name: "Send Message", exact: true })).toBeDisabled(); await page.getByRole("checkbox", { name: /I opt in to Contributor training/ }).check(); await expect(page.getByRole("button", { name: "Send Message", exact: true })).toBeEnabled();
  await model.selectOption("synthetic"); await expect(page.getByRole("checkbox", { name: /Allow this exact private material/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Clear Prepared Association" }).click(); await expect(page.getByLabel("Message Copilot")).toHaveValue(""); expect(api.sends()).toEqual([]); expect(api.candidates()).toEqual([]);
});

test("occupied and unavailable Copilot retain material; expired preparation clears without sending", async ({ page }) => {
  const api = await fixture(page); const panel = await prepare(page); await page.getByRole("button", { name: "Prepare Copilot Draft" }).click(); await expect(page.getByLabel("Message Copilot")).toHaveValue(PROMPT);
  await page.getByRole("button", { name: "Prepare Copilot Draft" }).click(); await expect(panel.getByText(/Copilot already contains a draft/)).toBeVisible(); expect(api.sends()).toEqual([]);
  const second = await page.context().newPage(); const disabledApi = await fixture(second, { disabled: true }); const disabledPanel = await prepare(second); await second.getByRole("button", { name: "Prepare Copilot Draft" }).click(); await expect(disabledPanel.getByText(/Copilot is unavailable/)).toBeVisible(); expect(disabledApi.sends()).toEqual([]); await second.close();
  const expired = await page.context().newPage(); const expiredApi = await fixture(expired, { shortExpiry: true }); const expiryPanel = await prepare(expired); await expect(expiryPanel.getByText(/Prepared material expired/)).toBeVisible(); await expect(expiryPanel.getByLabel("Exact Association Material")).toHaveCount(0); expect(expiredApi.sends()).toEqual([]); await expired.close();
});

test("durable reload requires only an explicit read; zero, failure and unavailable results remain distinct", async ({ page }) => {
  const api = await fixture(page, { saved: true, zero: true, failRead: true });
  expect(api.reads.filter(path => path.endsWith("/association-suggestions"))).toHaveLength(0); await page.getByRole("button", { name: "Read Saved Suggestions" }).click(); await expect(page.locator("#association-suggestion-results").getByRole("alert")).toContainText("Synthetic result unavailable"); await expect(page.getByText(/No association was suggested/)).toHaveCount(0);
  await page.getByRole("button", { name: "Read Saved Suggestions" }).click(); await expect(page.getByText(/No association was suggested/)).toBeVisible(); await page.reload(); await expect(page.getByRole("button", { name: "Read Saved Suggestions" })).toBeVisible(); await expect(page.getByText(/No association was suggested/)).toHaveCount(0); expect(api.sends()).toEqual([]); expect(api.candidates()).toEqual([]);
  const stale = await page.context().newPage(); const staleApi = await fixture(stale, { saved: true, unavailable: true }); await stale.getByRole("button", { name: "Read Saved Suggestions" }).click(); await expect(stale.getByRole("button", { name: "Use Suggestion in Link Draft" })).toBeDisabled(); expect(staleApi.sends()).toEqual([]); await stale.close();
});


test("ordinary messages keep their edit and resend actions", async ({ page }) => {
  const api = await fixture(page, { ordinary: true });
  await page.getByRole("button", { name: "Open Copilot Panel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit This Prompt and Resend" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Retry the Prompt for This Response" })).toBeEnabled();
  await page.getByRole("button", { name: "Edit This Prompt and Resend" }).click();
  await expect(page.getByLabel("Message Copilot")).toHaveValue("Ordinary synthetic question");
  expect(api.sends()).toEqual([]);
});
