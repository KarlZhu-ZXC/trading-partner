import assert from "node:assert/strict";
import test from "node:test";
import { ASSOCIATION_DRAFT_EVENT, associationIdentityFromSearch, associationNeedsContributorConsent, associationResultIdentity, associationResultUrl, hasAssociationReceipt, offerAssociationDraft, parseAssociationContext, parseAssociationResult, parsePreparedAssociation } from "../app/lib/association-suggestions.ts";
const identity = { subjectId: "case_synthetic", conversationId: "conversation_synthetic", messageId: "message_synthetic" };
const locator = { kind: "EVIDENCE_FIELD", fingerprint: "a".repeat(64), block_ordinal: null, field: null, path: ["synthetic", 0] };
const context = () => ({ schema_version: 1, subject_id: identity.subjectId, owner_principal: "local-console", source: { kind: "EVIDENCE", source_id: "evidence_synthetic", monitor_id: null, rule_code: null }, source_locator: locator, source_reviewed_as_of: "2026-10-10T00:00:00Z", targets: [{ target_index: 1, thesis_id: "thesis_synthetic", thesis_revision_id: "revision_synthetic", revision_no: 1, assumption_id: "synthetic", fingerprint: "b".repeat(64) }], material_fingerprint: "c".repeat(64) });
const prepared = () => ({ association_context_token: "synthetic-token", context: context(), prompt: "Exact synthetic private prompt\n", expires_at: new Date(Date.now() + 60000).toISOString() });
const suggestion = { target_index: 1, stance: "uncertain", rationale: "Synthetic interpretation", limitations: "Synthetic missing context" };
const result = () => ({ data: { conversation_id: identity.conversationId, message_id: identity.messageId, turn_id: "turn_synthetic", context: context(), result: { schema_version: 1, suggestions: [suggestion], explanation: "For synthetic review only" }, targets: [{ target_index: 1, available: true, reason: null, draft: { subject_id: identity.subjectId, source: context().source, source_locator: locator, source_reviewed_as_of: context().source_reviewed_as_of, target: { ...context().targets[0], statement: "Synthetic assumption", is_current: true }, action: "revise", impact_id: "impact_synthetic", expected_version: 8 } }] } });

