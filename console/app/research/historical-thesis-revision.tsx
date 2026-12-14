"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef } from "react";
import { useApi } from "../lib/api";
import { ActionGroup, Button, Card, DescriptionList, Disclosure, ErrorNote, formatDate } from "../components/ui";
import { historicalTime } from "../lib/historical-trade-plan";
import { OriginalNoteDisclosure } from "../components/original-note-reader";

type Revision = {
  subject_id: string; revision_id: string; thesis_id: string; revision_no: number;
  confirmed_at: string; confirmed_by: string; statement: string; rationale: string;
  rating: string; confidence_band: string; invalidation_check_note: string;
  proposed_at: string;
  supersedes_revision_no?: number | null;
  previous_revision_id?: string;
  source_note?: { revision_id: string; instrument_id: string; candidate_id: string };
  assumptions?: { statement: string; basis: string; falsifiability: string }[];
  invalidations?: { description: string; observable: string; severity: string }[];
};

export function HistoricalThesisRevision({ subjectId, revisionId, onReadRevision }: {
  subjectId: string; revisionId: string; onReadRevision: (id: string) => void;
}) {
  const read = useApi<{ data: Revision }>(
    `/api/research/${encodeURIComponent(subjectId)}/thesis-revisions/${encodeURIComponent(revisionId)}`,
  );
  const data = read.data?.data;
  const revision = data?.subject_id === subjectId && data.revision_id === revisionId ? data : null;
  const proposedAt = historicalTime(revision?.proposed_at);
  const source = revision?.source_note;
  const previousId = revision?.previous_revision_id;
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    anchor.current?.focus({ preventScroll: true });
    anchor.current?.scrollIntoView({ block: "start" });
  }, [revisionId]);
  return <div tabIndex={-1} ref={anchor}>
    <Card kicker="历史背景" title="确认投资判断修订">
      <p>{revisionId}</p>
      {read.loading && <p role="status">正在阅读确认的修订内容…</p>}
      {!read.loading && (read.error || !revision) && <>
        <ErrorNote>无法读取确切的确认修订内容。</ErrorNote>
        <Button onClick={read.refresh}>重试 修订 查看</Button>
      </>}
      {revision && <>
        <DescriptionList columns={2} items={[
          { label: "投资判断/版本", value: `${revision.thesis_id} · v${revision.revision_no}` },
          { label: "已确认", value: `${formatDate(revision.confirmed_at)} · ${displayCode(revision.confirmed_by)}` },
          { label: "评级", value: displayCode(revision.rating) },
          { label: "置信度", value: displayCode(revision.confidence_band) },
          { label: "声明", value: revision.statement },
          { label: "理由", value: revision.rationale },
          { label: "失效条件检查", value: revision.invalidation_check_note },
        ]} />
        {!!revision.assumptions?.length && <Disclosure title="已确认假设" variant="compact">
          {revision.assumptions.map((item, index) => <DescriptionList key={index} items={[
            { label: "声明", value: item.statement },
            { label: "依据", value: item.basis },
            { label: "可证伪性", value: item.falsifiability },
          ]} />)}
        </Disclosure>}
        {!!revision.invalidations?.length && <Disclosure title="已确认的失效条件" variant="compact">
          {revision.invalidations.map((item, index) => <DescriptionList key={index} items={[
            { label: "条件", value: item.description },
            { label: "可观测", value: item.observable },
            { label: "严重程度", value: displayCode(item.severity) },
          ]} />)}
        </Disclosure>}
        {source && proposedAt !== null && <OriginalNoteDisclosure key={source.revision_id}
          revision={source.revision_id} scope={{ instrumentId: source.instrument_id, proposedAt }} />}
        {revision.supersedes_revision_no != null && (previousId
          ? <ActionGroup><Button onClick={() => onReadRevision(previousId)}>阅读前次修订</Button></ActionGroup>
          : <ErrorNote>前一版本{revision.supersedes_revision_no} 无法验证。</ErrorNote>)}
      </>}
    </Card>
  </div>;
}
