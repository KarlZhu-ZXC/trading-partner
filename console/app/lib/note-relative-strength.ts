/** Server-calculated values remain decimal strings; this view never computes returns. */
import { displayCode } from "./display-code.ts";
import { historicalTime } from "./historical-trade-plan.ts";
export type RelativeInstrument = {
  instrument_id: string; symbol: string; name: string; market: string; currency: string;
};
export type RelativeSide = Partial<RelativeInstrument> & {
  status: "AVAILABLE" | "UNAVAILABLE"; start_close?: string | null; end_close?: string | null;
  change_percent?: string | null; source?: string | null; source_role?: string;
  as_of?: string; fetched_at?: string | null; freshness?: string; adjustment?: string;
  data_delay_seconds?: number | null; cache_disposition?: string;
  observations?: number; metadata_version?: number;
  missing_dates?: string[]; warning_codes?: string[]; source_warning_codes?: string[];
};
export type RelativeStrengthResult = {
  note_revision_id: string; instrument_id: string; benchmark_id: string; window: 20 | 60;
  status: "AVAILABLE" | "UNAVAILABLE"; as_of: string; currency: string; market: string;
  window_anchor?: "NOTE_OBSERVED_AT";
  adjustment: string; algorithm_version: string; calendar: string; policy: string;
  basis: string; required_closes: number; start_date: string | null; end_date: string | null;
  end_close_at?: string; skipped_sessions?: number; difference_percentage_points: string | null;
  subject: RelativeSide; benchmark: RelativeSide; warning_codes: string[];
  session_closes?: { session_date: string; close_at: string; subject_close: string | null;
    benchmark_close: string | null }[];
};

const warnings: Record<string, string> = {
  DESCRIPTIVE_PRICE_COMPARISON_ONLY: "只比较复权价格变化，不代表实际持仓收益、完整总回报、风险调整后表现或买卖建议",
  ADJUSTMENTS_CAN_BE_REVISED: "复权序列可能随公司行动修订；这是本次读取口径，不是历史时点可知性回测",
  DIFFERENT_SOURCE_PROVIDERS: "两边使用不同数据来源；保留各自来源及复权口径",
  EXCHANGE_CALENDAR_UNAVAILABLE: "交易日历覆盖不足或不可用；未改用工作日估算，也未请求行情",
  DAILY_SOURCE_UNAVAILABLE: "日线来源不可用，不能计算这一侧的价格变化",
  DAILY_SOURCE_UNAVAILABLE_OR_INVALID: "日线读取失败或来源口径无法核对；可重试",
  DAILY_SOURCE_INTEGRITY_INVALID: "日线日期、收盘时点、排序或价格不符合完整交易日要求",
  COMPLETE_SESSION_WINDOW_REQUIRED: "缺少所需交易日收盘价；未前移窗口、跳过缺失日或补值",
};
const value = (item: string | null | undefined) => item ?? "未知 / 不可用";
const decimal = (item: unknown) => typeof item === "string" && /^-?\d+(?:\.\d+)?$/.test(item) && item.length <= 100;
const record = (item: unknown): Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
const strings = (item: unknown) => Array.isArray(item) && item.every(value => typeof value === "string");

