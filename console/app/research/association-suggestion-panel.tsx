"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Disclosure, ErrorNote, FormField, Input, Textarea, formatDate } from "../components/ui";
import { getJson, sendJsonMethod } from "../lib/api";
import { ASSOCIATION_REVIEW_EVENT, associationIdentityFromSearch, associationResultUrl, offerAssociationDraft, parseAssociationResult, parsePreparedAssociation, sameAssociationSource, type AssociationContext, type AssociationDraft, type AssociationIdentity, type AssociationResult, type AssociationSource, type AssociationSuggestion, type PreparedAssociation } from "../lib/association-suggestions";
import { historicalTime } from "../lib/historical-trade-plan";
import { sourceLocatorKey, type SourceLocationSelection } from "../lib/research-source-locations";
import type { EvidenceTarget } from "./evidence-impact-panel";

export function PrepareAssociationSuggestions({ subjectId, source, location, targets, disabled, draftFingerprint, onPrepared }: {
  subjectId: string; source: AssociationSource; location: SourceLocationSelection; targets: EvidenceTarget[]; disabled: boolean; draftFingerprint: string;
  onPrepared: (context: AssociationContext, originFingerprint: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]), [prepared, setPrepared] = useState<PreparedAssociation | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const currentTargets = targets.filter(target => target.is_current);
  const sourceBinding = JSON.stringify([subjectId, source, location]);
  const targetBinding = JSON.stringify(currentTargets.map(target => [target.thesis_revision_id, target.assumption_id, target.statement]));
  useEffect(() => { controller.current?.abort(); setPrepared(null); setMessage(null); setError(null); setBusy(false); setSelected([]); return () => controller.current?.abort(); }, [sourceBinding, targetBinding]);
  useEffect(() => {
    if (!prepared) return;
    const expire = () => { controller.current?.abort(); setPrepared(null); setBusy(false); setMessage("Prepared material expired. Prepare it again before sending."); };
    const timer = window.setTimeout(expire, Math.max(0, Date.parse(prepared.expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [prepared]);
  function changeSelection(key: string, checked: boolean) { controller.current?.abort(); setPrepared(null); setBusy(false); setError(null); setMessage(null); setSelected(current => checked ? [...current, key] : current.filter(item => item !== key)); }
  async function prepare() {
    const chosen = currentTargets.filter(target => selected.includes(`${target.thesis_revision_id}:${target.assumption_id}`));
    if (!chosen.length || chosen.length > 3 || disabled) return;
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort;
    setBusy(true); setPrepared(null); setMessage(null); setError(null);
    const origin = draftFingerprint;
    try {
      const response = await sendJsonMethod(`/api/research/${encodeURIComponent(subjectId)}/association-context`, "POST", { source, source_locator: location.locator, source_reviewed_as_of: location.asOf, targets: chosen.map(target => ({ thesis_revision_id: target.thesis_revision_id, assumption_id: target.assumption_id })), include_content: true }, abort.signal);
      const result = parsePreparedAssociation(response);
      if (result.context.subject_id !== subjectId || !sameAssociationSource(result.context.source, source) || sourceLocatorKey(result.context.source_locator) !== sourceLocatorKey(location.locator) || historicalTime(result.context.source_reviewed_as_of) !== historicalTime(location.asOf) || result.context.targets.length !== chosen.length || result.context.targets.some((target, index) => target.thesis_revision_id !== chosen[index].thesis_revision_id || target.assumption_id !== chosen[index].assumption_id)) throw new Error("Prepared material does not match the selected field and assumptions.");
      if (abort.signal.aborted) return;
      onPrepared(result.context, origin); setPrepared(result);
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "Material could not be prepared."); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  async function offer() {
    if (!prepared) return;
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort; setBusy(true); setMessage(null);
    const outcome = await offerAssociationDraft(prepared, abort.signal);
    if (abort.signal.aborted) return;
    setBusy(false); setMessage(outcome === "accepted" ? "Prepared in Copilot. Choose the exact model, review private-content consent, then Send separately. Your link draft is retained."
      : outcome === "occupied" ? "Copilot already contains a draft or an active operation. Its content and this link draft were retained. Finish or clear it, then retry."
        : "Copilot is unavailable or not configured. No material was sent; the link draft is retained.");
  }
  return <Disclosure title="Prepare Association Suggestions" variant="compact">
    <p>Read one selected field with one to three current assumptions. The complete material below is sent only after a separate model and privacy review in Copilot.</p>
    <FormField label="Assumptions to Compare" required><div role="group" aria-label="Assumptions to Compare" aria-required="true">{currentTargets.map(target => { const key = `${target.thesis_revision_id}:${target.assumption_id}`; return <label key={key}><Input type="checkbox" checked={selected.includes(key)} disabled={disabled || busy || !selected.includes(key) && selected.length >= 3} onChange={event => changeSelection(key, event.target.checked)} />{target.thesis_title} · v{target.revision_no} · {target.statement}</label>; })}</div></FormField>
    {!currentTargets.length && <p>No current assumptions are available. Continue the link manually.</p>}
    <Button disabled={disabled || busy || !selected.length} onClick={() => { void prepare(); }}>{busy ? "Preparing…" : "Read and Prepare Material"}</Button>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {prepared && <><p>Exact material · expires {formatDate(prepared.expires_at)}. This read has not called a model or saved a Candidate.</p><Textarea aria-label="Exact Association Material" readOnly value={prepared.prompt} rows={12} /><Button disabled={disabled || busy} onClick={() => { void offer(); }}>Prepare Copilot Draft</Button></>}
    {message && <p role="status">{message}</p>}
  </Disclosure>;
}

export function AssociationSuggestionResults({ subjectId, disabled, onUse }: {
  subjectId: string; disabled: boolean;
  onUse: (draft: AssociationDraft, suggestion: AssociationSuggestion, context: AssociationContext, identity: AssociationIdentity) => void;
}) {
  const [identity, setIdentity] = useState<AssociationIdentity | null>(null), [result, setResult] = useState<AssociationResult | null>(null);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const reset = () => { controller.current?.abort(); setIdentity(associationIdentityFromSearch(window.location.search, subjectId)); setResult(null); setError(null); setBusy(false); };
    const receive = (event: Event) => {
      const value = (event as CustomEvent<AssociationIdentity>).detail;
      if (!value || value.subjectId !== subjectId) return;
      try { associationResultUrl(value); } catch { return; }
      event.preventDefault(); controller.current?.abort(); setIdentity(value); setResult(null); setError(null); setBusy(false);
      const url = new URL(window.location.href); url.searchParams.set("subject_id", subjectId); url.searchParams.set("section", "evidence"); url.searchParams.set("association_conversation_id", value.conversationId); url.searchParams.set("association_message_id", value.messageId);
      window.history.replaceState(window.history.state, "", url); document.getElementById("association-suggestion-results")?.scrollIntoView({ block: "nearest" });
    };
    reset(); window.addEventListener("popstate", reset); window.addEventListener(ASSOCIATION_REVIEW_EVENT, receive);
    return () => { controller.current?.abort(); window.removeEventListener("popstate", reset); window.removeEventListener(ASSOCIATION_REVIEW_EVENT, receive); };
  }, [subjectId]);
  async function read(targetIndex?: number) {
    if (!identity || disabled) return;
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort; setBusy(true); setError(null);
    try {
      const next = parseAssociationResult(await getJson(associationResultUrl(identity, targetIndex), abort.signal), identity, targetIndex);
      if (abort.signal.aborted) return;
      if (targetIndex === undefined) setResult(next);
      else {
        const target = next.targets.find(item => item.target_index === targetIndex), suggestion = next.result.suggestions.find(item => item.target_index === targetIndex);
        if (!target?.available || !target.draft || !suggestion) throw new Error("This suggestion is no longer eligible. Read the saved result again or prepare new material.");
        onUse(target.draft, suggestion, next.context, identity);
      }
    } catch (cause) { if (!abort.signal.aborted) { if (targetIndex === undefined) setResult(null); setError(cause instanceof Error ? cause.message : "Saved suggestions could not be read."); } }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  if (!identity) return null;
  return <section id="association-suggestion-results" aria-label="Saved Association Suggestions"><h3>Saved Association Suggestions</h3><p>Reading the saved result checks its original field and current assumption versions. It does not call the model again.</p>
    <Button disabled={disabled || busy} onClick={() => { void read(); }}>{busy ? "Checking Saved Suggestions…" : "Read Saved Suggestions"}</Button>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {result && <><p>{result.result.explanation}</p>{result.result.suggestions.length === 0 && <p>No association was suggested. This is a completed result; no draft has been changed.</p>}{result.result.suggestions.map(suggestion => { const target = result.targets.find(target => target.target_index === suggestion.target_index), reference = result.context.targets.find(target => target.target_index === suggestion.target_index); return <article aria-label={`Association Suggestion ${suggestion.target_index}`} key={suggestion.target_index}><h4>Assumption {suggestion.target_index} · {suggestion.stance}</h4><p>{target?.draft?.target.statement ?? `Original assumption ${reference?.assumption_id ?? "unavailable"}`}</p><p>{suggestion.rationale}</p><p><strong>Limits</strong> · {suggestion.limitations}</p>{!target?.available && <ErrorNote>This field or assumption changed or is unavailable. Prepare new material before using the suggestion. {target?.reason}</ErrorNote>}<Button disabled={disabled || busy || !target?.available} onClick={() => { void read(suggestion.target_index); }}>Use Suggestion in Link Draft</Button></article>; })}</>}
  </section>;
}
