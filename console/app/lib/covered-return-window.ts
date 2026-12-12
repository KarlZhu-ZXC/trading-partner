import { historicalTime } from "./historical-trade-plan.ts";

type Row = Record<string, unknown>;
type Transfer = { provider_transaction_id: string; occurred_at: string; cash_amount: string | null; currency: string };
export const cashClassifications = {
  EXTERNAL_TRANSFER: "外部转账",
  INTERNAL_MOVEMENT: "账户内现金移动",
  UNVERIFIED: "资金归属待核实",
  UNVERIFIED_SECURITY: "证券归属待核实",
  CASH_CORPORATE_ACTION: "涉及现金的公司行动",
} as const;
type TransferEvidence = Transfer & {
  source_type: string; mapping_version: string; classification: keyof typeof cashClassifications;
  instrument_id?: string; quantity?: string;
};
type FlowDifference = { source_snapshot_id: string; valuation_at: string; recorded: string; verified: string };
type TransferFreeReturn = {
  window_id?: string;
  period_start: string; period_end: string; opening_snapshot_id: string; closing_snapshot_id: string;
  valuation_count: number; coverage_receipt_ids: string[]; twr: string;
};
export type CoveredWindow = {
  window_id?: string;
  period_start: string; period_end: string; opening_snapshot_id: string; closing_snapshot_id: string;
  valuation_count: number; coverage_receipt_ids: string[]; external_flow_ids: string[]; warning_codes: string[];
  twr: string | null; xirr: string | null; maximum_drawdown: string | null;
  twr_status: string; xirr_status: string; drawdown_status: string;
  opening_equity: string; closing_equity: string; transfers: Transfer[];
  recorded_flow_difference_count: number; recorded_flow_differences: FlowDifference[];
  transfer_free_return: TransferFreeReturn | null;
};
export type ReturnEvidenceWindow = Pick<CoveredWindow, "window_id" | "period_start" | "period_end"
  | "opening_snapshot_id" | "closing_snapshot_id" | "external_flow_ids" | "transfers">;
const record = (v: unknown): v is Row => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(id => typeof id === "string" && id.length > 0) && new Set(v).size === v.length;
const decimal = (v: unknown): v is string => typeof v === "string" && /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v);
function matchesTransfer(flow: unknown, id: string, from: bigint, to: bigint): flow is Transfer {
  if (!record(flow) || flow.provider_transaction_id !== id || typeof flow.currency !== "string" || !flow.currency
      || (flow.cash_amount !== null && !decimal(flow.cash_amount))) return false;
  const at = historicalTime(flow.occurred_at);
  return at !== null && at >= from && at <= to;
}

export function returnWindowRequest(series: Row, window: ReturnEvidenceWindow) {
  return {
    provider: series.provider, account_ref: series.account_ref, currency: series.currency,
    window_id: window.window_id, opening_snapshot_id: window.opening_snapshot_id,
    closing_snapshot_id: window.closing_snapshot_id,
  };
}

export function coveredTransferPage(data: unknown, window: ReturnEvidenceWindow, offset: number) {
  if (!record(data) || data.window_id !== window.window_id || data.offset !== offset || !Array.isArray(data.transfers)
      || typeof data.total !== "number" || !Number.isSafeInteger(data.total) || data.total < window.external_flow_ids.length) return null;
  const from = historicalTime(window.period_start), to = historicalTime(window.period_end);
  if (from === null || to === null || data.transfers.length !== Math.min(20, Math.max(0, data.total - offset))) return null;
  const external = new Set(window.external_flow_ids);
  const rows = data.transfers as unknown[];
  const seen = new Set<string>();
  const valid = rows.every((row): row is TransferEvidence => {
    if (!record(row) || typeof row.provider_transaction_id !== "string" || !row.provider_transaction_id
        || typeof row.source_type !== "string" || typeof row.mapping_version !== "string"
        || typeof row.classification !== "string" || !Object.hasOwn(cashClassifications, row.classification)
        || (row.instrument_id !== undefined && (typeof row.instrument_id !== "string" || !row.instrument_id.trim()))
        || (row.quantity !== undefined && !decimal(row.quantity))
        || external.has(row.provider_transaction_id) !== (row.classification === "EXTERNAL_TRANSFER")
        || seen.has(row.provider_transaction_id) || !matchesTransfer(row, row.provider_transaction_id, from, to)) return false;
    seen.add(row.provider_transaction_id);
    return true;
  });
  return valid ? { rows, total: data.total, offset } : null;
}

