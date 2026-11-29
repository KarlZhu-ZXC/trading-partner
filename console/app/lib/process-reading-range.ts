import { processAnchorKey, type ProcessAnchor } from "./investment-process.ts";
import { historicalTime } from "./historical-trade-plan.ts";

export type RangeSort = "newest" | "oldest";
type Scope = { subject_id: string; subjects: string[]; instruments: string[]; sort: RangeSort };
export type ExecutionPeriod = "ALL" | "30D" | "90D" | "YTD" | "CUSTOM";
export type ReadingScope = Scope & (
  { mode: "notes"; search: string } |
  { mode: "execution"; accounts: string[]; classifications: string[]; period: ExecutionPeriod; start: string; end: string }
);
export type ReadingItem = { anchor: ProcessAnchor; at: unknown };
export type ReadingRange = { session_id: string; scope: ReadingScope; anchors: ProcessAnchor[] };
export const READING_SECTIONS = ["basis", "decision", "execution", "reviews"] as const;
export type ReadingSection = typeof READING_SECTIONS[number];
export type ReadingCursor = { id: string; index: number; section: ReadingSection };
export const MAX_READING_ITEMS = 500;
export const isSessionId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{32}$/u.test(value);

export function readingScopeKey(scope: ReadingScope): string {
  return JSON.stringify([scope.mode, scope.subject_id, [...scope.subjects].sort(), [...scope.instruments].sort(), scope.sort,
    ...(scope.mode === "notes" ? [scope.search] : [[...scope.accounts].sort(), [...scope.classifications].sort(), scope.period, scope.start, scope.end])]);
}

export function orderedRange(items: ReadingItem[], sort: RangeSort) {
  const unique = new Map<string, {anchor: ProcessAnchor; at: bigint | null}>();
  for (const item of items) {
    const key = processAnchorKey(item.anchor);
    if (key && !unique.has(key)) unique.set(key, { anchor: item.anchor, at: historicalTime(item.at) });
  }
  const ordered = [...unique].sort(([aKey, a], [bKey, b]) => {
    if (a.at === null && b.at !== null) return 1;
    if (a.at !== null && b.at === null) return -1;
    if (a.at !== null && b.at !== null && a.at !== b.at) return (a.at > b.at ? 1 : -1) * (sort === "newest" ? -1 : 1);
    return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
  });
  return { anchors: ordered.slice(0, MAX_READING_ITEMS).map(([, item]) => item.anchor), total: ordered.length };
}

const ids = (value: unknown) => Array.isArray(value) && value.length <= 100 && value.every(id => typeof id === "string" && id.length > 0 && id.length <= 128);
export function matchesRange(value: unknown, id: string, mode: ReadingScope["mode"]): value is ReadingRange {
  if (!value || typeof value !== "object" || !isSessionId(id)) return false;
  const range = value as ReadingRange, s = range.scope;
  if (range.session_id !== id || !s || s.mode !== mode || !["newest", "oldest"].includes(s.sort)
    || typeof s.subject_id !== "string" || !ids(s.subjects) || !ids(s.instruments)
    || !Array.isArray(range.anchors) || !range.anchors.length || range.anchors.length > MAX_READING_ITEMS) return false;
  if (s.mode === "notes" ? typeof s.search !== "string" : (!ids(s.accounts) || !ids(s.classifications)
    || !["ALL", "30D", "90D", "YTD", "CUSTOM"].includes(s.period) || ![s.start, s.end].every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(date)))) return false;
  const keys = range.anchors.map(processAnchorKey);
  return keys.every(Boolean) && new Set(keys).size === keys.length
    && range.anchors.every(anchor => anchor.kind === (mode === "notes" ? "note" : "activity"));
}

export function decodeReadingCursor(value: string | null): ReadingCursor | null {
  try {
    const row = JSON.parse(value ?? "null");
    return row && isSessionId(row.id) && Number.isSafeInteger(row.index) && row.index >= 0
      && row.index < MAX_READING_ITEMS && READING_SECTIONS.includes(row.section)
      ? { id: row.id, index: row.index, section: row.section } : null;
  } catch { return null; }
}
