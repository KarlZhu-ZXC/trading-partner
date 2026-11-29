"use client";

import { useState } from "react";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { Badge, Button, Disclosure, ErrorNote, FormField, Select } from "./ui";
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
    block, offset, blocks, passage, loading, unavailable,
    author: blocks.find(row => row.index === block)?.speaker_label,
    select: (index: number) => { setBlock(index); setOffset(0); },
    setOffset, reload: read.refresh,
  };
}

export function OriginalNotePassage({ reader, coverage }: {
  reader: ReturnType<typeof useOriginalNote>; coverage: unknown;
}) {
  const { block, offset, blocks, passage, loading, unavailable, select, setOffset } = reader;
  return <>
    {coverage === "SUMMARY_ONLY" && <p>以下为已保存的缓存原文，整篇笔记是否完整及作者归属尚未核验。</p>}
    {loading && <p role="status">正在读取该版本的笔记原文…</p>}
    {unavailable && <ErrorNote role="alert">该版本的笔记原文读取失败。 <Button wrap onClick={reader.reload}>Retry Original Passage</Button></ErrorNote>}
    {!loading && !unavailable && !passage && <p>此版本尚无可读取的缓存文字。可同步 Moomoo 笔记后重试。</p>}
    {block > 0 && <Button wrap onClick={() => select(block - 1)}>Previous Attributed Section</Button>}
    {blocks.length > 0 && <FormField label={coverage === "FULL" ? "Attributed Section" : "Cached Original Text"}>
      <Select value={block} onChange={event => select(Number(event.target.value))}>
        {blocks.map(row => <option key={String(row.index)} value={Number(row.index)}>{text(row.section_date, "Undated")} · {text(row.speaker_label)} · {text(row.speaker_kind)}</option>)}
      </Select>
    </FormField>}
    {passage && <>
      <Badge value={text(passage.speaker_kind)} />
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text(passage.text, "")}</p>
      {passage.content_redacted === true && <p>Secret-like values and URLs are hidden in this reading view.</p>}
      {offset > 0 && <Button wrap onClick={() => setOffset(0)}>Back to Section Start</Button>}
      {typeof passage.next_text_offset === "number" && <Button wrap onClick={() => setOffset(Number(passage.next_text_offset))}>Continue This Section</Button>}
      {typeof passage.next_block_index === "number" && <Button wrap onClick={() => select(Number(passage.next_block_index))}>Next Attributed Section</Button>}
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
  return <Disclosure title="Read Original Note" variant="compact" className={className} onToggle={setOpen}>
    {open && <ReadOriginalNote revision={revision} scope={scope} />}
  </Disclosure>;
}
