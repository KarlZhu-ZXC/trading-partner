import { envelopeData, listOf } from "../lib/api";
import { textDash as text } from "../lib/coerce";
import { ResearchWriteRejected } from "./use-thesis-proposal";

export type Dict = Record<string, unknown>;
export type SubjectAggregate = { subject?: Dict; state?: Dict; summary?: { thesis_count: number | null; search_text: string; available: boolean } };

export function isNoteDraftSubject(subject: Dict | undefined, instrumentId: string | null): boolean {
  return Boolean(instrumentId && subject?.primary_instrument_id === instrumentId
    && ["active", "draft"].includes(text(subject.status, "").toLowerCase()));
}

export type MonitorAggregate = { monitor?: Dict; [key: string]: unknown };

export const SUBJECT_STATUSES = ["draft", "active", "archived"];
export const SUBJECT_TYPES = ["company", "theme", "macro", "catalyst", "portfolio_concern"];
export const THESIS_ROLES = ["primary", "sub", "competitor", "bear"];
export const THESIS_STATUSES = ["draft", "active", "strengthened", "weakened", "invalidated", "archived"];
export const LIVE_THESIS_STATUSES = new Set(["active", "strengthened", "weakened"]);
export const CONFIDENCE_BANDS = ["low", "medium", "high"];
export const RATINGS = ["avoid", "watch", "speculative_buy", "buy", "sell", "hold"];

const labels: Record<string, string> = {
  draft: "草稿",
  active: "跟踪中",
  archived: "已归档",
  company: "公司",
  theme: "主题",
  macro: "宏观",
  catalyst: "催化事件",
  portfolio_concern: "组合关注事项",
  primary: "主判断",
  sub: "子判断",
  competitor: "竞争性判断",
  bear: "看空判断",
  strengthened: "增强",
  weakened: "减弱",
  invalidated: "已失效",
  low: "低",
  medium: "中",
  high: "高",
  avoid: "回避",
  watch: "观察",
  speculative_buy: "试探性买入",
  buy: "买入",
  sell: "卖出",
  hold: "持有",
  soft: "提醒",
  hard: "硬性条件",
};
export function optionLabel(value: string): string {
  if (Object.hasOwn(labels, value)) return labels[value];
  return value.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

export const INVALIDATION_SEVERITIES = ["soft", "hard"];
export const ATTACHED_INSTRUMENT_STATUSES = new Set(["watching", "shortlisted", "selected"]);
export const RESEARCH_MODULES = [
  { key: "overview", label: "概览" },
  { key: "quick-review", label: "快速回顾" },
  { key: "instruments", label: "关联标的" },
  { key: "thesis", label: "研究判断" },
  { key: "evidence", label: "研究证据" },
  { key: "trade-plan", label: "交易计划" },
  { key: "valuation", label: "估值" },
  { key: "calibration", label: "校准" },
  { key: "history", label: "历史" },
  { key: "monitors", label: "监控" },
] as const;
export type ResearchModule = (typeof RESEARCH_MODULES)[number]["key"];
export const RESEARCH_MODULE_KEYS = new Set<string>(RESEARCH_MODULES.map((module) => module.key));
export const RESEARCH_PAGE_SIZE = {
  initial: 6,
  // The legacy observer measured the outer Research index. EntityBrowser sits
  // inside the 16px card padding and keeps the same effective breakpoints.
  getSize: (width: number) => { const outerWidth = width + 34; return outerWidth >= 900 ? 6 : outerWidth >= 720 ? 5 : outerWidth >= 560 ? 4 : outerWidth >= 420 ? 3 : outerWidth >= 300 ? 2 : 1; },
  target: "container" as const,
};

export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function stateData(item: SubjectAggregate): Dict | null {
  return envelopeData<Dict>(item.state);
}

export function stateError(state: Dict | undefined): string | null {
  if (!state || state.ok !== false) return null;
  const first = Array.isArray(state.errors) ? state.errors[0] as Dict | undefined : undefined;
  return first ? `${text(first.code, "RESEARCH_STATE_READ_FAILED")} · ${text(first.message, "Unable to read Thesis")}` : "Research state read failed; no error details returned.";
}

export function latestRevisionByThesis(revisions: Dict[]): Map<string, Dict> {
  return new Map(revisions.map((revision) => [String(revision.thesis_id ?? ""), revision]));
}

export function subjectSearchText(item: SubjectAggregate): string {
  if (item.summary) return item.summary.search_text.toLocaleLowerCase();
  const researchSubject = item.subject ?? {};
  const state = stateData(item) ?? {};
  const theses = listOf<Dict>(state, "theses");
  const revisions = listOf<Dict>(state, "latest_revisions");
  return [
    researchSubject.title,
    researchSubject.summary,
    researchSubject.primary_instrument_id,
    ...stringList(researchSubject.topic_tags),
    ...theses.flatMap((thesis) => [thesis.title, thesis.role, thesis.status]),
    ...revisions.flatMap((revision) => [revision.statement, revision.rating, revision.confidence_band]),
  ].map(String).join(" ").toLocaleLowerCase();
}

export function idempotencyKey(prefix: string): string {
  return `console-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function resultEnvelope(response: Dict): Dict {
  const result = response.result;
  return result && typeof result === "object" ? result as Dict : response;
}

export function assertEnvelopeSuccess(response: Dict): Dict {
  const envelope = resultEnvelope(response);
  if (envelope.ok === false) {
    const first = Array.isArray(envelope.errors) ? envelope.errors[0] as Dict | undefined : undefined;
    const code = text(first?.code, "WRITE_FAILED");
    const message = `${code} · ${text(first?.message, "Local write failed")}`;
    if (["INPUT_VALIDATION_ERROR", "RESEARCH_STATE_CONFLICT", "INVESTMENT_CASE_NOT_FOUND", "THESIS_NOT_FOUND"].includes(code)) {
      throw new ResearchWriteRejected(message);
    }
    throw new Error(message);
  }
  return envelope;
}

export type SubjectDraft = {
  subjectType: string;
  title: string;
  summary: string;
  instrument: string;
  tags: string;
  linkedSubjectIds: string;
};

export const EMPTY_SUBJECT_DRAFT: SubjectDraft = {
  subjectType: "company",
  title: "",
  summary: "",
  instrument: "",
  tags: "",
  linkedSubjectIds: "",
};

export function subjectDraftFrom(researchSubject: Dict): SubjectDraft {
  return {
    subjectType: text(researchSubject.subject_type, "company"),
    title: text(researchSubject.title, ""),
    summary: text(researchSubject.summary, ""),
    instrument: text(researchSubject.primary_instrument_id, ""),
    tags: stringList(researchSubject.topic_tags).join(", "),
    linkedSubjectIds: stringList(researchSubject.linked_subject_ids).join(", "),
  };
}

export function splitList(value: string): string[] {
  return value.split(/[\n,，]/).map((item) => item.trim()).filter(Boolean);
}
