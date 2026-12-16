import { displayCode } from "../lib/display-code";
import { envelopeData, listOf } from "../lib/api";
import { asObject as asDict, textDash as text } from "../lib/coerce";

export type Dict = Record<string, unknown>;
export type AgendaAction = "CREATE" | "REVISE" | "CANCEL" | "LINK_OUTCOME";

type AgendaSyncProviderResult = {
  vendor: string;
  scope_ref: string;
  status: string;
  candidate_count: number;
  error_code: string | null;
  warning_codes: string[];
};

export type AgendaSyncReceipt = {
  receipt_id: string;
  status: string;
  as_of: string;
  window_start: string;
  window_end: string;
  scope_count: number;
  eligible_instrument_count: number;
  succeeded_scope_count: number;
  failed_scope_count: number;
  candidate_count: number;
  appended_count: number;
  revised_count: number;
  date_drift_count: number;
  unchanged_count: number;
  provider_results: AgendaSyncProviderResult[];
  limitation_codes: string[];
  started_at: string;
  completed_at: string;
  schema_version: number;
  execution_effect: boolean;
};

export type AgendaItemForm = {
  agenda_item_id: string;
  expected_version: string;
  event_id: string;
  report_id: string;
  evidence_id: string;
  outcome_occurred_at: string;
  outcome_note: string;
  subject_id: string;
  instrument_id: string;
  kind: string;
  title: string;
  fiscal_period: string;
  timezone: string;
  date_certainty: string;
  window_start: string;
  window_end: string;
  expected_question: string;
  source_reference: string;
  separate_meeting?: boolean;
  upstream_event_key?: string;
  revision_note: string;
  cancellation_reason: string;
};

export type AgendaGroup = {
  agenda_item_id: string;
  versions: Dict[];
  latest: Dict;
  scope: string;
  currentBucket: AgendaBucket;
};

type AgendaBucket = "ALL" | "FUTURE" | "UPCOMING_7D" | "OVERDUE" | "ACTIVE" | "ARCHIVED";

export const TIME_FILTERS = ["ALL", "FUTURE", "UPCOMING_7D", "OVERDUE", "ACTIVE", "ARCHIVED"] as const;
export const KIND_OPTIONS = [
  "USER_DEFINED",
  "EARNINGS",
  "FILING",
  "DIVIDEND",
  "CORPORATE_ACTION",
  "INVESTOR_EVENT",
  "MACRO_RELEASE",
  "POLICY",
  "INDUSTRY",
] as const;
export const SCOPE_OPTIONS = ["PORTFOLIO", "WATCHLIST", "SUBJECT", "EXPLICIT", "GLOBAL", "ALL"] as const;
export const DATE_CERTAINTY_OPTIONS = ["CONFIRMED", "ESTIMATED", "RANGE", "UNKNOWN"] as const;
export const TIMEZONE_OPTIONS = [
  "UTC",
  "America/New_York",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Europe/London",
] as const;

export const EMPTY_FORM: AgendaItemForm = {
  agenda_item_id: "",
  expected_version: "1",
  event_id: "",
  report_id: "",
  evidence_id: "",
  outcome_occurred_at: "",
  outcome_note: "",
  subject_id: "",
  instrument_id: "",
  kind: "USER_DEFINED",
  title: "",
  fiscal_period: "",
  timezone: "UTC",
  date_certainty: "UNKNOWN",
  window_start: "",
  window_end: "",
  expected_question: "",
  source_reference: "",
  revision_note: "",
  cancellation_reason: "",
};

