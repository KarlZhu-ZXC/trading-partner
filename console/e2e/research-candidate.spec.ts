import { expect, test, type Page, type Route } from "@playwright/test";

const SUBJECT_ID = "case_019ff000-0000-7000-8000-000000000001";
const CANDIDATE_ID = "run_019ff000-0000-7000-8000-000000000002";
const SOURCE_REVISION_ID = "external_note_revision_019ff000-0000-7000-8000-000000000004";
const CREATED_SUBJECT_ID = "case_019ff000-0000-7000-8000-000000000005";
const EXISTING_PLAN_SUBJECT_ID = "case_019ff000-0000-7000-8000-000000000008";
const SOURCE_TOKEN = SOURCE_REVISION_ID.replace(/[^a-zA-Z0-9]/g, "").slice(-12);
const CONFIRMED_REVISION_ID = "rev_019ff000-0000-7000-8000-000000000010";

const candidate = {
  candidate_id: CANDIDATE_ID,
  subject_id: SUBJECT_ID,
  thesis_id: "thesis_019ff000-0000-7000-8000-000000000003",
  target_revision_no: 1,
  kind: "thesis_revision",
  confirmation_mode: "strict_review",
  status: "proposed",
  proposed_at: "2026-08-20T10:00:00Z",
  expires_at: "2026-08-27T10:00:00Z",
  proposed_by: "user",
  proposed_by_rationale: "New evidence requires a narrower judgment.",
  reviewed_at: null,
  reviewed_by: null,
  review_note: null,
  rejection_reason: null,
  idempotency_key: "candidate-e2e",
  payload: {
    kind: "thesis_revision",
    title: "Test Thesis Revision",
    statement: "Demand remains resilient.",
    rationale: "Recent evidence supports the revision.",
    confidence_band: "medium",
    rating: "watch",
    invalidation_check_note: "Reject if demand falls below the stated threshold.",
    thesis_role: "primary",
    thesis_status: "active",
    assumptions: [],
    invalidations: [],
  },
};

const observationResearchDraft = {
  source: {
    note_revision_id: SOURCE_REVISION_ID,
    note_id: "external_note_019ff000-0000-7000-8000-000000000006",
    note_version: 4,
    coverage: "FULL",
    title: "AAPL Living Note",
    instrument_id: "equity:US:AAPL",
    observed_at: "2026-08-28T10:00:00Z",
    analysis_kind: "ESCALATED_REVIEW",
    analysis_id: "review_019ff000-0000-7000-8000-000000000007",
    provider: "opencode_go",
    model: "qwen3.8-max",
    created_at: "2026-08-28T10:01:00Z",
  },
  payload: {
    material_change_summary: "USER sees a range-top setup that still needs confirmation.",
    viewpoints: [
      {
        speaker_kind: "USER",
        speaker_label: "USER",
        summary: "USER thesis text: wait for a confirmed breakout.",
        direction: "SIDEWAYS",
        holding_horizon: "medium",
        structure: "Range remains intact.",
        source_block_ordinals: [1, 2],
      },
      {
        speaker_kind: "NAMED_PERSON",
        speaker_label: "External Analyst",
        summary: "Analyst says momentum may improve.",
        direction: "UPSIDE",
        holding_horizon: "short",
        structure: "Watch resistance.",
        source_block_ordinals: [3],
      },
    ],
    user_scenarios: [
      { scenario: "UPSIDE", action: "REVIEW", condition: "Close above resistance.", confirmation: "Confirm with a second close.", loss_boundary: "Return to range." },
      { scenario: "SIDEWAYS", action: "NO_ACTION", condition: "Remain in range.", confirmation: "Review next catalyst.", loss_boundary: "No loss boundary yet." },
      { scenario: "PULLBACK", action: "REVIEW", condition: "Hold support.", confirmation: "Check volume.", loss_boundary: "Support failure." },
      { scenario: "INVALIDATION", action: "REVIEW", condition: "Thesis breaks.", confirmation: "Reassess evidence.", loss_boundary: "Retire the Thesis." },
    ],
    catalysts: ["Next earnings call"],
    key_levels: ["USER reference level 180; verify speaker and date."],
    missing_evidence: ["Volume confirmation"],
    contradictions: ["Analyst view differs from USER view."],
  },
  warnings: [],
};

const importedPlanNotes = [
  `Observation revision: ${SOURCE_REVISION_ID} (v4)\nAnalysis: ESCALATED_REVIEW · qwen3.8-max · review_019ff000-0000-7000-8000-000000000007`,
  "USER thesis text: wait for a confirmed breakout.\nDirection: SIDEWAYS; horizon: medium.\nStructure: Range remains intact.\nSource blocks: 1, 2",
  "UPSIDE · REVIEW\nCondition: Close above resistance.\nConfirmation: Confirm with a second close.\nLoss boundary: Return to range.\n\nSIDEWAYS · NO_ACTION\nCondition: Remain in range.\nConfirmation: Review next catalyst.\nLoss boundary: No loss boundary yet.\n\nPULLBACK · REVIEW\nCondition: Hold support.\nConfirmation: Check volume.\nLoss boundary: Support failure.\n\nINVALIDATION · REVIEW\nCondition: Thesis breaks.\nConfirmation: Reassess evidence.\nLoss boundary: Retire the Thesis.",
  "Parsed change summary\nUSER sees a range-top setup that still needs confirmation.\n\nParsed level references (verify speaker, date, and role before use)\n- USER reference level 180; verify speaker and date.\n\nCatalyst references\n- Next earnings call\n\nMissing evidence\n- Volume confirmation\n\nContradictions to review\n- Analyst view differs from USER view.",
].join("\n\n");

