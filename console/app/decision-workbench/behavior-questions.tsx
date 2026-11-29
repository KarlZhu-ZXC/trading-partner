"use client";

import { useEffect, useState, type ReactNode } from "react";
import { behaviorQuestionRequest, matchesBehaviorAccounts, matchesBehaviorSubjects, matchesQuestionCohort, emptyMethod, type MethodFilter } from "../lib/behavior-question-scope";
import { postApi } from "../lib/api";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { ReadLinkedPlan } from "../components/read-linked-plan";
import { useAccountLabel } from "../components/account-aliases";
import { ActionGroup, Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Input, Paginator, Select, formatDate } from "../components/ui";
import { decisionSubject, historyIds } from "../lib/behavior-action-history";
import { asObject, textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { exclusionLabel, metricLabel, payoffPresentation, secondaryMetricPresentation } from "../lib/journal-behavior";

type Row = Record<string, unknown>;
function sourceSubject(row: Row | undefined) {
  const canonical = row?.subject_id, legacy = row?.case_id;
  return canonical != null && legacy != null && canonical !== legacy ? null : canonical ?? legacy;
}

const questions = [
  { label: "How did this method perform?", metrics: ["win_rate", "avg_win_return", "avg_loss_return", "payoff_ratio", "return_payoff_ratio"] },
  { label: "Which trades had a Decision before the first fill?", metrics: ["recorded_pre_fill_decision_coverage", "pre_fill_decision_coverage", "plan_coverage"] },
  { label: "How long did I hold these trades?", metrics: ["average_holding_duration", "median_holding_duration", "planned_holding_period_mismatch"] },
  { label: "What do the records show about adding or re-entering?", metrics: ["entry_attempt_count", "same_day_reentry", "add_confirmation_risk_control"] },
  { label: "Did I revisit my NO_ACTION decisions?", metrics: ["no_action_review_completion", "no_action_count"] },
];

function CycleSample({ cycle, returnBasis, entryActivity }: {
  cycle: Row; returnBasis?: boolean; entryActivity?: (id: string) => Row | undefined;
}) {
  const [fill, setFill] = useState("");
  const accountLabel = useAccountLabel();
  const cycleIds = historyIds(cycle, "activity_ids");
  const count = Number(cycle.opening_count) + Number(cycle.add_count);
  const buys = entryActivity ? cycleIds.filter(id => {
    const row = entryActivity(id);
    return row && (row.kind === "trade" || row.kind === "TRADE")
      && (row.side === "buy" || row.side === "BUY")
      && row.instrument_id === cycle.instrument_id && row.currency === cycle.currency;
  }) : [];
  const verified = buys.length === count;
  const ids = entryActivity ? verified ? buys : [] : cycleIds;
  const account = typeof cycle.account_ref === "string" ? cycle.account_ref : "", provider = typeof cycle.provider === "string" ? cycle.provider : "";
  return <>
    <DescriptionList columns={2} items={[
      { label: "Instrument / Account", value: `${text(cycle.instrument_id)} · ${accountLabel(cycle)} · ${text(cycle.provider)}` },
      { label: "Cycle Status", value: `${text(cycle.status)} · ${text(cycle.quality)}` },
      { label: "Opened / Closed", value: `${formatDate(cycle.opened_at)} → ${formatDate(cycle.closed_at)}` },
      { label: "Realized Net P/L", value: cycle.net_realized_pnl != null && cycle.currency ? `${cycle.net_realized_pnl} ${cycle.currency}` : "Unavailable" },
      ...(returnBasis ? [{ label: "Maximum Deployed Capital",
        value: cycle.maximum_deployed_capital != null && cycle.currency ? `${cycle.maximum_deployed_capital} ${cycle.currency}` : "Unavailable" }] : []),
      { label: "Adds / Reductions", value: `${text(cycle.add_count)} / ${text(cycle.reduce_count)}` },
      ...(entryActivity ? [{ label: "Opening / Adding Buys", value: `${text(cycle.opening_count)} / ${text(cycle.add_count)}` }] : []),
    ]} />
    {historyIds(cycle, "warning_codes").map(code => <p key={code}>{exclusionLabel(code)}</p>)}
    {entryActivity && !verified && <Empty>The buys behind this count could not be verified.</Empty>}
    {ids.length > 0 && account && provider && <><FormField label={entryActivity ? "Counted Buy" : "Source Activity"}><Select value={ids.includes(fill) ? fill : ""} onChange={e => setFill(e.target.value)}>
      <option value="">Choose an exact activity</option>{ids.map(id => <option key={id} value={id}>{id}</option>)}
    </Select></FormField>{ids.includes(fill) && <InvestmentProcessEntry anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: fill }} />}</>}
  </>;
}

