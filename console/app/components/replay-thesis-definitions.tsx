import { displayCode } from "../lib/display-code";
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
      {item.status == null ? <p>历史状态不可用</p> : <Badge value={text(item.status)} />}
      <small>{text(item.assumption_id)} · 已确认 {formatDate(item.confirmed_at)}</small>
      {Boolean(item.basis || item.falsifiability) && <DescriptionList items={[
        { label: "依据", value: text(item.basis) },
        { label: "可证伪性", value: text(item.falsifiability) },
      ]} />}
    </div>)}
    {invalidations.length > 0 && <Disclosure title="历史失效条件" variant="compact">
      {invalidations.map(item => <DescriptionList key={text(item.invalidation_id)} items={[
        { label: "条件", value: text(item.description) },
        { label: "可观测", value: text(item.observable) },
        { label: "严重程度", value: displayCode(item.severity) },
        { label: "已确认", value: formatDate(item.confirmed_at) },
      ]} />)}
    </Disclosure>}
  </>;
}
