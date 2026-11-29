import { expect, test, type Page } from "@playwright/test";

const REVISION = "external_note_revision_synthetic_b3";
const INSTRUMENT = "equity:US:SYNTECH";
const CONVERSATION = "agent_conversation_synthetic_b3";
const AT = "2026-10-23T00:00:00Z";
const PRIVATE_NOTE = "PRIVATE_NOTE_B3_EXCLUDED";
const PRIVATE_C1 = "PRIVATE_C1_B3_EXCLUDED";
const PRIVATE_G = "PRIVATE_G_B3_EXCLUDED";
const note = { note_revision_id: REVISION, note_id: "external_note_synthetic_b3", version: 1, title: "Synthetic B3 note", instrument_id: INSTRUMENT, coverage: "FULL", observed_at: AT, change: "NEW_USER_NOTE" };
const conversation = { conversation_id: CONVERSATION, owner_principal: "local-console", title: "Synthetic B3 session", status: "ACTIVE", rolling_summary: "", summary_through_sequence: 0, next_message_sequence: 1, version: 1, created_at: AT, updated_at: AT };
const pending = { action_id: "agent_pending_synthetic_b3", conversation_id: CONVERSATION, capability: "research_memory_append", operation: "journal", presented_summary: "Synthetic action awaiting separate review", status: "PRESENTED", version: 1, expires_at: "2027-01-01T00:00:00Z", confirmation_details: [] };
function technical(read: number) {
  return { result: { ok: true, as_of: AT, fetched_at: AT, freshness: "STALE", sources: [{ name: "SYNTHETIC_B3_PROVIDER", role: "PRIMARY", retrieved_at: AT, data_delay_seconds: null }], warnings: [{ code: "INCOMPLETE_WEEK", message: "Synthetic current week is incomplete" }], data: { instrument_id: INSTRUMENT, as_of: AT, bar_as_of: AT, price_basis: "SYNTHETIC_USD_SPLIT_ADJUSTED", algorithm_version: "synthetic-b3-v1", timeframes: [
    { interval: "1d", trend_state: read > 1 ? "REPLACED_SOURCE" : "UP", momentum_state: null, bar_as_of: AT, bar_count: 250, levels: [] },
    { interval: "1w", trend_state: "DOWN", bar_as_of: AT, bar_count: 50, levels: [] },
  ] } } };
}
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function mock(page: Page, options: { disabled?: boolean; statusGate?: Promise<void>; pendingGate?: Promise<void>; pending?: boolean } = {}) {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  let technicalReads = 0;
  let messages: Record<string, unknown>[] = [];
  await page.route("**/api/console/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({ json: value, status });
    if (request.method() === "POST") {
      const body = request.postDataJSON(); writes.push({ path, body });
      if (path === "/api/tools/invoke") {
        expect(body.tool_name).toBe("technical_get_snapshot");
        expect(body.arguments.instrument_id).toBe(INSTRUMENT);
        return json(technical(++technicalReads));
      }
      if (path.endsWith("/messages/stream")) {
        messages = [{ message_id: "agent_message_synthetic_b3_answer", conversation_id: CONVERSATION, sequence: 1, role: "ASSISTANT", content: "Synthetic explanation for review.", created_at: AT }];
        return route.fulfill({ contentType: "text/event-stream", body: `event: completed\ndata: ${JSON.stringify({ conversation_id: CONVERSATION })}\n\n` });
      }
      return json({ detail: "Unexpected mutation" }, 403);
    }
    reads.push(path);
    if (path === "/api/session") return json({ token: "synthetic-b3-console-session-token-only" });
    if (path === "/api/note-desk") return json({ data: { items: [note], has_more: false } });
    if (path === `/api/note-desk/${REVISION}`) return json({ data: { ...note, blocks: [{ index: 0, speaker_kind: "USER", speaker_label: "Synthetic owner" }], content: url.searchParams.get("include_content") === "true" ? { block_index: 0, text_offset: 0, speaker_kind: "USER", text: PRIVATE_NOTE } : null, portfolio_context: { status: "AVAILABLE", items: [], next_cursor: null } } });
    if (path === "/api/agent/status") {
      await options.statusGate;
      return json({ enabled: !options.disabled, configured: !options.disabled, available: !options.disabled, state: options.disabled ? "DISABLED" : "READY", diagnostics: [], default_model_id: "fixture", providers: options.disabled ? [] : [{ id: "fixture", provider: "fixture", model: "synthetic", api_style: "responses", reasoning_mode: "effort", reasoning_effort: "high", reasoning_efforts: ["high"], is_default: true }], models: [], components: {} });
    }
    if (path === "/api/agent/providers/fixture/models") return json({ provider_id: "fixture", default_model: "synthetic", reasoning_mode: "effort", models: [{ id: "synthetic", label: "synthetic", is_default: true, reasoning_efforts: ["high"] }], fetched_at: AT });
    if (path === "/api/agent/conversations") return json({ items: [conversation] });
    if (path.endsWith("/messages")) return json({ items: messages });
    if (path.endsWith("/pending-actions")) { await options.pendingGate; return json({ items: options.pending ? [pending] : [] }); }
    if (path.endsWith("/turns")) return json({ items: [], latest_turn: null });
    if (path.endsWith("/metrics")) return json({ metrics: { conversation_id: CONVERSATION, turn_statuses: {} } });
    return json({ items: [] });
  });
  return { writes, reads, agentWrites: () => writes.filter(item => item.path.startsWith("/api/agent/")) };
}
async function openTechnical(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByText("分析与仓位", { exact: true }).click();
  await page.getByRole("button", { name: "读取技术摘要", exact: true }).click();
  await page.getByText("让 Copilot 解释技术结果", { exact: true }).click();
  await page.getByRole("checkbox", { name: "B1 日线与周线技术摘要", exact: true }).check();
  await expect(page.getByRole("textbox", { name: "将预填给 Copilot 的技术上下文", exact: true })).toHaveValue(/SYNTHETIC_B3_PROVIDER/);
}
const prefill = (page: Page) => page.getByRole("button", { name: "预填 Copilot 草稿", exact: true });

