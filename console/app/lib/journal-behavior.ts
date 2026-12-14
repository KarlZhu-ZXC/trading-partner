/** Presentation of durable Journal metrics; never a source of investment facts. */
import { displayCode } from "./display-code.ts";
import { asObject as asDict, textTrimmed } from "./coerce.ts";
import { decimalText, formatMoney, nativeCurrency } from "./financial-format.ts";

type Dict = Record<string, unknown>;

function upper(value: unknown, fallback = "UNKNOWN"): string {
  return textTrimmed(value, fallback).toUpperCase();
}

export const BEHAVIOR_PRIMARY_METRICS = [
  { name: "closed_active_trade_cycles", label: "已平仓的主动交易周期", kind: "count" },
  { name: "win_rate", label: "胜率", kind: "rate" },
  { name: "payoff_ratio", label: "盈亏比（按金额）", kind: "payoff_amount" },
  { name: "return_payoff_ratio", label: "盈亏比（按收益率）", kind: "payoff_return" },
  { name: "plan_coverage", label: "交易计划覆盖率", kind: "rate" },
  { name: "pre_fill_decision_coverage", label: "成交前决策覆盖率", kind: "rate" },
] as const;

export const BEHAVIOR_SECONDARY_METRICS = [
  "wins", "losses", "flat", "avg_win", "avg_loss", "avg_win_return", "avg_loss_return", "average_holding_duration",
  "median_holding_duration", "turnover", "recorded_pre_fill_decision_coverage", "pre_fill_invalidation_proxy",
  "invalidation_adherence", "same_day_reentry", "entry_attempt_count",
  "same_entry_logic_attempt_count", "third_attempt_without_new_plan",
  "add_confirmation_risk_control", "planned_holding_period_mismatch",
  "no_action_count", "no_action_review_completion",
];

const BEHAVIOR_RATE_METRICS = new Set([
  "win_rate", "plan_coverage", "pre_fill_decision_coverage", "recorded_pre_fill_decision_coverage",
  "pre_fill_invalidation_proxy", "invalidation_adherence", "same_day_reentry",
  "third_attempt_without_new_plan", "add_confirmation_risk_control",
  "planned_holding_period_mismatch", "no_action_review_completion",
]);
const BEHAVIOR_MONEY_METRICS = new Set(["avg_win", "avg_loss"]);
const BEHAVIOR_RETURN_METRICS = new Set(["avg_win_return", "avg_loss_return"]);
const BEHAVIOR_DURATION_METRICS = new Set(["average_holding_duration", "median_holding_duration"]);
const BEHAVIOR_AVERAGE_METRICS = new Set(["entry_attempt_count"]);

type BehaviorMetricPresentation = {
  result: string;
  formula: string;
  status: "AVAILABLE" | "UNAVAILABLE" | "NOT_SUPPORTED" | "INCONSISTENT";
};

function metricNumber(value: unknown): number | null {
  const decimal = decimalText(value);
  if (decimal === null) return null;
  const parsed = Number(decimal);
  return Number.isFinite(parsed) ? parsed : null;
}

export function metricInteger(value: unknown): string {
  const parsed = metricNumber(value);
  return parsed == null ? "—" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(parsed);
}

const metricNames = new Map<string, string>([
  ...BEHAVIOR_PRIMARY_METRICS.map(({ name, label }): [string, string] => [name, label]),
  ["wins", "盈利次数"], ["losses", "亏损次数"], ["flat", "持平次数"], ["avg_win", "平均盈利金额"],
  ["avg_loss", "平均亏损金额"], ["avg_win_return", "盈利交易平均收益率"], ["avg_loss_return", "亏损交易平均收益率"],
  ["average_holding_duration", "平均持仓时长"], ["median_holding_duration", "持仓时长中位数"], ["turnover", "换手率"],
  ["recorded_pre_fill_decision_coverage", "成交前已记录决策的占比"], ["pre_fill_invalidation_proxy", "成交前失效条件记录情况"],
  ["invalidation_adherence", "失效条件执行率"], ["same_day_reentry", "当日再入场比例"], ["entry_attempt_count", "入场尝试次数"],
  ["same_entry_logic_attempt_count", "按同一逻辑入场的次数"], ["third_attempt_without_new_plan", "无新计划时第三次入场的比例"],
  ["add_confirmation_risk_control", "加仓确认与风控"], ["planned_holding_period_mismatch", "持仓期限偏离计划的比例"],
  ["no_action_count", "不行动决策数"], ["no_action_review_completion", "不行动决策复核完成率"],
]);

