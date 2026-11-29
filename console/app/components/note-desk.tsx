"use client";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useNoteInbox } from "./use-note-inbox";
import { NoteAccountContext, noteWarningText as warningText, useNoteAccountContext } from "./note-account-context";
import { NoteHistory } from "./note-history";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { NoteAnalysisContext, type AnalysisSource } from "./note-analysis-context";
import { NotePositionPreview } from "./note-position-preview";
import { NoteStagedPositionPreview } from "./note-staged-position-preview";
import { confirmNoteDraftDiscard, useNoteDraftGuard } from "../lib/note-draft-guard";
import { NoteConclusion } from "./note-conclusion";
import { NoteConversation } from "./note-conversation";
import { NoteProviderReference, savedProviderCodes } from "./note-provider-reference";
import { postApi, listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { OriginalNotePassage, useOriginalNote } from "./original-note-reader";
import { CardTrigger, ActionGroup, Button, Card, Disclosure, Empty, ErrorNote, FormField, Input, LinkButton, formatDate } from "./ui";
import styles from "../styles/note-desk.module.css";
type Dict = Record<string, unknown>;
const CHANGE: Record<string, string> = { NEW_USER_NOTE: "New owner note", USER_TEXT_CHANGED: "Your text changed", USER_TEXT_UNCHANGED: "Your text unchanged", NO_USER_TEXT: "Quoted viewpoints only", CONTENT_UNAVAILABLE: "Full text unverified", CACHED_TEXT_AVAILABLE: "Cached original text available", PREVIOUS_CONTENT_UNAVAILABLE: "Prior full text unavailable" };

function selectedNote() {
  const id = new URL(window.location.href).searchParams.get("note_revision_id");
  return id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

function subscribeSelectedNote(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener("home-note-change", listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener("home-note-change", listener);
  };
}

function selectNote(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("note_revision_id", id);
  else url.searchParams.delete("note_revision_id");
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event("home-note-change"));
}

function NoteReader({ item, showHistory = true }: { item: Dict; showHistory?: boolean }) {
  const revision = text(item.note_revision_id);
  const [analysisSummary, setAnalysisSummary] = useState({ summary: "C1：尚未填写假设。\nB1：未读取技术摘要。", valid: true });
  const [positionSummary, setPositionSummary] = useState({ summary: "A1：未计算仓位预览。", valid: true });
  const [stagedSummary, setStagedSummary] = useState({ summary: "A3：未计算分阶段假设。", valid: true });
  const [analysisDirty, setAnalysisDirty] = useState(false);
  const [positionDirty, setPositionDirty] = useState(false);
  const [stagedDirty, setStagedDirty] = useState(false);
  const [conclusionDirty, setConclusionDirty] = useState(false);
  const [savedSummary, setSavedSummary] = useState("");
  const [historySources, setHistorySources] = useState<AnalysisSource[]>([]);
  const updateAnalysis = useCallback((summary: string, valid: boolean) => setAnalysisSummary({ summary, valid }), []);
  const summary = `笔记分析与仓位 · 个人记录\n笔记版本：${revision}\n笔记时间：${text(item.observed_at)}\n${analysisSummary.summary}\n\n${positionSummary.summary}\n\n${stagedSummary.summary}\n此摘要可编辑，不是系统认证回执；未改变正式判断、计划或订单。`;
  useNoteDraftGuard(conclusionDirty || ((analysisDirty || positionDirty || stagedDirty) && summary !== savedSummary));
  const addHistorySource = useCallback((source: AnalysisSource) => setHistorySources(previous => [...previous.filter(value => value.id !== source.id), source].slice(-30)), []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { reload: reloadAccounts, ...accounts } = useNoteAccountContext(revision, typeof item.instrument_id === "string" ? item.instrument_id : null);
  const reader = useOriginalNote(revision);
  const { passage, author, block, offset } = reader;
  const sources = useMemo(() => {
    if (!passage) return historySources;
    return [...historySources, {
      id: `${revision}:block:${block}:${offset}`, revision, blockIndex: block, textOffset: offset,
      label: `当前已读段落 ${block + 1} · 偏移 ${offset}`,
      attribution: `${text(passage.speaker_kind)} · ${text(author, "作者未提供")}`,
    }];
  }, [passage, author, block, offset, historySources, revision]);
  return <section aria-label="Note Context" className={styles.reader}>
    <p>Revision {text(item.version)} · Edited {formatDate(item.source_timestamp ?? item.observed_at)} · Synced {formatDate(item.observed_at)}. Original note text is distinct from any confirmed investment judgment.</p>
    <NoteProviderReference codes={savedProviderCodes(item.related_provider_codes)} />
    <OriginalNotePassage reader={reader} coverage={item.coverage} />
    <NoteAccountContext {...accounts} />
    {item.coverage === "FULL" && typeof item.instrument_id === "string" && item.instrument_id &&
      <LinkButton wrap href={`/research?draft=thesis&note_revision_id=${encodeURIComponent(revision)}`}>Draft Thesis from Note</LinkButton>}
    {item.coverage === "FULL" && <LinkButton wrap href={`/decision-workbench?note_revision_id=${encodeURIComponent(revision)}#notes`}>Review This Note in Journal</LinkButton>}
    <InvestmentProcessEntry key={`process-${revision}`} anchor={{ kind: "note", note_revision_id: revision }} />
    {item.coverage === "FULL" && <Disclosure title="分析与仓位">
      <p>按需核对理由、读取技术位置或测算一个目标仓位。各区域可跳过。未保存草稿仅在本页内存中，刷新或离开可能丢失；历史笔记旁采用的是本次选择的账户与技术资料。</p>
      <Disclosure title="怎么填写与保存" variant="compact">
        <ol>
          <li><strong>判断依据（C1）：</strong>点击「添加关键假设」，写下判断、支持材料、反方或缺口、再检查条件。想引用原文时，从上方原文选择已读来源。</li>
          <li><strong>技术位置（B1）：</strong>点击「读取技术摘要」，分别查看日线、周线与资料时间。读取失败时可以继续填写其他区域。</li>
          <li><strong>仓位预览（A1）：</strong>点击「读取已保存账户」，选择快照，填写假设成交价和调整后的目标仓位。例如填 5 表示目标为账户净资产的 5%。压力价可空；填好后点击「测算」，比较前后变化。</li>
          <li><strong>保存结论：</strong>展开下方「My Conclusion」，点击「附到我的结论」，检查并编辑文字，再点击「Save My Conclusion」。看到保存成功后，可用「Read Saved Conclusion」回读。</li>
        </ol>
        <p>三个区域都可跳过。改过仓位参数后需重新测算，或选择「省略本次仓位预览」，再追加摘要。保存前请核对结论里的摘要是否对应最新输入。</p>
      </Disclosure>
      <NoteAnalysisContext revision={revision} observedAt={typeof item.observed_at === "string" ? item.observed_at : null} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} sources={sources} onSummaryChange={updateAnalysis} onDirtyChange={setAnalysisDirty} />
      <NotePositionPreview revision={revision} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} onSummaryChange={setPositionSummary} onDirtyChange={setPositionDirty} />
      <NoteStagedPositionPreview revision={revision} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} onSummaryChange={setStagedSummary} onDirtyChange={setStagedDirty} />
      <p>要保留本次思考，请在下方「My Conclusion」中选择「附到我的结论」，检查后显式保存。</p>
    </Disclosure>}
    {item.coverage !== "FULL" && <p>缓存原文可以阅读；正式审阅仍需完整来源版本。</p>}
    {item.coverage === "FULL" && <Disclosure title="My Conclusion">
      <NoteConclusion key={revision} revision={revision} analysis={{ summary, valid: analysisSummary.valid && positionSummary.valid && stagedSummary.valid }} onDirtyChange={setConclusionDirty} onSaved={savedBody => { if (savedBody?.includes(summary)) setSavedSummary(summary); }} />
    </Disclosure>}
    {showHistory && <Disclosure title="Thinking History" onToggle={open => { if (open) setHistoryOpen(true); }}>
      {historyOpen && <NoteHistory key={revision} revision={revision} onSource={addHistorySource}
        renderReader={row => <NoteReader key={text(row.note_revision_id)} item={{ ...row, observed_at: row.at }} showHistory={false} />} />}
    </Disclosure>}
    <Disclosure title="Optional Discussion">
      <NoteConversation revision={revision} coverage={item.coverage} />
    </Disclosure>
    <Button wrap onClick={() => { reloadAccounts(); reader.reload(); }}>Reload Note Context</Button>
  </section>;
}
export function NoteDesk() {
  const [query, setQuery] = useState("");
  const [draftQuery, setDraftQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const request = useNoteInbox(query, offset);
  const selected = useSyncExternalStore(subscribeSelectedNote, selectedNote, () => null);
  const [all, setAll] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const items = listOf<Dict>(request.data?.data, "items");
  const visible = items.filter(item => selected === item.note_revision_id || all
    || !["USER_TEXT_UNCHANGED", "NO_USER_TEXT"].includes(text(item.change)));
  const selectedItem = visible.find(item => item.note_revision_id === selected);
  const [lastSelectedItem, setLastSelectedItem] = useState<Dict | null>(null);
  useEffect(() => { if (selectedItem) setLastSelectedItem(selectedItem); }, [selectedItem]);
  const retained = lastSelectedItem?.note_revision_id === selected ? lastSelectedItem : null;
  const restore = Boolean(selected && !selectedItem && !retained);
  const saved = useApi<{ data: Dict }>(
    `/api/note-desk/${encodeURIComponent(selected ?? "")}?include_portfolio=false`, { enabled: restore },
  );
  const restored = restore && !saved.error && saved.data?.data?.note_revision_id === selected
    ? saved.data.data : null;
  const pinned = !selectedItem && (retained || restored);
  const rows = pinned ? [pinned, ...visible] : visible;
  async function sync() {
    if (!confirmNoteDraftDiscard()) return;
    setSyncing(true); setMessage(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "external_state_sync", confirmation: "external_state_sync", arguments: { request: { operation: "notes" } }, preserve_full_result: true });
      if (asObject(response.result).ok !== true) throw new Error("Note sync is unavailable. Existing synced notes remain readable.");
      const receipt = asObject(asObject(response.result).data);
      const warnings = listOf<string>(receipt, "warning_codes");
      const incomplete = receipt.status === "PARTIAL" || warnings.length > 0;
      setMessage(incomplete
        ? `Sync incomplete. ${warnings.includes("MOOMOO_NOTES_REMOTE_AUTH_REQUIRED") ? "Moomoo remote authentication is unavailable; local cached notes remain readable. " : ""}Cloud changes are not confirmed. ${warnings.filter(code => code !== "MOOMOO_NOTES_REMOTE_AUTH_REQUIRED").map(warningText).join(" ")}`
        : ["SUCCEEDED", "SUCCESS", "COMPLETE"].includes(text(receipt.status))
          ? "Notes synced. No model analysis, account refresh or judgment update was requested."
          : "Sync coverage is unconfirmed. Reload saved notes to inspect available revisions.");
      request.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Sync unavailable"); }
    finally { setSyncing(false); }
  }
  return <Card className={styles.root} kicker="MOOMOO" title="Your Notes" action={<Button disabled={syncing} onClick={() => { void sync(); }}>{syncing ? "Syncing…" : "Sync Moomoo Notes"}</Button>}>
    <p className={styles.intro}>Read your notes, compare saved trades and review your thinking. Discussion and formal judgment are optional.</p>
    <form className={styles.search} onSubmit={event => { event.preventDefault(); if (!confirmNoteDraftDiscard()) return; setQuery(draftQuery.trim()); setOffset(0); selectNote(null); setAll(true); }}>
      <FormField label="Find Saved Notes"><Input value={draftQuery} maxLength={200} placeholder="Title, Instrument, or Provider Code" onChange={event => setDraftQuery(event.target.value)} /></FormField>
      <Button type="submit">Search Notes</Button>{" "}
      {query && <Button onClick={() => { if (!confirmNoteDraftDiscard()) return; setQuery(""); setDraftQuery(""); setOffset(0); selectNote(null); }}>Clear Search</Button>}
    </form>
    <ActionGroup className={styles.actions}><Button disabled={request.loading} onClick={() => { if (confirmNoteDraftDiscard()) request.refresh(); }}>Reload Saved Notes</Button><Button onClick={() => { if (confirmNoteDraftDiscard()) setAll(v => !v); }}>{all ? "Show Owner Changes" : "Show All Notes on This Page"}</Button></ActionGroup>
    {request.error && <ErrorNote>Saved notes could not be read. This does not mean the inbox is empty.</ErrorNote>}
    {message && <p role="status">{message}</p>}
    {!request.loading && !request.error && !request.data?.data && <ErrorNote>Note source coverage is unavailable.</ErrorNote>}
    {!request.loading && !request.error && request.data?.data && !selected && visible.length === 0 && <Empty>{all ? "No matching notes on this page." : "No owner text changes in the available synced notes. Use Show All Notes on This Page to read unchanged notes and quoted viewpoints."} No daily status update is required.</Empty>}
    {request.data?.data?.discussion_coverage === "UNAVAILABLE" && <p>Saved discussion history is unavailable. Available notes remain readable.</p>}
    {request.loading && <p role="status">Loading saved notes…</p>}
    {restore && !restored && (saved.loading ? <p role="status">Opening the saved note version…</p> : <ErrorNote role="alert">
      The saved note version could not be verified. <Button wrap onClick={saved.refresh}>Retry Saved Note</Button>{" "}
      <Button wrap onClick={() => selectNote(null)}>Close Saved Note</Button>
    </ErrorNote>)}
    {offset > 0 && <Button disabled={request.loading} onClick={() => { if (!confirmNoteDraftDiscard()) return; setOffset(Math.max(0, offset - 30)); selectNote(null); }}>Newer Notes</Button>}
    {request.data?.data?.has_more === true && <Button disabled={request.loading} onClick={() => { if (!confirmNoteDraftDiscard()) return; setOffset(offset + 30); selectNote(null); }}>Older Notes</Button>}
    <div className={styles.notes}>{rows.map(item => <article key={text(item.note_revision_id)} className={selected === item.note_revision_id ? styles.selected : undefined}>
      <CardTrigger aria-label={`${selected === item.note_revision_id ? "Close" : "Open"} Note · ${text(item.title)}`} aria-expanded={selected === item.note_revision_id} aria-controls={`note-panel-${text(item.note_revision_id)}`} onClick={() => { if (confirmNoteDraftDiscard()) selectNote(selected === item.note_revision_id ? null : text(item.note_revision_id)); }}>
        <span className={styles.instrument}>{text(item.instrument_id, "").split(":").at(-1)
          || savedProviderCodes(item.related_provider_codes)[0] || "Unassigned instrument"}</span>
        <strong>{text(item.title)}</strong>
        <small>{typeof item.instrument_id === "string" && `${item.instrument_id} · `}{formatDate(item.source_timestamp ?? item.observed_at)} · {CHANGE[text(item.change)] ?? "Change unavailable"}{item.discussion ? " · Discussion recorded" : ""}</small>
      </CardTrigger>
      <div id={`note-panel-${text(item.note_revision_id)}`} hidden={selected !== item.note_revision_id}>
        {selected === item.note_revision_id && <NoteReader key={selected} item={item} />}
      </div>
    </article>)}</div>
    <Disclosure title="Optional Research Workspace"><LinkButton href="/research">Open Research Archives</LinkButton><p>Use structured Thesis and Trade Plan workflows only when you need to formalize a judgment or execution plan. Reading a note does not require either.</p></Disclosure>
  </Card>;
}
