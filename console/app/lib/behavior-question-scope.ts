import { historicalTime } from "./historical-trade-plan.ts";

type Row = Record<string, unknown>;
export type MethodFilter = { strategy: string; version: string; horizon: string };
export const emptyMethod: MethodFilter = { strategy: "", version: "", horizon: "" };
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === "string");
function sameIds(a: unknown, b: unknown) {
  if (!strings(a) || !strings(b) || a.length !== b.length) return false;
  const expected = [...b].sort();
  return [...a].sort().every((id, index) => id === expected[index]);
}
const validTime = (value: unknown) => value === null || historicalTime(value) !== null;
const sameTime = (a: unknown, b: unknown) => a === null && b === null || historicalTime(a) !== null && historicalTime(a) === historicalTime(b);

export function matchesBehaviorSubjects(value: Row, selected: string[], version: unknown) {
  return value.subject_ids === undefined ? selected.length < 2 && version !== "behavior_summary_v5" : sameIds(value.subject_ids, selected);
}

export function matchesBehaviorAccounts(cohort: Row, selected: string[]) {
  return sameIds(cohort.account_refs ?? [], selected) && sameIds(cohort.providers ?? [], []);
}

export function behaviorQuestionRequest(base: Row, subject: string, accounts: string[], method: MethodFilter) {
  if (!strings(base.instrument_ids) || !strings(base.classifications) || !validTime(base.start) || !validTime(base.end)
    || (base.currency !== null && typeof base.currency !== "string")
    || (base.strategy_code !== null && typeof base.strategy_code !== "string")) return null;
  if ((base.subject_ids !== undefined && !strings(base.subject_ids))
    || !matchesBehaviorAccounts(base, accounts)) return null;
  const owners = strings(base.subject_ids) ? base.subject_ids : subject ? [subject] : [];
  return { operation: "behavior_summary", case_id: owners.length === 1 ? owners[0] : null, account_refs: accounts,
    ...(owners.length > 1 ? { subject_ids: owners } : {}),
    instrument_ids: base.instrument_ids, classifications: base.classifications, currency: base.currency,
    start: base.start, end: base.end, strategy_code: method.strategy || base.strategy_code,
    strategy_version: method.version || null, horizon: method.horizon || null };
}

export function matchesQuestionCohort(cohort: Row, request: NonNullable<ReturnType<typeof behaviorQuestionRequest>>) {
  const owners = request.subject_ids ?? (request.case_id ? [request.case_id] : []);
  if ((cohort.subject_ids !== undefined || request.subject_ids) && !sameIds(cohort.subject_ids, owners)) return false;
  return matchesBehaviorAccounts(cohort, request.account_refs)
    && cohort.strategy_code === request.strategy_code && cohort.strategy_version === request.strategy_version
    && cohort.horizon === request.horizon && cohort.currency === request.currency && sameTime(cohort.start, request.start)
    && sameTime(cohort.end, request.end) && sameIds(cohort.instrument_ids, request.instrument_ids) && sameIds(cohort.classifications, request.classifications);
}
