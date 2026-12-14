"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState } from "react";
import { useApi, postApi, listOf } from "../lib/api";
import { asRecord, textStrict as text } from "../lib/coerce";
import { Badge, Button, Disclosure, ErrorNote, LinkButton, Table, displayJson, formatDate } from "../components/ui";

type Dict = Record<string, unknown>;

export function PlanWorkflow({ subjectId, plan, onEdit, active }: {
  subjectId: string; plan: Dict; onEdit: () => void; active: boolean;
}) {
  const planId = text(plan.plan_id);
  const version = Number(plan.version);
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  const query = useApi<{ data: Dict }>(
    `/api/research/${encodeURIComponent(subjectId)}/plans/${encodeURIComponent(planId)}/workflow?version=${version}`,
    { enabled: active || visited },
  );
  const [choice, setChoice] = useState("");
  const [checking, setChecking] = useState(false);
  const [risk, setRisk] = useState<Dict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workflow = query.data?.data;
  const coverage = asRecord(workflow?.coverage);
  const thesis = asRecord(workflow?.thesis);
  const journal = `/decision-workbench?subject_id=${encodeURIComponent(subjectId)}`;
  async function checkReadiness() {
    setChecking(true); setError(null); setRisk(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "portfolio_risk_get", arguments: { request: { operation: "check", trade_plan_id: planId, refresh_accounts: false } }, preserve_full_result: true });
      const envelope = asRecord(response.result ?? response);
      const data = asRecord(envelope.data);
      const sizing = asRecord(data.position_sizing);
      if (envelope.ok === false) throw new Error("准备状态不可用。请复核交易计划及持久账户快照。");
      if (sizing.plan_id !== planId || Number(sizing.plan_version) !== version) throw new Error("交易计划版本已更改。重新加载研究后再检查准备状态。");
      setRisk(data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "准备不可用"); }
    finally { setChecking(false); }
  }
  return <section aria-label="交易计划依赖复核">
    <h3>依赖关系复核 · 计划 v{version}</h3>
    <p>确认的交易计划与监控变更属于不同类别。现有规则在其未被明确编辑或暂停前保持完全生效。</p>
    {query.loading ? <p>正在读取依赖项…</p> : query.error ? <><ErrorNote>依赖项不可用，确认的交易计划仍已保存。</ErrorNote><Button onClick={query.refresh}>重新加载依赖项</Button></> : workflow ? <>
      <p>读取时间 {formatDate(workflow.as_of)}。上一版计划： {workflow.previous_version == null ? "不可用/初始版本" : `v${workflow.previous_version}`}.</p>
      {workflow.previous_version_available === false && <ErrorNote>前一版本交易计划不可用，差异不完整。</ErrorNote>}
      <p>制定交易计划时的判断版本： {text(thesis.revision_at_plan_creation) || "不可用"}，当前： {text(thesis.current_revision_id) || "不可用"}. {thesis.review_needed === true ? "将交易计划与最新投资判断进行核对。" : "未发现更晚的投资判断修订。"} 此对比使用确认时间，它并不能证明复核。</p>
      <Button onClick={onEdit}>在编辑器中复核交易计划</Button>{" "}<Button onClick={query.refresh}>重新加载依赖项</Button>
      <Disclosure title="交易计划字段与条件差异"><pre>{displayJson({ fields: workflow.field_changes, conditions: workflow.condition_changes })}</pre></Disclosure>
      <h4>该版本的监控覆盖情况</h4>
      <p>“已配置”表示有仍在有效期内的规则与条件匹配。“有效观测”还要求数据可用且未过期。两者都不能证明该条件已满足。</p>
      {coverage.unavailable === true && <ErrorNote>部分监控数据不可用，覆盖情况可能不完整。</ErrorNote>}
      <Table><thead><tr><th>条件</th><th>状态</th><th>已配置</th><th>有效观测</th></tr></thead><tbody>{listOf<Dict>(coverage, "conditions").map(c => <tr key={text(c.condition_code)}><td>{displayCode(c.condition_code)}</td><td><Badge value={text(c.state)} /></td><td>{c.configured ? "是" : "否"}</td><td>{c.observed ? "是" : "否"}</td></tr>)}</tbody></Table>
      <Disclosure title="覆盖情况的数据来源"><pre>{displayJson(coverage.source_refs)}</pre></Disclosure>
      {workflow.monitors_available === false && <ErrorNote>监控绑定不可用。无法推断出依赖关系的缺失。</ErrorNote>}
      {listOf<Dict>(workflow, "monitors").map(m => <p key={text(m.monitor_id)}>{text(m.monitor_id)} v{String(m.version)} → 交易计划 v{String(m.plan_version)} · {displayCode(text(m.status))} · {displayCode(m.binding)} <LinkButton href={`/monitors?monitor_id=${encodeURIComponent(text(m.monitor_id))}&version=${Number(m.version)}`}>复核规则或暂停</LinkButton></p>)}
      <Button onClick={() => setChoice("保持现有绑定设置。此选择仅针对当前视图有效，未更改监控配置。")}>保留现有规则</Button>{" "}
      <Button onClick={() => setChoice("本视图中依赖关系复核已延期。未创建提醒或持久复核记录。")}>延期复核</Button>
      {choice && <p role="status">{choice}</p>}
      {listOf<Dict>(coverage, "conditions").some(c => c.state === "MANUAL") && <p>手动条件需在执行该计划前由人工复核，且当相关证据发生变化时亦需复核。 <LinkButton href={`${journal}&capture=decision`}>记录手动复核</LinkButton>{" "}<LinkButton href="/agenda">选择一个复核提醒</LinkButton></p>}
    </> : null}
    <h3>执行就绪</h3>
    <p>在考虑执行时，请检查大小和风险情况，基于持久快照进行判断。每个券商的预览和提交仍需单独进行精确复核。</p>
    <Button disabled={checking || plan.status !== "ACTIVE"} onClick={() => { void checkReadiness(); }}>{checking ? "核对中…" : "检查仓位与风险"}</Button>
    {error && <ErrorNote>{error}</ErrorNote>}
    {risk && <><p>风险： <Badge value={text(risk.overall_status)} /> · 已核对 {formatDate(risk.as_of)}这是一次计算，不是下单授权。</p><Table><thead><tr><th>限制条件</th><th>状态</th><th>说明</th></tr></thead><tbody>{listOf<Dict>(asRecord(risk.position_sizing), "constraints").map(c => <tr key={text(c.constraint_code)}><td>{text(c.constraint_code)}</td><td><Badge value={text(c.status)} /></td><td>{text(c.message)}</td></tr>)}</tbody></Table><p>数据缺口： {listOf<string>(asRecord(risk.position_sizing), "data_quality_codes").join(" · ") || "未返回仓位测算缺失项"}.</p><Disclosure title="仓位、阻塞因素及快照基准"><pre>{displayJson(risk)}</pre></Disclosure></>}
    <p>NAV/现金缺失或过时：打开投资组合并明确选择同步账户。计划价格/止损缺失或过时：需先复核并确认修订后的交易计划，再进行再次检查。</p>
    <LinkButton href="/portfolio">审核账户并刷新选项</LinkButton>{" "}
    <LinkButton href={`/capabilities?workflow=order-preview&subject_id=${encodeURIComponent(subjectId)}&plan_id=${encodeURIComponent(planId)}&plan_version=${version}`}>准备单独订单预览</LinkButton>
    <h4>执行与对账</h4>
    <p>未知提交结果：检查现有意图和券商状态，不再重复提交。部分成交：分别核对已成交数量和剩余订单。外部或无法归因的活动将仅限执行状态，直到你明确将其关联到已复核的意图为止。</p>
    <LinkButton href={`${journal}#timeline`}>审核订单及活动时间线</LinkButton>{" "}<LinkButton href={`${journal}#cycles`}>复核成交记录及未归属活动</LinkButton>
  </section>;
}