function PreFillSources({ metric, cycle, subjectId, cutoff }: { metric: Row; cycle: Row; subjectId: string; cutoff: bigint | null }) {
  const [selectedId, select] = useState("");
  const evidence = metric.pre_fill_evidence;
  const cycleId = String(cycle.cycle_id);
  if (!evidence || !historyIds(metric, "eligible_cycle_ids").includes(cycleId)) return null;
  const source = asObject(asObject(evidence)[cycleId]);
  const opening = historicalTime(cycle.opened_at);
  const references = source.decisions;
  if (references === undefined) return <p>{opening === null ? "Opening fill time unavailable."
    : "No Decision in this sample has an exact link and a decision time at or before the opening fill."}</p>;
  if (!Array.isArray(references) || opening === null || historicalTime(source.opening_fill_at) !== opening) return null;
  const matches = references.map(asObject).filter(value => value.decision_id === selectedId);
  const selected = matches.length === 1 ? matches[0] : undefined;
  const subject = sourceSubject(selected);
  const decided = historicalTime(selected?.decided_at), recorded = historicalTime(selected?.recorded_at);
  const exact = selected && typeof subject === "string" && (!subjectId || subject === subjectId)
    && decided !== null && recorded !== null && cutoff !== null
    && decided <= opening && decided <= recorded && recorded <= cutoff;
  return <section aria-label="Pre-Fill Decision Sources">
    <p>Opening fill · {text(source.opening_fill_at, "Unavailable")}</p>
    {historyIds(source, "review_flags").map(flag => <p key={flag}>Review flag · {exclusionLabel(flag)}</p>)}
    {references.length > 0 && <FormField label="Linked Pre-Fill Decision"><Select value={selectedId} onChange={event => select(event.target.value)}>
      <option value="">Choose an exact Decision</option>
      {references.map(asObject).map(value => <option key={String(value.decision_id)} value={String(value.decision_id)}>{String(value.decision_id)}</option>)}
    </Select></FormField>}
    {selectedId && !exact && <Empty>The exact Decision source is unavailable at the statistics cutoff.</Empty>}
    {exact && <>
      <DescriptionList columns={2} items={[
        { label: "Decision Time", value: text(selected.decided_at) },
        { label: "Recorded At", value: text(selected.recorded_at) },
        { label: "Contribution", value: selected.contributes ? "Counted" : "Not counted" },
      ]} />
      {recorded > opening && <p>Recorded after the opening fill.</p>}
      <InvestmentProcessEntry key={selectedId} viewLabel="View Linked Pre-Fill Decision"
        expectedDecision={{ decidedAt: decided, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subject, decision_id: selectedId }} />
    </>}
  </section>;
}

