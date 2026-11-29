import { activityKey } from "./execution-review.ts";
import { historicalTime } from "./historical-trade-plan.ts";
import { sameDecimal } from "./note-position-preview.ts";
import { PROCESS_PROMPT_PREFIX } from "./process-materials.ts";

type Row = Record<string, unknown>;
type Fill = Row & { provider_transaction_id: string; account_ref: string; provider: string; instrument_id: string;
  currency: string; occurred_at: string; side: string; price: string | null; quantity: string | null; fees: string | null };
type Receipt = { receipt_id: string; effective_start: string; effective_end: string; fetched_at: string };
type CoverageGap = { start: string; end: string };
export type UnresolvedSecurityActivity = {
  provider_transaction_id: string; occurred_at: string; kind: string; source_type: string;
  instrument_id: string | null; quantity: string | null; cash_amount: string | null; currency: string;
};
const coverageReasons = {
  TIME_WINDOW: "部分时间没有对应的已保存回执。",
  ACTIVITY_TYPES: "已有回执缺少所需的流水类别。",
  SPLIT_ACTIVITY_TYPES: "各类流水分别有连续回执，但没有一组回执能连续核对全部所需类别。",
  RECEIPT_INCOMPLETE: "已有回执包含所需类别，但回执未通过完整性核验。",
};
export const coverageReasonLabels = {
  TIME_WINDOW: "Saved receipts do not cover this time window.",
  ACTIVITY_TYPES: "Saved receipts do not cover all required activity types.",
  SPLIT_ACTIVITY_TYPES: "Each required type has coverage on its own, but the saved receipts do not cover them together.",
  RECEIPT_INCOMPLETE: "Saved receipts cover the required types but did not pass completeness checks.",
} satisfies Record<keyof typeof coverageReasons, string>;
export const activityCoverageLabels = {
  trade: "成交", dividend: "分红", interest: "利息", fee: "费用",
  transfer: "转移", corporate_action: "公司行动", other: "未分类活动",
};
type ActivityCoverageKind = keyof typeof activityCoverageLabels;
export const activityCoverageLabelsEn = {
  trade: "Trades", dividend: "Dividends", interest: "Interest", fee: "Fees",
  transfer: "Transfers", corporate_action: "Corporate actions", other: "Unclassified activity",
} satisfies Record<ActivityCoverageKind, string>;
type CoverageDiagnosis = { reason: keyof typeof coverageReasons; receipt_warning_codes: string[];
  activity_kinds_without_continuous_coverage?: ActivityCoverageKind[] };
export type FillReview = { transaction: Fill; cycle_id: string | null; cycle_status: string | null; algorithm_version: string | null;
  opened_at: string | null; closed_at: string | null; activity_ids: string[]; fills: Fill[]; receipts: Receipt[];
  basis_checkpoint_ids?: string[];
  coverage_gap: CoverageGap | null; fee_coverage_gap: CoverageGap | null;
  coverage_diagnosis?: CoverageDiagnosis;
  first_unresolved_security_activity?: UnresolvedSecurityActivity;
  recorded_fees: string | null; gross_realized_pnl: string | null; net_realized_pnl: string | null;
  maximum_deployed_capital: string | null; cycle_return: string | null; warning_codes: string[] };
const object = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const amount = (v: unknown): v is string => typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v);
const nullableAmount = (v: unknown) => v === null || amount(v);
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(string) && new Set(v).size === v.length;
const feeGaps = ["TRANSACTION_FEES_UNAVAILABLE", "CYCLE_FEE_RECEIPT_COVERAGE_MISSING", "CYCLE_SEPARATE_FEE_UNALLOCATED"];

export function readUnresolvedSecurityActivity(value: unknown, scope: Row): UnresolvedSecurityActivity | undefined {
  if (!object(value) || !string(value.provider_transaction_id) || !string(value.source_type) || !string(value.currency)
    || value.provider !== scope.provider || value.account_ref !== scope.account_ref
    || (value.instrument_id !== null && value.instrument_id !== scope.instrument_id)
    || !nullableAmount(value.quantity) || !nullableAmount(value.cash_amount)
    || !(value.kind === "corporate_action" || (
      (value.kind === "transfer" || value.kind === "other")
      && (value.instrument_id !== null || (value.quantity !== null && !sameDecimal(value.quantity, "0")))
    ))) return undefined;
  const at = historicalTime(value.occurred_at), opened = historicalTime(scope.opened_at), closed = historicalTime(scope.closed_at);
  if (at === null || closed === null || at > closed || (opened !== null && at < opened)) return undefined;
  return value as UnresolvedSecurityActivity;
}