export function matchingRelativeStrength(
  raw: unknown, revision: string, instrumentId: string, benchmarkId: string, window: 20 | 60,
  observedAt?: string | null,
): raw is RelativeStrengthResult {
  const result = record(raw), a = record(result.subject), b = record(result.benchmark);
  const atNoteObservation = observedAt !== undefined;
  const cutoff = historicalTime(result.as_of);
  if (result.note_revision_id !== revision || result.instrument_id !== instrumentId || result.benchmark_id !== benchmarkId || result.window !== window
    || (result.window_anchor ?? null) !== (atNoteObservation ? "NOTE_OBSERVED_AT" : null)
    || (atNoteObservation && (cutoff === null || cutoff !== historicalTime(observedAt)))
    || a.instrument_id !== instrumentId || b.instrument_id !== benchmarkId || instrumentId === benchmarkId
    || !["AVAILABLE", "UNAVAILABLE"].includes(String(result.status))
    || result.required_closes !== window + 1 || result.policy !== "LAST_COMPLETE_SESSIONS_NO_SKIPS_OR_FILL"
    || !strings(result.warning_codes)
    || !["as_of", "currency", "market", "adjustment", "algorithm_version", "calendar", "basis"].every(key => typeof result[key] === "string")) return false;
  for (const side of [a, b]) {
    if (!["AVAILABLE", "UNAVAILABLE"].includes(String(side.status))) return false;
    for (const key of ["missing_dates", "warning_codes", "source_warning_codes"]) if (side[key] !== undefined && !strings(side[key])) return false;
    if (side.status === "AVAILABLE" && (![side.start_close, side.end_close, side.change_percent].every(decimal)
      || side.observations !== result.required_closes
      || typeof side.source !== "string" || typeof side.fetched_at !== "string"
      || side.as_of !== result.as_of || side.adjustment !== result.adjustment)) return false;
  }
  if (result.session_closes !== undefined) {
    const rows = result.session_closes, dates = result.session_dates;
    if (!Array.isArray(rows) || (rows.length ? !Array.isArray(dates) || dates.length !== rows.length
      || rows.length !== window + 1 : result.start_date !== null)) return false;
    let prior: bigint | null = null, priorDate = "";
    for (const [index, rawRow] of rows.entries()) {
      const row = record(rawRow), close = historicalTime(row.close_at);
      if (!Array.isArray(dates) || row.session_date !== dates[index] || typeof row.session_date !== "string"
        || row.session_date <= priorDate
        || cutoff === null || close === null || close > cutoff || (prior !== null && close <= prior)
        || [row.subject_close, row.benchmark_close].some(value => value !== null && !decimal(value))) return false;
      prior = close;
      priorDate = row.session_date;
    }
    if (rows.length && (record(rows[0]).session_date !== result.start_date
      || record(rows.at(-1)).session_date !== result.end_date || prior !== historicalTime(result.end_close_at))) return false;
    for (const [side, key] of [[a, "subject_close"], [b, "benchmark_close"]] as const) {
      if (side.status === "AVAILABLE" && (rows.some(row => record(row)[key] === null)
        || record(rows[0])[key] !== side.start_close || record(rows.at(-1))[key] !== side.end_close)) return false;
    }
  }
  if (result.status === "AVAILABLE") {
    const close = historicalTime(result.end_close_at);
    return a.status === "AVAILABLE" && b.status === "AVAILABLE" && decimal(result.difference_percentage_points)
      && typeof result.start_date === "string" && typeof result.end_date === "string" && result.skipped_sessions === 0
      && (!atNoteObservation || (cutoff !== null && close !== null && close <= cutoff));
  }
  return result.difference_percentage_points === null;
}

function sideSummary(label: string, side: RelativeSide): string {
  return [
    `${label}：${side.instrument_id} · ${side.status === "AVAILABLE" ? "可用" : "不可用"}`,
    `完整窗口内收盘价数量：${side.observations ?? "未知"}；标的资料版本：${side.metadata_version ?? "未知"}`,
    `复权收盘价：${value(side.start_close)} → ${value(side.end_close)}；变化：${value(side.change_percent)}${side.change_percent == null ? "" : "%"}`,
    `来源：${displayCode(side.source, "未知")}；角色：${displayCode(side.source_role, "未知")}；数据时效：${displayCode(side.freshness, "未知")}；取数时间：${value(side.fetched_at)}`,
    `来源截止：${value(side.as_of)}；复权：${displayCode(side.adjustment, "未知")}；延迟秒数：${side.data_delay_seconds ?? "未知"}；缓存：${displayCode(side.cache_disposition, "未知")}`,
    side.missing_dates?.length ? `缺失交易日：${side.missing_dates.join("、")}` : "",
    ...[...(side.warning_codes ?? []), ...(side.source_warning_codes ?? [])].map(code => `提示：${warnings[code] ?? code}`),
  ].filter(Boolean).join("\n");
}

export function relativeStrengthSummary(result: RelativeStrengthResult | null): string {
  if (!result) return "";
  return [
    `相对价格表现 · 笔记版本 ${result.note_revision_id}`,
    `${result.window} 个已完成交易日区间，需要双方各 ${result.required_closes} 个收盘价；${value(result.start_date)} → ${value(result.end_date)}；不跳日、不补值`,
    `状态：${result.status === "AVAILABLE" ? "可比较" : "不可比较"}；标的减比较对象：${value(result.difference_percentage_points)}${result.difference_percentage_points == null ? "" : " 个百分点"}`,
    sideSummary("笔记标的", result.subject), sideSummary("比较对象", result.benchmark),
    `截止：${result.window_anchor === "NOTE_OBSERVED_AT" ? "笔记版本收录时点 " : ""}${result.as_of}；最近完整收盘：${value(result.end_close_at)}；币种：${result.currency}；日历：${result.calendar}`,
    `复权：${displayCode(result.adjustment)}；算法：${result.algorithm_version}；口径：${displayCode(result.basis)}`,
    ...result.warning_codes.map(code => `提示：${warnings[code] ?? code}`),
  ].join("\n");
}