function metric(value: unknown, status: unknown) {
  if (status === "COMPUTED") return decimal(value) && Number.isFinite(Number(value));
  return value === null && (status === "UNAVAILABLE" || status === "NOT_COMPUTABLE");
}
function transferFreeReturn(value: unknown, series: Row, parent: Row): TransferFreeReturn | null {
  if (!record(value) || !metric(value.twr, "COMPUTED")
      || !ids(value.coverage_receipt_ids) || !value.coverage_receipt_ids.length) return null;
  if (value.opening_snapshot_id === parent.opening_snapshot_id && value.closing_snapshot_id === parent.closing_snapshot_id) return null;
  if (!windowValuations(series, value)) return null;
  return value as TransferFreeReturn;
}

export function windowValuations(series: Row, w: Row) {
  if (!Array.isArray(series.points)) return null;
  const from = historicalTime(w.period_start), to = historicalTime(w.period_end);
  const start = historicalTime(series.period_start), end = historicalTime(series.period_end);
  if (from === null || to === null || start === null || end === null || from >= to || from < start || to > end) return null;
  const points = series.points.filter(point => {
    const t = record(point) ? historicalTime(point.valuation_at) : null;
    return t !== null && t >= from && t <= to;
  });
  let previous: bigint | null = null;
  const sourceIds = new Set<string>();
  for (const p of points) {
    const at = historicalTime(p.valuation_at);
    if (p.account_ref !== series.account_ref || p.currency !== series.currency || !decimal(p.equity_value)
        || typeof p.source_snapshot_id !== "string" || !p.source_snapshot_id || sourceIds.has(p.source_snapshot_id)
        || at === null || (previous !== null && previous >= at)) return null;
    previous = at;
    sourceIds.add(p.source_snapshot_id);
  }
  if (points.length < 2 || points.length !== w.valuation_count
      || points[0].source_snapshot_id !== w.opening_snapshot_id || historicalTime(points[0].valuation_at) !== from
      || points.at(-1).source_snapshot_id !== w.closing_snapshot_id || historicalTime(points.at(-1).valuation_at) !== to) return null;
  return { points, from, to };
}

export function coveredReturnWindow(series: Row): CoveredWindow | null {
  const w = series.covered_window;
  if (!record(w) || !series.provider || !series.account_ref || !series.currency
      || w.provider !== series.provider || w.account_ref !== series.account_ref || w.currency !== series.currency
      || !series.algorithm_version || w.algorithm_version !== series.algorithm_version
      || !ids(w.coverage_receipt_ids) || !w.coverage_receipt_ids.length || !ids(w.external_flow_ids) || !ids(w.warning_codes)
      || !metric(w.twr, w.twr_status) || !metric(w.xirr, w.xirr_status) || !metric(w.maximum_drawdown, w.drawdown_status)) return null;
  const valuations = windowValuations(series, w);
  if (!valuations) return null;
  const { points, from, to } = valuations;
  const opening = points[0].equity_value, closing = points.at(-1).equity_value;
  const flows = w.external_flow_ids;
  if (!decimal(opening) || !decimal(closing) || !Array.isArray(w.transfers) || w.transfers.length !== Math.min(20, flows.length)) return null;
  for (const [i, flow] of w.transfers.entries()) {
    if (!matchesTransfer(flow, flows[i], from, to)) return null;
  }
  const differences = w.recorded_flow_differences ?? [], count = w.recorded_flow_difference_count ?? 0;
  if (!Array.isArray(differences) || typeof count !== "number" || !Number.isSafeInteger(count)
      || count < 0 || differences.length !== Math.min(count, 20)) return null;
  for (const diff of differences) {
    if (!record(diff) || !decimal(diff.recorded) || !decimal(diff.verified) || !points.slice(1).some(
      p => p.source_snapshot_id === diff.source_snapshot_id && historicalTime(p.valuation_at) === historicalTime(diff.valuation_at),
    )) return null;
  }
  return {
    ...w, opening_equity: opening, closing_equity: closing, recorded_flow_difference_count: count,
    recorded_flow_differences: differences,
    transfer_free_return: w.twr === null ? transferFreeReturn(w.transfer_free_return, series, w) : null,
  } as CoveredWindow;
}

export function accountReturnAvailability(series: Row[]): string {
  if (series.some(row => row.twr != null || row.xirr != null)) return "Requested period";
  if (series.some(row => {
    const interval = coveredReturnWindow(row);
    return interval && (interval.twr !== null || interval.xirr !== null || interval.transfer_free_return !== null);
  })) return "Covered interval";
  return "Unavailable";
}
