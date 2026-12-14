"use client";

import { useEffect, useRef, useState } from "react";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { postApi } from "../lib/api";
import { asRecord } from "../lib/coerce";
import type { ExecutionDecision } from "../lib/execution-review";
import { discardUnreadableReceipt, journalReceiptRequest, matchesObservationClosure, observationClosureRequest, pendingReceipt, releaseJournalRequest, verifyJournalReceipt, type JournalObservationClosure, type PendingReceipt, type ReceiptKind, type VerifiedJournalReceipt } from "../lib/journal-receipt";
import { Button, Card, ErrorNote, LinkButton } from "../components/ui";

type ReviewFills = (decision: ExecutionDecision) => void;

export async function closeJournalObservation(closure: JournalObservationClosure) {
  const response = await postApi<{ data: unknown }>(
    `/api/observation-reviews/${encodeURIComponent(closure.reviewId)}`, observationClosureRequest(closure),
  );
  if (!matchesObservationClosure(closure, asRecord(response?.data))) throw new Error("观察复核回执不匹配。");
}

function Receipt({ marker, onClose, onReviewFills, onObservationClosed }: { marker: PendingReceipt; onClose: () => void; onReviewFills: ReviewFills; onObservationClosed: () => void }) {
  const [status, setStatus] = useState<"loading" | "missing" | "failed">("loading");
  const [saved, setSaved] = useState<VerifiedJournalReceipt | null>(null);
  const [retry, setRetry] = useState(0);
  const [closureError, setClosureError] = useState(false);
  const [busy, setBusy] = useState(false);
  const closing = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    setClosureError(false);
    void postApi<Record<string, unknown>>("/api/investment-process/receipts/read", journalReceiptRequest(marker), { signal: controller.signal }).then(async response => {
      const receipt = await verifyJournalReceipt(marker, response);
      if (controller.signal.aborted) return;
      setSaved(receipt);
      const observation = receipt?.observation;
      if (receipt && (!observation || observation === "RECORDED"
        || (typeof observation === "object" && "linkedDecisionId" in observation))) releaseJournalRequest(marker.kind, marker.id);
      setStatus("missing");
    }).catch(() => { if (!controller.signal.aborted) setStatus("failed"); });
    return () => controller.abort();
  }, [marker, retry]);
  const observation = saved?.observation;
  const closure = typeof observation === "object" && "reviewId" in observation ? observation : null;
  const linkedDecision = typeof observation === "object" && "linkedDecisionId" in observation ? observation.linkedDecisionId : null;
  async function finishObservation() {
    if (!saved || !closure || status === "failed" || closing.current) return;
    closing.current = true;
    setBusy(true);
    setClosureError(false);
    try {
      await closeJournalObservation(closure);
      releaseJournalRequest(marker.kind, marker.id);
      setSaved({ ...saved, observation: "RECORDED" });
      onObservationClosed();
    } catch {
      setClosureError(true);
    } finally {
      closing.current = false;
      setBusy(false);
    }
  }
  const waiting = status === "loading" || busy;
  const clearMarker = () => {
    if (window.confirm("检查保存的历史后，清除此恢复标记？")) {
      releaseJournalRequest(marker.kind, marker.id); onClose();
    }
  };
  return <section aria-label={`已恢复的${marker.kind === "decision" ? "决策" : "执行复核"}请求`}>
    <h3>{marker.kind === "decision" ? "决策" : "执行复核"}</h3>
    {saved ? <>
      <p role="status">已核对保存记录 · {saved.id}</p>
      {saved.anchor.kind === "activity" && <p>成交显示其当前记录的关系。</p>}
      <InvestmentProcessEntry anchor={saved.anchor} />
      {saved.execution && <LinkButton href="#execution" onClick={() => onReviewFills(saved.execution!)}>复核相关成交</LinkButton>}
      {observation === "RECORDED" && <p role="status">观察复核已确认。</p>}
      {observation === "UNVERIFIED" && <ErrorNote>原始观察复核版本无法验证。请打开已保存的决策以检查其来源。</ErrorNote>}
      {status === "failed" && <ErrorNote>无法检查最新的复核状态。请再次检查原始回执。</ErrorNote>}
      {linkedDecision && saved.anchor.kind === "decision" && <>
        <p role="status">该观察项已有一个确认的复核。</p>
        {linkedDecision !== saved.id && <InvestmentProcessEntry viewLabel="打开复核的关联决策"
          anchor={{ ...saved.anchor, decision_id: linkedDecision }} />}
      </>}
      {closureError && <ErrorNote>回执验证失败，请重新检查原始回执。</ErrorNote>}
      {closure && <Button disabled={waiting || status === "failed"} onClick={() => { void finishObservation(); }}>完成观察复核</Button>}
      {closure || observation === "UNVERIFIED" ? <>
        <Button disabled={waiting} onClick={() => setRetry(value => value + 1)}>核对原始回执</Button>
        {observation === "UNVERIFIED" && <Button disabled={waiting} onClick={clearMarker}>清除恢复标记</Button>}
      </> : <Button disabled={waiting} onClick={onClose}>取消回执</Button>}
    </> : <>
      {status === "loading" && <p role="status">正在检查原始请求回执…</p>}
      {status === "failed" && <ErrorNote>回执无法验证。原始请求可能已成功。</ErrorNote>}
      {status === "missing" && <p role="status">原始请求目前尚无保存的回执，请再次检查或查看其保存历史。</p>}
      <Button disabled={status === "loading"} onClick={() => setRetry(value => value + 1)}>核对原始回执</Button>
      {status === "missing" && <Button onClick={clearMarker}>清除恢复标记</Button>}
    </>}
  </section>;
}

export function JournalReceiptRecovery({ activeMarker, onReviewFills, onObservationClosed }: { activeMarker: PendingReceipt | null; onReviewFills: ReviewFills; onObservationClosed: () => void }) {
  const [markers, setMarkers] = useState<PendingReceipt[]>([]);
  const [unreadable, setUnreadable] = useState<ReceiptKind[]>([]);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const found: PendingReceipt[] = [], invalid: ReceiptKind[] = [];
    for (const kind of ["decision", "execution"] as const) {
      try { const item = pendingReceipt(kind); if (item) found.push(item); }
      catch { invalid.push(kind); }
    }
    setMarkers(found); setUnreadable(invalid);
  }, []);
  useEffect(() => {
    if (activeMarker) setMarkers(previous => [...previous.filter(item => item.kind !== activeMarker.kind), activeMarker]);
  }, [activeMarker]);
  if (!markers.length && !unreadable.length) return null;
  return <Card title="日志保存恢复">
    {unreadable.map(kind => <div key={kind}><ErrorNote>无法读取{kind === "decision" ? "决策" : "执行复核"}恢复标记，请在再次写入前检查保存历史。</ErrorNote>
      <Button onClick={() => {
        if (window.confirm("检查保存的历史记录后，是否清除此不可读的标记？") && discardUnreadableReceipt(kind)) setUnreadable(previous => previous.filter(item => item !== kind));
      }}>清除不可读内容 {kind === "decision" ? "决策" : "执行"} 标记</Button></div>)}
    {markers.map(marker => <Receipt key={marker.id} marker={marker} onReviewFills={onReviewFills} onObservationClosed={onObservationClosed} onClose={() => setMarkers(previous => previous.filter(item => item.id !== marker.id))} />)}
  </Card>;
}