test("first lazy prefill waits for durable context, preserves edits, and explicit Send excludes private selection", async ({ page }) => {
  const hydration = gate();
  const state = await mock(page, { pendingGate: hydration.promise });
  await openTechnical(page);
  await page.getByRole("button", { name: "添加关键假设", exact: true }).click();
  await page.getByRole("textbox", { name: "关键假设 1", exact: true }).fill(PRIVATE_C1);
  await page.getByText("长期与战术仓位职责", { exact: true }).click();
  await page.getByLabel("长期仓位职责", { exact: true }).fill(PRIVATE_G);
  await expect(page.getByText(PRIVATE_NOTE, { exact: true })).toBeVisible();
  const visiblePrompt = await page.getByRole("textbox", { name: "将预填给 Copilot 的技术上下文", exact: true }).inputValue();
  for (const privateValue of [PRIVATE_NOTE, PRIVATE_C1, PRIVATE_G]) expect(visiblePrompt).not.toContain(privateValue);
  expect(state.agentWrites()).toEqual([]);
  expect(state.reads.some(path => path.startsWith("/api/agent/"))).toBe(false);
  await prefill(page).click();
  await expect.poll(() => state.reads.some(path => path.endsWith("/pending-actions"))).toBe(true);
  await expect(page.getByLabel("Message Copilot")).toHaveValue("");
  expect(state.agentWrites()).toEqual([]);
  hydration.release();
  const composer = page.getByLabel("Message Copilot");
  await expect(composer).toHaveValue(visiblePrompt);
  const edited = `Owner edited request\n${visiblePrompt}`;
  await composer.fill(edited);
  await prefill(page).click();
  await expect(page.getByText(/Copilot 已有草稿、附件或正在进行的操作/)).toBeVisible();
  await expect(composer).toHaveValue(edited);
  expect(state.agentWrites()).toEqual([]);
  await page.getByText(PRIVATE_NOTE, { exact: true }).evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range);
  });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(PRIVATE_NOTE);
  // Native activation preserves the selected source passage while submitting the form.
  await page.getByRole("button", { name: "Send Message", exact: true }).evaluate(element => (element as HTMLButtonElement).click());
  await expect.poll(() => state.agentWrites().length).toBe(1);
  const body = state.agentWrites()[0].body;
  expect(body.content).toBe(edited);
  expect(body.question_context_token).toBeUndefined();
  const serialized = JSON.stringify(body);
  for (const privateValue of [PRIVATE_NOTE, PRIVATE_C1, PRIVATE_G]) expect(serialized).not.toContain(privateValue);
  expect(state.writes.filter(item => item.path === "/api/tools/invoke")).toHaveLength(1);
});

