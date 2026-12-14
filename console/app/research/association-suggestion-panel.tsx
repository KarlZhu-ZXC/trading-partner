"use client";

import { displayCode } from "../lib/display-code";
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
    const expire = () => { controller.current?.abort(); setPrepared(null); setBusy(false); setMessage("材料已过期。发送前请重新准备。"); };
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
      if (result.context.subject_id !== subjectId || !sameAssociationSource(result.context.source, source) || sourceLocatorKey(result.context.source_locator) !== sourceLocatorKey(location.locator) || historicalTime(result.context.source_reviewed_as_of) !== historicalTime(location.asOf) || result.context.targets.length !== chosen.length || result.context.targets.some((target, index) => target.thesis_revision_id !== chosen[index].thesis_revision_id || target.assumption_id !== chosen[index].assumption_id)) throw new Error("准备材料与所选字段及假设不匹配。");
      if (abort.signal.aborted) return;
      onPrepared(result.context, origin); setPrepared(result);
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "无法准备材料。"); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  async function offer() {
    if (!prepared) return;
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort; setBusy(true); setMessage(null);
    const outcome = await offerAssociationDraft(prepared, abort.signal);
    if (abort.signal.aborted) return;
    setBusy(false); setMessage(outcome === "accepted" ? "由 Copilot 生成。请选择具体模型，复核私密内容同意，然后单独发送。您的链接草稿将被保留。"
      : outcome === "occupied" ? "Copilot 中已包含草稿或正在进行的操作。其内容及本链接草稿已保留。请完成或清除它，然后重新尝试。"
        : "Copilot 不可用或未配置。未发送任何材料，链接草稿已保留。");
  }
  return <Disclosure title="准备关联建议" variant="compact">
    <p>读取一个选定字段，并附带一到三个当前假设。以下完整材料仅在 Copilot 中经过独立模型和隐私复核后才会发送。</p>
    <FormField label="对比假设" required><div role="group" aria-label="对比假设" aria-required="true">{currentTargets.map(target => { const key = `${target.thesis_revision_id}:${target.assumption_id}`; return <label key={key}><Input type="checkbox" checked={selected.includes(key)} disabled={disabled || busy || !selected.includes(key) && selected.length >= 3} onChange={event => changeSelection(key, event.target.checked)} />{target.thesis_title} · v{target.revision_no} · {target.statement}</label>; })}</div></FormField>
    {!currentTargets.length && <p>目前没有可用的假设。请手动继续链接。</p>}
    <Button disabled={disabled || busy || !selected.length} onClick={() => { void prepare(); }}>{busy ? "准备中…" : "阅读并准备材料"}</Button>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {prepared && <><p>精确材料 · 过期 {formatDate(prepared.expires_at)}此读取未调用模型或保存候选方案。</p><Textarea aria-label="精确关联材料" readOnly value={prepared.prompt} rows={12} /><Button disabled={disabled || busy} onClick={() => { void offer(); }}>准备 Copilot 草稿</Button></>}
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
        if (!target?.available || !target.draft || !suggestion) throw new Error("此建议已不再符合要求。请重新查看保存的结果，或准备新的材料。");
        onUse(target.draft, suggestion, next.context, identity);
      }
    } catch (cause) { if (!abort.signal.aborted) { if (targetIndex === undefined) setResult(null); setError(cause instanceof Error ? cause.message : "无法读取保存的建议。"); } }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  if (!identity) return null;
  return <section id="association-suggestion-results" aria-label="已保存的关联建议"><h3>已保存的关联建议</h3><p>查看保存的结果会检查其原始字段和当前假设版本。它不会再次调用模型。</p>
    <Button disabled={disabled || busy} onClick={() => { void read(); }}>{busy ? "正在检查已保存的建议…" : "阅读已保存建议"}</Button>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {result && <><p>{result.result.explanation}</p>{result.result.suggestions.length === 0 && <p>未建议任何关联关系。这是最终结果，未进行草稿修改。</p>}{result.result.suggestions.map(suggestion => { const target = result.targets.find(target => target.target_index === suggestion.target_index), reference = result.context.targets.find(target => target.target_index === suggestion.target_index); return <article aria-label={`关联建议 ${suggestion.target_index}`} key={suggestion.target_index}><h4>假设 {suggestion.target_index} · {displayCode(suggestion.stance)}</h4><p>{target?.draft?.target.statement ?? `原始假设 ${reference?.assumption_id ?? "unavailable"}`}</p><p>{suggestion.rationale}</p><p><strong>限制</strong> · {suggestion.limitations}</p>{!target?.available && <ErrorNote>该字段或假设已更改或不可用。使用建议前请准备新内容。 {target?.reason}</ErrorNote>}<Button disabled={disabled || busy || !target?.available} onClick={() => { void read(suggestion.target_index); }}>将建议填入关联草稿</Button></article>; })}</>}
  </section>;
}
