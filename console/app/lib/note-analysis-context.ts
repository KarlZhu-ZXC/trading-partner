import { displayCode } from "./display-code.ts";
export type AnalysisSource = {
  id: string; label: string; attribution: string; revision: string;
  blockIndex?: number; textOffset?: number; journalId?: string;
};
export type AnalysisAssumption = {
  id: string; assumption: string; support: string; opposition: string; recheck: string;
  source?: AnalysisSource;
};
export type PositionResponsibilities = { longTerm: string; tactical: string };
export function responsibilitiesSummary(value: PositionResponsibilities, revision: string): string {
  if (!value.longTerm.trim() && !value.tactical.trim()) return "";
  return `G 仓位职责说明（个人文字约定）\n笔记版本：${revision}\n长期仓位：${value.longTerm.trim() || "未填写"}\n战术仓位：${value.tactical.trim() || "未填写"}\n未建立分仓账本，不代表实际持仓已按职责分配；不创建计划、提醒或退出指令。`;
}
export type AnalysisTechnicalFrame = {
  interval: string; bar_as_of?: string; bar_count?: number;
  trend_state?: string; momentum_state?: string; volatility_state?: string; volume_state?: string;
  metrics?: Array<{ name: string; value: string | number | null; unit: string; basis: string }>;
  levels?: Array<{ kind: string; price: string | number; basis: string }>;
};
export type AnalysisTechnicalResult = {
  ok?: boolean; as_of?: string; fetched_at?: string; freshness?: string;
  sources?: Array<{ name: string; role?: string; retrieved_at?: string; data_delay_seconds?: number | null }>;
  warnings?: Array<{ code: string; message?: string }>;
  data?: { instrument_id: string; as_of?: string; bar_as_of?: string; price_basis?: string;
    algorithm_version?: string; indicator_backend?: string; structure_method?: string;
    timeframes: AnalysisTechnicalFrame[] };
};
export const analysisValue = (value: unknown): string => value == null || value === "" ? "未知 / 不可用" : String(value);
export function analysisSourceLabel(source: AnalysisSource): string {
  return `${source.label} · 作者归属 ${source.attribution} · 笔记版本 ${source.revision}${source.blockIndex == null ? "" : ` · 段落 ${source.blockIndex}`}${source.textOffset == null ? "" : ` · 文本偏移 ${source.textOffset}`}${source.journalId ? ` · 日志 ${source.journalId}` : ""}`;
}
export function assumptionsSummary(rows: AnalysisAssumption[]): string {
  if (!rows.length) return "我的判断依据：未填写 / 已跳过。";
  return "我的判断依据（本次个人解释，非正式判断）：\n" + rows.map((row, index) =>
    `${index + 1}. ${row.assumption.trim() || "关键假设待填写"}\n支持解释：${row.support.trim() || "未填写"}\n来源：${row.source ? analysisSourceLabel(row.source) : "未关联来源"}\n反方材料或缺口：${row.opposition.trim() || "未填写；不代表不存在反证"}\n再检查条件：${row.recheck.trim() || "未填写"}`
  ).join("\n\n");
}
export function matchingAnalysisResult(result: AnalysisTechnicalResult | undefined, instrument: string): result is AnalysisTechnicalResult & { data: NonNullable<AnalysisTechnicalResult["data"]> } {
  return result?.ok === true && result.data?.instrument_id === instrument && Array.isArray(result.data.timeframes);
}
export function technicalFrameSummary(frame: AnalysisTechnicalFrame): string {
  const levels = frame.levels?.map((level) => `${displayCode(level.kind)}： ${analysisValue(level.price)} (${displayCode(level.basis, "未知 / 不可用")})`).join("；") || "支撑 / 阻力不可用";
  return `${frame.interval === "1d" ? "日线" : "周线"}：趋势 ${displayCode(frame.trend_state, "未知 / 不可用")}；动量 ${displayCode(frame.momentum_state, "未知 / 不可用")}；波动 ${displayCode(frame.volatility_state, "未知 / 不可用")}；量能 ${displayCode(frame.volume_state, "未知 / 不可用")}\nK 线截至 ${analysisValue(frame.bar_as_of)}；样本 ${analysisValue(frame.bar_count)}；${levels}`;
}
export function technicalSummary(result: AnalysisTechnicalResult | null, status: string): string {
  if (!result?.data) return `当前技术位置：${status}`;
  const data = result.data;
  const sources = result.sources?.map((source) => `${displayCode(source.name)} (${displayCode(source.role, "未知 / 不可用")})，读取 ${analysisValue(source.retrieved_at)}，延迟秒 ${analysisValue(source.data_delay_seconds)}`).join("；") || "未知";
  return `当前技术位置：${data.instrument_id}\n` + ["1d", "1w"].map((interval) => {
    const frame = data.timeframes.find((value) => value.interval === interval);
    return frame ? technicalFrameSummary(frame) : `${interval === "1d" ? "日线" : "周线"}：资料不可用`;
  }).join("\n") + `\n价格口径：${displayCode(data.price_basis, "未知 / 不可用")}\n来源：${sources}\n快照时间：${analysisValue(data.as_of ?? result.as_of)}；读取时间 ${analysisValue(result.fetched_at)}；数据时效 ${displayCode(result.freshness, "未知 / 不可用")}\n算法：${analysisValue(data.algorithm_version)}；指标后端 ${analysisValue(data.indicator_backend)}；结构方法 ${analysisValue(data.structure_method)}\n周线首尾可能不完整，未确认已完成交易周；确定性算法未经投资效果验证。技术价不会用于仓位测算。` + (result.warnings?.length ? "\n资料局限：" + result.warnings.map((warning) => `${warning.code}：${warning.message || "资料局限，详见完整图表"}`).join("；") : "");
}
