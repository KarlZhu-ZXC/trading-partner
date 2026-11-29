"use client";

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
    <Card kicker="HISTORICAL CONTEXT" title="Confirmed Thesis Revision">
      <p>{revisionId}</p>
      {read.loading && <p role="status">Reading the confirmed revision…</p>}
      {!read.loading && (read.error || !revision) && <>
        <ErrorNote>The exact confirmed revision could not be read.</ErrorNote>
        <Button onClick={read.refresh}>Retry Revision Read</Button>
      </>}
      {revision && <>
        <DescriptionList columns={2} items={[
          { label: "Thesis / Version", value: `${revision.thesis_id} · v${revision.revision_no}` },
          { label: "Confirmed", value: `${formatDate(revision.confirmed_at)} · ${revision.confirmed_by}` },
          { label: "Rating", value: revision.rating },
          { label: "Confidence", value: revision.confidence_band },
          { label: "Statement", value: revision.statement },
          { label: "Rationale", value: revision.rationale },
          { label: "Invalidation Check", value: revision.invalidation_check_note },
        ]} />
        {!!revision.assumptions?.length && <Disclosure title="Confirmed Assumptions" variant="compact">
          {revision.assumptions.map((item, index) => <DescriptionList key={index} items={[
            { label: "Statement", value: item.statement },
            { label: "Basis", value: item.basis },
            { label: "Falsifiability", value: item.falsifiability },
          ]} />)}
        </Disclosure>}
        {!!revision.invalidations?.length && <Disclosure title="Confirmed Invalidation Conditions" variant="compact">
          {revision.invalidations.map((item, index) => <DescriptionList key={index} items={[
            { label: "Condition", value: item.description },
            { label: "Observable", value: item.observable },
            { label: "Severity", value: item.severity.toUpperCase() },
          ]} />)}
        </Disclosure>}
        {source && proposedAt !== null && <OriginalNoteDisclosure key={source.revision_id}
          revision={source.revision_id} scope={{ instrumentId: source.instrument_id, proposedAt }} />}
        {revision.supersedes_revision_no != null && (previousId
          ? <ActionGroup><Button onClick={() => onReadRevision(previousId)}>Read Previous Revision</Button></ActionGroup>
          : <ErrorNote>Previous revision v{revision.supersedes_revision_no} could not be verified.</ErrorNote>)}
      </>}
    </Card>
  </div>;
}
