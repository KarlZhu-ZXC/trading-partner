"use client";

import { useEffect, useState } from "react";
import { HistoricalTradePlan } from "../components/historical-trade-plan";
import { matchesConclusionScope } from "../components/note-conversation";
import { OriginalNotePassage, useOriginalNote } from "../components/original-note-reader";
import { ReplayThesisDefinitions } from "../components/replay-thesis-definitions";
import { ActionGroup, Button, DescriptionList, Disclosure, Empty, ErrorNote } from "../components/ui";
import { getJson } from "../lib/api";
import { textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { decisionSourceRecord as record, decisionSourceRows as rows, matchesReviewDecision, reviewDecisionBinding, reviewDecisionPath, type DecisionSourceIdentity, type ReviewDecisionBinding } from "../lib/review-decision-source";

type Dict = Record<string, unknown>;

function DecisionNotePassages({ revision, decisionId, cutoff }: { revision: string; decisionId: string; cutoff: string }) {
  const reader = useOriginalNote(revision, note => note.coverage === "FULL"
    && matchesConclusionScope(note, { decision_id: decisionId, decided_at: cutoff }), decisionId);
  return <OriginalNotePassage reader={reader} coverage="FULL" />;
}

function DecisionNote({ replay, decisionId }: { replay: Dict; decisionId: string }) {
  const [open, setOpen] = useState(false);
  const revision = replay.external_note_revision_id;
  if (typeof revision !== "string" || !revision) return null;
  const cutoff = historicalTime(replay.cutoff);
  const visible = cutoff !== null && rows(replay.sources).some(row => {
    const source = record(row.source), recorded = historicalTime(row.recorded_at);
    const fact = historicalTime(row.fact_at);
    return source.kind === "OBSERVATION" && source.source_id === revision
      && recorded !== null && recorded <= cutoff && (row.fact_at === null || (fact !== null && fact <= cutoff));
  });
  if (!visible) return <p>The linked note version could not be verified at the Decision cutoff.</p>;
  return <Disclosure title="Read Original Decision Note" variant="compact" onToggle={setOpen}>
    {open && <DecisionNotePassages revision={revision} decisionId={decisionId} cutoff={text(replay.cutoff)} />}
  </Disclosure>;
}

function ExactDecisionSource({ binding, item }: { binding: DecisionSourceIdentity; item?: ReviewDecisionBinding }) {
  const [opened, setOpened] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Dict | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { subjectId, decisionId, firstSeenAt } = binding;
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    setBusy(true); setFailed(false);
    getJson(reviewDecisionPath(binding), controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const result = record(record(value).data);
      if (!matchesReviewDecision(result, binding)) { setFailed(true); return; }
      setData(result);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [opened, attempt, subjectId, decisionId, firstSeenAt]);
  const coverage = record(data?.coverage);
  const coverageMissing = Object.keys(coverage).length === 0 || Object.values(coverage).some(value => !["COMPLETE", "NOT_APPLICABLE"].includes(String(value)));
  return <section aria-label={`Original Decision ${decisionId}`}>
    <ActionGroup className="page-actions"><Button disabled={opened && busy} onClick={() => { if (opened) setAttempt(value => value + 1); else setOpened(true); }}>{opened && busy ? "Reading Original Decision…" : opened ? "Reload Original Decision" : "Review Original Decision"}</Button>
      {opened && <Button onClick={() => { setOpened(false); setData(null); }}>Close Original Decision</Button>}</ActionGroup>
    {opened && <>
      {item && <p>Review item {item.reviewItemId} · v{item.reviewItemVersion} · first observed {firstSeenAt}.</p>}
      {busy && <p role="status">Reading the exact saved Decision…</p>}
      {failed && <ErrorNote role="alert">{data
        ? "Reload failed. The last verified original Decision is still shown. Reload to retry."
        : "The original Decision is unavailable or does not match this source. Reload to retry."}</ErrorNote>}
      {data && <>
        <h4>{text(data.title)}</h4><p>{text(data.rationale)}</p>
        <DescriptionList columns={2} items={[
          { label: "Research Subject", value: subjectId }, { label: "Original Decision", value: decisionId },
          { label: "Decision Cutoff", value: text(data.cutoff) }, { label: "Recorded At", value: text(data.recorded_at) },
        ]} />
        <p>This is the original Decision and its pinned historical context. Later evidence and today’s Thesis are outside this view. A backdated Decision uses its event time as the cutoff; its rationale remains saved record context.</p>
        {coverageMissing && <ErrorNote>Historical coverage is incomplete or unavailable. Missing history does not mean there was no evidence or no unresolved question.</ErrorNote>}
        <DecisionNote key={JSON.stringify([data.external_note_revision_id, data.cutoff])} replay={data} decisionId={decisionId} />
        <section aria-label="Original Pinned Theses"><h4>Pinned Thesis Revisions & Assumptions</h4>
          {rows(data.revisions).length === 0 ? <Empty>No pinned Thesis revision is available at this cutoff.</Empty> : rows(data.revisions).map(revision => <Disclosure key={text(revision.revision_id)} title={text(revision.statement)} description={`Thesis ${text(revision.thesis_id)} · v${text(revision.revision_no)} · ${text(revision.revision_id)}`}>
            <p>{text(revision.rationale)}</p><p>Confirmed {text(revision.confirmed_at)} · {text(revision.confirmed_by)}</p>
            <p>Original invalidation check: {text(revision.invalidation_check_note, "Not recorded")}</p>
            {rows(revision.assumptions).length === 0 && <p>No assumptions are available for this pinned revision.</p>}
            <ReplayThesisDefinitions revision={revision} cutoff={data.cutoff} />
          </Disclosure>)}
        </section>
        <HistoricalTradePlan replay={data} subjectId={subjectId} decisionId={decisionId} />
        <Disclosure title="Historical Coverage & Exclusions" variant="compact">
          <DescriptionList columns={2} items={Object.entries(coverage).map(([label, value]) => ({ label, value: text(value) }))} />
          {Array.isArray(data.warnings) && data.warnings.length > 0 && <ul>{data.warnings.map((warning, index) => <li key={index}>{text(warning)}</li>)}</ul>}
          {rows(data.excluded_references).map((item, index) => <p key={index}>{text(item.reference_id)} · {text(item.reason)}</p>)}
        </Disclosure>
        {item && <p>Use the reminder’s separate review action to decide whether to supersede this Decision.</p>}
      </>}
    </>}
  </section>;
}

export function ReviewDecisionSource({ item }: { item: Dict }) {
  if (item.source_type !== "DECISION_REVIEW_DUE") return null;
  const binding = reviewDecisionBinding(item);
  return binding ? <ExactDecisionSource key={JSON.stringify(binding)} binding={binding} item={binding} /> : <ErrorNote>The reminder’s exact Decision source is incomplete. Refresh the review queue before reading it.</ErrorNote>;
}

export function FollowUpDecisionSource({ subjectId, decisionId, firstSeenAt }: DecisionSourceIdentity) {
  return <ExactDecisionSource key={JSON.stringify([subjectId, decisionId, firstSeenAt])} binding={{ subjectId, decisionId, firstSeenAt }} />;
}