test("exact preparation retains whitespace and rejects expired, malformed and expanded context", () => {
  assert.equal(parsePreparedAssociation({ data: prepared() }).prompt, "Exact synthetic private prompt\n");
  for (const patch of [{ expires_at: "2020-01-01T00:00:00Z" }, { expires_at: "2026-01-01" }, { prompt: "\u6c49".repeat(11000) }]) assert.throws(() => parsePreparedAssociation({ data: { ...prepared(), ...patch } }));
  for (const patch of [{ targets: [] }, { targets: [context().targets[0], context().targets[0]] }, { source_locator: { ...locator, text_offset: 0 } }, { targets: [{ ...context().targets[0], target_index: true }] }]) assert.throws(() => parseAssociationContext({ ...context(), ...patch }));
});
test("saved result binds owned message, selected target, locator, cutoff, server action and CAS", () => {
  const data = parseAssociationResult(result(), identity); assert.equal(data.targets[0].draft.expected_version, 8);
  for (const mutate of [data => { data.message_id = "other"; }, data => { data.context.subject_id = "other"; }, data => { data.targets[0].draft.source_locator = { ...locator, fingerprint: "f".repeat(64) }; }, data => { data.targets[0].draft.target.revision_no = 2; }, data => { data.targets[0].draft.expected_version = null; }, data => { data.targets[0].draft.source_reviewed_as_of = "2026-10-11T00:00:00Z"; }, data => { data.result.suggestions.push(suggestion); }, data => { data.result.suggestions[0] = { ...suggestion, stance: "confirmed" }; }, data => { data.targets = []; }]) { const value = result(); mutate(value.data); assert.throws(() => parseAssociationResult(value, identity)); }
});
test("completed zero suggestions differ from malformed success and stale eligibility", () => {
  const empty = result(); empty.data.result.suggestions = []; empty.data.targets = []; assert.equal(parseAssociationResult(empty, identity).result.suggestions.length, 0);
  const unavailable = result(); unavailable.data.targets[0] = { target_index: 1, available: false, draft: null, reason: "SOURCE_CHANGED" }; assert.equal(parseAssociationResult(unavailable, identity).targets[0].available, false);
  assert.throws(() => parseAssociationResult({ data: { ...empty.data, result: {} } }, identity));
  assert.throws(() => parseAssociationResult(empty, identity, 1));
});
test("navigation carries only opaque identities and malformed scoped receipts still prevent generic resend", () => {
  const url = associationResultUrl(identity, 1); assert.ok(url.includes("target_index=1")); assert.ok(!url.includes("Synthetic"));
  assert.deepEqual(associationIdentityFromSearch(`?subject_id=${identity.subjectId}&association_conversation_id=${identity.conversationId}&association_message_id=${identity.messageId}`, identity.subjectId), identity);
  assert.equal(associationIdentityFromSearch("?association_message_id=missing", identity.subjectId), null);
  assert.throws(() => associationResultUrl({ ...identity, messageId: "../../private" }));
  assert.equal(hasAssociationReceipt({ association: null }), true); assert.equal(hasAssociationReceipt({}), false);
  assert.equal(associationResultIdentity({ association: null }, identity.conversationId, identity.messageId), null);
  assert.deepEqual(associationResultIdentity({ association: { kind: "result", context: context() } }, identity.conversationId, identity.messageId), identity);
  assert.equal(associationNeedsContributorConsent("synthetic-contributor"), true);
  assert.equal(associationNeedsContributorConsent("contributor-preview"), false);
});
function browser(t, panel = false) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const window = new EventTarget(); Object.defineProperty(globalThis, "window", { value: window, configurable: true }); Object.defineProperty(globalThis, "document", { value: { getElementById: () => panel ? {} : null }, configurable: true });
  t.after(() => { if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else delete globalThis.window; if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument); else delete globalThis.document; }); return window;
}
test("lazy handoff waits, then delivers one exact preparation without sending", async t => {
  const window = browser(t), value = prepared(); let offered = 0;
  window.addEventListener(ASSOCIATION_DRAFT_EVENT, event => { offered++; assert.deepEqual(event.detail.prepared, value); event.detail.respond("accepted"); });
  const pending = offerAssociationDraft(value, new AbortController().signal); assert.equal(offered, 0); window.dispatchEvent(new Event("tp:copilot-ready")); assert.equal(await pending, "accepted"); assert.equal(offered, 1);
});
test("occupied, unavailable and aborted handoffs never replace a composer", async t => {
  const window = browser(t, true); const receive = event => event.detail.respond("occupied"); window.addEventListener(ASSOCIATION_DRAFT_EVENT, receive);
  assert.equal(await offerAssociationDraft(prepared(), new AbortController().signal), "occupied"); window.removeEventListener(ASSOCIATION_DRAFT_EVENT, receive);
  assert.equal(await offerAssociationDraft(prepared(), new AbortController().signal), "unavailable");
  const abort = new AbortController(); abort.abort(); assert.equal(await offerAssociationDraft(prepared(), abort.signal), "unavailable");
});
test("source changes while lazy loading cancel the stale offer", async t => {
  const window = browser(t); let offered = 0; window.addEventListener(ASSOCIATION_DRAFT_EVENT, () => offered++);
  const abort = new AbortController(), pending = offerAssociationDraft(prepared(), abort.signal); abort.abort(); window.dispatchEvent(new Event("tp:copilot-ready")); assert.equal(await pending, "unavailable"); assert.equal(offered, 0);
});


test("exact cutoff preserves microseconds and source variants remain closed", () => {
  const value = result(); value.data.context.source_reviewed_as_of = "2026-10-10T00:00:00.000001Z";
  value.data.targets[0].draft.source_reviewed_as_of = "2026-10-10T00:00:00.000001+00:00";
  assert.ok(parseAssociationResult(value, identity));
  value.data.targets[0].draft.source_reviewed_as_of = "2026-10-10T00:00:00.000002Z";
  assert.throws(() => parseAssociationResult(value, identity));
  for (const source of [{ ...context().source, monitor_id: "unexpected_monitor" }, { kind: "MONITOR", source_id: "synthetic" }, { ...context().source, private_text: "unexpected" }]) assert.throws(() => parseAssociationContext({ ...context(), source }));
});