export function metricLabel(name: string): string {
  return metricNames.get(name) ?? displayCode(name);
}

export function exclusionLabel(code: string): string {
  const known: Record<string, string> = {
    FEES_UNAVAILABLE: "费用未知",
    CYCLE_INCOMPLETE: "交易周期不完整",
    CLASSIFICATION_EXCLUDED: "分类被排除",
    MISSING_PLAN: "无符合条件的事前交易计划",
    MISSING_DECISION: "没有符合条件的成交前决策",
  };
  return known[code] ?? metricLabel(code);
}

function metricCurrency(metric: Dict): string | null {
  const currencies = metric.native_currencies;
  if (!Array.isArray(currencies) || currencies.length !== 1) return null;
  return nativeCurrency(currencies[0]);
}

function metricMoney(value: unknown, metric: Dict): string {
  return formatMoney(value, metricCurrency(metric));
}

function metricPercent(value: unknown): string {
  const parsed = metricNumber(value);
  return parsed == null ? "—" : `${(parsed * 100).toFixed(1)}%`;
}

function metricSampleLabel(metric: Dict, singular: string): string {
  const count = metricNumber(metric.denominator ?? metric.avg_count ?? metric.sample_count);
  return `${count == null ? "—" : metricInteger(count)} 个${singular === "loss" ? "亏损" : "盈利"}周期`;
}

function metricDuration(value: unknown): string {
  const seconds = metricNumber(value);
  if (seconds == null) return "—";
  const days = seconds / 86_400;
  return days >= 1 ? `${days.toFixed(1)}d` : `${(seconds / 3_600).toFixed(1)}h`;
}

function metricBaseStatus(metric: Dict): BehaviorMetricPresentation["status"] {
  const availability = upper(metric.availability, "AVAILABLE");
  if (availability === "NOT_SUPPORTED") return "NOT_SUPPORTED";
  if (availability !== "AVAILABLE") return "UNAVAILABLE";
  return metric.value == null ? "UNAVAILABLE" : "AVAILABLE";
}

function combinedMetricStatus(...metrics: Dict[]): BehaviorMetricPresentation["status"] {
  const statuses = metrics.map(metricBaseStatus);
  if (statuses.includes("NOT_SUPPORTED")) return "NOT_SUPPORTED";
  if (statuses.includes("UNAVAILABLE")) return "UNAVAILABLE";
  return "AVAILABLE";
}

export function ratePresentation(metric: Dict): BehaviorMetricPresentation {
  const numerator = metricNumber(metric.numerator);
  const denominator = metricNumber(metric.denominator);
  const wireValue = metricNumber(metric.value);
  const formula = `${metricInteger(metric.numerator)} ÷ ${metricInteger(metric.denominator)}`;
  const status = metricBaseStatus(metric);
  if (status !== "AVAILABLE" || numerator == null || denominator == null || denominator <= 0 || wireValue == null) {
    return { result: "—", formula, status };
  }
  const calculated = numerator / denominator;
  if (Math.abs(calculated - wireValue) > 1e-9) {
    return { result: "—", formula: `${formula} · 负载值不一致`, status: "INCONSISTENT" };
  }
  return { result: `${(calculated * 100).toFixed(1)}%`, formula: `${formula} = ${(calculated * 100).toFixed(1)}%`, status };
}

