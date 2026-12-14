"use client";

import { displayCode } from "../lib/display-code";
import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import type { UserChartDrawing } from "../lib/chart-drawings";
import { asObject } from "../lib/coerce";
import { archiveEvents, sameArchive, withinCutoff, type ArchiveScope, type ReplayWindow } from "../lib/decision-archive";
import { historicalTime, type HistoricalPlan } from "../lib/historical-trade-plan";
import type { ProcessActivity, ProcessDecision } from "../lib/investment-process";
import type { InteractiveTechnicalScene } from "./interactive-technical-chart";
import { Button, Disclosure, Empty, ErrorNote, FormField, Paginator, Select, formatDate } from "./ui";

const Chart = dynamic(() => import("./interactive-technical-chart").then(module => module.InteractiveTechnicalChart), { ssr: false });
type Receipt = { journal_id: string; created_at: string; snapshot_as_of: string; price_basis: string; interval: string; cutoff: string | null };
type Saved = Receipt & { snapshot: InteractiveTechnicalScene; drawings: UserChartDrawing[] };
type Read = { items: Receipt[]; partial: boolean; has_more: boolean } | { version: Saved };

function validReceipt(row: Receipt, bound: string) {
  return row && typeof row.journal_id === "string" && typeof row.price_basis === "string" && ["1d", "1w"].includes(row.interval)
    && withinCutoff(row.created_at, bound) && withinCutoff(row.snapshot_as_of, row.created_at)
    && (row.cutoff === null || withinCutoff(row.cutoff, row.snapshot_as_of));
}

function ArchivedScene({ version, decision, fills, window }: { version: Saved; decision: ProcessDecision; fills: ProcessActivity[]; window: ReplayWindow }) {
  const { markers, rows } = useMemo(() => archiveEvents(version.snapshot, decision, fills, window, version.cutoff), [version, decision, fills, window]);
  return <>
    <p>已保存 {formatDate(version.created_at)} · 数据源快照 {formatDate(version.snapshot_as_of)} · {displayCode(version.price_basis)} · {version.interval}</p>
    <p>来源 {(version.snapshot.sources ?? []).map(source => source.name).join(", ") || "不可用"} · 获取时间 {formatDate(version.snapshot.fetched_at)} · 保存的显示截止 {version.cutoff ? formatDate(version.cutoff) : "完整快照"}</p>
    <Chart scene={version.snapshot} initialDrawings={version.drawings} initialCutoff={version.cutoff} archivedMarkers={markers} />
    <p>标签标注了交易所交易日。列表显示了原始货币的成交价格记录。日线图表无法建立日内订单或相应的成交价尺度。</p>
    <ul>{rows.map(row => <li key={row.key}>{row.label === "BUY" ? "买入" : row.label === "SELL" ? "卖出" : row.label} · {formatDate(row.time)}{row.label !== "决策" && ` · ${row.price ?? "价格或货币不可用"}`} · {row.gap ?? `交易日 ${row.date}`}</li>)}</ul>
  </>;
}

