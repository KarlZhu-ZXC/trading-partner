import { historicalTime } from "./historical-trade-plan.ts";


export type BudgetPolicyScope = "SINGLE_ACCOUNT_BUDGET_THRESHOLDS" | "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS";
export type BudgetPolicyInput = { assets: { instrument_id: string }[]; policy_comparison?: unknown };

export type BudgetPolicyStage = { value_percent: string | null; denominator_value: string | null; status: "WITHIN_THRESHOLD" | "BREACH" | "NOT_EVALUATED" };
export type BudgetPolicyCheck = {
  rule_code: "POSITION_CONCENTRATION" | "GROSS_SECURITY_EXPOSURE" | "BOOK_CASH_RATIO";
  instrument_id: string | null; direction: "MAX" | "MIN"; basis: "GROSS_SECURITY_VALUE" | "REVALUED_NAV"; limit_percent: string | null;
  before: BudgetPolicyStage; after: BudgetPolicyStage;
};
export type BudgetPolicyComparison = {
  scope: BudgetPolicyScope; status: "COMPARED" | "PARTIAL" | "UNAVAILABLE"; as_of: string;
  policy: { policy_id: string; version: number; created_at: string; is_system_default: boolean; confirmed_by: string } | null;
  checks: BudgetPolicyCheck[]; warning_codes: string[]; execution_effect: false;
};
export type BudgetPolicyRead = { comparison: BudgetPolicyComparison; reason: null } | { comparison: null; reason: "MISSING" | "INVALID" };
function record(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid comparison"); return value as Record<string, unknown>; }
function closed(row: Record<string, unknown>, keys: string[]) { if (Object.keys(row).sort().join("|") !== [...keys].sort().join("|")) throw new Error("Invalid comparison shape"); }
function text(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0; }
function decimal(value: unknown): value is string { return typeof value === "string" && /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(value); }
function zero(value: string) { return !/[1-9]/u.test(value.split(/[eE]/u)[0]); }
function nonnegative(value: string) { return !value.startsWith("-") || zero(value); }
function exactInstrument(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]*:[A-Za-z][A-Za-z0-9_]*:[^\s:]+$/u.test(value); }
function stage(value: unknown, allowsNegative: boolean): BudgetPolicyStage {
  const row = record(value); closed(row, ["value_percent", "denominator_value", "status"]);
  if (!["WITHIN_THRESHOLD", "BREACH", "NOT_EVALUATED"].includes(String(row.status)) || row.value_percent !== null && (!decimal(row.value_percent) || !allowsNegative && !nonnegative(row.value_percent)) || row.denominator_value !== null && (!decimal(row.denominator_value) || !nonnegative(row.denominator_value))) throw new Error("Invalid stage");
  if (row.status !== "NOT_EVALUATED" && (row.value_percent === null || row.denominator_value === null || zero(row.denominator_value as string))) throw new Error("Unusable evaluated stage");
  if (row.value_percent !== null && (row.denominator_value === null || zero(row.denominator_value as string))) throw new Error("Undefined ratio");
  return row as BudgetPolicyStage;
}
/** Validate the optional risk-policy projection independently; never re-compute financial ratios or verdicts in the browser. */
export function readBudgetPolicy(result: BudgetPolicyInput, scope: BudgetPolicyScope = "SINGLE_ACCOUNT_BUDGET_THRESHOLDS"): BudgetPolicyRead {
  if (result.policy_comparison == null) return { comparison: null, reason: "MISSING" };
  try {
    const row = record(result.policy_comparison); closed(row, ["scope", "status", "as_of", "policy", "checks", "warning_codes", "execution_effect"]);
    const asOf = historicalTime(row.as_of);
    if (row.scope !== scope || row.execution_effect !== false || !["COMPARED", "PARTIAL", "UNAVAILABLE"].includes(String(row.status)) || asOf === null || !Array.isArray(row.checks) || !Array.isArray(row.warning_codes) || row.warning_codes.some(code => !text(code)) || new Set(row.warning_codes).size !== row.warning_codes.length
      || !row.warning_codes.includes("FULL_PORTFOLIO_RISK_NOT_EVALUATED") || !row.warning_codes.includes("OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON")) throw new Error("Invalid policy comparison");
    if (row.policy !== null) {
      const policy = record(row.policy); closed(policy, ["policy_id", "version", "created_at", "is_system_default", "confirmed_by"]);
      const createdAt = historicalTime(policy.created_at);
      if (!text(policy.policy_id) || !Number.isSafeInteger(policy.version) || Number(policy.version) < 1 || createdAt === null || createdAt > asOf || typeof policy.is_system_default !== "boolean" || !["system_default", "user", "external_agent"].includes(String(policy.confirmed_by)) || policy.is_system_default !== (policy.confirmed_by === "system_default") || policy.is_system_default && !row.warning_codes.includes("RISK_POLICY_DEFAULT_UNCONFIRMED")) throw new Error("Invalid saved policy");
    }
    const checks = row.checks.map(value => {
      const check = record(value); closed(check, ["rule_code", "instrument_id", "direction", "basis", "limit_percent", "before", "after"]);
      const concentration = check.rule_code === "POSITION_CONCENTRATION", cash = check.rule_code === "BOOK_CASH_RATIO";
      if (!(concentration ? exactInstrument(check.instrument_id) && check.direction === "MAX" && check.basis === "GROSS_SECURITY_VALUE"
        : check.rule_code === "GROSS_SECURITY_EXPOSURE" ? check.instrument_id === null && check.direction === "MAX" && check.basis === "REVALUED_NAV"
          : scope === "SINGLE_ACCOUNT_BUDGET_THRESHOLDS" && cash && check.instrument_id === null && check.direction === "MIN" && check.basis === "REVALUED_NAV") || check.limit_percent !== null && (!decimal(check.limit_percent) || !nonnegative(check.limit_percent))) throw new Error("Invalid rule");
      const before = stage(check.before, cash), after = stage(check.after, cash);
      if ((row.policy === null || check.limit_percent === null) && (before.status !== "NOT_EVALUATED" || after.status !== "NOT_EVALUATED") || row.policy === null && check.limit_percent !== null) throw new Error("Missing threshold authority");
      return { ...check, before, after } as BudgetPolicyCheck;
    });
    const keys = checks.map(check => `${check.rule_code}:${check.instrument_id ?? ""}`);
    if (new Set(keys).size !== keys.length || !keys.includes("GROSS_SECURITY_EXPOSURE:") || (scope === "SINGLE_ACCOUNT_BUDGET_THRESHOLDS" && !keys.includes("BOOK_CASH_RATIO:"))) throw new Error("Incomplete rule scope");
    if (!Array.isArray(result.assets) || result.assets.some(asset => !exactInstrument(asset.instrument_id)) || new Set(result.assets.map(asset => asset.instrument_id)).size !== result.assets.length) throw new Error("Invalid asset scope");
    const actual = checks.filter(check => check.rule_code === "POSITION_CONCENTRATION").map(check => check.instrument_id).sort();
    const expected = result.assets.map(asset => asset.instrument_id).sort();
    if (expected.length > 0 && JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Mismatched concentration scope");
    const stages = checks.flatMap(check => [check.before, check.after]), evaluated = stages.filter(stage => stage.status !== "NOT_EVALUATED").length;
    const expectedStatus = evaluated === 0 ? "UNAVAILABLE" : evaluated === stages.length ? "COMPARED" : "PARTIAL";
    if (row.status !== expectedStatus) throw new Error("Invalid coverage label");
    return { comparison: { ...row, checks } as BudgetPolicyComparison, reason: null };
  } catch { return { comparison: null, reason: "INVALID" }; }
}
export function budgetPolicyStageLabel(status: BudgetPolicyStage["status"]) { return ({ WITHIN_THRESHOLD: "在此项阈值内", BREACH: "超出此项阈值", NOT_EVALUATED: "未评估" })[status]; }
export function budgetPolicyWarning(code: string) { return ({
  FULL_PORTFOLIO_RISK_NOT_EVALUATED: "未评估完整组合风险；这份对照不构成整体风险结论。",
  OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON: "本次阈值对照未纳入挂单及其资金或仓位影响。",
  RISK_POLICY_DEFAULT_UNCONFIRMED: "当前使用系统默认政策，尚未由你确认。",
  RISK_POLICY_UNAVAILABLE: "未取得有效的已保存政策，无法判断是否超过阈值。",
  RISK_POLICY_IN_FUTURE: "政策保存时间晚于本次对照时间，不能用作本次阈值依据。",
} as Record<string, string>)[code] ?? code; }
