"use client";

import { displayCode } from "../lib/display-code";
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

function optionLabel(value: unknown): string {
  return displayCode(value, "未知");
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
  if (text(item.subject_id, "")) return "SUBJECT";
  if (text(item.instrument_id, "")) return "INSTRUMENT";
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

export default function CatalystAgendaPage() {
  const [agendaOffset, setAgendaOffset] = useState(0);
  const [impactSelection, setImpactSelection] = useState<ImpactBinding | null>(null);
  const [impactDirty, setImpactDirty] = useState(false);
  function openImpact(item: Dict) {
    const next = impactBinding(item);
    if (!next || (impactSelection?.agendaItemId === next.agendaItemId && impactSelection.version === next.version)) return;
    if (impactDirty && !window.confirm("是否离开此影响复核？未保存的内容将丢失，已发送的保存可能仍会完成。")) return;
    setImpactDirty(false); setImpactSelection(next);
  }
  function closeImpact() {
    if (impactDirty && !window.confirm("是否离开此影响复核？未保存的内容将丢失，已发送的保存可能仍会完成。")) return;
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
      setError("标题是必填项。");
      return;
    }
    if (action === "LINK_OUTCOME" && !form.agenda_item_id.trim()) {
      setError("日历事项 ID 为必填项。");
      return;
    }
    if ((action === "REVISE" || action === "CANCEL") && !form.agenda_item_id.trim()) {
      setError("日历事项 ID 为必填项。");
      return;
    }
    if (
      action === "LINK_OUTCOME"
      && !form.event_id.trim()
      && !form.report_id.trim()
      && !form.evidence_id.trim()
    ) {
      setError("事件 ID、报告 ID 或证据 ID 中至少需要一个。");
      return;
    }
    if (
      action === "LINK_OUTCOME"
      && !form.event_id.trim()
      && !form.outcome_occurred_at.trim()
    ) {
      setError("结果发生时间必须填写。");
      return;
    }
    if (action === "LINK_OUTCOME" && !form.outcome_note.trim()) {
      setError("必须填写结果笔记，以确保过渡过程可追溯。");
      return;
    }
    if (action === "CANCEL" && !form.cancellation_reason.trim()) {
      setError("取消原因不能为空。");
      return;
    }
    if (action !== "CANCEL" && action !== "LINK_OUTCOME") {
      const hasScope = Boolean(form.subject_id.trim()) || Boolean(form.instrument_id.trim());
      const allowsGlobalScope = form.kind === "MACRO_RELEASE" || form.kind === "POLICY";
      if (!hasScope && !allowsGlobalScope) {
        setError("需提供研究标的 ID 或标的 ID 之一。");
        return;
      }
      if (form.date_certainty !== "UNKNOWN") {
        if (!form.window_start.trim() || !form.window_end.trim()) {
          setError("除非日期未知，否则必须填写起止时间。");
          return;
        }
        if (fromInputDate(form.window_end, form.timezone) < fromInputDate(form.window_start, form.timezone)) {
          setError("结束时间不能早于开始时间。");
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
        throw new Error(text(first?.message, "议程变更失败。"));
      }
      setMessage(`已提交${displayCode(action)}日历事项的请求。`);
      setFormVisible(false);
      setForm(EMPTY_FORM);
      agendaApi.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法提交议程变更。");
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
      setSummaryError(cause instanceof Error ? cause.message : "无法预览每日议程摘要。");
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
      setSummaryMessage("每日摘要已入队待发送。");
    } catch (cause) {
      setSummaryError(cause instanceof Error ? cause.message : "无法排队每日议程摘要。");
    } finally {
      setSummaryBusy(null);
    }
  }

  async function runAgendaProviderSync() {
    const windowDays = asInt(syncPayload.windowDays, 30);
    if (windowDays < 1 || windowDays > 180) {
      setSyncError("时间范围须为 1 至 180 天。");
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
        throw new Error("无法解析服务商同步回执。");
      }
      setLastSync(receipt);
      setSyncMessage(`同步完成： ${receipt.receipt_id}`);
      agendaApi.refresh();
    } catch (cause) {
      setSyncError(cause instanceof Error ? cause.message : "无法运行服务商同步。");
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
      setError(cause instanceof Error ? cause.message : "无法加载议程历史。");
    } finally {
      setHistoryLoading(null);
    }
  }

  const syncProviderFailures = (receipt: AgendaSyncReceipt | null): string[] => {
    if (receipt === null) return [];
    return receipt.provider_results
      .filter((result) => result.status.toUpperCase() === "FAILED")
      .map((result) =>
        `${result.scope_ref}（${displayCode(result.vendor)}）` + (result.error_code ? `：${displayCode(result.error_code)}` : ""),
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
    <ConsoleShell active="agenda" pageActions={<PageActionMenu ariaLabel="事件日历页操作" items={[
      { id: "create", primary: true, label: "创建日历事项", description: "打开一个新附录只增的催化事件项目", icon: <CalendarPlus aria-hidden="true" />, onSelect: () => { void beginCreate(); } },
      { id: "preview", label: summaryBusy === "preview" ? "预览中…" : "预览日度摘要", description: "生成只读移动版摘要", icon: <Eye aria-hidden="true" />, disabled: summaryBusy !== null, onSelect: () => { void previewSummary(); } },
      { id: "send", label: summaryBusy === "send" ? "排队摘要…" : "队列每日摘要", description: "创建持久通知请求", icon: <Send aria-hidden="true" />, disabled: summaryBusy !== null, onSelect: () => { void sendSummary(); } },
      { id: "refresh", label: agendaApi.loading ? "刷新中…" : "刷新", description: "重新加载已保存的事件日历数据", icon: <RefreshCw aria-hidden="true" className={agendaApi.loading ? "spin" : undefined} />, disabled: agendaApi.loading, onSelect: agendaApi.refresh },
    ]} />}>
      {linkedAgendaScope ? <div className="card-note" role="status">显示关联的研究议程范围。 <Button size="sm" onClick={() => {
        setLinkedAgendaScope(""); setAgendaOffset(0);
        const url = new URL(window.location.href);
        url.searchParams.delete("subject_id"); url.searchParams.delete("agenda_item_id");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }}>显示所有日历事项</Button></div> : null}
          {impactSelection && <CatalystImpactReview key={`${impactSelection.agendaItemId}:${impactSelection.version}`} binding={impactSelection} onClose={closeImpact} onDirty={setImpactDirty} />}
      <DataBoundary loading={agendaApi.loading} error={agendaApi.error}>
        {message && <p className="card-note">{message}</p>}
        {syncMessage && <p className="card-note">{syncMessage}</p>}
        {summaryMessage && <p className="card-note">{summaryMessage}</p>}
        <ErrorNote>{summaryError}</ErrorNote>
        {summaryPreview !== null && (
          <Card className="span-12" kicker="交付预览" title="每日议程摘要" subtitle="只读移动通知预览">
            <p className="agenda-note">只读预览来自 <strong>/api/agenda/summary-preview</strong>.</p>
            <pre className="agenda-summary-preview" aria-label="日度摘要预览">
              {summaryPreview}
            </pre>
          </Card>
        )}
        {summarySendResult !== null && (
          <Card className="span-12" kicker="交付回执" title="待办事项摘要" subtitle="最新通知请求的持久结果">
            <pre className="agenda-summary-preview" aria-label="每日摘要队列回执">
              {summarySendResult}
            </pre>
          </Card>
        )}

        <Card className="span-12" kicker="服务商刷新" title="日历同步">
          <p className="agenda-note">
            查看或刷新日程仅显示已保存的项目。明确的日历同步将获取雅虎美国股票/ETF 日历、上交所/深交所A股股票的中金所报告安排，以及选定的 FRED 发布内容。
          </p>
          <Disclosure className="agenda-sync-disclosure" title="配置服务商日历同步" variant="panel">
          <p className="agenda-note">
            同步范围为已保存的日历范围及下方补充的标的。补充标的须已收录。同步不会刷新账户或自选列表，可通过 FRED 发布编号选择需要核对的宏观日历。
          </p>
          <p className="agenda-note">
            巨潮资讯仅提供最近至多四个报告期的当前预约页。日期按上海时区记录，只精确到日，且可能调整。没有发布时间或完整的修订历史。查询为空或失败不代表没有事件，也不会删除已存事项。
          </p>
          <div className="agenda-sync-grid">
            <label>
              <FieldLabel required>窗口天数</FieldLabel>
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
              <span>标的代码（逗号/换行分隔）</span>
              <Textarea
                rows={2}
                value={syncPayload.instrumentIds}
                onChange={(event) =>
                  setSyncPayload((value) => ({ ...value, instrumentIds: event.target.value }))
                }
              />
            </label>
            <label>
              <span>FRED 发布 ID（可重复，逗号/换行分隔）</span>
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
              同步服务商日历
            </ActionButton>
          </FormActions>
          <ErrorNote>{syncError}</ErrorNote>
          </Disclosure>
          {lastSync ? (
            <div className="agenda-sync-receipt">
              <h3>最后同步回执</h3>
              <div className="agenda-sync-receipt-grid">
                <div><span>运行</span><strong>{text(lastSync.receipt_id)}</strong></div>
                <div><span>状态</span><strong>{displayCode(text(lastSync.status))}</strong></div>
                <div><span>已启动</span><strong>{formatDate(lastSync.started_at)}</strong></div>
                <div><span>已修订</span><strong>{String(lastSync.revised_count)}</strong></div>
                <div><span>未变更</span><strong>{String(lastSync.unchanged_count)}</strong></div>
                <div><span>附录</span><strong>{String(lastSync.appended_count)}</strong></div>
                <div><span>日期漂移</span><strong>{String(lastSync.date_drift_count)}</strong></div>
                <div><span>失败记录</span><strong>{String(lastSync.failed_scope_count)}</strong></div>
              </div>
              <p><strong>已核查信息来源与范围</strong>{" "}{lastSync.provider_results.map((result) => `${displayCode(result.vendor)} · ${result.scope_ref} · ${displayCode(result.status)}，返回 ${result.candidate_count} 条候选记录`).join("；") || "未返回符合条件的范围。"}</p>
              {syncProviderFailures(lastSync).length > 0 && (
                <p>
                  <strong>服务商故障</strong>
                  {" "}
                  <span>{syncProviderFailures(lastSync).join("；")}</span>
                </p>
              )}
              {syncWarnings(lastSync).length > 0 && (
                <p>
                  <strong>注意事项</strong>
                  {" "}
                  <span>{syncWarnings(lastSync).map(agendaLimitationLabel).join(" ") || "—"}</span>
                </p>
              )}
            </div>
          ) : null}
        </Card>

        <Card className="span-12" kicker="计划健康" title="近期事件" subtitle="即将发生的事件、逾期事项及覆盖缺口">
          <div className="agenda-summary-grid">
            <div><span>未来 7 天</span><strong>{String(summary.upcoming7d)}</strong></div>
            <div><span>即将进行</span><strong>{String(summary.upcoming)}</strong></div>
            <div><span>已逾期</span><strong>{String(summary.overdue)}</strong></div>
            <div><span>覆盖缺口</span><strong>{String(summary.coverageGap)}</strong></div>
          </div>
          <div className="agenda-summary-nav">
            <p>使用下方的筛选器按范围、类型或状态查看事项，也可在此编辑草稿、修订或取消事项并查看历史版本。</p>
            <Link className="text-link" href="#agenda-detail">跳转至经理 →</Link>
          </div>
        </Card>

        <Card id="agenda-detail" className="span-12" kicker="仅追加编辑" title="事件管理" subtitle="创建、修订、取消和关闭持久化催化事件项目">
          <p className="agenda-note">
            变更通过以下路径路由 <strong>research_memory_append</strong> 和日历操作规则。每次操作都会追加新版本。只有在关联的事件、报告或证据通过归属与可见性检查，并明确确认关联结果后，待发生事项才能标为已发生。
          </p>

          <div className="workspace-controls agenda-toolbar">
            <label>
              <span>时间区间</span>
              <Select value={timeFilter} onChange={(event) => setTimeFilter(event.target.value as (typeof TIME_FILTERS)[number])}>
                {TIME_FILTERS.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>类型</span>
              <Select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}>
                {kindOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>范围</span>
              <Select value={scopeFilter} onChange={(event) => setScopeFilter(event.target.value as (typeof SCOPE_OPTIONS)[number])}>
                {scopeOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
            <label>
              <span>状态</span>
              <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                {statusOptions.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
              </Select>
            </label>
          </div>

          <ErrorNote>{error}</ErrorNote>

          {formVisible ? (
            <section className="agenda-editor">
            <h3>
                {action === "CREATE" ? "创建事件日历事项" : action === "REVISE" ? "修订事件日历事项" : action === "LINK_OUTCOME" ? (form.outcome_occurred_at ? "修订议程结果" : "日程链接  结果") : "取消事件日历事项"}
              </h3>
              <div className="agenda-editor-grid">
                {action === "CREATE" || action === "REVISE" ? (
                  <>
                    <label>
                      <FieldLabel required={action === "CREATE"}>标题</FieldLabel>
                      <Input
                        required={action === "CREATE"}
                        value={form.title}
                        onChange={(event) => setForm((value) => ({ ...value, title: event.target.value }))}
                        placeholder="例如，TTWO 指引电话"
                      />
                    </label>
                    <label>
                      <FieldLabel required>类型</FieldLabel>
                      <Select required value={form.kind} onChange={(event) => setForm((value) => ({ ...value, kind: event.target.value }))}>
                        {KIND_OPTIONS.map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}
                      </Select>
                    </label>
                    <label>
                      <FieldLabel required>日期确定性</FieldLabel>
                      <Select required value={form.date_certainty} onChange={(event) => setForm((value) => ({ ...value, date_certainty: event.target.value }))}>
                        {DATE_CERTAINTY_OPTIONS.map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}
                      </Select>
                    </label>
                    <label>
                      <FieldLabel required>时区</FieldLabel>
                      <Select required value={form.timezone} onChange={(event) => setForm((value) => ({ ...value, timezone: event.target.value }))}>
                        {TIMEZONE_OPTIONS.map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}
                      </Select>
                    </label>
                    {!(["MACRO_RELEASE", "POLICY"].includes(form.kind)) && <p className="agenda-field-requirement"><RequiredMark />研究标的 ID 或标的 ID</p>}
                    <label>
                      <span>财政周期</span>
                      <Input value={form.fiscal_period} onChange={(event) => setForm((value) => ({ ...value, fiscal_period: event.target.value }))} />
                    </label>
                    <label>
                      <span>研究标的 ID</span>
                      <Input
                        value={form.subject_id}
                        onChange={(event) => setForm((value) => ({ ...value, subject_id: event.target.value }))}
                        list="agenda-subject-list"
                        placeholder="case_..."
                      />
                    </label>
                    <label>
                      <span>标的代码</span>
                      <Input
                        value={form.instrument_id}
                        onChange={(event) => setForm((value) => ({ ...value, instrument_id: event.target.value }))}
                        placeholder="equity:US:AAPL"
                      />
                    </label>
                    <label>
                      <FieldLabel required={form.date_certainty !== "UNKNOWN"}>窗口开始时间</FieldLabel>
                      <Input
                        required={form.date_certainty !== "UNKNOWN"}
                        type="datetime-local"
                        value={form.window_start}
                        onChange={(event) => setForm((value) => ({ ...value, window_start: event.target.value }))}
                        disabled={form.date_certainty === "UNKNOWN"}
                      />
                    </label>
                    <label>
                      <FieldLabel required={form.date_certainty !== "UNKNOWN"}>窗口结束</FieldLabel>
                      <Input
                        required={form.date_certainty !== "UNKNOWN"}
                        type="datetime-local"
                        value={form.window_end}
                        onChange={(event) => setForm((value) => ({ ...value, window_end: event.target.value }))}
                        disabled={form.date_certainty === "UNKNOWN"}
                      />
                    </label>
                    <label>
                      <span>来源引用</span>
                      <Input
                        value={form.source_reference}
                        onChange={(event) => setForm((value) => ({ ...value, source_reference: event.target.value }))}
                      />
                    </label>
                    {action === "CREATE" && (form.separate_meeting || meetingNoticeKey(form)) && (
                      <label>
                        <span><Input type="checkbox" checked={form.separate_meeting ?? false}
                          onChange={event => setForm(value => ({ ...value, separate_meeting: event.target.checked }))} /> 作为单独会议跟踪</span>
                      </label>
                    )}
                    <label className="agenda-textarea-field">
                      <span>预期问题</span>
                      <Textarea rows={2} value={form.expected_question} onChange={(event) => setForm((value) => ({ ...value, expected_question: event.target.value }))} />
                    </label>
                    <label className="agenda-textarea-field">
                      <span>修订说明</span>
                      <Textarea rows={2} value={form.revision_note} onChange={(event) => setForm((value) => ({ ...value, revision_note: event.target.value }))} />
                    </label>
                    <label>
                      <span>来源</span>
                      <Input value="USER_CONFIRMED" disabled />
                    </label>
                    <label>
                      <span>状态</span>
                      <Input value="UPCOMING" disabled />
                    </label>
                  </>
                ) : action === "LINK_OUTCOME" ? (
                  <>
                    <p className="agenda-field-requirement"><RequiredMark />一个已保存的研究事实</p>
                    <label>
                      <span>日历事项 ID</span>
                      <Input value={form.agenda_item_id} disabled />
                    </label>
                    <label>
                      <span>预期版本</span>
                      <Input value={form.expected_version} disabled />
                    </label>
                    <label className="agenda-textarea-field">
                      <span>选择持久研究事实</span>
                      <Select
                        defaultValue=""
                        onChange={(event) => applyOutcomeCandidate(event.target.value)}
                        disabled={candidateApi.loading || outcomeCandidates.length === 0}
                      >
                        <option value="">
                          {candidateApi.loading ? "加载候选对象…" : "选择事件/报告/证据"}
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
                      {candidateApi.error ? <small>候选标的查询不可用： {candidateApi.error}</small> : null}
                    </label>
                    <label>
                      <span>关联事件 ID</span>
                      <Input
                        value={form.event_id}
                        onChange={(event) => setForm((value) => ({ ...value, event_id: event.target.value }))}
                        placeholder="event_..."
                      />
                    </label>
                    <label>
                      <span>关联报告 ID</span>
                      <Input
                        value={form.report_id}
                        onChange={(event) => setForm((value) => ({ ...value, report_id: event.target.value }))}
                        placeholder="report_..."
                      />
                    </label>
                    <label>
                      <span>关联证据 ID</span>
                      <Input
                        value={form.evidence_id}
                        onChange={(event) => setForm((value) => ({ ...value, evidence_id: event.target.value }))}
                        placeholder="evidence_..."
                      />
                    </label>
                    <label>
                      <FieldLabel required={!form.event_id.trim()}>结果发生时间</FieldLabel>
                      <Input
                        type="datetime-local"
                        value={form.outcome_occurred_at}
                        onChange={(event) => setForm((value) => ({ ...value, outcome_occurred_at: event.target.value }))}
                        required={!form.event_id.trim()}
                      />
                    </label>
                    <label className="agenda-textarea-field">
                      <FieldLabel required>结果备注</FieldLabel>
                      <Textarea
                        rows={3}
                        value={form.outcome_note}
                        onChange={(event) => setForm((value) => ({ ...value, outcome_note: event.target.value }))}
                        placeholder="为何这些已存事实导致或修改了议程结果？"
                        required
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      <span>日历事项 ID</span>
                      <Input value={form.agenda_item_id} disabled />
                    </label>
                    <label>
                      <span>预期版本</span>
                      <Input value={form.expected_version} disabled />
                    </label>
                    <label><span>取消通知参考</span>
                      <Input value={form.source_reference} maxLength={1000} onChange={event => setForm(value => ({ ...value, source_reference: event.target.value }))} />
                    </label>
                    <label className="agenda-textarea-field">
                      <FieldLabel required>取消原因</FieldLabel>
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
                <Button onClick={() => setFormVisible(false)}>取消</Button>
<ActionButton busy={busy === action} onClick={() => { void executeAgendaAction(); }} primary>
                  {action === "CREATE" ? "创建" : action === "REVISE" ? "修订" : action === "LINK_OUTCOME" ? (form.outcome_occurred_at ? "修订结果" : "链接结果") : "取消"}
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
            <Empty>当前过滤条件无匹配日历事项。缺少事项并不表示今日无会议安排。</Empty>
          ) : (
            <div className="agenda-list">
              {filtered.map((group) => {
                const latest = group.latest;
                const warnings = asStringList(latest.warning_codes);
                const limitations = asStringList(latest.limitation_codes);
                const sourceVendor = text(latest.source_vendor, text(latest.source_type, "USER_CONFIRMED"));
                const sourceType = text(latest.source_type, "");
                const sourceText = sourceType && sourceType !== sourceVendor ? `${displayCode(sourceType)} · ${displayCode(sourceVendor)}` : displayCode(sourceVendor);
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
                        <strong>{text(latest.title, "无标题日历事项")}</strong>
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
                      <div><span>研究标的/合约</span><strong>{shortId(latest.subject_id)} / {shortId(latest.instrument_id)}</strong></div>
                      <div><span>{isCninfo ? "预约披露日期" : "预计时间及确定性"}</span><strong>{windowText}</strong><small>{displayCode(latest.date_certainty, "未知")}</small></div>
                      <div><span>范围</span><strong>{displayCode(scope)}</strong></div>
                      <div><span>预期问题</span><strong>{text(latest.expected_question, "—")}</strong></div>
                      <div><span>注意事项</span><strong>{warnings.length > 0 ? warnings.map(code => displayCode(code)).join("、") : "无"}</strong></div>
                      <div><span>限制条件</span><strong>{limitations.length > 0 ? limitations.map(agendaLimitationLabel).join(" ") : isCninfo ? "当前预约页面，详情见下文覆盖范围。" : "无"}</strong></div>
                      <div><span>财报期 / 时区</span><strong>{text(latest.fiscal_period, "—")} / {text(latest.timezone, "UTC")}</strong></div>
                      <div><span>已记录</span><strong>{formatDate(latest.recorded_at)}</strong></div>
                    </div>

                    <DescriptionList columns={4} items={[
                      { label: "来源", value: sourceText },
                      { label: "状态", value: displayCode(status) },
                      { label: "修订说明", value: text(latest.revision_note, "—") },
                      { label: "来源引用", value: text(latest.source_reference, "—") },
                      ...(isCninfo ? [
                        { label: "首次本地观测", value: text(latest.source_visible_at, "—"), detail: "此保存版本，并非原始发布时间。" },
                        { label: "最后验证时间", value: text(latest.last_verified_at, "—") },
                        { label: "数据覆盖范围", value: "当前页面 · 最近四期报告周期", detail: "无历史版本或完整的会议修订历史。本地版本仅保留观察到的变更。" },
                      ] : []),
                    ]} />
                    {canReviewMeeting && <MeetingNoticeReview
                      key={`${group.agenda_item_id}:${savedVersion}`}
                      itemId={group.agenda_item_id}
                      version={savedVersion}
                    />}
                    {statusIsOccurred ? (
                      <div className="agenda-item-grid">
                        <div><span>结果发生</span><strong>{formatDate(latest.outcome_occurred_at)}</strong></div>
                        <div><span>结果备注</span><strong>{text(latest.outcome_note, "—")}</strong></div>
                        <div><span>关联事件 ID</span><strong>{linkedEventIds.length > 0 ? linkedEventIds.join(", ") : "—"}</strong></div>
                        <div><span>关联报告 ID</span><strong>{linkedReportIds.length > 0 ? linkedReportIds.join(", ") : "—"}</strong></div>
                        <div><span>关联证据 ID</span><strong>{linkedEvidenceIds.length > 0 ? linkedEvidenceIds.join(", ") : "—"}</strong></div>
                        <div><span>已确认支持证据</span><strong>{resolvedEvidenceIds.length > 0 ? resolvedEvidenceIds.join(", ") : "—"}</strong></div>
                      </div>
                    ) : null}

                    <ActionGroup className="agenda-item-actions" align="end">
                      {statusIsUpcoming ? (
                        <>
                          <ActionButton onClick={() => { beginRevise(group); }}>修订</ActionButton>
                          <ActionButton onClick={() => { beginLinkOutcome(group); }}>链接结果</ActionButton>
                          <ActionButton tone="warning" onClick={() => { beginCancel(group); }}>取消</ActionButton>
                        </>
                      ) : null}
                      {statusIsOccurred ? (
                        <>
                          <ActionButton onClick={() => { beginLinkOutcome(group); }}>修订结果</ActionButton>
                          <ActionButton onClick={() => { openImpact(latest); }}>复核结果影响</ActionButton>
                        </>
                      ) : null}
                      <ActionButton
                        busy={historyLoading === group.agenda_item_id}
                        onClick={() => { void loadVersionHistory(group.agenda_item_id); }}
                      >
                        加载版本历史
                      </ActionButton>
                    </ActionGroup>

                    <Disclosure className="agenda-versions" title={`版本历史（${Math.max(versions.length - 1, 0)}）`} variant="compact">
                      {versions.length <= 1 ? (
                        <p className="agenda-empty">未返回额外的历史版本。</p>
                      ) : (
                        <ul>
                          {versions.slice(1).map((versionItem) => (
                            <li key={`${text(versionItem.agenda_item_id)}-${text(versionItem.version, "0")}-${text(versionItem.recorded_at)}`}>
                              {impactBinding(versionItem) && <Button onClick={() => openImpact(versionItem)}>复核 v{text(versionItem.version)} 影响</Button>}
                              v{text(versionItem.version)} · {displayCode(text(versionItem.status, "UPCOMING"))} · {formatDate(versionItem.recorded_at)} · {agendaWindowLabel(versionItem)}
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
            summary={<small>{agendaTotal || grouped.length} 总计 · 页码 {Math.floor(agendaOffset / 200) + 1}</small>}
          />
        </Card>
      </DataBoundary>
    </ConsoleShell>
  );
}
