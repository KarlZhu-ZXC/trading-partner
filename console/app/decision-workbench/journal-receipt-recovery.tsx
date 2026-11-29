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
  if (!matchesObservationClosure(closure, asRecord(response?.data))) throw new Error("Observation review receipt did not match.");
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
    if (window.confirm("Clear this recovery marker after checking saved history?")) {
      releaseJournalRequest(marker.kind, marker.id); onClose();
    }
  };
  return <section aria-label={`Recovered ${marker.kind} request`}>
    <h3>{marker.kind === "decision" ? "Decision" : "Execution Review"}</h3>
    {saved ? <>
      <p role="status">Saved record verified · {saved.id}</p>
      {saved.anchor.kind === "activity" && <p>The fill shows its currently recorded relationship.</p>}
      <InvestmentProcessEntry anchor={saved.anchor} />
      {saved.execution && <LinkButton href="#execution" onClick={() => onReviewFills(saved.execution!)}>Review Related Fills</LinkButton>}
      {observation === "RECORDED" && <p role="status">Observation review verified.</p>}
      {observation === "UNVERIFIED" && <ErrorNote>The original Observation review version could not be verified. Open the saved Decision to check its source.</ErrorNote>}
      {status === "failed" && <ErrorNote>The latest review status could not be checked. Check the original receipt again.</ErrorNote>}
      {linkedDecision && saved.anchor.kind === "decision" && <>
        <p role="status">This Observation already has a confirmed review.</p>
        {linkedDecision !== saved.id && <InvestmentProcessEntry viewLabel="Open Review's Linked Decision"
          anchor={{ ...saved.anchor, decision_id: linkedDecision }} />}
      </>}
      {closureError && <ErrorNote>The review response could not be verified. Check the original receipt again.</ErrorNote>}
      {closure && <Button disabled={waiting || status === "failed"} onClick={() => { void finishObservation(); }}>Finish Observation Review</Button>}
      {closure || observation === "UNVERIFIED" ? <>
        <Button disabled={waiting} onClick={() => setRetry(value => value + 1)}>Check Original Receipt</Button>
        {observation === "UNVERIFIED" && <Button disabled={waiting} onClick={clearMarker}>Clear Recovery Marker</Button>}
      </> : <Button disabled={waiting} onClick={onClose}>Dismiss Receipt</Button>}
    </> : <>
      {status === "loading" && <p role="status">Checking the original request receipt…</p>}
      {status === "failed" && <ErrorNote>The receipt could not be verified. The original request may have succeeded.</ErrorNote>}
      {status === "missing" && <p role="status">The original request has no saved receipt yet. Check again or inspect its saved history.</p>}
      <Button disabled={status === "loading"} onClick={() => setRetry(value => value + 1)}>Check Original Receipt</Button>
      {status === "missing" && <Button onClick={clearMarker}>Clear Recovery Marker</Button>}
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
  return <Card title="Journal Save Recovery">
    {unreadable.map(kind => <div key={kind}><ErrorNote>The {kind} recovery marker is unreadable. Check saved history before writing again.</ErrorNote>
      <Button onClick={() => {
        if (window.confirm("Clear this unreadable marker after checking saved history?") && discardUnreadableReceipt(kind)) setUnreadable(previous => previous.filter(item => item !== kind));
      }}>Clear Unreadable {kind === "decision" ? "Decision" : "Execution"} Marker</Button></div>)}
    {markers.map(marker => <Receipt key={marker.id} marker={marker} onReviewFills={onReviewFills} onObservationClosed={onObservationClosed} onClose={() => setMarkers(previous => previous.filter(item => item.id !== marker.id))} />)}
  </Card>;
}
