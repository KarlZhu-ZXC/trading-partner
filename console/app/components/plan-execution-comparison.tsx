"use client";

import { displayCode, planPhaseLabel } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { historicalTime, type HistoricalPlanResult } from "../lib/historical-trade-plan";
import { processAnchorKey, type ProcessActivity, type ProcessDecision } from "../lib/investment-process";
import { comparePlanExecution } from "../lib/plan-execution-comparison";
import { CitedReviewActions } from "./original-period-review";
import { useAccountLabel } from "./account-aliases";
import { Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, Paginator, formatDate } from "./ui";

type Revision = { plan_id: string; subject_id: string; version: number; status: string; instrument_id: string; confirmed_by: string; created_at: string; notes: string; proposed_by?: string | null; proposal_reason?: string | null };
type VersionPage = { versions: Revision[]; has_more: boolean };

function PlanChanges({ decision }: { decision: ProcessDecision }) {
  const readTime = useRef<string | null>(null);
  const [after, setAfter] = useState<number | null>(null);
  const [page, setPage] = useState<VersionPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const bound = decision.trade_plan_version!;
  useEffect(() => {
    setPage(null); setFailed(false);
    if (after === null) return;
    const controller = new AbortController();
    const anchor = { kind: "decision", subject_id: decision.subject_id, decision_id: decision.decision_id };
    const asOf = readTime.current;
    const scope = { anchor, plan_id: decision.trade_plan_id, bound_version: bound, after_version: after,
      ...(asOf === null ? {} : { as_of: asOf }) };
    void authenticatedFetch("/api/investment-process/plan-history/read", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope) }).then(async response => {
      if (!response.ok) throw new Error();
      const result = (await response.json()).data, selected = result?.scope;
      const cutoff = historicalTime(result?.cutoff), readAt = historicalTime(result?.as_of);
      if (!selected || processAnchorKey(selected.anchor) !== processAnchorKey(anchor) || selected.plan_id !== scope.plan_id
        || selected.bound_version !== bound || selected.after_version !== after || cutoff === null || cutoff !== historicalTime(decision.decided_at)
        || readAt === null || readAt < cutoff || (asOf !== null && readAt !== historicalTime(asOf))
        || !Array.isArray(result.versions) || result.versions.length > 10
        || typeof result.has_more !== "boolean" || (result.has_more && result.versions.length !== 10)
        || !result.versions.every((row: Revision, i: number) => {
          const recorded = historicalTime(row?.created_at);
          return row?.subject_id === anchor.subject_id && row.plan_id === scope.plan_id && row.version === after + i + 1
            && recorded !== null && recorded <= readAt && typeof row.notes === "string" && typeof row.instrument_id === "string"
            && ["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"].includes(row.status) && ["user", "external_agent"].includes(row.confirmed_by)
            && (row.proposal_reason == null || (typeof row.proposal_reason === "string" && typeof row.proposed_by === "string"));
        })) throw new Error();
      if (!controller.signal.aborted) {
        readTime.current = result.as_of;
        setPage(result);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [after, bound, decision, retry]);
  if (after === null) return <Button onClick={() => setAfter(bound)}>稍后阅读计划版本</Button>;
  return <section aria-label="后续计划版本"><h4>后续计划版本</h4>
    {failed && <><ErrorNote>版本历史无法验证。原始计划对比仍可用。</ErrorNote><Button onClick={() => setRetry(value => value + 1)}>重试版本历史</Button></>}
    {!failed && !page && <p role="status">正在读取该计划的版本历史…</p>}
    {page?.versions.length === 0 && <Empty>此计划无后续版本被记录。</Empty>}
    {page?.versions.map(row => <article key={row.version}><strong>v{row.version} · {displayCode(row.status)}</strong>
      <p>{formatDate(row.created_at)} · {historicalTime(row.created_at)! > historicalTime(decision.decided_at)! ? "决策之后的记录" : "已在决策时间记录"} · {displayCode(row.confirmed_by)} · {row.instrument_id}</p>
      <p>{row.proposal_reason && row.proposal_reason !== "Trade Plan version proposed from the local Research workspace"
        ? `建议原因 (${row.proposed_by}) · ${row.proposal_reason}` : "未记录具体变更原因。"}</p>
      <CitedReviewActions rationale={row.proposal_reason} cutoff={row.created_at} />
      <p>已保存版本备注 · {row.notes}</p></article>)}
    {page && (after > bound || page.has_more) && <Paginator offset={after - bound} step={10} hasMore={page.has_more} onOffsetChange={offset => { setPage(null); setAfter(bound + offset); }} />}
    <Button onClick={() => { readTime.current = null; setAfter(null); }}>关闭版本历史</Button>
  </section>;
}

export function PlanExecutionComparison({ decision, original, activities, complete }: {
  decision: ProcessDecision; original: HistoricalPlanResult; activities: ProcessActivity[]; complete: boolean;
}) {
  const label = useAccountLabel();
  const [offset, setOffset] = useState(0);
  const [excludedOffset, setExcludedOffset] = useState(0);
  const comparison = comparePlanExecution(decision, original, activities, complete);
  const plan = original.status === "COMPLETE" ? original.plan : null;
  const start = Math.min(offset, Math.floor(Math.max(0, comparison.rows.length - 1) / 6) * 6);
  const excludedStart = Math.min(excludedOffset, Math.floor(Math.max(0, comparison.excluded - 1) / 6) * 6);
  return <Disclosure title="计划与实际执行情况" variant="compact">
    <section aria-label="执行对比">
      <p>{comparison.complete ? "已核对本次读取的所有关联。" : "部分关联记录缺失或无法核查。"} {comparison.rows.length} 笔可比成交 · {comparison.excluded} 排除在此比较之外。</p>
      <h4>原始意图</h4>
      <DescriptionList columns={2} items={[
        { label: "决策方向", value: displayCode(decision.decision_type) },
        { label: "绑定计划", value: plan ? `${plan.plan_id} · v${plan.version}` : original.status === "NOT_APPLICABLE" ? "无计划绑定" : "不可用" },
        { label: "原计划参考", value: plan ? `${plan.reference_price} ${plan.currency} · ${plan.reference_price_at}` : "不可用" },
        { label: "原始计划生效日期", value: plan?.valid_from ?? "不可用" },
        { label: "原始计划有效期限", value: plan ? plan.valid_until ?? "未记录结束日期" : "不可用" },
        { label: "计划持仓", value: plan ? `${plan.target_position_percent}% 目标 · ${plan.max_position_percent}% 上限` : "不可用" },
        { label: "持仓对比", value: plan ? "未知 · 交易成交时未核实持仓基数。" : "不适用" },
        { label: "持有周期", value: "未知 · 一个交易计划的有效期窗口并未提供实际的持仓周期。" },
      ]} />
      {plan && <><Disclosure title="入场、增仓与平仓条件" variant="compact">
        {plan.conditions.map(condition => <p key={condition.condition_code}>{planPhaseLabel(condition.phase)} · {condition.description} · 仅凭已关联的成交无法判断条件是否满足。</p>)}
        {plan.conditions.length === 0 && <Empty>本版本无任何条件。</Empty>}
        </Disclosure><PlanChanges key={decision.decision_id} decision={decision} /></>}
      <h4>账户成交数量</h4>
      {comparison.groups.length === 0 && <Empty>此读取中无对应单位。</Empty>}
      {comparison.groups.map(group => <p key={JSON.stringify([group.provider, group.account, group.instrument, group.currency, group.side])}>
        {label({ provider: group.provider, account_ref: group.account })} · {displayCode(group.provider)} · {group.instrument} · {group.currency} · {displayCode(group.side)} · {group.units ?? "未知"} 单位 · {group.fills} 笔成交
        {group.missing > 0 && ` · 数量不可用 ${group.missing}`}
      </p>)}
      <h4>成交对比</h4>
      {plan && <p>正值表示成交价相对计划参考价更不利。手续费和市场滑点另行核对。</p>}
      {comparison.rows.slice(start, start + 6).map(({ activity, direction, window, price }) => {
        const fill = activity.transaction!;
        return <article key={processAnchorKey(activity.identity)}><strong>{label(activity.identity)} · {activity.identity.provider_transaction_id}</strong>
          <p>{typeof fill.occurred_at === "string" && historicalTime(fill.occurred_at) !== null
            ? <time dateTime={fill.occurred_at}>{fill.occurred_at}</time> : "成交时间不可用"} · {displayCode(fill.side, "方向未知")} {String(fill.quantity ?? "数量未知")} @ {String(fill.price ?? "价格未知")} {String(fill.currency)} · 手续费 {String(fill.fees ?? "未知")}</p>
          <p>方向 · <Badge value={direction.status} /> {direction.reason}</p>
          <p>原交易计划时间窗 · <Badge value={window.status} /> {window.reason}</p>
          {plan && <p>与计划参考价的差额 · {"reason" in price ? `未知 · ${price.reason}`
            : `${price.amount} ${String(fill.currency)}/单位 · ${price.basisPoints} 基点`}</p>}
          <p>执行笔记 · {typeof activity.annotation?.note === "string" ? activity.annotation.note : "未记录任何说明。"}</p>
        </article>;
      })}
      {comparison.rows.length > 6 && <Paginator offset={start} step={6} hasMore={start + 6 < comparison.rows.length} onOffsetChange={setOffset} />}
      {comparison.excluded > 0 && <Disclosure title="已排除的活动" variant="compact">
        <ul>{comparison.exclusions.slice(excludedStart, excludedStart + 6).map(({ identity, reason }, index) =>
          <li key={excludedStart + index}>{identity
            ? `${label(identity)} · ${displayCode(identity.provider)} · ${identity.provider_transaction_id}`
            : "未核实活动"} · {reason}</li>)}</ul>
        {comparison.excluded > 6 && <Paginator offset={excludedStart} step={6}
          hasMore={excludedStart + 6 < comparison.excluded} onOffsetChange={setExcludedOffset} />}
      </Disclosure>}
    </section>
  </Disclosure>;
}
