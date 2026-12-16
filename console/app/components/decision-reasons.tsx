"use client";

import { useState } from "react";
import { useApi } from "../lib/api";
import { matchesExecutionDecision } from "../lib/execution-review";
import { historicalTime } from "../lib/historical-trade-plan";
import { Button, Disclosure, formatDate } from "./ui";

type Decision = { decision_id: string; recorded_at: string; decided_at?: string };
type Row = Record<string, unknown>;

function Rationale({ subject, decision, label }: { subject: string; decision: Decision; label: string }) {
  const route = `/api/research/${encodeURIComponent(subject)}/decisions/${encodeURIComponent(decision.decision_id)}/replay`;
  const read = useApi<{ data: Row }>(route);
  const row = read.dataRoute === route ? read.data?.data : null;
  if (read.loading) return <p role="status">正在读取{label}…</p>;
  if (!row || read.error || !matchesExecutionDecision(row, subject, decision.decision_id)
      || historicalTime(row.recorded_at) !== historicalTime(decision.recorded_at)
      || (decision.decided_at && historicalTime(row.cutoff) !== historicalTime(decision.decided_at))) {
    return <Button size="sm" onClick={read.refresh}>无法核实{label}，重试</Button>;
  }
  return <div><strong>{label} · {formatDate(row.recorded_at)}</strong>
    <p>{String(row.rationale)}</p></div>;
}

export function DecisionReasons({ subject, current, prior }: {
  subject: string; current: Decision; prior?: Decision;
}) {
  const [opened, setOpened] = useState(false);
  return <Disclosure title={prior ? "对照两版理由" : "查看原等待理由"} variant="compact" onToggle={setOpened}>
    {opened && <>
      {prior && <Rationale subject={subject} decision={prior} label="上一版" />}
      <Rationale subject={subject} decision={current} label={prior ? "本版" : "原判断"} />
    </>}
  </Disclosure>;
}
