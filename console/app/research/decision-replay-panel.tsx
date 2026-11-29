"use client";

import { useEffect, useRef, useState } from "react";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { HistoricalTradePlan } from "../components/historical-trade-plan";
import { ReplayThesisDefinitions } from "../components/replay-thesis-definitions";
import { Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FilterBar, FormField, Select, TextLink, formatDate } from "../components/ui";
import { useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import type { SharedEvidenceLinksRead } from "./evidence-impact-panel";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { ReplayQuestionSource, ReplaySource, replaySourceIdentity } from "./replay-source";

type Dict = Record<string, unknown>;
const rows = (value: unknown): Dict[] => Array.isArray(value) ? value.map(asObject) : [];

function HistoricalImpactLocation({ impact, subjectId, cutoff }: { impact: Dict; subjectId: string; cutoff: unknown }) {
  if (impact.source_available !== true) return <p>Original source unavailable. The reviewed link is retained.</p>;
  const source = asObject(impact.source);
  const at = historicalTime(impact.source_reviewed_as_of);
  const confirmed = historicalTime(impact.confirmed_at);
  const visibleBy = historicalTime(cutoff);
  if (impact.subject_id !== subjectId || typeof source.kind !== "string" || typeof source.source_id !== "string" || !source.source_id
    || confirmed === null || visibleBy === null || confirmed > visibleBy
    || (impact.source_reviewed_as_of != null && (at === null || at > confirmed))) {
    return <ErrorNote>The saved location could not be verified at the Decision cutoff.</ErrorNote>;
  }
  return <SavedEvidenceLocation subjectId={subjectId} source={{
    kind: source.kind, source_id: source.source_id,
    monitor_id: typeof source.monitor_id === "string" ? source.monitor_id : null,
    rule_code: typeof source.rule_code === "string" ? source.rule_code : null,
  }} locator={impact.source_locator} asOf={impact.source_reviewed_as_of} />;
}

export function DecisionReplayPanel({ subjectId, linksRead, linkedDecisionId = "" }: {
  subjectId: string; linksRead: SharedEvidenceLinksRead; linkedDecisionId?: string;
}) {
  const [selected, setSelected] = useState(linkedDecisionId);
  const [requested, setRequested] = useState(linkedDecisionId);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (linkedDecisionId) {
      anchor.current?.focus({ preventScroll: true });
      anchor.current?.scrollIntoView({ block: "start" });
    }
  }, [linkedDecisionId]);
  const choices = rows(asObject(asObject(linksRead.data).data).decisions);
  const request = useApi<{ data: Dict }>(`/api/research/${encodeURIComponent(subjectId)}/decisions/${encodeURIComponent(requested)}/replay`, { enabled: Boolean(requested) });
  const result = request.data?.data;
  const choice = choices.find(decision => decision.decision_id === requested);
  const cutoff = historicalTime(result?.cutoff), recorded = historicalTime(result?.recorded_at);
  const replay = result?.subject_id === subjectId && result?.decision_id === requested && requested === selected
    && cutoff !== null && recorded !== null && cutoff <= recorded
    && (!choice || historicalTime(choice.decided_at) === cutoff) ? result : null;
  const coverage = asObject(replay?.coverage);
  const incomplete = Object.values(coverage).some((status) => status !== "COMPLETE" && status !== "NOT_APPLICABLE");
  return <div tabIndex={linkedDecisionId ? -1 : undefined} ref={anchor}><Card id="research-decision-replay" className="research-context-card" kicker="HISTORICAL CONTEXT" title="Decision Replay" description="Inspect records that were available by the Decision time. Later evidence and answers stay outside this view.">
    <FilterBar aria-label="Decision Replay Controls">
      <FormField label="Reviewed Decision" required><Select required value={selected} disabled={linksRead.loading} onChange={(event) => { setSelected(event.target.value); setRequested(""); }}>
        <option value="">Choose a Decision</option>
        {linkedDecisionId && !choices.some(decision => decision.decision_id === linkedDecisionId) && <option value={linkedDecisionId}>{linkedDecisionId}</option>}
        {choices.map((decision) => <option key={text(decision.decision_id)} value={text(decision.decision_id)}>{text(decision.title)} · {formatDate(decision.decided_at)}</option>)}
      </Select></FormField>
      <Button disabled={!selected || request.loading && Boolean(requested)} onClick={() => { if (selected === requested) request.refresh(); else setRequested(selected); }}>{request.loading && requested ? "Loading Replay…" : "Load Replay"}</Button>
    </FilterBar>
    {linksRead.error && <ErrorNote>Decision choices could not be refreshed. {linksRead.error}</ErrorNote>}
    {asObject(asObject(asObject(linksRead.data).data).coverage).decisions === "PARTIAL" && <p role="status">Only the available Decision choices are listed.</p>}
    {!linkedDecisionId && !linksRead.loading && !linksRead.error && choices.length === 0 && <Empty>No reviewed Decisions are available for this Research Subject.</Empty>}
    {requested && request.error && <ErrorNote>{request.error}</ErrorNote>}
    {requested && result && !replay && !request.loading && <ErrorNote>The replay response did not match the selected Decision, Research Subject, or cutoff.</ErrorNote>}
    {requested && request.loading && <p role="status">Reading the selected historical scope…</p>}
    {replay && <>
      {request.error && <p role="status">Showing the previous replay result; its refresh failed.</p>}
      <DescriptionList columns={3} items={[{ label: "Decision", value: text(replay.title) }, { label: "Decision Cutoff", value: text(replay.cutoff) }, { label: "Recorded Later At", value: text(replay.recorded_at) }]} />
      <p>The cutoff uses the Decision event time, including for backdated records. The saved Decision rationale is shown as record context.</p>
      <Disclosure title="Decision Record"><p>{text(replay.rationale)}</p><small>{text(replay.decision_id)}</small></Disclosure>
      <HistoricalTradePlan replay={replay} subjectId={subjectId} decisionId={requested} />
      {incomplete && <p role="status">Historical coverage is incomplete. Missing history does not mean there was no evidence or no unresolved question.</p>}
      <section aria-label="Historical Assumptions"><h3>Thesis Revisions & Assumptions</h3>
        {rows(replay.revisions).map((revision) => <article key={text(revision.revision_id)} className="research-selection-item"><div>
          <strong>{text(revision.statement)}</strong><small>Revision {text(revision.revision_id)} · Confirmed {text(revision.confirmed_at)}</small>
          <ReplayThesisDefinitions revision={revision} cutoff={replay.cutoff} />
        </div></article>)}
        {rows(replay.revisions).length === 0 && <Empty>No pinned Thesis revisions are available at this cutoff. Check coverage below.</Empty>}
      </section>
      <section aria-label="Historical Sources"><h3>Sources Available Then</h3>
        {rows(replay.sources).map((source) => <ReplaySource key={replaySourceIdentity(source.source)}
          row={source} subjectId={subjectId} cutoff={replay.cutoff} />)}
        {rows(replay.sources).length === 0 && <Empty>No source records are available in this historical slice. Check coverage below.</Empty>}
      </section>
      <section aria-label="Historical Evidence Links"><h3>Reviewed Links Available Then</h3>
        {rows(replay.impacts).map((impact) => <article key={text(impact.impact_id)} className="research-selection-item"><div><p><Badge value={text(impact.stance).toUpperCase()} /> {text(impact.rationale)}</p><small>{replaySourceIdentity(impact.source)} · Assumption {text(impact.assumption_id)} · v{text(impact.version)}</small><HistoricalImpactLocation impact={impact} subjectId={subjectId} cutoff={replay.cutoff} /></div></article>)}
        {rows(replay.impacts).length === 0 && <p>No available links in this slice.</p>}
      </section>
      <section aria-label="Questions Existing Then"><h3>Questions Existing Then</h3>
        {rows(replay.questions).map((question) => {
          const details = asObject(question.details_at_cutoff);
          return <article key={text(question.question_id)} className="research-selection-item"><div>
          <p>{text(question.text)}</p><small>Asked {text(question.asked_at)} · {text(question.question_id)}</small>
          {question.history_availability === "COMPLETE" && typeof question.status_at_cutoff === "string"
            ? <p><Badge value={question.status_at_cutoff.toUpperCase()} /> · v{text(question.version_at_cutoff)} at Decision cutoff</p>
            : <p>Historical state unavailable</p>}
          {question.history_availability === "COMPLETE" && question.details_at_cutoff != null && <DescriptionList items={[
            { label: "Deadline at Decision", value: text(details.due_at, "No deadline") },
            ...(Array.isArray(details.evidence_requirements) && details.evidence_requirements.length > 0
              ? [{ label: "Evidence Requirements", value: <ul>{details.evidence_requirements.map(value => <li key={text(value)}>{text(value)}</li>)}</ul> }] : []),
            ...(typeof details.progress_note === "string" ? [{ label: "Progress", value: details.progress_note }] : []),
            ...(typeof details.answer_summary === "string" && typeof details.answered_at === "string"
              ? [{ label: "Confirmed Answer", value: details.answer_summary }, { label: "Answered At", value: details.answered_at }] : []),
            ...(typeof details.closed_reason === "string" ? [{ label: "Closure Reason", value: details.closed_reason }] : []),
          ]} />}
          {rows(question.confirmed_changes).map(change => {
            const reviewedAt = change.reviewed_at;
            const reviewed = historicalTime(reviewedAt);
            const cutoff = historicalTime(replay.cutoff);
            if (typeof reviewedAt !== "string" || reviewed === null || cutoff === null || reviewed > cutoff) return null;
            const title = { create: "Question created", update_research: "Research plan updated", answer: "Answer confirmed", close: "Question closed", mark_stale: "Question marked stale", link_decision: "Decision linked" }[String(change.action)];
            if (!title) return null;
            return <Disclosure key={text(change.candidate_id)} title={`${title} · ${formatDate(change.reviewed_at)}`} variant="compact">
              <small>{text(change.reviewed_at)} · {text(change.candidate_id)}</small>
              {typeof change.progress_note === "string" && <p>{change.progress_note}</p>}
              {typeof change.answer_summary === "string" && <p>{change.answer_summary}</p>}
              {typeof change.closed_reason === "string" && <p>{change.closed_reason}</p>}
              {typeof change.due_at === "string" && <p>Deadline {change.due_at}</p>}
              {Array.isArray(change.evidence_requirements) && change.evidence_requirements.length > 0 && <ul>{change.evidence_requirements.map(value => <li key={text(value)}>{text(value)}</li>)}</ul>}
              {rows(change.source_refs).map(ref => <ReplayQuestionSource key={replaySourceIdentity(ref)}
                reference={ref} subjectId={subjectId} reviewedAt={reviewedAt} />)}
              {Array.isArray(change.decision_ids) && change.decision_ids.map(id => typeof id === "string" && id && <p key={id}>
                <TextLink href={`/research?${new URLSearchParams({ subject_id: subjectId, section: "evidence", decision_id: id })}`}
                  target="_blank" rel="noopener noreferrer">Open Linked Decision</TextLink> · {id}
              </p>)}
              {Array.isArray(change.unavailable_decision_ids) && change.unavailable_decision_ids.map(id =>
                <p key={text(id)}>Linked Decision unavailable · {text(id)}</p>)}
            </Disclosure>;
          })}
        </div></article>;
        })}
      </section>
      <Disclosure title="Replay Coverage & Exclusions">
        <DescriptionList items={Object.entries(coverage).map(([label, value]) => ({ label, value: text(value) }))} />
        <DescriptionList items={rows(replay.excluded_references).map((item) => ({label: text(item.reference_id), value: text(item.reason)}))} />
        {Array.isArray(replay.warnings) && replay.warnings.length > 0 && <p>{replay.warnings.map((warning) => text(warning)).join(" · ")}</p>}
      </Disclosure>
      {cutoff !== null && recorded !== null && <InvestmentProcessEntry key={requested}
        expectedDecision={{ decidedAt: cutoff, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subjectId, decision_id: requested }} />}
    </>}
  </Card></div>;
}
