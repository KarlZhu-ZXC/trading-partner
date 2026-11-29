"use client";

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
    <p>Saved {formatDate(version.created_at)} · Source snapshot {formatDate(version.snapshot_as_of)} · {version.price_basis} · {version.interval}</p>
    <p>Source {(version.snapshot.sources ?? []).map(source => source.name).join(", ") || "unavailable"} · Retrieved {formatDate(version.snapshot.fetched_at)} · Saved display cutoff {version.cutoff ? formatDate(version.cutoff) : "whole snapshot"}</p>
    <Chart scene={version.snapshot} initialDrawings={version.drawings} initialCutoff={version.cutoff} archivedMarkers={markers} />
    <p>Labels locate exchange trading days. The list gives recorded fill prices in their original currencies. Day bars cannot establish intraday order or a comparable fill-price scale.</p>
    <ul>{rows.map(row => <li key={row.key}>{row.label} · {formatDate(row.time)}{row.label !== "Decision" && ` · ${row.price ?? "Price or currency unavailable"}`} · {row.gap ?? `Trading day ${row.date}`}</li>)}</ul>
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
    {scope.journal_id && <Button autoFocus onClick={() => pick(null)}>Back to Saved Versions</Button>}
    {failed ? <><ErrorNote>The archive could not be verified for this Decision and period.</ErrorNote><Button onClick={() => setRetry(value => value + 1)}>Retry Archive Read</Button></>
      : !result ? <p>Reading saved charts…</p> : "version" in result ? <ArchivedScene version={result.version} decision={decision} fills={fills} window={scope.window} /> : <>
        {result.items.length === 0 && <Empty>No verified saved version on this page for the selected period.</Empty>}
        {result.items.map(item => <p key={item.journal_id}><Button wrap onClick={() => pick(item.journal_id)}>Open {item.interval} Chart · {formatDate(item.created_at)}</Button> · {item.price_basis} · {item.journal_id}</p>)}
        {result.partial && <p>Some stored versions could not be verified.</p>}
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
  return <Disclosure title="Saved Charts" variant="compact">
    <p>{instrument} · These versions are available for comparison. A saved chart alone does not establish that it informed this Decision.</p>
    {observations.length > 0 && <FormField label="Chart Instrument"><Select value={observing ? observation : ""} onChange={event => {
      setObservation(event.target.value); setOffset(0); setSelected(null); setOpen(false);
    }}><option value="">Decision Instrument · {primary}</option>{observations.map(id => <option key={id} value={id}>Plan Observation · {id}</option>)}</Select></FormField>}
    {observing ? <p>Instrument-only charts for the observation in Plan v{plan?.version}. The price scale belongs to {observation}.</p>
    : <FormField label="Chart Library"><Select value={library} onChange={event => {
      setLibrary(event.target.value as ArchiveScope["library"]); setOffset(0); setSelected(null); setOpen(false);
    }}><option value="subject">This Research Subject</option><option value="instrument">Instrument-only charts</option></Select></FormField>}
    {open && (!observation || observing) ? <>
      <div hidden={selected !== null}>
        <ArchiveRead key={JSON.stringify(scope)} scope={scope} decision={decision} fills={fills} pick={pick} page={setOffset} />
      </div>
      {selected && <ArchiveRead key={selected} scope={{ ...scope, journal_id: selected }} decision={decision} fills={fills} pick={pick} page={setOffset} />}
    </>
      : <Button onClick={() => {
        if (observation && !observing) { setObservation(""); setOffset(0); setSelected(null); }
        setOpen(true);
      }}>Read Saved Charts</Button>}
  </Disclosure>;
}
