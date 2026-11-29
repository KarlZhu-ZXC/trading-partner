import { historicalTime } from "./historical-trade-plan.ts";
import { requireSourceReadScope, type SourceReadScope } from "./research-source-reader.ts";

export type SourceLocator = {
  kind: "OBSERVATION_BLOCK" | "EVIDENCE_TEXT" | "EVIDENCE_FIELD" | "MONITOR_FIELD";
  fingerprint: string;
  block_ordinal: number | null;
  path: (string | number)[];
  field: string | null;
};
export type SourceLocationSelection = { locator: SourceLocator; asOf: string };
export type SourceLocationItem = { locator: SourceLocator; label: string; preview: string; author: string | null; recordedBy: string | null; warnings: string[] };
export type SourceLocationList = { items: SourceLocationItem[]; offset: number; hasMore: boolean; warnings: string[] };
export type SourceLocationPage = { label: string; text: string; offset: number; nextOffset: number | null; author: string | null; recordedBy: string | null; redacted: boolean; warnings: string[] };
const locatorKeys = ["block_ordinal", "field", "fingerprint", "kind", "path"];
const monitorFields = ["observed_value", "threshold_value", "distance_value", "distance_percent", "state"];
const sourceKinds: Record<SourceLocator["kind"], string> = { OBSERVATION_BLOCK: "OBSERVATION", EVIDENCE_TEXT: "EVIDENCE", EVIDENCE_FIELD: "EVIDENCE", MONITOR_FIELD: "MONITOR" };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Unavailable source location");
  return value as Record<string, unknown>;
}
function integer(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number { return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max; }
function nullableText(value: unknown): string | null { if (value === null) return null; if (typeof value === "string") return value; throw new Error("Unavailable attribution"); }
function warnings(value: unknown): string[] { if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error("Unavailable warnings"); return value; }
export function parseSourceLocator(value: unknown, sourceKind?: string): SourceLocator {
  const row = object(value);
  if (Object.keys(row).sort().join() !== locatorKeys.join() || typeof row.kind !== "string" || !Object.hasOwn(sourceKinds, row.kind)
    || typeof row.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(row.fingerprint) || !Array.isArray(row.path) || row.path.length > 12) throw new Error("Invalid source location");
  const kind = row.kind as SourceLocator["kind"];
  if (sourceKind && sourceKinds[kind] !== sourceKind) throw new Error("Source location kind mismatch");
  if (!row.path.every((part) => typeof part === "string" ? [...part].length >= 1 && [...part].length <= 128 : integer(part, 1_000_000))
    || row.path.reduce((length: number, part: unknown) => length + (typeof part === "string" ? [...part].length : 0), 0) > 512) throw new Error("Invalid source field path");
  if (kind === "OBSERVATION_BLOCK" ? !integer(row.block_ordinal, 1_000_000) || row.path.length !== 0 || row.field !== null
    : kind === "EVIDENCE_TEXT" ? row.block_ordinal !== null || row.path.length !== 0 || row.field !== null
    : kind === "EVIDENCE_FIELD" ? row.block_ordinal !== null || row.path.length === 0 || row.field !== null
    : row.block_ordinal !== null || row.path.length !== 0 || typeof row.field !== "string" || !monitorFields.includes(row.field)) throw new Error("Invalid source location variant");
  return { kind, fingerprint: row.fingerprint, block_ordinal: row.block_ordinal as number | null, path: [...row.path] as (string | number)[], field: row.field as string | null };
}
export function parseLocationSelection(locator: unknown, asOf: unknown, sourceKind?: string): SourceLocationSelection | null {
  if (locator == null && asOf == null) return null;
  if (typeof asOf !== "string" || historicalTime(asOf) === null) throw new Error("Source location cutoff unavailable");
  return { locator: parseSourceLocator(locator, sourceKind), asOf };
}
export function sourceLocatorKey(locator: SourceLocator): string { return JSON.stringify([locator.kind, locator.fingerprint, locator.block_ordinal, locator.path, locator.field]); }
export function sourceLocationLabel(locator: SourceLocator): string {
  if (locator.kind === "OBSERVATION_BLOCK") return `Original observation block ${locator.block_ordinal}`;
  if (locator.kind === "EVIDENCE_TEXT") return "Evidence text";
  if (locator.kind === "MONITOR_FIELD") return `Saved monitor field: ${locator.field}`;
  return `Evidence field path: ${JSON.stringify(locator.path)}`;
}
export function sourceLocationRequest(scope: SourceReadScope) { return { source: scope.source, as_of: scope.asOf, include_content: true }; }
export function parseSourceLocationList(value: unknown, scope: SourceReadScope, offset: number): SourceLocationList {
  const data = requireSourceReadScope(value, scope);
  if (!integer(offset) || data.offset !== offset || !Array.isArray(data.items) || data.items.length > 20 || typeof data.has_more !== "boolean" || (data.has_more && data.items.length !== 20)) throw new Error("Invalid source catalog page");
  const items = data.items.map((value): SourceLocationItem => {
    const row = object(value);
    if (typeof row.label !== "string" || typeof row.preview !== "string" || [...row.preview].length > 500) throw new Error("Invalid source preview");
    return { locator: parseSourceLocator(row.locator, scope.source.kind), label: row.label, preview: row.preview, author: nullableText(row.author), recordedBy: nullableText(row.recorded_by), warnings: warnings(row.warning_codes) };
  });
  if (new Set(items.map((item) => sourceLocatorKey(item.locator))).size !== items.length) throw new Error("Duplicate source location");
  return { items, offset, hasMore: data.has_more, warnings: warnings(data.warning_codes) };
}
export function parseSourceLocationPage(value: unknown, scope: SourceReadScope, locator: SourceLocator, offset: number): SourceLocationPage {
  const data = requireSourceReadScope(value, scope), content = object(data.content);
  if (sourceLocatorKey(parseSourceLocator(data.source_locator, scope.source.kind)) !== sourceLocatorKey(locator)
    || data.block_count !== 1 || content.block_index !== 0 || content.text_offset !== offset || !integer(offset)
    || content.offset_basis !== "REDACTED_DISPLAY_TEXT" || content.next_block_index !== null
    || typeof content.text !== "string" || [...content.text].length > 6000 || typeof content.label !== "string" || typeof content.content_redacted !== "boolean"
    || (content.next_text_offset !== null && (!integer(content.next_text_offset) || content.next_text_offset <= offset))) throw new Error("Invalid exact source passage");
  return { label: content.label, text: content.text, offset, nextOffset: content.next_text_offset as number | null, author: nullableText(data.author), recordedBy: nullableText(data.recorded_by), redacted: content.content_redacted, warnings: warnings(data.warning_codes) };
}
