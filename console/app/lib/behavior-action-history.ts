import { historicalTime } from "./historical-trade-plan.ts";

export type HistoryRecord = Record<string, unknown>;

export function historyRecord(value: unknown): HistoryRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as HistoryRecord : {};
}
export function historyRows(value: unknown, key: string): HistoryRecord[] {
  const rows = historyRecord(value)[key];
  return Array.isArray(rows) ? rows.filter(row => row !== null && typeof row === "object" && !Array.isArray(row)) as HistoryRecord[] : [];
}
export function historyIds(value: unknown, key: string): string[] {
  const rows = historyRecord(value)[key];
  return Array.isArray(rows) ? rows.filter((row): row is string => typeof row === "string" && row.trim().length > 0) : [];
}
function before(value: unknown, cutoff: unknown): boolean {
  const at = historicalTime(value), until = historicalTime(cutoff);
  return at !== null && until !== null && at <= until;
}

/** Match immutable IDs only; an omitted historical row never selects the latest row. */
export function exactRetroReview(runs: HistoryRecord[], reviewId: string, cutoff: unknown): HistoryRecord | null {
  const matches = runs.flatMap(run => historyRows(run, "review_history").filter(review =>
    review.run_id === run.run_id && matchesRetroReview(review, reviewId, cutoff),
  ));
  return matches.length === 1 ? matches[0] : null;
}
export function matchesRetroReview(review: HistoryRecord, reviewId: string, cutoff: unknown): boolean {
  return review.review_id === reviewId && before(review.created_at, cutoff);
}
export function exactPreviousObservation(runs: HistoryRecord[], current: HistoryRecord): { run: HistoryRecord; observation: HistoryRecord } | null {
  if (typeof current.previous_observation_id !== "string") return null;
  const matches = runs.flatMap(run => historyRows(run, "action_observations").filter(item =>
    item.run_id === run.run_id && matchesPreviousObservation(item, current),
  ).map(observation => ({ run, observation })));
  return matches.length === 1 ? matches[0] : null;
}
export function matchesPreviousObservation(item: HistoryRecord, current: HistoryRecord): boolean {
  return typeof current.previous_observation_id === "string"
    && item.observation_id === current.previous_observation_id
    && item.stable_key === current.stable_key && before(item.observed_at, current.observed_at);
}
export function matchesReviewItem(item: HistoryRecord, sourceKey: string, cutoff: unknown): boolean {
  return item.source_key === sourceKey && before(item.first_seen_at, cutoff);
}
export function decisionSubject(subjects: HistoryRecord[], decisionId: string): string | null {
  const matches = subjects.map(item => historyRecord(item.subject)).filter(subject =>
    typeof subject.subject_id === "string" && historyIds(subject, "decision_ids").includes(decisionId),
  );
  return matches.length === 1 ? matches[0].subject_id as string : null;
}
export function matchesHistoricalDecision(value: unknown, subjectId: string, decisionId: string, observedAt: unknown): boolean {
  const data = historyRecord(value);
  return data.subject_id === subjectId && data.decision_id === decisionId
    && before(data.cutoff, observedAt) && before(data.recorded_at, observedAt);
}
