"use client";

import { useState } from "react";
import { useApi, listOf } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { withinCutoff } from "../lib/decision-archive";
import { historicalTime } from "../lib/historical-trade-plan";
import { reflectionLabels } from "../lib/note-reflection";
import { Button, DescriptionList, Disclosure, ErrorNote, FormField, Textarea, formatDate } from "./ui";
import { useAccountLabel } from "./account-aliases";

import type { AnalysisSource } from "./note-analysis-context";

type Dict = Record<string, unknown>;
type ConclusionScope = { decision_id: string; decided_at: string } | null;

export function conclusionScopeQuery(scope: ConclusionScope) {
  return scope ? `scope=conclusions&cutoff_decision_id=${encodeURIComponent(scope.decision_id)}` : "scope=conclusions";
}

export function matchesConclusionScope(data: Dict | undefined, scope: ConclusionScope) {
  return scope ? data?.cutoff_decision_id === scope.decision_id
    && historicalTime(data?.cutoff) !== null && historicalTime(data?.cutoff) === historicalTime(scope.decided_at)
    : data?.cutoff_decision_id === null && data?.cutoff === null;
}

function SavedPositionSnapshot({ revision, journalId, source, scope }: {
  revision: string; journalId: string; source: Dict; scope: ConclusionScope;
}) {
  const [open, setOpen] = useState(false);
  const label = useAccountLabel();
  const query = new URLSearchParams({ journal_id: journalId, snapshot_id: text(source.snapshot_id),
    ...(scope ? { cutoff_decision_id: scope.decision_id } : {}) });
  const read = useApi<{ data: Dict }>(`/api/note-desk/${encodeURIComponent(revision)}/conclusion-snapshot?${query}`, { enabled: open });
  const data = read.data?.data, account = asObject(data?.account);
  const exact = data?.note_revision_id === revision && data.journal_id === journalId
    && data.instrument_id === source.instrument_id && matchesConclusionScope(data, scope)
    && ["snapshot_id", "provider", "environment", "account_ref", "currency"].every(key => account[key] === source[key])
    && ["account_as_of", "fetched_at"].every(key => {
      const at = historicalTime(source[key]);
      return at !== null && historicalTime(account[key]) === at;
    });
  const amount = (value: unknown) => typeof value === "string" ? `${value} ${text(account.currency)}` : "未知";
  return <Disclosure title="核对结论引用的账户快照" meta={text(source.account_as_of)} variant="compact" onToggle={setOpen}>
    {open && (read.loading ? <p role="status">正在读取原快照…</p> : read.error || !exact ? <>
      <ErrorNote>无法核对这份结论引用的账户快照。</ErrorNote><Button onClick={read.refresh}>重试读取原快照</Button>
    </> : <DescriptionList columns={2} items={[
      { label: "账户", value: `${label(account)} · ${text(account.provider)} · ${text(account.environment)}` },
      { label: "标的", value: text(data.instrument_id) },
      { label: "快照", value: text(account.snapshot_id) },
      { label: "账户截至 / 读取时间", value: `${text(account.account_as_of)} / ${text(account.fetched_at)}` },
      { label: "快照净资产", value: amount(account.net_assets) },
      { label: "账面现金", value: amount(account.cash) },
      { label: "标的股数 / 市值", value: `${text(account.quantity, "未知")} / ${amount(account.market_value)}` },
      { label: "持仓覆盖", value: text(account.positions_coverage, "未知") },
    ]} />)}
  </Disclosure>;
}

