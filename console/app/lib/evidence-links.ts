import { asObject, textDash as text } from "./coerce.ts";
import { safeHttpUrl } from "./presentation-links.ts";
import { parseSourceRef, sourceKey, type SourceReadRef } from "./research-source-reader.ts";

export type EvidenceSource = {
  source: SourceReadRef;
  title: string;
  source_name?: string | null;
  source_url?: string | null;
  source_url_invalid?: boolean;
  fact_at: string | null;
  recorded_at: string | null;
  origin: string;
  warning_codes: string[];
};

export type EvidenceImpact = {
  impact_id: string;
  version: number;
  subject_id: string;
  thesis_id: string;
  thesis_revision_id: string;
  assumption_id: string;
  source: SourceReadRef;
  stance: "supports" | "contradicts" | "uncertain" | string;
  rationale: string;
  state: "ACTIVE" | "RETRACTED" | string;
  confirmed_at: string | null;
  confirmed_by: string | null;
  candidate_id: string | null;
  source_available?: boolean;
  source_locator?: unknown;
  source_reviewed_as_of?: unknown;
};

export type EvidenceTarget = {
  thesis_id: string;
  thesis_revision_id: string;
  revision_no: number;
  thesis_title: string;
  assumption_id: string;
  statement: string;
  is_current: boolean;
};

type Decision = { decision_id: string; decided_at: string; title: string };

export function exactTargetKey(target: Pick<EvidenceTarget, "thesis_revision_id" | "assumption_id">): string {
  return `${target.thesis_revision_id}:${target.assumption_id}`;
}

// Retain the first match, including when a later page repeats a historical reference.
function firstByKey<T>(rows: T[], keyOf: (row: T) => string): Map<string, T> {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!byKey.has(key)) byKey.set(key, row);
  }
  return byKey;
}