function researchPayload(includeCandidate: boolean, created = false, existingPlan = false) {
  const subjectId = created ? CREATED_SUBJECT_ID : SUBJECT_ID;
  const resolvedSubjectId = existingPlan ? EXISTING_PLAN_SUBJECT_ID : subjectId;
  const subjectTitle = created ? "AAPL Observation Research" : existingPlan ? "AAPL Existing Plan" : "Candidate Review E2E";
  const subjectInstrument = created || existingPlan ? "equity:US:AAPL" : "equity:US:TEST";
  const existingPlanData = existingPlan ? {
    plan_id: "trade_plan_existing",
    version: 2,
    thesis_id: "thesis_existing",
    instrument_id: "equity:US:AAPL",
    status: "DRAFT",
    currency: "USD",
    reference_price: "100",
    reference_price_at: "2026-08-28T09:00:00Z",
    valid_from: "2026-08-28T09:00:00Z",
    valid_until: null,
    target_position_percent: "20",
    max_position_percent: "30",
    risk_budget_percent: "5",
    stop_price: "90",
    notes: importedPlanNotes,
    conditions: [{ condition_code: `obs_upside_${SOURCE_TOKEN}`, phase: "REVIEW", mode: "MANUAL", description: "Existing imported condition", severity: "MEDIUM" }],
  } : null;
  return {
    subjects: [{
      subject: {
        subject_id: resolvedSubjectId,
        subject_type: "company",
        title: subjectTitle,
        summary: "Verify explicit review behavior.",
        primary_instrument_id: subjectInstrument,
        status: "active",
        topic_tags: [],
        linked_subject_ids: [],
        created_at: "2026-08-20T09:00:00Z",
        updated_at: "2026-08-20T10:00:00Z",
      },
      state: {
        ok: true,
        data: {
          theses: existingPlan ? [{ thesis_id: "thesis_existing", title: "Existing Thesis", status: "ACTIVE", role: "PRIMARY" }] : [],
          latest_revisions: [],
          assumptions: [],
          invalidations: [],
          open_questions: [],
          watchlist_items: [],
          pending_candidates: includeCandidate && !created ? [candidate] : [],
          current_trade_plan: existingPlanData,
          trade_plan_versions: existingPlanData ? [existingPlanData] : [],
        },
        warnings: [],
        errors: [],
        degraded: false,
      },
    }],
    subject_list: { pages: [], total: 1, page_size: 200 },
  };
}

async function mockResearchApi(page: Page, rejectSucceeds: boolean, existingPlan = false, draftThesis: boolean | "with-live-primary" = false, dropProposal?: "before-save" | "after-save", dropCreation?: "before-save" | "after-save", dropConfirmation = false) {
  let rejected = false;
  let activation: typeof candidate | null = null;
  let created = false;
  let creationKey: string | undefined;
  let draftRevision = 1;
  const decisionBodies: unknown[] = [];
  const otherPending = dropProposal === "after-save" ? [{
    ...candidate, candidate_id: "run_019ff000-0000-7000-8000-000000000009",
    subject_id: EXISTING_PLAN_SUBJECT_ID,
    payload: { ...candidate.payload, title: "Different pending Thesis" },
  }] : [];
  await page.route("**/api/console/api/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/console", "");
    const json = (value: unknown, status = 200) => route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(value),
    });
    if (path === "/api/session") return json({ token: "e2e-session-token-0000000000000000" });
    if (path === "/api/research") {
      const payload = researchPayload(!rejected, created, existingPlan);
      if (url.searchParams.get("scope") === "subject") {
        for (const item of payload.subjects) Object.assign(item.state.data, { subject: item.subject });
      }
      if (draftThesis) {
        const state = payload.subjects[0].state.data;
        state.theses = [{ thesis_id: "thesis_existing", title: "Draft Thesis", status: "draft", role: "primary" }];
        if (draftThesis === "with-live-primary") state.theses.push({
          thesis_id: "thesis_live_primary", title: "Current Primary Thesis", status: "active", role: "primary",
        });
        Object.assign(state, { latest_revisions: [{ thesis_id: "thesis_existing", revision_no: draftRevision, ...candidate.payload, thesis_status: "draft" }] });
        state.pending_candidates = activation && !rejected ? [...otherPending, activation] : otherPending;
      }
      return json(payload);
    }
    if (path === `/api/observations/${SOURCE_REVISION_ID}/research-draft`) return json({ data: observationResearchDraft });
    if (path === "/api/research/subject-creation-receipt") {
      const key = url.searchParams.get("key");
      return json({ key, receipt: created && key === creationKey
        ? { case_id: CREATED_SUBJECT_ID, primary_instrument_id: observationResearchDraft.source.instrument_id }
        : null });
    }
    if (path === `/api/research/${EXISTING_PLAN_SUBJECT_ID}/thesis-proposal-receipt`) {
      const key = url.searchParams.get("key");
      return json({ subject_id: EXISTING_PLAN_SUBJECT_ID, key, receipt: activation && activation.idempotency_key === key
        ? { candidate_id: activation.candidate_id, status: activation.status,
          ...(activation.status === "confirmed" ? { revision_id: CONFIRMED_REVISION_ID } : {}) } : null });
    }
    if (path === `/api/research/${EXISTING_PLAN_SUBJECT_ID}/thesis-revisions/${CONFIRMED_REVISION_ID}`) {
      return json({ data: { ...candidate.payload, subject_id: EXISTING_PLAN_SUBJECT_ID, thesis_id: "thesis_existing",
        revision_id: CONFIRMED_REVISION_ID, revision_no: 2, confirmed_by: "user" } });
    }
    if (path.startsWith("/api/monitors")) return json({ dashboard: { ok: true, data: { items: [] } } });
    if (path === "/api/tools/invoke" && request.method() === "POST") {
      const body = request.postDataJSON();
      decisionBodies.push(body);
      if (!rejectSucceeds) {
        return json({
          result: {
            ok: false,
            errors: [{ code: "CANDIDATE_REJECT_FAILED", message: "Candidate could not be rejected." }],
          },
        });
      }
      const requestBody = (body as { arguments?: { request?: {
        operation?: string; action?: string; case_id: string; thesis_id: string;
        idempotency_key: string; payload: typeof candidate.payload; proposed_by_rationale: string;
      } } }).arguments?.request;
      if (requestBody?.operation === "create") {
        const drop = dropCreation;
        dropCreation = undefined;
        if (drop === "before-save") return route.abort("failed");
        created = true;
        creationKey = requestBody.idempotency_key;
        if (drop === "after-save") return route.abort("failed");
        return json({ result: { ok: true, data: { case_id: CREATED_SUBJECT_ID } } });
      }
      if (requestBody?.operation === "thesis_revision") {
        const drop = dropProposal;
        dropProposal = undefined;
        if (drop === "before-save") return route.abort("failed");
        activation = { ...candidate, subject_id: requestBody.case_id, thesis_id: requestBody.thesis_id,
          idempotency_key: requestBody.idempotency_key, payload: requestBody.payload,
          proposed_at: "2026-08-29T10:00:00Z", proposed_by_rationale: requestBody.proposed_by_rationale };
        if (drop === "after-save") return route.abort("failed");
        return json({ result: { ok: true, data: activation } });
      }
      rejected = true;
      if (dropConfirmation && activation && requestBody?.action === "confirm") {
        dropConfirmation = false;
        activation = { ...activation, status: "confirmed" };
        draftRevision = 3;
        return route.abort("failed");
      }
      return json({ result: { ok: true, data: { candidate: {
        ...candidate, status: requestBody?.action === "confirm" ? "confirmed" : "rejected",
      } } } });
    }
    return json({});
  });
  return { decisionBodies, advanceDraft: () => { draftRevision += 1; } };
}

