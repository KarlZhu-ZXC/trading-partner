import { displayCode } from "./display-code.ts";

const dimensions = {
  REVISION_DEFINITION_COVERAGE: ["Thesis revision definition", "本版投资判断的完整性"],
  REVISION_EVIDENCE_BALANCE: ["Evidence balance", "证据支持与反驳情况"],
  EVIDENCE_RECENCY: ["Evidence recency", "证据时效"],
  ASSUMPTION_OUTCOME: ["Assumption outcome", "假设验证结果"],
  THESIS_INVALIDATION_OUTCOME: ["Thesis invalidation outcome", "投资判断失效条件检查"],
  PLAN_MONITOR_COVERAGE: ["Trade Plan monitor coverage", "交易计划监控覆盖情况"],
  PLAN_BEFORE_ACTION_INTENT: ["Plan before action intent", "交易计划是否早于操作意向"],
  TRADE_RETRO_DISCIPLINE: ["Trade Retro discipline", "交易纪律复盘"],
  CATALYST_OUTCOME_CALIBRATION: ["Catalyst Agenda outcome calibration", "催化事件结果校准"],
};

const labels = new Map<string, string>([
  ...Object.entries(dimensions).flatMap(([key, [title, label]]) => [[key, label], [title, label]] as [string, string][]),
  ["MIXED", "证据方向不一"], ["DEFINED", "已明确"], ["COVERED", "已覆盖"],
  ["CURRENT_STATE_ONLY", "仅有当前状态"], ["NEVER_CHECKED", "尚未检查"], ["CLOSURE_ONLY", "仅记录了处理结果"],
  ["COHORT_CUTOFF", "统计截止时间"], ["REVISION_NO", "修订版本号"], ["REVISION_DEFINITION_MISSING", "判断陈述或理由缺失"],
  ["ASSESSMENT_COUNT", "评估数"], ["ASSESSMENT_DISTINCT_EVIDENCE_COUNT", "已评估证据数（去重）"],
  ["ASSUMPTION_COUNT", "假设数"], ["INVALIDATION_COUNT", "失效条件数"], ["INVALIDATION_NEVER_CHECKED", "失效条件尚未检查"],
  ["SUPPORTS_COUNT", "支持数"], ["CONTRADICTS_COUNT", "反驳数"], ["NEUTRAL_COUNT", "中性数"], ["UNCERTAIN_COUNT", "方向不明数"],
  ["UNCERTAIN_STANCE", "证据立场不明确"], ["NO_EXACT_REVISION_EVIDENCE", "本版无已评估证据"],
  ["NO_EXACT_REVISION_ASSESSMENTS", "本版暂无证据评估"], ["OBSERVED_AGE_REPORTED", "已列出证据时长"],
  ["EVIDENCE_RECENCY_TRUNCATED", "仅展示部分证据的时效"], ["EVIDENCE_REFS_TRUNCATED", "仅展示部分证据引用"],
  ["IMPACT_COVERAGE", "影响关联覆盖情况"], ["IMPACT_SOURCE_COUNT", "影响来源数"], ["IMPACT_LINK_COUNT", "影响关联数"],
  ["IMPACT_SUPPORTS_LINK_COUNT", "支持判断的关联数"], ["IMPACT_CONTRADICTS_LINK_COUNT", "反驳判断的关联数"],
  ["IMPACT_UNCERTAIN_LINK_COUNT", "影响方向不明的关联数"], ["IMPACT_OVERLAP_WITH_ASSESSMENTS", "与已评估证据重叠的数量"],
  ["IMPACT_MISSING_SOURCES", "缺失的影响来源数"], ["IMPACT_COHORT_INCOMPLETE", "影响关联样本不完整"],
  ["IMPACT_REFS_TRUNCATED", "仅展示部分影响关联引用"], ["IMPACT_SOURCE_UNAVAILABLE", "影响来源不可用"],
  ["NO_ASSUMPTION_EVIDENCE_LINK", "假设尚未关联证据"], ["ASSUMPTION_EVIDENCE_LINK_UNAVAILABLE", "无法核实假设与证据的关联"],
  ["HISTORICAL_INVALIDATION_OUTCOME_UNAVAILABLE", "无历史失效检查结果"], ["NO_TRADE_PLAN", "暂无交易计划"],
  ["NO_MONITORABLE_CONDITIONS", "没有可监控的条件"], ["MANUAL_OR_UNOBSERVED_CONDITIONS", "部分条件需手动检查或暂无观测"],
  ["MANUAL_CONDITION_COUNT", "人工检查条件数"], ["MONITORABLE_CONDITION_COUNT", "可监控条件数"],
  ["MATCHED_CONDITION_COUNT", "已匹配条件数"], ["OBSERVED_CONDITION_COUNT", "已有观测的条件数"],
  ["UNAVAILABLE_CONDITION_COUNT", "不可用条件数"], ["NO_ACTION_INTENT", "未记录操作意向"],
  ["ACTION_INTENT_COUNT", "操作意向数"], ["INTENT_AFTER_PLAN", "先有计划，后有操作意向"],
  ["INTENT_ORDER_UNCLEAR", "无法确定计划与操作意向的先后顺序"], ["ACTION_INTENT_NOT_PRECEDED_BY_ACTIVE_PLAN", "提出操作意向前未找到生效的计划"],
  ["MATCHING_RETRO_RUN_COUNT", "匹配的复盘次数"], ["INCOMPLETE_RETRO", "复盘不完整"], ["TRADE_RETRO_INCOMPLETE", "交易复盘不完整"],
  ["PLAN_TAGGED_FINDINGS_REUSED", "已引用关联计划的复盘结论"], ["EXECUTION_RECORD_NOT_EVALUATED", "未评估执行记录"],
  ["NO_PLAN_TAGGED_FINDINGS", "没有关联该计划的复盘结论"], ["NO_PLAN_TAGGED_RETRO_FINDING", "没有关联该计划的复盘结论"],
  ["NO_RELEVANT_AGENDA", "无相关日历事项"], ["NO_OCCURRED_OUTCOME", "暂无已发生的事件结果"],
  ["NO_CALIBRATABLE_OUTCOME", "暂无可校准的结果"], ["CLOSURE_ONLY_COUNT", "仅记录处理结果的事项数"],
  ["AGENDA_IDENTITY_COUNT", "日历事项数"], ["AGENDA_SELECTED_IDENTITY_COUNT", "纳入统计的日历事项数"],
  ["AGENDA_TRUNCATED_COUNT", "未纳入的日历事项数"], ["AGENDA_IDENTITIES_TRUNCATED", "仅统计部分日历事项"],
  ["AGENDA_OUTCOMES_OVERDUE", "存在逾期未记录结果的事项"], ["AGENDA_OUTCOME_CLOSURE_ONLY", "仅记录了日历事项处理结果"],
  ["AGENDA_SOURCE_REFS_TRUNCATED", "仅展示部分日历来源"], ["CALIBRATABLE_OUTCOME_COUNT", "可校准的结果数"],
  ["NO_CALIBRATABLE_OUTCOME_COUNT", "无法校准的结果数"], ["EXPECTED_QUESTION_BEFORE_OUTCOME_COUNT", "事先提出问题的事项数"],
  ["CANCELLED_COUNT", "已取消数"], ["OCCURRED_COUNT", "已发生数"], ["OVERDUE_COUNT", "逾期数"], ["UPCOMING_COUNT", "即将发生数"],
  ["OUTCOME_IN_WINDOW_COUNT", "预期时间范围内的结果数"], ["OUTCOME_OUTSIDE_WINDOW_COUNT", "预期时间范围外的结果数"],
  ["OUTCOME_TIME_UNAVAILABLE_COUNT", "时间未知的结果数"], ["JUDGMENT_SCORECARD_NOT_EVALUATED", "评分卡尚未评估"],
  ["JUDGMENT_SCORECARD_PARTIAL", "评分卡仅完成部分评估"],
]);

