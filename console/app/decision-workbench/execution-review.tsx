"use client";

import { useEffect, useRef, useState } from "react";
import { useAccountLabel } from "../components/account-aliases";
import { HistoricalTradePlan } from "../components/historical-trade-plan";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { ReadLinkedPlan } from "../components/read-linked-plan";
import { Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Paginator, QuickLink, Select, Textarea, formatDate } from "../components/ui";
import { authenticatedFetch, postApi, useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { activityKey, executionActivities, latestActivityAnnotation, matchesExecutionDecision, type ExecutionDecision } from "../lib/execution-review";
import { useJournalDraftGuard } from "../lib/journal-draft-guard";
import type { ProcessAnchor } from "../lib/investment-process";
import { journalReceiptMarker, journalReceiptRequest, rememberJournalMarker, releaseJournalRequest, verifyExecutionSave, verifyJournalReceipt, type PendingReceipt } from "../lib/journal-receipt";
import { historicalTime, historicalTradePlan } from "../lib/historical-trade-plan";

type Row = Record<string, unknown>;
type Draft = { activity: Row; annotation: Row | null; subjectId: string; decisionId: string; status: string; note: string };

export function ExecutionReview({ transactions, annotations, decisions, subjectId, available, onSaved, onOpenSubject, returnTo, recordedDecision }: {
  transactions: Row[]; annotations: Row[]; decisions: Row[]; subjectId: string;
  available: boolean; onSaved: () => void; returnTo?: Extract<ProcessAnchor, {kind: "activity"}> | null;
  onOpenSubject: (id: string) => void;
  recordedDecision?: ExecutionDecision | null;
}) {
  const accountLabel = useAccountLabel();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Row | null>(null);
  const [versionConflict, setVersionConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkingReceipt, setCheckingReceipt] = useState(false);
  const [recovered, setRecovered] = useState<{ id: string; anchor: Extract<ProcessAnchor, {kind: "activity"}> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const locked = useRef(false);
  useJournalDraftGuard(Boolean(draft), Boolean(pending));
  const rows = executionActivities(transactions);
  const selection = draft?.decisionId ?? "";
  const read = useApi<{ data: Row }>(`/api/research/${encodeURIComponent(draft?.subjectId ?? "")}/decisions/${encodeURIComponent(selection)}/replay`, {
    enabled: Boolean(draft && selection && draft.status === "LINKED_DECISION_PLAN"),
  });
  const replay = draft && read.data?.data && matchesExecutionDecision(read.data.data, draft.subjectId, selection) ? read.data.data : null;
  const sameScope = Boolean(draft && draft.subjectId === subjectId && rows.some(row => activityKey(row) === activityKey(draft.activity)));
  const savedLink = draft?.annotation?.status === "LINKED_DECISION_PLAN" ? draft.annotation : null;
  const foreignLink = Boolean(draft && savedLink?.subject_id === draft.subjectId && draft.subjectId !== subjectId);
  const sameLink = Boolean(savedLink && savedLink.decision_id === selection && savedLink.subject_id === draft?.subjectId);
  const originalPlan = draft && replay && historicalTradePlan(replay, {
    subjectId: draft.subjectId, decisionId: selection,
  });
  const verifiedPlan = originalPlan && originalPlan.status === "COMPLETE"
    && originalPlan.plan.instrument_id === draft?.activity.instrument_id ? originalPlan.plan : null;
  const linking = draft?.status === "LINKED_DECISION_PLAN";
  const planNeedsVerification = linking && !sameLink && replay
    && (replay.trade_plan_id != null || replay.trade_plan_version != null || replay.trade_plan != null)
    && !verifiedPlan;
  const planId = linking ? (sameLink ? savedLink?.trade_plan_id : verifiedPlan?.plan_id) ?? null : null;
  const planVersion = linking ? (sameLink ? savedLink?.trade_plan_version : verifiedPlan?.version) ?? null : null;
  const differentLinkedPlan = sameLink && savedLink?.trade_plan_id != null && replay
    && (savedLink.trade_plan_id !== replay.trade_plan_id || savedLink.trade_plan_version !== replay.trade_plan_version);
  const fillTime = historicalTime(draft?.activity.occurred_at);
  const recordedTime = historicalTime(replay?.recorded_at);
  const latest = draft ? latestActivityAnnotation(annotations, draft.activity) : null;
  const newerAnnotation = latest && Number(latest.version) > Number(draft?.annotation?.version ?? 0) ? latest : null;
  const annotationChanged = draft && JSON.stringify(latest) !== JSON.stringify(draft.annotation);
  const canConfirm = draft && available && sameScope && !annotationChanged && !versionConflict && !pending && !busy
    && (!linking || (selection && replay && !planNeedsVerification && !read.loading && !read.error));
  const scope = JSON.stringify(rows.map(activityKey));
  useEffect(() => { setOffset(0); }, [scope]);
  const returned = useRef<typeof returnTo>(null);
  useEffect(() => {
    if (!returnTo || returned.current === returnTo) return;
    const key = activityKey(returnTo), index = rows.findIndex(row => activityKey(row) === key);
    if (index < 0) return;
    const page = Math.floor(index / 6) * 6;
    if (offset !== page) { setOffset(page); return; }
    const frame = requestAnimationFrame(() => {
      const target = Array.from(document.querySelectorAll<HTMLElement>("[data-review-fill]")).find(node => node.dataset.reviewFill === key);
      if (target) { returned.current = returnTo; target.focus(); }
    });
    return () => cancelAnimationFrame(frame);
  }, [returnTo, scope, offset, rows]);

  function open(activity: Row) {
    if (pending || busy) return;
    if (draft && !window.confirm("Discard the current execution review draft?")) return;
    const annotation = latestActivityAnnotation(annotations, activity);
    const linkedSubject = annotation?.status === "LINKED_DECISION_PLAN" && typeof annotation.subject_id === "string" ? annotation.subject_id : "";
    const selectedDecision = !annotation && recordedDecision?.subjectId === subjectId
      && recordedDecision.instrumentId === activity.instrument_id ? recordedDecision.id : "";
    setDraft({ activity, annotation, subjectId: linkedSubject || subjectId, decisionId: String(annotation?.decision_id ?? selectedDecision),
      status: String(annotation?.status ?? (subjectId ? "LINKED_DECISION_PLAN" : "UNPLANNED")), note: String(annotation?.note ?? "") });
    setVersionConflict(false); setError(null); setMessage(null);
  }

  function useLatestAnnotation(annotation: Row) {
    if (!draft) return;
    const linkedSubject = annotation.status === "LINKED_DECISION_PLAN" && typeof annotation.subject_id === "string"
      ? annotation.subject_id : "";
    setDraft({ ...draft, annotation, subjectId: linkedSubject || subjectId,
      decisionId: String(annotation.decision_id ?? ""), status: String(annotation.status) });
    setVersionConflict(false); setError(null);
  }

  async function save() {
    if (locked.current || !draft || (!pending && !canConfirm)) return;
    locked.current = true; setBusy(true); setError(null); setMessage(null);
    const request = pending ?? {
      provider: draft.activity.provider, account_ref: draft.activity.account_ref,
      provider_transaction_id: draft.activity.provider_transaction_id,
      status: draft.status, decision_id: draft.status === "LINKED_DECISION_PLAN" ? draft.decisionId : null,
      subject_id: draft.status === "LINKED_DECISION_PLAN" ? draft.subjectId : null,
      trade_plan_id: planId,
      trade_plan_version: planVersion,
      classification: draft.status === "CASH_MANAGEMENT" ? "CASH_MANAGEMENT" : (draft.annotation?.classification === "CASH_MANAGEMENT" ? null : draft.annotation?.classification ?? null),
      order_intent_id: draft.annotation?.order_intent_id ?? null,
      note: draft.note.trim() || null,
      expected_version: draft.annotation?.version ?? 0,
      idempotency_key: `console-execution-review:${crypto.randomUUID()}`,
      authorization_note: "User reviewed this exact saved broker activity and explicitly confirmed its selected Decision link or classification in Console.",
    };
    let retained: boolean;
    let marker: PendingReceipt;
    try {
      marker = await journalReceiptMarker("execution", request);
      retained = rememberJournalMarker(marker);
    }
    catch { setError("Could not retain the request marker. Check Journal Save Recovery and tab storage before saving."); locked.current = false; setBusy(false); return; }
    setPending(request);
    try {
      const response = await authenticatedFetch("/api/activity-annotations", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
      });
      if (!response.ok) {
        const conflict = response.status === 409
          && asObject(asObject(await response.json().catch(() => null)).detail).code === "ACTIVITY_ANNOTATION_VERSION_CONFLICT";
        if (conflict || response.status === 422) {
          releaseJournalRequest("execution", request.idempotency_key);
          setPending(null);
          setVersionConflict(conflict);
          if (conflict) onSaved();
          else setError("The review was rejected. Check the selected relationship and try again.");
          return;
        }
        throw new Error();
      }
      const receipt = asObject(await response.json());
      if (!(await verifyExecutionSave(marker, receipt))) throw new Error();
      releaseJournalRequest("execution", request.idempotency_key);
      setPending(null); setDraft(null);
      setMessage("Execution review saved. The original broker activity is unchanged; the exact relationship is available for review.");
      onSaved();
    } catch { setError(`Save outcome is unconfirmed. You can check the original receipt or retry the same request. ${retained ? "After a reload, Journal checks its original receipt." : "Tab storage is unavailable. Inspect saved activity before recording again after a reload."}`); }
    finally { locked.current = false; setBusy(false); }
  }

  async function checkReceipt() {
    if (locked.current || !pending) return;
    locked.current = true;
    setBusy(true);
    setCheckingReceipt(true);
    try {
      const marker = await journalReceiptMarker("execution", pending);
      const response = await postApi<Row>("/api/investment-process/receipts/read", journalReceiptRequest(marker));
      const saved = await verifyJournalReceipt(marker, response);
      if (!saved) {
        setError("No saved receipt was found for this request. Check again or retry the same execution review.");
        return;
      }
      if (saved.anchor.kind !== "activity") throw new Error("Unexpected receipt scope.");
      releaseJournalRequest("execution", marker.id);
      setPending(null); setDraft(null); setError(null);
      setRecovered({ id: saved.id, anchor: saved.anchor });
      onSaved();
    } catch {
      setError("The original receipt could not be verified. Your submitted review is still here.");
    } finally {
      locked.current = false;
      setCheckingReceipt(false);
      setBusy(false);
    }
  }

  return <Card title="Execution Review" kicker="DECISION TO ACTIVITY">
    <p>Compare saved fills with the original Decision, then confirm their relationship. Matching a symbol or date is only a review lead. These are saved records; no broker refresh or order is performed.</p>
    <p>History coverage may be incomplete. Unrecorded relationships in this view do not prove a trade was unplanned.</p>
    {!available && <ErrorNote>Activity, Decision, or annotation coverage is unavailable or bounded. Reload the Journal before starting a review.</ErrorNote>}
    {message && <p role="status">{message}</p>}
    {recovered && <section aria-label="Recovered Execution Review">
      <p role="status">Saved record verified · {recovered.id}</p>
      <p>Opening the fill shows its current recorded relationship.</p>
      <InvestmentProcessEntry anchor={recovered.anchor} viewLabel="View Recovered Fill" />
      <Button onClick={() => setRecovered(null)}>Dismiss Receipt</Button>
    </section>}
    <ErrorNote role="alert">{error}</ErrorNote>
    {rows.length === 0 ? <Empty>No saved fills are visible in this scope.</Empty> : <>
      {rows.slice(offset, offset + 6).map(activity => {
        const annotation = latestActivityAnnotation(annotations, activity);
        return <article key={activityKey(activity)!} tabIndex={-1} data-review-fill={activityKey(activity)}>
          <DescriptionList columns={3} items={[
            { label: "Activity", value: `${text(activity.side)} ${text(activity.quantity)} · ${text(activity.instrument_id)}` },
            { label: "Account / Provider", value: `${accountLabel(activity)} · ${text(activity.provider)}` },
            { label: "Fill", value: `${text(activity.price)} ${text(activity.currency)} · ${formatDate(activity.occurred_at)}` },
          ]} />
          <Badge value={annotation ? text(annotation.status) : "RELATIONSHIP NOT RECORDED"} />{" "}
          <Button disabled={!available || busy || Boolean(pending)} onClick={() => open(activity)}>Review This Fill</Button>
          <InvestmentProcessEntry anchor={{ kind: "activity", provider: String(activity.provider), account_ref: String(activity.account_ref), provider_transaction_id: String(activity.provider_transaction_id) }} />
        </article>;
      })}
      <Paginator offset={offset} step={6} hasMore={offset + 6 < rows.length} onOffsetChange={setOffset} summary={<small>{offset + 1}–{Math.min(offset + 6, rows.length)} of {rows.length} visible fills</small>} />
    </>}
    {draft && <section aria-label="Review Selected Fill">
      <h3>Review Selected Fill</h3>
      <DescriptionList columns={2} items={[
        { label: "Exact Activity", value: `${text(draft.activity.provider)} · ${accountLabel(draft.activity)} · ${text(draft.activity.provider_transaction_id)}` },
        { label: "Fill", value: `${text(draft.activity.side)} ${text(draft.activity.quantity)} @ ${text(draft.activity.price)} ${text(draft.activity.currency)} · ${formatDate(draft.activity.occurred_at)}` },
        ...(savedLink ? [{ label: "Linked Research Subject", value: text(savedLink.subject_id) }] : []),
        ...(savedLink?.trade_plan_id ? [{ label: "Linked Trade Plan", value: `${text(savedLink.trade_plan_id)} · v${text(savedLink.trade_plan_version)}` }] : []),
      ]} />
      {foreignLink ? <><p>This fill is linked to another Research Subject. Open that Subject to edit the relationship.</p>
        <Button disabled={busy || Boolean(pending)} onClick={() => onOpenSubject(draft.subjectId)}>Open Linked Research Subject</Button></>
        : !sameScope && <ErrorNote>The visible scope changed. Return to this activity's original scope or discard this draft.</ErrorNote>}
      {(annotationChanged || versionConflict) && !pending && <section aria-label="Saved Fill Review Changed">
        <ErrorNote>The saved review changed. Your draft note is still here.</ErrorNote>
        {newerAnnotation && available ? <>
          <DescriptionList columns={2} items={[
            { label: "Saved Version", value: `v${text(newerAnnotation.version)} · ${text(newerAnnotation.status)}` },
            { label: "Saved Decision", value: text(newerAnnotation.decision_id) },
            { label: "Saved Trade Plan", value: newerAnnotation.trade_plan_id ? `${text(newerAnnotation.trade_plan_id)} · v${text(newerAnnotation.trade_plan_version)}` : "None" },
            { label: "Saved Note", value: text(newerAnnotation.note) },
          ]} />
          <Button disabled={busy || !sameScope} onClick={() => useLatestAnnotation(newerAnnotation)}>Use Saved Relationship and Keep Draft Note</Button>
        </> : <Button disabled={busy} onClick={onSaved}>Reload Saved Fill Review</Button>}
      </section>}
      <FormField label="Relationship" required><Select required disabled={busy || Boolean(pending) || !sameScope} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })}>
        <option value="LINKED_DECISION_PLAN">Link to a reviewed Decision</option>
        <option value="UNPLANNED">Explicitly mark as unplanned</option>
        <option value="CASH_MANAGEMENT">Cash management</option>
        <option value="TRANSFER_OR_CORPORATE_ACTION">Transfer or corporate action</option>
        <option value="PROVIDER_CORRECTION">Provider correction</option>
      </Select></FormField>
      {draft.status === "LINKED_DECISION_PLAN" && <>
        {!draft.subjectId && <p>Select a Research Subject in the Journal, then reopen this fill to choose its Decision.</p>}
        <FormField label="Original Decision" required><Select required value={draft.decisionId} disabled={busy || Boolean(pending) || !sameScope} onChange={e => setDraft({ ...draft, decisionId: e.target.value })}>
          <option value="">Choose a Decision to read</option>
          {selection && (foreignLink || !decisions.some(row => row.entity_id === selection)) && <option value={selection}>Selected Decision</option>}
          {draft.subjectId === subjectId && decisions.map(row => <option key={text(row.entity_id)} value={text(row.entity_id)}>{text(row.title)} · {formatDate(row.occurred_at)}</option>)}
        </Select></FormField>
        {!foreignLink && <p>Review the selected Decision or choose one from this Research Subject's history.</p>}
        {selection && read.loading && <p role="status">Reading the original Decision…</p>}
        {selection && (read.error || (!read.loading && !replay)) && <><ErrorNote>The exact Decision could not be verified.</ErrorNote><Button onClick={read.refresh}>Retry Decision Read</Button></>}
        {replay && !read.loading && !read.error && <>
          <h4>{text(replay.title)}</h4><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text(replay.rationale)}</p>
          <p>Decided {text(replay.cutoff)} · recorded {text(replay.recorded_at)}</p>
          {recordedTime !== null && fillTime !== null && recordedTime > fillTime && <p>This Decision was recorded after the fill. Linking it now does not establish that a plan was recorded before execution.</p>}
          <HistoricalTradePlan replay={replay} subjectId={draft.subjectId} decisionId={draft.decisionId} />
          {planNeedsVerification ? <>
            <ErrorNote>Verify the original Trade Plan for this fill before confirming.</ErrorNote>
            <Button onClick={read.refresh}>Retry Decision and Plan Read</Button>
          </> : <p>{planId ? `Plan saved with this fill · ${text(planId)} · v${text(planVersion)}`
            : "This review saves the Decision link without a Trade Plan version."}</p>}
          {differentLinkedPlan && <Disclosure title="Existing Fill Plan Link" variant="compact">
            <p>Saving this note keeps the fill linked to {text(savedLink.trade_plan_id)} · v{text(savedLink.trade_plan_version)}.</p>
            <ReadLinkedPlan anchor={{ kind: "activity", provider: String(draft.activity.provider),
              account_ref: String(draft.activity.account_ref), provider_transaction_id: String(draft.activity.provider_transaction_id) }}
              instrument={draft.activity.instrument_id} source={{ plan_id: savedLink.trade_plan_id,
                plan_version: savedLink.trade_plan_version, subject_id: savedLink.subject_id,
                annotation_version: savedLink.version, recorded_at: savedLink.created_at }} />
          </Disclosure>}
          <Disclosure title="Historical Coverage" variant="compact"><DescriptionList items={Object.entries(asObject(replay.coverage)).map(([label, value]) => ({ label, value: text(value) }))} /></Disclosure>
        </>}
      </>}
      <FormField label="Execution Note"><Textarea maxLength={2000} value={draft.note} disabled={busy || Boolean(pending) || !sameScope} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder="What matched the plan, or why did execution differ?" /></FormField>
      {pending && <Button variant="primary" disabled={busy} onClick={() => { void checkReceipt(); }}>{checkingReceipt ? "Checking Receipt…" : "Check Original Receipt"}</Button>}{" "}
      <Button variant={pending ? undefined : "primary"} disabled={busy || (!pending && !canConfirm)} onClick={() => { void save(); }}>{pending ? "Retry Same Execution Review" : busy ? "Saving Review…" : "Confirm Execution Review"}</Button>{" "}
      <Button disabled={busy || Boolean(pending)} onClick={() => { setDraft(null); setError(null); }}>Close Fill Review</Button>
    </section>}
    <QuickLink href="#reviews">Review Outcomes & Follow-Up</QuickLink>
    <QuickLink href="/portfolio#performance">Review Portfolio Performance</QuickLink>
  </Card>;
}
