"use client";

import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { analysisSourceLabel, analysisValue, assumptionsSummary, matchingAnalysisResult, responsibilitiesSummary, technicalSummary, type AnalysisAssumption, type AnalysisSource, type AnalysisTechnicalResult, type PositionResponsibilities } from "../lib/note-analysis-context";
import { ActionGroup, Button, Card, Disclosure, ErrorNote, FormField, LinkButton, Select, Textarea } from "./ui";
import styles from "../styles/note-analysis-context.module.css";
import { TechnicalExplanation } from "./technical-explanation";
import { NoteRelativeStrength } from "./note-relative-strength";
export type { AnalysisSource } from "../lib/note-analysis-context";

type Props = {
  revision: string; observedAt: string | null; instrumentId?: string | null; sources: AnalysisSource[];
  onSummaryChange: (summary: string, valid: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
};
export function NoteAnalysisContext(props: Props) {
  return <AnalysisContext key={`${props.revision}:${props.instrumentId ?? "unmapped"}`} {...props} />;
}
function AnalysisContext({ revision, observedAt, instrumentId, sources, onSummaryChange, onDirtyChange }: Props) {
  const [rows, setRows] = useState<AnalysisAssumption[]>([]);
  const [result, setResult] = useState<AnalysisTechnicalResult | null>(null);
  const [status, setStatus] = useState("未读取 / 已跳过。");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [responsibilities, setResponsibilities] = useState<PositionResponsibilities>({ longTerm: "", tactical: "" });
  const [relativeSummary, setRelativeSummary] = useState("");
  const [relativeTechnical, setRelativeTechnical] = useState("");
  const [relativeValid, setRelativeValid] = useState(true);
  const [relativeDirty, setRelativeDirty] = useState(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onSummaryChange, onDirtyChange });
  callbacks.current = { onSummaryChange, onDirtyChange };
  const duties = responsibilitiesSummary(responsibilities, revision);
  const summary = [assumptionsSummary(rows), technicalSummary(result, status), relativeSummary, duties].filter(Boolean).join("\n\n");
  const valid = rows.every((row) => Boolean(row.assumption.trim())) && relativeValid;
  useEffect(() => { callbacks.current.onSummaryChange(summary, valid); callbacks.current.onDirtyChange?.(rows.length > 0 || result !== null || Boolean(duties) || relativeDirty); }, [summary, valid, rows.length, result, duties, relativeDirty]);
  useEffect(() => () => { generation.current += 1; controller.current?.abort(); }, []);
  const supported = /^(equity|etf):(US|A_SHARE):[^:]+$/.test(instrumentId ?? "");
  function update(id: string, changes: Partial<AnalysisAssumption>) { setRows((current) => current.map((row) => row.id === id ? { ...row, ...changes } : row)); }
  async function readTechnical() {
    if (!supported || !instrumentId) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const request = ++generation.current;
    setBusy(true); setFailed(false); setResult(null); setStatus("正在读取，尚无可用技术摘要。");
    try {
      const response = await postApi<{ result?: AnalysisTechnicalResult }>("/api/tools/invoke", {
        tool_name: "technical_get_snapshot", preserve_full_result: true,
        arguments: { instrument_id: instrumentId, intervals: ["1d", "1w"], lookback_sessions: 1000, include_bars: false },
      }, { signal: abort.signal });
      if (request !== generation.current) return;
      if (!matchingAnalysisResult(response.result, instrumentId)) throw new Error("Unavailable");
      setResult(response.result); setStatus("已读取。");
    } catch {
      if (request !== generation.current) return;
      setFailed(true); setStatus("读取失败；未采用其他标的或旧结果。可重试，假设与仓位测算仍可独立使用。");
    } finally { if (request === generation.current) setBusy(false); }
  }
  return <div className={styles.root} data-note-analysis-revision={revision}>
    <Card title="我的判断依据">
      <p>最多三条关键假设。新文字是个人解释；来源保留原作者归属，不改变正式判断。</p>
      <div className={styles.fields}>{rows.map((row, index) => <div className={styles.fields} key={row.id}>
        <FormField label={`关键假设 ${index + 1}`} required><Textarea required value={row.assumption} onChange={(event) => update(row.id, { assumption: event.target.value })} /></FormField>
        <FormField label="支持材料 / 个人解释"><Textarea value={row.support} onChange={(event) => update(row.id, { support: event.target.value })} /></FormField>
        <FormField label="已读来源"><Select value={row.source?.id ?? ""} onChange={(event) => update(row.id, { source: sources.find((source) => source.id === event.target.value) })}>
          <option value="">未关联来源</option>
          {row.source && !sources.some((source) => source.id === row.source?.id) && <option value={row.source.id}>{analysisSourceLabel(row.source)}</option>}
          {sources.map((source) => <option key={source.id} value={source.id}>{analysisSourceLabel(source)}</option>)}
        </Select></FormField>
        <p>{row.source ? analysisSourceLabel(row.source) : "未关联来源；可先显式打开笔记段落或思考历史，再手动选择。"}</p>
        <FormField label="反方材料或缺口"><Textarea value={row.opposition} onChange={(event) => update(row.id, { opposition: event.target.value })} /></FormField>
        <FormField label="再检查条件"><Textarea value={row.recheck} onChange={(event) => update(row.id, { recheck: event.target.value })} /></FormField>
        <div><Button onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>移除假设 {index + 1}</Button></div>
      </div>)}</div>
      <Button disabled={rows.length >= 3} onClick={() => setRows((current) => current.length >= 3 ? current : [...current, { id: crypto.randomUUID(), assumption: "", support: "", opposition: "", recheck: "" }])}>添加关键假设</Button>
      {rows.some(row => !row.assumption.trim()) && <ErrorNote role="status">已添加的关键假设需填写后才能附到结论，也可移除空白行。</ErrorNote>}
    </Card>
    <Card title="当前技术位置">
      <p>日线与周线分别呈现。技术价格保留自己的复权口径，不填入假设成交价或压力价。</p>
      <ActionGroup className={styles.actions}><Button busy={busy} disabled={!supported} onClick={() => { void readTechnical(); }}>读取技术摘要</Button>
        {supported && <LinkButton href={`/charts?instrument_id=${encodeURIComponent(instrumentId!)}`} target="_blank" rel="noopener noreferrer" external wrap>查看完整图表</LinkButton>}
      </ActionGroup>
      {!supported && <p>{instrumentId ? "本期仅支持精确映射的 A 股 / 美股股票或 ETF。" : "缺少精确标的映射，技术摘要不可用；仍可填写判断依据。"}</p>}
      {failed ? <ErrorNote role="status">{status}</ErrorNote> : <p className={styles.summary} role="status">{technicalSummary(result, status)}</p>}
      {result?.data && <Disclosure title="查看详细指标" variant="compact">{result.data.timeframes.map((frame) => <div key={frame.interval}>
        <h3>{frame.interval === "1d" ? "日线" : "周线"}</h3>
        {frame.metrics?.length ? <ul>{frame.metrics.map((metric, index) => <li key={`${metric.name}:${index}`}>{metric.name}：{analysisValue(metric.value)} {metric.unit} · {metric.basis}</li>)}</ul> : <p>指标资料不可用</p>}
      </div>)}</Disclosure>}
      <NoteRelativeStrength revision={revision} observedAt={observedAt} instrumentId={instrumentId} onSummaryChange={(text, acceptable) => { setRelativeSummary(text); setRelativeValid(acceptable); }} onDirtyChange={setRelativeDirty} onTechnicalSummaryChange={setRelativeTechnical} />
      <TechnicalExplanation technical={result ? technicalSummary(result, status) : ""} relative={relativeTechnical} />
    </Card>
    <Disclosure title="长期与战术仓位职责" variant="compact">
      <p>按需写下每部分为何持有、什么情况下调整、什么情况下退出。这里保存文字职责，不分配实际股数或资金。</p>
      <div className={styles.fields}>
        <FormField label="长期仓位职责"><Textarea maxLength={3000} value={responsibilities.longTerm} onChange={event => setResponsibilities(current => ({ ...current, longTerm: event.target.value }))} /></FormField>
        <FormField label="战术仓位职责"><Textarea maxLength={3000} value={responsibilities.tactical} onChange={event => setResponsibilities(current => ({ ...current, tactical: event.target.value }))} /></FormField>
      </div>
      <p>与其他分析一起“附到我的结论”并保存后，才形成关联本笔记版本的个人记录。留空表示尚未定义。</p>
    </Disclosure>
  </div>;
}