test("Reject Candidate submits the exact rationale and removes the reviewed Candidate", async ({ page }) => {
  const api = await mockResearchApi(page, true);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  await expect(page.getByText("Test Thesis Revision", { exact: false }).first()).toBeVisible();

  const card = page.locator(".research-candidate").first();
  await card.getByLabel("Candidate Rejection Reason").fill("Evidence does not support this revision.");
  await card.getByRole("button", { name: "Reject Candidate" }).click();

  await expect(page.locator(".research-candidate")).toHaveCount(0);
  expect(api.decisionBodies).toEqual([{
    tool_name: "research_judgment_confirm",
    arguments: {
      request: {
        operation: "candidate",
        candidate_id: CANDIDATE_ID,
        action: "reject",
        reviewed_by: "user",
        submitted_via: "direct",
        rejection_reason: "Evidence does not support this revision.",
      },
    },
    confirmation: "research_judgment_confirm",
  }]);
});

test("a lost Subject creation response resumes the original note after reload", async ({ page }) => {
  const api = await mockResearchApi(page, true, false, false, undefined, "after-save");
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  await page.locator(".research-editor-card").getByRole("button", { name: "Create Research Subject" }).click();
  await expect(page.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Check Saved Research Subject" }).click();
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(editor.getByLabel("Statement")).toHaveValue(/confirmed breakout/);
  const url = new URL(page.url());
  expect(url.searchParams.get("draft_subject")).toBe(CREATED_SUBJECT_ID);
  expect(url.searchParams.get("note_revision_id")).toBe(SOURCE_REVISION_ID);
  expect(api.decisionBodies).toHaveLength(1);
});

test("an interrupted Subject request is retried explicitly with the original payload", async ({ page }) => {
  const api = await mockResearchApi(page, true, false, false, undefined, "before-save");
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  const editor = page.locator(".research-editor-card");
  await editor.getByRole("textbox", { name: /Title$/ }).fill("My reviewed scope");
  await editor.getByRole("button", { name: "Create Research Subject" }).click();
  await expect(page.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  await page.getByRole("button", { name: "Check Saved Research Subject" }).click();
  await expect(page.getByText(/No saved Research Subject was found/)).toBeVisible();
  expect(api.decisionBodies).toHaveLength(1);
  await page.getByRole("button", { name: "Retry Original Request" }).click();
  await expect(page.getByRole("region", { name: "Create Thesis", exact: true })).toBeVisible();
  expect(api.decisionBodies).toHaveLength(2);
  expect(api.decisionBodies[1]).toEqual(api.decisionBodies[0]);
});

test("Reject Candidate keeps a failed decision error on its own card", async ({ page }) => {
  await mockResearchApi(page, false);
  await page.goto(`/research#subject-${SUBJECT_ID}`);
  const card = page.locator(".research-candidate").first();
  await card.getByLabel("Candidate Rejection Reason").fill("The evidence is incomplete.");
  await card.getByRole("button", { name: "Reject Candidate" }).click();

  await expect(card.getByRole("alert")).toContainText("CANDIDATE_REJECT_FAILED");
  await expect(card).toBeVisible();
});

test("Observation without a Subject opens one prefilled Research draft", async ({ page }) => {
  await mockResearchApi(page, true);
  await page.goto("/research?create=observation&instrument_id=equity%3AUS%3AAFRM&title=AFRM");

  await expect(page.getByLabel("Title")).toHaveValue("AFRM Research");
  await expect(page.getByLabel("Primary Instrument ID")).toHaveValue("equity:US:AFRM");
  await expect(page.getByLabel("Summary")).toHaveValue(/evolving external observations/);
  await expect(page.getByRole("button", { name: "Create Research Subject" })).toBeVisible();
});

test("Observation Review keeps only the exact revision in the URL and previews safe source context", async ({ page }) => {
  await mockResearchApi(page, true);
  await page.goto(`/research?create=observation&note_revision_id=${SOURCE_REVISION_ID}`);

  const url = new URL(page.url());
  expect(url.searchParams.get("note_revision_id")).toBe(SOURCE_REVISION_ID);
  expect(page.url()).not.toContain("AAPL%20Living%20Note");
  expect(page.url()).not.toContain("qwen3.8-max");
  expect(page.url()).not.toContain("USER%20thesis");
  await expect(page.getByText("AAPL Living Note", { exact: true })).toBeVisible();
  await expect(page.getByText("USER thesis text: wait for a confirmed breakout.", { exact: true })).toBeVisible();
  await expect(page.getByText("USER reference level 180; verify speaker and date.", { exact: true })).toBeVisible();
  await expect(page.getByText("External Analyst", { exact: true })).toBeVisible();
  await expect(page.locator(".research-observation-source-meta").getByText(/qwen3\.8-max/)).toBeVisible();
});

test("Creating an Observation Research Subject opens a USER Thesis draft and preserves manual Plan seeds", async ({ page }) => {
  const api = await mockResearchApi(page, true);
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  await page.locator(".research-editor-card").getByRole("button", { name: "Create Research Subject", exact: true }).click();

  const statement = page.getByLabel("Statement");
  await expect(statement).toHaveValue("USER thesis text: wait for a confirmed breakout.");
  await expect(statement).not.toHaveValue(/External Analyst/);
  await expect(page.getByText("USER reference level 180; verify speaker and date.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Bound Thesis")).not.toBeVisible();
  await expect(page.getByLabel("Risk Budget %")).not.toBeVisible();
  expect(api.decisionBodies).toHaveLength(1);
  expect((api.decisionBodies[0] as { arguments?: { request?: { operation?: string } } }).arguments?.request?.operation).toBe("create");

  await page.reload();
  const createdUrl = new URL(page.url());
  expect(createdUrl.hash).toBe(`#subject-${CREATED_SUBJECT_ID}`);
  expect(createdUrl.searchParams.get("create")).toBeNull();
  await expect(page.getByRole("button", { name: "Close Create", exact: true })).toHaveCount(0);
  expect(api.decisionBodies).toHaveLength(1);
  expect(api.decisionBodies.some((body) => (body as { arguments?: { request?: { operation?: string } } }).arguments?.request?.operation === "thesis_revision")).toBe(false);

  if (!await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).isVisible())
    await page.getByText("Optional Trade Plan", { exact: true }).click();
  await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).click();
  await expect(page.getByLabel("Plan Notes")).toHaveValue(/USER thesis text: wait for a confirmed breakout/);
  await expect(page.getByLabel("Condition Meaning")).toHaveCount(4);
  await expect(page.getByLabel("Condition Meaning").first()).toHaveValue(/Close above resistance/);
  expect(api.decisionBodies.every((body) => (body as { arguments?: { request?: { operation?: string } } }).arguments?.request?.operation === "create")).toBe(true);
});

