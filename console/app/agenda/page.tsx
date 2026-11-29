"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarPlus, Eye, RefreshCw, Send } from "lucide-react";
import { FormActions, ActionGroup,
  ErrorNote,
  Button,
  Paginator,
  ActionButton,
  Badge,
  Card,
  DataBoundary,
  Disclosure,
  DescriptionList,
  Empty,
  FieldLabel,
  PageActionMenu,
  RequiredMark,
  formatDate,
  shortId,
  Input,
  Select,
  Textarea,
} from "../components/ui";
import { ConsoleShell } from "../components/console-shell";
import { authenticatedFetch, envelopeData, listOf, postApi, useApi } from "../lib/api";
import { unwrapAgendaSync } from "../lib/agenda-receipt.mjs";
import { agendaLimitationLabel, agendaWindowLabel } from "../lib/agenda-provider-presentation.mjs";
import { agendaSummaryFromPayload } from "../lib/agenda-presentation";
import { asObject as asDict, textDash as text } from "../lib/coerce";

import { CatalystImpactReview } from "./catalyst-impact-review";
import { MeetingNoticeReview } from "./meeting-notice-review";
import { impactBinding, type ImpactBinding } from "../lib/catalyst-impact-review";

type Dict = Record<string, unknown>;
type AgendaAction = "CREATE" | "REVISE" | "CANCEL" | "LINK_OUTCOME";

type AgendaSyncProviderResult = {
  vendor: string;
  scope_ref: string;
  status: string;
  candidate_count: number;
  error_code: string | null;
  warning_codes: string[];
};

