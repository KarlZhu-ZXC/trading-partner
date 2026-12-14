"use client";

import { displayCode } from "../lib/display-code";
import { useRef, useState, type ReactNode } from "react";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { Button, Disclosure, ErrorNote, formatDate } from "./ui";
import { NoteOptionFacts } from "./note-account-context";
import { SavedNoteEntry } from "./note-conversation";
import { ActivityTimeline } from "./activity-timeline";

import type { AnalysisSource } from "./note-analysis-context";
import { confirmNoteDraftDiscard, NoteDraftScope } from "../lib/note-draft-guard";

type Dict = Record<string, unknown>;

function HistoryTrades({ revision, start, end }: { revision: string; start: string; end: string }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const query = new URLSearchParams({ start, end });
  if (cursor) query.set("cursor", cursor);
  const request = useApi<{ data: Dict }>(`/api/note-desk/${encodeURIComponent(revision)}/history-trades?${query}`);
  const data = request.data?.data;
  const current = !request.loading && !request.error && data
    && (data.cursor ?? null) === cursor;
  const coverage = asObject(data?.transaction_coverage);
  const rows = current ? listOf<Dict>(data, "items") : [];
  return <section aria-label="本周期交易记录">
    <p>{formatDate(start)} – {formatDate(end)}本期间已保存的活动将用于对比。时间顺序并不能证明交易跟随了笔记。</p>
    {request.loading && <p role="status">加载已保存的交易…</p>}
    {request.error && <ErrorNote>交易信息已更改或无法读取。请重新加载首页。</ErrorNote>}
    {current && (data.transactions_status === "UNAVAILABLE" || data.status === "UNAVAILABLE") && <p>已保存的交易不可用。</p>}
    {current && data.transactions_status !== "UNAVAILABLE" && data.status !== "UNAVAILABLE" && rows.length === 0 && <p>现有保存记录中无匹配交易。这并不表示完整券商历史。</p>}
    {rows.map((entry, index) => {
      const row = asObject(entry.transaction), option = asObject(entry.option);
      return <article key={index}>
        <strong>{text(row.instrument_id)} · {displayCode(row.side ?? row.kind)}</strong>
        <p>{formatDate(row.occurred_at)} · {displayCode(row.provider)} · {text(row.account_ref)}</p>
        <p>数量 {text(row.quantity, "不可用")} · 价格 {text(row.price, "不可用")} · 手续费 {text(row.fees, "不可用")} · {text(row.currency)}</p>
        <p>来源： {displayCode(text(row.source_type, "不可用"))}</p>
        {entry.option != null && <NoteOptionFacts option={option} />}
      </article>;
    })}
    {current && <>
      <p>历史覆盖 · {displayCode(data.history_coverage, "未知")}。各币种分开显示。</p>
      {listOf<string>(data, "warning_codes").map(code => <p key={code}>{displayCode(code)}</p>)}
      <Disclosure title="来源窗口">
        {listOf<Dict>(coverage, "receipts").map(receipt => <p key={text(receipt.receipt_id)}>
          {displayCode(receipt.provider)} · {text(receipt.account_ref)} · {formatDate(receipt.effective_start)} – {formatDate(receipt.effective_end)} · 获取时间 {formatDate(receipt.fetched_at)} · {displayCode(text(receipt.status))}
          {listOf<string>(receipt, "gap_codes").concat(listOf<string>(receipt, "unavailable_kinds")).map(kind => displayCode(kind)).join("、")}
        </p>)}
        {listOf<Dict>(coverage, "receipts").length === 0 && <p>当前时段没有可用的来源回执。</p>}
        {coverage.has_more === true && <p>还有其他来源时段未在本页展示。</p>}
      </Disclosure>
    </>}
    {(cursor || request.error) && <Button onClick={() => { setCursor(null); request.refresh(); }}>重新读取流水首页</Button>}
    {current && typeof data.next_cursor === "string" && <Button onClick={() => setCursor(text(data.next_cursor))}>查看更多同期流水</Button>}
  </section>;
}