test("disabled Copilot keeps the visible prompt and sends nothing", async ({ page }) => {
  const state = await mock(page, { disabled: true });
  await openTechnical(page);
  const visiblePrompt = await page.getByRole("textbox", { name: "将预填给 Copilot 的技术上下文", exact: true }).inputValue();
  await prefill(page).click();
  await expect(page.getByText(/Copilot 尚未就绪、未启用或未配置/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "将预填给 Copilot 的技术上下文", exact: true })).toHaveValue(visiblePrompt);
  await expect(page.getByLabel("Message Copilot")).toHaveValue("");
  expect(state.agentWrites()).toEqual([]);
});

test("replacing the technical source while lazy loading aborts the stale offer", async ({ page }) => {
  const ready = gate();
  const state = await mock(page, { statusGate: ready.promise });
  await openTechnical(page);
  await prefill(page).click();
  await expect.poll(() => state.reads.includes("/api/agent/status")).toBe(true);
  await page.getByRole("button", { name: "读取技术摘要", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "将预填给 Copilot 的技术上下文", exact: true })).toHaveValue(/REPLACED_SOURCE/);
  ready.release();
  await expect(page.getByRole("combobox", { name: "Copilot Model", exact: true })).toHaveValue("synthetic");
  await expect(page.getByLabel("Message Copilot")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Send Message", exact: true })).toBeDisabled();
  expect(state.agentWrites()).toEqual([]);
  await prefill(page).click();
  await expect(page.getByLabel("Message Copilot")).toHaveValue(/REPLACED_SOURCE/);
  expect(state.agentWrites()).toEqual([]);
});

test("an attached image prevents replacing an otherwise empty composer", async ({ page }) => {
  const state = await mock(page);
  await openTechnical(page);
  await prefill(page).click();
  const composer = page.getByLabel("Message Copilot");
  await expect(composer).toHaveValue(/SYNTHETIC_B3_PROVIDER/);
  await composer.fill("");
  await page.locator('#console-agent-panel input[type="file"]').setInputFiles({ name: "synthetic-b3.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jYQAAAAASUVORK5CYII=", "base64") });
  await expect(page.getByRole("button", { name: "Remove synthetic-b3.png", exact: true })).toBeVisible();
  await prefill(page).click();
  await expect(page.getByText(/Copilot 已有草稿、附件或正在进行的操作/)).toBeVisible();
  await expect(composer).toHaveValue("");
  await expect(page.getByRole("button", { name: "Remove synthetic-b3.png", exact: true })).toBeVisible();
  expect(state.agentWrites()).toEqual([]);
});

test("a pending action discovered during initial hydration blocks the first prefill", async ({ page }) => {
  const hydration = gate();
  const state = await mock(page, { pending: true, pendingGate: hydration.promise });
  await openTechnical(page);
  await prefill(page).click();
  await expect.poll(() => state.reads.some(path => path.endsWith("/pending-actions"))).toBe(true);
  await expect(page.getByLabel("Message Copilot")).toHaveValue("");
  hydration.release();
  await expect(page.getByRole("group", { name: "Pending Action Confirmation", exact: true })).toBeVisible();
  await expect(page.getByText(/Copilot 已有草稿、附件或正在进行的操作/)).toBeVisible();
  await expect(page.getByLabel("Message Copilot")).toHaveValue("");
  expect(state.agentWrites()).toEqual([]);
});