function PlanCoverageSources({ metric, cycle, cutoff }: { metric: Row; cycle: Row; cutoff: bigint | null }) {
  const cycleId = String(cycle.cycle_id);
  if (metric.name !== "plan_coverage" || !historyIds(metric, "eligible_cycle_ids").includes(cycleId)) return null;
  if (!historyIds(metric, "cycle_ids").includes(cycleId)) return <p>No exact Plan version link was counted for this cycle.</p>;
  const sources = asObject(metric.plan_coverage_evidence)[cycleId];
  if (!Array.isArray(sources) || !sources.length) return <Empty>The exact Plan links used in this count are unavailable.</Empty>;
  const activities = historyIds(cycle, "activity_ids");
  const { provider, account_ref: account } = cycle;
  const opened = historicalTime(cycle.opened_at);
  return <section aria-label="Counted Plan Links">
    {sources.map(asObject).map(source => {
      const { plan_id: planId, plan_version: version, activity_id: activity, decision_id: decision } = source;
      const subject = sourceSubject(source);
      const recorded = historicalTime(source.recorded_at);
      if (typeof planId !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1
        || (source.recorded_at != null && (recorded === null || cutoff === null || recorded > cutoff))
        || (typeof activity === "string" && recorded === null)
        || (typeof activity === "string" && !activities.includes(activity))) {
        return <Empty key={JSON.stringify(source)}>The exact Plan link is unavailable at the statistics cutoff.</Empty>;
      }
      return <Disclosure key={JSON.stringify([provider, account, planId, version, activity, decision, subject, source.annotation_version, source.recorded_at])} title={`${planId} · v${version}`} variant="compact">
        <DescriptionList columns={2} items={[
          ...(typeof activity === "string" ? [
            { label: "Source Activity", value: activity },
            { label: "Relationship Version", value: text(source.annotation_version) },
          ] : []),
          ...(recorded !== null ? [{ label: "Recorded At", value: text(source.recorded_at) }] : []),
        ]} />
        {recorded !== null && opened !== null && recorded > opened && <p>Recorded after the opening fill.</p>}
        {typeof activity === "string" && typeof provider === "string" && typeof account === "string" && <>
          <ReadLinkedPlan anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: activity }}
            source={{ ...source, subject_id: subject }} instrument={cycle.instrument_id} />
          <p>The activity view may show a newer relationship.</p>
          <InvestmentProcessEntry viewLabel="View Source Activity"
            anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: activity }} />
        </>}
        {typeof subject === "string" && typeof decision === "string" && <InvestmentProcessEntry
          viewLabel="View Linked Decision" anchor={{ kind: "decision", subject_id: subject, decision_id: decision }} />}
      </Disclosure>;
    })}
  </section>;
}

const groups = { eligible: "Eligible records", matched: "Contributing records", excluded: "Excluded", related: "Related trade cycles" } as const;
type Group = keyof typeof groups;
type SampleSelection = { group: Group; offset: number; id: string };
const emptySample: SampleSelection = { group: "eligible", offset: 0, id: "" };

function payoffMembership(metric: Row) {
  const wins = historyIds(metric, "cycle_ids");
  const eligible = historyIds(metric, "eligible_cycle_ids");
  const winSet = new Set(wins), eligibleSet = new Set(eligible);
  const losses = eligible.filter(id => !winSet.has(id));
  return wins.length === winSet.size && eligible.length === eligibleSet.size
    && wins.every(id => eligibleSet.has(id)) && losses.length === metric.denominator
    ? { wins, losses } : null;
}

function ReentrySources({ cycle, cycles }: { cycle: Row; cycles: Row[] }) {
  const { provider, account_ref, instrument_id, currency } = cycle;
  const parents = cycles.filter(row => row.cycle_id === cycle.reentry_of_cycle_id);
  const prior = parents[0];
  const closing = Array.isArray(prior?.activity_ids) ? prior.activity_ids.at(-1) : null;
  const opening = Array.isArray(cycle.activity_ids) ? cycle.activity_ids[0] : null;
  const closedAt = historicalTime(prior?.closed_at), openedAt = historicalTime(cycle.opened_at);
  if (parents.length !== 1 || prior.cycle_id === cycle.cycle_id || prior.status !== "CLOSED"
    || typeof provider !== "string" || typeof account_ref !== "string"
    || prior.provider !== provider || prior.account_ref !== account_ref
    || prior.instrument_id !== instrument_id || prior.currency !== currency
    || closedAt === null || openedAt === null || closedAt > openedAt
    || typeof closing !== "string" || !closing || typeof opening !== "string" || !opening || closing === opening) {
    return <Empty>The exact closing and reopening activities are unavailable.</Empty>;
  }
  return <section aria-label="Counted Reentry">
    <DescriptionList columns={2} items={[
      { label: "Prior Close", value: text(prior.closed_at) },
      { label: "Reopening", value: text(cycle.opened_at) },
    ]} />
    <ActionGroup>
      <InvestmentProcessEntry viewLabel="View Prior Close"
        anchor={{ kind: "activity", provider, account_ref, provider_transaction_id: closing }} />
      <InvestmentProcessEntry viewLabel="View Reopening"
        anchor={{ kind: "activity", provider, account_ref, provider_transaction_id: opening }} />
    </ActionGroup>
  </section>;
}

