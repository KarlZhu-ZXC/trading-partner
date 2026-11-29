import { historicalTime } from "./historical-trade-plan.ts";

export type DecisionSourceIdentity = { subjectId: string; decisionId: string; firstSeenAt?: string };
export type ReviewDecisionBinding = DecisionSourceIdentity & {
  reviewItemId: string; reviewItemVersion: number; sourceKey: string;
  firstSeenAt: string;
};
type Dict = Record<string, unknown>;
export function decisionSourceRecord(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
}
export function decisionSourceRows(value: unknown): Dict[] {
  return Array.isArray(value) ? value.map(decisionSourceRecord) : [];
}
function id(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0; }
function version(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
const time = historicalTime;
export function reviewDecisionBinding(value: unknown): ReviewDecisionBinding | null {
  const item = decisionSourceRecord(value);
  if (item.source_type !== "DECISION_REVIEW_DUE" || !id(item.review_item_id)
    || !version(item.version) || !id(item.subject_id) || !id(item.source_ref)
    || item.source_key !== `decision-review-due-${item.source_ref}` || time(item.first_seen_at) === null) return null;
  return { reviewItemId: item.review_item_id, reviewItemVersion: item.version, sourceKey: item.source_key,
    subjectId: item.subject_id, decisionId: item.source_ref, firstSeenAt: item.first_seen_at as string };
}
export function reviewDecisionPath(binding: DecisionSourceIdentity): string {
  return `/api/research/${encodeURIComponent(binding.subjectId)}/decisions/${encodeURIComponent(binding.decisionId)}/replay`;
}
export function matchesReviewDecision(value: unknown, binding: DecisionSourceIdentity): boolean {
  const data = decisionSourceRecord(value);
  const cutoff = time(data.cutoff), recorded = time(data.recorded_at), generated = time(data.generated_at), firstSeen = time(binding.firstSeenAt);
  if (data.subject_id !== binding.subjectId || data.decision_id !== binding.decisionId
    || cutoff === null || recorded === null || generated === null
    || (binding.firstSeenAt !== undefined && (firstSeen === null || recorded > firstSeen))
    || recorded > generated || cutoff > recorded || !Array.isArray(data.revisions)) return false;
  return decisionSourceRows(data.revisions).every(revision => {
    const confirmed = time(revision.confirmed_at);
    if (revision.subject_id !== binding.subjectId || !id(revision.revision_id) || !id(revision.thesis_id)
      || !version(revision.revision_no) || confirmed === null || confirmed > cutoff || !Array.isArray(revision.assumptions)) return false;
    return decisionSourceRows(revision.assumptions).every(assumption => {
      const at = time(assumption.confirmed_at);
      return assumption.subject_id === binding.subjectId && assumption.thesis_id === revision.thesis_id
        && assumption.revision_no === revision.revision_no && id(assumption.assumption_id)
        && at !== null && at <= cutoff;
    });
  });
}
