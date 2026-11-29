import { historicalTime } from "./historical-trade-plan.ts";
import type { CoveredWindow } from "./covered-return-window.ts";

export const referenceCurrencies = ["CNY", "USD", "HKD", "EUR"] as const;
export const referenceGapLabels: Record<string, string> = {
  SOURCE_AMOUNT_UNAVAILABLE: "原金额未知",
  CURRENCY_UNSUPPORTED: "币种尚无来源",
  CURRENCY_RATE_UNAVAILABLE: "公报缺少所需币种",
  PUBLICATION_UNAVAILABLE: "该时点缺少可用公报",
  CATALOG_UNAVAILABLE: "未能核对公报目录",
  NO_RECENT_PRIOR_ISSUE: "此前七天内没有可用的已刊登汇率",
  CORRECTION_UNVERIFIED: "公报有更正，历史版本尚未核实",
  AMBIGUOUS_ISSUE: "同一汇率日有多个未能区分的公报版本",
  ISSUE_UNVERIFIED: "未能取得或核实公报原件",
  ISSUE_READ_TIMEOUT: "本次读取超时",
};
type Row = Record<string, unknown>;
type Converted = { source_id: string; at: string; source_currency: string; source_amount: string | null; reference_amount: string | null; rate_version: string | null; status: string };
export type ReferenceRate = { version: string; document: string; source_url: string; rate_date: string; published_on: string; observed_at: string; units_per_eur: Record<string, string> };
export type ReferenceReturns = {
  target_currency: string; valuations: Converted[]; transfers: Converted[]; rates: ReferenceRate[];
  twr: string | null; xirr: string | null; maximum_drawdown: string | null; warning_codes: string[];
};
const object = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v);
const decimal = (v: unknown): v is string => typeof v === "string" && /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v);
const version = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const day = (v: unknown): v is string => typeof v === "string" && historicalTime(`${v}T00:00:00Z`) !== null;
const supported = (value: string) => referenceCurrencies.some(c => c === value);
const brussels = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" });
function eventDay(at: string) {
  const parts = Object.fromEntries(brussels.formatToParts(new Date(at)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function isReferenceRate(r: unknown): r is ReferenceRate {
  return object(r) && version(r.version) && /^C\/\d{4}\/[1-9]\d*$/.test(String(r.document))
    && /^https:\/\/publications\.europa\.eu\/resource\/cellar\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.\d{4}\.\d{2}\/DOC_1$/.test(String(r.source_url))
    && day(r.rate_date) && day(r.published_on) && r.rate_date <= r.published_on
    && typeof r.observed_at === "string" && historicalTime(r.observed_at) !== null
    && r.published_on <= eventDay(r.observed_at) && object(r.units_per_eur) && r.units_per_eur.EUR === "1"
    && Object.entries(r.units_per_eur).every(([code, v]) => supported(code) && decimal(v) && Number.isFinite(Number(v)) && Number(v) > 0);
}
export function referenceRateVisible(rate: ReferenceRate, at: string): boolean {
  const on = eventDay(at);
  return rate.published_on < on && Date.parse(on) - Date.parse(rate.rate_date) <= 7 * 86400000;
}
export function referenceReturns(data: unknown, series: Row, window: CoveredWindow, target: string): ReferenceReturns | null {
  if (!supported(target) || !object(data) || data.basis !== "EU_OFFICIAL_JOURNAL_PRIOR_PUBLICATION_DAY_V1" || data.execution_effect !== false
      || !version(window.window_id) || data.window_id !== window.window_id || data.provider !== series.provider
      || data.account_ref !== series.account_ref || data.source_currency !== series.currency || data.target_currency !== target
      || data.return_algorithm !== series.algorithm_version || historicalTime(data.period_start) !== historicalTime(window.period_start)
      || historicalTime(data.period_end) !== historicalTime(window.period_end)
      || JSON.stringify(data.coverage_receipt_ids) !== JSON.stringify(window.coverage_receipt_ids)
      || !Array.isArray(data.rates) || !Array.isArray(data.valuations) || !Array.isArray(data.transfers)
      || !Array.isArray(series.points) || !Array.isArray(data.warning_codes) || !data.warning_codes.every(c => typeof c === "string")) return null;
  for (const [name, status] of [["twr", "twr_status"], ["xirr", "xirr_status"], ["maximum_drawdown", "drawdown_status"]]) {
    if (data[status] === "COMPUTED" ? !decimal(data[name]) || !Number.isFinite(Number(data[name]))
      : data[name] !== null || !["UNAVAILABLE", "NOT_COMPUTABLE"].includes(String(data[status]))) return null;
  }
  const rates = new Map<string, ReferenceRate>();
  for (const r of data.rates) {
    if (!isReferenceRate(r) || rates.has(r.version)) return null;
    rates.set(r.version, r);
  }
  const from = historicalTime(window.period_start)!, to = historicalTime(window.period_end)!;
  const points = series.points.filter(p => {
    const at = object(p) ? historicalTime(p.valuation_at) : null;
    return at !== null && at >= from && at <= to;
  });
  if (data.valuations.length !== points.length || data.transfers.length !== window.external_flow_ids.length) return null;
  const used = new Set<string>();
  for (const [rows, isValuation] of [[data.valuations, true], [data.transfers, false]] as const) {
    for (const [index, row] of rows.entries()) {
      if (!object(row) || typeof row.at !== "string" || typeof row.source_currency !== "string" || !row.source_currency
          || row.source_amount !== null && !decimal(row.source_amount)) return null;
      const at = historicalTime(row.at);
      if (at === null || at < from || at > to) return null;
      if (isValuation) {
        const p = points[index];
        if (row.source_id !== p.source_snapshot_id || row.source_currency !== series.currency || row.source_amount !== p.equity_value || at !== historicalTime(p.valuation_at)) return null;
      } else {
        const f = window.transfers[index];
        if (row.source_id !== window.external_flow_ids[index] || f && (at !== historicalTime(f.occurred_at) || row.source_currency !== f.currency || row.source_amount !== f.cash_amount)) return null;
      }
      if (row.status === "SAME_CURRENCY") {
        if (row.source_currency !== target || row.rate_version !== null || !decimal(row.reference_amount) || row.reference_amount !== row.source_amount) return null;
      } else {
        const r = typeof row.rate_version === "string" ? rates.get(row.rate_version) : undefined;
        if (r) {
          if (!referenceRateVisible(r, row.at)) return null;
          used.add(r.version);
        }
        if (row.status === "REFERENCE_RATE") {
          if (!r || row.source_currency === target || !decimal(row.source_amount) || !decimal(row.reference_amount) || !r.units_per_eur[row.source_currency] || !r.units_per_eur[target]) return null;
        } else {
          if (typeof row.status !== "string" || !Object.hasOwn(referenceGapLabels, row.status) || row.reference_amount !== null) return null;
          if (row.status === "CURRENCY_RATE_UNAVAILABLE" ? !r || (r.units_per_eur[row.source_currency] && r.units_per_eur[target]) : row.rate_version !== null) return null;
          if ((row.source_amount === null) !== (row.status === "SOURCE_AMOUNT_UNAVAILABLE")) return null;
        }
      }
    }
  }
  if (used.size !== rates.size) return null;
  const missingFlow = data.transfers.some(r => r.reference_amount === null);
  const missingEndpoint = data.valuations[0]?.reference_amount == null || data.valuations.at(-1)?.reference_amount == null;
  if ((missingFlow || missingEndpoint) && data.xirr !== null) return null;
  if ((missingFlow || data.valuations.some(r => r.reference_amount === null)) && (data.twr !== null || data.maximum_drawdown !== null)) return null;
  return data as ReferenceReturns;
}
