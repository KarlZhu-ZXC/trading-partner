"use client";

import { displayCode } from "../lib/display-code";
import { DescriptionList, Disclosure } from "../components/ui";
import { asObject, textDash as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import type { SourceReadRef } from "../lib/research-source-reader";
import { EvidenceSourceReader } from "./evidence-source-reader";

export function replaySourceIdentity(value: unknown): string {
  const source = asObject(value);
  return [source.kind, source.source_id, source.monitor_id, source.rule_code].filter(Boolean).join(" · ");
}

function replaySourceRef(value: unknown): SourceReadRef | null {
  const { kind, source_id, monitor_id, rule_code } = asObject(value);
  if (typeof kind !== "string" || typeof source_id !== "string" || !source_id) return null;
  return {
    kind, source_id,
    monitor_id: typeof monitor_id === "string" ? monitor_id : null,
    rule_code: typeof rule_code === "string" ? rule_code : null,
  };
}

export function ReplayQuestionSource({ reference, subjectId, reviewedAt }: {
  reference: unknown; subjectId: string; reviewedAt: string;
}) {
  const source = replaySourceRef(reference);
  return source && <div>
    <p>{replaySourceIdentity(source)}</p>
    <EvidenceSourceReader subjectId={subjectId} source={source} asOf={reviewedAt} showLocations={false} />
  </div>;
}

export function ReplaySource({ row, subjectId, cutoff }: {
  row: Record<string, unknown>; subjectId: string; cutoff: unknown;
}) {
  const source = replaySourceRef(row.source);
  const limit = historicalTime(cutoff), recorded = historicalTime(row.recorded_at);
  const fact = historicalTime(row.fact_at);
  const visible = typeof cutoff === "string" && limit !== null && recorded !== null && recorded <= limit
    && (row.fact_at == null || (fact !== null && fact <= limit));
  if (!visible || !source) return null;
  return <Disclosure title={text(row.title)} variant="compact">
    <DescriptionList items={[
      { label: "对应来源", value: replaySourceIdentity(row.source) },
      { label: "来源", value: displayCode(row.origin) },
      { label: "事实时间", value: text(row.fact_at) },
      { label: "记录时间", value: text(row.recorded_at) },
    ]} />
    <EvidenceSourceReader subjectId={subjectId} asOf={cutoff} showLocations={false} source={source} />
  </Disclosure>;
}