test("edited note Thesis survives cancelled subject switch, refresh and editor close", async ({ page }) => {
  const api = await mockResearchApi(page, true, true);
  const original = researchPayload(false, false, true);
  const other = researchPayload(false, false, false).subjects[0];
  await page.route("**/api/console/api/research?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const subjects = [...original.subjects, other];
    return route.fulfill({ json: {
      ...original, subjects: params.get("scope") === "subject"
        ? subjects.filter(item => item.subject.subject_id === params.get("subject_id")).map(item => ({
          ...item, state: { ...item.state, data: { ...item.state.data, subject: item.subject } },
        })) : subjects,
      subject_list: { ...original.subject_list, total: 2 },
    } });
  });
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  const statement = editor.getByRole("textbox", { name: "Statement", exact: true });
  const revised = "My handwritten judgment with an exact source.";
  await statement.fill(revised);
  let switchPrompt = "";
  page.once("dialog", async dialog => { switchPrompt = dialog.message(); await dialog.dismiss(); });
  await page.getByText(other.subject.title, { exact: true }).click();
  expect(switchPrompt).toContain("unsaved Thesis changes");
  await expect(page).toHaveURL(new RegExp(`#subject-${EXISTING_PLAN_SUBJECT_ID}$`));
  await expect(statement).toHaveValue(revised);
  const cancelledRefresh = new Promise<string>(resolve => {
    page.once("dialog", async dialog => { await dialog.dismiss(); resolve(dialog.type()); });
  });
  await page.evaluate(() => window.location.reload());
  expect(await cancelledRefresh).toBe("beforeunload");
  await expect(statement).toHaveValue(revised);
  page.once("dialog", async dialog => { await dialog.accept(); });
  await page.reload();
  await expect(statement).toHaveValue(revised);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("trading-partner:note-thesis-draft:v1")!).changes))
    .toEqual({ statement: revised });
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Discard Thesis Changes?" });
  await dialog.getByRole("button", { name: "Keep Editing" }).click();
  await expect(statement).toHaveValue(revised);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.getByRole("button", { name: "Discard Changes" }).click();
  await expect(editor).toHaveCount(0);
  await page.goto(`/research?draft_subject=${EXISTING_PLAN_SUBJECT_ID}&note_revision_id=${SOURCE_REVISION_ID}`);
  await expect(statement).toHaveValue(/confirmed breakout/);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.getByText(other.subject.title, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT_ID}$`));
  expect(api.decisionBodies).toEqual([]);
});

test("a full note can propose an active Thesis directly without a model or Plan", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, "with-live-primary");
  await page.route("**/api/console/api/note-desk", route => route.fulfill({ json: { data: { items: [{
    ...observationResearchDraft.source, version: 4, change: "USER_TEXT_CHANGED",
  }] } } }));
  let instrument = observationResearchDraft.source.instrument_id;
  let passageAttempts = 0;
  await page.route(`**/api/console/api/note-desk/${SOURCE_REVISION_ID}?*`, route => {
    const offset = new URL(route.request().url()).searchParams.get("text_offset");
    if (offset === "24" && ++passageAttempts === 1) {
      return route.fulfill({ status: 409, json: { detail: "Synthetic passage read failure" } });
    }
    return route.fulfill({ json: { data: {
        ...observationResearchDraft.source, instrument_id: instrument,
        content: offset === "24"
          ? { block_index: 0, text_offset: 24, text: "Synthetic continuation.", speaker_kind: "USER" }
          : { block_index: 0, text_offset: 0, text: "Synthetic original source.", speaker_kind: "USER", next_text_offset: 24 },
      } } });
  });
  await page.route(`**/api/console/api/observations/${SOURCE_REVISION_ID}/research-draft`, route =>
    route.fulfill({ json: { data: {
      source: { ...observationResearchDraft.source, analysis_kind: null, model: null },
      payload: null, warnings: [],
    } } }));
  await page.goto("/");
  await page.getByRole("button", { name: /^Open Note ·/ }).click();
  await page.getByRole("link", { name: "Draft Thesis from Note", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#subject-${EXISTING_PLAN_SUBJECT_ID}$`));
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(editor.getByLabel("Statement")).toHaveValue("");
  await expect(editor.getByText("DRAFT", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Bound Thesis")).not.toBeVisible();
  await editor.getByLabel("Statement").fill("Wait for another quarter of operating evidence.");
  await editor.locator("summary").filter({ hasText: "Read Original Note" }).press("Enter");
  await expect(editor.getByText("Synthetic original source.", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Continue This Section" }).click();
  await expect(editor.getByRole("alert")).toContainText("笔记原文读取失败");
  await editor.getByRole("button", { name: "Retry Original Passage" }).press("Enter");
  await expect(editor.getByText("Synthetic continuation.", { exact: true })).toBeVisible();
  expect(passageAttempts).toBe(2);
  await expect(editor.getByLabel("Statement")).toHaveValue("Wait for another quarter of operating evidence.");
  expect(api.decisionBodies).toEqual([]);
  await editor.getByLabel("Rationale").fill("The source note records the owner's current concern.");
  await editor.getByLabel("Invalidation Check Note").fill("Recheck after the next filing.");
  const status = editor.getByRole("combobox", { name: "Candidate Status", exact: true });
  await expect(status).toBeVisible();
  await expect(status).toHaveValue("draft");
  await status.selectOption("active");
  const propose = editor.getByRole("button", { name: "Propose Candidate", exact: true });
  const role = editor.getByRole("combobox", { name: "Thesis Role", exact: true });
  await role.selectOption("primary");
  await expect(editor.getByRole("status").filter({ hasText: "already has a live Primary Thesis" })).toBeVisible();
  await expect(propose).toBeDisabled();
  await role.selectOption("competitor");
  expect(api.decisionBodies).toEqual([]);
  await propose.click();
  await page.getByRole("button", { name: "Review Saved Proposal", exact: true }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("trading-partner:note-thesis-draft:v1"))).toBeNull();
  const review = page.getByRole("region", { name: "Candidate Review Details" });
  const original = review.locator("summary").filter({ hasText: "Read Original Note" });
  await expect(original).toBeVisible();
  await expect(review.getByText("Synthetic original source.", { exact: true })).toHaveCount(0);
  instrument = "equity:US:MSFT";
  await original.press("Enter");
  await expect(review.getByText(/笔记原文读取失败/)).toBeVisible();
  await expect(review.getByText("Synthetic original source.", { exact: true })).toHaveCount(0);
  instrument = observationResearchDraft.source.instrument_id;
  await review.getByRole("button", { name: "Retry Original Passage" }).click();
  await expect(review.getByText("Synthetic original source.", { exact: true })).toBeVisible();
  const confirm = page.getByRole("button", { name: "Confirm Candidate", exact: true });
  await expect(confirm).toBeVisible();
  expect(api.decisionBodies).toHaveLength(1);
  expect(api.decisionBodies[0]).toMatchObject({ tool_name: "research_judgment_propose", arguments: { request: {
    case_id: EXISTING_PLAN_SUBJECT_ID, thesis_id: null, proposed_by_rationale: expect.stringContaining(SOURCE_REVISION_ID),
    payload: { thesis_status: "active", thesis_role: "competitor" },
  } } });
  await confirm.click();
  await expect.poll(() => api.decisionBodies.length).toBe(2);
  expect(api.decisionBodies[1]).toMatchObject({ tool_name: "research_judgment_confirm", arguments: { request: {
    candidate_id: CANDIDATE_ID, action: "confirm", reviewed_by: "user",
  } } });
});

test("a note draft retries its exact source without reloading Research", async ({ page }) => {
  const api = await mockResearchApi(page, true, true);
  let attempts = 0;
  await page.route(`**/api/console/api/observations/${SOURCE_REVISION_ID}/research-draft`, route => {
    attempts++;
    if (attempts === 1 || attempts === 4) return route.fulfill({ status: 409, json: { detail: "Original note temporarily unavailable" } });
    if (attempts === 2 || attempts === 5) return route.fulfill({ json: { data: {
      ...observationResearchDraft, source: { ...observationResearchDraft.source, note_revision_id: "other-revision" },
    } } });
    return route.fulfill({ json: { data: observationResearchDraft } });
  });
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  await expect(page.getByText("Original note temporarily unavailable", { exact: false })).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry Original Note" });
  await retry.click();
  await expect(page.getByText(/did not match the requested Observation revision/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Create Thesis", exact: true })).toHaveCount(0);
  await retry.click();
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(editor.getByLabel("Statement")).toHaveValue(/confirmed breakout/);
  await expect(page).toHaveURL(new RegExp(`#subject-${EXISTING_PLAN_SUBJECT_ID}$`));
  const statement = editor.getByLabel("Statement");
  await statement.fill("Keep this judgment while checking the original note.");
  const propose = editor.getByRole("button", { name: "Propose Candidate" });
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  await expect(retry).toBeVisible();
  await expect(propose).toBeDisabled();
  await retry.click();
  await expect(page.getByText(/did not match the requested Observation revision/)).toBeVisible();
  await expect(propose).toBeDisabled();
  await expect(statement).toHaveValue("Keep this judgment while checking the original note.");
  await retry.click();
  await expect(propose).toBeEnabled();
  await expect(statement).toHaveValue("Keep this judgment while checking the original note.");
  expect(attempts).toBe(6);
  expect(api.decisionBodies).toEqual([]);
});

test("a note draft waits for explicit selection among matching Subjects", async ({ page }) => {
  const api = await mockResearchApi(page, true, true);
  const existing = researchPayload(false, false, true).subjects[0];
  const second = { ...existing, subject: { ...existing.subject, subject_id: SUBJECT_ID, title: "Tactical Thesis" } };
  let secondAvailable = true;
  let detailArchived = false;
  let detailUnavailable = false;
  await page.route("**/api/console/api/research?**", route => {
    const query = new URL(route.request().url()).searchParams;
    const subjects = secondAvailable ? [existing, second] : [existing];
    return route.fulfill({ json: { subjects: query.get("scope") === "subject"
      ? subjects.filter(row => row.subject.subject_id === query.get("subject_id")).map(row => ({
        ...row,
        state: row === second && detailUnavailable
          ? { ok: false, errors: [{ code: "READ_FAILED", message: "Subject state unavailable" }] }
          : { ...row.state, data: { ...row.state.data, subject: {
          ...row.subject, status: row === second && detailArchived ? "archived" : "active",
        } } },
      })) : subjects } });
  });
  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  await expect(page.getByRole("heading", { name: "Choose a Research Subject" })).toBeVisible();
  await expect(page.getByLabel("Statement")).not.toBeVisible();
  const subject = page.getByRole("option", { name: /Tactical Thesis/ });
  await expect(subject).toHaveAttribute("aria-selected", "false");
  await subject.press("Enter");
  await expect(page.getByLabel("Statement")).toHaveValue(/confirmed breakout/);
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT_ID}$`));
  await page.reload();
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(editor.getByLabel("Statement")).toHaveValue(/confirmed breakout/);
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT_ID}$`));
  detailArchived = true;
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "no longer eligible for this note" })).toBeVisible();
  await expect(editor).toHaveCount(0);
  detailArchived = false;
  await page.reload();
  await expect(editor).toBeVisible();
  const editedStatement = "My original reasoning stays in this editor.";
  await editor.getByLabel("Statement").fill(editedStatement);
  detailUnavailable = true;
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  await expect(editor.getByRole("alert")).toContainText("could not be verified");
  await expect(editor.getByRole("button", { name: "Propose Candidate" })).toBeDisabled();
  await expect(editor.getByLabel("Statement")).toHaveValue(editedStatement);
  detailUnavailable = false;
  detailArchived = true;
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  await expect(editor.getByRole("alert")).toContainText("Your edits are still here");
  await expect(editor.getByRole("button", { name: "Propose Candidate" })).toBeDisabled();
  await expect(editor.getByLabel("Statement")).toHaveValue(editedStatement);
  detailArchived = false;
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  await expect(editor.getByRole("button", { name: "Propose Candidate" })).toBeEnabled();
  await expect(editor.getByLabel("Statement")).toHaveValue(editedStatement);
  secondAvailable = false;
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  const retryLibrary = page.getByRole("button", { name: "Retry Research Library", exact: true });
  await expect(retryLibrary).toBeVisible();
  await expect(editor.getByLabel("Statement")).toHaveValue(editedStatement);
  await expect(editor.getByRole("button", { name: "Propose Candidate" })).toBeDisabled();
  await expect(page).toHaveURL(new RegExp(`#subject-${SUBJECT_ID}$`));
  secondAvailable = true;
  await retryLibrary.click();
  await expect(editor.getByRole("button", { name: "Propose Candidate" })).toBeEnabled();
  await expect(editor.getByLabel("Statement")).toHaveValue(editedStatement);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Discard Changes", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Use Review in Thesis", exact: true })).toBeVisible();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Use Review in Thesis", exact: true }).click();
  await expect(editor).toBeVisible();
  secondAvailable = false;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Choose a Research Subject" })).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(api.decisionBodies).toEqual([]);
});