export function SavedNoteEntry({ revision, journal, label = "Discussion", onSource, conclusionScope }: { revision: string; journal: Dict; label?: "Discussion" | "Conclusion"; onSource?: (source: AnalysisSource) => void; conclusionScope?: ConclusionScope }) {
  const journalId = text(journal.journal_id);
  const [offset, setOffset] = useState(0);
  const scopeQuery = conclusionScope === undefined ? "" : `&${conclusionScopeQuery(conclusionScope)}`;
  const request = useApi<{ data: Dict }>(
    `/api/note-desk/${encodeURIComponent(revision)}?include_content=true&include_portfolio=false&journal_id=${encodeURIComponent(journalId)}&text_offset=${offset}${scopeQuery}`,
  );
  const content = asObject(request.data?.data?.discussion_content);
  const current = request.data?.data?.note_revision_id === revision
    && content.journal_id === journalId
    && content.note_revision_id === journal.note_revision_id
    && (conclusionScope === undefined || matchesConclusionScope(request.data.data, conclusionScope))
    && (!conclusionScope || withinCutoff(content.created_at, conclusionScope.decided_at))
    && content.text_offset === offset;
  const next = content.next_text_offset;
  const labels = label === "Conclusion" && current && !request.loading && !request.error ? reflectionLabels(content.topic_tags) : [];
  return <section aria-label={`Saved ${label} Text`}>
    <p>{journal.note_revision_id === revision ? "Saved for this note revision." : "Saved for another note revision."} This record does not update a formal investment judgment.</p>
    <Disclosure title="Source Revision" variant="compact"><code>{text(journal.note_revision_id)}</code></Disclosure>
    {labels.length > 0 && <p>{labels.join(" · ")}</p>}
    {request.loading && <p role="status">Loading saved {label.toLowerCase()}…</p>}
    {request.error || (!request.loading && (!current || typeof content.text !== "string"))
      ? <><ErrorNote>Saved {label.toLowerCase()} unavailable. Retry this read; do not record it again.</ErrorNote><Button onClick={request.refresh}>Retry {label} Read</Button></>
      : !request.loading && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text(content.text)}</p>}
    {label === "Conclusion" && current && !request.loading && !request.error
      && listOf<Dict>(content, "position_sources").map(source => typeof source.snapshot_id === "string" &&
        <SavedPositionSnapshot key={source.snapshot_id} revision={revision} journalId={journalId}
          source={source} scope={conclusionScope ?? null} />)}
    {onSource && current && !request.loading && !request.error && typeof content.text === "string" && <Button onClick={() => onSource({
      id: `${journalId}:${offset}`, journalId, revision: text(content.note_revision_id), textOffset: offset,
      label: `已读历史记录 · ${text(journal.title)} · 偏移 ${offset}`,
      attribution: `已保存个人记录（原作者：${text(content.authored_by ?? journal.authored_by, "未提供；不推断为用户观点")}）`,
    })}>选为分析引用来源</Button>}
    {offset > 0 && <Button disabled={request.loading} onClick={() => setOffset(0)}>Back to {label} Start</Button>}
    {!request.error && !request.loading && current && typeof next === "number" && Number.isInteger(next) && next > offset
      && <Button onClick={() => setOffset(next)}>Continue Saved {label}</Button>}
  </section>;
}

export function NoteConversation({ revision, coverage }: {
  revision: string;
  coverage: unknown;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const request = useApi<{ data: Dict }>(
    `/api/note-desk/${encodeURIComponent(revision)}?include_discussions=true&include_portfolio=false`,
    { enabled: historyOpen },
  );
  const metadata = request.data?.data?.note_revision_id === revision ? request.data.data : undefined;
  const { loading, error } = request;
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [selectedJournal, setSelectedJournal] = useState<string | null>(null);
  const prompt = coverage === "FULL"
    ? `Use Trading Partner to read the private Moomoo note at exact revision ${JSON.stringify(revision)}, keeping my words separate from quoted viewpoints. Compare it with available saved discussions, cross-account holdings and related transactions, preserving source times and coverage gaps. Discuss the changes with me. Record a conclusion only if I explicitly ask; this request does not authorize a broker refresh, model analysis workflow, formal judgment update or order.`
    : `Use Trading Partner to read the available cached original text for the Moomoo note at exact revision ${JSON.stringify(revision)} and its available saved account context. The cached text is not verified as the complete note; preserve that limitation and do not invent missing text or speaker attribution. Discuss the available context with me; this request does not authorize a sync, model analysis workflow, saved conclusion, formal judgment update or order.`;
  async function copyRequest() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }
  const history = listOf<Dict>(metadata, "discussion_history").filter(entry => entry.entry_kind !== "PERSONAL_CONCLUSION");
  return <>
    <p>Optionally discuss this exact note in Codex. Your note can stand on its own; save a discussion conclusion only when you want to retain it.</p>
    <Button onClick={() => { void copyRequest(); }}>Copy Codex Request</Button>
    {copyState === "copied" && <p role="status">Request copied. Paste it into your Codex conversation when ready. No note text or account values were copied.</p>}
    {copyState === "manual" && <><p role="status">Clipboard unavailable. Select and copy the request below.</p><FormField label="Codex Request"><Textarea readOnly value={prompt} rows={5} /></FormField></>}
    <Disclosure title="Saved Discussions" onToggle={setHistoryOpen}>
      {loading && <p role="status">Loading discussion history…</p>}
      {error || metadata?.discussion_coverage === "UNAVAILABLE"
        ? <><p>Discussion history is unavailable; this does not mean there are no saved discussions.</p><Button onClick={request.refresh}>Retry Discussion History</Button></>
        : !loading && metadata && history.length === 0 && <p>No discussion found in the available history.</p>}
      {history.map(journal => {
        const id = text(journal.journal_id);
        return <article key={id}>
          <strong>{text(journal.title)}</strong>
          <p>{formatDate(journal.created_at)} · {journal.note_revision_id === revision ? "This note revision" : "Another note revision"}</p>
          <Button onClick={() => setSelectedJournal(current => current === id ? null : id)}>
            {selectedJournal === id ? "Close Saved Discussion" : "Read Saved Discussion"}
          </Button>
          {selectedJournal === id && <SavedNoteEntry key={id} revision={revision} journal={journal} />}
        </article>;
      })}
      {metadata?.discussion_coverage === "PARTIAL" && <p>Discussion history is bounded; older records may be omitted.</p>}
    </Disclosure>
  </>;
}
