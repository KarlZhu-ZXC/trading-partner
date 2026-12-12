"use client";

import { useEffect, useRef, useState } from "react";
import { getJson, postApi } from "../lib/api";
import { asObject } from "../lib/coerce";
import { FormActions, Button, Disclosure, ErrorNote, FormField, QuickLink, Select, Textarea } from "./ui";
import { REFLECTION_CONTEXTS, REFLECTION_QUESTIONS, reflectionContent } from "../lib/note-reflection";
import { SavedNoteEntry } from "./note-conversation";

type Dict = Record<string, unknown>;
type AnalysisSnapshot = { summary: string; valid: boolean };

function storageUnavailable(error: unknown): boolean {
  return error instanceof DOMException && ["SecurityError", "QuotaExceededError"].includes(error.name);
}

export function NoteConclusion({ revision, onSaved, analysis, onDirtyChange }: {
  revision: string; onSaved: (savedBody?: string) => void;
  analysis?: AnalysisSnapshot;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const storageKey = `note-conclusion-request:${revision}`;
  const [body, setBody] = useState("");
  const [question, setQuestion] = useState("");
  const [context, setContext] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [expectedHash, setExpectedHash] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Dict | null>(null);
  const [readSaved, setReadSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [storageLimited, setStorageLimited] = useState(false);
  const [appendedSummary, setAppendedSummary] = useState<string | null>(null);
  const [analysisAtReceipt, setAnalysisAtReceipt] = useState<AnalysisSnapshot | null>(null);
  const locked = useRef(false);
  const submitted = useRef<Dict | null>(null);
  const analysisAtSubmit = useRef<AnalysisSnapshot | null>(null);
  const currentAnalysis = useRef(analysis);
  currentAnalysis.current = analysis;
  const alive = useRef(true);
  const channel = useRef<BroadcastChannel | null>(null);
  const [otherSave, setOtherSave] = useState<string | null>(null);
  const [readOther, setReadOther] = useState(false);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let bus: BroadcastChannel;
    try { bus = new BroadcastChannel("trading-partner-note-receipts"); }
    catch { return; }
    channel.current = bus;
    bus.onmessage = event => {
      const notice = event.data;
      if (notice?.revision === revision && typeof notice.journalId === "string"
        && notice.journalId.startsWith("journal_") && notice.journalId.length <= 128) {
        setOtherSave(notice.journalId); setReadOther(false);
      }
    };
    return () => { channel.current = null; bus.close(); };
  }, [revision]);
  const appendedAnalysisChanged = analysis && appendedSummary !== null &&
    (!analysis.valid || (analysis.summary !== appendedSummary && !body.includes(analysis.summary)));
  const savedAnalysisChanged = analysis && analysisAtReceipt &&
    (analysis.summary !== analysisAtReceipt.summary || analysis.valid !== analysisAtReceipt.valid);

  useEffect(() => { onDirtyChange?.(Boolean(body.trim() || question || context) && !receipt); }, [body, question, context, receipt, onDirtyChange]);

  function appendAnalysis() {
    if (!analysis?.valid || !ready || busy || requestId || receipt || submitted.current) return;
    const next = [body.trimEnd(), analysis.summary].filter(Boolean).join("\n\n");
    if (next.length > 20000) {
      setMessage("追加后超过 20,000 字符，请先精简结论或假设，再追加。");
      return;
    }
    setBody(next); setAppendedSummary(analysis.summary);
    setMessage("已追加分析摘要。请检查并编辑后，再保存我的结论。");
  }

  async function checkReceipt(id: string) {
    const response = asObject(await getJson(`/api/note-desk/${encodeURIComponent(revision)}/conclusion-receipt?request_id=${encodeURIComponent(id)}`));
    const data = asObject(response.data);
    if (data.note_revision_id !== revision) throw new Error("Mismatched receipt");
    if (data.status !== "RECORDED" || typeof data.journal_id !== "string") return false;
    if (alive.current) {
      setReceipt(data); setMessage(null); setBody("");
      const savedBody = typeof submitted.current?.body_markdown === "string" ? submitted.current.body_markdown : undefined;
      // This baseline detects subsequent edits; it never claims a restored receipt contains this analysis.
      setAnalysisAtReceipt(analysisAtSubmit.current ?? currentAnalysis.current ?? null);
      if (submitted.current) channel.current?.postMessage({ revision, journalId: data.journal_id });
      submitted.current = null;
      analysisAtSubmit.current = null;
      onSaved(savedBody);
    }
    return true;
  }

  useEffect(() => {
    alive.current = true;
    let id: string | null = null;
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const pending = JSON.parse(saved);
        if (typeof pending.id !== "string" || !/^[a-f0-9]{64}$/.test(pending.bodyHash)) throw new Error("Invalid recovery data");
        id = pending.id; setExpectedHash(pending.bodyHash);
      }
    } catch (error) {
      if (!storageUnavailable(error)) {
        setMessage("The browser recovery record is unavailable. Check saved history before writing another conclusion.");
        return () => { alive.current = false; };
      }
      setStorageLimited(true);
    }

    setRequestId(id);
    if (id) {
      locked.current = true; setBusy(true);
      void checkReceipt(id).then(found => {
        if (!found && alive.current) setMessage("No saved receipt found yet. Re-enter the original conclusion to retry the same request, or check again.");
      }).catch(() => {
        if (alive.current) setMessage("Save outcome is unconfirmed. Check the saved receipt before starting another conclusion.");
      }).finally(() => {
        locked.current = false;
        if (alive.current) { setBusy(false); setReady(true); }
      });
    } else setReady(true);
    return () => { alive.current = false; };
    // The parent keys this editor by exact revision; draft text is never persisted.
  }, [storageKey]);

  async function save() {
    if (locked.current || !body.trim()) return;
    locked.current = true; setBusy(true); setMessage(null);
    const id = requestId ?? `note-conclusion:${crypto.randomUUID()}`;
    try {
      const reflection = reflectionContent(body, question, context);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(reflection.fingerprintInput));
      const bodyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (expectedHash && bodyHash !== expectedHash) {
        setMessage("This differs from the original pending conclusion. Re-enter the original text and selected reflection tags, or check its saved receipt.");
        return;
      }
      // Store only request identity and an equality fingerprint, never private text.
      try { sessionStorage.setItem(storageKey, JSON.stringify({ id, bodyHash })); }
      catch (error) {
        if (!storageUnavailable(error)) throw error;
        setStorageLimited(true);
      }
      setRequestId(id); setExpectedHash(bodyHash);
      if (!submitted.current) {
        const includesCurrentAnalysis = analysis?.valid && body.includes(analysis.summary);
        analysisAtSubmit.current = requestId ? null : appendedSummary !== null && !includesCurrentAnalysis
          ? { summary: appendedSummary, valid: true } : analysis ?? null;
        submitted.current = {
          operation: "journal", entry_type: "note", case_id: null,
          title: body.trim().split("\n")[0].slice(0, 120), body_markdown: body.trim(),
          authored_by: "user", confirmed_by: "user", instrument_ids: [],
          topic_tags: reflection.tags, related_entity_type: "external_note_revision",
          related_entity_id: revision, idempotency_key: id,
        };
      }
      try {
        await postApi("/api/tools/invoke", {
          tool_name: "research_memory_append", confirmation: "research_memory_append",
          arguments: { request: submitted.current }, preserve_full_result: true,
        });
      } catch { /* A lost response is resolved by the read-only exact-key receipt. */ }
      if (!await checkReceipt(id) && alive.current) {
        setMessage("尚未核实保存结果。请核对回执或重试原请求，系统会核对是否重复。");
      }
    } catch {
      if (alive.current) setMessage("未能核对回执。请保留草稿并重试原请求。");
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function recheck() {
    if (!requestId || locked.current) return;
    locked.current = true; setBusy(true);
    try {
      if (!await checkReceipt(requestId) && alive.current) setMessage("No saved receipt found yet. Retry the same request; do not start a duplicate conclusion.");
    } catch { if (alive.current) setMessage("The saved receipt could not be read. Try checking again."); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  }

  return <section aria-label="Personal Conclusion">
    <p>为这版笔记记下自己的看法。无需先讨论或创建研究档案，正式判断和订单都需单独确认。</p>
    {analysis && <>
      <Button disabled={!analysis.valid || !ready || busy || Boolean(requestId) || Boolean(receipt)} onClick={appendAnalysis}>附到我的结论</Button>
      {!analysis.valid && <p>请补齐已添加的假设，并重新测算或明确省略失效的仓位预览，再追加摘要。</p>}
      {!receipt && appendedAnalysisChanged && <p role="status">分析已更新，结论中的摘要尚未同步。正文保持不变；请检查后重新附入，并按需删去旧摘要。</p>}
      {requestId && !receipt && <p>原提交尚待确认；追加摘要不会改动或替换待确认提交。</p>}
    </>}
    {otherSave && otherSave !== receipt?.journal_id && <div>
      <p role="status">另一个标签页已为此版本保存结论。</p>
      <Button onClick={() => setReadOther(value => !value)}>{readOther ? "收起另一条结论" : "查看另一条结论"}</Button>
      {readOther && <SavedNoteEntry key={otherSave} revision={revision} journal={{ journal_id: otherSave, note_revision_id: revision }} label="Conclusion" />}
    </div>}
    {message && <ErrorNote>{message}</ErrorNote>}
    {storageLimited && !receipt && <p role="status">浏览器无法保存恢复信息，请保留此标签页并核对保存结果。</p>}
    {receipt ? <>
      <p role="status">本次结论已保存并关联到当前笔记版本。</p>
      <QuickLink href={`/decision-workbench?note_revision_id=${encodeURIComponent(revision)}&conclusion_id=${encodeURIComponent(String(receipt.journal_id))}#notes`}>从结论进入正式审阅</QuickLink>
      {savedAnalysisChanged && <p role="status">此前结论已保存；本次分析修改尚未保存。若需记录，请选择“另写一条结论”，检查后重新附入。</p>}
      <Button onClick={() => setReadSaved(value => !value)}>{readSaved ? "收起已存结论" : "阅读已存结论"}</Button>{" "}
      <Button onClick={() => {
        try { sessionStorage.removeItem(storageKey); }
        catch (error) { if (!storageUnavailable(error)) return; }
        setRequestId(null); setExpectedHash(null); setReceipt(null); setQuestion(""); setContext("");
        submitted.current = null; analysisAtSubmit.current = null;
        setAppendedSummary(null); setAnalysisAtReceipt(null); setReadSaved(false); setMessage(null);
      }}>另写一条结论</Button>
      {readSaved && <SavedNoteEntry revision={revision} journal={receipt} label="Conclusion" />}
    </> : <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <Disclosure title="复盘提示" variant="compact">
        <FormField label="复盘问题"><Select value={question} disabled={!ready || busy || submitted.current !== null} onChange={event => setQuestion(event.target.value)}>
          <option value="">自由记录</option>{REFLECTION_QUESTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></FormField>
        <FormField label="情境标签"><Select value={context} disabled={!ready || busy || submitted.current !== null} onChange={event => setContext(event.target.value)}>
          <option value="">无标签</option>{REFLECTION_CONTEXTS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></FormField>
      </Disclosure>
      <FormField label="我的结论" required><Textarea required maxLength={20000} rows={4} value={body}
        placeholder={REFLECTION_QUESTIONS.find(([code]) => code === question)?.[1] ?? "一句话也可以。"}
        disabled={!ready || busy || submitted.current !== null}
        onChange={event => setBody(event.target.value)} /></FormField>
      <FormActions><Button type="submit" variant="primary" disabled={!ready || busy || !body.trim()}>{busy ? "核对中…" : requestId ? "重试原结论" : "保存我的结论"}</Button>{" "}
      {requestId && <Button disabled={busy} onClick={() => { void recheck(); }}>查看保存回执</Button>}</FormActions>
    </form>}
  </section>;
}
