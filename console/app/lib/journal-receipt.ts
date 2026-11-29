import { historicalTime } from "./historical-trade-plan.ts";
import { sha256 } from "./sha256.ts";
import type { ExecutionDecision } from "./execution-review.ts";
import type { ProcessAnchor } from "./investment-process.ts";

type Row = Record<string, unknown>;
export type ReceiptKind = "decision" | "execution";
export type PendingReceipt = { kind: ReceiptKind; id: string; scope: string; observation?: string; noteSha256?: string };
export type JournalObservationSource = { reviewId: string; version: number };
export type JournalObservationClosure = JournalObservationSource & {
  revisionId: string; subjectId: string; decisionId: string; status: "NO_ACTION" | "ADOPTED";
};
export type VerifiedJournalReceipt = {
  id: string; anchor: Exclude<ProcessAnchor, { kind: "note" }>; execution?: ExecutionDecision;
  observation?: JournalObservationClosure | "RECORDED" | "UNVERIFIED" | { linkedDecisionId: string };
};
const prefix: Record<ReceiptKind, string> = { decision: "console-journal-decision-", execution: "console-execution-review:" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const slot = (kind: ReceiptKind) => `trading-partner:journal-receipt:${kind}`;
const validId = (kind: ReceiptKind, id: unknown): id is string => typeof id === "string" && id.startsWith(prefix[kind]) && uuid.test(id.slice(prefix[kind].length));

export function pendingReceipt(kind: ReceiptKind): PendingReceipt | null {
  const raw = sessionStorage.getItem(slot(kind));
  if (!raw) return null;
  const row = JSON.parse(raw);
  if (row?.kind !== kind || !validId(kind, row.id) || !validDigest(row.scope)
    || (row.observation !== undefined && (kind !== "decision" || !validDigest(row.observation)))
    || (row.noteSha256 !== undefined && (kind !== "execution" || !validDigest(row.noteSha256)))) throw new Error("Unrecognized Journal recovery marker.");
  return { kind, id: row.id, scope: row.scope, observation: row.observation, noteSha256: row.noteSha256 };
}

const validDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);

const digest = (fields: unknown[]) => sha256(JSON.stringify(fields));
const executionNoteDigest = (id: string, note: unknown) => sha256(`${id}\n${note ?? ""}`);

export function discardUnreadableReceipt(kind: ReceiptKind): boolean {
  try {
    const raw = sessionStorage.getItem(slot(kind));
    try { return pendingReceipt(kind) === null; }
    catch {
      if (sessionStorage.getItem(slot(kind)) !== raw) return false;
      sessionStorage.removeItem(slot(kind));
      return true;
    }
  } catch { return false; }
}

async function scopeDigest(kind: ReceiptKind, value: Row, saved: boolean) {
  const fields = kind === "decision" ? [
    saved ? value.subject_id : value.case_id, value.decided_by, historicalTime(value.decided_at)?.toString(),
    value.decision_type, value.external_note_revision_id, value.trade_plan_id, value.trade_plan_version,
    value.primary_instrument_id, value.scenario, value.supersedes_decision_id,
  ] : [
    value.provider, value.account_ref, value.provider_transaction_id, saved ? value.actor : "user",
    saved ? value.version : Number(value.expected_version) + 1, value.status,
    value.subject_id, value.decision_id, value.trade_plan_id, value.trade_plan_version, value.classification, value.order_intent_id,
  ];
  if (kind === "decision" && ((value.strategy_code ?? "strategy_v1") !== "strategy_v1" || value.strategy_version != null)) {
    fields.push(value.strategy_code, value.strategy_version);
  }
  return digest(fields);
}

export async function journalReceiptMarker(kind: ReceiptKind, request: Row, source?: JournalObservationSource | null): Promise<PendingReceipt> {
  const id = request.idempotency_key;
  if (!validId(kind, id)) throw new Error("The request is missing its exact recovery identity.");
  return { kind, id, scope: await scopeDigest(kind, request, false),
    ...(kind === "execution" ? { noteSha256: await executionNoteDigest(id, request.note) } : {}),
    observation: source ? await digest([source.reviewId, source.version]) : undefined };
}

export function rememberJournalMarker(marker: PendingReceipt): boolean {
  try {
    const prior = pendingReceipt(marker.kind);
    if (prior && (prior.id !== marker.id || prior.scope !== marker.scope || prior.observation !== marker.observation
      || (prior.noteSha256 !== undefined && prior.noteSha256 !== marker.noteSha256))) throw new Error("Check the previous Journal receipt before starting another request.");
    sessionStorage.setItem(slot(marker.kind), JSON.stringify(marker));
    return true;
  } catch (error) {
    if (error instanceof DOMException && ["SecurityError", "QuotaExceededError"].includes(error.name)) return false;
    throw error;
  }
}

export function journalReceiptRequest(marker: PendingReceipt) {
  return { request_id: marker.id, ...(marker.observation ? { include_observation_review: true } : {}) };
}

