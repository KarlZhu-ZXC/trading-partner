export type ImpactBinding = { agendaItemId: string; version: number; subjectId: string | null; instrumentId: string | null };
export type ImpactRequest = {
  event_version: number; subject_id: string | null; instrument_id: string | null; as_of: string;
  valuation_journal_id: string | null; affected_assumption: string; valuation_impact: string;
  review_condition: string; authorization_note: string; confirmed: true; idempotency_key: string;
};
type Dict = Record<string, unknown>;
function object(value: unknown): Dict { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {}; }
export function impactBinding(value: unknown): ImpactBinding | null {
  const item = object(value);
  const occurred = item.status === "OCCURRED" || (item.status === "SUPERSEDED" && item.persisted_status === "OCCURRED");
  if (!occurred || typeof item.agenda_item_id !== "string" || !item.agenda_item_id || !Number.isInteger(item.version) || (item.version as number) < 1) return null;
  if (item.subject_id !== null && typeof item.subject_id !== "string") return null;
  if (item.instrument_id !== null && typeof item.instrument_id !== "string") return null;
  return { agendaItemId: item.agenda_item_id, version: item.version as number, subjectId: item.subject_id as string | null, instrumentId: item.instrument_id as string | null };
}
export function impactPath(binding: ImpactBinding) { return `/api/agenda/${encodeURIComponent(binding.agendaItemId)}/impact`; }
export function matchesImpactContext(value: unknown, binding: ImpactBinding): boolean {
  const data = object(value), event = object(data.event);
  return data.execution_effect === false && event.status === "OCCURRED" && event.agenda_item_id === binding.agendaItemId && event.version === binding.version && event.subject_id === binding.subjectId && event.instrument_id === binding.instrumentId && typeof data.as_of === "string" && Number.isFinite(Date.parse(data.as_of));
}
export function impactDigestValues(id: string, request: ImpactRequest): unknown[] {
  return [id, request.event_version, request.subject_id, request.instrument_id, request.as_of, request.valuation_journal_id, request.affected_assumption, request.valuation_impact, request.review_condition, request.authorization_note, request.confirmed, request.idempotency_key];
}
export async function impactRequestDigest(id: string, request: ImpactRequest): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(impactDigestValues(id, request))));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
export function matchesImpactReceipt(value: unknown, binding: ImpactBinding, request: ImpactRequest, digest: string): boolean {
  const data = object(value), valuation = object(data.valuation);
  return matchesImpactContext(data, binding) && data.as_of === request.as_of && data.request_digest === digest && typeof data.journal_id === "string" && Boolean(data.journal_id) && data.authored_by === "user" && data.confirmed_by === "user" && (request.valuation_journal_id === null ? data.valuation === null : valuation.journal_id === request.valuation_journal_id);
}
