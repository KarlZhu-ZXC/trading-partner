"use client";

import { useState } from "react";
import { useApi, listOf } from "../lib/api";
import { asRecord, textStringified as display } from "../lib/coerce";
import { boundPlanReviewPath, matchesBoundPlanReview, type MonitorPlanBinding } from "../lib/monitor-bound-plan";
import { Badge, Button, Card, DescriptionList, Disclosure, ErrorNote, LinkButton, formatDate } from "../components/ui";

type Dict = Record<string, unknown>;

export function BoundPlanReview({ binding }: { binding: MonitorPlanBinding }) {
  const [opened, setOpened] = useState(false);
  const query = useApi<{ data: Dict }>(boundPlanReviewPath(binding), { enabled: opened });
  const received = query.data?.data;
  const matched = matchesBoundPlanReview(received, binding);
  const data = matched ? received : null;
  const plan = asRecord(data?.plan), current = asRecord(data?.current_plan);
  const failed = query.error || (!query.loading && query.refreshedAt !== null && !matched);

  return <section aria-label="Bound Plan Review">
    <p>Bound Plan: {binding.planId} · v{binding.planVersion} · Research Subject {binding.subjectId}.</p>
    <Button onClick={() => { if (opened) query.refresh(); else setOpened(true); }} disabled={opened && query.loading}>
      {opened && query.loading ? "Reading Bound Plan…" : opened ? "Reload Bound Plan" : "Review Bound Plan"}
    </Button>
    {opened && <>
      <Button onClick={() => setOpened(false)}>Close Plan Review</Button>
      {failed ? <ErrorNote role="alert">This exact bound Plan is unavailable or does not match this Monitor. Reload to retry; the Monitor binding remains unchanged.</ErrorNote> : query.loading ? <p role="status">Reading the saved Plan version…</p> : data ? <Card kicker="SAVED INTENT" title={`Bound Plan · v${binding.planVersion}`}>
        <p>Read for Monitor {binding.monitorId} · v{binding.monitorVersion} at {formatDate(data.as_of)}.</p>
        {data.is_current === true ? <p>This is the current Plan version.</p> : data.current_plan === null ? <ErrorNote>No current Plan is available. The saved bound version is shown below.</ErrorNote> : <ErrorNote>The current Plan is {display(current.plan_id)} · v{display(current.version)}. This Monitor still uses the bound version shown below.</ErrorNote>}
        <DescriptionList columns={2} items={[
          { label: "Execution Instrument", value: display(plan.instrument_id) },
          { label: "Monitor Observation Instrument", value: binding.instrumentId ?? "Unavailable" },
          { label: "Saved Status", value: <Badge value={display(plan.status)} /> },
          { label: "Thesis Identity", value: display(plan.thesis_id) },
          { label: "Target / Maximum Position", value: `${display(plan.target_position_percent)}% / ${display(plan.max_position_percent)}%` },
          { label: "Risk Budget", value: `${display(plan.risk_budget_percent)}%` },
          { label: "Reference Price", value: `${display(plan.reference_price)} ${display(plan.currency)}`, detail: formatDate(plan.reference_price_at) },
          { label: "Stop Price", value: plan.stop_price == null ? "Not specified" : `${display(plan.stop_price)} ${display(plan.currency)}` },
          { label: "Valid From", value: formatDate(plan.valid_from) },
          { label: "Valid Until", value: plan.valid_until == null ? "No end specified" : formatDate(plan.valid_until) },
          { label: "Confirmed At", value: formatDate(plan.created_at) },
          { label: "Confirmed By", value: display(plan.confirmed_by) },
        ]} />
        <h4>Plan Notes</h4><p>{display(plan.notes)}</p>
        <h4>Saved Conditions</h4>
        {listOf<Dict>(plan, "conditions").length === 0 ? <p>No saved conditions.</p> : listOf<Dict>(plan, "conditions").map(condition => <Disclosure key={display(condition.condition_code)} title={`${display(condition.condition_code)} · ${display(condition.phase)} · ${display(condition.mode)}`}>
          <p>{display(condition.description)}</p>
          <DescriptionList columns={2} items={[
            { label: "Severity", value: display(condition.severity) },
            { label: "Fact Instrument", value: condition.instrument_id == null ? "Not specified" : display(condition.instrument_id) },
            { label: "Fact / Metric", value: `${display(condition.fact_type)} / ${display(condition.metric_key)}` },
            { label: "Comparison", value: `${display(condition.comparator)} ${display(condition.threshold)} ${display(condition.unit, "")}` },
            { label: "Maximum Fact Age (Seconds)", value: display(condition.max_fact_age_seconds) },
            { label: "Event After", value: formatDate(condition.event_after) },
          ]} />
        </Disclosure>)}
        <p>Reading this version does not change Monitor rules or open a Plan editor.</p>
        <LinkButton href={`/research?subject_id=${encodeURIComponent(binding.subjectId)}&section=trade-plan`}>Review Current Research</LinkButton>
      </Card> : null}
    </>}
  </section>;
}