function ArchiveRead({ scope, decision, fills, pick, page }: {
  scope: ArchiveScope; decision: ProcessDecision; fills: ProcessActivity[]; pick: (id: string | null) => void; page: (offset: number) => void;
}) {
  const [result, setResult] = useState<Read | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const body = JSON.stringify(scope);
  useEffect(() => {
    const ctl = new AbortController();
    const expected: ArchiveScope = JSON.parse(body);
    setFailed(false); setResult(null);
    void (async () => {
      const response = await authenticatedFetch("/api/chart-drawings/decision-archive/read", {
        method: "POST", body, signal: ctl.signal, headers: { "Content-Type": "application/json" },
      });
      if (!response.ok) throw new Error();
      const data = asObject((await response.json()).data);
      const bound = String(expected.window === "cutoff" ? data.cutoff : data.as_of);
      if (!sameArchive(data.scope, expected) || !withinCutoff(data.cutoff, data.as_of)
        || historicalTime(data.as_of) !== historicalTime(expected.through)
        || historicalTime(data.cutoff) !== historicalTime(decision.decided_at)) throw new Error();
      let result: Read;
      if (expected.journal_id) {
        const v = data.version as Saved;
        if (!validReceipt(v, bound) || v.journal_id !== expected.journal_id || v.snapshot?.instrument_id !== expected.instrument_id
          || historicalTime(v.snapshot.as_of) !== historicalTime(v.snapshot_as_of) || !withinCutoff(v.snapshot.fetched_at, v.created_at)
          || v.snapshot.bars_interval !== v.interval || v.snapshot.price_basis !== v.price_basis || !Array.isArray(v.drawings)
          || !Array.isArray(v.snapshot.timeframes) || !v.snapshot.timeframes.some(frame => frame.interval === v.interval)
          || !Array.isArray(v.snapshot.bars) || !v.snapshot.bars.length || !v.snapshot.bars.every(bar => withinCutoff(bar.timestamp, v.snapshot_as_of))) throw new Error();
        result = { version: v };
      } else {
        if (!Array.isArray(data.items) || data.items.length > 10 || !data.items.every(row => validReceipt(row, bound))
          || typeof data.partial !== "boolean" || typeof data.has_more !== "boolean") throw new Error();
        result = { items: data.items, partial: data.partial, has_more: data.has_more };
      }
      if (!ctl.signal.aborted) setResult(result);
    })().catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [body, decision.decided_at, retry]);
  return <div aria-live="polite">
    {scope.journal_id && <Button autoFocus onClick={() => pick(null)}>返回已保存版本</Button>}
    {failed ? <><ErrorNote>该决策及期间的归档无法验证。</ErrorNote><Button onClick={() => setRetry(value => value + 1)}>重试归档读取</Button></>
      : !result ? <p>正在读取保存的图表…</p> : "version" in result ? <ArchivedScene version={result.version} decision={decision} fills={fills} window={scope.window} /> : <>
        {result.items.length === 0 && <Empty>所选期间此页面无已验证的保存版本。</Empty>}
        {result.items.map(item => <p key={item.journal_id}><Button wrap onClick={() => pick(item.journal_id)}>打开 {item.interval} 图表 · {formatDate(item.created_at)}</Button> · {displayCode(item.price_basis)} · {item.journal_id}</p>)}
        {result.partial && <p>部分存储版本无法验证。</p>}
        {(scope.offset > 0 || result.has_more) && <Paginator offset={scope.offset} step={10} hasMore={result.has_more && scope.offset < 10000} onOffsetChange={page} />}
      </>}
  </div>;
}

export function DecisionChartArchive({ decision, fills, window, plan, readAt }: {
  decision: ProcessDecision; fills: ProcessActivity[]; window: ReplayWindow; plan: HistoricalPlan | null; readAt: string;
}) {
  const [library, setLibrary] = useState<ArchiveScope["library"]>("subject");
  const [observation, setObservation] = useState("");
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const returnTarget = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!selected) {
      returnTarget.current?.focus();
      returnTarget.current = null;
    }
  }, [selected]);
  const primary = decision.primary_instrument_id;
  if (!primary) return null;
  const observations = [...new Set((plan?.conditions ?? []).flatMap(condition =>
    condition.instrument_id && condition.instrument_id !== primary ? [condition.instrument_id] : []))];
  const observing = observations.includes(observation);
  const instrument = observing ? observation : primary;
  const scope: ArchiveScope = { subject_id: decision.subject_id, decision_id: decision.decision_id, instrument_id: instrument, library: observing ? "instrument" : library, window, offset, journal_id: null, through: readAt };
  function pick(id: string | null) {
    if (id) returnTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelected(id);
  }
  return <Disclosure title="已保存图表" variant="compact">
    <p>{instrument} · 这些版本可供对比。仅凭保存的图表并不能证明其影响了此决策。</p>
    {observations.length > 0 && <FormField label="图表标的"><Select value={observing ? observation : ""} onChange={event => {
      setObservation(event.target.value); setOffset(0); setSelected(null); setOpen(false);
    }}><option value="">决策标的 · {primary}</option>{observations.map(id => <option key={id} value={id}>计划观察 · {id}</option>)}</Select></FormField>}
    {observing ? <p>此图展示交易计划第 {plan?.version} 版的观察标的，价格刻度对应 {observation}。</p>
    : <FormField label="图表库"><Select value={library} onChange={event => {
      setLibrary(event.target.value as ArchiveScope["library"]); setOffset(0); setSelected(null); setOpen(false);
    }}><option value="subject">该研究标的</option><option value="instrument">仅标的图表</option></Select></FormField>}
    {open && (!observation || observing) ? <>
      <div hidden={selected !== null}>
        <ArchiveRead key={JSON.stringify(scope)} scope={scope} decision={decision} fills={fills} pick={pick} page={setOffset} />
      </div>
      {selected && <ArchiveRead key={selected} scope={{ ...scope, journal_id: selected }} decision={decision} fills={fills} pick={pick} page={setOffset} />}
    </>
      : <Button onClick={() => {
        if (observation && !observing) { setObservation(""); setOffset(0); setSelected(null); }
        setOpen(true);
      }}>读取保存的图表</Button>}
  </Disclosure>;
}