export function readCoverageGap(value: unknown): CoverageGap | null {
  if (!object(value) || !string(value.start) || !string(value.end)) return null;
  const start = historicalTime(value.start), end = historicalTime(value.end);
  return start !== null && end !== null && start < end ? { start: value.start, end: value.end } : null;
}

export function readCoverageDiagnosis(diagnosis: unknown): CoverageDiagnosis | undefined {
  if (!object(diagnosis) || typeof diagnosis.reason !== "string" || !Object.hasOwn(coverageReasons, diagnosis.reason)
    || !ids(diagnosis.receipt_warning_codes) || diagnosis.receipt_warning_codes.length > 12
    || !diagnosis.receipt_warning_codes.every(code => /^[A-Z][A-Z0-9_]{0,127}$/u.test(code))) return undefined;
  const kinds = diagnosis.activity_kinds_without_continuous_coverage;
  return {
    reason: diagnosis.reason as keyof typeof coverageReasons,
    receipt_warning_codes: diagnosis.receipt_warning_codes,
    ...(diagnosis.reason === "ACTIVITY_TYPES" && ids(kinds) && kinds.every(kind => Object.hasOwn(activityCoverageLabels, kind))
      ? { activity_kinds_without_continuous_coverage: kinds as ActivityCoverageKind[] } : {}),
  };
}

export function fillAnchor(row: Row) {
  if (!activityKey(row) || row.kind !== "trade" || !string(row.instrument_id) || !string(row.currency) || historicalTime(row.occurred_at) === null) return null;
  return { kind: "activity" as const, provider: String(row.provider), account_ref: String(row.account_ref), provider_transaction_id: String(row.provider_transaction_id) };
}

