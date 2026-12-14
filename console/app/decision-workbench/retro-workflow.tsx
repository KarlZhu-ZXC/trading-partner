"use client";

import { displayCode } from "../lib/display-code";
import { useState } from "react";
import { Badge, Disclosure, FormField, LinkButton, Select, Table, formatDate } from "../components/ui";
import { listOf } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";

import { orderedFollowups } from "../lib/retro-review-presentation";
import { HistoricalReview } from "./retro-comparison";

type Dict = Record<string, unknown>;
export type FollowupEdit = { status: string; note: string; followup?: string; question_id?: string | null; question_version?: number | null };
const LABELS: Record<string, string> = {
  recorded_trade_references: "原始运行中的交易参考",
  resolved_trade_count: "明确解决的交易",
  unique_active_snapshot_match_count: "仅匹配一份期初前有效计划的交易",
  compatible_preperiod_decision_count: "存在与前期决策兼容的交易",
  unmatched_snapshot_trade_count: "期初前没有有效计划匹配的交易",
  ambiguous_snapshot_trade_count: "期初前有多份有效计划匹配的交易",
  currently_unlinked_trade_count: "当前无决策/计划关联的交易",
  new_plan_versions_during_period: "该期间内创建的交易计划版本（分组独立）",
};
export function RetroCoverage({ data }: { data: Dict }) {
  const metrics = asObject(data.metrics);
  return <section aria-label="回顾覆盖基础"><FollowupProgress data={asObject(data.followup_progress)} /><Disclosure title="覆盖范围和时间安排">
    <p>原始运行： {displayCode(text(data.original_run_status))}此阅读时间预测使用原始交易参考和预周期快照。标的匹配不能证明归属或合规性。后期创建的计划永远不会增加预周期的覆盖范围。</p>
    <Table><thead><tr><th>队列/指标</th><th>数量</th></tr></thead><tbody>{Object.entries(LABELS).map(([key, label]) => <tr key={key}><td>{label}</td><td>{metrics[key] == null ? "未知" : String(metrics[key])}</td></tr>)}</tbody></Table>
    <p>交易数量共享原始运行的参考群体，计划版本数量有独立的分母。当前链接可能是回溯性的。数量不代表质量评分，也不能证明完整券商历史。</p>
    {listOf<string>(data, "warning_codes").map(code => <Badge key={code} value={code} />)}
  </Disclosure></section>;
}
export function FindingFollowup({ runId, findingKey, data, edit, onChange }: { runId: string; findingKey: string; data: Dict | undefined; edit: FollowupEdit; onChange: (patch: Partial<FollowupEdit>) => void }) {
  const [subjectId, setSubjectId] = useState("");
  const subjects = listOf<Dict>(data, "subjects");
  const selected = subjects.find(s => text(s.subject_id) === subjectId);
  const questions: Dict[] = subjects.flatMap(s => listOf<Dict>(s, "questions").map(q => ({ ...q, subject_title: text(s.title), subject_id: text(s.subject_id) })));
  return <section aria-label="发现后续跟进">
    <FormField label="跟进选择"><Select value={edit.followup ?? ""} onChange={e => onChange({ followup: e.target.value, question_id: null, question_version: null })}><option value="">无选择被记录</option><option value="QUESTION">由已确认问题覆盖</option><option value="NO_FOLLOWUP">无需跟进</option><option value="DEFER">延期跟进</option></Select></FormField>
    {edit.followup === "QUESTION" && <FormField label="确认问题" required><Select required aria-label="已确认后续问题" value={edit.question_id ? `${edit.question_id}|${edit.question_version}` : ""} onChange={e => { const [id, version] = e.target.value.split("|"); onChange({ question_id: id || null, question_version: version ? Number(version) : null }); }}><option value="">选择精确问题版本</option>{questions.map(q => <option key={text(q.question_id)} value={`${text(q.question_id)}|${String(q.version)}`}>{text(q.subject_title)} · {text(q.text)} · v{String(q.version)} · {displayCode(text(q.status))}</option>)}</Select></FormField>}
    <p>保存链接会记录您的选择，它并不能证明问题已解决。无后续跟进需添加发现笔记。</p>
    <FormField label="新问题对应标的"><Select value={subjectId} onChange={e => setSubjectId(e.target.value)}><option value="">选择研究标的</option>{subjects.map(s => <option key={text(s.subject_id)} value={text(s.subject_id)}>{text(s.title)}</option>)}</Select></FormField>
    {selected && <LinkButton href={`/research?subject_id=${encodeURIComponent(subjectId)}&section=thesis&retro_run_id=${encodeURIComponent(runId)}&retro_finding_key=${encodeURIComponent(findingKey)}`}>从发现中生成问题</LinkButton>}
    {subjects.some(s => s.questions_complete === false) && <p>问题选项已限定。请打开研究模块查看剩余问题。</p>}
    <p>新问题需在研究中提出并确认。返回此处，重新加载选项，并明确关联已确认的问题。若需提醒，可在该处设定截止日期。</p>
  </section>;
}


