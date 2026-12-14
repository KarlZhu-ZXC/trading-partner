"use client";
import { useState } from "react";
import { Badge, Button, Disclosure, Table, formatDate } from "../components/ui";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { findingChoiceChanges } from "../lib/retro-review-presentation";
type Dict = Record<string, unknown>;
export function FindingChoiceComparison({ saved, draft, findings }: { saved: Dict[]; draft: Record<string, Dict>; findings: Dict[] }) {
  const prior = new Map(saved.map(row => [text(row.finding_key), row]));
  const keys = [...new Set([...prior.keys(), ...Object.keys(draft)])];
  const changes = keys.map(key => ({ key, changes: findingChoiceChanges(prior.get(key) ?? {}, draft[key] ?? {}), title: text(findings.find(f => f.finding_key === key)?.title, key) })).filter(row => row.changes.length);
  return <Disclosure title="对比发现选择">{changes.length === 0 ? <p>选择发现保持不变。</p> : changes.map(row => <section key={row.key}><h5>{row.title}</h5><Table><thead><tr><th>变更字段</th><th>已保存复核</th><th>我的草稿</th></tr></thead><tbody>{row.changes.map(change => <tr key={change.field}><th>{change.field}</th><td>{change.saved}</td><td>{change.draft}</td></tr>)}</tbody></Table></section>)}</Disclosure>;
}
export function HistoricalReview({ runId, code, instrumentId }: { runId: string; code?: string; instrumentId?: string | null }) {
  const [opened, setOpened] = useState(false);
  const query = useApi<{ data: Dict }>(`/api/retro/${encodeURIComponent(runId)}/detail`, { enabled: opened });
  const run = query.data?.data;
  const scoped = run?.run_id === runId ? run : null;
  const matching = listOf<Dict>(scoped, "findings").filter(f => !code || (f.code === code && f.instrument_id === instrumentId));
  return <Disclosure title={`检查历史复核 · ${runId}`} onToggle={setOpened}>
    {query.loading ? <p>正在读取保存的复核…</p> : query.error || !scoped ? <><p>历史复核不可用。您当前的草稿仍保留在此处。</p><Button onClick={query.refresh}>重试历史读取</Button></> : <section aria-label="历史复核对比">
      <p>{formatDate(scoped.period_start)} → {formatDate(scoped.period_end)} · <Badge value={text(scoped.status)} /></p>
      <p>生成时间 {formatDate(scoped.generated_at)} · 期初快照： {text(scoped.plan_snapshot_id, "不可用")}</p>
      {matching.map(f => <div key={text(f.finding_key)}><strong>{text(f.title)}</strong><p>{text(f.detail)}</p><small>交易计划： {text(f.plan_id, "未关联")} · 交易参考： {listOf<string>(f, "transaction_ids").join(", ") || "不可用"}</small></div>)}
      {matching.length === 0 && <p>该保存结果中无匹配发现。</p>}
      <p>人工复核： {text(asObject(scoped.latest_review).status, "未复核")}</p>
      <p>{text(asObject(scoped.latest_review).note_markdown, "无已保存的复核笔记。")}</p>
      <p>这是对历史事实的回顾。关闭此部分以继续处于原位置，未作任何处置变更。</p>
    </section>}
  </Disclosure>;
}
