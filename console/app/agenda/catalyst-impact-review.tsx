"use client";

import { useEffect, useRef, useState } from "react";
import { authenticatedFetch, responseErrorMessage, useApi, listOf } from "../lib/api";
import { asRecord, textStringified as display } from "../lib/coerce";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { impactPath, impactRequestDigest, matchesImpactContext, matchesImpactReceipt, type ImpactBinding, type ImpactRequest } from "../lib/catalyst-impact-review";
import { ActionButton, Button, Card, DescriptionList, Disclosure, ErrorNote, FieldLabel, Select, Textarea, formatDate } from "../components/ui";

type Dict = Record<string, unknown>;
const empty = { affected_assumption: "", valuation_impact: "", review_condition: "", authorization_note: "" };

class ImpactRequestFailure extends Error {
  constructor(message: string, readonly definitelyNotSaved: boolean) { super(message); }
}
async function impactPost(path: string, request: ImpactRequest): Promise<{ data: Dict | null }> {
  const response = await authenticatedFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
  if (!response.ok) {
    const payload = asRecord(await response.clone().json().catch(() => ({})));
    const detail = asRecord(payload.detail);
    throw new ImpactRequestFailure(await responseErrorMessage(response), [401, 403, 422].includes(response.status) || detail.save_state === "NOT_SAVED");
  }
  return response.json() as Promise<{ data: Dict | null }>;
}

function SavedImpact({ value }: { value: Dict }) {
  const event = asRecord(value.event), note = asRecord(value.user_note), valuation = asRecord(value.valuation);
  return <Disclosure title={`Saved Impact · ${display(value.journal_id)}`}>
    <p>{display(event.title)} · {display(event.agenda_item_id)} · v{display(event.version)} · {formatDate(value.created_at)}</p>
    <DescriptionList items={[
      { label: "Expected Question at Review", value: display(event.expected_question) },
      { label: "Outcome at Review", value: display(event.outcome_note), detail: `${formatDate(event.outcome_occurred_at)} · recorded ${formatDate(event.recorded_at)}` },
      { label: "Affected Assumption", value: display(note.affected_assumption) },
      { label: "Valuation Impact", value: display(note.valuation_impact) },
      { label: "Recheck or Action Condition", value: display(note.review_condition) },
      { label: "Saved Valuation Version", value: value.valuation === null ? "Not linked" : display(valuation.journal_id) },
    ]} />
  </Disclosure>;
}