export function splitIdentifierList(value: string): string[] {
  return value
    .split(/[,\n]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function asInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.trunc(parsed);
}

export function optionLabel(value: unknown): string {
  return displayCode(value, "未知");
}

export function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toDate(value: unknown): number {
  const raw = text(value, "");
  if (!raw) return 0;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

export function toInputDate(value: unknown, timezone?: string): string {
  const raw = text(value, "");
  if (!raw || raw === "—") return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  const offset = timezone === "Asia/Shanghai" ? 8 * 60 : -parsed.getTimezoneOffset();
  return new Date(parsed.getTime() + offset * 60000).toISOString().slice(0, 16);
}

export function fromInputDate(value: string, timezone?: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const parsed = new Date(timezone === "Asia/Shanghai" ? `${trimmed}+08:00` : trimmed);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}

export function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter((item) => item.length > 0);
}

export function asSingleStringList(value: unknown): string[] {
  const candidate = text(value, "");
  return candidate ? [candidate] : [];
}

export function unwrap(payload: unknown): Dict {
  const source = asDict(payload);
  const data = envelopeData<Dict>(source);
  if (data && Object.keys(data).length > 0) return data;
  return source;
}

export function extractItems(payload: unknown): Dict[] {
  const source = unwrap(payload);
  const agendaEnvelope = asDict(source.agenda);
  const candidates = [
    source,
    asDict(source.data),
    agendaEnvelope,
    unwrap(agendaEnvelope),
    asDict(agendaEnvelope.data),
    asDict(source.result),
    asDict(source.data).agenda,
    asDict(asDict(source.result).agenda),
  ];
  const rows: Dict[] = [];
  for (const candidate of candidates) {
    rows.push(...listOf<Dict>(candidate, "items"));
  }
  const dedup = new Map<string, Dict>();
  for (const item of rows) {
    const itemId = text(item.agenda_item_id, "");
    if (!itemId) continue;
    const version = toNumber(item.version);
    const key = `${itemId}#${version}`;
    if (!dedup.has(key)) dedup.set(key, item);
  }
  return Array.from(dedup.values());
}

export function extractSubjects(payload: unknown): Dict[] {
  const source = asDict(payload);
  const subjectCandidates = [
    source.subjects,
    asDict(source.subjects).data,
    asDict(source.subjects).result,
  ];
  const rows: Dict[] = [];
  for (const candidate of subjectCandidates) {
    rows.push(...listOf<Dict>(candidate, "items"));
  }
  const dedup = new Map<string, Dict>();
  for (const item of rows) {
    const id = text(item.case_id) || text(item.subject_id);
    if (!id || dedup.has(id)) continue;
    dedup.set(id, item);
  }
  return Array.from(dedup.values());
}

function scopeLabel(item: Dict): string {
  const scopes = asStringList(item.scope_reasons);
  if (scopes.length > 0) return scopes[0];
  if (text(item.subject_id, "")) return "SUBJECT";
  if (text(item.instrument_id, "")) return "INSTRUMENT";
  return "GLOBAL";
}

export function classify(item: Dict, nowMs: number): { bucket: AgendaBucket; badge: string } {
  const status = text(item.status, "UPCOMING");
  if (["CANCELLED", "OCCURRED", "SUPERSEDED"].includes(status)) {
    return { bucket: "ARCHIVED", badge: status };
  }

  const start = toDate(item.window_start);
  const end = toDate(item.window_end);
  if (status === "UPCOMING") {
    if (start > nowMs) {
      const threshold = nowMs + 7 * 24 * 60 * 60 * 1000;
      return { bucket: start <= threshold ? "UPCOMING_7D" : "FUTURE", badge: start <= threshold ? "UPCOMING 7D" : "FUTURE" };
    }
    if (end > 0 && end < nowMs) {
      return { bucket: "OVERDUE", badge: "OVERDUE" };
    }
    return { bucket: "ACTIVE", badge: "ACTIVE" };
  }
  if (status === "ACTIVE") return { bucket: "ACTIVE", badge: "ACTIVE" };
  return { bucket: "ALL", badge: status };
}

export function groupByAgendaId(payload: Dict, nowMs: number): AgendaGroup[] {
  const items = extractItems(payload);
  const grouped = new Map<string, Dict[]>();
  for (const item of items) {
    const id = text(item.agenda_item_id, "");
    if (!id) continue;
    const versions = grouped.get(id) ?? [];
    versions.push(item);
    grouped.set(id, versions);
  }

  const rows: AgendaGroup[] = [];
  for (const [agendaItemId, versions] of grouped) {
    const sorted = [...versions].sort((left, right) => {
      const leftVersion = toNumber(right.version) - toNumber(left.version);
      if (leftVersion !== 0) return leftVersion;
      return toDate(right.recorded_at) - toDate(left.recorded_at);
    });
    const latest = sorted[0] ?? {};
    const classification = classify(latest, nowMs);
    rows.push({
      agenda_item_id: agendaItemId,
      versions: sorted,
      latest,
      scope: scopeLabel(latest),
      currentBucket: classification.bucket,
    });
  }

  return rows.sort((left, right) => {
    const leftStart = toDate(left.latest.window_start);
    const rightStart = toDate(right.latest.window_start);
    if (leftStart !== rightStart) return rightStart - leftStart;
    return text(left.latest.agenda_item_id).localeCompare(text(right.latest.agenda_item_id));
  });
}

export function meetingNoticeKey(
  form: Pick<AgendaItemForm, "kind" | "instrument_id" | "source_reference">,
): string | undefined {
  const instrument = form.instrument_id.trim();
  if (form.kind !== "INVESTOR_EVENT" || !/^equity:A_SHARE:[0-9]{6}\.(?:SH|SZ)$/u.test(instrument)) return;
  const source = /^https:\/\/static\.cninfo\.com\.cn\/finalpage\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/([0-9]+)\.[Pp][Dd][Ff]$/u.exec(form.source_reference.trim());
  if (source) return `cninfo-meeting:${instrument}:${source[1]}`;
}

export function agendaDraft(action: Exclude<AgendaAction, "CREATE">, item: Dict): AgendaItemForm {
  const base = {
    ...EMPTY_FORM,
    agenda_item_id: text(item.agenda_item_id),
    expected_version: String(toNumber(item.version) || 1),
    subject_id: text(item.subject_id, ""),
    instrument_id: text(item.instrument_id, ""),
  };
  if (action === "LINK_OUTCOME") {
    return {
      ...base,
      kind: "",
      event_id: text(item.linked_event_id, ""),
      report_id: text(item.linked_report_id, ""),
      evidence_id: text(item.linked_evidence_id, ""),
      outcome_occurred_at: toInputDate(item.outcome_occurred_at),
      outcome_note: text(item.outcome_note, ""),
    };
  }
  const event = {
    ...base,
    kind: text(item.kind, "USER_DEFINED"),
    title: text(item.title),
    fiscal_period: text(item.fiscal_period, ""),
    timezone: text(item.timezone, "UTC"),
    date_certainty: text(item.date_certainty, "UNKNOWN"),
    expected_question: text(item.expected_question, ""),
    revision_note: text(item.revision_note, ""),
  };
  if (action === "CANCEL") return event;
  return {
    ...event,
    window_start: toInputDate(item.window_start, text(item.timezone, "")),
    window_end: toInputDate(item.window_end, text(item.timezone, "")),
    source_reference: text(item.source_reference, ""),
    upstream_event_key: text(item.upstream_event_key, ""),
  };
}

export function buildRequest(action: AgendaAction, form: AgendaItemForm): Dict {
  const request: Dict = {
    operation: "agenda_item",
    action,
    confirmed_by: "user",
    authorization_note: `Agenda ${action.toLowerCase()} submitted from local console at ${new Date().toISOString()}`,
    idempotency_key: `agenda-${action.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    payload: {},
  };

  if (action !== "CREATE") {
    request.agenda_item_id = form.agenda_item_id.trim();
    request.expected_version = toNumber(form.expected_version) || 1;
  }

  if (action === "CANCEL") {
    request.payload = {
      cancellation_reason: form.cancellation_reason.trim(),
      ...(form.source_reference.trim() && { source_reference: form.source_reference.trim() }),
    };
    return request;
  }
  if (action === "LINK_OUTCOME") {
    const payload: Dict = {};
    if (form.event_id.trim()) payload.event_id = form.event_id.trim();
    if (form.report_id.trim()) payload.report_id = form.report_id.trim();
    if (form.evidence_id.trim()) payload.evidence_id = form.evidence_id.trim();
    if (form.outcome_occurred_at.trim()) {
      payload.outcome_occurred_at = fromInputDate(form.outcome_occurred_at);
    }
    payload.outcome_note = form.outcome_note.trim();
    request.payload = payload;
    return request;
  }

  const payload: Dict = {
    kind: form.kind,
    title: form.title.trim(),
    timezone: form.timezone,
    date_certainty: form.date_certainty,
  };

  if (form.fiscal_period.trim()) {
    payload.fiscal_period = form.fiscal_period.trim();
  }
  if (form.subject_id.trim()) {
    payload.subject_id = form.subject_id.trim();
  }
  if (form.instrument_id.trim()) {
    payload.instrument_id = form.instrument_id.trim();
  }
  const noticeKey = action === "CREATE" && form.separate_meeting
    ? meetingNoticeKey(form) : form.upstream_event_key;
  if (action === "CREATE" && form.separate_meeting && !noticeKey) {
    throw new Error("使用官方 CNINFO PDF 文件来记录新会议。");
  }
  if (noticeKey) payload.upstream_event_key = noticeKey;
  if (form.source_reference.trim()) {
    payload.source_reference = form.source_reference.trim();
  }
  if (form.expected_question.trim()) {
    payload.expected_question = form.expected_question.trim();
  }
  if (form.revision_note.trim()) {
    payload.revision_note = form.revision_note.trim();
  }
  if (form.date_certainty !== "UNKNOWN") {
    payload.window_start = fromInputDate(form.window_start, form.timezone);
    payload.window_end = fromInputDate(form.window_end, form.timezone);
  }

  request.payload = payload;
  return request;
}