test("a note draft waits for a successful exact Subject read before opening", async ({ page }) => {
  const api = await mockResearchApi(page, true, true);
  const item = researchPayload(false, false, true).subjects[0];
  let reads = 0;
  await page.route(`**/api/console/api/research?scope=subject&subject_id=${EXISTING_PLAN_SUBJECT_ID}`, route => {
    reads++;
    return route.fulfill({ json: { subjects: [{ subject: { subject_id: EXISTING_PLAN_SUBJECT_ID },
      state: reads === 1
        ? { ok: false, errors: [{ code: "READ_FAILED", message: "Subject state unavailable" }] }
        : { ...item.state, data: { ...item.state.data, subject: item.subject } },
    }] } });
  });

  await page.goto(`/research?draft=thesis&note_revision_id=${SOURCE_REVISION_ID}`);
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(page.getByText(/Subject state unavailable/)).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText("Read Original Note", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry Research Detail" }).click();
  await expect(editor.getByLabel("Statement")).toHaveValue(/confirmed breakout/);
  await expect(page).toHaveURL(new RegExp(`draft_subject=${EXISTING_PLAN_SUBJECT_ID}`));
  expect(reads).toBe(2);
  expect(api.decisionBodies).toEqual([]);
});

test("Observation Review carryover is disabled for a Research Subject with the wrong Instrument", async ({ page }) => {
  await mockResearchApi(page, true);
  await page.goto(`/research?note_revision_id=${SOURCE_REVISION_ID}#subject-${SUBJECT_ID}`);
  await expect(page.getByText("INSTRUMENT CHECK REQUIRED", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Review in Thesis", exact: true })).toBeDisabled();
  await page.getByText("Optional Trade Plan", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Use Review in Plan Draft", exact: true })).toBeDisabled();
});

test("Existing Plan Review carryover preserves numeric fields and deduplicates notes and conditions", async ({ page }) => {
  const api = await mockResearchApi(page, true, true);
  await page.goto(`/research?note_revision_id=${SOURCE_REVISION_ID}#subject-${EXISTING_PLAN_SUBJECT_ID}`);
  if (!await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).isVisible())
    await page.getByText("Optional Trade Plan", { exact: true }).click();
  await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).click();

  await expect(page.getByRole("spinbutton", { name: "Reference Price", exact: true })).toHaveValue("100");
  await expect(page.getByLabel("Target Position %")).toHaveValue("20");
  await expect(page.getByLabel("Max Position %")).toHaveValue("30");
  await expect(page.getByLabel("Risk Budget %")).toHaveValue("5");
  await expect(page.getByLabel("Stop Price")).toHaveValue("90");
  await expect(page.getByLabel("Plan Notes")).toHaveValue(importedPlanNotes);
  await expect(page.getByLabel("Condition Code")).toHaveCount(4);
  await expect(page.getByLabel("Condition Code").first()).toHaveValue(`obs_upside_${SOURCE_TOKEN}`);
  expect(api.decisionBodies).toHaveLength(0);

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Plan Editor Open", exact: true })).toHaveCount(0);
  if (!await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).isVisible())
    await page.getByText("Optional Trade Plan", { exact: true }).click();
  await page.getByRole("button", { name: "Use Review in Plan Draft", exact: true }).click();
  await expect(page.getByLabel("Plan Notes")).toHaveValue(importedPlanNotes);
  await expect(page.getByLabel("Condition Code")).toHaveCount(4);
});


test("a note draft proposes a new Thesis without a Plan or position budget", async ({ page }) => {
  const api = await mockResearchApi(page, true);
  let allowDetail = false;
  await page.route(`**/api/console/api/research?scope=subject&subject_id=${CREATED_SUBJECT_ID}`, route =>
    allowDetail ? route.fallback() : route.fulfill({ status: 409, json: { detail: "Detail unavailable" } }));
  await page.goto(`/research?create=observation&note_revision_id=${SOURCE_REVISION_ID}`);
  await page.locator(".research-editor-card").getByRole("button", { name: "Create Research Subject", exact: true }).click();
  const editor = page.getByRole("region", { name: "Create Thesis", exact: true });
  await expect(page.getByRole("button", { name: "Retry Research Detail" })).toBeVisible();
  await expect(editor).toHaveCount(0);
  const resume = new URL(page.url());
  expect(resume.searchParams.get("draft_subject")).toBe(CREATED_SUBJECT_ID);
  expect(resume.searchParams.get("note_revision_id")).toBe(SOURCE_REVISION_ID);
  allowDetail = true;
  await page.reload();
  await expect(editor.getByRole("textbox", { name: "Statement", exact: true })).toHaveValue(/USER thesis text/);
  expect(api.decisionBodies).toHaveLength(1);
  await expect(page.getByLabel("Bound Thesis")).not.toBeVisible();
  await expect(page.getByLabel("Risk Budget %")).not.toBeVisible();
  await editor.getByRole("button", { name: "Propose Candidate", exact: true }).click();
  await expect.poll(() => api.decisionBodies.length).toBe(2);
  expect(api.decisionBodies[1]).toMatchObject({ tool_name: "research_judgment_propose", arguments: { request: {
    operation: "thesis_revision", thesis_id: null, payload: { kind: "thesis_revision", thesis_status: "draft" },
  } } });
});


test("draft activation stays in Thesis and requires a separate exact confirmation", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, true);
  const confirmedRevision = "rev_confirmed_activation";
  const confirmationReads: string[] = [];
  await page.route("**/api/console/api/tools/invoke", async route => {
    const request = route.request().postDataJSON().arguments.request;
    if (request.action !== "confirm") return route.fallback();
    api.decisionBodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { result: { ok: true, data: {
      affected_entity_type: "thesis_revision", affected_entity_id: confirmedRevision,
      candidate: { candidate_id: CANDIDATE_ID, status: "confirmed", subject_id: EXISTING_PLAN_SUBJECT_ID },
    } } } });
  });
  await page.route(`**/api/console/api/research/${EXISTING_PLAN_SUBJECT_ID}/thesis-revisions/*`, route => {
    confirmationReads.push(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return route.fulfill({ json: { data: {
      revision_id: confirmedRevision, subject_id: EXISTING_PLAN_SUBJECT_ID,
      thesis_id: "thesis_existing", revision_no: 2, statement: "The newly confirmed statement",
    } } });
  });
  await page.goto(`/research?subject_id=${EXISTING_PLAN_SUBJECT_ID}&section=thesis`);
  await page.getByRole("button", { name: "Activate Thesis", exact: true }).click();
  const editor = page.getByRole("region", { name: "Edit Thesis Revision", exact: true });
  await expect(editor.getByRole("textbox", { name: "Statement", exact: true })).toHaveValue(candidate.payload.statement);
  await expect(editor.getByRole("combobox", { name: "Candidate Status", exact: true })).toHaveValue("active");
  expect(api.decisionBodies).toHaveLength(0);
  await editor.getByRole("button", { name: "Propose Candidate", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Thesis", exact: true })).toHaveAttribute("aria-selected", "true");
  const review = page.getByRole("article").filter({ hasText: CANDIDATE_ID });
  await expect(review).toBeFocused();
  await expect(review).toBeInViewport();
  expect(api.decisionBodies).toHaveLength(1);
  expect(api.decisionBodies[0]).toMatchObject({ tool_name: "research_judgment_propose", arguments: { request: { thesis_id: "thesis_existing", payload: { replaces_revision_no: 1, thesis_status: "active", statement: candidate.payload.statement } } } });
  await review.getByRole("button", { name: "Confirm Candidate", exact: true }).click();
  await expect.poll(() => api.decisionBodies.length).toBe(2);
  expect(api.decisionBodies[1]).toMatchObject({ tool_name: "research_judgment_confirm", arguments: { request: { candidate_id: CANDIDATE_ID, action: "confirm", reviewed_by: "user" } } });
  await expect(page.getByText("The newly confirmed statement", { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("revision_id")).toBe(confirmedRevision);
  expect(confirmationReads).toEqual([confirmedRevision]);
});

test("refresh exposes a newer Thesis without replacing the open draft or its base", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, true);
  await page.goto(`/research?subject_id=${EXISTING_PLAN_SUBJECT_ID}&section=thesis`);
  await page.getByRole("button", { name: "Activate Thesis", exact: true }).click();
  const editor = page.getByRole("region", { name: "Edit Thesis Revision", exact: true });
  const statement = editor.getByRole("textbox", { name: "Statement", exact: true });
  await statement.fill("Unsubmitted revision based on the previous judgment.");
  api.advanceDraft();
  await page.getByRole("button", { name: "Open Research Page Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Refresh\b/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Thesis v2 is now current" })).toBeVisible();
  await expect(editor.getByText("Based on Thesis v1")).toBeVisible();
  await expect(statement).toHaveValue("Unsubmitted revision based on the previous judgment.");
  await expect(editor.getByRole("button", { name: "Propose Candidate", exact: true })).toBeDisabled();
  await expect(page.getByRole("link", { name: "View Current Thesis in New Tab" })).toHaveAttribute("target", "_blank");
  expect(api.decisionBodies).toEqual([]);
});

