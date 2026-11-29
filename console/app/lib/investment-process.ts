import { activityKey } from "./execution-review.ts";
import { historicalTime } from "./historical-trade-plan.ts";

export type ProcessAnchor = { kind: "note"; note_revision_id: string }
  | { kind: "decision"; subject_id: string; decision_id: string }
  | { kind: "activity"; provider: string; account_ref: string; provider_transaction_id: string };
export type ProcessRow = Record<string, unknown>;
export type ProcessDecision = {
  decision_id: string; subject_id: string; title: string; decision_type: string;
  decided_at: string; recorded_at: string; external_note_revision_id: string | null;
  review_due_at?: string | null;
  supersedes_decision_id?: string | null;
  trade_plan_id: string | null; trade_plan_version: number | null; primary_instrument_id?: string | null;
  strategy_code?: string | null; strategy_version?: string | null;
};
export type ProcessActivity = { identity: Extract<ProcessAnchor, { kind: "activity" }>; transaction: ProcessRow | null;
  annotation: ProcessRow | null; provider_order_id?: string | null;
  market_quote_configured?: boolean;
  order_receipt?: { order_intent_id: string; provider_order_id: string; preview_created_at: string; acknowledged_at: string;
    reference_at: string | null; reference_price: string | null; reference_price_basis: string | null; reference_time_basis: string | null } | null;
  execution_quote?: { order_intent_id: string; audit_id: string; quote_at: string; quote_price: string;
    quote_side: "bid" | "ask"; adverse_price_difference: string; adverse_basis_points: string } | null;
  execution_quote_gap?: string | null };
export type ProcessDetail = {
  anchor: ProcessAnchor; generated_at: string; note: ProcessRow | null;
  decisions: ProcessDecision[]; activities: ProcessActivity[]; reviews: ProcessRow[];
  coverage: Record<string, string>; warnings: string[];
};

export type ExpectedDecision = {
  predecessorId?: string;
  decidedAt: bigint;
  recordedAt: bigint;
};

export function matchesExpectedDecision(detail: ProcessDetail, expected: ExpectedDecision): boolean {
  const decision = detail.decisions[0];
  return detail.anchor.kind === "decision" && Boolean(decision)
    && (expected.predecessorId === undefined || decision.supersedes_decision_id === expected.predecessorId)
    && historicalTime(decision.decided_at) === expected.decidedAt
    && historicalTime(decision.recorded_at) === expected.recordedAt;
}

export function processAnchorKey(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const row = value as ProcessRow;
  const parts = row.kind === "note" ? [row.kind, row.note_revision_id]
    : row.kind === "decision" ? [row.kind, row.subject_id, row.decision_id]
    : row.kind === "activity" ? [row.kind, row.provider, row.account_ref, row.provider_transaction_id] : [];
  return parts.length && parts.every(item => typeof item === "string" && item.trim()) ? JSON.stringify(parts) : null;
}

export function matchesProcess(value: unknown, anchor: ProcessAnchor): value is ProcessDetail {
  if (!value || typeof value !== "object") return false;
  const row = value as ProcessRow;
  const key = processAnchorKey(anchor);
  if (!key || processAnchorKey(row.anchor) !== key || !Array.isArray(row.decisions)
    || !Array.isArray(row.activities) || !Array.isArray(row.reviews) || !Array.isArray(row.warnings)
    || typeof row.generated_at !== "string" || !row.coverage || typeof row.coverage !== "object") return false;
  if (row.note !== null && (!row.note || typeof row.note !== "object"
    || typeof (row.note as ProcessRow).note_revision_id !== "string")) return false;
  if (anchor.kind === "note" && (
    row.note !== null && (row.note as ProcessRow).note_revision_id !== anchor.note_revision_id
    || row.decisions.some(decision => decision?.external_note_revision_id !== anchor.note_revision_id)
  )) return false;
  if (anchor.kind === "activity") {
    const selected = row.activities.find(activity => processAnchorKey(activity?.identity) === key);
    if (!selected || row.decisions.length > 1) return false;
    const decision = row.decisions[0];
    if (decision && (selected.annotation?.decision_id !== decision.decision_id
      || selected.annotation?.subject_id !== decision.subject_id)) return false;
    if (row.note && (row.note as ProcessRow).note_revision_id !== decision?.external_note_revision_id) return false;
  }
  if (anchor.kind === "decision") {
    const decision = row.decisions[0];
    if (row.decisions.length > 1 || (decision && (decision.subject_id !== anchor.subject_id || decision.decision_id !== anchor.decision_id))
      || (row.note && (row.note as ProcessRow).note_revision_id !== decision?.external_note_revision_id)
      || row.activities.some(item => !decision || item?.annotation?.decision_id !== anchor.decision_id || item.annotation.subject_id !== anchor.subject_id)) return false;
  }
  return row.activities.every(activity => activity?.identity?.kind === "activity" && activityKey(activity.identity)
    && (activity.transaction === null || activity.transaction && activityKey(activity.identity) === activityKey(activity.transaction))
    && (activity.provider_order_id == null || (activity.transaction?.kind === "trade"
      && typeof activity.provider_order_id === "string" && activity.provider_order_id.trim()
      && activity.provider_order_id.length <= 256)));
}

export function processActivityRows(detail: ProcessDetail, decisionId: string): ProcessActivity[] {
  return detail.activities.filter(item => !decisionId || item.annotation?.decision_id === decisionId
    || processAnchorKey(item.identity) === processAnchorKey(detail.anchor));
}
