"use client";

import { useState } from "react";
import { postApi } from "../lib/api";
import { asObject } from "../lib/coerce";
import { historicalPlanVersion, historicalTime, type HistoricalPlan } from "../lib/historical-trade-plan";
import { processAnchorKey, type ProcessAnchor, type ProcessRow } from "../lib/investment-process";
import { SavedTradePlan } from "./historical-trade-plan";
import { Button, Empty } from "./ui";

export function ReadLinkedPlan({ anchor, source, instrument, filled }: {
  filled?: bigint | null;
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
  if (result === "loading") return <p role="status">正在阅读关联的计划版本…</p>;
  if (result && result !== "failed") {
    const created = historicalTime(result.created_at);
    const reference = historicalTime(result.reference_price_at);
    return <>
      {filled !== undefined && <p>{filled == null || created == null || reference == null
        ? "无法核实成交时是否已有这版计划。"
        : created > filled || reference > filled
          ? "该计划版本或参考价晚于本次成交，仅供事后复盘。"
          : "成交时已记录该计划版本和参考价。是否按计划执行仍需核对。"}</p>}
      <SavedTradePlan plan={result} />
    </>;
  }
  return <>
    {result === "failed" && <Empty>无法获取确切关联的交易计划版本。</Empty>}
    <Button onClick={() => void read()}>{result === "failed" ? "重试关联计划" : "阅读关联计划"}</Button>
  </>;
}
