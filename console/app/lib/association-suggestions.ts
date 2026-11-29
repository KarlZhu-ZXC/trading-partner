import { historicalTime } from "./historical-trade-plan.ts";
import { parseSourceLocator, sourceLocatorKey, type SourceLocator } from "./research-source-locations.ts";

export type AssociationSource = { kind: "EVIDENCE" | "OBSERVATION" | "MONITOR"; source_id: string; monitor_id?: string | null; rule_code?: string | null };
export type AssociationTarget = { target_index: number; thesis_id: string; thesis_revision_id: string; revision_no: number; assumption_id: string; fingerprint: string };
export type AssociationContext = { schema_version: 1; subject_id: string; owner_principal: string; source: AssociationSource; source_locator: SourceLocator; source_reviewed_as_of: string; targets: AssociationTarget[]; material_fingerprint: string };
export type PreparedAssociation = { association_context_token: string; context: AssociationContext; prompt: string; expires_at: string };
export type AssociationSuggestion = { target_index: number; stance: "supports" | "contradicts" | "uncertain"; rationale: string; limitations: string };
export type AssociationDraft = { subject_id: string; source: AssociationSource; source_locator: SourceLocator; source_reviewed_as_of: string; target: { thesis_id: string; thesis_revision_id: string; revision_no: number; assumption_id: string; statement: string; is_current: true }; action: "create" | "revise"; impact_id: string | null; expected_version: number | null };
export type AssociationIdentity = { subjectId: string; conversationId: string; messageId: string };
export type AssociationResult = { conversation_id: string; message_id: string; turn_id: string; context: AssociationContext; result: { schema_version: 1; suggestions: AssociationSuggestion[]; explanation: string }; targets: { target_index: number; available: boolean; draft: AssociationDraft | null; reason: string | null }[] };
export const ASSOCIATION_DRAFT_EVENT = "tp:association-suggestion-draft";
export const ASSOCIATION_REVIEW_EVENT = "tp:association-suggestion-review";
export type AssociationDraftOffer = { prepared: PreparedAssociation; respond: (outcome: "accepted" | "occupied" | "unavailable") => void };
const id = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(value);
const fingerprint = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const aware = (value: unknown): value is string => historicalTime(value) !== null;
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Saved suggestion is unavailable."); return value as Record<string, unknown>; }
function bounded(value: unknown, max: number): value is string { return typeof value === "string" && value.trim().length > 0 && [...value].length <= max; }
function source(value: unknown): AssociationSource {
  const row = object(value);
  if (Object.keys(row).some(key => !["kind", "source_id", "monitor_id", "rule_code"].includes(key)) || !["EVIDENCE", "OBSERVATION", "MONITOR"].includes(String(row.kind)) || !id(row.source_id)
    || (row.kind === "MONITOR" ? !id(row.monitor_id) || !id(row.rule_code) : row.monitor_id != null || row.rule_code != null)) throw new Error("Saved source reference is unavailable.");
  return row as AssociationSource;
}
export function sameAssociationSource(left: AssociationSource, right: AssociationSource): boolean { return left.kind === right.kind && left.source_id === right.source_id && (left.monitor_id ?? null) === (right.monitor_id ?? null) && (left.rule_code ?? null) === (right.rule_code ?? null); }
export function parseAssociationContext(value: unknown): AssociationContext {
  const row = object(value), ref = source(row.source);
  const locator = parseSourceLocator(row.source_locator, ref.kind);
  if (row.schema_version !== 1 || !id(row.subject_id) || !id(row.owner_principal) || !aware(row.source_reviewed_as_of) || !fingerprint(row.material_fingerprint) || !Array.isArray(row.targets) || row.targets.length < 1 || row.targets.length > 3) throw new Error("Prepared association context is unavailable.");
  const targets = row.targets.map((value, index) => { const target = object(value); if (target.target_index !== index + 1 || !id(target.thesis_id) || !id(target.thesis_revision_id) || !id(target.assumption_id) || !positive(target.revision_no) || !fingerprint(target.fingerprint)) throw new Error("Prepared assumptions are unavailable."); return target as AssociationTarget; });
  if (new Set(targets.map(target => `${target.thesis_revision_id}:${target.assumption_id}`)).size !== targets.length) throw new Error("Duplicate prepared assumptions.");
  return { ...row, source: ref, source_locator: locator, targets } as AssociationContext;
}
export function parsePreparedAssociation(value: unknown, now = Date.now()): PreparedAssociation {
  const row = object(object(value).data), context = parseAssociationContext(row.context);
  if (!bounded(row.association_context_token, 512) || !bounded(row.prompt, 32768) || new TextEncoder().encode(row.prompt).length > 32768 || !aware(row.expires_at) || Date.parse(row.expires_at) <= now) throw new Error("Prepared material expired or is unavailable. Prepare it again.");
  return { association_context_token: row.association_context_token, context, prompt: row.prompt, expires_at: row.expires_at };
}
export function associationResultUrl(identity: AssociationIdentity, targetIndex?: number): string {
  if (![identity.subjectId, identity.conversationId, identity.messageId].every(id) || targetIndex !== undefined && (!positive(targetIndex) || targetIndex > 3)) throw new Error("Saved suggestion reference is unavailable.");
  const query = new URLSearchParams({ subject_id: identity.subjectId }); if (targetIndex !== undefined) query.set("target_index", String(targetIndex));
  return `/api/agent/conversations/${encodeURIComponent(identity.conversationId)}/messages/${encodeURIComponent(identity.messageId)}/association-suggestions?${query}`;
}
export function associationIdentityFromSearch(search: string, subjectId: string): AssociationIdentity | null {
  const query = new URLSearchParams(search), conversationId = query.get("association_conversation_id"), messageId = query.get("association_message_id");
  return query.get("subject_id") === subjectId && id(conversationId) && id(messageId) ? { subjectId, conversationId, messageId } : null;
}
export function parseAssociationResult(value: unknown, identity: AssociationIdentity, targetIndex?: number): AssociationResult {
  const row = object(object(value).data), context = parseAssociationContext(row.context), result = object(row.result);
  if (row.conversation_id !== identity.conversationId || row.message_id !== identity.messageId || context.subject_id !== identity.subjectId || !id(row.turn_id) || result.schema_version !== 1 || !bounded(result.explanation, 500) || !Array.isArray(result.suggestions) || result.suggestions.length > 3 || !Array.isArray(row.targets) || row.targets.length > 3 || new TextEncoder().encode(JSON.stringify(result)).length > 8000) throw new Error("Saved suggestion scope is unavailable.");
  const suggestions = result.suggestions.map(value => { const item = object(value); if (!positive(item.target_index) || !context.targets.some(target => target.target_index === item.target_index) || !["supports", "contradicts", "uncertain"].includes(String(item.stance)) || !bounded(item.rationale, 1000) || !bounded(item.limitations, 500)) throw new Error("Saved suggestion is incomplete."); return item as AssociationSuggestion; });
  if (new Set(suggestions.map(item => item.target_index)).size !== suggestions.length) throw new Error("Duplicate saved suggestion.");
  const targets = row.targets.map(value => {
    const item = object(value), target = context.targets.find(target => target.target_index === item.target_index);
    if (!target || typeof item.available !== "boolean") throw new Error("Suggestion eligibility is unavailable.");
    if (!item.available) { if (item.draft !== null || !bounded(item.reason, 128)) throw new Error("Suggestion eligibility is unavailable."); return { target_index: target.target_index, available: false, draft: null, reason: item.reason }; }
    const draft = object(item.draft), draftTarget = object(draft.target), draftSource = source(draft.source);
    if (item.reason !== null || draft.subject_id !== identity.subjectId || !sameAssociationSource(draftSource, context.source) || sourceLocatorKey(parseSourceLocator(draft.source_locator, context.source.kind)) !== sourceLocatorKey(context.source_locator) || !aware(draft.source_reviewed_as_of) || historicalTime(draft.source_reviewed_as_of) !== historicalTime(context.source_reviewed_as_of)
      || draftTarget.thesis_id !== target.thesis_id || draftTarget.thesis_revision_id !== target.thesis_revision_id || draftTarget.assumption_id !== target.assumption_id || draftTarget.revision_no !== target.revision_no || draftTarget.is_current !== true || !bounded(draftTarget.statement, 32000)
      || !(draft.action === "create" && draft.impact_id === null && draft.expected_version === null || draft.action === "revise" && id(draft.impact_id) && positive(draft.expected_version))) throw new Error("Suggestion draft binding is unavailable.");
    return { target_index: target.target_index, available: true, draft: draft as AssociationDraft, reason: null };
  });
  const expected = targetIndex === undefined ? suggestions.map(item => item.target_index) : [targetIndex];
  if (new Set(targets.map(item => item.target_index)).size !== targets.length || expected.some(index => !targets.some(item => item.target_index === index))) throw new Error("Suggestion eligibility is incomplete.");
  return { ...row, context, result: { schema_version: 1, explanation: result.explanation, suggestions }, targets } as AssociationResult;
}
export function hasAssociationReceipt(receipt: unknown): boolean { return Boolean(receipt && typeof receipt === "object" && Object.hasOwn(receipt, "association")); }
export function associationResultIdentity(receipt: unknown, conversationId: string, messageId: string): AssociationIdentity | null { try { const row = object(object(receipt).association); if (row.kind !== "result") return null; const context = parseAssociationContext(row.context); const identity = { subjectId: context.subject_id, conversationId, messageId }; associationResultUrl(identity); return identity; } catch { return null; } }
export function associationNeedsContributorConsent(model: string): boolean { return model.toLowerCase().includes("-contributor"); }
export async function offerAssociationDraft(prepared: PreparedAssociation, signal: AbortSignal): Promise<"accepted" | "occupied" | "unavailable"> {
  try { parsePreparedAssociation({ data: prepared }); } catch { return "unavailable"; }
  if (signal.aborted) return "unavailable";
  if (!document.getElementById("console-agent-panel")) {
    const ready = new Promise<boolean>(resolve => { const finish = (loaded: boolean) => { clearTimeout(timer); window.removeEventListener("tp:copilot-ready", receive); signal.removeEventListener("abort", abort); resolve(loaded); }; const receive = () => finish(true); const abort = () => finish(false); const timer = setTimeout(() => finish(false), 10000); window.addEventListener("tp:copilot-ready", receive, { once: true }); signal.addEventListener("abort", abort, { once: true }); });
    window.dispatchEvent(new Event("tp:copilot-load")); if (!await ready || signal.aborted) return "unavailable";
  }
  let outcome: "accepted" | "occupied" | "unavailable" = "unavailable";
  window.dispatchEvent(new CustomEvent<AssociationDraftOffer>(ASSOCIATION_DRAFT_EVENT, { detail: { prepared, respond: value => { outcome = value; } } }));
  return outcome;
}
export function reviewAssociationSuggestions(identity: AssociationIdentity) {
  const accepted = !window.dispatchEvent(new CustomEvent(ASSOCIATION_REVIEW_EVENT, { detail: identity, cancelable: true }));
  if (!accepted) window.location.assign(`/research?${new URLSearchParams({ subject_id: identity.subjectId, section: "evidence", association_conversation_id: identity.conversationId, association_message_id: identity.messageId })}#research-section-evidence-impact`);
}
