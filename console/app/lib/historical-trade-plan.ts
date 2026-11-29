type Dict = Record<string, unknown>;

export type HistoricalPlanCondition = {
  condition_code: string; phase: string; mode: string; description: string; severity: string;
  fact_type: string | null; metric_key: string | null; comparator: string | null;
  threshold: string | null; unit: string | null; instrument_id: string | null;
  max_fact_age_seconds: number | null; event_after: string | null;
};
export type HistoricalPlan = {
  plan_id: string; version: number; subject_id: string; thesis_id: string; instrument_id: string;
  status: string; valid_from: string; valid_until: string | null; currency: string;
  reference_price: string; reference_price_at: string; target_position_percent: string;
  max_position_percent: string; risk_budget_percent: string; stop_price: string | null;
  conditions: HistoricalPlanCondition[]; notes: string; confirmed_by: string; created_at: string;
  schema_version: 1; execution_effect: false;
};
export type HistoricalPlanResult =
  | { status: "COMPLETE"; plan: HistoricalPlan }
  | { status: "NOT_APPLICABLE"; reason: "UNBOUND" }
  | { status: "UNAVAILABLE"; reason: "LEGACY" | "MISSING" | "INVALID" };

const record = (value: unknown): Dict => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const positiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const decimal = (value: unknown): value is string => typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value);
const nullableText = (value: unknown) => value === null || text(value);
const oneOf = (value: unknown, choices: readonly string[]) => typeof value === "string" && choices.includes(value);

/** Compare aware source times without rounding away Python's fractional seconds. */
export function historicalTime(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (!parts) return null;
  const local = `${parts[1]}T${parts[2]}`;
  const localMillis = Date.parse(`${local}Z`);
  const millis = Date.parse(`${local}${parts[4]}`);
  if (!Number.isFinite(localMillis) || !Number.isFinite(millis) || new Date(localMillis).toISOString().slice(0, 19) !== local) return null;
  return BigInt(millis) * BigInt(1_000_000) + BigInt((parts[3] ?? "").padEnd(9, "0"));
}

// These comparisons inspect decimal strings; they never convert monetary values to Number.
function nonnegative(value: string): boolean { return !value.startsWith("-") || /^-0+(?:\.0+)?$/u.test(value); }
function comparePositive(left: string, right: string): number {
  const [leftWhole, leftFraction = ""] = left.replace(/^-/, "").split(".");
  const [rightWhole, rightFraction = ""] = right.replace(/^-/, "").split(".");
  const a = leftWhole.replace(/^0+(?=\d)/, ""), b = rightWhole.replace(/^0+(?=\d)/, "");
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  if (a !== b) return a < b ? -1 : 1;
  const width = Math.max(leftFraction.length, rightFraction.length);
  const af = leftFraction.padEnd(width, "0"), bf = rightFraction.padEnd(width, "0");
  return af === bf ? 0 : af < bf ? -1 : 1;
}
function price(value: unknown): value is string { return decimal(value) && nonnegative(value) && comparePositive(value, "0.00000001") >= 0; }
function percent(value: unknown): value is string { return decimal(value) && nonnegative(value) && comparePositive(value, "100") <= 0; }
function condition(value: unknown): value is HistoricalPlanCondition {
  const item = record(value);
  if (!text(item.condition_code) || !text(item.description) || !oneOf(item.phase, ["ENTRY", "SCALE", "EXIT", "INVALIDATION", "REVIEW"])
    || !oneOf(item.severity, ["INFO", "MEDIUM", "HIGH"])) return false;
  const machine = [item.fact_type, item.metric_key, item.comparator, item.threshold, item.unit, item.instrument_id, item.max_fact_age_seconds, item.event_after];
  if (item.mode === "MANUAL") return machine.every(field => field === null);
  if (item.mode !== "MONITORABLE" || !oneOf(item.fact_type, ["PRICE", "VOLUME", "TECHNICAL", "FUNDAMENTAL", "COMPANY_EVENT", "MACRO", "SENTIMENT", "THESIS_STATE", "PORTFOLIO_RISK"])
    || !text(item.metric_key) || !oneOf(item.comparator, ["GT", "GTE", "LT", "LTE", "EQ", "OCCURRED"])
    || (item.unit !== null && typeof item.unit !== "string") || !nullableText(item.instrument_id) || !positiveInteger(item.max_fact_age_seconds)
    || (item.event_after !== null && historicalTime(item.event_after) === null)) return false;
  if (item.comparator === "OCCURRED" ? item.threshold !== null : !decimal(item.threshold)) return false;
  if (oneOf(item.fact_type, ["PRICE", "VOLUME", "TECHNICAL", "FUNDAMENTAL", "COMPANY_EVENT", "SENTIMENT"]) && !text(item.instrument_id)) return false;
  return item.fact_type !== "COMPANY_EVENT" || item.comparator === "OCCURRED";
}

