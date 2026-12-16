"use client";

import { useState } from "react";
import { describe, SavedSentence, type Details } from "./activity-feedback";
import type { Action } from "./activity-review";
import { DecisionReasons } from "./decision-reasons";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { Button, FormField, QuickLink, Select } from "./ui";
import styles from "../styles/activity-review.module.css";
import { useAccountLabel } from "./account-aliases";
import { historicalTime } from "../lib/historical-trade-plan";

export type Candidate = { instrument_id: string; currency: string; action: string; count: number;
  purpose: string; scope: string; versions: string[] };
export type Judgment = { instrument_id: string; subject_id: string; decision_id: string; kind: string;
  review_due_at?: string | null; playbook_version?: string | null;
  prior_id?: string; recorded_at: string; decided_at: string; thesis_count?: number;
  change?: {from_kind: string; from_recorded_at: string; from_decided_at?: string; from_plan_version?: number; to_plan_version?: number;
    plan_changed: boolean; thesis_changed: boolean; evidence_added: number; evidence_removed: number;
    note_changed: boolean; rationale_changed: boolean} };
const labels: Record<string, string> = { OPEN: "开仓", REENTER: "再入场", ADD: "加仓", REDUCE: "减仓", CLOSE: "清仓", BUY: "买入", SELL: "卖出" };
const judgmentsZh: Record<string, string> = { watch: "观察", no_action: "暂不行动", initiate_intent: "准备建仓",
  add_intent: "准备加仓", hold: "持有", reduce_intent: "准备减仓", exit_intent: "准备退出", avoid: "回避", research_more: "继续研究" };

function JudgmentRevision({ entry }: { entry: Judgment }) {
  const c = entry.change;
  if (!entry.prior_id) return null;
  if (!c) return <p>未能核对原版本，无法比较变化。</p>;
  const changes = [
    c.plan_changed && `计划引用 ${c.from_plan_version ? "v" + c.from_plan_version : "无"} → ${c.to_plan_version ? "v" + c.to_plan_version : "无"}`,
    c.thesis_changed && "判断依据版本变更",
    c.note_changed && "笔记版本变更",
    c.rationale_changed && "理由有修改",
    (c.evidence_added || c.evidence_removed) && `证据新增 ${c.evidence_added}、移除 ${c.evidence_removed}`,
  ].filter(Boolean);
  return <>
    <p>上一版 {judgmentsZh[c.from_kind] ?? c.from_kind} · {c.from_recorded_at}</p>
    {changes.length > 0 && <p>{changes.join(" · ")}</p>}
    <DecisionReasons subject={entry.subject_id} current={entry} prior={{
      decision_id: entry.prior_id, recorded_at: c.from_recorded_at, decided_at: c.from_decided_at,
    }} />
    <InvestmentProcessEntry anchor={{ kind: "decision", subject_id: entry.subject_id, decision_id: entry.prior_id }} viewLabel="核对上一版判断" />
  </>;
}

