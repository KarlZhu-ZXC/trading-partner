"use client";

import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { historicalPlanVersion, historicalTime, type HistoricalPlan } from "../lib/historical-trade-plan";
import type { SavedItem } from "../lib/saved-workspace";
import { SavedTradePlan } from "./historical-trade-plan";
import { Button, Disclosure, ErrorNote } from "./ui";

function priceKey(value: unknown) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return whole.replace(/^0+(?=\d)/, "") + "." + fraction.replace(/0+$/, "");
}

export function WorkspacePlan({ item }: { item: SavedItem }) {
  const [result, setResult] = useState<HistoricalPlan | "loading" | "failed" | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function read() {
    const { subject_id, instrument_id, version, ref, at, source_at } = item;
    const created = historicalTime(at), reference = historicalTime(source_at);
    if (!subject_id || !instrument_id || !version || created === null || reference === null) {
      setResult("failed");
      return;
    }
    const request = new AbortController();
    active.current = request;
    setResult("loading");
    try {
      const { data } = await postApi<{ data: unknown }>("/api/workspace/plan/read", {
        subject_id, instrument_id, plan_id: ref, version, created_at: at, reference_price_at: source_at,
      }, { signal: request.signal });
      if (request.signal.aborted) return;
      const plan = historicalPlanVersion(data, {
        subjectId: subject_id, planId: ref, version, cutoff: created > reference ? created : reference,
      });
      if (!plan || plan.instrument_id !== instrument_id || historicalTime(plan.created_at) !== created ||
          historicalTime(plan.reference_price_at) !== reference || plan.currency !== item.currency ||
          plan.status !== item.status || priceKey(plan.reference_price) !== priceKey(item.price)) {
        setResult("failed");
        return;
      }
      setResult(plan);
    } catch {
      if (!request.signal.aborted) setResult("failed");
    }
  }

  return <Disclosure title={`查看交易计划 v${item.version}`} onToggle={open => {
    if (open) void read();
    else { active.current?.abort(); setResult(null); }
  }}>
    {result === "loading" && <p role="status">正在核对计划版本…</p>}
    {result === "failed" && <ErrorNote role="alert">无法核对该版计划，请重新搜索或重试。
      <Button size="sm" onClick={() => void read()}>重试读取</Button>
    </ErrorNote>}
    {result && typeof result === "object" && <SavedTradePlan plan={result} />}
  </Disclosure>;
}
