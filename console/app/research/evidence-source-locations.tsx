"use client";

import { useEffect, useRef, useState } from "react";
import { ActionGroup, Button, DescriptionList, ErrorNote, formatDate } from "../components/ui";
import { sendJsonMethod } from "../lib/api";
import { sourceReadScopeKey, type SourceReadScope } from "../lib/research-source-reader";
import { parseLocationSelection, parseSourceLocationList, parseSourceLocationPage, sourceLocationLabel, sourceLocationRequest, sourceLocatorKey, type SourceLocationList, type SourceLocationPage, type SourceLocationSelection } from "../lib/research-source-locations";
import styles from "../styles/evidence-source-reader.module.css";

export function SavedEvidenceLocation({ subjectId, source, locator, asOf }: { subjectId: string; source: SourceReadScope["source"]; locator: unknown; asOf: unknown }) {
  let selection: SourceLocationSelection | null;
  try { selection = parseLocationSelection(locator, asOf, source.kind); }
  catch { return <ErrorNote role="status">The saved location or its review cutoff is unavailable. The saved association is retained; no replacement source is inferred.</ErrorNote>; }
  if (!selection) return <p className="muted">Reference scope: whole source.</p>;
  const scope = { subjectId, source, asOf: selection.asOf };
  return <section className={styles.reader} aria-label="Selected Source Location">
    <DescriptionList columns={2} items={[{ label: "Reference Scope", value: sourceLocationLabel(selection.locator) }, { label: "Location Review Cutoff", value: formatDate(selection.asOf) }]} />
    <ExactLocationReader key={`${sourceReadScopeKey(scope)}:${sourceLocatorKey(selection.locator)}`} scope={scope} selection={selection} />
  </section>;
}

function ExactLocationReader({ scope, selection }: { scope: SourceReadScope; selection: SourceLocationSelection }) {
  const [page, setPage] = useState<SourceLocationPage | null>(null);
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<number[]>([]);
  const controller = useRef<AbortController | null>(null), sequence = useRef(0);
  const pending = useRef({ offset: 0, history: [] as number[] });
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);
  async function read(offset: number, previous: number[]) {
    controller.current?.abort(); const request = new AbortController(); controller.current = request; const serial = ++sequence.current;
    pending.current = { offset, history: previous }; setPage(null); setError(false); setBusy(true);
    try {
      const response = await sendJsonMethod(`/api/research/${encodeURIComponent(scope.subjectId)}/evidence-location`, "POST", { ...sourceLocationRequest(scope), source_locator: selection.locator, text_offset: offset }, request.signal);
      const next = parseSourceLocationPage(response, scope, selection.locator, offset);
      if (serial === sequence.current && !request.signal.aborted) { setPage(next); setHistory(previous); }
    } catch { if (serial === sequence.current && !request.signal.aborted) setError(true); }
    finally { if (serial === sequence.current) setBusy(false); }
  }
  function close() { sequence.current += 1; controller.current?.abort(); setPage(null); setError(false); setBusy(false); setHistory([]); }
  return <div className={styles.reader}>
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" onClick={() => void read(0, [])}>Read Selected Field</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>Close Field</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current.offset, pending.current.history)}>Retry Field Read</Button>}
    </ActionGroup>
    {busy && <p role="status">Reading the exact saved field…</p>}
    {error && <ErrorNote role="alert">This exact field is unavailable or its fingerprint no longer matches. Your selection, draft and saved links are retained.</ErrorNote>}
    {page && <>
      <DescriptionList columns={2} items={[{ label: "Passage", value: page.label }, { label: "Read Cutoff", value: formatDate(scope.asOf) }, { label: "Author / Speaker", value: page.author ?? "Unavailable" }, ...(page.recordedBy ? [{ label: "Recorded by (Not Source Author)", value: page.recordedBy }] : [])]} />
      <pre className={styles.text}>{page.text || "This stored field is empty."}</pre>
      <p className="muted">Reading does not select or confirm a link. Paging offsets refer to redacted display text, not the saved location.</p>
      {page.redacted && <p role="status">Sensitive values and URLs were redacted before paging.</p>}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}><Button type="button" disabled={!history.length} onClick={() => void read(history[history.length - 1], history.slice(0, -1))}>Previous Field Passage</Button><Button type="button" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && void read(page.nextOffset, [...history, page.offset])}>Next Field Passage</Button></ActionGroup>
    </>}
  </div>;
}

export function EvidenceLocationPicker(props: SourceReadScope & { onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean }) {
  return <LocationCatalog key={sourceReadScopeKey(props)} {...props} />;
}
function LocationCatalog({ onSelectLocation, disabled, ...scope }: SourceReadScope & { onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean }) {
  const [page, setPage] = useState<SourceLocationList | null>(null), [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null), sequence = useRef(0), pending = useRef(0);
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);
  async function read(offset: number) {
    controller.current?.abort(); const request = new AbortController(); controller.current = request; const serial = ++sequence.current;
    pending.current = offset; setPage(null); setError(false); setBusy(true);
    try {
      const response = await sendJsonMethod(`/api/research/${encodeURIComponent(scope.subjectId)}/evidence-locations`, "POST", { ...sourceLocationRequest(scope), offset, limit: 20 }, request.signal);
      const next = parseSourceLocationList(response, scope, offset);
      if (serial === sequence.current && !request.signal.aborted) setPage(next);
    } catch { if (serial === sequence.current && !request.signal.aborted) setError(true); }
    finally { if (serial === sequence.current) setBusy(false); }
  }
  function close() { sequence.current += 1; controller.current?.abort(); setPage(null); setError(false); setBusy(false); }
  return <section className={styles.reader} aria-label="Source Fields">
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" disabled={!scope.asOf} onClick={() => void read(0)}>Inspect Source Fields</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>Close Source Fields</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current)}>Retry Source Fields</Button>}
    </ActionGroup>
    {busy && <p role="status">Reading available source fields…</p>}
    {error && <ErrorNote role="alert">Source fields could not be read in this exact scope. Your existing selection and draft are retained.</ErrorNote>}
    {page && <>
      <p className="muted">This bounded catalog lists available original blocks or fields at {formatDate(scope.asOf)}. Reading alone does not select a field. Whole-source references remain available.</p>
      {!page.items.length && <p>No selectable fields are available in this source catalog.</p>}
      {page.items.map((item) => <article className={styles.reader} key={sourceLocatorKey(item.locator)} aria-label={item.label}>
        <strong>{item.label}</strong><pre className={styles.text}>{item.preview || "Empty field"}</pre>
        <DescriptionList columns={2} items={[{ label: "Author / Speaker", value: item.author ?? "Unavailable" }, ...(item.recordedBy ? [{ label: "Recorded by (Not Source Author)", value: item.recordedBy }] : [])]} />
        {item.warnings.length > 0 && <ul>{item.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        <ExactLocationReader scope={scope} selection={{ locator: item.locator, asOf: scope.asOf }} />
        {onSelectLocation && <Button type="button" disabled={disabled} onClick={() => onSelectLocation({ locator: item.locator, asOf: scope.asOf })}>Use This Field</Button>}
      </article>)}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}><Button type="button" disabled={page.offset === 0} onClick={() => void read(Math.max(0, page.offset - 20))}>Previous Fields</Button><Button type="button" disabled={!page.hasMore} onClick={() => void read(page.offset + 20)}>Next Fields</Button></ActionGroup>
    </>}
  </section>;
}