export function scorecardLabel(key: string): string {
  const fact = /^EVIDENCE_(\d+)_(OBSERVED_AT|ASSESSED_AT|AGE_SECONDS)$/.exec(key);
  if (fact) {
    const label = fact[2] === "OBSERVED_AT" ? "观测时间" : fact[2] === "ASSESSED_AT" ? "评估时间" : "距观测时长（秒）";
    return `证据 ${fact[1]} · ${label}`;
  }
  return labels.get(key) ?? displayCode(key);
}

// Match whole service templates only. Older snapshots may contain different qualifications.
const summaries = new Map<string, string>([
  ["The exact Thesis revision has a statement and rationale.", "本版投资判断包含判断陈述和理由。"],
  ["The exact Thesis revision is missing a bounded statement or rationale.", "本版投资判断缺少明确的陈述或理由。"],
  ["No evidence assessments are linked to this exact Thesis revision.", "本版投资判断尚未关联证据评估。"],
  ["No assessed Evidence is available for this revision age calculation; reviewed Impact sources are a separate cohort.", "本版没有可用于计算时效的已评估证据。已复核的影响来源单独统计。"],
  ["Observed and assessed timestamps are reported without a subjective freshness threshold.", "仅列出观测与评估时间，未设定证据过期时限。"],
  ["Assumptions are present, but S0 has no assumption-to-evidence outcome link.", "已有假设，但 S0 版本未将假设与证据结果关联。"],
  ["At least one current invalidation condition is triggered.", "当前至少有一项失效条件已触发。"],
  ["Only current invalidation state is available; historical outcome is not inferred.", "仅有失效条件的当前状态，无法据此推断历史结果。"],
  ["No invalidation condition has a recorded check.", "所有失效条件均暂无检查记录。"],
  ["No current Trade Plan is available for this Research Subject.", "该研究标的当前没有可用的交易计划。"],
  ["Exact Trade Plan conditions are compared with exact bound Monitor versions and latest observations.", "逐项核对交易计划中的条件、绑定的监控版本及其最新观测。"],
  ["No Trade Plan exists for a before-intent ordering check.", "没有交易计划，无法核对计划与操作意向的先后顺序。"],
  ["No action intent is recorded; this dimension does not infer an execution.", "未记录操作意向，无法据此判断是否已执行交易。"],
  ["Action intents are checked against the exact Trade Plan creation time; fills are not inferred.", "按对应交易计划的创建时间核对操作意向，不据此推断成交情况。"],
  ["No Trade Plan exists for a plan-tagged retro finding check.", "没有交易计划，无法检查关联的复盘结论。"],
  ["No immutable Trade Retro finding is tagged to this Trade Plan; this is not a pass.", "没有已存档的复盘结论与该交易计划关联，不能判定为通过。"],
  ["Only immutable, plan-tagged Trade Retro findings are reused; no new execution judgment is inferred.", "仅引用已存档且关联该计划的复盘结论，未对执行情况作出新判断。"],
  ["No visible Agenda identity is scoped to this Research Subject.", "截至统计时点，未找到与该研究标的关联的日历事项。"],
]);
for (const code of ["supports", "contradicts", "neutral", "mixed", "uncertain", "no_calibratable_outcome", "closure_only"]) {
  const result = scorecardLabel(code.toUpperCase());
  summaries.set(`Visible OCCURRED Agenda outcomes are ${code} only where exact-revision machine facts exist.`, `已发生的日历事项中，仅根据与本版准确匹配的结构化事实评估，结果为「${result}」。`);
  summaries.set(`Latest assessments for this revision are ${code}.`, `本版最新证据评估结果为「${result}」。`);
}

export function scorecardSummary(summary: string): string {
  const suffix = " Assessment stance and reviewed Impact links are separate cohorts at the run cutoff; counts must not be added or treated as a quality score.";
  if (summary.endsWith(suffix)) {
    const base = summaries.get(summary.slice(0, -suffix.length));
    if (base) return base + "截至评估时点，证据立场和已复核的影响关联分别统计，数量不能相加或用作质量评分。";
  }
  return summaries.get(summary) ?? summary;
}