export function SavedFollowup({ row, data }: { row: Dict; data: Dict | undefined }) {
  const findings = listOf<Dict>(data, "findings");
  const source = findings.find(f => f.finding_key === row.finding_key);
  const subject = listOf<Dict>(source, "subjects").find(s => listOf<Dict>(s, "questions").some(q => q.question_id === row.question_id));
  const question = listOf<Dict>(subject, "questions").find(q => q.question_id === row.question_id);
  return <li>{text(row.finding_key)} · {text(row.followup, "无选择被记录")} {row.question_id ? `· ${text(row.question_id)} v${row.question_version}` : ""} · {text(row.note, "")}
    {question && subject ? <><p>当前问题：v{String(question.version)} · {displayCode(text(question.status))}. 保存的复核保留了 v{String(row.question_version)}仅凭状态改变并不能证明流程已优化。</p><LinkButton href={`/research?subject_id=${encodeURIComponent(text(subject.subject_id))}&section=thesis&question_id=${encodeURIComponent(text(question.question_id))}`}>检查后续证据</LinkButton></> : row.question_id ? <p>本视图中无法获取当前问题状态。请重新加载后续选项，缺失不代表完成。</p> : null}
  </li>;
}


const NEXT_STEP: Record<string, string> = {
  DUE: "复核此待解决疑问",
  NOT_DUE: "尚未到期",
  NO_DEADLINE: "未选择截止日期",
  QUESTION_CHANGED: "问题已更改，请查看其新版",
  REVIEW_CHANGED: "后续选择需复核",
  DEFERRED: "跟进已延期",
  NO_FOLLOWUP_RECORDED: "无进一步工作请求，原因已记录",
  EVIDENCE_MISSING: "回答需要可追溯的来源",
  READY_FOR_REVIEW: "答案有来源，请复核发现",
  REVIEWED_WITH_SOURCES: "已使用可追溯来源复核",
  CLOSED_QUESTION_NEEDS_REVIEW: "问题已关闭，请单独复核发现内容",
  SOURCE_UNAVAILABLE: "无法读取关联的问题或源",
};
function FollowupProgress({ data }: { data: Dict }) {
  const rows = orderedFollowups(listOf<Dict>(data, "rows"));
  if (!data.coverage) return null;
  return <section aria-label="后续跟进下一步"><h4>哪些需要关注</h4>
    {data.coverage === "UNAVAILABLE" ? <p>无法读取跟进内容。您的保存设置保持不变。</p> : <>
      <p>{data.due_count == null ? "待办数量不完整" : `${data.due_count} 到期跟进(s)`} · {data.resolved_due_count == null ? "复核数量不完整" : `${data.resolved_due_count} 已与来源复核`}这属于后续证据，而非投资结果的评分。</p>
      {rows.length === 0 ? <p>在可用的复核历史中未发现相关问题跟进。</p> : <ul>{rows.map(row => <li key={text(row.finding_key)}><strong>{text(row.title)}</strong><p>{NEXT_STEP[text(row.state)] ?? "复核状态不可用"}{row.due_at ? ` · 到期 ${formatDate(row.due_at)}` : ""}</p>
        {row.subject_id && row.question_id ? <LinkButton href={`/research?subject_id=${encodeURIComponent(text(row.subject_id))}&section=thesis&question_id=${encodeURIComponent(text(row.question_id))}`}>打开问题与证据</LinkButton> : null}
        {listOf<string>(row, "later_similar_runs").length > 0 && <div><p>后续复核中出现相似发现。在判断是否重复前，请先对比保存的上下文。</p>{listOf<string>(row, "later_similar_runs").map(id => <HistoricalReview key={id} runId={id} code={typeof row.finding_code === "string" ? row.finding_code : undefined} instrumentId={row.instrument_id as string | null} />)}</div>}
      </li>)}</ul>}
    </>}
    <Disclosure title="跟进计数依据"><p>仅属于本运行复核历史中明确选择的跟进问题才属于该群体。待办状态使用最新复核的精确问题版本。缺少历史记录、版本变更及无法恢复的截止日期会使总数未知，无日期和未来任务不属于待办统计范围。人工“已解决”复核加上答案来源在回答时可见，计为可追溯复核，不代表语义正确性或收益提升的证明。无操作决策和交易不计入该统计。</p><p>已知选定内容： {String(data.known_selected_count ?? "未知")} · 已知待办： {String(data.known_due_count ?? "未知")} · 未知截止日期： {String(data.unknown_deadline_count ?? "未知")}.</p>{listOf<string>(data, "warning_codes").map(code => <Badge key={code} value={code} />)}</Disclosure>
  </section>;
}