export function CatalystImpactReview({ binding, onClose, onDirty }: { binding: ImpactBinding; onClose: () => void; onDirty: (dirty: boolean) => void }) {
  const query = useApi<{ data: Dict }>(`${impactPath(binding)}?version=${binding.version}`);
  const data = matchesImpactContext(query.data?.data, binding) ? query.data!.data : null;
  const [form, setForm] = useState(empty);
  const [valuation, setValuation] = useState("");
  const [pending, setPending] = useState<ImpactRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Dict | null>(null);
  const [error, setError] = useState("");
  const region = useRef<HTMLElement | null>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  const dirty = Object.values(form).some(value => Boolean(value.trim())) || Boolean(valuation || pending || busy);
  useNoteDraftGuard(dirty);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => { active.current = true; region.current?.focus(); region.current?.scrollIntoView({ block: "start" }); return () => { active.current = false; }; }, []);

  async function save(checkOnly = false) {
    if (inFlight.current || (!pending && (!data || !form.affected_assumption.trim() || !form.authorization_note.trim()))) return;
    const recovering = pending !== null;
    let dispatched = false;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const request: ImpactRequest = pending ?? {
        event_version: binding.version, subject_id: binding.subjectId, instrument_id: binding.instrumentId,
        as_of: data!.as_of as string, valuation_journal_id: valuation || null, ...form,
        confirmed: true, idempotency_key: `impact:${crypto.randomUUID()}`,
      };
      const digest = await impactRequestDigest(binding.agendaItemId, request);
      let response = await impactPost(`${impactPath(binding)}/receipt`, request);
      if (!active.current) return;
      if (response.data === null && !checkOnly) {
        dispatched = true; setPending(request);
        response = await impactPost(impactPath(binding), request);
      }
      if (!active.current) return;
      if (response.data === null) { setError("No receipt was found. Retry Same Save submits the preserved text and key."); return; }
      if (!matchesImpactReceipt(response.data, binding, request, digest)) throw new Error("The returned receipt does not match this exact review. Check the receipt again.");
      setReceipt(response.data); setPending(null); setForm(empty); setValuation("");
    } catch (cause) {
      if (active.current) {
        // A failed read/digest has no write outcome to recover. A previously unknown
        // write stays pinned even if a later attempt is rejected.
        if (!recovering && dispatched && cause instanceof ImpactRequestFailure && cause.definitelyNotSaved) setPending(null);
        setError(cause instanceof Error ? cause.message : "Save result is unknown. Check the receipt before retrying.");
      }
    } finally { inFlight.current = false; if (active.current) setBusy(false); }
  }

  const event = asRecord(data?.event), choices = listOf<Dict>(data, "valuation_versions");
  const selected = choices.find(value => value.journal_id === valuation);
  const selectedSnapshot = asRecord(selected?.snapshot), assumptions = asRecord(selectedSnapshot.assumptions), valuationSource = asRecord(selectedSnapshot.source);
  return <Card kicker="PERSONAL REVIEW" title="Catalyst Outcome Impact">
    <section ref={region} tabIndex={-1} aria-label="Catalyst Outcome Impact Review">
      <p>{binding.agendaItemId} · v{binding.version}. This note records your interpretation of the saved outcome. Saving leaves research judgments, valuation versions, Plans and alerts unchanged.</p>
      <Button disabled={busy} onClick={onClose}>Close Impact Review</Button>
      {query.loading ? <p role="status">Reading the exact saved event…</p> : !data || query.error ? <><ErrorNote role="alert">The exact event is unavailable. Retry reading; your draft stays here.</ErrorNote><Button onClick={query.refresh}>Retry Event Read</Button></> : <>
        <DescriptionList columns={2} items={[
          { label: "Event", value: display(event.title) },
          { label: "Research Subject / Instrument", value: `${display(event.subject_id)} / ${display(event.instrument_id)}` },
          { label: "Expected Question", value: display(event.expected_question) },
          { label: "Recorded Outcome", value: display(event.outcome_note) },
          { label: "Outcome Occurred", value: formatDate(event.outcome_occurred_at) },
          { label: "Outcome Recorded", value: formatDate(event.recorded_at) },
          { label: "Source", value: `${display(event.source_vendor)} · ${display(event.source_reference)}` },
          { label: "Linked Facts", value: [event.linked_event_id, event.linked_report_id, event.linked_evidence_id].filter(Boolean).map(String).join(" · ") || "None" },
        ]} />
        <p>Review context read at {formatDate(data.as_of)}. Later event corrections do not replace this version.</p>
        <label><FieldLabel>Saved Valuation Version</FieldLabel><Select aria-label="Saved Valuation Version" value={valuation} disabled={busy || Boolean(pending)} onChange={event => setValuation(event.target.value)}>
          <option value="">No valuation link</option>
          {choices.map(item => <option key={display(item.journal_id)} value={display(item.journal_id)}>{display(item.journal_id)} · {formatDate(item.created_at)}</option>)}
        </Select></label>
        {typeof data.unavailable_valuation_count === "number" && data.unavailable_valuation_count > 0 && <ErrorNote>Some saved valuation versions have incomplete or inconsistent source details and cannot be linked. You can continue without a valuation.</ErrorNote>}
        <p>A valuation link is optional. A-share events and reviews without a valuation can still be saved.</p>
        {selected && <Disclosure title="Selected Valuation Assumptions"><DescriptionList items={[
          { label: "Rationale", value: display(assumptions.rationale) },
          { label: "Normalization Factor / P/E", value: `${display(assumptions.normalization_factor)} / ${display(assumptions.pe_multiple)}` },
          { label: "Per-Share Value", value: `${display(selectedSnapshot.per_share_value)} ${display(valuationSource.currency)}` },
          { label: "Reported Diluted EPS", value: display(valuationSource.eps_diluted), detail: `${display(valuationSource.source)} · ${display(valuationSource.period_end)}` },
        ]} /></Disclosure>}
        {([
          ["affected_assumption", "Affected Assumption", true],
          ["valuation_impact", "Valuation Impact", false],
          ["review_condition", "Recheck or Action Condition", false],
          ["authorization_note", "Save Reason", true],
        ] as const).map(([field, label, required]) => <label key={field}><FieldLabel required={required}>{label}</FieldLabel><Textarea required={required} aria-required={required} rows={3} maxLength={field === "authorization_note" ? 500 : 3000} disabled={busy || Boolean(pending)} value={form[field]} onChange={event => setForm(value => ({ ...value, [field]: event.target.value }))} /></label>)}
        {pending && <p>The save result is unresolved. Your exact text, event, valuation and save key are preserved; editing resumes after receipt recovery.</p>}
        <ErrorNote role="alert">{error}</ErrorNote>
        {pending && <Button disabled={busy} onClick={() => { void save(true); }}>Check Save Receipt</Button>}
        <ActionButton busy={busy} disabled={!pending && (!form.affected_assumption.trim() || !form.authorization_note.trim())} onClick={() => { void save(); }}>{pending ? "Retry Same Save" : "Save Personal Impact Note"}</ActionButton>
        {receipt && <><p role="status">Personal impact note saved · {display(receipt.journal_id)}</p><SavedImpact value={receipt} /></>}
        {data.history_truncated === true && <ErrorNote>History is limited to the latest 500 Journal records in this scope. Older saved notes remain in Journal.</ErrorNote>}
        {listOf<Dict>(data, "history").filter(item => item.journal_id !== receipt?.journal_id).map(item => <SavedImpact key={display(item.journal_id)} value={item} />)}
      </>}
    </section>
  </Card>;
}