export function payoffPresentation(summary: Dict, basis: "amount" | "return"): BehaviorMetricPresentation {
  const isReturn = basis === "return";
  const payoff = asDict(summary[isReturn ? "return_payoff_ratio" : "payoff_ratio"]);
  const avgWin = asDict(summary[isReturn ? "avg_win_return" : "avg_win"]);
  const avgLoss = asDict(summary[isReturn ? "avg_loss_return" : "avg_loss"]);
  const win = metricNumber(avgWin.value);
  const lossValue = metricNumber(avgLoss.value);
  const loss = Math.abs(lossValue ?? 0);
  const wireValue = metricNumber(payoff.value);
  const winCount = metricSampleLabel(avgWin, "win");
  const lossCount = metricSampleLabel(avgLoss, "loss");
  const absoluteLoss = decimalText(avgLoss.value)?.replace(/^-/, "");
  const formula = isReturn
    ? `收益率： ${metricPercent(avgWin.value)} 平均盈利收益率（${winCount}） ÷ ${metricPercent(loss || null)} 平均亏损收益率绝对值（${lossCount}）`
    : `金额： ${metricMoney(avgWin.value, avgWin)} 平均盈利（${winCount}） ÷ ${metricMoney(absoluteLoss, avgLoss)} 平均亏损绝对值（${lossCount}）`;
  const status = combinedMetricStatus(payoff, avgWin, avgLoss);
  if (!isReturn && status === "AVAILABLE") {
    const currency = metricCurrency(avgWin);
    const declared = payoff.native_currencies;
    const conflicting = Array.isArray(declared) && declared.length > 0 && metricCurrency(payoff) !== currency;
    if (!currency || metricCurrency(avgLoss) !== currency || conflicting) {
      return { result: "—", formula, status: "UNAVAILABLE" };
    }
  }
  if (status !== "AVAILABLE" || win == null || loss <= 0 || wireValue == null) {
    return { result: "—", formula, status };
  }
  const calculated = win / loss;
  if (Math.abs(calculated - wireValue) > 1e-9) {
    return { result: "—", formula: `${formula} · 负载值不一致`, status: "INCONSISTENT" };
  }
  return { result: `${calculated.toFixed(2)}x`, formula: `${formula} = ${calculated.toFixed(2)}x`, status };
}

export function countPresentation(metric: Dict): BehaviorMetricPresentation {
  const status = metricBaseStatus(metric);
  return {
    result: metricInteger(metric.numerator),
    formula: `${metricInteger(metric.numerator)} 已计入 ÷ ${metricInteger(metric.denominator)} 已选`,
    status,
  };
}

export function secondaryMetricPresentation(name: string, metric: Dict): BehaviorMetricPresentation {
  const status = metricBaseStatus(metric);
  if (status === "NOT_SUPPORTED" || status === "UNAVAILABLE") return {
    result: "—",
    formula: "无法从当前持久事实中计算得出",
    status,
  };
  if (BEHAVIOR_RATE_METRICS.has(name)) return ratePresentation(metric);
  if (BEHAVIOR_RETURN_METRICS.has(name)) {
    const side = name === "avg_win_return" ? "盈利" : "亏损";
    const average = metricPercent(metric.value);
    return {
      result: status === "AVAILABLE" ? average : "—",
      formula: `${metricPercent(metric.numerator)} 合计 ${side} 收益 ÷ ${metricInteger(metric.denominator)} ${side} 交易周期${average === "—" ? "" : ` = ${average}`}`,
      status,
    };
  }
  if (BEHAVIOR_MONEY_METRICS.has(name)) {
    const result = metricMoney(metric.value, metric);
    return {
      result,
      formula: `${metricMoney(metric.numerator, metric)} 总数 ÷ ${metricInteger(metric.denominator)} 交易周期`,
      status: result === "—" ? "UNAVAILABLE" : status,
    };
  }
  if (BEHAVIOR_DURATION_METRICS.has(name)) return {
    result: status === "AVAILABLE" ? metricDuration(metric.value) : "—",
    formula: name === "median_holding_duration"
      ? `中位数 ${metricInteger(metric.denominator)} 交易周期`
      : `${metricDuration(metric.numerator)} 总数 ÷ ${metricInteger(metric.denominator)} 交易周期`,
    status,
  };
  if (BEHAVIOR_AVERAGE_METRICS.has(name)) {
    const average = metricNumber(metric.value);
    return {
      result: status === "AVAILABLE" && average != null ? average.toFixed(2) : "—",
      formula: `${metricInteger(metric.numerator)} 尝试次数 ÷ ${metricInteger(metric.denominator)} 交易周期${average == null ? "" : ` = ${average.toFixed(2)}`}`,
      status,
    };
  }
  return {
    result: status === "AVAILABLE" ? metricInteger(metric.value) : "—",
    formula: metric.denominator == null
      ? `${metricInteger(metric.numerator)} 条观察记录`
      : `${metricInteger(metric.numerator)} ÷ ${metricInteger(metric.denominator)}`,
    status,
  };
}
