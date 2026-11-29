"use client";

import { useEffect, useRef, useState } from "react";
import { postApi, useApi } from "../lib/api";
import { canvasFingerprint, type DrawingCanvas } from "../lib/chart-drawings";
import { CardTrigger, ActionButton, Button, Card, ErrorNote, FieldLabel, Textarea } from "./ui";
import styles from "../styles/technical-chart.module.css";

export type ChartVersionReceipt = {
  journal_id: string; created_at: string; parent_journal_id: string | null;
  drawing_count: number; interval: string; snapshot_as_of: string; price_basis: string; cutoff: string | null;
};
type SavePayload = {
  instrument_id: string; subject_id: string | null; preparation_id: string;
  drawings: DrawingCanvas["drawings"]; cutoff: string | null; parent_journal_id: string | null;
  confirmed: true; authorization_note: string; idempotency_key: string;
};

export function chartScopeQuery(instrument: string, subject: string): string {
  const query = new URLSearchParams({ instrument_id: instrument });
  if (subject) query.set("subject_id", subject);
  return query.toString();
}

export function ChartDrawingVersions({ instrument, subject, preparationId, expiresAt, parentId, canvas, dirty, onSaved, onOpen, onFormDirty }: {
  instrument: string; subject: string; preparationId: string | null; expiresAt: string | null;
  parentId: string | null; canvas: DrawingCanvas; dirty: boolean;
  onSaved: (receipt: ChartVersionReceipt, fingerprint: string) => void;
  onOpen: (journalId: string) => void; onFormDirty: (dirty: boolean) => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [offset, setOffset] = useState(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ChartVersionReceipt | null>(null);
  const [pending, setPending] = useState<SavePayload | null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { onFormDirty(Boolean(note.trim() || pending || busy)); }, [note, pending, busy, onFormDirty]);
  const history = useApi<{ data: { items: ChartVersionReceipt[]; has_more: boolean } }>(
    `/api/chart-drawings/versions?${chartScopeQuery(instrument, subject)}&limit=20&offset=${offset}`,
    { enabled: showHistory && Boolean(instrument) },
  );
  async function save() {
    if (busy || !preparationId || (!pending && (canvas.error || !note.trim()))) return;
    const payload: SavePayload = pending ?? {
      instrument_id: instrument, subject_id: subject || null, preparation_id: preparationId,
      drawings: canvas.drawings, cutoff: canvas.cutoff, parent_journal_id: parentId,
      confirmed: true, authorization_note: note.trim(), idempotency_key: `chart:${crypto.randomUUID()}`,
    };
    setPending(payload); setBusy(true); setError(null);
    try {
      const result = await postApi<{ data: ChartVersionReceipt }>("/api/chart-drawings/versions", payload);
      if (!active.current) return;
      setReceipt(result.data); setPending(null); setNote("");
      onSaved(result.data, canvasFingerprint(payload));
      history.refresh();
    } catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "Save unavailable. Retry the same version."); }
    finally { if (active.current) setBusy(false); }
  }
  return <Card kicker="USER DRAWINGS" title="Drawing Versions">
    <p>Save appends a Journal note containing your drawings and their original source snapshot. Opening a saved version reads local history; Open Chart retrieves a new source snapshot and starts a new canvas.</p>
    <p>{subject ? "Research Subject scope" : "Instrument-only scope"} · {instrument || "Choose an Instrument"}</p>
    {preparationId && <>
      <p>{parentId ? `Editing saved version ${parentId}. A new save preserves its parent.` : "New canvas."} {dirty ? "Unsaved drawing changes." : "Canvas matches its opened state."}</p>
      <p>Snapshot preparation expires at {expiresAt ?? "unknown"}. An empty canvas can be saved to record a cleared version.</p>
      <label><FieldLabel required>Save Reason</FieldLabel><Textarea required aria-required="true" maxLength={500} value={note} disabled={busy || Boolean(pending)} onChange={(event) => setNote(event.target.value)} placeholder="What should this drawing version preserve?" /></label>
      <ErrorNote>{canvas.error}</ErrorNote>
      {pending && <p>The previous result is unresolved. Retry checks the exact same save; newer drawing changes stay unsaved.</p>}
      <ActionButton busy={busy} disabled={!pending && (Boolean(canvas.error) || !note.trim())} onClick={() => { void save(); }}>{pending ? "Retry Same Save" : "Save Drawing Version"}</ActionButton>
      {receipt && <p role="status">Saved {receipt.drawing_count} drawings · {receipt.created_at} · {receipt.journal_id}</p>}
    </>}
    <ErrorNote>{error}</ErrorNote>
    <div className={styles.toolbar}><Button disabled={!instrument} onClick={() => { setShowHistory(true); history.refresh(); }}>Read Saved Versions</Button></div>
    {showHistory && (history.loading ? <p>Loading local versions…</p> : history.error ? <ErrorNote>{history.error}</ErrorNote> : <>
      {!history.data?.data?.items?.length && <p>No saved drawing versions in this exact scope.</p>}
      {history.data?.data?.items?.map((item) => <CardTrigger key={item.journal_id} aria-label={`Open Version ${item.created_at}`} onClick={() => onOpen(item.journal_id)}>
        <strong>{item.created_at} · {item.drawing_count} drawings · {item.interval} · {item.price_basis} · Snapshot {item.snapshot_as_of} · Cutoff {item.cutoff ?? "none"}</strong>
        {item.parent_journal_id && <small>Parent: {item.parent_journal_id}</small>}
      </CardTrigger>)}
      <div className={styles.toolbar}>
        <Button disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - 20))}>Previous Versions</Button>
        <Button disabled={!history.data?.data?.has_more} onClick={() => setOffset((value) => value + 20)}>Older Versions</Button>
      </div>
    </>)}
  </Card>;
}
