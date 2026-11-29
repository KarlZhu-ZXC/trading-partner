"use client";

import { useEffect, useRef, useState } from "react";
import { ActionGroup, Button, DescriptionList, ErrorNote, formatDate } from "../components/ui";
import { getJson } from "../lib/api";
import { parseSourceReadPage, sourceReadScopeKey, sourceReadUrl, type SourcePagePosition, type SourceReadPage, type SourceReadScope } from "../lib/research-source-reader";
import { EvidenceLocationPicker } from "./evidence-source-locations";
import type { SourceLocationSelection } from "../lib/research-source-locations";
import styles from "../styles/evidence-source-reader.module.css";

export function EvidenceSourceReader({ showLocations = true, ...props }: SourceReadScope & {
  onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean; showLocations?: boolean;
}) {
  return <><ExactSourceReader key={sourceReadScopeKey(props)} {...props} />{showLocations && <EvidenceLocationPicker {...props} />}</>;
}

function ExactSourceReader(scope: SourceReadScope) {
  const [page, setPage] = useState<SourceReadPage | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<SourcePagePosition[]>([]);
  const pending = useRef<{ position: SourcePagePosition; history: SourcePagePosition[] }>({ position: { block: 0, offset: 0 }, history: [] });
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);

  async function read(position: SourcePagePosition, previous: SourcePagePosition[]) {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    const serial = ++sequence.current;
    pending.current = { position, history: previous };
    setPage(null); setError(false); setBusy(true);
    try {
      const value = await getJson(sourceReadUrl(scope, position), request.signal);
      const next = parseSourceReadPage(value, scope, position);
      if (serial !== sequence.current) return;
      setPage(next); setHistory(previous);
    } catch {
      if (serial === sequence.current && !request.signal.aborted) setError(true);
    } finally { if (serial === sequence.current) setBusy(false); }
  }

  function close() {
    sequence.current += 1; controller.current?.abort();
    setPage(null); setError(false); setBusy(false); setHistory([]);
  }

  return <section className={styles.reader} aria-label="Exact Source Reader">
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" disabled={!scope.asOf} onClick={() => void read({ block: 0, offset: 0 }, [])}>Read Source</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>Close Source</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current.position, pending.current.history)}>Retry Source Read</Button>}
    </ActionGroup>
    {busy && <p role="status">Reading the exact stored source passage…</p>}
    {error && <ErrorNote role="alert">This exact passage is unavailable or changed scope. Your draft and saved links are retained. Retry the read or refresh the source list.</ErrorNote>}
    {page && <>
      <DescriptionList columns={2} items={[
        { label: "Source", value: page.title }, { label: "Provenance", value: page.origin },
        { label: "Author / Speaker", value: [page.author ?? "Unavailable", page.speakerLabel].filter(Boolean).join(" · ") },
        ...(page.recordedBy ? [{ label: "Recorded by (Not Source Author)", value: page.recordedBy }] : []),
        { label: "Fact Time", value: formatDate(page.factAt) }, { label: "Recorded Time", value: formatDate(page.recordedAt) },
        { label: "Read Cutoff", value: formatDate(scope.asOf) },
        { label: "Exact Source", value: [scope.source.kind, scope.source.source_id, scope.source.monitor_id, scope.source.rule_code].filter(Boolean).join(" · ") },
        { label: "Passage", value: `${page.label} · block ${page.position.block + 1}/${page.blockCount} · offset ${page.position.offset}` },
        ...(page.sectionDate ? [{ label: "Source Section Date", value: page.sectionDate }] : []),
      ]} />
      <pre className={styles.text}>{page.text || "This stored passage is empty."}</pre>
      <p className="muted">Offsets refer to displayed text after redaction. Reading preserves your draft and does not confirm an association.</p>
      {page.redacted && <p role="status">Sensitive values and URLs were redacted before paging.</p>}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}>
        <Button type="button" disabled={history.length === 0} onClick={() => void read(history[history.length - 1], history.slice(0, -1))}>Previous Passage</Button>
        <Button type="button" disabled={!page.next} onClick={() => page.next && void read(page.next, [...history, page.position])}>Next Passage</Button>
      </ActionGroup>
    </>}
  </section>;
}
