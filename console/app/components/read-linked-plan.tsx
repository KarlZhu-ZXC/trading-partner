"use client";

import { useState } from "react";
import { postApi } from "../lib/api";
import { asObject } from "../lib/coerce";
import { historicalPlanVersion, historicalTime, type HistoricalPlan } from "../lib/historical-trade-plan";
import { processAnchorKey, type ProcessAnchor, type ProcessRow } from "../lib/investment-process";
import { SavedTradePlan } from "./historical-trade-plan";
import { Button, Empty } from "./ui";

export function ReadLinkedPlan({ anchor, source, instrument }: {
  anchor: Extract<ProcessAnchor, { kind: "activity" }>; source: ProcessRow; instrument: unknown;
}) {
  const [readState, setReadState] = useState<{ key: string; result: HistoricalPlan | "loading" | "failed" } | null>(null);
  const { plan_id: planId, plan_version: version, annotation_version: revision, recorded_at: recordedAt } = source;
  const subject = source.subject_id;
  const cutoff = historicalTime(recordedAt);
  if (typeof planId !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1
    || typeof subject !== "string" || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1
    || typeof instrument !== "string" || cutoff === null) return null;
  const scope = { anchor, plan_id: planId, plan_version: version, subject_id: subject, annotation_version: revision, recorded_at: recordedAt };
  const key = JSON.stringify([scope, instrument]);
  const result = readState?.key === key ? readState.result : null;
  const expected = { subjectId: subject, planId, version, cutoff };
  async function read() {
    setReadState({ key, result: "loading" });
    try {
      const { data } = await postApi<{ data: ProcessRow }>("/api/investment-process/activity-plan/read", scope);
      const actual = asObject(data.scope);
      const plan = historicalPlanVersion(data.plan, expected);
      if (!plan || plan.instrument_id !== instrument || processAnchorKey(actual.anchor) !== processAnchorKey(anchor)
        || actual.plan_id !== planId || actual.plan_version !== version || actual.subject_id !== subject
        || actual.annotation_version !== revision || historicalTime(actual.recorded_at) !== cutoff) throw new Error();
      setReadState(current => current?.key === key ? { key, result: plan } : current);
    } catch {
      setReadState(current => current?.key === key ? { key, result: "failed" } : current);
    }
  }
  if (result === "loading") return <p role="status">Reading the linked Plan version…</p>;
  if (result && result !== "failed") return <SavedTradePlan plan={result} />;
  return <>
    {result === "failed" && <Empty>The exact linked Plan version is unavailable.</Empty>}
    <Button onClick={() => void read()}>{result === "failed" ? "Retry Linked Plan" : "Read Linked Plan"}</Button>
  </>;
}
