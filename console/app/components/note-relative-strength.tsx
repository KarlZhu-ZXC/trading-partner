"use client";

import { useEffect, useRef, useState } from "react";
import { getJson, postApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { matchingRelativeStrength, relativeStrengthSummary, type RelativeInstrument, type RelativeStrengthResult } from "../lib/note-relative-strength";
import { ActionGroup, Button, Disclosure, ErrorNote, FormField, Input, Select, Table } from "./ui";
import styles from "../styles/note-analysis-context.module.css";

type Props = {
  revision: string; observedAt: string | null; instrumentId?: string | null;
  onSummaryChange: (summary: string, valid: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onTechnicalSummaryChange?: (summary: string) => void;
};

export function NoteRelativeStrength(props: Props) {
  return <RelativeStrength key={`${props.revision}:${props.instrumentId ?? "unmapped"}`} {...props} />;
}

function RelativeStrength({ revision, observedAt, instrumentId, onSummaryChange, onDirtyChange, onTechnicalSummaryChange }: Props) {
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<RelativeInstrument[]>([]);
  const [selected, setSelected] = useState<RelativeInstrument | null>(null);
  const [window, setWindow] = useState<20 | 60>(20);
  const [atNoteObservation, setAtNoteObservation] = useState(false);
  const [result, setResult] = useState<RelativeStrengthResult | null>(null);
  const [error, setError] = useState("");
  const [searchMessage, setSearchMessage] = useState("");
  const [busy, setBusy] = useState<"search" | "compare" | null>(null);
  useNoteDraftGuard(Boolean(query.trim()));
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onSummaryChange, onDirtyChange, onTechnicalSummaryChange });
  callbacks.current = { onSummaryChange, onDirtyChange, onTechnicalSummaryChange };
  const summary = relativeStrengthSummary(result);
  const supported = /^(equity|etf):(US|A_SHARE):[^:]+$/.test(instrumentId ?? "");
  useEffect(() => {
    callbacks.current.onSummaryChange(summary, !selected || result !== null);
    callbacks.current.onDirtyChange?.(Boolean(query.trim() || selected || result));
    callbacks.current.onTechnicalSummaryChange?.(result?.status === "AVAILABLE" ? summary : "");
  }, [summary, selected, result, query]);
  useEffect(() => () => { generation.current += 1; controller.current?.abort(); }, []);

  function invalidate() {
    generation.current += 1; controller.current?.abort(); setBusy(null); setResult(null); setError("");
  }
  async function search() {
    if (!supported || !query.trim() || !instrumentId) return;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    const request = ++generation.current;
    setBusy("search"); setError(""); setChoices([]); setSearchMessage("");
    try {
      const response = await getJson(`/api/note-desk/${encodeURIComponent(revision)}/relative-strength-instruments?query=${encodeURIComponent(query.trim())}`, abort.signal) as { data?: { note_revision_id?: string; instrument_id?: string; items?: RelativeInstrument[] } };
      if (request !== generation.current) return;
      const data = response.data;
      if (data?.note_revision_id !== revision || data.instrument_id !== instrumentId || !Array.isArray(data.items)
        || data.items.some(item => !/^(equity|etf):(US|A_SHARE):[^:]+$/.test(item.instrument_id) || item.instrument_id === instrumentId || item.market !== instrumentId.split(":")[1])) throw new Error("Mismatched search");
      setChoices(data.items); setSearchMessage(data.items.length ? "选择一个本地标的后，显式读取比较。" : "本地主数据未找到同市场、同币种的其他股票或 ETF。可换代码或名称查找。这里不会自动接入新标的。");
    } catch {
      if (request === generation.current) setError("查找失败；保留已填写内容，可重试。");
    } finally { if (request === generation.current) setBusy(null); }
  }
  async function compare() {
    if (!selected || !instrumentId) return;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    const request = ++generation.current;
    setBusy("compare"); setError(""); setResult(null);
    try {
      const suffix = atNoteObservation ? "?at_note_observation=true" : "";
      const response = await postApi<{ data?: unknown }>(`/api/note-desk/${encodeURIComponent(revision)}/relative-strength${suffix}`, { instrument_id: instrumentId, benchmark_id: selected.instrument_id, window }, { signal: abort.signal });
      if (request !== generation.current) return;
      if (!matchingRelativeStrength(response.data, revision, instrumentId, selected.instrument_id, window, atNoteObservation ? observedAt : undefined)) throw new Error("Mismatched result");
      setResult(response.data);
    } catch {
      if (request === generation.current) setError("比较读取失败或标的口径无法核对；未沿用旧结果。选择仍保留，可重试或移除此项。");
    } finally { if (request === generation.current) setBusy(null); }
  }

  return <Disclosure title="与其他标的比较价格表现" variant="compact">
    <div className={styles.fields} data-note-relative-strength={revision}>
      <p>选择同市场、同币种的一个股票或 ETF，比较最近 20 或 60 个已完成交易日区间的复权价格变化。分别需要 21 或 61 个共同收盘价；缺失任何交易日就显示不可比较。</p>
      {!supported ? <p>需要精确映射的 A 股 / 美股股票或 ETF；其他判断依据仍可独立填写。</p> : <>
        <FormField label="比较对象代码或名称" required><Input required maxLength={80} value={query} onChange={event => {
          if (busy === "search") { generation.current += 1; controller.current?.abort(); setBusy(null); }
          setQuery(event.target.value); setChoices([]); setSearchMessage("");
        }} /></FormField>
        <div><Button busy={busy === "search"} disabled={!query.trim() || busy === "compare"} onClick={() => { void search(); }}>查找比较对象</Button></div>
        {searchMessage && <p>{searchMessage}</p>}
        {(choices.length > 0 || selected) && <FormField label="价格比较对象" required><Select required value={selected?.instrument_id ?? ""} onChange={event => {
          invalidate(); setSelected(choices.find(item => item.instrument_id === event.target.value) ?? null); setQuery("");
        }}>
          <option value="">请选择</option>
          {selected && !choices.some(item => item.instrument_id === selected.instrument_id) && <option value={selected.instrument_id}>{selected.symbol} · {selected.name} · {selected.currency}</option>}
          {choices.map(item => <option key={item.instrument_id} value={item.instrument_id}>{item.symbol} · {item.name} · {item.currency}</option>)}
        </Select></FormField>}
        <FormField label="比较区间" required><Select required value={window} onChange={event => { invalidate(); setWindow(event.target.value === "60" ? 60 : 20); }}>
          <option value="20">20 个交易日区间（21 个收盘价）</option><option value="60">60 个交易日区间（61 个收盘价）</option>
        </Select></FormField>
        <FormField label="比较截止时点" required><Select required value={atNoteObservation ? "note" : "latest"} onChange={event => {
          invalidate(); setAtNoteObservation(event.target.value === "note");
        }}><option value="latest">本次查询</option><option value="note" disabled={historicalTime(observedAt) === null}>笔记版本收录时点</option></Select></FormField>
        <ActionGroup className={styles.actions}><Button busy={busy === "compare"} disabled={!selected || busy === "search"} onClick={() => { void compare(); }}>读取相对价格表现</Button>
          {(selected || query || result) && <Button onClick={() => { invalidate(); setSelected(null); setQuery(""); setChoices([]); setSearchMessage(""); }}>移除此项比较</Button>}
        </ActionGroup>
        {selected && !result && !busy && !error && <p>已选择比较对象，尚未读取。读取后可一起附到结论，也可移除此项。</p>}
        {error && <ErrorNote role="status">{error}</ErrorNote>}
        {result && <p className={styles.summary} role="status">{summary}</p>}
        {Boolean(result?.session_closes?.length) && result && <Disclosure title="核对逐日收盘价" variant="compact">
          <div className="table-wrap" role="region" aria-label="逐日收盘价" tabIndex={0}>
            <Table><thead><tr><th scope="col">交易日 / 收盘时间</th>
              <th scope="col">{result.subject.symbol ?? result.instrument_id} ({result.currency})</th>
              <th scope="col">{result.benchmark.symbol ?? result.benchmark_id} ({result.currency})</th></tr></thead>
              <tbody>{result.session_closes?.map(row => <tr key={row.session_date}>
                <th scope="row">{row.session_date}<br /><small>{row.close_at}</small></th>
                <td>{row.subject_close ?? "缺失"}</td><td>{row.benchmark_close ?? "缺失"}</td>
              </tr>)}</tbody>
            </Table>
          </div>
        </Disclosure>}
      </>}
    </div>
  </Disclosure>;
}
