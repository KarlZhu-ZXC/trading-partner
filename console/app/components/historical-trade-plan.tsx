import { displayCode, planPhaseLabel } from "../lib/display-code";
import { DescriptionList, Disclosure, Empty, ErrorNote } from "./ui";
import { historicalTradePlan, type HistoricalPlan } from "../lib/historical-trade-plan";

export function HistoricalTradePlan({ replay, subjectId, decisionId }: { replay: unknown; subjectId: string; decisionId: string }) {
  const result = historicalTradePlan(replay, { subjectId, decisionId });
  return <section aria-label="历史交易计划"><h3>历史交易计划</h3>
    {result.status === "NOT_APPLICABLE" ? <Empty>此决策未绑定任何交易计划版本。</Empty> : result.status === "UNAVAILABLE" ? <ErrorNote>
      {result.reason === "LEGACY" ? "本次回放不包含历史交易计划的覆盖内容。" : result.reason === "MISSING" ? "与该决策关联的精确交易计划版本不可用。" : "历史交易计划无法与当前决策、研究标的及截止日期进行核对。"}
      {" "}该决策仍可访问，当前无替代交易计划。
    </ErrorNote> : <SavedTradePlan plan={result.plan} />}
  </section>;
}

export function SavedTradePlan({ plan }: { plan: HistoricalPlan }) {
  return <>
    <p>状态、有效日期和条件描述了本版本保存的意图。</p>
    <DescriptionList columns={2} items={[
      { label: "原计划", value: `${plan.plan_id} · v${plan.version}` },
      { label: "已保存状态", value: displayCode(plan.status) },
      { label: "研究标的", value: plan.subject_id }, { label: "原始投资判断", value: plan.thesis_id },
      { label: "标的", value: plan.instrument_id }, { label: "币种", value: plan.currency },
      { label: "目标持仓量", value: `${plan.target_position_percent}%` },
      { label: "最大持仓量", value: `${plan.max_position_percent}%` },
      { label: "风险预算", value: `${plan.risk_budget_percent}%` },
      { label: "止损价", value: plan.stop_price === null ? "未记录" : `${plan.stop_price} ${plan.currency}` },
      { label: "保存的参考价格", value: `${plan.reference_price} ${plan.currency}` },
      { label: "参考价格为", value: plan.reference_price_at },
      { label: "已保存有效起始时间", value: plan.valid_from }, { label: "已保存，有效至", value: plan.valid_until ?? "未记录结束日期" },
      { label: "确认人", value: displayCode(plan.confirmed_by) }, { label: "版本创建时间", value: plan.created_at },
    ]} />
    <p>参考价格是所示时刻保存的交易计划输入值。此记录不建立服务商、调整依据、当前报价、股数或现金金额。</p>
    <Disclosure title="原始计划笔记"><p>{plan.notes}</p></Disclosure>
    <section aria-label="历史交易计划条件"><h4>已保存的条件</h4>
      {plan.conditions.length === 0 ? <Empty>本版本中未记录任何条件。</Empty> : plan.conditions.map(condition => <Disclosure key={condition.condition_code} title={condition.description} description={`${planPhaseLabel(condition.phase)} · ${displayCode(condition.mode)} · ${displayCode(condition.severity)}`}>
        <DescriptionList columns={2} items={[
          { label: "条件", value: displayCode(condition.condition_code) },
          ...(condition.mode === "MANUAL" ? [{ label: "评估", value: "需人工复核，无法推断历史结果。" }] : [
            { label: "事实类型", value: displayCode(condition.fact_type) }, { label: "指标", value: displayCode(condition.metric_key) },
            { label: "对比", value: displayCode(condition.comparator) }, { label: "阈值", value: condition.threshold ?? "不适用" },
            { label: "单位", value: condition.unit?.trim() ? condition.unit : "未记录" }, { label: "标的", value: condition.instrument_id ?? "未记录" },
            { label: "数据最长有效期", value: `${condition.max_fact_age_seconds} 秒` },
            { label: "事件之后", value: condition.event_after ?? "未记录" },
          ]),
        ]} />
      </Disclosure>)}
    </section>
  </>;
}
