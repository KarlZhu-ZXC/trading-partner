import { DescriptionList, Disclosure, Empty, ErrorNote } from "./ui";
import { historicalTradePlan, type HistoricalPlan } from "../lib/historical-trade-plan";

export function HistoricalTradePlan({ replay, subjectId, decisionId }: { replay: unknown; subjectId: string; decisionId: string }) {
  const result = historicalTradePlan(replay, { subjectId, decisionId });
  return <section aria-label="Historical Trade Plan"><h3>Historical Trade Plan</h3>
    {result.status === "NOT_APPLICABLE" ? <Empty>This Decision did not bind a Trade Plan version.</Empty> : result.status === "UNAVAILABLE" ? <ErrorNote>
      {result.reason === "LEGACY" ? "This replay does not include historical Trade Plan coverage." : result.reason === "MISSING" ? "The exact Trade Plan version bound to this Decision is unavailable." : "The historical Trade Plan could not be verified against this Decision, Research Subject and cutoff."}
      {" "}The Decision remains available. No current Plan is substituted.
    </ErrorNote> : <SavedTradePlan plan={result.plan} />}
  </section>;
}

export function SavedTradePlan({ plan }: { plan: HistoricalPlan }) {
  return <>
    <p>Status, validity dates and conditions describe the saved intent at this version.</p>
    <DescriptionList columns={2} items={[
      { label: "Original Plan", value: `${plan.plan_id} · v${plan.version}` },
      { label: "Saved Status", value: plan.status },
      { label: "Research Subject", value: plan.subject_id }, { label: "Original Thesis", value: plan.thesis_id },
      { label: "Instrument", value: plan.instrument_id }, { label: "Currency", value: plan.currency },
      { label: "Target Position", value: `${plan.target_position_percent}%` },
      { label: "Maximum Position", value: `${plan.max_position_percent}%` },
      { label: "Risk Budget", value: `${plan.risk_budget_percent}%` },
      { label: "Stop Price", value: plan.stop_price === null ? "Not recorded" : `${plan.stop_price} ${plan.currency}` },
      { label: "Saved Reference Price", value: `${plan.reference_price} ${plan.currency}` },
      { label: "Reference Price At", value: plan.reference_price_at },
      { label: "Saved Valid From", value: plan.valid_from }, { label: "Saved Valid Until", value: plan.valid_until ?? "No end date recorded" },
      { label: "Confirmed By", value: plan.confirmed_by }, { label: "Version Created At", value: plan.created_at },
    ]} />
    <p>The reference price is the saved Plan input at the time shown. This record does not establish a provider, adjustment basis, current quote, share count or cash amount.</p>
    <Disclosure title="Original Plan Notes"><p>{plan.notes}</p></Disclosure>
    <section aria-label="Historical Plan Conditions"><h4>Saved Conditions</h4>
      {plan.conditions.length === 0 ? <Empty>No conditions were recorded in this version.</Empty> : plan.conditions.map(condition => <Disclosure key={condition.condition_code} title={condition.description} description={`${condition.phase} · ${condition.mode} · ${condition.severity}`}>
        <DescriptionList columns={2} items={[
          { label: "Condition", value: condition.condition_code },
          ...(condition.mode === "MANUAL" ? [{ label: "Evaluation", value: "Manual review was required; no historical outcome is inferred." }] : [
            { label: "Fact Type", value: condition.fact_type }, { label: "Metric", value: condition.metric_key },
            { label: "Comparison", value: condition.comparator }, { label: "Threshold", value: condition.threshold ?? "Not applicable" },
            { label: "Unit", value: condition.unit?.trim() ? condition.unit : "Not recorded" }, { label: "Instrument", value: condition.instrument_id ?? "Not recorded" },
            { label: "Maximum Fact Age", value: `${condition.max_fact_age_seconds} seconds` },
            { label: "Event After", value: condition.event_after ?? "Not recorded" },
          ]),
        ]} />
      </Disclosure>)}
    </section>
  </>;
}
