"use client";

import { useEffect, useRef, useState } from "react";
import { authenticatedFetch, listOf, postApi, useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { matchesExecutionDecision } from "../lib/execution-review";
import { withinCutoff, type ReplayWindow } from "../lib/decision-archive";
import { historicalTime, historicalTradePlan } from "../lib/historical-trade-plan";
import { matchesExpectedDecision, matchesProcess, processActivityRows, processAnchorKey, type ExpectedDecision, type ProcessActivity, type ProcessAnchor, type ProcessDecision, type ProcessDetail } from "../lib/investment-process";
import { useAccountLabel } from "./account-aliases";
import { HistoricalTradePlan } from "./historical-trade-plan";
import { ReplayThesisDefinitions } from "./replay-thesis-definitions";
import { DecisionChartArchive } from "./decision-chart-archive";
import { ProcessMaterials } from "./process-materials";
import { conclusionScopeQuery, matchesConclusionScope, SavedNoteEntry } from "./note-conversation";
import { DecisionFollowup } from "./decision-followup";
import { DecisionPlaybook } from "./decision-playbook";
import { PlanExecutionComparison } from "./plan-execution-comparison";
import { ReadLinkedPlan } from "./read-linked-plan";
import { FillCycleReview } from "./fill-cycle-review";
import { OriginalNotePassage, useOriginalNote } from "./original-note-reader";
import { CitedReviewActions, OriginalPeriodReview } from "./original-period-review";
import { ReplaySource, replaySourceIdentity } from "../research/replay-source";
import { ActionGroup, Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Paginator, QuickLink, Select, formatDate, formatDecimal } from "./ui";
import styles from "../styles/investment-process.module.css";

type Row = Record<string, unknown>;
type DecisionAnchor = Extract<ProcessAnchor, { kind: "decision" }>;
const previewQuoteGaps: Record<string, string> = {
  EXACT_ORDER_RECEIPT_UNAVAILABLE: "An exact local order receipt is unavailable.",
  ORDER_SCOPE_MISMATCH: "The order and fill details do not agree.",
  PREVIEW_QUOTE_BASIS_UNAVAILABLE: "The original order-side quote and its timestamp basis could not be verified.",
  PREVIEW_QUOTE_TIME_UNVERIFIED: "A verified preview quote within 60 seconds before the fill is required.",
  FILL_OR_QUOTE_PRICE_UNAVAILABLE: "The fill or preview price is unavailable.",
  PREVIEW_QUOTE_READ_UNAVAILABLE: "The saved preview quote could not be read.",
};
const previewReferenceTypes: Record<string, string> = { bid: "Bid", ask: "Ask", last: "Last trade" };
const previewReferenceTimes: Record<string, string> = {
  provider_quote_time: "Broker quote time", provider_trade_time: "Broker trade time",
  local_retrieval_time: "Local retrieval time",
};

function DecisionLinks({ decision, onNavigate }: { decision: ProcessDecision; onNavigate: (anchor: DecisionAnchor) => void }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<{ offset: number; asOf: string } | null>(null);
  const { subject_id, decision_id } = decision;
  const anchor: DecisionAnchor = { kind: "decision", subject_id, decision_id };
  const route = `/api/investment-process/decisions/${encodeURIComponent(subject_id)}/${encodeURIComponent(decision_id)}/links`
    + (page ? "?" + new URLSearchParams({ offset: String(page.offset), as_of: page.asOf }) : "");
  const read = useApi<{ data: { anchor: DecisionAnchor; predecessor: ProcessDecision | null; follow_ups: ProcessDecision[];
    coverage: string; as_of?: string; offset?: number; has_more?: boolean } }>(route, { enabled: open });
  const data = read.data?.data;
  const cutoff = historicalTime(data?.as_of);
  const ready = data && read.dataRoute === route && processAnchorKey(data.anchor) === processAnchorKey(anchor)
    && Array.isArray(data.follow_ups) && (data.offset ?? 0) === (page?.offset ?? 0)
    && (!page || cutoff !== null && cutoff === historicalTime(page.asOf));
  const links = ready ? [
    ...(data.predecessor ? [{ label: "Earlier Decision", row: data.predecessor }] : []),
    ...data.follow_ups.map(row => ({ label: "Follow-Up Decision", row })),
  ].filter(({ row }) => row?.subject_id === subject_id && row.decision_id !== decision_id
    && processAnchorKey({ ...anchor, decision_id: row.decision_id })) : [];
  return <Disclosure title="Linked Decisions" variant="compact" onToggle={setOpen}>
    {open && (read.loading ? <p role="status">Reading saved Decision links…</p>
      : read.error || !ready ? <><ErrorNote>Decision links are unavailable.</ErrorNote><Button onClick={read.refresh}>Retry Decision Links</Button></>
      : <>
        {data.coverage === "PARTIAL" && <p>Only part of the saved links could be verified in this read.</p>}
        {links.length === 0 && <Empty>No earlier or follow-up Decision is available in this read.</Empty>}
        {links.map(({ label, row }) => <article key={row.decision_id} className={styles.activity}>
          <p>{label} · {formatDate(row.decided_at)} · {row.decision_type}</p>
          <Button wrap onClick={() => onNavigate({ ...anchor, decision_id: row.decision_id })}>View {row.title}</Button>
        </article>)}
        {typeof data.as_of === "string" && cutoff !== null && (page?.offset || data.has_more) ? <Paginator
          offset={page?.offset ?? 0} step={20} hasMore={data.has_more === true}
          onOffsetChange={offset => setPage({ offset, asOf: data.as_of! })} /> : null}
      </>)}
  </Disclosure>;
}

function SavedConclusions({ revision, cutoff }: { revision: string; cutoff: ProcessDecision | null }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const read = useApi<{ data: Row }>(
    `/api/note-desk/${encodeURIComponent(revision)}?${conclusionScopeQuery(cutoff)}&include_portfolio=false`,
    { enabled: open },
  );
  const note = read.data?.data;
  const ready = note?.note_revision_id === revision && matchesConclusionScope(note, cutoff) && Array.isArray(note.discussion_history)
    && ["COMPLETE", "PARTIAL"].includes(String(note.discussion_coverage));
  const conclusions = listOf<Row>(note, "discussion_history").filter(row =>
    row.entry_kind === "PERSONAL_CONCLUSION" && row.note_revision_id === revision && typeof row.journal_id === "string"
    && (!cutoff || withinCutoff(row.created_at, cutoff.decided_at))
  );
  return <Disclosure title="Saved Conclusions & Position Assumptions" variant="compact" onToggle={expanded => {
    setOpen(expanded);
    if (!expanded) setSelected(null);
  }}>
    {open && (read.loading ? <p role="status">Reading saved conclusion titles…</p>
      : read.error || !ready ? <><ErrorNote>Conclusion history is unavailable.</ErrorNote><Button onClick={read.refresh}>Retry Conclusion History</Button></>
      : <>
        <p>Personal records for this note version. An attached position scenario records the assumptions you saved.</p>
        {cutoff && <p>Records saved by {formatDate(cutoff.decided_at)}.</p>}
        {note.discussion_coverage === "PARTIAL" && <p>Only part of the note’s saved history is available here.</p>}
        {!conclusions.length && <Empty>No conclusion for this revision in the available history.</Empty>}
        {conclusions.map(row => <article key={String(row.journal_id)}>
          <strong>{text(row.title)}</strong> · {formatDate(row.created_at)}
          <Button wrap aria-expanded={selected === row.journal_id} onClick={() => setSelected(selected === row.journal_id ? null : String(row.journal_id))}>
            {selected === row.journal_id ? "Close Saved Conclusion" : "Read Saved Conclusion"}
          </Button>
          {selected === row.journal_id && <SavedNoteEntry revision={revision} journal={row} label="Conclusion" conclusionScope={cutoff} />}
        </article>)}
      </>)}
  </Disclosure>;
}

function OriginalNote({ revision, coverage, cutoff }: { revision: string; coverage: unknown; cutoff: ProcessDecision | null }) {
  const reader = useOriginalNote(revision, cutoff ? note => matchesConclusionScope(note, cutoff) : undefined, cutoff?.decision_id);
  return <section aria-label={coverage === "FULL" ? "Original Private Note" : "Cached Original Note"}>
    <OriginalNotePassage reader={reader} coverage={coverage} />
    <Button wrap onClick={reader.reload}>Reload Original Note</Button>
  </section>;
}

function OriginalDecision({ decision, activities, complete, window, reviews, readAt }: { decision: ProcessDecision; activities: ProcessActivity[]; complete: boolean; window: ReplayWindow; reviews: Row[]; readAt: string }) {
  const read = useApi<{ data: Row }>(`/api/research/${encodeURIComponent(decision.subject_id)}/decisions/${encodeURIComponent(decision.decision_id)}/replay`);
  const replay = read.data?.data;
  const decidedAt = historicalTime(decision.decided_at), recordedAt = historicalTime(decision.recorded_at);
  const visibleRecord = window === "followup" || withinCutoff(decision.recorded_at, decision.decided_at);
  const ready = !read.loading && !read.error && replay && matchesExecutionDecision(replay, decision.subject_id, decision.decision_id)
    && decidedAt !== null && recordedAt !== null && historicalTime(replay.cutoff) === decidedAt && historicalTime(replay.recorded_at) === recordedAt;
  const planConflict = replay?.trade_plan_id !== undefined
    && (replay.trade_plan_id !== decision.trade_plan_id || replay.trade_plan_version !== decision.trade_plan_version);
  const original = ready && !planConflict ? historicalTradePlan(replay, { subjectId: decision.subject_id, decisionId: decision.decision_id }) : null;
  const planDetail = planConflict ? <ErrorNote>The retrieved Plan reference differs from the version saved with this Decision.</ErrorNote>
    : <HistoricalTradePlan replay={replay} subjectId={decision.subject_id} decisionId={decision.decision_id} />;
  return <section aria-label="Original Decision and Plan" data-reading-section="decision" className={styles.section}>
    <h3>Original Decision &amp; Plan</h3>
    <DescriptionList columns={2} items={[
      { label: "Decision Time", value: decision.decided_at },
      { label: "Recorded At", value: decision.recorded_at },
      { label: "Research Subject", value: decision.subject_id },
      { label: "Saved Action", value: visibleRecord ? decision.decision_type : "Recorded later" },
      ...(visibleRecord ? [{
        label: "Original Review Due",
        value: historicalTime(decision.review_due_at) !== null ? formatDate(decision.review_due_at) : "Not recorded",
      }] : []),
    ]} />
    {read.loading && <p role="status">Reading the original judgment and exact Plan version…</p>}
    {!read.loading && !ready && <><ErrorNote>The original Decision could not be verified. Saved activities remain available.</ErrorNote><Button onClick={read.refresh}>Retry Original Decision</Button></>}
    {ready && <>
      {visibleRecord ? <p className={styles.prose}>{text(replay.rationale)}</p>
        : <p>The Decision was entered after this cutoff. Its later references identify the earlier records below.</p>}
      {visibleRecord && <>
        {decision.decision_type.toLowerCase() === "no_action" && <p role="note">
          本次明确选择不行动 · {decision.review_due_at ? "复查时间 " + formatDate(decision.review_due_at) : "未指定复查时间"}。对照原理由与后续证据，缺少记录时保持未判定。
        </p>}
        <DecisionPlaybook decision={decision} />
        <CitedReviewActions rationale={replay.rationale} cutoff={decision.recorded_at} />
      </>}
      <Disclosure title="Original Thesis & Sources" variant="compact">
        {listOf<Row>(replay, "revisions").map(row => <article key={text(row.revision_id)}><p className={styles.prose}>{text(row.statement)}</p><small>{text(row.revision_id)} · Confirmed {formatDate(row.confirmed_at)} by {text(row.confirmed_by)}</small>
          <ReplayThesisDefinitions revision={row} cutoff={replay.cutoff} /></article>)}
        {listOf<Row>(replay, "sources").map(row => <ReplaySource key={replaySourceIdentity(row.source)}
          row={row} subjectId={decision.subject_id} cutoff={replay.cutoff} />)}
        {listOf<Row>(replay, "impacts").map(row => <p key={text(row.impact_id)}>{text(row.stance)} · {text(row.rationale)} · {text(row.assumption_id)} · {text(row.confirmed_by)} · {formatDate(row.confirmed_at)}</p>)}
        <DescriptionList items={Object.entries(asObject(replay.coverage)).map(([label, value]) => ({ label, value: text(value) }))} />
        <p>Missing historical sources remain unavailable. Later information does not reconstruct what was known then.</p>
      </Disclosure>
      {!planConflict && asObject(replay.coverage).trade_plan === "COMPLETE" ? <Disclosure title="Historical Trade Plan" meta={`v${decision.trade_plan_version}`} variant="compact">{planDetail}</Disclosure> : planDetail}
      {window === "followup" && <DecisionFollowup decision={decision} revisions={listOf<Row>(replay, "revisions")} />}
    </>}
    {window === "followup" && <PlanExecutionComparison decision={decision} activities={activities} complete={complete}
      original={original ?? { status: "UNAVAILABLE", reason: "INVALID" }} />}
    {ready && <ProcessMaterials key={window} decision={decision} replay={replay} reviews={reviews} window={window} readAt={readAt} />}
    <DecisionChartArchive key={`${window}:${readAt}`} decision={decision} fills={activities} window={window} readAt={readAt} plan={original?.status === "COMPLETE" ? original.plan : null} />
  </section>;
}

type ExecutionTime = {
  anchor: ProcessActivity["identity"]; source: string; executed_at: string; observed_at: string;
  fractional_digits: number; matched_by: string; execution_effect: false;
  market_quote_unavailable?: boolean;
  market_quote_range?: { source: "alpaca_sip"; side: "bid" | "ask"; window_start: string;
    window_end: string; opening_quote_at: string; updates: number; low: string; high: string;
    adverse_price_difference_low?: string; adverse_price_difference_high?: string;
    adverse_basis_points_low?: string; adverse_basis_points_high?: string } | null;
};

const schwabAuthorizationUnavailable = "Schwab authorization could not be verified. Check Schwab sign-in in Operations.";

const nanosPerSecond = BigInt(1_000_000_000);

function BrokerExecutionTime({ anchor, fill, marketConfigured }: {
  anchor: ProcessActivity["identity"]; fill: Row; marketConfigured: boolean;
}) {
  const [data, setData] = useState<ExecutionTime | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read(includeMarket = false) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(null);
    setData(previous => previous && { ...previous, market_quote_range: null, market_quote_unavailable: false });
    try {
      const { data: value } = await postApi<{ data: ExecutionTime }>("/api/investment-process/broker-execution-time/read", {
        anchor, confirmation: includeMarket ? "read_broker_execution_and_sip" : "read_broker_execution",
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const executed = historicalTime(value.executed_at), observed = historicalTime(value.observed_at);
      const saved = historicalTime(fill.occurred_at);
      if (processAnchorKey(value.anchor) !== processAnchorKey(anchor)
        || value.source !== "schwab_order_detail" || value.execution_effect !== false
        || executed === null || observed === null || saved === null || executed > observed
        || !Number.isInteger(value.fractional_digits) || value.fractional_digits < 0 || value.fractional_digits > 6
        || (value.matched_by === "EXACT_TIMESTAMP" ? executed !== saved
          : value.matched_by !== "SAME_SECOND" || saved % nanosPerSecond !== BigInt(0)
            || executed <= saved || executed >= saved + nanosPerSecond)) throw new Error();
      const quote = value.market_quote_range;
      if (quote) {
        const unit = BigInt(10) ** BigInt(9 - value.fractional_digits);
        const open = historicalTime(quote.opening_quote_at);
        if (!includeMarket || quote.source !== "alpaca_sip"
          || quote.side !== (fill.side === "buy" ? "ask" : "bid")
          || historicalTime(quote.window_start) !== executed - unit
          || historicalTime(quote.window_end) !== executed + unit
          || open === null || open >= executed - unit || open < executed - unit - BigInt(2) * nanosPerSecond) {
          setData({ ...value, market_quote_range: null, market_quote_unavailable: true });
          return;
        }
      }
      setData(value);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof Error && cause.message === schwabAuthorizationUnavailable) {
        setError(schwabAuthorizationUnavailable);
      } else {
        setError(includeMarket ? "The SIP comparison could not be verified."
          : "A unique Schwab execution time could not be verified for this fill.");
      }
    }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const quote = data?.market_quote_range;
  return <div>
    <ActionGroup>
      <Button busy={busy} onClick={() => { void read(); }}>Read Schwab Execution Time</Button>
      {marketConfigured && <Button disabled={busy} onClick={() => { void read(true); }}>Compare with SIP Quotes</Button>}
    </ActionGroup>
    {error && <ErrorNote>{error}{data && " Showing the last verified broker time."}</ErrorNote>}
    {data && <DescriptionList columns={2} items={[
      { label: "Schwab Execution Leg Time", value: data.executed_at, detail: data.fractional_digits ? `${data.fractional_digits} reported fractional digits` : "Reported to the second" },
      { label: "Match to Saved Fill", value: data.matched_by === "EXACT_TIMESTAMP" ? "Same timestamp" : "Same second", detail: `Order detail read ${formatDate(data.observed_at)}` },
    ]} />}
    {data?.market_quote_unavailable && <ErrorNote>The SIP quote window could not be verified.</ErrorNote>}
    {quote?.source === "alpaca_sip" && <DescriptionList columns={2} items={[
      { label: `Alpaca SIP ${quote.side === "ask" ? "Ask" : "Bid"} Range`,
        value: `${quote.low}–${quote.high} USD` },
      ...(quote.adverse_price_difference_low != null && quote.adverse_price_difference_high != null
        && quote.adverse_basis_points_low != null && quote.adverse_basis_points_high != null ? [{
          label: "Fill vs Published Quote Range",
          value: `${quote.adverse_price_difference_low} to ${quote.adverse_price_difference_high} USD per share`,
          detail: `${formatDecimal(quote.adverse_basis_points_low, 2)} to ${formatDecimal(quote.adverse_basis_points_high, 2)} bps · Positive is adverse · Excludes fees`,
        }] : []),
      { label: "Comparison Window", value: `${quote.window_start} → ${quote.window_end}` },
      { label: "Opening Quote", value: quote.opening_quote_at, detail: `${quote.updates} updates in window` },
    ]} />}
  </div>;
}

function ProcessContent({ detail, onNavigate }: { detail: ProcessDetail; onNavigate: (anchor: DecisionAnchor) => void }) {
  const accountLabel = useAccountLabel();
  const [chosen, setChosen] = useState(() =>
    detail.decisions.length === 1 ? detail.decisions[0].decision_id : "",
  );
  const [window, setWindow] = useState<ReplayWindow>("followup");
  const [sourceRevision, setSourceRevision] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<{ detail: ProcessDetail; decisionId: string; offset: number } | null>(null);
  const decision = detail.decisions.find(row => row.decision_id === chosen) ?? null;
  const decisionId = decision?.decision_id ?? "";
  const selectionUnavailable = Boolean(chosen && !decision);
  const needsChoice = !decision && (detail.decisions.length > 0 || selectionUnavailable);
  const activities = needsChoice ? [] : processActivityRows(detail, decisionId);
  const anchorKey = processAnchorKey(detail.anchor);
  const anchorIndex = detail.anchor.kind === "activity"
    ? activities.findIndex(row => processAnchorKey(row.identity) === anchorKey) : 0;
  const offset = selectedPage?.detail === detail && selectedPage.decisionId === decisionId
    ? selectedPage.offset : Math.floor(Math.max(0, anchorIndex) / 6) * 6;
  const cutoffOnly = Boolean(decision && window === "cutoff");
  const sourceNote = detail.note;
  const note = !cutoffOnly || (sourceNote && withinCutoff(sourceNote.observed_at, decision?.decided_at)
    && (sourceNote.source_timestamp == null || withinCutoff(sourceNote.source_timestamp, decision?.decided_at))) ? sourceNote : null;
  const observed = historicalTime(sourceNote?.observed_at), decided = historicalTime(decision?.decided_at);
  const sourceTime = historicalTime(sourceNote?.source_timestamp);
  const timingReason = !sourceNote || decided === null ? null
    : observed === null ? "The system observation time could not be verified."
    : observed > decided ? "The system first observed this note version after the Decision time."
    : sourceNote.source_timestamp == null ? "Source time was not recorded. Eligibility uses the system observation time."
    : sourceTime === null ? "The original source time could not be verified."
    : sourceTime > decided ? "The original source time is later than the Decision time."
    : null;
  const sourceOpen = Boolean(note && sourceRevision === note.note_revision_id);
  const reviews = detail.reviews.filter(row => Boolean(decisionId) && listOf<string>(row, "decision_ids").includes(decisionId));
  const incomplete = Object.values(detail.coverage).some(value => ["PARTIAL", "UNAVAILABLE"].includes(value));
  return <>
    <p className={styles.meta}>{cutoffOnly ? `Records available by ${formatDate(decision?.decided_at)}` : <>Read {formatDate(detail.generated_at)} · {incomplete ? "Some sources are incomplete or unavailable" : "Saved relationships loaded"}</>}</p>
    {decision && <FormField label="Replay Period"><Select value={window} onChange={event => { setSourceRevision(null); setWindow(event.target.value as ReplayWindow); }}>
      <option value="followup">Full Process and Follow-Up</option><option value="cutoff">At Decision Time</option>
    </Select></FormField>}
    <section aria-label="Original Basis" data-reading-section="basis" className={styles.section}>
      <h3>Original Basis</h3>
      {note ? <>
        <strong>{text(note.title)}</strong>
        <p>Version {text(note.version)} · Observed {formatDate(note.observed_at)} · Source {formatDate(note.source_timestamp)} · <Badge value={text(note.coverage)} /></p>
        {decision && <small>Decision {decision.decided_at} · Observed {text(note.observed_at)} · Source {text(note.source_timestamp, "Unavailable")}</small>}
        <small>{text(note.note_revision_id)}</small>
        <ActionGroup className={styles.actions}>
          <Button wrap aria-expanded={sourceOpen} onClick={() => setSourceRevision(sourceOpen ? null : text(note.note_revision_id))}>
            {sourceOpen ? "Close Original Note" : note.coverage === "FULL" ? "Read Original Private Note" : "Read Cached Original Text"}
          </Button>
          <QuickLink href={`/decision-workbench?note_revision_id=${encodeURIComponent(text(note.note_revision_id))}#notes`}>Open Note Review in Journal</QuickLink>
        </ActionGroup>
        {sourceOpen && <OriginalNote key={text(note.note_revision_id)} revision={text(note.note_revision_id)} coverage={note.coverage}
          cutoff={cutoffOnly ? decision : null} />}
        {note.coverage === "FULL" && <SavedConclusions
          key={`conclusions-${text(note.note_revision_id)}-${cutoffOnly ? decision?.decision_id : "followup"}`}
          revision={text(note.note_revision_id)} cutoff={cutoffOnly ? decision ?? null : null} />}
      </> : <Empty>{cutoffOnly ? "No linked note version could be verified by this cutoff." : detail.coverage.note === "UNAVAILABLE" ? "The exact linked note is unavailable. Other saved records remain visible." : "No exact source-note link is recorded for this activity."}</Empty>}
      {timingReason && <p>{timingReason}</p>}
    </section>
    {(detail.decisions.length > 1 || (needsChoice && detail.decisions.length > 0)) && <FormField label="Saved Decision" required><Select required value={decisionId} onChange={event => { setChosen(event.target.value); setWindow("followup"); setSourceRevision(null); }}>
      <option value="">Choose one recorded Decision</option>
      {detail.decisions.map(row => <option key={row.decision_id} value={row.decision_id}>{cutoffOnly ? row.decision_id : row.title} · {formatDate(row.decided_at)} · {row.subject_id}</option>)}
    </Select></FormField>}
    {decision && <><h3>{cutoffOnly && !withinCutoff(decision.recorded_at, decision.decided_at) ? "Decision Recorded Later" : decision.title}</h3><OriginalDecision key={`${decision.subject_id}:${decision.decision_id}`} decision={decision} window={window} activities={activities} reviews={reviews} readAt={detail.generated_at}
      complete={["decisions", "activities", "annotations"].every(key => detail.coverage[key] === "COMPLETE")} /></>}
    {decision && !cutoffOnly && <DecisionLinks key={decisionId} decision={decision} onNavigate={onNavigate} />}
    {detail.decisions.length === 0 && <Empty>{["PARTIAL", "UNAVAILABLE"].includes(detail.coverage.decisions) ? "Decision relationships could not be verified. Reload to check the saved relationship." : detail.anchor.kind === "note" ? "No Decision is linked to this note version. You can finish your review here." : "This activity has no recorded Decision link."}</Empty>}
    {selectionUnavailable && <p role="status">The selected Decision is no longer available in this read.</p>}
    {needsChoice && detail.decisions.length > 0 && <p>Choose a Decision to see its execution and period reviews.</p>}
    {!needsChoice && !cutoffOnly && <>
    <section aria-label="Related Execution" data-reading-section="execution" className={styles.section}>
      <h3>Execution</h3>
      {activities.length === 0 && <Empty>No exact linked activities are available in this read.</Empty>}
      {activities.slice(offset, offset + 6).map(row => {
        const tx = row.transaction, annotation = row.annotation;
        const quote = row.execution_quote;
        const order = row.order_receipt;
        const filled = historicalTime(tx?.occurred_at), recorded = historicalTime(decision?.recorded_at);
        const hasOrder = order && tx?.kind === "trade" && row.identity.provider === "schwab"
          && order.provider_order_id === row.provider_order_id;
        const executionTime = row.identity.provider === "schwab" && row.provider_order_id && tx?.currency === "USD"
          && /^(?:equity|etf):US:/.test(String(tx.instrument_id))
          ? <BrokerExecutionTime anchor={row.identity} fill={tx} marketConfigured={row.market_quote_configured === true} />
          : null;
        return <article className={styles.activity} key={processAnchorKey(row.identity)}>
          {detail.anchor.kind === "activity" && processAnchorKey(row.identity) === anchorKey && <strong>Selected Fill</strong>}
          <DescriptionList columns={2} items={[
            { label: "Account / Provider", value: `${accountLabel(row.identity)} · ${row.identity.provider}` },
            { label: "Exact Activity", value: row.identity.provider_transaction_id },
            ...(tx?.kind === "trade" ? [{ label: "Source Order", value: row.provider_order_id ?? "Unavailable" }] : []),
            { label: "Instrument", value: tx ? text(tx.instrument_id) : "Unavailable" },
            { label: "Execution", value: tx ? `${text(tx.side ?? tx.kind)} ${text(tx.quantity)} @ ${text(tx.price)} ${text(tx.currency)}` : "Saved activity unavailable" },
            { label: "Occurred At", value: filled === null ? "Unavailable" : text(tx?.occurred_at) },
            { label: "Fees", value: tx?.fees == null ? "Unavailable" : `${text(tx.fees)} ${text(tx.currency)}` },
            { label: "Source", value: tx ? text(tx.source_type) : "Unavailable" },
            { label: "Relationship", value: annotation ? `${text(annotation.status)} · v${text(annotation.version)}` : detail.coverage.annotations === "COMPLETE" ? "Not recorded" : "Unverified" },
          ]} />
          {hasOrder && <Disclosure variant="compact" title="Saved Order Timeline">
            <DescriptionList items={[
              { label: "Preview Created", value: order.preview_created_at },
              { label: "Broker Ledger Transaction Time", value: text(tx?.occurred_at) },
              { label: "Local Submit Acknowledgment", value: order.acknowledged_at },
              { label: "Saved Preview Reference", value: order.reference_price ? `${order.reference_price} USD · ${order.reference_at}` : "Unavailable" },
              { label: "Reference Price Basis", value: previewReferenceTypes[order.reference_price_basis ?? ""] ?? "Unverified" },
              { label: "Reference Timestamp Basis", value: previewReferenceTimes[order.reference_time_basis ?? ""] ?? "Unverified" },
            ]} />
            {executionTime}
          </Disclosure>}
          {quote && <p>Slippage vs Saved Preview Quote · {quote.adverse_price_difference} {text(tx?.currency)} per unit
            · {formatDecimal(quote.adverse_basis_points, 2)} bps adverse · Schwab {quote.quote_side} {quote.quote_price} at {formatDate(quote.quote_at)}</p>}
          {row.execution_quote_gap && <p>Slippage vs Saved Preview Quote · {previewQuoteGaps[row.execution_quote_gap] ?? "Unavailable"}</p>}
          {!hasOrder && executionTime}
          {annotation && <>
            <p>Linked Decision: {text(annotation.decision_id, "Not recorded")} · Relationship recorded {formatDate(annotation.created_at)}</p>
            {recorded !== null && filled !== null && recorded > filled && <p>The Decision was recorded after this fill.</p>}
            {annotation.trade_plan_id != null && <>
              <p>Annotation Plan reference: {text(annotation.trade_plan_id)} · v{text(annotation.trade_plan_version)}</p>
              {tx && <ReadLinkedPlan anchor={row.identity} instrument={tx.instrument_id}
                source={{ plan_id: annotation.trade_plan_id, plan_version: annotation.trade_plan_version,
                  annotation_version: annotation.version, subject_id: annotation.subject_id, recorded_at: annotation.created_at }} />}
            </>}
            {annotation.note != null && <p className={styles.prose}>{text(annotation.note)}</p>}
          </>}
          {tx && !cutoffOnly && <FillCycleReview fill={tx} />}
        </article>;
      })}
      {activities.length > 6 && <Paginator offset={offset} step={6} hasMore={offset + 6 < activities.length} onOffsetChange={offset => setSelectedPage({ detail, decisionId, offset })} summary={<span>{offset + 1}–{Math.min(offset + 6, activities.length)} of {activities.length} linked activities</span>} />}
    </section>
    <section aria-label="Related Period Reviews" data-reading-section="reviews" className={styles.section}>
      <h3>Period Reviews &amp; Follow-Up</h3>
      {reviews.length > 0 && <p>The original snapshot for each period included this Decision. Its review and action items cover the whole period.</p>}
      {reviews.length === 0 && <Empty>No period review with that recorded Decision reference is available in this bounded read.</Empty>}
      {reviews.map(row => <article key={text(row.run_id)} className={styles.activity}>
        <p>{formatDate(row.period_start)} → {formatDate(row.period_end)} · <Badge value={text(row.status)} /></p>
        <small>Generated {formatDate(row.generated_at)} · {text(row.run_id)}</small>
        <p>Human review: {text(row.review_status, "No available review")} · {formatDate(row.reviewed_at)}</p>
        {row.review_note != null && <p className={styles.prose}>{text(row.review_note)}</p>}
        <ul>{listOf<string>(row, "action_items").map((item, index) => <li key={index}>{item}</li>)}</ul>
        {typeof row.run_id === "string" && typeof row.review_id === "string" && typeof row.review_version === "number"
          && <OriginalPeriodReview runId={row.run_id} reviewId={row.review_id} version={row.review_version} cutoff={detail.generated_at} />}
      </article>)}
      <ActionGroup className={styles.actions}><QuickLink href="/decision-workbench#reviews">Open Review Actions</QuickLink>
        <QuickLink href="/portfolio#performance">Review Portfolio Performance</QuickLink></ActionGroup>
    </section>
    </>}
    {!cutoffOnly && <Disclosure title="Data Coverage" defaultOpen={incomplete}>
      <DescriptionList items={Object.entries(detail.coverage).map(([label, value]) => ({ label, value: <Badge value={value} /> }))} />
      <p>This local read covers up to 20 Decisions, 100 linked activities and 50 related period reviews. Each fill retains its recorded currency.</p>
      {detail.warnings.map(code => <p key={code}>{code.replaceAll("_", " ")}</p>)}
    </Disclosure>}
  </>;
}

export default function InvestmentProcessReader({ anchor: source, expectedDecision, onReady }: {
  anchor: ProcessAnchor; expectedDecision?: ExpectedDecision; onReady?: () => void;
}) {
  const [destination, setDestination] = useState<DecisionAnchor | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const navigating = useRef(false);
  const anchor = destination ?? source;
  const [detail, setDetail] = useState<ProcessDetail | null>(null);
  const [startingDetail, setStartingDetail] = useState<ProcessDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const anchorJson = JSON.stringify(anchor);
  const startingKey = processAnchorKey(source);
  const predecessorId = expectedDecision?.predecessorId;
  const decidedAt = expectedDecision?.decidedAt;
  const recordedAt = expectedDecision?.recordedAt;
  useEffect(() => {
    const controller = new AbortController();
    const requestedAnchor = JSON.parse(anchorJson) as ProcessAnchor;
    setLoading(true); setError(false);
    void authenticatedFetch("/api/investment-process/read", {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anchor: requestedAnchor }),
    }).then(async response => {
      if (!response.ok) throw new Error("Process read unavailable");
      const payload = asObject(await response.json());
      if (!matchesProcess(payload.data, requestedAnchor)) throw new Error("Process scope mismatch");
      if (processAnchorKey(requestedAnchor) === startingKey
        && decidedAt !== undefined && recordedAt !== undefined
        && !matchesExpectedDecision(payload.data, { predecessorId, decidedAt, recordedAt })) {
        throw new Error("Decision source mismatch");
      }
      if (controller.signal.aborted) return;
      setDetail(payload.data);
      if (processAnchorKey(requestedAnchor) === startingKey) setStartingDetail(payload.data);
    }).catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [anchorJson, nonce, startingKey, predecessorId, decidedAt, recordedAt]);
  const savedDetail = destination ? detail : startingDetail;
  const current = matchesProcess(savedDetail, anchor)
    && (destination || !expectedDecision || matchesExpectedDecision(savedDetail, expectedDecision))
    ? savedDetail : null;
  useEffect(() => {
    if (!current || !onReady || destination) return;
    const frame = requestAnimationFrame(onReady);
    return () => cancelAnimationFrame(frame);
  }, [current, destination, onReady]);
  useEffect(() => {
    if (loading || (!current && !error) || !navigating.current) return;
    navigating.current = false;
    region.current?.focus();
  }, [current, loading, error]);
  function navigate(target: DecisionAnchor | null) {
    navigating.current = true;
    setDestination(target && processAnchorKey(target) !== processAnchorKey(source) ? target : null);
  }
  return <div ref={region} tabIndex={-1} role="region" aria-label="Investment Process Details"><Card title="Investment Process" className={styles.detail}>
    {destination && <ActionGroup className={styles.actions}><Button onClick={() => navigate(null)}>Return to Starting Record</Button></ActionGroup>}
    {loading && <p role="status">Reading saved investment records…</p>}
    {error && <ErrorNote>The process could not be refreshed. {current ? "Previously loaded context remains below." : "Reload to try again."}</ErrorNote>}
    {current && <ProcessContent key={processAnchorKey(anchor)} detail={current} onNavigate={navigate} />}
    <Button wrap disabled={loading} onClick={() => setNonce(value => value + 1)}>Reload Investment Process</Button>
  </Card></div>;
}