test("a recovered Thesis receipt opens only its exact pending candidate without another write", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, true, "after-save");
  await page.goto(`/research?subject_id=${EXISTING_PLAN_SUBJECT_ID}&section=thesis`);
  await page.getByRole("button", { name: "Activate Thesis", exact: true }).click();
  await page.getByRole("button", { name: "Propose Candidate", exact: true }).click();
  await expect(page.getByText(/Save outcome is unconfirmed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Propose Candidate", exact: true })).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Check Saved Proposal", exact: true }).click();
  await expect(page.getByText(`Candidate ${CANDIDATE_ID} · PROPOSED.`, { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm Candidate", exact: true })).toHaveCount(2);
  const review = page.getByRole("button", { name: "Review Saved Proposal", exact: true });
  await review.focus();
  await page.keyboard.press("Enter");
  const exact = page.getByRole("article").filter({ hasText: CANDIDATE_ID });
  await expect(exact).toBeFocused();
  await expect(exact).toBeInViewport();
  expect(api.decisionBodies).toHaveLength(1);
  await exact.getByRole("button", { name: "Confirm Candidate", exact: true }).click();
  await expect.poll(() => api.decisionBodies.length).toBe(2);
  expect(api.decisionBodies[1]).toMatchObject({ tool_name: "research_judgment_confirm", arguments: { request: {
    candidate_id: CANDIDATE_ID, action: "confirm", reviewed_by: "user",
  } } });
  await expect(review).toHaveCount(0);
});

test("an explicit retry sends the original Thesis proposal and request identity", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, true, "before-save");
  await page.goto(`/research?subject_id=${EXISTING_PLAN_SUBJECT_ID}&section=thesis`);
  await page.getByRole("button", { name: "Activate Thesis", exact: true }).click();
  await page.getByRole("button", { name: "Propose Candidate", exact: true }).click();
  await page.getByRole("button", { name: "Check Saved Proposal", exact: true }).click();
  await expect(page.getByText(/No receipt was found yet/)).toBeVisible();
  expect(api.decisionBodies).toHaveLength(1);
  await page.getByRole("button", { name: "Retry Original Proposal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Confirm Candidate", exact: true })).toBeVisible();
  expect(api.decisionBodies).toEqual([api.decisionBodies[0], api.decisionBodies[0]]);
});

