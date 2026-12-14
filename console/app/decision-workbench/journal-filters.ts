import { cycleStatusLabel } from "../lib/display-code";
import { textTrimmed as text, numberOrZero as number } from "../lib/coerce";
import { type AutosuggestOption } from "../components/multi-select-autosuggest";
import { endOfDayIsoOrNull } from "../lib/review-due-date.mjs";
import { activityKey } from "../lib/execution-review";
import { type JournalTab, type PeriodFilter, type Dict } from "./journal-types";

export const INSTRUMENT_TABLE_PAGE_SIZE = 15;
export const TIMELINE_PAGE_SIZE = 50;

export const JOURNAL_TABS: Array<{ id: JournalTab; label: string }> = [
  { id: "overview", label: "概览" },
  { id: "execution", label: "成交核对" },
  { id: "cycles", label: "交易周期" },
  { id: "behavior", label: "交易行为" },
  { id: "notes", label: "笔记审阅" },
  { id: "reviews", label: "复查" },
  { id: "timeline", label: "时间线" },
];
export const CLASSIFICATION_OPTIONS: AutosuggestOption[] = [
  { value: "ACTIVE_TRADE", label: "主动交易" },
  { value: "LONG_TERM_INVESTMENT", label: "长期投资" },
  { value: "HEDGE", label: "对冲" },
  { value: "CASH_MANAGEMENT", label: "现金管理" },
  { value: "TRANSFER_OR_ADMIN", label: "转账或事务" },
  { value: "UNCLASSIFIED", label: "未分类" },
];
export const CYCLE_STATUS_OPTIONS: AutosuggestOption[] = [
  { value: "OPEN", label: cycleStatusLabel("OPEN"), description: "持仓数量仍大于零。" },
  { value: "CLOSED", label: cycleStatusLabel("CLOSED"), description: "匹配的交易使数量归零。" },
  { value: "UNRESOLVED", label: cycleStatusLabel("UNRESOLVED"), description: "现有记录不足以重建有效的多头周期。" },
];

export function upper(value: unknown, fallback = "UNKNOWN"): string {
  return text(value, fallback).toUpperCase();
}

function periodStart(filter: PeriodFilter): number | null {
  if (filter === "ALL" || filter === "CUSTOM") return null;
  const now = new Date();
  if (filter === "YTD") return new Date(now.getFullYear(), 0, 1).getTime();
  const days = filter === "30D" ? 30 : 90;
  now.setHours(0, 0, 0, 0);
  now.setDate(now.getDate() - days);
  return now.getTime();
}

export function selectedPeriodWindow(
  filter: PeriodFilter,
  customStart: string,
  customEnd: string,
): { start: string | null; end: string | null; valid: boolean } {
  const presetStart = periodStart(filter);
  const start = filter === "CUSTOM"
    ? startOfDayIsoOrNull(customStart)
    : presetStart === null
      ? null
      : new Date(presetStart).toISOString();
  const end = filter === "CUSTOM" ? endOfDayIsoOrNull(customEnd) : null;
  return {
    start,
    end,
    valid: filter !== "CUSTOM" || Boolean(start && end && Date.parse(start) <= Date.parse(end)),
  };
}

export function openReviewCountFor(
  subjectFilters: string[],
  reviewItems: Dict[],
  metrics: Dict,
): number {
  return subjectFilters.length > 1
    ? reviewItems.length
    : number(metrics.open_count) || reviewItems.length;
}

export function currentTradePlan(state: Dict): Dict | null {
  return state.current_trade_plan && typeof state.current_trade_plan === "object"
    ? state.current_trade_plan as Dict
    : null;
}

export function selectedInstrumentScope(
  explicit: string[],
  subjectInstruments: string[],
): string[] {
  if (explicit.length > 0) return explicit;
  return subjectInstruments.length > 0 ? Array.from(new Set(subjectInstruments)) : [];
}

export function contextInstrumentScope(active: string[], fallback: string): string[] {
  if (active.length > 0) return active;
  return fallback ? [fallback] : [];
}

export function dateInputValue(value = new Date()): string {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function startOfDayIsoOrNull(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function activityDateParameter(name: string, value: string | null, valid: boolean, active: boolean): string {
  return active && valid && value ? `${name}=${encodeURIComponent(value)}` : "";
}

export function matchesCycleActivity(transaction: Dict, cycle: Dict | null, activityIds: Set<string>): boolean {
  return Boolean(cycle && activityKey(transaction)) && activityIds.has(text(transaction.provider_transaction_id, ""))
    && text(transaction.account_ref, "") === text(cycle?.account_ref, "")
    && text(transaction.provider, "") === text(cycle?.provider, "")
    && transaction.instrument_id === cycle?.instrument_id && transaction.currency === cycle?.currency;
}

export function cycleReviewTime(cycle: Dict): number {
  return Date.parse(text(cycle.closed_at, text(cycle.opened_at, ""))) || 0;
}

export function cyclePageSizeForViewport(width: number, height: number): 4 | 6 | 8 | 10 {
  if (width <= 700 || height < 760) return 4;
  if (height < 930) return 6;
  if (height < 1_100) return 8;
  return 10;
}

export function journalReviewTitle(value: unknown): string {
  return text(value, "需复核").replace(/^Trade Retro\b/i, "周期复核");
}
