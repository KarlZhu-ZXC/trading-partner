import { listOf } from "../lib/api";
import { textDash as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { Badge, DescriptionList, Disclosure, formatDate } from "./ui";

type Row = Record<string, unknown>;

export function ReplayThesisDefinitions({ revision, cutoff }: { revision: Row; cutoff: unknown }) {
  const decisionTime = historicalTime(cutoff);
  const revisionTime = historicalTime(revision.confirmed_at);
  const invalidations = listOf<Row>(revision, "invalidations").filter(item => {
    const at = historicalTime(item.confirmed_at);
    return at !== null && revisionTime !== null && decisionTime !== null
      && revisionTime <= at && at <= decisionTime;
  });
  return <>
    {listOf<Row>(revision, "assumptions").map(item => <div key={text(item.assumption_id)}>
      <p>{text(item.statement)}</p>
      {item.status == null ? <p>Historical status unavailable</p> : <Badge value={text(item.status)} />}
      <small>{text(item.assumption_id)} · Confirmed {formatDate(item.confirmed_at)}</small>
      {Boolean(item.basis || item.falsifiability) && <DescriptionList items={[
        { label: "Basis", value: text(item.basis) },
        { label: "Falsifiability", value: text(item.falsifiability) },
      ]} />}
    </div>)}
    {invalidations.length > 0 && <Disclosure title="Historical Invalidation Conditions" variant="compact">
      {invalidations.map(item => <DescriptionList key={text(item.invalidation_id)} items={[
        { label: "Condition", value: text(item.description) },
        { label: "Observable", value: text(item.observable) },
        { label: "Severity", value: text(item.severity).toUpperCase() },
        { label: "Confirmed", value: formatDate(item.confirmed_at) },
      ]} />)}
    </Disclosure>}
  </>;
}