export function observationClosureRequest(closure: JournalObservationClosure) {
  return {
    status: closure.status, expected_version: closure.version, subject_id: closure.subjectId,
    decision_id: closure.decisionId,
    authorization_note: `User confirmed this exact Observation revision as Decision ${closure.decisionId}.`,
    idempotency_key: `console-observation-review-${closure.reviewId}-${closure.version}-${closure.decisionId}`,
    confirmation: "observation_review_update",
  };
}

export function matchesObservationClosure(closure: JournalObservationClosure, value: Row) {
  return value.review_id === closure.reviewId && value.note_revision_id === closure.revisionId
    && value.subject_id === closure.subjectId && value.version === closure.version + 1
    && value.status === closure.status && value.decision_id === closure.decisionId
    && value.idempotency_key === observationClosureRequest(closure).idempotency_key;
}

async function observationReceipt(marker: PendingReceipt, decision: Row, value: unknown, decisionId: string, subjectId: string): Promise<VerifiedJournalReceipt["observation"]> {
  if (!marker.observation) return undefined;
  if (!value || typeof value !== "object") return "UNVERIFIED";
  const review = value as Row;
  const revisionId = decision.external_note_revision_id;
  if (typeof revisionId !== "string" || review.note_revision_id !== revisionId || review.subject_id !== subjectId
    || typeof review.review_id !== "string" || !review.review_id.startsWith("external_note_review_")
    || typeof review.version !== "number" || !Number.isSafeInteger(review.version) || review.version < 1) return "UNVERIFIED";
  const pending = review.status === "PENDING" || review.status === "DEFERRED";
  const version = pending ? review.version : review.version - 1;
  if (await digest([review.review_id, version]) !== marker.observation) return "UNVERIFIED";
  const closure: JournalObservationClosure = {
    reviewId: review.review_id, version, revisionId, subjectId, decisionId,
    status: decision.decision_type === "no_action" ? "NO_ACTION" : "ADOPTED",
  };
  if (pending && review.decision_id === null) return closure;
  if (matchesObservationClosure(closure, review)) return "RECORDED";
  if ((review.status === "ADOPTED" || review.status === "NO_ACTION")
    && typeof review.decision_id === "string" && review.decision_id.startsWith("decision_")) {
    return { linkedDecisionId: review.decision_id };
  }
  return "UNVERIFIED";
}

export function releaseJournalRequest(kind: ReceiptKind, id: unknown) {
  try { if (pendingReceipt(kind)?.id === id) sessionStorage.removeItem(slot(kind)); }
  catch { /* A verified business receipt is independent of tab storage availability. */ }
}

export async function verifyJournalReceipt(marker: PendingReceipt, data: Row): Promise<VerifiedJournalReceipt | null> {
  if (data.request_id !== marker.id) throw new Error("The receipt belongs to another request.");
  if (data.status === "NOT_FOUND" && data.receipt === null) return null;
  if (data.status !== "RECORDED" || !data.receipt || typeof data.receipt !== "object") throw new Error("The receipt is unavailable.");
  const receipt = data.receipt as Row;
  if (await scopeDigest(marker.kind, receipt, true) !== marker.scope) throw new Error("The saved scope differs from the submitted request.");
  if (marker.noteSha256 !== undefined && receipt.note_sha256 !== marker.noteSha256) throw new Error("The saved execution note differs from the submitted request.");
  const id = marker.kind === "decision" ? receipt.decision_id : receipt.annotation_id;
  if (typeof id !== "string" || !id.startsWith(marker.kind === "decision" ? "decision_" : "activity_annotation_")
    || (marker.kind === "execution" && receipt.idempotency_key !== marker.id)) throw new Error("The saved identity is unavailable.");
  if (marker.kind === "decision" && typeof receipt.subject_id === "string" && receipt.subject_id.trim()) {
    const instrumentId = receipt.primary_instrument_id;
    const observation = await observationReceipt(marker, receipt, data.observation_review, id, receipt.subject_id);
    return {
      id, anchor: { kind: "decision", subject_id: receipt.subject_id, decision_id: id },
      ...(observation ? { observation } : {}),
      ...(typeof instrumentId === "string" && instrumentId.trim() ? { execution: { id, subjectId: receipt.subject_id, instrumentId } } : {}),
    };
  }
  const { provider, account_ref, provider_transaction_id } = receipt;
  if (marker.kind === "execution" && typeof provider === "string" && provider.trim()
    && typeof account_ref === "string" && account_ref.trim()
    && typeof provider_transaction_id === "string" && provider_transaction_id.trim()) {
    return { id, anchor: { kind: "activity", provider, account_ref, provider_transaction_id } };
  }
  throw new Error("The saved record has no exact process anchor.");
}

export async function verifyExecutionSave(marker: PendingReceipt, receipt: Row) {
  if (receipt.note != null && typeof receipt.note !== "string") throw new Error("The saved execution note is unavailable.");
  return verifyJournalReceipt(marker, {
    request_id: marker.id, status: "RECORDED",
    receipt: { ...receipt, note_sha256: await executionNoteDigest(marker.id, receipt.note) },
  });
}
