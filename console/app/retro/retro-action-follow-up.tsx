"use client";

import { useEffect, useRef, useState } from "react";
import type { OriginalPeriodReviewSource } from "../components/original-period-review";
import { Badge, Button, ErrorNote, FormActions, FormField, Input, Paginator, Select, Textarea, formatDate } from "../components/ui";
import { postApi, useApi } from "../lib/api";
import { useJournalDraftGuard } from "../lib/journal-draft-guard";
import { matchesActionHistory, sameActionSource, type ActionHistory, type Deadline, type FollowUp, type RetroActionSource as Source } from "../lib/retro-action-history";

const endpoint = "/api/retro/action-follow-ups";
const pageSize = 20;
const outcomes = { APPLIED: "Applied", REVISED: "Revised", RESOLVED: "Resolved" };
type Outcome = keyof typeof outcomes;
type Reply = { source: Source; request_id: string | null; receipt: FollowUp | Deadline | null };
type History = Reply & ActionHistory;
type Change = { status: Outcome; note: string } | { operation: "DEADLINE"; due_on: string | null };
type Submission = Change & { source: Source; confirmed: true; idempotency_key: string };

export function RetroActionFollowUp({ reference }: { reference: OriginalPeriodReviewSource & { action: number } }) {
  const source = { run_id: reference.runId, review_id: reference.reviewId,
    version: reference.version, action: reference.action };
  const slot = `trading-partner:retro-action:${reference.reviewId}:${reference.action}`;
  const [marker, setMarker] = useState<string | null | undefined>(undefined);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [status, setStatus] = useState<Outcome>("APPLIED");
  const [note, setNote] = useState("");
  const [dueDraft, setDueDraft] = useState<string | null>(null);
  const [pages, setPages] = useState<FollowUp[]>([]);
  const [through, setThrough] = useState<string | null>(null);
  const [lastPage, setLastPage] = useState<{ history: History; number: number } | null>(null);
  const [message, setMessage] = useState("");
  const [confirmedReceipt, setConfirmedReceipt] = useState<Reply["receipt"]>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  useJournalDraftGuard(Boolean(note.trim() || marker || dueDraft !== null), Boolean(marker), "period review action follow-up");
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(slot);
      setMarker(saved && /^console-retro-action-[0-9a-f-]{36}$/.test(saved) ? saved : null);
    }
    catch { setMarker(null); }
  }, [slot]);
  const boundary = pages.at(-1) ?? null;
  const before = boundary?.journal_id;
  const query = new URLSearchParams({ ...source, version: String(source.version), action: String(source.action),
    ...(marker ? { request_id: marker } : {
      ...(through ? { through } : {}), ...(before ? { before } : {}),
    }) });
  const path = `${endpoint}?${query}`;
  const read = useApi<{ data: History }>(path, { enabled: marker !== undefined });
  const result = read.data?.data;
  const history = !read.loading && !read.error && read.dataRoute === path
    && matchesActionHistory(result, source, marker ? null : through, marker ? null : boundary) ? result : null;
  const page = history ? { history, number: pages.length + 1 } : lastPage;
  const canSave = Boolean(history && !saving);
  const savedDue = page?.history.deadline?.due_on ?? "";
  const due = dueDraft ?? savedDue;
  const receiptInHistory = confirmedReceipt && ("due_on" in confirmedReceipt
    ? history?.deadline?.journal_id === confirmedReceipt.journal_id
    : history?.items.some(item => item.journal_id === confirmedReceipt.journal_id));

  function latestHistory() {
    setLastPage(page);
    setPages([]);
    if (through || before) setThrough(null);
    else read.refresh();
  }

  function finish(text: string, receipt: Reply["receipt"] = null) {
    try { sessionStorage.removeItem(slot); } catch { /* The exact receipt is still visible. */ }
    setMarker(null);
    setSubmission(null);
    latestHistory();
    if (receipt) {
      if ("due_on" in receipt) setDueDraft(null);
      else setNote("");
    }
    setConfirmedReceipt(receipt);
    setFailed(false);
    setMessage(text);
  }

  useEffect(() => {
    if (!saving && marker && history?.request_id === marker && history.receipt?.journal_id.startsWith("journal_")) {
      finish("The original action follow-up was saved.", history.receipt);
    }
  }, [saving, marker, history, slot]);

  async function save(change?: Change) {
    if (lock.current) return;
    const body: Submission | null = submission ?? (canSave && !marker && change
      ? { ...change, source, confirmed: true, idempotency_key: `console-retro-action-${crypto.randomUUID()}` }
      : null);
    if (!body) return;
    lock.current = true;
    setSaving(true);
    setFailed(false);
    setMessage("");
    setConfirmedReceipt(null);
    setMarker(body.idempotency_key);
    setSubmission(body);
    try { sessionStorage.setItem(slot, body.idempotency_key); } catch { /* Keep the exact request in memory. */ }
    try {
      const { data } = await postApi<{ data: Reply }>(endpoint, body);
      const receipt = data.receipt;
      const matchingValue = receipt && ("operation" in body
        ? "due_on" in receipt && receipt.due_on === body.due_on
        : "status" in receipt && receipt.status === body.status);
      if (!sameActionSource(data.source, source) || data.request_id !== body.idempotency_key
        || !receipt?.journal_id.startsWith("journal_") || !matchingValue) {
        throw new Error("Action follow-up receipt mismatch");
      }
      finish("operation" in body ? "Action due date updated." : "Action follow-up saved.", receipt);
    } catch { setFailed(true); }
    finally { lock.current = false; setSaving(false); }
  }

  return <section aria-label="Action Follow-Up">
    <h3>Action Follow-Up</h3>
    {read.loading && <p role="status">Reading the saved action follow-ups…</p>}
    {!read.loading && (read.error || !history) && <><ErrorNote>The exact action history is unavailable.</ErrorNote>
      <Button onClick={read.refresh}>Retry Action History</Button></>}
    {page?.history.items.map(item => <article key={item.journal_id}>
      <p><Badge value={item.status} /> {formatDate(item.created_at)}</p><p>{item.note}</p>
    </article>)}
    {!marker && (before || page?.history.next_before || (page?.number ?? 1) > 1) && <Paginator
      step={pageSize} offset={pages.length * pageSize}
      hasMore={Boolean(history?.next_before && !read.loading && !read.error)}
      summary={page && <small>Follow-up history · page {page.number}</small>}
      onOffsetChange={offset => {
        if (history) setLastPage({ history, number: pages.length + 1 });
        if (offset < pages.length * pageSize) setPages(pages.slice(0, -1));
        else if (history?.next_before && history.items.length) {
          setThrough(history.as_of);
          setPages([...pages, history.items[history.items.length - 1]]);
        }
      }} />}
    {!marker && through && <Button onClick={latestHistory}>Refresh Action History</Button>}
    {message && <p role="status">{message}</p>}
    {confirmedReceipt && !receiptInHistory && <article aria-label="Confirmed Action Receipt">
      <p><strong>Confirmed Action Receipt</strong> · {formatDate(confirmedReceipt.created_at)}</p>
      <p>{"due_on" in confirmedReceipt
        ? confirmedReceipt.due_on ? `Due ${confirmedReceipt.due_on} (UTC)` : "Due date cleared"
        : <><Badge value={confirmedReceipt.status} /> {confirmedReceipt.note}</>}</p>
      <small>{confirmedReceipt.journal_id}</small>
    </article>}
    {marker ? <>
      {failed && <ErrorNote>Save outcome is unconfirmed. Check the receipt or retry the same request.</ErrorNote>}
      {!saving && <>
        <Button onClick={read.refresh}>Check Action Follow-Up Receipt</Button>
        {submission ? <Button onClick={() => { void save(); }}>Retry Same Action Follow-Up</Button>
          : history?.request_id === marker && !history.receipt && <Button onClick={() => {
            if (window.confirm("Have you checked the saved action history and the original request?")) finish("");
          }}>Clear Action Follow-Up Recovery Marker</Button>}
      </>}
    </> : page && <>
      <FormField label="Action Due Date (UTC)"><Input type="date" value={due}
        onChange={event => setDueDraft(event.target.value === savedDue ? null : event.target.value)} /></FormField>
      <FormActions>
        {savedDue && <Button disabled={!canSave} onClick={() => { void save({ operation: "DEADLINE", due_on: null }); }}>
          Clear Action Due Date
        </Button>}
        <Button disabled={!canSave || !due || due === savedDue}
          onClick={() => { void save({ operation: "DEADLINE", due_on: due }); }}>
          Save Action Due Date
        </Button>
      </FormActions>
      <FormField label="Action Outcome" required><Select required value={status} onChange={event => setStatus(event.target.value as Outcome)}>
        {Object.entries(outcomes).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
      </Select></FormField>
      <FormField label="Action Follow-Up Note" required><Textarea required maxLength={2000} value={note}
        onChange={event => setNote(event.target.value)} /></FormField>
      <FormActions><Button variant="primary" disabled={!canSave || !note.trim()}
        onClick={() => { void save({ status, note: note.trim() }); }}>
        Save Action Follow-Up
      </Button></FormActions>
    </>}
  </section>;
}