test("a lost Thesis confirmation opens its exact historical revision after refresh", async ({ page }) => {
  const api = await mockResearchApi(page, true, true, true, undefined, undefined, true);
  await page.goto(`/research?subject_id=${EXISTING_PLAN_SUBJECT_ID}&section=thesis`);
  await page.getByRole("button", { name: "Activate Thesis", exact: true }).click();
  await page.getByRole("button", { name: "Propose Candidate", exact: true }).click();
  const staleCandidate = page.getByRole("article").filter({ hasText: CANDIDATE_ID });
  await staleCandidate.getByRole("button", { name: "Confirm Candidate", exact: true }).click();
  await expect.poll(() => api.decisionBodies.length).toBe(2);
  await expect(page.getByRole("button", { name: "Check Saved Proposal" })).toBeEnabled();
  for (const action of ["Confirm Candidate", "Reject Candidate", "Withdraw Proposal"]) {
    await expect(staleCandidate.getByRole("button", { name: action, exact: true })).toBeDisabled();
  }
  await page.reload();
  const check = page.getByRole("button", { name: "Check Saved Proposal" });
  let checkedKey: string | null = null;
  await page.route("**/thesis-proposal-receipt?*", route => {
    checkedKey = new URL(route.request().url()).searchParams.get("key");
    return route.fulfill({ json: { subject_id: EXISTING_PLAN_SUBJECT_ID, key: checkedKey,
      receipt: { candidate_id: CANDIDATE_ID, status: "confirmed" } } });
  }, { times: 1 });
  await check.click();
  await expect(page.getByText("The proposal is confirmed. Its exact Thesis revision is unavailable. Check the saved proposal again.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Read Confirmed Revision", exact: true })).toHaveCount(0);
  expect(api.decisionBodies).toHaveLength(2);
  await page.reload();
  const recovered = page.waitForRequest(request => request.url().includes("/thesis-proposal-receipt?"));
  await check.click();
  expect(new URL((await recovered).url()).searchParams.get("key")).toBe(checkedKey);
  await expect(page.getByRole("heading", { name: "Saved Proposal" })).toBeVisible();
  await page.getByRole("button", { name: "Read Confirmed Revision", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Confirmed Thesis Revision" })).toBeVisible();
  await expect(page.getByText(CONFIRMED_REVISION_ID, { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("revision_id")).toBe(CONFIRMED_REVISION_ID);
  expect(api.decisionBodies).toHaveLength(2);
});
