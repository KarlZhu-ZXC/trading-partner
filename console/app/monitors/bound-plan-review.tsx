"use client";

import { displayCode, planPhaseLabel } from "../lib/display-code";
import { useState } from "react";
import { useApi, listOf } from "../lib/api";
import { asRecord, textStringified as display } from "../lib/coerce";
import { boundPlanReviewPath, matchesBoundPlanReview, type MonitorPlanBinding } from "../lib/monitor-bound-plan";
import { Badge, Button, Card, DescriptionList, Disclosure, ErrorNote, LinkButton, formatDate } from "../components/ui";

type Dict = Record<string, unknown>;

export function BoundPlanReview({ binding }: { binding: MonitorPlanBinding }) {
  const [opened, setOpened] = useState(false);
  const query = useApi<{ data: Dict }>(boundPlanReviewPath(binding), { enabled: opened });
  const received = query.data?.data;
  const matched = matchesBoundPlanReview(received, binding);
  const data = matched ? received : null;
  const plan = asRecord(data?.plan), current = asRecord(data?.current_plan);
  const failed = query.error || (!query.loading && query.refreshedAt !== null && !matched);

  return <section aria-label="计划复核">
    <p>计划范围： {binding.planId} · v{binding.planVersion} · 研究标的 {binding.subjectId}.</p>
    <Button onClick={() => { if (opened) query.refresh(); else setOpened(true); }} disabled={opened && query.loading}>
      {opened && query.loading ? "正在阅读计划…" : opened ? "重新加载计划" : "复核计划"}
    </Button>
    {opened && <>
      <Button onClick={() => setOpened(false)}>关闭计划复核</Button>
      {failed ? <ErrorNote role="alert">无法读取绑定的计划版本，或该版本与当前监控不匹配。可重新加载，原有绑定会保留。</ErrorNote> : query.loading ? <p role="status">正在读取已保存的计划版本…</p> : data ? <Card kicker="已保存意图" title={`绑定计划 · v${binding.planVersion}`}>
        <p>阅读用于监控 {binding.monitorId} · v{binding.monitorVersion} 在 {formatDate(data.as_of)}.</p>
        {data.is_current === true ? <p>这是当前的计划版本。</p> : data.current_plan === null ? <ErrorNote>当前无可用交易计划。以下显示已保存的版本。</ErrorNote> : <ErrorNote>当前计划为 {display(current.plan_id)} · v{display(current.version)}. 该监控仍使用以下所示的绑定版本。</ErrorNote>}
        <DescriptionList columns={2} items={[
          { label: "执行标的", value: display(plan.instrument_id) },
          { label: "监控观察标的", value: binding.instrumentId ?? "不可用" },
          { label: "已保存状态", value: <Badge value={display(plan.status)} /> },
          { label: "投资判断身份", value: display(plan.thesis_id) },
          { label: "目标/最大持仓", value: `${display(plan.target_position_percent)}% / ${display(plan.max_position_percent)}%` },
          { label: "风险预算", value: `${display(plan.risk_budget_percent)}%` },
          { label: "参考价格", value: `${display(plan.reference_price)} ${display(plan.currency)}`, detail: formatDate(plan.reference_price_at) },
          { label: "止损价", value: plan.stop_price == null ? "未指定" : `${display(plan.stop_price)} ${display(plan.currency)}` },
          { label: "有效日期", value: formatDate(plan.valid_from) },
          { label: "有效截止时间", value: plan.valid_until == null ? "无结束时间指定" : formatDate(plan.valid_until) },
          { label: "确认时间", value: formatDate(plan.created_at) },
          { label: "确认人", value: displayCode(plan.confirmed_by) },
        ]} />
        <h4>计划备注</h4><p>{display(plan.notes)}</p>
        <h4>已保存的条件</h4>
        {listOf<Dict>(plan, "conditions").length === 0 ? <p>无已保存条件。</p> : listOf<Dict>(plan, "conditions").map(condition => <Disclosure key={display(condition.condition_code)} title={`${displayCode(condition.condition_code)} · ${planPhaseLabel(condition.phase)} · ${displayCode(condition.mode)}`}>
          <p>{display(condition.description)}</p>
          <DescriptionList columns={2} items={[
            { label: "严重程度", value: displayCode(condition.severity) },
            { label: "数据对应标的", value: condition.instrument_id == null ? "未指定" : display(condition.instrument_id) },
            { label: "事实/指标", value: `${displayCode(condition.fact_type)} / ${displayCode(condition.metric_key)}` },
            { label: "对比", value: `${displayCode(condition.comparator)} ${display(condition.threshold)} ${display(condition.unit, "")}` },
            { label: "数据最长有效期（秒）", value: display(condition.max_fact_age_seconds) },
            { label: "事件之后", value: formatDate(condition.event_after) },
          ]} />
        </Disclosure>)}
        <p>阅读此版本不会更改监控规则或打开计划编辑器。</p>
        <LinkButton href={`/research?subject_id=${encodeURIComponent(binding.subjectId)}&section=trade-plan`}>复核当前研究</LinkButton>
      </Card> : null}
    </>}
  </section>;
}
