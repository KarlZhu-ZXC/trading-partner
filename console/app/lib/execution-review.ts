import { historicalTime } from "./historical-trade-plan.ts";

type Row = Record<string, unknown>;
export type ExecutionDecision = { id: string; subjectId: string; instrumentId: string };

// Broker transaction IDs are unique only inside their provider/account scope.
export function activityKey(row: Row): string | null {
  const parts = [row.provider, row.account_ref, row.provider_transaction_id];
  return parts.every(part => typeof part === "string" && part.trim()) ? JSON.stringify(parts) : null;
}

export function executionActivities(transactions: Row[]): Row[] {
  const unique = new Map<string, Row>();
  for (const row of transactions) {
    const key = activityKey(row);
    if (key && typeof row.kind === "string" && row.kind.toLowerCase() === "trade") unique.set(key, row);
  }
  return [...unique.values()];
}

export function latestActivityAnnotation(annotations: Row[], activity: Row): Row | null {
  const key = activityKey(activity);
  if (!key) return null;
  return annotations.filter(row => activityKey(row) === key && Number.isInteger(row.version) && Number(row.version) > 0)
    .sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null;
}

export function matchesExecutionDecision(replay: Row, subjectId: string, decisionId: string): boolean {
  const cutoff = historicalTime(replay.cutoff), recorded = historicalTime(replay.recorded_at);
  return replay.subject_id === subjectId && replay.decision_id === decisionId
    && typeof replay.rationale === "string"
    && cutoff !== null && recorded !== null && cutoff <= recorded;
}
