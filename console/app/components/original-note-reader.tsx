"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { Badge, Button, Disclosure, ErrorNote, FormField, Select } from "./ui";
import styles from "../styles/note-desk.module.css";
import { markProgress, progress, type Bookmark } from "../lib/reading-shelf";
import { reveal } from "../lib/reading-focus";
import { historicalTime } from "../lib/historical-trade-plan";

type Row = Record<string, unknown>;

export function useOriginalNote(revision: string, verify?: (note: Row) => boolean, cutoffDecisionId?: string) {
  const [block, setBlock] = useState(0);
  const [offset, setOffset] = useState(0);
  const cutoffQuery = cutoffDecisionId ? `&cutoff_decision_id=${encodeURIComponent(cutoffDecisionId)}` : "";
  const route = `/api/note-desk/${encodeURIComponent(revision)}?include_content=true&include_portfolio=false&block_index=${block}&text_offset=${offset}${cutoffQuery}`;
  const read = useApi<{ data: Row }>(route);
  const received = read.data?.data;
  const data = received?.note_revision_id === revision && (!verify || verify(received)) ? received : null;
  const blocks = listOf<Row>(data, "blocks");
  const content = asObject(data?.content);
  const current = read.dataRoute === route;
  const passage = current && !read.loading && !read.error
    && content.block_index === block && content.text_offset === offset && typeof content.text === "string"
    ? content : null;
  const loading = read.loading || (!read.error && Boolean(data) && !current);
  const unavailable = Boolean(read.error || (!loading && (!data || (data.content !== null && !passage))));
  return {
    revision, block, offset, blocks, passage, loading, unavailable,
    count: typeof data?.block_count === "number" ? data.block_count : null,
    author: blocks.find(row => row.index === block)?.speaker_label,
    select: (index: number, start = 0) => { setBlock(index); setOffset(start); },
    setOffset, reload: read.refresh,
  };
}

export function OriginalNotePassage({ reader, coverage, reading = false, resumable = false }: {
  reader: ReturnType<typeof useOriginalNote>; coverage: unknown; reading?: boolean; resumable?: boolean;
}) {
  const { block, offset, blocks, passage, loading, unavailable, select, setOffset } = reader;
  const ref = useRef<HTMLDivElement>(null);
  const [resume, setResume] = useState<Bookmark | null>(null);
  useEffect(() => {
    if (resumable) setResume(progress(reader.revision));
  }, [reader.revision, resumable]);
  const navigation = useRef(false);
  useEffect(() => {
    if (navigation.current && !loading) {
      if (passage && resumable) markProgress({ revision: reader.revision, block, offset });
      reveal(ref.current);
      navigation.current = false;
    }
  }, [block, offset, loading, passage, resumable, reader.revision]);
  function jump(index: number, start = 0) {
    navigation.current = reading;
    setResume(null);
    if (block === index) setOffset(start); else select(index, start);
  }
  const authors: Record<string, string> = { USER: "本人", QUOTED: "引用", QUOTED_AUTHOR: "被引用的作者", NAMED_PERSON: "提及的人物", UNATTRIBUTED: "归属不明", OTHER: "他人", UNKNOWN: "归属待核实" };
  const author = (value: unknown) => authors[String(value)] || text(value, "归属待核实");
  return <>
    {reading && <div className={styles.attribution} ref={ref} tabIndex={-1}>
      <span>{coverage === "FULL" ? author(passage?.speaker_kind ?? blocks.find(r => r.index === block)?.speaker_kind) : "缓存原文"}</span>
      {Boolean(reader.author) && reader.author !== passage?.speaker_kind ? <span>{text(reader.author)}</span> : null}
      {(block > 0 || (reader.count ?? blocks.length) > 1) && <small>第 {block + 1}{reader.count && " / " + reader.count} 段</small>}
      {offset > 0 && <small>接续阅读 · {offset}</small>}
    </div>}
    {coverage === "SUMMARY_ONLY" && <p>以下为已保存的缓存原文，整篇笔记是否完整及作者归属尚未核验。</p>}
    {loading && <p role="status">正在读取该版本的笔记原文…</p>}
    {unavailable && <ErrorNote role="alert">该版本的笔记原文读取失败。 <Button wrap onClick={reader.reload}>重试读取原文</Button></ErrorNote>}
    {!loading && !unavailable && !passage && <p>此版本尚无可读取的缓存文字。可同步 Moomoo 笔记后重试。</p>}
    {resume && passage && (reader.count === null || resume.block < reader.count) &&
      <Button size="sm" onClick={() => jump(resume.block, resume.offset)}>回到上次读到的位置 · 第 {resume.block + 1} 段</Button>}
    {reading && block > 1 && <Button size="sm" onClick={() => jump(0)}>第一段</Button>}
    {block > 0 && <Button wrap onClick={() => jump(block - 1)}>上一段</Button>}
    {blocks.length > (reading ? 1 : 0) && <FormField label={reading ? "选择段落" : coverage === "FULL" ? "归属章节" : "缓存原始文本"}>
      <Select value={block} onChange={event => jump(Number(event.target.value))}>
        {blocks.map(row => <option key={String(row.index)} value={Number(row.index)}>{reading ? ["第 " + (Number(row.index) + 1) + " 段", text(row.section_date, "日期未标明"), author(row.speaker_label), author(row.speaker_kind)].filter((v, i, a) => a.indexOf(v) === i).join(" · ") : [text(row.section_date, "无日期"), text(row.speaker_label), displayCode(row.speaker_kind)].join(" · ")}</option>)}
      </Select>
    </FormField>}
    {passage && <>
      {!reading && <Badge value={text(passage.speaker_kind)} />}
      <p className={reading ? styles.prose : undefined} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text(passage.text, "")}</p>
      {passage.content_redacted === true && <p>已隐藏疑似敏感信息和网址。</p>}
      {offset > 0 && <Button wrap onClick={() => jump(block)}>回到本段开头</Button>}
      {typeof passage.next_text_offset === "number" && <Button wrap onClick={() => jump(block, Number(passage.next_text_offset))}>继续阅读本段</Button>}
      {typeof passage.next_block_index === "number" && <Button wrap onClick={() => jump(Number(passage.next_block_index))}>下一段</Button>}
    </>}
  </>;
}

type NoteScope = { instrumentId: string; proposedAt?: bigint };

function ReadOriginalNote({ revision, scope }: { revision: string; scope?: NoteScope }) {
  const reader = useOriginalNote(revision, note => {
    if (note.coverage !== "FULL") return false;
    if (scope && note.instrument_id !== scope.instrumentId) return false;
    const observed = historicalTime(note.observed_at);
    return scope?.proposedAt === undefined || (observed !== null && observed <= scope.proposedAt);
  });
  return <OriginalNotePassage reader={reader} coverage="FULL" />;
}

export function OriginalNoteDisclosure({ revision, scope, className }: {
  revision: string; scope?: NoteScope; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return <Disclosure title="阅读笔记原文" variant="compact" className={className} onToggle={setOpen}>
    {open && <ReadOriginalNote revision={revision} scope={scope} />}
  </Disclosure>;
}