export function normalizeEvidenceLinks(data: Record<string, unknown>, subjectId: string) {
  const coverage = asObject(data.coverage);
  const snapshot = {
    as_of: text(data.as_of, ""),
    sources: Array.isArray(data.sources) ? data.sources.map((item): EvidenceSource => {
      const sourceItem = asObject(item);
      const rawSourceUrl = typeof sourceItem.source_url === "string" ? sourceItem.source_url.trim() : "";
      const sourceUrl = safeHttpUrl(rawSourceUrl);
      return {
        source: parseSourceRef(sourceItem.source) ?? { kind: "EVIDENCE", source_id: "" },
        title: text(sourceItem.title, "无标题来源"),
        source_name: typeof sourceItem.source_name === "string" ? sourceItem.source_name : null,
        source_url: sourceUrl,
        source_url_invalid: Boolean(rawSourceUrl && !sourceUrl),
        fact_at: typeof sourceItem.fact_at === "string" ? sourceItem.fact_at : null,
        recorded_at: typeof sourceItem.recorded_at === "string" ? sourceItem.recorded_at : null,
        origin: text(sourceItem.origin, "未知来源"),
        warning_codes: Array.isArray(sourceItem.warning_codes) ? sourceItem.warning_codes.filter((code): code is string => typeof code === "string") : [],
      };
    }).filter((item) => item.source.source_id) : [],
    sources_has_more: data.sources_has_more === true,
    impacts: Array.isArray(data.impacts) ? data.impacts.map((item): EvidenceImpact => {
      const impact = asObject(item);
      return {
        impact_id: text(impact.impact_id, ""),
        version: typeof impact.version === "number" ? impact.version : 1,
        subject_id: text(impact.subject_id, subjectId),
        thesis_id: text(impact.thesis_id, ""),
        thesis_revision_id: text(impact.thesis_revision_id, ""),
        assumption_id: text(impact.assumption_id, ""),
        source: parseSourceRef(impact.source) ?? { kind: "EVIDENCE", source_id: "" },
        stance: typeof impact.stance === "string" && impact.stance.trim() ? impact.stance : "UNKNOWN",
        rationale: text(impact.rationale, ""),
        state: typeof impact.state === "string" && impact.state.trim() ? impact.state : "UNKNOWN",
        confirmed_at: typeof impact.confirmed_at === "string" ? impact.confirmed_at : null,
        confirmed_by: typeof impact.confirmed_by === "string" ? impact.confirmed_by : null,
        candidate_id: typeof impact.candidate_id === "string" ? impact.candidate_id : null,
        source_locator: impact.source_locator,
        source_reviewed_as_of: impact.source_reviewed_as_of,
        source_available: typeof impact.source_available === "boolean" ? impact.source_available : undefined,
      };
    }).filter((item) => item.impact_id) : [],
    impact_history: Array.isArray(data.impact_history) ? data.impact_history.map((value) => {
      const row = asObject(value);
      return { impact_id: text(row.impact_id, ""), version: typeof row.version === "number" ? row.version : 1, stance: text(row.stance), state: text(row.state), rationale: text(row.rationale), confirmed_at: typeof row.confirmed_at === "string" ? row.confirmed_at : null, confirmed_by: text(row.confirmed_by), thesis_revision_id: text(row.thesis_revision_id), assumption_id: text(row.assumption_id), source: parseSourceRef(row.source) ?? { kind: "EVIDENCE", source_id: "" }, source_locator: row.source_locator, source_reviewed_as_of: row.source_reviewed_as_of };
    }) : [],
    impacts_has_more: data.impacts_has_more === true,
    targets: Array.isArray(data.targets) ? data.targets.map((item): EvidenceTarget => {
      const target = asObject(item);
      return {
        thesis_id: text(target.thesis_id, ""),
        thesis_revision_id: text(target.thesis_revision_id, ""),
        revision_no: typeof target.revision_no === "number" ? target.revision_no : 0,
        thesis_title: text(target.thesis_title, "无标题投资判断"),
        assumption_id: text(target.assumption_id, ""),
        statement: text(target.statement, "未命名假设"),
        is_current: target.is_current === true,
      };
    }).filter((item) => item.thesis_revision_id && item.assumption_id) : [],
    decisions: Array.isArray(data.decisions) ? data.decisions.map((item): Decision => {
      const decision = asObject(item);
      return { decision_id: text(decision.decision_id, ""), decided_at: text(decision.decided_at, ""), title: text(decision.title, "无标题决策") };
    }).filter((item) => item.decision_id) : [],
    question_history: Array.isArray(data.question_history) ? data.question_history.map((item) => {
      const history = asObject(item);
      return {
        candidate_id: text(history.candidate_id, ""),
        question_id: text(history.question_id, ""),
        reviewed_at: typeof history.reviewed_at === "string" ? history.reviewed_at : null,
        reviewed_by: typeof history.reviewed_by === "string" ? history.reviewed_by : null,
        action: text(history.action, "UPDATE"),
        payload: asObject(history.payload),
      };
    }).filter((item) => item.candidate_id && item.question_id) : [],
    coverage: {
      decisions: text(coverage.decisions, "UNKNOWN"),
      sources: text(coverage.sources, "UNKNOWN"),
      targets: text(coverage.targets, "UNKNOWN"),
      impacts: text(coverage.impacts, "UNKNOWN"),
      impact_history: text(coverage.impact_history, "UNKNOWN"),
    },
  };
  const activeImpacts = snapshot.impacts.filter(item => item.state === "ACTIVE");
  const savedImpacts = [...activeImpacts, ...snapshot.impacts.filter(item => item.state === "RETRACTED")];
  const historyByImpact = new Map<string, typeof snapshot.impact_history>();
  for (const row of snapshot.impact_history) {
    const group = historyByImpact.get(row.impact_id);
    if (group) group.push(row);
    else historyByImpact.set(row.impact_id, [row]);
  }
  return {
    ...snapshot,
    activeImpacts,
    savedImpacts,
    historyByImpact,
    sourceByKey: firstByKey(snapshot.sources, item => sourceKey(item.source)),
    targetByKey: firstByKey(snapshot.targets, exactTargetKey),
  };
}

export type EvidenceLinks = ReturnType<typeof normalizeEvidenceLinks>;

export type SharedEvidenceLinksRead = {
  snapshot: EvidenceLinks | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
};