type CycleActivity = (cycle: Row, id: string) => Row | undefined;

function SampleList({ metric, cycles, subjects, subjectId, owners, reviewSources, cutoff, selection, select, cycleActivity }: {
  metric: Row; cycles: Row[]; subjects: Row[]; subjectId: string; owners: Row; reviewSources: Row;
  cutoff: bigint | null;
  selection: SampleSelection; select: (selection: SampleSelection) => void;
  cycleActivity: CycleActivity;
}) {
  const { id } = selection;
  const decisionMetric = metric.name === "no_action_count" || metric.name === "no_action_review_completion"
    || metric.name === "scenario_action_distribution" || String(metric.name).startsWith("scenario_action:");
  const isPayoff = metric.name === "payoff_ratio" || metric.name === "return_payoff_ratio";
  const payoff = isPayoff ? payoffMembership(metric) : null;
  const relatedCycles = decisionMetric ? historyIds(metric, "cycle_ids") : [];
  const group = selection.group === "related" && !relatedCycles.length ? "eligible" : selection.group;
  const prefix = group === "matched" || group === "related" ? "" : group + "_";
  const cycleIds = isPayoff && group === "eligible" ? payoff?.losses ?? []
    : isPayoff && group === "matched" ? payoff?.wins ?? []
    : group === "related" ? relatedCycles
    : group === "matched" && decisionMetric ? [] : historyIds(metric, prefix + "cycle_ids");
  const decisionIds = group === "related" || (group === "matched" && !decisionMetric)
    ? [] : historyIds(metric, prefix + "decision_ids");
  const samples = [...cycleIds.map(id => ({ type: "Cycle", id })), ...decisionIds.map(id => ({ type: "Decision", id }))];
  const offset = group === selection.group
    ? Math.min(selection.offset, Math.floor(Math.max(0, samples.length - 1) / 10) * 10) : 0;
  const page = samples.slice(offset, offset + 10);
  const selected = group === selection.group ? page.find(row => row.id === id) : undefined;
  const exclusions = asObject(selected?.type === "Decision"
    ? metric.excluded_decisions_by_reason : metric.excluded_cycles_by_reason);
  const exclusion = group === "excluded" && selected
    ? Object.keys(exclusions).filter(reason => historyIds(exclusions, reason).includes(id)) : [];
  const matches = selected?.type === "Cycle" ? cycles.filter(row => row.cycle_id === selected.id) : [];
  const savedOwner = selected?.type === "Decision" ? owners[selected.id] : null;
  const listedOwner = selected?.type === "Decision" ? decisionSubject(subjects, selected.id) : null;
  const candidates = [savedOwner, listedOwner, subjectId].filter((item): item is string => typeof item === "string" && Boolean(item));
  const subject = candidates.length && new Set(candidates).size === 1 ? candidates[0] : null;
  const reviewSample = metric.name === "no_action_review_completion" && selected?.type === "Decision";
  const eligibleReview = reviewSample && historyIds(metric, "eligible_decision_ids").includes(id);
  const countedReview = reviewSample && historyIds(metric, "decision_ids").includes(id);
  const source = asObject(reviewSources[id]);
  const followUp = source.follow_up_decision_id;
  const decided = historicalTime(source.follow_up_decided_at), recorded = historicalTime(source.follow_up_recorded_at);
  const due = historicalTime(source.review_due_at);
  const exactReview = countedReview && subject && sourceSubject(source) === subject && source.decision_id === id
    && eligibleReview
    && typeof followUp === "string" && followUp.trim() && followUp !== id
    && decided !== null && recorded !== null && due !== null && cutoff !== null
    && decided <= recorded && recorded <= cutoff && due <= cutoff;
  return <>
    <FormField label="Sample Membership"><Select value={group} onChange={e => select({ ...emptySample, group: e.target.value as Group })}>
      {Object.entries(groups).filter(([key]) => key !== "related" || relatedCycles.length > 0)
        .map(([key, value]) => <option key={key} value={key}>{isPayoff && key === "eligible" ? "Losing cycles"
          : isPayoff && key === "matched" ? "Winning cycles" : value}</option>)}
    </Select></FormField>
    {samples.length ? <><FormField label="Source Sample"><Select value={selected?.id ?? ""} onChange={e => select({ group, offset, id: e.target.value })}>
      <option value="">Choose a source record</option>{page.map(item => <option key={item.type + item.id} value={item.id}>{item.type} · {item.id}</option>)}
    </Select></FormField>{samples.length > 10 && <Paginator offset={offset} step={10} hasMore={offset + 10 < samples.length}
      onOffsetChange={next => select({ group, offset: next, id: "" })} summary={`${offset + 1}–${offset + page.length} of ${samples.length} references`} />}</>
      : <Empty>{isPayoff && !payoff && group !== "excluded" ? "The winning and losing samples could not be verified."
        : "No exact references returned for this membership."}</Empty>}
    {exclusion.length === 1 && <p>Sample excluded · {exclusionLabel(exclusion[0])}</p>}
    {selected?.type === "Cycle" && (matches.length === 1 ? <>
      <CycleSample key={id} cycle={matches[0]} returnBasis={metric.name === "return_payoff_ratio"} entryActivity={metric.name === "entry_attempt_count"
        && group !== "excluded" ? activityId => cycleActivity(matches[0], activityId) : undefined} />
      <PreFillSources key={`pre-fill-${id}`} metric={metric} cycle={matches[0]} subjectId={subjectId} cutoff={cutoff} />
      <PlanCoverageSources metric={metric} cycle={matches[0]} cutoff={cutoff} />
      {metric.name === "same_day_reentry" && historyIds(metric, "cycle_ids").includes(id)
        && <ReentrySources key={id} cycle={matches[0]} cycles={cycles} />}
    </> : <Empty>This exact Cycle is unavailable in the loaded history.</Empty>)}
    {eligibleReview && !countedReview && <p>No follow-up was counted by the review cutoff.</p>}
    {selected?.type === "Decision" && (subject ? <InvestmentProcessEntry anchor={{ kind: "decision", subject_id: subject, decision_id: selected.id }} /> : <Empty>The Research Subject for this Decision could not be verified.</Empty>)}
    {countedReview && (exactReview ? <section aria-label="Counted Follow-Up Decision">
      <DescriptionList columns={2} items={[
        { label: "Original Review Due", value: formatDate(source.review_due_at) },
        { label: "Follow-Up Decision Time", value: formatDate(source.follow_up_decided_at) },
        { label: "Follow-Up Recorded At", value: formatDate(source.follow_up_recorded_at) },
      ]} />
      <InvestmentProcessEntry key={JSON.stringify([id, followUp, source.follow_up_decided_at, source.follow_up_recorded_at])}
        viewLabel="View Counted Follow-Up" expectedDecision={{ predecessorId: id, decidedAt: decided, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subject, decision_id: followUp }} />
    </section> : <Empty>The exact follow-up used in this count is unavailable.</Empty>)}
  </>;
}