/** A Plan failure is local to this section and never discards a valid Decision. */
export function historicalTradePlan(value: unknown, expected: { subjectId: string; decisionId: string }): HistoricalPlanResult {
  const replay = record(value), coverage = record(replay.coverage);
  const invalid: HistoricalPlanResult = { status: "UNAVAILABLE", reason: "INVALID" };
  const cutoff = historicalTime(replay.cutoff), recorded = historicalTime(replay.recorded_at), generated = historicalTime(replay.generated_at);
  if (replay.subject_id !== expected.subjectId || replay.decision_id !== expected.decisionId || cutoff === null || recorded === null || generated === null || cutoff > recorded || recorded > generated) return invalid;
  if (replay.trade_plan_id === undefined && replay.trade_plan_version === undefined && replay.trade_plan === undefined) return { status: "UNAVAILABLE", reason: "LEGACY" };
  if (replay.trade_plan_id === null && replay.trade_plan_version === null && replay.trade_plan === null && coverage.trade_plan === "NOT_APPLICABLE") return { status: "NOT_APPLICABLE", reason: "UNBOUND" };
  if (!text(replay.trade_plan_id) || !positiveInteger(replay.trade_plan_version)) return invalid;
  if (replay.trade_plan === null && coverage.trade_plan === "UNAVAILABLE") return { status: "UNAVAILABLE", reason: "MISSING" };
  if (coverage.trade_plan !== "COMPLETE") return invalid;
  const plan = historicalPlanVersion(replay.trade_plan, {
    subjectId: expected.subjectId, planId: replay.trade_plan_id, version: replay.trade_plan_version, cutoff,
  });
  return plan ? { status: "COMPLETE", plan } : invalid;
}

export function historicalPlanVersion(value: unknown, expected: {
  subjectId: string; planId: string; version: number; cutoff: bigint;
}): HistoricalPlan | null {
  const plan = record(value), created = historicalTime(plan.created_at), referenceAt = historicalTime(plan.reference_price_at);
  const validFrom = historicalTime(plan.valid_from), validUntil = plan.valid_until === null ? null : historicalTime(plan.valid_until);
  if (plan.plan_id !== expected.planId || plan.version !== expected.version || plan.subject_id !== expected.subjectId
    || !text(plan.thesis_id) || !text(plan.instrument_id) || !oneOf(plan.status, ["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"])
    || created === null || referenceAt === null || created > expected.cutoff || referenceAt > expected.cutoff
    || validFrom === null || (plan.valid_until !== null && (validUntil === null || validUntil <= validFrom))
    || !text(plan.currency) || !price(plan.reference_price) || !percent(plan.target_position_percent) || !percent(plan.max_position_percent) || !percent(plan.risk_budget_percent)
    || comparePositive(plan.target_position_percent, plan.max_position_percent) > 0 || (plan.stop_price !== null && !price(plan.stop_price))
    || !text(plan.notes) || !oneOf(plan.confirmed_by, ["user", "external_agent"]) || plan.schema_version !== 1 || plan.execution_effect !== false
    || !Array.isArray(plan.conditions) || plan.conditions.length > 100 || !plan.conditions.every(condition)
    || (plan.status === "ACTIVE" && plan.conditions.length === 0)
    || new Set(plan.conditions.map(item => item.condition_code)).size !== plan.conditions.length) return null;
  return plan as unknown as HistoricalPlan;
}
