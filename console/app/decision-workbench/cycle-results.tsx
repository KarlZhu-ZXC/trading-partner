"use client";

import { closedCyclePnl } from "../lib/journal-cycle-pnl";
import { upper } from "./journal-filters";

export function CyclePnlTotals({ pnl, includeGross = false }: { pnl: ReturnType<typeof closedCyclePnl>; includeGross?: boolean }) {
  const amounts = pnl.amounts.filter(row => includeGross || row.basis === "net");
  if (!amounts.length) return <small>Unavailable</small>;
  return <div>{amounts.map(row => <div key={`${row.currency}-${row.basis}`}>
    <strong>{row.amount} {row.currency}</strong>
    <small className="table-sub">{row.basis === "net" ? "Net" : "Before fees"} · {row.count} / {pnl.closed} closed</small>
  </div>)}</div>;
}

export function cycleStatusTone(value: unknown): "good" | "bad" | "neutral" {
  const status = upper(value);
  if (status === "OPEN") return "good";
  if (status === "UNRESOLVED") return "bad";
  return "neutral";
}

export function cycleQualityTone(value: unknown): "good" | "warn" | "neutral" {
  const quality = upper(value);
  if (quality === "COMPLETE") return "good";
  if (quality === "INCOMPLETE") return "warn";
  return "neutral";
}