export function BehaviorQuestions({ summary: baseline, cycles, subjects, selectedSubjects, accounts, method, apply, ready: loaded, scope, renderMetrics, cycleActivity }: {
  summary: Row; cycles: Row[]; subjects: Row[]; selectedSubjects: string[]; accounts: string[]; method: MethodFilter;
  apply: (next: MethodFilter) => void; ready: boolean; scope: string; renderMetrics: (summary: Row) => ReactNode;
  cycleActivity: CycleActivity;
}) {
  const subjectId = selectedSubjects.length === 1 ? selectedSubjects[0] : "";
  const baseCohort = asObject(baseline.cohort);
  const ready = loaded && matchesBehaviorSubjects(baseCohort, selectedSubjects, baseline.algorithm_version)
    && matchesBehaviorAccounts(baseCohort, accounts);
  const filtered = Boolean(method.strategy || method.version || method.horizon);
  const request = ready && filtered ? behaviorQuestionRequest(baseCohort, subjectId, accounts, method) : null;
  const requestKey = request ? JSON.stringify({ scope, request }) : "";
  const [read, setRead] = useState<{ key: string; summary: Row | null; status: "loading" | "ready" | "failed" } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!requestKey) return;
    const controller = new AbortController();
    const { request } = JSON.parse(requestKey);
    setRead(previous => ({
      key: requestKey, summary: previous?.key === requestKey ? previous.summary : null, status: "loading",
    }));
    void postApi<Row>("/api/tools/invoke", { tool_name: "portfolio_get", arguments: { request }, preserve_full_result: true }, { signal: controller.signal })
      .then(response => {
        const envelope = asObject(response.result), result = asObject(envelope.data);
        if (envelope.ok !== true || !matchesQuestionCohort(asObject(result.cohort), request)) throw new Error();
        if (!controller.signal.aborted) setRead({ key: requestKey, summary: result, status: "ready" });
      }).catch(() => {
        if (!controller.signal.aborted) setRead(previous => previous?.key === requestKey
          ? { ...previous, status: "failed" } : previous);
      });
    return () => controller.abort();
  }, [requestKey, attempt]);
  const current = read?.key === requestKey ? read : null;
  const summary = filtered ? current?.summary ?? {} : baseline;
  const [question, setQuestion] = useState("");
  const [selectedMetric, setMetric] = useState("");
  const [draft, setDraft] = useState(method);
  const [sample, setSample] = useState<{ key: string; selection: SampleSelection }>();
  const scenario = Array.isArray(summary.scenario_action_distribution) ? summary.scenario_action_distribution.map(asObject) : [];
  const metrics = new Map([...Object.values(summary).map(asObject), ...scenario]
    .filter(row => typeof row.name === "string" && "excluded_count" in row).map(row => [String(row.name), row]));
  const available = question === "all" ? [...metrics.keys()] : questions.find(q => q.label === question)?.metrics ?? [];
  const name = available.includes(selectedMetric) ? selectedMetric : available[0];
  const sampleKey = JSON.stringify([scope, method, name]);
  const cohort = asObject(summary.cohort);
  const baselineMethod = String(baseCohort.strategy_code ?? "");
  const scoped = ready && typeof summary.algorithm_version === "string"
    && (cohort.strategy_code ?? "") === (method.strategy || baselineMethod)
    && (cohort.strategy_version ?? "") === method.version && (cohort.horizon ?? "") === method.horizon;
  const metric = scoped && name ? metrics.get(name) ?? {} : {};
  const valid = scoped && metric.name === name && Boolean(name);
  const isPayoff = name === "payoff_ratio" || name === "return_payoff_ratio";
  const result = !valid ? null : isPayoff
    ? payoffPresentation(summary, name === "payoff_ratio" ? "amount" : "return") : secondaryMetricPresentation(name, metric);
  return <><section aria-label="Behavior Questions">
    <FormField label="Review Question"><Select value={question} onChange={e => { setQuestion(e.target.value); setMetric(""); setSample(undefined); }}>
      <option value="">Choose a question</option>{questions.map(q => <option key={q.label}>{q.label}</option>)}<option value="all">Inspect another reported metric</option>
    </Select></FormField>
    {question && <>
      <Disclosure title="Method and Horizon Filters" variant="compact">
        <form onSubmit={event => { event.preventDefault(); apply({ strategy: draft.strategy.trim(), version: draft.version.trim(), horizon: draft.horizon.trim() }); }}>
          <FormField label="Method Code"><Input maxLength={128} value={draft.strategy} placeholder={baselineMethod || "All methods"} onChange={e => setDraft({ ...draft, strategy: e.target.value })} /></FormField>
          <FormField label="Method Version"><Input maxLength={128} value={draft.version} onChange={e => setDraft({ ...draft, version: e.target.value })} /></FormField>
          <FormField label="Recorded Horizon"><Input maxLength={128} value={draft.horizon} onChange={e => setDraft({ ...draft, horizon: e.target.value })} /></FormField>
          <Button type="submit">Apply Method Filters</Button> <Button type="button" onClick={() => { setDraft(emptyMethod); apply(emptyMethod); }}>Reset Method Filters</Button>
        </form>
      </Disclosure>
      <FormField label="Question Metric"><Select value={name ?? ""} onChange={e => { setMetric(e.target.value); setSample(undefined); }}>{available.map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</Select></FormField>
      {!result ? <Empty>{!ready || (filtered && requestKey && (!current || current.status === "loading")) ? "Reading the selected cohort…" : "A verified result for this question and cohort is unavailable."}</Empty> : <>
        <p>{text(cohort.strategy_code, "All methods")} · Version {text(cohort.strategy_version, "all")} · Horizon {text(cohort.horizon, "all")} · {text(summary.algorithm_version)}</p>
        <p><strong>{result.result}</strong> · {result.formula} · <Badge value={result.status} /></p>
        <p>{!isPayoff && <>Numerator {text(metric.numerator)} · Denominator {text(metric.denominator)} · </>}Excluded {text(metric.excluded_count)} · {historyIds(metric, "exclusion_reasons").map(exclusionLabel).join(", ") || "No recorded exclusion reason"}</p>
        <p>{text(metric.note, "")} {metric.unavailable_reason ? exclusionLabel(String(metric.unavailable_reason)) : ""}</p>
        {name === "pre_fill_decision_coverage" && <p>Coverage uses the Decision time. Open the source to check when the Decision was actually recorded.</p>}
        <p>Native currencies {historyIds(summary, "native_currencies").join(", ") || "unavailable"} · Return basis {text(summary.return_basis)}. Each eligible Cycle carries equal weight in the mean Cycle return.</p>
        <SampleList key={sampleKey} metric={metric} cycles={cycles} subjects={subjects} subjectId={subjectId} cycleActivity={cycleActivity}
          selection={sample?.key === sampleKey ? sample.selection : emptySample}
          select={selection => setSample({ key: sampleKey, selection })}
          owners={asObject(summary.decision_subject_ids)} reviewSources={asObject(summary.no_action_review_sources)}
          cutoff={historicalTime(cohort.end)} />
      </>}
    </>}
    {loaded && !ready && <Empty>Research Subject membership could not be verified for the selected cohort.</Empty>}
    {current?.status === "failed" && <ErrorNote role="alert">The cohort could not be reloaded.{current.summary && " Showing the last verified result for this scope."}</ErrorNote>}
    {current?.status === "loading" && current.summary && <p role="status">Reloading the selected cohort…</p>}
    {filtered && current && <Button disabled={current.status === "loading"} onClick={() => setAttempt(n => n + 1)}>
      {current.status === "failed" ? "Retry Cohort Read" : "Reload Cohort"}
    </Button>}
  </section>{ready && (!filtered || current?.summary) && renderMetrics(summary)}</>;
}