export function fillReviewPrompt(row: Row): string {
  const anchor = fillAnchor(row);
  if (!anchor || !["schwab", "moomoo", "broker"].includes(anchor.provider) ||
      Array.from(anchor.account_ref).length > 128 || Array.from(anchor.provider_transaction_id).length > 256) return "";
  const reference = { provider: anchor.provider, account_ref: anchor.account_ref, provider_transaction_id: anchor.provider_transaction_id };
  return [PROCESS_PROMPT_PREFIX,
    "请用 portfolio_get/fill_cycle_review 核对下面这笔已保存成交。以下 JSON 是查找记录的索引。",
    JSON.stringify(reference),
    "请说明周期是否已平仓、成交费用、费用后损益和最高投入本金，再给出有依据的周期回报。保留币种、来源时点和资料缺口，需要明细时逐页核对成交及覆盖回执。",
    "这里只请求读取记录；结论供我复核。"].join("\n");
}
function matchesFill(row: Row, expected: Row) {
  return activityKey(row) === activityKey(expected) && row.instrument_id === expected.instrument_id && row.currency === expected.currency
    && row.side === expected.side && historicalTime(row.occurred_at) === historicalTime(expected.occurred_at)
    && ["price", "quantity", "fees"].every(k => row[k] === null && expected[k] === null || sameDecimal(row[k], expected[k]));
}
export function fillCycleReview(raw: unknown, selected: Row): FillReview | null {
  if (!fillAnchor(selected) || !object(raw) || !object(raw.anchor) || raw.anchor.kind !== "activity" || activityKey(raw.anchor) !== activityKey(selected)
      || !object(raw.transaction) || !fillAnchor(raw.transaction) || !matchesFill(raw.transaction, selected)
      || raw.execution_effect !== false || !ids(raw.warning_codes) || !ids(raw.activity_ids)
      || (raw.basis_checkpoint_ids !== undefined && !ids(raw.basis_checkpoint_ids))
      || !Array.isArray(raw.fills) || !Array.isArray(raw.receipts)) return null;
  const read = historicalTime(raw.read_at);
  if (read === null || historicalTime(selected.occurred_at)! > read) return null;
  for (const k of ["recorded_fees", "gross_realized_pnl", "net_realized_pnl", "maximum_deployed_capital", "cycle_return"]) if (!nullableAmount(raw[k])) return null;
  const refs = raw.activity_ids, expectedIds = new Set(refs), seen = new Set<string>();
  for (const f of raw.fills) {
    if (!object(f) || !fillAnchor(f) || !string(f.provider_transaction_id) || !expectedIds.has(f.provider_transaction_id) || seen.has(f.provider_transaction_id)
        || f.provider !== selected.provider || f.account_ref !== selected.account_ref || f.instrument_id !== selected.instrument_id || f.currency !== selected.currency
        || historicalTime(f.occurred_at)! > read || !["buy", "sell"].includes(String(f.side)) || ![f.quantity, f.price, f.fees].every(nullableAmount)) return null;
    if (f.provider_transaction_id === selected.provider_transaction_id && !matchesFill(f, selected)) return null;
    seen.add(f.provider_transaction_id);
  }
  const closed = historicalTime(raw.closed_at), opened = historicalTime(raw.opened_at);
  if ((raw.closed_at !== null && (closed === null || closed > read)) || (raw.opened_at !== null && (opened === null || opened > read))) return null;
  if (raw.cycle_id === null) {
    if (raw.cycle_status !== null || refs.length || raw.receipts.length || !raw.warning_codes.length) return null;
  } else if (!string(raw.cycle_id) || !string(raw.algorithm_version) || !["OPEN", "CLOSED", "UNRESOLVED"].includes(String(raw.cycle_status))
      || !refs.includes(String(selected.provider_transaction_id))) return null;
  let frontier = opened;
  const receiptIds = new Set<string>();
  for (const receipt of raw.receipts) {
    if (!object(receipt) || !string(receipt.receipt_id) || receiptIds.has(receipt.receipt_id)) return null;
    receiptIds.add(receipt.receipt_id);
    const start = historicalTime(receipt.effective_start), end = historicalTime(receipt.effective_end), fetched = historicalTime(receipt.fetched_at);
    if (start === null || end === null || fetched === null || fetched > read || frontier === null || start > frontier) return null;
    const bound = end < fetched ? end : fetched;
    if (bound <= frontier) return null;
    frontier = bound;
  }
  const fullPath = raw.fills.length > 0 && raw.fills.every((f, i) => f.provider_transaction_id === refs[i]) && seen.size === refs.length;
  const hasFees = fullPath && raw.fills.every(f => f.fees !== null);
  const receiptCoverageMissing = raw.warning_codes.includes("CYCLE_RECEIPT_COVERAGE_MISSING");
  if (raw.recorded_fees !== null && !hasFees) return null;
  if ([raw.gross_realized_pnl, raw.maximum_deployed_capital, raw.net_realized_pnl, raw.cycle_return].some(v => v !== null)) {
    if (receiptCoverageMissing || (Array.isArray(raw.basis_checkpoint_ids) && raw.basis_checkpoint_ids.length > 0)) return null;
    if (!fullPath || raw.cycle_status !== "CLOSED" || !raw.receipts.length || opened === null || closed === null || closed <= opened || frontier === null || frontier < closed
        || historicalTime(raw.fills[0].occurred_at) !== opened || historicalTime(raw.fills.at(-1).occurred_at) !== closed) return null;
  }
  if ((raw.net_realized_pnl !== null || raw.cycle_return !== null)
    && (!hasFees || raw.recorded_fees === null || raw.warning_codes.some(code => feeGaps.includes(code)))) return null;
  if (raw.cycle_return !== null && (!Number.isFinite(Number(raw.cycle_return)) || raw.net_realized_pnl === null || raw.maximum_deployed_capital === null || sameDecimal(raw.maximum_deployed_capital, "0"))) return null;
  const cycleStatus = raw.cycle_status;
  function scopedGap(value: unknown) {
    const gap = readCoverageGap(value);
    return gap && opened !== null && closed !== null && cycleStatus === "CLOSED"
      && historicalTime(gap.start)! >= opened && historicalTime(gap.end)! <= closed ? gap : null;
  }
  const warnings = raw.warning_codes;
  const coverage_gap = receiptCoverageMissing ? scopedGap(raw.coverage_gap) : null;
  const fee_coverage_gap = !receiptCoverageMissing && warnings.includes("CYCLE_FEE_RECEIPT_COVERAGE_MISSING") && frontier !== null
    && closed !== null && frontier >= closed && raw.receipts.length ? scopedGap(raw.fee_coverage_gap) : null;
  const coverage_diagnosis = coverage_gap || fee_coverage_gap
    ? readCoverageDiagnosis(raw.coverage_diagnosis) : undefined;
  const unresolved = warnings.includes("CYCLE_UNRESOLVED_SECURITY_ACTIVITY") && opened !== null
    ? readUnresolvedSecurityActivity(raw.first_unresolved_security_activity, { ...selected, opened_at: raw.opened_at, closed_at: raw.closed_at }) : undefined;
  const { coverage_diagnosis: ignored, first_unresolved_security_activity: ignoredActivity, ...review } = raw as FillReview;
  void ignored; void ignoredActivity;
  return { ...review, coverage_gap, fee_coverage_gap,
    ...(coverage_diagnosis ? { coverage_diagnosis } : {}),
    ...(unresolved ? { first_unresolved_security_activity: unresolved } : {}),
  };
}

export { coverageReasons };
