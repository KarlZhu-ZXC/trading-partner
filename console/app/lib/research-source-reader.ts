import { asObject, asRecord, textDash } from "./coerce.ts";
import { historicalTime } from "./historical-trade-plan.ts";

export type SourceReadRef = { kind: string; source_id: string; monitor_id?: string | null; rule_code?: string | null };

export function sourceKey(ref: SourceReadRef): string {
  return [ref.kind, ref.source_id, ref.monitor_id ?? "", ref.rule_code ?? ""].join(":");
}

export function parseSourceRef(value: unknown): SourceReadRef | null {
  const item = asObject(value);
  const kind = textDash(item.kind, "");
  const sourceId = textDash(item.source_id, "");
  if (!kind || !sourceId) return null;
  return {
    kind,
    source_id: sourceId,
    ...(item.monitor_id ? { monitor_id: textDash(item.monitor_id) } : {}),
    ...(item.rule_code ? { rule_code: textDash(item.rule_code) } : {}),
  };
}

export type SourceReadScope = { subjectId: string; source: SourceReadRef; asOf: string };
export type SourcePagePosition = { block: number; offset: number };
export type SourceReadPage = {
  title: string; origin: string; factAt: string | null; recordedAt: string | null;
  author: string | null; recordedBy: string | null; speakerLabel: string | null;
  sectionDate: string | null; label: string; text: string; blockCount: number;
  position: SourcePagePosition; next: SourcePagePosition | null; redacted: boolean;
  warnings: string[];
};

function optionalText(value: unknown): string | null { return typeof value === "string" ? value : null; }
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }

export function sourceReadScopeKey(scope: SourceReadScope): string {
  return JSON.stringify([scope.subjectId, scope.source.kind, scope.source.source_id, scope.source.monitor_id ?? null, scope.source.rule_code ?? null, scope.asOf]);
}

export function sourceReadUrl(scope: SourceReadScope, position: SourcePagePosition): string {
  const params = new URLSearchParams({ kind: scope.source.kind, source_id: scope.source.source_id, as_of: scope.asOf, include_content: "true", block_index: String(position.block), text_offset: String(position.offset) });
  if (scope.source.monitor_id) params.set("monitor_id", scope.source.monitor_id);
  if (scope.source.rule_code) params.set("rule_code", scope.source.rule_code);
  return `/api/research/${encodeURIComponent(scope.subjectId)}/evidence-source?${params}`;
}

export function requireSourceReadScope(value: unknown, scope: SourceReadScope) {
  const data = asRecord(asRecord(value).data), ref = asRecord(data.source);
  const expected = historicalTime(scope.asOf);
  if (data.subject_id !== scope.subjectId || ref.kind !== scope.source.kind || ref.source_id !== scope.source.source_id || (ref.monitor_id ?? null) !== (scope.source.monitor_id ?? null) || (ref.rule_code ?? null) !== (scope.source.rule_code ?? null)
    || expected === null || historicalTime(data.as_of) !== expected) throw new Error("Source response scope mismatch.");
  return data;
}

export function parseSourceReadPage(value: unknown, scope: SourceReadScope, position: SourcePagePosition): SourceReadPage {
  const data = requireSourceReadScope(value, scope), content = asRecord(data.content), metadata = asRecord(data.metadata);
  if (content.block_index !== position.block || content.text_offset !== position.offset || content.offset_basis !== "REDACTED_DISPLAY_TEXT"
    || typeof content.text !== "string" || content.text.length > 12000 || !integer(data.block_count) || data.block_count <= position.block) throw new Error("Source response does not match the exact requested passage.");
  let next: SourcePagePosition | null = null;
  if (content.next_text_offset !== null && content.next_text_offset !== undefined) {
    if (!integer(content.next_text_offset) || content.next_text_offset <= position.offset) throw new Error("Invalid source continuation.");
    next = { block: position.block, offset: content.next_text_offset };
  } else if (content.next_block_index !== null && content.next_block_index !== undefined) {
    if (!integer(content.next_block_index) || content.next_block_index !== position.block + 1 || content.next_block_index >= data.block_count) throw new Error("Invalid source block continuation.");
    next = { block: content.next_block_index, offset: 0 };
  }
  return {
    title: optionalText(metadata.title) ?? "Exact source", origin: optionalText(metadata.origin) ?? "Unavailable",
    factAt: optionalText(metadata.fact_at), recordedAt: optionalText(metadata.recorded_at),
    author: optionalText(data.author), recordedBy: optionalText(data.recorded_by), speakerLabel: optionalText(content.speaker_label),
    sectionDate: optionalText(content.section_date), label: optionalText(content.label) ?? "Stored passage",
    text: content.text, blockCount: data.block_count, position, next, redacted: content.content_redacted === true,
    warnings: Array.isArray(data.warning_codes) ? data.warning_codes.filter((item): item is string => typeof item === "string") : [],
  };
}
