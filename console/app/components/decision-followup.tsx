"use client";

import { useState } from "react";
import { useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { withinCutoff } from "../lib/decision-archive";
import { historicalTime } from "../lib/historical-trade-plan";
import type { ProcessDecision, ProcessRow } from "../lib/investment-process";
import { SavedEvidenceLocation } from "../research/evidence-source-locations";
import { Badge, Button, Disclosure, Empty, ErrorNote, formatDate } from "./ui";

export function DecisionFollowup({ decision, revisions }: { decision: ProcessDecision; revisions: ProcessRow[] }) {
  const [opened, setOpened] = useState(false);
  const route = `/api/research/${encodeURIComponent(decision.subject_id)}/decisions/${encodeURIComponent(decision.decision_id)}/replay/followup`;
  const read = useApi<{ data: ProcessRow }>(route, { enabled: opened });
  const data = read.data?.data;
  const targets = new Map<string, string>();
  for (const rev of revisions) {
    if (!Array.isArray(rev.assumptions)) continue;
    for (const item of rev.assumptions) {
      if (rev.revision_id && item.assumption_id) targets.set(
        JSON.stringify([rev.revision_id, item.assumption_id]), text(item.statement),
      );
    }
  }
  const valid = data && read.dataRoute === route && data.subject_id === decision.subject_id && data.decision_id === decision.decision_id
    && historicalTime(data.cutoff) === historicalTime(decision.decided_at) && withinCutoff(data.cutoff, data.as_of)
    && ["COMPLETE", "PARTIAL", "UNAVAILABLE", "NOT_APPLICABLE"].includes(String(data.coverage))
    && Array.isArray(data.changes) && data.changes.every((row: ProcessRow) => {
      const ref = asObject(row.source), snap = row.source_snapshot && asObject(row.source_snapshot);
      const at = row.confirmed_at, seen = row.source_reviewed_as_of ?? at;
      if (!targets.has(JSON.stringify([row.thesis_revision_id, row.assumption_id])) || !["ACTIVE", "RETRACTED"].includes(String(row.state))
        || !withinCutoff(at, data.as_of) || withinCutoff(at, data.cutoff) || !ref.source_id) return false;
      if (snap == null) return true;
      const source = asObject(asObject(snap).source);
      return ["kind", "source_id", "monitor_id", "rule_code"].every(key => (ref[key] ?? null) === (source[key] ?? null))
        && withinCutoff(seen, at) && withinCutoff(asObject(snap).recorded_at, seen)
        && (asObject(snap).fact_at === null || withinCutoff(asObject(snap).fact_at, seen));
    });
  const history = new Map<string, string[]>();
  if (valid) {
    for (const row of data.changes as ProcessRow[]) {
      const key = JSON.stringify([row.thesis_revision_id, row.assumption_id]);
      const stance = row.stance === "supports" ? "支持" : row.stance === "contradicts" ? "反证" : "不确定";
      const point = row.state === "RETRACTED" ? "撤回关联" : stance;
      const events = history.get(key) ?? [];
      events.push(point + (row.source_snapshot ? "" : "（来源待核实）"));
      history.set(key, events);
    }
  }
  return <Disclosure title="Later Evidence for Original Assumptions" variant="compact">
    {!opened ? <Button onClick={() => setOpened(true)}>Read Later Evidence</Button> : read.loading ? <p role="status">Reading later confirmations…</p>
      : !valid || read.error ? <><ErrorNote>Later evidence could not be verified for these assumptions.</ErrorNote><Button onClick={read.refresh}>Retry Later Evidence</Button></>
      : <section aria-label="Later Assumption Changes">
        <p>After {formatDate(data.cutoff)} through {formatDate(data.as_of)} · <Badge value={text(data.coverage)} /></p>
        {history.size > 0 && <section aria-label="原假设的证据变更">
          <h4>原假设的证据变更</h4>
          <p>按确认时间排列本次可见的证据关联。撤回只影响对应的关联，假设本身需单独审阅。</p>
          {Array.from(history, ([key, events]) => <p key={key}><strong>{targets.get(key)}</strong> · {events.join(" → ")}</p>)}
        </section>}
        {(data.changes as ProcessRow[]).length === 0 && <Empty>{data.coverage === "COMPLETE" ? "No later confirmation was recorded for these original assumptions in this read." : "No verified later confirmation in the available history."}</Empty>}
        {(data.changes as ProcessRow[]).map(row => {
          const snap = asObject(row.source_snapshot), source = asObject(row.source);
          const readable = Boolean(row.source_snapshot && row.source_locator && row.source_reviewed_as_of)
            && withinCutoff(row.source_reviewed_as_of, row.confirmed_at)
            && typeof source.kind === "string" && typeof source.source_id === "string";
          return <article key={`${row.impact_id}:${row.version}`}>
            <strong>{row.state === "RETRACTED" ? "Retracted" : text(row.stance)} · v{text(row.version)}</strong>
            <p>Confirmed {formatDate(row.confirmed_at)} by {text(row.confirmed_by)} · {text(row.thesis_revision_id)} / {text(row.assumption_id)}</p>
            <p>{text(row.rationale)}</p>
            <p>{text(source.kind)} · {[source.source_id, source.monitor_id, source.rule_code].filter(Boolean).join(" / ")}</p>
            {row.source_snapshot ? <p>{text(snap.title)} · {text(snap.origin)} · Fact {formatDate(snap.fact_at)} · Recorded {formatDate(snap.recorded_at)}</p>
              : <p>Source metadata at confirmation is unavailable.</p>}
            {readable && <SavedEvidenceLocation subjectId={decision.subject_id} source={{
              kind: String(source.kind), source_id: String(source.source_id),
              monitor_id: typeof source.monitor_id === "string" ? source.monitor_id : null,
              rule_code: typeof source.rule_code === "string" ? source.rule_code : null,
            }} locator={row.source_locator} asOf={row.source_reviewed_as_of} />}
          </article>;
        })}
        {data.coverage === "PARTIAL" && <p>Some original sources or history are missing. This read includes up to 50 matching changes from 500 saved confirmations.</p>}
      </section>}
  </Disclosure>;
}