type AgendaSyncReceipt = {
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

type AgendaItemForm = {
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

type AgendaGroup = {
  agenda_item_id: string;
  versions: Dict[];
  latest: Dict;
  scope: string;
  currentBucket: AgendaBucket;
};

type AgendaBucket = "ALL" | "FUTURE" | "UPCOMING_7D" | "OVERDUE" | "ACTIVE" | "ARCHIVED";

const TIME_FILTERS = ["ALL", "FUTURE", "UPCOMING_7D", "OVERDUE", "ACTIVE", "ARCHIVED"] as const;
const KIND_OPTIONS = [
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
const SCOPE_OPTIONS = ["PORTFOLIO", "WATCHLIST", "SUBJECT", "EXPLICIT", "GLOBAL", "ALL"] as const;
const DATE_CERTAINTY_OPTIONS = ["CONFIRMED", "ESTIMATED", "RANGE", "UNKNOWN"] as const;
const TIMEZONE_OPTIONS = [
  "UTC",
  "America/New_York",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Europe/London",
] as const;

const EMPTY_FORM: AgendaItemForm = {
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

function splitIdentifierList(value: string): string[] {
  return value
    .split(/[,\n]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function asInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.trunc(parsed);
}

function optionLabel(value: string): string {
  return value.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join(" ");
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toDate(value: unknown): number {
  const raw = text(value, "");
  if (!raw) return 0;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

function toInputDate(value: unknown, timezone?: string): string {
  const raw = text(value, "");
  if (!raw || raw === "—") return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  const offset = timezone === "Asia/Shanghai" ? 8 * 60 : -parsed.getTimezoneOffset();
  return new Date(parsed.getTime() + offset * 60000).toISOString().slice(0, 16);
}

function fromInputDate(value: string, timezone?: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const parsed = new Date(timezone === "Asia/Shanghai" ? `${trimmed}+08:00` : trimmed);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter((item) => item.length > 0);
}

function asSingleStringList(value: unknown): string[] {
  const candidate = text(value, "");
  return candidate ? [candidate] : [];
}

function unwrap(payload: unknown): Dict {
  const source = asDict(payload);
  const data = envelopeData<Dict>(source);
  if (data && Object.keys(data).length > 0) return data;
  return source;
}

function extractItems(payload: unknown): Dict[] {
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

function extractSubjects(payload: unknown): Dict[] {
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
  if (text(item.subject_id, "") !== "—") return "SUBJECT";
  if (text(item.instrument_id, "") !== "—") return "INSTRUMENT";
  return "GLOBAL";
}

function classify(item: Dict, nowMs: number): { bucket: AgendaBucket; badge: string } {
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

function groupByAgendaId(payload: Dict, nowMs: number): AgendaGroup[] {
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

function meetingNoticeKey(
  form: Pick<AgendaItemForm, "kind" | "instrument_id" | "source_reference">,
): string | undefined {
  const instrument = form.instrument_id.trim();
  if (form.kind !== "INVESTOR_EVENT" || !/^equity:A_SHARE:[0-9]{6}\.(?:SH|SZ)$/u.test(instrument)) return;
  const source = /^https:\/\/static\.cninfo\.com\.cn\/finalpage\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/([0-9]+)\.[Pp][Dd][Ff]$/u.exec(form.source_reference.trim());
  if (source) return `cninfo-meeting:${instrument}:${source[1]}`;
}

function buildRequest(action: AgendaAction, form: AgendaItemForm): Dict {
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
    throw new Error("Use the official CNINFO PDF for the new meeting.");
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

export default function CatalystAgendaPage() {
  const [agendaOffset, setAgendaOffset] = useState(0);
  const [impactSelection, setImpactSelection] = useState<ImpactBinding | null>(null);
  const [impactDirty, setImpactDirty] = useState(false);
  function openImpact(item: Dict) {
    const next = impactBinding(item);
    if (!next || (impactSelection?.agendaItemId === next.agendaItemId && impactSelection.version === next.version)) return;
    if (impactDirty && !window.confirm("Leave this impact review? Unsaved text will be lost; a save already sent may still complete.")) return;
    setImpactDirty(false); setImpactSelection(next);
  }
  function closeImpact() {
    if (impactDirty && !window.confirm("Leave this impact review? Unsaved text will be lost; a save already sent may still complete.")) return;
    setImpactDirty(false); setImpactSelection(null);
  }
  const [linkedAgendaScope, setLinkedAgendaScope] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const scope = new URLSearchParams();
    for (const field of ["subject_id", "agenda_item_id"]) {
      const value = query.get(field);
      if (value) scope.set(field, value);
    }
    if (scope.has("agenda_item_id")) scope.set("include_history", "true");
    setLinkedAgendaScope(scope.toString());
  }, []);
  const agendaApi = useApi<Dict>(`/api/agenda?window_days=60&limit=200&offset=${agendaOffset}${linkedAgendaScope ? `&${linkedAgendaScope}` : ""}`);
  const [busy, setBusy] = useState<AgendaAction | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState<"preview" | "send" | null>(null);
  const [action, setAction] = useState<AgendaAction>("CREATE");
  const [formVisible, setFormVisible] = useState(false);
  const [form, setForm] = useState<AgendaItemForm>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);
  const [summaryPreview, setSummaryPreview] = useState<string | null>(null);
  const [summarySendResult, setSummarySendResult] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncPayload, setSyncPayload] = useState({
    windowDays: "30",
    instrumentIds: "",
    fredReleaseIds: "",
  });
  const [lastSync, setLastSync] = useState<AgendaSyncReceipt | null>(null);
  const [historyById, setHistoryById] = useState<Record<string, Dict[]>>({});
  const [historyLoading, setHistoryLoading] = useState<string | null>(null);
  const historyRequestSeq = useRef(0);

  const [timeFilter, setTimeFilter] = useState<(typeof TIME_FILTERS)[number]>("ALL");
  const [kindFilter, setKindFilter] = useState("ALL");
  const [scopeFilter, setScopeFilter] = useState<(typeof SCOPE_OPTIONS)[number]>("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Minute-granular clock so overdue buckets stay fresh without defeating
  // the grouped/filtered memos on every render.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const agendaPayload = unwrap(agendaApi.data);
  const agendaPage = unwrap(asDict(agendaApi.data).agenda);
  const agendaHasMore = agendaPage.has_more === true;
  const agendaTotal = toNumber(agendaPage.total);
  const grouped = useMemo(() => groupByAgendaId(agendaPayload, nowMs), [agendaPayload, nowMs]);
  const summary = useMemo(() => agendaSummaryFromPayload(agendaPayload), [agendaPayload]);
  const subjects = useMemo(() => extractSubjects(agendaApi.data), [agendaApi.data]);
  // Debounce the outcome-candidate scope so typing in the subject/instrument
  // fields does not issue one request per keystroke.
  const [candidateScope, setCandidateScope] = useState({ subjectId: "", instrumentId: "" });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setCandidateScope({
        subjectId: form.subject_id.trim(),
        instrumentId: form.instrument_id.trim(),
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [form.subject_id, form.instrument_id]);
  const candidateQuery = new URLSearchParams({ limit: action === "LINK_OUTCOME" ? "50" : "1" });
  if (action === "LINK_OUTCOME" && candidateScope.subjectId) {
    candidateQuery.set("subject_id", candidateScope.subjectId);
  } else if (action === "LINK_OUTCOME" && candidateScope.instrumentId) {
    candidateQuery.set("instrument_id", candidateScope.instrumentId);
  }
  const candidateApi = useApi<Dict>(`/api/agenda/outcome-candidates?${candidateQuery.toString()}`);
  const outcomeCandidates = useMemo(
    () => listOf<Dict>(unwrap(asDict(candidateApi.data).candidates), "items")
      .filter((item) => ["event", "report", "evidence"].includes(text(item.entity_type, "").toLowerCase())),
    [candidateApi.data],
  );

  const kindOptions = useMemo(() => {
    const dynamic = grouped.map((item) => text(item.latest.kind, "").toUpperCase()).filter(Boolean);
    return ["ALL", ...new Set([...KIND_OPTIONS, ...dynamic])];
  }, [grouped]);

  const scopeOptions = useMemo(() => {
    const dynamic = grouped.map((item) => item.scope).filter(Boolean);
    return ["ALL", ...new Set([...SCOPE_OPTIONS.filter((item) => item !== "ALL"), ...dynamic])];
  }, [grouped]);

  const statusOptions = useMemo(() => {
    const dynamic = grouped.map((item) => text(item.latest.status, "")).filter(Boolean);
    return ["ALL", ...new Set(dynamic)];
  }, [grouped]);

  const filtered = useMemo(() => {
    return grouped.filter((group) => {
      const classification = classify(group.latest, nowMs);
      if (timeFilter !== "ALL" && classification.bucket !== timeFilter) return false;
      if (kindFilter !== "ALL" && text(group.latest.kind, "").toUpperCase() !== kindFilter) return false;
      if (scopeFilter !== "ALL" && group.scope !== scopeFilter) return false;
      if (statusFilter !== "ALL" && text(group.latest.status, "") !== statusFilter) return false;
      return true;
    });
  }, [grouped, timeFilter, kindFilter, scopeFilter, statusFilter, nowMs]);

  function beginCreate() {
    setAction("CREATE");
    setForm(EMPTY_FORM);
    setFormVisible(true);
    setError(null);
    setMessage(null);
  }

  function beginRevise(group: AgendaGroup) {
    const item = group.latest;
    setAction("REVISE");
    setForm({
      agenda_item_id: text(item.agenda_item_id),
      expected_version: String(toNumber(item.version) || 1),
      event_id: "",
      report_id: "",
      evidence_id: "",
      outcome_occurred_at: "",
      outcome_note: "",
      subject_id: text(item.subject_id, ""),
      instrument_id: text(item.instrument_id, ""),
      kind: text(item.kind, "USER_DEFINED"),
      title: text(item.title),
      fiscal_period: text(item.fiscal_period, ""),
      timezone: text(item.timezone, "UTC"),
      date_certainty: text(item.date_certainty, "UNKNOWN"),
      window_start: toInputDate(item.window_start, text(item.timezone, "")),
      window_end: toInputDate(item.window_end, text(item.timezone, "")),
      expected_question: text(item.expected_question, ""),
      source_reference: text(item.source_reference, ""),
      upstream_event_key: text(item.upstream_event_key, ""),
      revision_note: text(item.revision_note, ""),
      cancellation_reason: "",
    });
    setFormVisible(true);
    setError(null);
    setMessage(null);
  }

  function beginCancel(group: AgendaGroup) {
    const item = group.latest;
    setAction("CANCEL");
    setForm({
      agenda_item_id: text(item.agenda_item_id),
      expected_version: String(toNumber(item.version) || 1),
      event_id: "",
      report_id: "",
      evidence_id: "",
      outcome_occurred_at: "",
      outcome_note: "",
      subject_id: text(item.subject_id, ""),
      instrument_id: text(item.instrument_id, ""),
      kind: text(item.kind, "USER_DEFINED"),
      title: text(item.title),
      fiscal_period: text(item.fiscal_period, ""),
      timezone: text(item.timezone, "UTC"),
      date_certainty: text(item.date_certainty, "UNKNOWN"),
      window_start: "",
      window_end: "",
      expected_question: text(item.expected_question, ""),
      source_reference: "",
      revision_note: text(item.revision_note, ""),
      cancellation_reason: "",
    });
    setFormVisible(true);
    setError(null);
    setMessage(null);
  }

  function beginLinkOutcome(group: AgendaGroup) {
    const item = group.latest;
    setAction("LINK_OUTCOME");
    setForm({
      agenda_item_id: text(item.agenda_item_id),
      expected_version: String(toNumber(item.version) || 1),
      event_id: text(item.linked_event_id, ""),
      report_id: text(item.linked_report_id, ""),
      evidence_id: text(item.linked_evidence_id, ""),
      outcome_occurred_at: toInputDate(item.outcome_occurred_at),
      outcome_note: text(item.outcome_note, ""),
      subject_id: text(item.subject_id, ""),
      instrument_id: text(item.instrument_id, ""),
      kind: "",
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
    });
    setFormVisible(true);
    setError(null);
    setMessage(null);
  }

  function applyOutcomeCandidate(candidateKey: string) {
    const candidate = outcomeCandidates.find((item) => (
      `${text(item.entity_type, "").toLowerCase()}:${text(item.entity_id, "")}` === candidateKey
    ));
    if (!candidate) return;
    const entityType = text(candidate.entity_type, "").toLowerCase();
    const entityId = text(candidate.entity_id, "");
    setForm((value) => ({
      ...value,
      event_id: entityType === "event" ? entityId : value.event_id,
      report_id: entityType === "report" ? entityId : value.report_id,
      evidence_id: entityType === "evidence" ? entityId : value.evidence_id,
      outcome_occurred_at: (
        text(candidate.occurred_at, "")
          ? toInputDate(candidate.occurred_at)
          : value.outcome_occurred_at
      ),
    }));
  }

  async function executeAgendaAction() {
    if (action === "CREATE" && !form.title.trim()) {
      setError("Title is required.");
      return;
    }
    if (action === "LINK_OUTCOME" && !form.agenda_item_id.trim()) {
      setError("Agenda item id is required.");
      return;
    }
    if ((action === "REVISE" || action === "CANCEL") && !form.agenda_item_id.trim()) {
      setError("Agenda item id is required.");
      return;
    }
    if (
      action === "LINK_OUTCOME"
      && !form.event_id.trim()
      && !form.report_id.trim()
      && !form.evidence_id.trim()
    ) {
      setError("At least one of event ID, report ID, or evidence ID is required.");
      return;
    }
    if (
      action === "LINK_OUTCOME"
      && !form.event_id.trim()
      && !form.outcome_occurred_at.trim()
    ) {
      setError("Outcome Occurred time is required.");
      return;
    }
    if (action === "LINK_OUTCOME" && !form.outcome_note.trim()) {
      setError("Outcome Note is required so the transition remains auditable.");
      return;
    }
    if (action === "CANCEL" && !form.cancellation_reason.trim()) {
      setError("Cancellation reason is required.");
      return;
    }
    if (action !== "CANCEL" && action !== "LINK_OUTCOME") {
      const hasScope = Boolean(form.subject_id.trim()) || Boolean(form.instrument_id.trim());
      const allowsGlobalScope = form.kind === "MACRO_RELEASE" || form.kind === "POLICY";
      if (!hasScope && !allowsGlobalScope) {
        setError("Either Research Subject id or Instrument id is required.");
        return;
      }
      if (form.date_certainty !== "UNKNOWN") {
        if (!form.window_start.trim() || !form.window_end.trim()) {
          setError("window_start and window_end are required unless date certainty is UNKNOWN.");
          return;
        }
        if (fromInputDate(form.window_end, form.timezone) < fromInputDate(form.window_start, form.timezone)) {
          setError("window_end must be >= window_start.");
          return;
        }
      }
    }
    setBusy(action);
    setError(null);
    setMessage(null);
    try {
      const request = buildRequest(action, form);
      const response = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "research_memory_append",
        arguments: {
          request,
        },
        confirmation: "research_memory_append",
      });
      const result = asDict(response.result);
      if (result.ok === false) {
        const first = listOf<Dict>(result, "errors")[0];
        throw new Error(text(first?.message, "Agenda mutation failed."));
      }
      setMessage(`Catalyst Agenda ${action} submitted.`);
      setFormVisible(false);
      setForm(EMPTY_FORM);
      agendaApi.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit agenda mutation.");
    } finally {
      setBusy(null);
    }
  }

  function parseSummaryPreviewBody(value: string): string {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }

  async function previewSummary() {
    setSummaryBusy("preview");
    setSummaryError(null);
    setSummaryMessage(null);
    setSummarySendResult(null);
    try {
      const response = await authenticatedFetch("/api/agenda/summary-preview");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.text();
      setSummaryPreview(parseSummaryPreviewBody(body));
    } catch (cause) {
      setSummaryError(cause instanceof Error ? cause.message : "Unable to preview daily agenda summary.");
    } finally {
      setSummaryBusy(null);
    }
  }

  async function sendSummary() {
    setSummaryBusy("send");
    setSummaryError(null);
    setSummaryMessage(null);
    setSummarySendResult(null);
    try {
      const response = await postApi<Dict>("/api/agenda/summary-send", {});
      setSummarySendResult(parseSummaryPreviewBody(JSON.stringify(response)));
      setSummaryMessage("Daily summary queued for delivery.");
    } catch (cause) {
      setSummaryError(cause instanceof Error ? cause.message : "Unable to queue daily agenda summary.");
    } finally {
      setSummaryBusy(null);
    }
  }

  async function runAgendaProviderSync() {
    const windowDays = asInt(syncPayload.windowDays, 30);
    if (windowDays < 1 || windowDays > 180) {
      setSyncError("window_days must be between 1 and 180.");
      return;
    }
    setSyncBusy(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const request = {
        window_days: windowDays,
        instrument_ids: splitIdentifierList(syncPayload.instrumentIds),
        fred_release_ids: splitIdentifierList(syncPayload.fredReleaseIds),
        idempotency_key: `agenda-sync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      };
      const response = await postApi<AgendaSyncReceipt>("/api/agenda/sync", request);
      const receipt = unwrapAgendaSync(response);
      if (receipt === null) {
        throw new Error("Unable to parse provider sync receipt.");
      }
      setLastSync(receipt);
      setSyncMessage(`Sync completed: ${receipt.receipt_id}`);
      agendaApi.refresh();
    } catch (cause) {
      setSyncError(cause instanceof Error ? cause.message : "Unable to run provider sync.");
    } finally {
      setSyncBusy(false);
    }
  }

  async function loadVersionHistory(agendaItemId: string) {
    const requestSeq = historyRequestSeq.current + 1;
    historyRequestSeq.current = requestSeq;
    setHistoryLoading(agendaItemId);
    setError(null);
    try {
      const query = new URLSearchParams({
        agenda_item_id: agendaItemId,
        include_history: "true",
        window_days: "180",
        limit: "200",
        offset: "0",
      });
      const response = await authenticatedFetch(`/api/agenda?${query.toString()}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (requestSeq !== historyRequestSeq.current) return;
      const payload = (await response.json()) as Dict;
      setHistoryById((current) => ({
        ...current,
        [agendaItemId]: extractItems(payload).sort(
          (left, right) => toNumber(right.version) - toNumber(left.version),
        ),
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load Agenda history.");
    } finally {
      setHistoryLoading(null);
    }
  }

  const syncProviderFailures = (receipt: AgendaSyncReceipt | null): string[] => {
    if (receipt === null) return [];
    return receipt.provider_results
      .filter((result) => result.status.toUpperCase() === "FAILED")
      .map((result) =>
        `${result.scope_ref} (${result.vendor})` + (result.error_code ? `: ${result.error_code}` : ""),
      );
  };

  const syncWarnings = (receipt: AgendaSyncReceipt | null): string[] => {
    if (receipt === null) return [];
    const codes = new Set(receipt.limitation_codes);
    for (const result of receipt.provider_results) {
      for (const code of listOf<string>(result, "warning_codes")) {
        codes.add(code);
      }
    }
    return Array.from(codes);
  };

  return (
    <ConsoleShell active="agenda" pageActions={<PageActionMenu ariaLabel="Catalyst Agenda Page Actions" items={[
      { id: "create", primary: true, label: "Create Agenda Item", description: "Open a new append-only Catalyst item", icon: <CalendarPlus aria-hidden="true" />, onSelect: () => { void beginCreate(); } },
      { id: "preview", label: summaryBusy === "preview" ? "Preparing Preview…" : "Preview Daily Summary", description: "Render the read-only mobile summary", icon: <Eye aria-hidden="true" />, disabled: summaryBusy !== null, onSelect: () => { void previewSummary(); } },
      { id: "send", label: summaryBusy === "send" ? "Queueing Summary…" : "Queue Daily Summary", description: "Create the durable notification request", icon: <Send aria-hidden="true" />, disabled: summaryBusy !== null, onSelect: () => { void sendSummary(); } },
      { id: "refresh", label: agendaApi.loading ? "Refreshing…" : "Refresh", description: "Reload durable Catalyst Agenda data", icon: <RefreshCw aria-hidden="true" className={agendaApi.loading ? "spin" : undefined} />, disabled: agendaApi.loading, onSelect: agendaApi.refresh },
    ]} />}>
      {linkedAgendaScope ? <div className="card-note" role="status">Showing the linked Research Agenda scope. <Button size="sm" onClick={() => {
        setLinkedAgendaScope(""); setAgendaOffset(0);
        const url = new URL(window.location.href);
        url.searchParams.delete("subject_id"); url.searchParams.delete("agenda_item_id");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }}>Show All Agenda Items</Button></div> : null}
          {impactSelection && <CatalystImpactReview key={`${impactSelection.agendaItemId}:${impactSelection.version}`} binding={impactSelection} onClose={closeImpact} onDirty={setImpactDirty} />}
      <DataBoundary loading={agendaApi.loading} error={agendaApi.error}>
        {message && <p className="card-note">{message}</p>}
        {syncMessage && <p className="card-note">{syncMessage}</p>}
        {summaryMessage && <p className="card-note">{summaryMessage}</p>}
        <ErrorNote>{summaryError}</ErrorNote>
        {summaryPreview !== null && (
          <Card className="span-12" kicker="DELIVERY PREVIEW" title="Daily Agenda Summary" subtitle="Read-only mobile notification preview">
            <p className="agenda-note">Read-only preview from <strong>/api/agenda/summary-preview</strong>.</p>
            <pre className="agenda-summary-preview" aria-label="Daily Summary Preview">
              {summaryPreview}
            </pre>
          </Card>
        )}
        {summarySendResult !== null && (
          <Card className="span-12" kicker="DELIVERY RECEIPT" title="Queued Agenda Summary" subtitle="Durable result of the latest notification request">
            <pre className="agenda-summary-preview" aria-label="Daily Summary Queue Receipt">
              {summarySendResult}
            </pre>
          </Card>
        )}

        <Card className="span-12" kicker="PROVIDER REFRESH" title="Calendar Sync">
          <p className="agenda-note">
            Viewing or refreshing Agenda reads saved items only. Explicit calendar sync retrieves Yahoo US stock/ETF calendars,
            CNINFO report appointments for Shanghai/Shenzhen A-share stocks, and selected FRED releases.
          </p>
          <Disclosure className="agenda-sync-disclosure" title="Configure Provider Calendar Sync" variant="panel">
          <p className="agenda-note">
            Sync uses the saved Agenda scope plus any Instrument IDs below. Added IDs must already exist in the instrument inventory.
            It does not refresh accounts or watchlists. FRED release IDs select the macro calendars to check.
          </p>
          <p className="agenda-note">
            CNINFO covers the current appointment page for up to four recent report periods. Dates are estimated, date-only in Asia/Shanghai;
            publication times and complete revision history are unavailable. Empty or failed results do not mean no event exists and do not remove saved items.
          </p>
          <div className="agenda-sync-grid">
            <label>
              <FieldLabel required>Window Days</FieldLabel>
              <Input
                required
                type="number"
                min={1}
                max={180}
                value={syncPayload.windowDays}
                onChange={(event) =>
                  setSyncPayload((value) => ({ ...value, windowDays: event.target.value }))
                }
              />
            </label>
            <label>
              <span>Instrument IDs (Comma/New-Line Separated)</span>
              <Textarea
                rows={2}
                value={syncPayload.instrumentIds}
                onChange={(event) =>
                  setSyncPayload((value) => ({ ...value, instrumentIds: event.target.value }))
                }
              />
            </label>
            <label>
              <span>FRED Release IDs (Repeatable, Comma/New-Line Separated)</span>
              <Textarea
                rows={2}
                value={syncPayload.fredReleaseIds}
                onChange={(event) =>
                  setSyncPayload((value) => ({ ...value, fredReleaseIds: event.target.value }))
                }
              />
            </label>
          </div>
          <FormActions className="agenda-editor-actions">
            <ActionButton busy={syncBusy} onClick={() => { void runAgendaProviderSync(); }} primary>
              Sync Provider Calendars
            </ActionButton>
          </FormActions>
          <ErrorNote>{syncError}</ErrorNote>
          </Disclosure>
          {lastSync ? (
            <div className="agenda-sync-receipt">
              <h3>Last Sync Receipt</h3>
              <div className="agenda-sync-receipt-grid">
                <div><span>Run</span><strong>{text(lastSync.receipt_id)}</strong></div>
                <div><span>Status</span><strong>{text(lastSync.status)}</strong></div>
                <div><span>Started</span><strong>{formatDate(lastSync.started_at)}</strong></div>
                <div><span>Revised</span><strong>{String(lastSync.revised_count)}</strong></div>
                <div><span>Unchanged</span><strong>{String(lastSync.unchanged_count)}</strong></div>
                <div><span>Appended</span><strong>{String(lastSync.appended_count)}</strong></div>
                <div><span>Date Drift</span><strong>{String(lastSync.date_drift_count)}</strong></div>
                <div><span>Failures</span><strong>{String(lastSync.failed_scope_count)}</strong></div>
              </div>
              <p><strong>Checked Sources and Scope</strong>{" "}{lastSync.provider_results.map((result) => `${result.vendor} / ${result.scope_ref}: ${result.status} (${result.candidate_count} dates returned)`).join(" ; ") || "No eligible scope returned."}</p>
              {syncProviderFailures(lastSync).length > 0 && (
                <p>
                  <strong>Provider Failures</strong>
                  {" "}
                  <span>{syncProviderFailures(lastSync).join(" ; ")}</span>
                </p>
              )}
              {syncWarnings(lastSync).length > 0 && (
                <p>
                  <strong>Warnings</strong>
                  {" "}
                  <span>{syncWarnings(lastSync).map(agendaLimitationLabel).join(" ") || "—"}</span>
                </p>
              )}
            </div>
          ) : null}
        </Card>

        <Card className="span-12" kicker="SCHEDULE HEALTH" title="Catalyst Pulse" subtitle="Upcoming events, overdue items, and coverage gaps">
          <div className="agenda-summary-grid">
            <div><span>Upcoming 7D</span><strong>{String(summary.upcoming7d)}</strong></div>
            <div><span>Upcoming</span><strong>{String(summary.upcoming)}</strong></div>
            <div><span>Overdue</span><strong>{String(summary.overdue)}</strong></div>
            <div><span>Coverage Gap</span><strong>{String(summary.coverageGap)}</strong></div>
          </div>
          <div className="agenda-summary-nav">
            <p>Use full manager below: scope/kind/status filters, editable Draft/Revise/Cancel, and version history per durable item.</p>
            <Link className="text-link" href="#agenda-detail">Jump to Manager →</Link>
          </div>
        </Card>

        <Card id="agenda-detail" className="span-12" kicker="APPEND-ONLY EDITING" title="Agenda Manager" subtitle="Create, revise, cancel, and close durable catalyst items">
          <p className="agenda-note">
            Mutations are routed through <strong>research_memory_append</strong> and the Agenda operation contract.
            Every action creates an append-only version. Only an explicitly confirmed LINK_OUTCOME may move an UPCOMING item to OCCURRED after its durable Event, Report, or Evidence passes ownership and visibility checks.
          </p>

          <div className="workspace-controls agenda-toolbar">
            <label>
              <span>Time Bucket</span>
              <Select value={timeFilter} onChange={(event) => setTimeFilter(event.target.value as (typeof TIME_FILTERS)[number])}>
                {TIME_FILTERS.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>Kind</span>
              <Select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}>
                {kindOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>Scope</span>
              <Select value={scopeFilter} onChange={(event) => setScopeFilter(event.target.value as (typeof SCOPE_OPTIONS)[number])}>
                {scopeOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>Status</span>
              <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                {statusOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
          </div>

          <ErrorNote>{error}</ErrorNote>

          {formVisible ? (
            <section className="agenda-editor">
            <h3>
                {action === "CREATE" ? "Create Catalyst Agenda Item" : action === "REVISE" ? "Revise Catalyst Agenda Item" : action === "LINK_OUTCOME" ? (form.outcome_occurred_at ? "Revise Agenda Outcome" : "Link Agenda Outcome") : "Cancel Catalyst Agenda Item"}
              </h3>
              <div className="agenda-editor-grid">
                {action === "CREATE" || action === "REVISE" ? (
                  <>
                    <label>
                      <FieldLabel required={action === "CREATE"}>Title</FieldLabel>
                      <Input
                        required={action === "CREATE"}
                        value={form.title}
                        onChange={(event) => setForm((value) => ({ ...value, title: event.target.value }))}
                        placeholder="e.g., TTWO guidance call"
                      />
                    </label>
                    <label>
                      <FieldLabel required>Kind</FieldLabel>
                      <Select required value={form.kind} onChange={(event) => setForm((value) => ({ ...value, kind: event.target.value }))}>
                        {KIND_OPTIONS.map((item) => <option key={item}>{item}</option>)}
                      </Select>
                    </label>
                    <label>
                      <FieldLabel required>Date Certainty</FieldLabel>
                      <Select required value={form.date_certainty} onChange={(event) => setForm((value) => ({ ...value, date_certainty: event.target.value }))}>
                        {DATE_CERTAINTY_OPTIONS.map((item) => <option key={item}>{item}</option>)}
                      </Select>
                    </label>
                    <label>
                      <FieldLabel required>Timezone</FieldLabel>
                      <Select required value={form.timezone} onChange={(event) => setForm((value) => ({ ...value, timezone: event.target.value }))}>
                        {TIMEZONE_OPTIONS.map((item) => <option key={item}>{item}</option>)}
                      </Select>
                    </label>
                    {!(["MACRO_RELEASE", "POLICY"].includes(form.kind)) && <p className="agenda-field-requirement"><RequiredMark />Research Subject ID or Instrument ID</p>}
                    <label>
                      <span>Fiscal Period</span>
                      <Input value={form.fiscal_period} onChange={(event) => setForm((value) => ({ ...value, fiscal_period: event.target.value }))} />
                    </label>
                    <label>
                      <span>Research Subject ID</span>
                      <Input
                        value={form.subject_id}
                        onChange={(event) => setForm((value) => ({ ...value, subject_id: event.target.value }))}
                        list="agenda-subject-list"
                        placeholder="case_..."
                      />
                    </label>
                    <label>
                      <span>Instrument ID</span>
                      <Input
                        value={form.instrument_id}
                        onChange={(event) => setForm((value) => ({ ...value, instrument_id: event.target.value }))}
                        placeholder="equity:US:AAPL"
                      />
                    </label>
                    <label>
                      <FieldLabel required={form.date_certainty !== "UNKNOWN"}>Window Start</FieldLabel>
                      <Input
                        required={form.date_certainty !== "UNKNOWN"}
                        type="datetime-local"
                        value={form.window_start}
                        onChange={(event) => setForm((value) => ({ ...value, window_start: event.target.value }))}
                        disabled={form.date_certainty === "UNKNOWN"}
                      />
                    </label>
                    <label>
                      <FieldLabel required={form.date_certainty !== "UNKNOWN"}>Window End</FieldLabel>
                      <Input
                        required={form.date_certainty !== "UNKNOWN"}
                        type="datetime-local"
                        value={form.window_end}
                        onChange={(event) => setForm((value) => ({ ...value, window_end: event.target.value }))}
                        disabled={form.date_certainty === "UNKNOWN"}
                      />
                    </label>
                    <label>
                      <span>Source Reference</span>
                      <Input
                        value={form.source_reference}
                        onChange={(event) => setForm((value) => ({ ...value, source_reference: event.target.value }))}
                      />
                    </label>
                    {action === "CREATE" && (form.separate_meeting || meetingNoticeKey(form)) && (
                      <label>
                        <span><Input type="checkbox" checked={form.separate_meeting ?? false}
                          onChange={event => setForm(value => ({ ...value, separate_meeting: event.target.checked }))} /> Track as a Separate Meeting</span>
                      </label>
                    )}
                    <label className="agenda-textarea-field">
                      <span>Expected Question</span>
                      <Textarea rows={2} value={form.expected_question} onChange={(event) => setForm((value) => ({ ...value, expected_question: event.target.value }))} />
                    </label>
                    <label className="agenda-textarea-field">
                      <span>Revision Note</span>
                      <Textarea rows={2} value={form.revision_note} onChange={(event) => setForm((value) => ({ ...value, revision_note: event.target.value }))} />
                    </label>
                    <label>
                      <span>Source</span>
                      <Input value="USER_CONFIRMED" disabled />
                    </label>
                    <label>
                      <span>Status</span>
                      <Input value="UPCOMING" disabled />
                    </label>
                  </>
                ) : action === "LINK_OUTCOME" ? (
                  <>
                    <p className="agenda-field-requirement"><RequiredMark />One Durable Research Fact</p>
                    <label>
                      <span>Agenda Item ID</span>
                      <Input value={form.agenda_item_id} disabled />
                    </label>
                    <label>
                      <span>Expected Version</span>
                      <Input value={form.expected_version} disabled />
                    </label>
                    <label className="agenda-textarea-field">
                      <span>Choose Durable Research Fact</span>
                      <Select
                        defaultValue=""
                        onChange={(event) => applyOutcomeCandidate(event.target.value)}
                        disabled={candidateApi.loading || outcomeCandidates.length === 0}
                      >
                        <option value="">
                          {candidateApi.loading ? "Loading candidates…" : "Select Event / Report / Evidence"}
                        </option>
                        {outcomeCandidates.map((candidate) => {
                          const entityType = text(candidate.entity_type, "").toLowerCase();
                          const entityId = text(candidate.entity_id, "");
                          return (
                            <option key={`${entityType}:${entityId}`} value={`${entityType}:${entityId}`}>
                              {entityType.toUpperCase()} · {text(candidate.title, shortId(entityId))} · {formatDate(candidate.occurred_at ?? candidate.visible_at)}
                            </option>
                          );
                        })}
                      </Select>
                      {candidateApi.error ? <small>Candidate lookup unavailable: {candidateApi.error}</small> : null}
                    </label>
                    <label>
                      <span>Linked Event ID</span>
                      <Input
                        value={form.event_id}
                        onChange={(event) => setForm((value) => ({ ...value, event_id: event.target.value }))}
                        placeholder="event_..."
                      />
                    </label>
                    <label>
                      <span>Linked Report ID</span>
                      <Input
                        value={form.report_id}
                        onChange={(event) => setForm((value) => ({ ...value, report_id: event.target.value }))}
                        placeholder="report_..."
                      />
                    </label>
                    <label>
                      <span>Linked Evidence ID</span>
                      <Input
                        value={form.evidence_id}
                        onChange={(event) => setForm((value) => ({ ...value, evidence_id: event.target.value }))}
                        placeholder="evidence_..."
                      />
                    </label>
                    <label>
                      <FieldLabel required={!form.event_id.trim()}>Outcome Occurred At</FieldLabel>
                      <Input
                        type="datetime-local"
                        value={form.outcome_occurred_at}
                        onChange={(event) => setForm((value) => ({ ...value, outcome_occurred_at: event.target.value }))}
                        required={!form.event_id.trim()}
                      />
                    </label>
                    <label className="agenda-textarea-field">
                      <FieldLabel required>Outcome Note</FieldLabel>
                      <Textarea
                        rows={3}
                        value={form.outcome_note}
                        onChange={(event) => setForm((value) => ({ ...value, outcome_note: event.target.value }))}
                        placeholder="Why these durable facts close or revise the Agenda outcome"
                        required
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      <span>Agenda Item ID</span>
                      <Input value={form.agenda_item_id} disabled />
                    </label>
                    <label>
                      <span>Expected Version</span>
                      <Input value={form.expected_version} disabled />
                    </label>
                    <label><span>Cancellation Notice Reference</span>
                      <Input value={form.source_reference} maxLength={1000} onChange={event => setForm(value => ({ ...value, source_reference: event.target.value }))} />
                    </label>
                    <label className="agenda-textarea-field">
                      <FieldLabel required>Cancellation Reason</FieldLabel>
                      <Textarea
                        required
                        rows={3}
                        value={form.cancellation_reason}
                        onChange={(event) => setForm((value) => ({ ...value, cancellation_reason: event.target.value }))}
                      />
                    </label>
                  </>
                )}
              </div>
              <FormActions className="agenda-editor-actions">
                <Button onClick={() => setFormVisible(false)}>Dismiss</Button>
<ActionButton busy={busy === action} onClick={() => { void executeAgendaAction(); }} primary>
                  {action === "CREATE" ? "Create" : action === "REVISE" ? "Revise" : action === "LINK_OUTCOME" ? (form.outcome_occurred_at ? "Revise Outcome" : "Link Outcome") : "Cancel"}
                </ActionButton>

              </FormActions>
            </section>
          ) : null}

          <datalist id="agenda-subject-list">
            {subjects.map((subject) => {
              const id = text(subject.case_id) || text(subject.subject_id);
              if (!id) return null;
              return <option key={id} value={id}>{text(subject.title, id)}</option>;
            })}
          </datalist>

          {filtered.length === 0 ? (
            <Empty>No agenda items match current filters. Missing items do not establish that no event is scheduled.</Empty>
          ) : (
            <div className="agenda-list">
              {filtered.map((group) => {
                const latest = group.latest;
                const warnings = asStringList(latest.warning_codes);
                const limitations = asStringList(latest.limitation_codes);
                const sourceVendor = text(latest.source_vendor, text(latest.source_type, "USER_CONFIRMED"));
                const sourceType = text(latest.source_type, "");
                const sourceText = sourceType ? `${sourceType}/${sourceVendor}` : sourceVendor;
                const isCninfo = sourceVendor.toLowerCase() === "cninfo";
                const badge = classify(latest, nowMs);
                const scope = group.scope;
                const status = text(latest.status, "UPCOMING");
                const statusIsUpcoming = status === "UPCOMING";
                const statusIsOccurred = status === "OCCURRED";
                const linkedEventIds = [...asSingleStringList(latest.linked_event_id), ...asStringList(latest.linked_event_ids)];
                const linkedReportIds = [...asSingleStringList(latest.linked_report_id), ...asStringList(latest.linked_report_ids)];
                const linkedEvidenceIds = [...asSingleStringList(latest.linked_evidence_id), ...asStringList(latest.linked_evidence_ids)];
                const resolvedEvidenceIds = [...asSingleStringList(latest.resolved_evidence_id), ...asStringList(latest.resolved_evidence_ids)];
                const windowText = agendaWindowLabel(latest);
                const versions = historyById[group.agenda_item_id] ?? group.versions;
                const instrumentId = text(latest.instrument_id, "");
                const savedVersion = toNumber(latest.version);
                const canReviewMeeting = latest.kind === "INVESTOR_EVENT" && savedVersion > 0 && (
                  text(latest.upstream_event_key, "").startsWith(`cninfo-meeting:${instrumentId}:`) ||
                  meetingNoticeKey({ kind: latest.kind, instrument_id: instrumentId,
                    source_reference: text(latest.source_reference, "") })
                );

                return (
                  <article id={`agenda-${group.agenda_item_id}`} className="agenda-item" key={group.agenda_item_id}>
                    <div className="agenda-item-header">
                      <div>
                        <strong>{text(latest.title, "Untitled Agenda Item")}</strong>
                        <small>
                          {shortId(group.agenda_item_id)} · v{text(latest.version, "1")} · {sourceText}
                        </small>
                      </div>
                      <div className="agenda-item-badges">
                        <Badge value={badge.badge} />
                        <Badge value={text(latest.kind, "USER_DEFINED")} />
                        <Badge value={text(latest.status, "UPCOMING")} />
                      </div>
                    </div>

                    <div className="agenda-item-grid">
                      <div><span>Subject / Instrument</span><strong>{shortId(latest.subject_id)} / {shortId(latest.instrument_id)}</strong></div>
                      <div><span>{isCninfo ? "Appointment Date / Certainty" : "Window / Certainty"}</span><strong>{windowText}</strong><small>{text(latest.date_certainty, "UNKNOWN")}</small></div>
                      <div><span>Scope</span><strong>{scope}</strong></div>
                      <div><span>Expected Question</span><strong>{text(latest.expected_question, "—")}</strong></div>
                      <div><span>Warnings</span><strong>{warnings.length > 0 ? warnings.join(", ") : "None"}</strong></div>
                      <div><span>Limitations</span><strong>{limitations.length > 0 ? limitations.map(agendaLimitationLabel).join(" ") : isCninfo ? "Current appointment page; see source coverage below." : "None"}</strong></div>
                      <div><span>Fiscal / Timezone</span><strong>{text(latest.fiscal_period, "—")} / {text(latest.timezone, "UTC")}</strong></div>
                      <div><span>Recorded</span><strong>{formatDate(latest.recorded_at)}</strong></div>
                    </div>

                    <DescriptionList columns={4} items={[
                      { label: "Source", value: sourceText },
                      { label: "Status", value: status },
                      { label: "Revision Note", value: text(latest.revision_note, "—") },
                      { label: "Source Reference", value: text(latest.source_reference, "—") },
                      ...(isCninfo ? [
                        { label: "First Locally Observed", value: text(latest.source_visible_at, "—"), detail: "This saved version; not the source publication time." },
                        { label: "Last Verified", value: text(latest.last_verified_at, "—") },
                        { label: "Source Coverage", value: "Current page · Up to four recent report periods", detail: "No historical vintage or complete appointment revision history. Local versions preserve only observed changes." },
                      ] : []),
                    ]} />
                    {canReviewMeeting && <MeetingNoticeReview
                      key={`${group.agenda_item_id}:${savedVersion}`}
                      itemId={group.agenda_item_id}
                      version={savedVersion}
                    />}
                    {statusIsOccurred ? (
                      <div className="agenda-item-grid">
                        <div><span>Outcome Occurred</span><strong>{formatDate(latest.outcome_occurred_at)}</strong></div>
                        <div><span>Outcome Note</span><strong>{text(latest.outcome_note, "—")}</strong></div>
                        <div><span>Linked Event ID</span><strong>{linkedEventIds.length > 0 ? linkedEventIds.join(", ") : "—"}</strong></div>
                        <div><span>Linked Report ID</span><strong>{linkedReportIds.length > 0 ? linkedReportIds.join(", ") : "—"}</strong></div>
                        <div><span>Linked Evidence ID</span><strong>{linkedEvidenceIds.length > 0 ? linkedEvidenceIds.join(", ") : "—"}</strong></div>
                        <div><span>Resolved Supporting Evidence</span><strong>{resolvedEvidenceIds.length > 0 ? resolvedEvidenceIds.join(", ") : "—"}</strong></div>
                      </div>
                    ) : null}

                    <ActionGroup className="agenda-item-actions" align="end">
                      {statusIsUpcoming ? (
                        <>
                          <ActionButton onClick={() => { beginRevise(group); }}>Revise</ActionButton>
                          <ActionButton onClick={() => { beginLinkOutcome(group); }}>Link Outcome</ActionButton>
                          <ActionButton tone="warning" onClick={() => { beginCancel(group); }}>Cancel</ActionButton>
                        </>
                      ) : null}
                      {statusIsOccurred ? (
                        <>
                          <ActionButton onClick={() => { beginLinkOutcome(group); }}>Revise Outcome</ActionButton>
                          <ActionButton onClick={() => { openImpact(latest); }}>Review Outcome Impact</ActionButton>
                        </>
                      ) : null}
                      <ActionButton
                        busy={historyLoading === group.agenda_item_id}
                        onClick={() => { void loadVersionHistory(group.agenda_item_id); }}
                      >
                        Load Version History
                      </ActionButton>
                    </ActionGroup>

                    <Disclosure className="agenda-versions" title={`Version History (${Math.max(versions.length - 1, 0)})`} variant="compact">
                      {versions.length <= 1 ? (
                        <p className="agenda-empty">No additional history versions returned.</p>
                      ) : (
                        <ul>
                          {versions.slice(1).map((versionItem) => (
                            <li key={`${text(versionItem.agenda_item_id)}-${text(versionItem.version, "0")}-${text(versionItem.recorded_at)}`}>
                              {impactBinding(versionItem) && <Button onClick={() => openImpact(versionItem)}>Review v{text(versionItem.version)} Impact</Button>}
                              v{text(versionItem.version)} · {text(versionItem.status, "UPCOMING")} · {formatDate(versionItem.recorded_at)} · {agendaWindowLabel(versionItem)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Disclosure>
                  </article>
                );
              })}
            </div>
          )}
          <Paginator
            step={200}
            offset={agendaOffset}
            hasMore={agendaHasMore}
            onOffsetChange={setAgendaOffset}
            summary={<small>{agendaTotal || grouped.length} Total · Page {Math.floor(agendaOffset / 200) + 1}</small>}
          />
        </Card>
      </DataBoundary>
    </ConsoleShell>
  );
}
