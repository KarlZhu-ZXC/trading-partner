import { historicalTime } from "./historical-trade-plan";

export type RetroActionSource = { run_id: string; review_id: string; version: number; action: number };
export type FollowUp = { journal_id: string; created_at: string; status: "APPLIED" | "REVISED" | "RESOLVED"; note: string };
export type Deadline = { journal_id: string; created_at: string; due_on: string | null };
export type ActionHistory = { source: RetroActionSource; as_of: string; items: FollowUp[];
  next_before: string | null; deadline: Deadline | null };

export function sameActionSource(saved: RetroActionSource | undefined, expected: RetroActionSource) {
  return saved?.run_id === expected.run_id && saved.review_id === expected.review_id
    && saved.version === expected.version && saved.action === expected.action;
}

export function matchesActionHistory(data: ActionHistory | null | undefined, source: RetroActionSource,
  through: string | null, boundary: FollowUp | null, acceptedAt: bigint | null = null) {
  const limit = historicalTime(data?.as_of);
  if (!data || !sameActionSource(data.source, source) || limit === null
    || (through !== null && historicalTime(through) !== limit) || !Array.isArray(data.items)) return false;
  let prior = boundary;
  for (const row of data.items) {
    const at = historicalTime(row?.created_at), before = historicalTime(prior?.created_at);
    if (typeof row?.journal_id !== "string" || !row.journal_id.startsWith("journal_") || at === null || at > limit
      || (acceptedAt !== null && at < acceptedAt)
      || (prior && (before === null || at > before || (at === before && row.journal_id >= prior.journal_id)))) return false;
    prior = row;
  }
  const deadline = historicalTime(data.deadline?.created_at);
  return (!data.deadline || (deadline !== null && deadline <= limit && (acceptedAt === null || deadline >= acceptedAt)))
    && (data.next_before === null || (data.items.length > 0 && data.next_before === prior?.journal_id));
}