export type TimelineAction = Pick<Action, "provider" | "account_ref" | "instrument_id" | "action" | "quantity" |
  "currency" | "review_key" | "occurred_at" | "feedback_history" | "outcome"> & {
  linked_decisions?: string[];
  reason?: { label: string; adherence?: string | null } | null;
  comparison?: { before: { quantity: string | null }; after: { quantity: string | null } };
};
export function ActivityTimeline({ actions, judgments, candidates, days, jump }: {
  actions: TimelineAction[]; judgments: Judgment[]; candidates: Candidate[]; days: string; jump: (id: string) => void;
}) {
  const [view, setView] = useState("all");
  const [chosen, choose] = useState("");
  const [limit, expand] = useState(15);
  const account = useAccountLabel();
  const instruments = Array.from(new Set(actions.map(a => a.instrument_id).filter((key): key is string => Boolean(key))));
  const instrument = instruments.includes(chosen) ? chosen : instruments[0];
  if (!instrument) return <p>本期没有可按标的查看的操作。</p>;
  const subset = actions.filter(a => a.instrument_id === instrument);
  const samples = subset.map(item => ({ at: item.occurred_at, key: item.review_key, node: <>
    <strong>{account(item)} · {labels[item.action]} {item.quantity} · {item.currency}</strong>
    <p>{item.reason?.label ?? "原因未记录"} · {item.comparison ? "账户数量 " + (item.comparison.before.quantity ?? "未知") + " → " + (item.comparison.after.quantity ?? "未知") : "仓位变化未知"}
      {item.outcome && " · 已核实周期净额 " + item.outcome + " " + item.currency}</p>
    {item.review_key && <Button onClick={() => jump(item.review_key!)}>查看操作</Button>}
  </> }));
  const decisions = judgments.filter(d => d.instrument_id === instrument);
  const methods = new Map<string, number>();
  for (const d of decisions) {
    if (d.playbook_version) methods.set(d.playbook_version, (methods.get(d.playbook_version) ?? 0) + 1);
  }
  const executions = new Map<string, TimelineAction[]>();
  for (const action of subset) {
    for (const id of action.linked_decisions ?? []) {
      const rows = executions.get(id) ?? [];
      rows.push(action);
      executions.set(id, rows);
    }
  }
  const formal = decisions.filter(d => view === "wait" ? d.kind === "no_action" :
    view === "playbook" ? d.playbook_version : true).map(d => ({
    at: d.recorded_at, key: d.decision_id, node: <>
      <strong>正式判断 · {judgmentsZh[d.kind] ?? d.kind}{d.prior_id && " · 修订"}</strong><p>决定于 {d.decided_at}</p>
      {d.kind === "no_action" && <p>复核日期 · {d.review_due_at ? new Date(d.review_due_at).toLocaleDateString("zh-CN") : "未设置"} · 请核对当时的等待条件及后续变化。</p>}
      {d.playbook_version && <p>经验手册版本 {d.playbook_version} · 本期在该标的被 {methods.get(d.playbook_version)} 份判断引用。引用次数不代表执行成效。</p>}
      {d.playbook_version && !executions.has(d.decision_id) && <p>本期未见明确关联的成交，执行情况未知。</p>}
      {(executions.get(d.decision_id) ?? []).map(action => {
        const first = historicalTime(action.occurred_at);
        const saved = historicalTime(d.recorded_at);
        const decided = historicalTime(d.decided_at);
        return <p key={action.review_key}>
          {account(action)} · {labels[action.action]} · {action.reason?.label ?? "未复盘"}
          {first !== null && saved !== null && decided !== null
            ? saved > first || decided > first ? " · 首笔成交后才有完整判断记录" : " · 首笔成交时已有判断记录"
            : " · 时间待核实"}
          {action.reason?.adherence && <> · 执行自评 {action.reason.adherence === "FOLLOWED" ? "遵守计划" : action.reason.adherence === "DEVIATED" ? "偏离计划" : "无计划"}</>}
          {action.outcome != null && <> · 已核实周期净额 {action.outcome} {action.currency}（整段周期）</>}
          {action.review_key && <Button size="sm" onClick={() => jump(action.review_key!)}>核对关联操作</Button>}
        </p>;
      })}
      <JudgmentRevision entry={d} />
      <InvestmentProcessEntry anchor={{ kind: "decision", subject_id: d.subject_id, decision_id: d.decision_id }} viewLabel="核对判断版本" />
    </>,
  }));
  const feedback = subset.flatMap(item => (item.feedback_history ?? []).map(reason => ({
    at: reason.recorded_at, key: reason.version_id, node: <>
      <strong>{account(item)} · 个人回看 · {reason.label}</strong>
      <p>{describe(reason as unknown as Details)}</p>
      {reason.has_sentence && <SavedSentence version={reason.version_id} />}
    </>,
  })));
  const events = (view === "all" ? [...samples, ...formal, ...feedback] : formal).sort((a, b) => {
    const x = historicalTime(a.at) ?? BigInt(0), y = historicalTime(b.at) ?? BigInt(0);
    return x === y ? 0 : x < y ? 1 : -1;
  });
  return <div className={styles.body}>
      <FormField label="查看标的"><Select value={instrument} onChange={e => { choose(e.target.value); expand(15); }}>
        {instruments.map(key => <option key={key} value={key}>{key}</option>)}
      </Select></FormField>
      <FormField label="回看范围"><Select value={view} onChange={e=>{setView(e.target.value);expand(15);}}>
        <option value="all">全部记录</option><option value="formal">判断变化</option>
        <option value="wait">暂不行动</option><option value="playbook">经验引用</option>
      </Select></FormField>
      {view !== "all" && <p>本期同标的 · {events.length} 条记录。只有明确承接的版本才比较差异。</p>}
      <p>本期已存操作与判断，按成交或记录时间倒序排列。各账户独立，个人回看不改变正式判断。</p>
      {view === "all" && candidates.filter(c => c.instrument_id === instrument).map(candidate => <div className={styles.questions} key={candidate.versions[0]}>
        <strong>{labels[candidate.action]} · {candidate.purpose} · {candidate.count} 次采用经验</strong>
        <p>{candidate.scope === "ACCOUNT" ? "同一账户" : "同一标的各账户"} · 最多带入最近 12 版。请逐条审阅，另行确认规则。</p>
        <QuickLink href={"/playbook?activity=" + encodeURIComponent(candidate.versions[0]) + "&days=" + days}>整理为经验手册草稿</QuickLink>
      </div>)}
      {events.slice(0, limit).map((event, index) => <div className={styles.event} key={event.key || index}>
        <small>{event.at}</small><div>{event.node}</div>
      </div>)}
      {limit < events.length && <Button onClick={() => expand(limit + 15)}>查看更早记录</Button>}
    </div>;
}
