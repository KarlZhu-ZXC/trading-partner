import { historicalTime } from "./historical-trade-plan.ts";
import { activityKey } from "./execution-review.ts";
import { hasDateLabelTimes } from "./chart-research-context.ts";
import type { InteractiveTechnicalScene } from "../components/interactive-technical-chart";
import type { ProcessActivity, ProcessDecision } from "./investment-process.ts";

export type ReplayWindow = "cutoff" | "followup";
export type ArchiveScope = { subject_id: string; decision_id: string; instrument_id: string; window: ReplayWindow; library: "subject" | "instrument"; offset: number; journal_id: string | null; through: string };
export type DayMarker = { timestamp: string; label: string };
const timeZones: Record<string, string> = { US: "America/New_York", A_SHARE: "Asia/Shanghai", CN: "Asia/Shanghai", HK: "Asia/Hong_Kong", KR: "Asia/Seoul" };

export function withinCutoff(at: unknown, cutoff: unknown) {
  const event = historicalTime(at), limit = historicalTime(cutoff);
  return event !== null && limit !== null && event <= limit;
}

export function sameArchive(value: unknown, expected: ArchiveScope) {
  if (!value || typeof value !== "object") return false;
  const scope = value as ArchiveScope;
  const { through, ...rest } = expected;
  return historicalTime(through) !== null && historicalTime(scope.through) === historicalTime(through)
    && Object.keys(rest).every(key => scope[key as keyof typeof rest] === rest[key as keyof typeof rest]);
}

/** An execution price never enters a chart's price scale. Only unambiguous trading days are located. */
export function archiveEvents(scene: InteractiveTechnicalScene, decision: ProcessDecision, fills: ProcessActivity[], window: ReplayWindow, savedCutoff: string | null) {
  const events: { key: string; label: string; time: unknown; instrument: unknown; price: string | null }[] = [];
  if (window === "followup" || withinCutoff(decision.recorded_at, decision.decided_at)) events.push({
    key: decision.decision_id, label: "Decision", time: decision.decided_at, instrument: decision.primary_instrument_id, price: null,
  });
  if (window === "followup") {
    const seen = new Set<string>();
    for (const fill of fills) {
      const key = activityKey(fill.identity), tx = fill.transaction, link = fill.annotation;
      if (!key || seen.has(key) || !tx || activityKey(tx) !== key || String(tx.kind).toLowerCase() !== "trade" || link?.status !== "LINKED_DECISION_PLAN"
        || link.subject_id !== decision.subject_id || link.decision_id !== decision.decision_id || tx.instrument_id !== decision.primary_instrument_id) continue;
      seen.add(key);
      events.push({ key, label: String(tx.side ?? "Fill").toUpperCase(), time: tx.occurred_at, instrument: tx.instrument_id,
        price: typeof tx.price === "string" && typeof tx.currency === "string" ? `${tx.price} ${tx.currency}` : null });
    }
  }
  return locateTradingDays(scene, events, savedCutoff);
}

export function locateTradingDays<T extends { label: string; time: unknown; instrument: unknown }>(
  scene: InteractiveTechnicalScene, events: T[], savedCutoff: string | null,
) {
  const frame = scene.timeframes.find(row => row.interval === scene.bars_interval);
  const zone = timeZones[scene.instrument_id.split(":")[1]];
  const unavailable = scene.bars_interval !== "1d" ? "Weekly bars cannot locate a trading day."
    : !zone || !frame || hasDateLabelTimes(frame) ? "The exchange date or bar-time convention is unverified." : null;
  const calendar = new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  const day = (at: Date) => {
    const parts = Object.fromEntries(calendar.formatToParts(at).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const days = new Map<string, string | null>();
  for (const bar of scene.bars) {
    if (!withinCutoff(bar.timestamp, savedCutoff ?? scene.as_of)) continue;
    const at = new Date(bar.timestamp), date = day(at);
    // Midnight UTC for a western exchange can be a date label, not an exchange-time instant.
    const ambiguous = at.toISOString().endsWith("T00:00:00.000Z") && at.toISOString().slice(0, 10) !== date;
    days.set(date, days.has(date) || ambiguous ? null : bar.timestamp);
  }
  const byBar = new Map<string, string[]>();
  const rows = events.map(event => {
    const valid = historicalTime(event.time) !== null;
    const date = valid ? day(new Date(String(event.time))) : null;
    const timestamp = date === null ? null : days.get(date);
    const gap = unavailable ?? (event.instrument !== scene.instrument_id ? "Different instrument."
      : !valid ? "Event time unavailable." : !withinCutoff(event.time, savedCutoff ?? scene.as_of) ? "After the saved chart period."
      : !timestamp ? "No unambiguous bar for this trading day." : null);
    if (!gap && timestamp) byBar.set(timestamp, [...(byBar.get(timestamp) ?? []), event.label]);
    return { ...event, date, gap, barAt: gap ? null : timestamp ?? null };
  });
  const markers: DayMarker[] = [...byBar].map(([timestamp, labels]) => ({
    timestamp, label: [...new Set(labels)].map(label => { const count = labels.filter(value => value === label).length; return count > 1 ? `${label} ×${count}` : label; }).join(" · "),
  }));
  return { markers, rows };
}
