"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { postApi, useApi } from "../lib/api";
import { canvasFingerprint, type DrawingCanvas } from "../lib/chart-drawings";
import { CardTrigger, ActionButton, Button, Card, ErrorNote, FieldLabel, FormActions, Textarea } from "./ui";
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
    } catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "保存结果暂时无法核实，请重试原请求。"); }
    finally { if (active.current) setBusy(false); }
  }
  return <Card kicker={subject ? "当前研究档案" : "当前标的"} title="画线版本"
    action={<ActionButton busy={showHistory && history.loading} busyLabel="读取中…" disabled={!instrument}
      onClick={() => { setShowHistory(true); history.refresh(); }}>读取本地版本</ActionButton>}>
    <div className={styles.versions}>
      <p className={styles.help}>{instrument || "请先填写标的代码"} · 本地版本保留原始行情和画线，打开时不会请求新行情。</p>
      {preparationId && <>
        <div className={styles.source}>
          <strong>{dirty ? "有未保存的修改" : "画布与已打开的版本一致"}</strong>
          <span>{parentId ? "基于 " + parentId + " 另存新版本" : "新画布"}</span>
          <span>快照保存有效期至 {expiresAt ?? "未知"}</span>
        </div>
        <label><FieldLabel required>保存理由</FieldLabel>
          <Textarea required aria-required="true" maxLength={500} value={note} disabled={busy || Boolean(pending)}
            onChange={event => setNote(event.target.value)} placeholder="记录想保留的线条、位置或清空原因" />
        </label>
        <ErrorNote>{canvas.error}</ErrorNote>
        {pending && !busy && <p role="status">上次保存结果待核对。重试沿用原请求，之后的画线改动仍需另存。</p>}
        <div className={styles.save}>
          <span className={styles.help}>保存会在日志中追加快照和画线。空画布也可保存，已有版本会保留。</span>
          <FormActions>
            <ActionButton primary busy={busy} busyLabel="保存中…" disabled={!pending && (Boolean(canvas.error) || !note.trim())}
              onClick={() => { void save(); }}>{pending ? "重试原保存请求" : "保存画线版本"}</ActionButton>
          </FormActions>
        </div>
        {receipt && <p role="status">已保存 {receipt.drawing_count} 个图形 · {receipt.created_at} · {receipt.journal_id}</p>}
      </>}
      <ErrorNote>{error}</ErrorNote>
      {showHistory && (history.loading ? <p>正在读取本地版本…</p> : history.error ? <ErrorNote>{history.error}</ErrorNote> : <>
        {!history.data?.data?.items?.length && <p role="status">当前范围内暂无已存画线版本。</p>}
        {history.data?.data?.items?.map(item => <CardTrigger key={item.journal_id} aria-label={`打开版本 ${item.created_at}`} onClick={() => onOpen(item.journal_id)}>
          <span className={styles.versionRow}>
            <strong>{item.created_at}</strong><span>{item.drawing_count} 个图形 · {item.interval}</span>
            <small>快照 {item.snapshot_as_of} · 截止 {item.cutoff ?? "完整区间"}</small>
            <small>{displayCode(item.price_basis)}</small>
          </span>
          {item.parent_journal_id && <small>父版本 {item.parent_journal_id}</small>}
        </CardTrigger>)}
        {(offset > 0 || history.data?.data?.has_more) && <div className={styles.tools}>
          <Button disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - 20))}>较新版本</Button>
          <Button disabled={!history.data?.data?.has_more} onClick={() => setOffset(value => value + 20)}>更早版本</Button>
        </div>}
      </>)}
    </div>
  </Card>;
}
