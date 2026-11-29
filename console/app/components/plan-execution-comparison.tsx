"use client";

import { useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { historicalTime, type HistoricalPlanResult } from "../lib/historical-trade-plan";
import { processAnchorKey, type ProcessActivity, type ProcessDecision } from "../lib/investment-process";
import { comparePlanExecution } from "../lib/plan-execution-comparison";
import { CitedReviewActions } from "./original-period-review";
import { useAccountLabel } from "./account-aliases";
import { Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, Paginator, formatDate } from "./ui";

type Revision = { plan_id: string; subject_id: string; version: number; status: string; instrument_id: string; confirmed_by: string; created_at: string; notes: string; proposed_by?: string | null; proposal_reason?: string | null };
type VersionPage = { versions: Revision[]; has_more: boolean };

function PlanChanges({ decision }: { decision: ProcessDecision }) {
  const readTime = useRef<string | null>(null);
  const [after, setAfter] = useState<number | null>(null);
  const [page, setPage] = useState<VersionPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const bound = decision.trade_plan_version!;
  useEffect(() => {
    setPage(null); setFailed(false);
    if (after === null) return;
    const controller = new AbortController();
    const anchor = { kind: "decision", subject_id: decision.subject_id, decision_id: decision.decision_id };
    const asOf = readTime.current;
    const scope = { anchor, plan_id: decision.trade_plan_id, bound_version: bound, after_version: after,
      ...(asOf === null ? {} : { as_of: asOf }) };
    void authenticatedFetch("/api/investment-process/plan-history/read", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope) }).then(async response => {
      if (!response.ok) throw new Error();
      const result = (await response.json()).data, selected = result?.scope;
      const cutoff = historicalTime(result?.cutoff), readAt = historicalTime(result?.as_of);
      if (!selected || processAnchorKey(selected.anchor) !== processAnchorKey(anchor) || selected.plan_id !== scope.plan_id
        || selected.bound_version !== bound || selected.after_version !== after || cutoff === null || cutoff !== historicalTime(decision.decided_at)
        || readAt === null || readAt < cutoff || (asOf !== null && readAt !== historicalTime(asOf))
        || !Array.isArray(result.versions) || result.versions.length > 10
        || typeof result.has_more !== "boolean" || (result.has_more && result.versions.length !== 10)
        || !result.versions.every((row: Revision, i: number) => {
          const recorded = historicalTime(row?.created_at);
          return row?.subject_id === anchor.subject_id && row.plan_id === scope.plan_id && row.version === after + i + 1
            && recorded !== null && recorded <= readAt && typeof row.notes === "string" && typeof row.instrument_id === "string"
            && ["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"].includes(row.status) && ["user", "external_agent"].includes(row.confirmed_by)
            && (row.proposal_reason == null || (typeof row.proposal_reason === "string" && typeof row.proposed_by === "string"));
        })) throw new Error();
      if (!controller.signal.aborted) {
        readTime.current = result.as_of;
        setPage(result);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [after, bound, decision, retry]);
  if (after === null) return <Button onClick={() => setAfter(bound)}>Read Later Plan Versions</Button>;
  return <section aria-label="Later Plan Versions"><h4>Later Plan Versions</h4>
    {failed && <><ErrorNote>Version history could not be verified. The original Plan comparison is still available.</ErrorNote><Button onClick={() => setRetry(value => value + 1)}>Retry Version History</Button></>}
    {!failed && !page && <p role="status">Reading this Plan’s version history…</p>}
    {page?.versions.length === 0 && <Empty>No subsequent version is recorded for this Plan.</Empty>}
    {page?.versions.map(row => <article key={row.version}><strong>v{row.version} · {row.status}</strong>
      <p>{formatDate(row.created_at)} · {historicalTime(row.created_at)! > historicalTime(decision.decided_at)! ? "Recorded after the Decision" : "Already recorded by the Decision time"} · {row.confirmed_by} · {row.instrument_id}</p>
      <p>{row.proposal_reason && row.proposal_reason !== "Trade Plan version proposed from the local Research workspace"
        ? `Proposal reason (${row.proposed_by}) · ${row.proposal_reason}` : "No specific change reason recorded."}</p>
      <CitedReviewActions rationale={row.proposal_reason} cutoff={row.created_at} />
      <p>Saved version notes · {row.notes}</p></article>)}
    {page && (after > bound || page.has_more) && <Paginator offset={after - bound} step={10} hasMore={page.has_more} onOffsetChange={offset => { setPage(null); setAfter(bound + offset); }} />}
    <Button onClick={() => { readTime.current = null; setAfter(null); }}>Close Version History</Button>
  </section>;
}

export function PlanExecutionComparison({ decision, original, activities, complete }: {
  decision: ProcessDecision; original: HistoricalPlanResult; activities: ProcessActivity[]; complete: boolean;
}) {
  const label = useAccountLabel();
  const [offset, setOffset] = useState(0);
  const [excludedOffset, setExcludedOffset] = useState(0);
  const comparison = comparePlanExecution(decision, original, activities, complete);
  const plan = original.status === "COMPLETE" ? original.plan : null;
  const start = Math.min(offset, Math.floor(Math.max(0, comparison.rows.length - 1) / 6) * 6);
  const excludedStart = Math.min(excludedOffset, Math.floor(Math.max(0, comparison.excluded - 1) / 6) * 6);
  return <Disclosure title="Plan and Actual Execution" variant="compact">
    <section aria-label="Execution Comparison">
      <p>{comparison.complete ? "All saved links in this read were checked." : "Some linked records are missing or could not be checked."} {comparison.rows.length} comparable fill records · {comparison.excluded} excluded from this comparison.</p>
      <h4>Original Intent</h4>
      <DescriptionList columns={2} items={[
        { label: "Decision Direction", value: decision.decision_type },
        { label: "Bound Plan", value: plan ? `${plan.plan_id} · v${plan.version}` : original.status === "NOT_APPLICABLE" ? "No Plan bound" : "Unavailable" },
        { label: "Original Plan Reference", value: plan ? `${plan.reference_price} ${plan.currency} · ${plan.reference_price_at}` : "Unavailable" },
        { label: "Original Plan Valid From", value: plan?.valid_from ?? "Unavailable" },
        { label: "Original Plan Valid Until", value: plan ? plan.valid_until ?? "No end date recorded" : "Unavailable" },
        { label: "Planned Position", value: plan ? `${plan.target_position_percent}% target · ${plan.max_position_percent}% maximum` : "Unavailable" },
        { label: "Position Comparison", value: plan ? "Unknown · No verified position denominator at the fill time." : "Not applicable" },
        { label: "Holding Duration", value: "Unknown · A Plan’s validity window gives no actual holding period." },
      ]} />
      {plan && <><Disclosure title="Entry, Scaling and Exit Conditions" variant="compact">
        {plan.conditions.map(condition => <p key={condition.condition_code}>{condition.phase} · {condition.description} · Outcome unknown from linked fills alone.</p>)}
        {plan.conditions.length === 0 && <Empty>No conditions in this version.</Empty>}
        </Disclosure><PlanChanges key={decision.decision_id} decision={decision} /></>}
      <h4>Observed Units by Account</h4>
      {comparison.groups.length === 0 && <Empty>No comparable units in this read.</Empty>}
      {comparison.groups.map(group => <p key={JSON.stringify([group.provider, group.account, group.instrument, group.currency, group.side])}>
        {label({ provider: group.provider, account_ref: group.account })} · {group.provider} · {group.instrument} · {group.currency} · {group.side} · {group.units ?? "Unknown"} observed units · {group.fills} {group.fills === 1 ? "fill" : "fills"}
        {group.missing > 0 && ` · quantity unavailable for ${group.missing}`}
      </p>)}
      <h4>Fill Comparisons</h4>
      {plan && <p>Positive price differences indicate less favorable fills relative to the saved Plan reference. Fees and market slippage are separate.</p>}
      {comparison.rows.slice(start, start + 6).map(({ activity, direction, window, price }) => {
        const fill = activity.transaction!;
        return <article key={processAnchorKey(activity.identity)}><strong>{label(activity.identity)} · {activity.identity.provider_transaction_id}</strong>
          <p>{typeof fill.occurred_at === "string" && historicalTime(fill.occurred_at) !== null
            ? <time dateTime={fill.occurred_at}>{fill.occurred_at}</time> : "Fill time unavailable"} · {String(fill.side).toUpperCase()} {String(fill.quantity ?? "unknown units")} @ {String(fill.price ?? "unknown price")} {String(fill.currency)} · Fees {String(fill.fees ?? "unknown")}</p>
          <p>Direction · <Badge value={direction.status} /> {direction.reason}</p>
          <p>Original Plan window · <Badge value={window.status} /> {window.reason}</p>
          {plan && <p>Price Difference vs Plan · {"reason" in price ? `Unknown · ${price.reason}`
            : `${price.amount} ${String(fill.currency)} per unit · ${price.basisPoints} bps`}</p>}
          <p>Execution note · {typeof activity.annotation?.note === "string" ? activity.annotation.note : "No explanation recorded."}</p>
        </article>;
      })}
      {comparison.rows.length > 6 && <Paginator offset={start} step={6} hasMore={start + 6 < comparison.rows.length} onOffsetChange={setOffset} />}
      {comparison.excluded > 0 && <Disclosure title="Excluded Activities" variant="compact">
        <ul>{comparison.exclusions.slice(excludedStart, excludedStart + 6).map(({ identity, reason }, index) =>
          <li key={excludedStart + index}>{identity
            ? `${label(identity)} · ${identity.provider} · ${identity.provider_transaction_id}`
            : "Unverified activity"} · {reason}</li>)}</ul>
        {comparison.excluded > 6 && <Paginator offset={excludedStart} step={6}
          hasMore={excludedStart + 6 < comparison.excluded} onOffsetChange={setExcludedOffset} />}
      </Disclosure>}
    </section>
  </Disclosure>;
}