export function NoteHistory({ revision, renderReader, onSource }: { revision: string; renderReader: (item: Dict) => ReactNode; onSource?: (source: AnalysisSource) => void }) {
  const draftScope = useRef(Symbol("history-draft"));
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showTrades, setShowTrades] = useState(false);
  const request = useApi<{ data: Dict }>(`/api/note-desk/${encodeURIComponent(revision)}/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
  const data = request.data?.data;
  const current = !request.loading && !request.error && data?.note_revision_id === revision && (data.cursor ?? null) === cursor;
  const items = current ? listOf<Dict>(data, "items") : [];
  return <section aria-label="思考历史">
    <p>按时间倒序查看笔记版本和个人记录。 {data?.scope === "NOTE" ? "该笔记没有明确关联的标的，仅展示自身历史。" : "按当前证券关联分组，未还原历史关联。"}</p>
    {request.loading && <p role="status">正在读取思考历史…</p>}
    {request.error && <ErrorNote>历史记录有变化或暂不可用，请重新读取第一页。</ErrorNote>}
    {current && data?.has_older_revisions === true && <p>还有更早的来源版本，请继续翻页核对。</p>}
    {current && data?.journals_status !== "AVAILABLE" && <p>结论和讨论{data?.journals_status === "PARTIAL" ? "尚未加载完整" : "暂时不可用"}。未显示不代表没有保存。</p>}
    {current && items.length === 0 && <p>现有资料中未查到历史记录。</p>}
    <ActivityTimeline label="笔记日志" entries={items.map(row => {
      const id = text(row.event_id), note = row.kind === "NOTE_REVISION", personal = row.kind === "PERSONAL_CONCLUSION";
      return { key: `${text(row.kind)}-${id}`, kind: text(row.kind), title: text(row.title), occurredAt: row.at,
        expanded: selected === id,
        actionLabel: `${selected === id ? "关闭历史记录" : note ? "打开笔记版本" : "阅读已保存记录"} · ${text(row.title)}`,
        onToggle: () => { if (confirmNoteDraftDiscard(draftScope.current)) setSelected(selected === id ? null : id); },
        summary: <><strong>{note ? `笔记 · 版本 ${text(row.version)}` : personal ? "个人结论" : "已保存的讨论"}</strong>
          <small>{note ? `同步修订 · ${displayCode(row.coverage)} · 数据时间 ${formatDate(row.source_timestamp)}` : "明确保存记录"}</small>
          {row.supersedes_journal_id != null && <small>取代了之前的保存记录。</small>}</>,
        content: selected === id && <NoteDraftScope.Provider value={draftScope.current}>{note ? renderReader(row) : <SavedNoteEntry key={id} revision={text(row.note_revision_id)} journal={row} label={personal ? "Conclusion" : "Discussion"} onSource={onSource} />}</NoteDraftScope.Provider>,
      };
    })} />
    <Button disabled={request.loading} onClick={() => { if (!confirmNoteDraftDiscard(draftScope.current)) return; setCursor(null); setSelected(null); setShowTrades(false); request.refresh(); }}>重新读取历史首页</Button>{" "}
    {current && typeof data?.next_cursor === "string" && <Button onClick={() => { if (!confirmNoteDraftDiscard(draftScope.current)) return; setCursor(text(data.next_cursor)); setSelected(null); setShowTrades(false); }}>更早的思考</Button>}
    {current && typeof data?.instrument_id === "string" && typeof data.window_start === "string" && typeof data.window_end === "string" && <>
      <Button onClick={() => setShowTrades(value => !value)}>{showTrades ? "收起同期流水" : "查看同期流水"}</Button>
      {showTrades && <HistoryTrades key={`${data.window_start}:${data.window_end}`} revision={revision} start={data.window_start} end={data.window_end} />}
    </>}
  </section>;
}
