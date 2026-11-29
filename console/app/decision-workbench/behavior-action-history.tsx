"use client";

import { useEffect, useState } from "react";
import { Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, Paginator, formatDate } from "../components/ui";
import { getJson, useApi } from "../lib/api";
import { textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import {
  decisionSubject, exactPreviousObservation, exactRetroReview, matchesReviewItem,
  historyIds, historyRecord, historyRows, matchesHistoricalDecision, matchesPreviousObservation, matchesRetroReview,
  type HistoryRecord as Dict,
} from "../lib/behavior-action-history";

type HistoryProps = {
  runs: Dict[];
  readFailed: boolean;
  retry: () => void;
  retroRuns: Dict[];
  subjects: Dict[];
  partialFailures: string[];
};
const PAGE_SIZE = 8;
const STATUS_DETAIL: Record<string, string> = {
  NEW: "First recorded observation of this action identity.",
  PERSISTENT: "This action identity is still present in a later complete source read.",
  RESOLVED: "This action identity was absent from a complete source read. This does not prove improvement.",
  RECURRED: "This action identity appeared again after a resolved observation.",
};
const joined = (value: unknown, key: string) => historyIds(value, key).join(", ") || "Not specified";

function Cohort({ value }: { value: Dict }) {
  return <DescriptionList columns={2} items={[
    { label: "Period", value: `${text(value.period_kind)} · ${text(value.period_start)} → ${text(value.period_end)}` },
    { label: "Research Subjects", value: joined(value, "subject_ids") },
    { label: "Instruments", value: joined(value, "instrument_ids") },
    { label: "Strategy / Version", value: `${text(value.strategy_code, "Not specified")} / ${text(value.strategy_version, "Not specified")}` },
    { label: "Horizon / Currency", value: `${text(value.horizon, "Not specified")} / ${text(value.currency, "Not specified")}` },
    { label: "Cycles", value: joined(value, "cycle_ids") },
    { label: "Decisions", value: joined(value, "decision_ids") },
    { label: "Retro Runs", value: joined(value, "retro_run_ids") },
    { label: "Retro Reviews", value: joined(value, "retro_review_ids") },
    { label: "Review Item Source Keys", value: joined(value, "review_item_source_keys") },
  ]} />;
}

function DecisionSource({ subjectId, decisionId, observedAt }: { subjectId: string; decisionId: string; observedAt: unknown }) {
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Dict | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    setBusy(true); setData(null); setFailed(false);
    getJson(`/api/research/${encodeURIComponent(subjectId)}/decisions/${encodeURIComponent(decisionId)}/replay`, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        const next = historyRecord(historyRecord(value).data);
        if (!matchesHistoricalDecision(next, subjectId, decisionId, observedAt)) { setFailed(true); return; }
        setData(next);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [attempt, subjectId, decisionId, observedAt]);
  return <section aria-label={`Decision source ${decisionId}`}>
    <p>Decision {decisionId} · Research Subject {subjectId}</p>
    <Button disabled={busy} onClick={() => setAttempt(value => value + 1)}>{busy ? "Reading Decision…" : attempt ? "Reload Exact Decision" : "Read Exact Decision"}</Button>
    {failed ? <ErrorNote>Exact Decision source unavailable. Retry this read; no newer Decision is substituted.</ErrorNote> : data ? <>
      <h5>{text(data.title)}</h5><p>{text(data.rationale)}</p>
      <p>Decision cutoff: {text(data.cutoff)} · recorded: {text(data.recorded_at)}</p>
      <p>Historical coverage: {Object.entries(historyRecord(data.coverage)).map(([key, value]) => `${key}: ${text(value)}`).join("; ") || "Unavailable"}</p>
      {historyIds(data, "warnings").length > 0 && <p>Coverage warnings: {joined(data, "warnings")}</p>}
    </> : null}
  </section>;
}

function PreviousObservation({ item, saved }: {
  item: Dict; saved: ReturnType<typeof exactPreviousObservation>;
}) {
  const [open, setOpen] = useState(false);
  const read = useApi<{ data: { observation: Dict; cohort: Dict } }>(
    `/api/behavior-reviews/observations/${encodeURIComponent(text(item.observation_id))}/previous`,
    { enabled: open && !saved },
  );
  const fetched = read.data?.data;
  const exact = fetched && matchesPreviousObservation(historyRecord(fetched.observation), item);
  const observation = saved?.observation ?? (exact ? fetched.observation : null);
  const cohort = saved ? historyRecord(saved.run.cohort) : historyRecord(fetched?.cohort);
  return <Disclosure title="Read Previous Observation" variant="compact" onToggle={setOpen}>
    {open && (observation ? <>
      <Badge value={text(observation.status)} /><p>{text(observation.action_text)}</p>
      <p>Observed at {text(observation.observed_at)} · {text(observation.observation_id)}</p>
      <Cohort value={cohort} />
    </> : read.loading ? <p role="status">Reading previous observation…</p> : <>
      <ErrorNote>Previous observation is unavailable. Its saved reference is retained.</ErrorNote>
      <Button onClick={read.refresh}>Retry Previous Observation</Button>
    </>)}
  </Disclosure>;
}

function RetroReviewSource({ id, cutoff, saved }: { id: string; cutoff: string; saved: Dict | null }) {
  const [open, setOpen] = useState(false);
  const path = `/api/retro/review-by-id/${encodeURIComponent(id)}?${new URLSearchParams({ cutoff })}`;
  const read = useApi<{ data: Dict }>(path, { enabled: open && !saved });
  const fetched = read.dataRoute === path ? historyRecord(read.data?.data) : {};
  const review = saved ?? (matchesRetroReview(fetched, id, cutoff) ? fetched : null);
  const summary = review && <>
    <p>Run {text(review.run_id)} · saved v{text(review.version)} · {text(review.created_at)} · {text(review.reviewed_by)}</p>
    <Badge value={text(review.status)} /><p>{text(review.note_markdown, "No review note")}</p>
    <ul>{historyIds(review, "action_items").map((action, index) => <li key={index}>{action}</li>)}</ul>
  </>;
  return <section><h5>Retro Review · {id}</h5>{saved ? summary :
    <Disclosure title="Read Exact Retro Review" variant="compact" onToggle={setOpen}>
      {open && (summary ?? (read.loading ? <p role="status">Reading Retro review…</p> : <>
        <ErrorNote>Exact Retro review unavailable at the observation time.</ErrorNote>
        <Button onClick={read.refresh}>Retry Retro Review</Button>
      </>))}
    </Disclosure>}
  </section>;
}

function ReviewItemSource({ observation, cutoff, sourceKey, index }: {
  observation: string; cutoff: unknown; sourceKey: string; index: number;
}) {
  const [open, setOpen] = useState(false);
  const path = `/api/behavior-reviews/observations/${encodeURIComponent(observation)}/review-item?source_index=${index}`;
  const read = useApi<{ data: Dict }>(path, { enabled: open });
  const data = !read.loading && !read.error && read.dataRoute === path ? read.data?.data : null;
  const at = historicalTime(cutoff);
  const source = historyRecord(data?.item);
  const exact = data?.observation_id === observation && data.source_index === index && at !== null
    && historicalTime(data.observed_at) === at && matchesReviewItem(source, sourceKey, cutoff);
  const observedStatus = data?.observed_status;
  const summary = exact ? <>
    <p>Status at observation · {typeof observedStatus === "string" ? <Badge value={observedStatus} /> : "Unknown"}</p>
    <p>Current saved queue state</p>
    <strong>{text(source.title)}</strong><p>{text(source.detail)}</p><Badge value={text(source.status)} />
    <p>{text(source.review_item_id)} · v{text(source.version)} · source {text(source.source_ref)} · last seen {text(source.last_seen_at)}</p>
  </> : null;
  return <section><h5>Review Item Source · {sourceKey}</h5>
    <Disclosure title="Read Saved Review Item" variant="compact" onToggle={setOpen}>
      {open && (summary ?? (read.loading ? <p role="status">Reading the saved Review Item…</p> : <>
        <ErrorNote>The saved Review Item source is unavailable.</ErrorNote>
        <Button onClick={read.refresh}>Retry Review Item</Button>
      </>))}
    </Disclosure>
  </section>;
}

function ActionSources({ item, context }: { item: Dict; context: HistoryProps }) {
  const [opened, setOpened] = useState(false);
  const previous = exactPreviousObservation(context.runs, item);
  const retroIds = historyIds(item, "retro_review_ids"), decisionIds = historyIds(item, "decision_ids"), sourceKeys = historyIds(item, "review_item_source_keys");
  return <>
    <Button onClick={() => setOpened(value => !value)}>{opened ? "Close Action Sources" : "Inspect Action Sources"}</Button>
    {opened && <section aria-label={`Sources for ${text(item.observation_id)}`}>
      <DescriptionList columns={2} items={[
        { label: "Observation", value: text(item.observation_id) },
        { label: "Stable Action Identity", value: text(item.stable_key) },
        { label: "Action Code", value: text(item.action_code, "Not specified") },
        { label: "Observed At", value: text(item.observed_at) },
        { label: "Period Key", value: text(item.period_key) },
        { label: "Cohort Key", value: text(item.cohort_key) },
        { label: "Previous Observation", value: text(item.previous_observation_id, "None recorded") },
        { label: "Cycles", value: joined(item, "cycle_ids") },
      ]} />
      {item.previous_observation_id ? <PreviousObservation key={text(item.observation_id)} item={item} saved={previous} /> : null}
      {retroIds.map(id => {
        const review = context.partialFailures.includes("retro") ? null : exactRetroReview(context.retroRuns, id, item.observed_at);
        return <RetroReviewSource key={id} id={id} cutoff={text(item.observed_at, "")} saved={review} />;
      })}
      {sourceKeys.map((key, index) => <ReviewItemSource key={key} observation={text(item.observation_id, "")}
        cutoff={item.observed_at} sourceKey={key} index={index} />)}
      {decisionIds.map(id => {
        const subject = context.partialFailures.some(key => ["research_subjects", "research_state"].includes(key)) ? null : decisionSubject(context.subjects, id);
        return subject ? <DecisionSource key={`${subject}:${id}`} subjectId={subject} decisionId={id} observedAt={item.observed_at} /> : <p key={id}>Decision {id}: exact Research Subject mapping unavailable; no source read was attempted.</p>;
      })}
      {retroIds.length === 0 && sourceKeys.length === 0 && decisionIds.length === 0 ? <p>No Retro review, Review Item source, or Decision reference was recorded for this action.</p> : null}
    </section>}
  </>;
}

export function BehaviorActionHistory(props: HistoryProps) {
  const [offset, setOffset] = useState(0);
  const safeOffset = Math.min(offset, Math.max(0, Math.ceil(props.runs.length / PAGE_SIZE) - 1) * PAGE_SIZE);
  return <section aria-label="Behavior Action History">
    <h3>Behavior Action History</h3>
    <p>Recent saved history across its original scopes: {props.runs.length} returned runs, up to 50. This is not a complete lifetime history or a recurrence rate for the current filters.</p>
    <p>Observation count counts recorded appearances of an action identity, not mistakes or independent trade cycles. Identity uses an action code when present, otherwise case and whitespace normalization; it does not group semantically similar actions.</p>
    {props.readFailed ? <><ErrorNote>Behavior history read failed. This does not mean no reviews exist.</ErrorNote><Button onClick={props.retry}>Retry Behavior History Read</Button></> : props.runs.length === 0 ? <Empty>No period Behavior Review has been recorded in the returned history.</Empty> : <>
      <div className="journal-review-list">{props.runs.slice(safeOffset, safeOffset + PAGE_SIZE).map(run => {
        const cohort = historyRecord(run.cohort), actions = historyRows(run, "action_observations");
        const complete = run.source_read_complete === true && run.status === "COMPLETE";
        return <article className="journal-review-run" key={text(run.run_id)} aria-label={`Behavior run ${text(run.run_id)}`}>
          <header><div><strong>{text(cohort.period_kind)} · {text(cohort.period_start).slice(0, 10)} → {text(cohort.period_end).slice(0, 10)}</strong><small>Recorded {formatDate(run.generated_at)} · {text(run.run_id)}</small></div><Badge value={text(run.status)} /></header>
          <Disclosure title="Inspect Saved Cohort" variant="compact"><Cohort value={cohort} /><p>Algorithm: {text(run.algorithm_version)}</p></Disclosure>
          {!complete && <ErrorNote>Source read incomplete. This run cannot establish that an action disappeared or improved. {text(run.source_error_code, "")}</ErrorNote>}
          {historyIds(run, "warning_codes").length > 0 && <p>Warnings: {joined(run, "warning_codes")}</p>}
          {actions.length === 0 ? <p>{complete ? "No action observations were recorded in this run." : "No action lifecycle conclusion is available for this incomplete run."}</p> : actions.map(item => <section key={text(item.observation_id)} aria-label={`Action observation ${text(item.observation_id)}`}>
            <h4>{text(item.action_text)}</h4><Badge value={text(item.status)} />
            <p>{complete ? STATUS_DETAIL[text(item.status)] ?? "Unrecognized saved lifecycle status." : "Saved observation retained; this run's source read is incomplete."}</p>
            <p>Observation count: {typeof item.occurrence_count === "number" && Number.isSafeInteger(item.occurrence_count) && item.occurrence_count >= 0 ? item.occurrence_count : "Unavailable"} · observed {formatDate(item.observed_at)}</p>
            {item.resolved_at ? <p>Resolved at {text(item.resolved_at)} · {text(item.resolution_note, "No resolution note")}</p> : null}
            <ActionSources key={`${text(run.run_id)}:${text(item.observation_id)}`} item={item} context={props} />
          </section>)}
        </article>;
      })}</div>
      {props.runs.length > PAGE_SIZE && <Paginator step={PAGE_SIZE} offset={safeOffset} hasMore={safeOffset + PAGE_SIZE < props.runs.length} onOffsetChange={setOffset} summary={<small>{safeOffset + 1}–{Math.min(safeOffset + PAGE_SIZE, props.runs.length)} of {props.runs.length} returned runs</small>} />}
    </>}
  </section>;
}
