"use client";

import { displayCode } from "../lib/display-code";
import { parseSourceRef, sourceKey, type SourceReadRef } from "../lib/research-source-reader";

import { useEffect, useMemo, useRef, useState } from "react";
import { ActionGroup,
  ActionButton,
  Badge,
  Button,
  Card,
  DescriptionList,
  Disclosure,
  Empty,
  ErrorNote,
  FormActions,
  FormField,
  Select,
  Textarea,
  formatDate,
} from "../components/ui";
import { getJson } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { ResearchResultSources, readResearchSourceHandoff, type ResearchSourceHandoff } from "./research-result-sources";
import { EvidenceComparison } from "./evidence-comparison";
import { EvidenceSourceReader } from "./evidence-source-reader";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { parseLocationSelection, type SourceLocationSelection } from "../lib/research-source-locations";
import { PrepareAssociationSuggestions, AssociationSuggestionResults } from "./association-suggestion-panel";
import { associationResultUrl, parseAssociationResult, type AssociationContext, type AssociationDraft, type AssociationIdentity, type AssociationSource, type AssociationSuggestion } from "../lib/association-suggestions";
import { useResearchDraftGuard } from "../lib/research-draft-guard";

type Dict = Record<string, unknown>;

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

export type EvidenceLinks = {
  subject_id: string;
  as_of: string;
  sources: EvidenceSource[];
  sources_has_more: boolean;
  impacts: EvidenceImpact[];
  impact_history: { impact_id: string; version: number; stance: string; state: string; rationale: string; confirmed_at: string | null; confirmed_by: string; thesis_revision_id: string; assumption_id: string; source: SourceReadRef; source_locator?: unknown; source_reviewed_as_of?: unknown }[];
  impacts_has_more: boolean;
  targets: EvidenceTarget[];
  decisions: Decision[];
  coverage: { sources: string; impacts: string; impact_history: string };
};

type ImpactMode = "create" | "revise" | "retract";

type ImpactDraft = {
  mode: ImpactMode;
  impactId: string | null;
  expectedVersion: number | null;
  targetKey: string;
  sourceKey: string;
  stance: "supports" | "contradicts" | "uncertain";
  rationale: string;
  attemptKey: string;
  submittedFingerprint?: string;
  sourceLocation?: SourceLocationSelection | null;
  locationInvalid?: boolean;
};

type Props = {
  subjectId: string;
  onWrite: (toolName: string, request: Dict, confirmation?: string) => Promise<Dict>;
  onRefresh: () => void;
  busy: boolean;
  linksRead?: SharedEvidenceLinksRead;
};

export type SharedEvidenceLinksRead = {
  data: unknown | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
};

function attemptKey(prefix: string, subjectId: string): string {
  return `console-${prefix}-${subjectId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyDraft(subjectId: string): ImpactDraft {
  return {
    mode: "create",
    impactId: null,
    expectedVersion: null,
    targetKey: "",
    sourceKey: "",
    stance: "uncertain",
    rationale: "",
    attemptKey: attemptKey("evidence-impact", subjectId),
  };
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeSnapshot(value: unknown, subjectId: string): EvidenceLinks {
  const root = asObject(value);
  const data = asObject(root.data);
  return {
    subject_id: text(data.subject_id, subjectId),
    as_of: text(data.as_of, ""),
    sources: Array.isArray(data.sources) ? data.sources.map((item) => {
      const sourceItem = asObject(item);
      const rawSourceUrl = typeof sourceItem.source_url === "string" ? sourceItem.source_url.trim() : "";
      return {
        source: parseSourceRef(sourceItem.source) ?? { kind: "EVIDENCE", source_id: "" },
        title: text(sourceItem.title, "无标题来源"),
        source_name: typeof sourceItem.source_name === "string" ? sourceItem.source_name : null,
        source_url: safeHttpUrl(rawSourceUrl),
        source_url_invalid: Boolean(rawSourceUrl && !safeHttpUrl(rawSourceUrl)),
        fact_at: typeof sourceItem.fact_at === "string" ? sourceItem.fact_at : null,
        recorded_at: typeof sourceItem.recorded_at === "string" ? sourceItem.recorded_at : null,
        origin: text(sourceItem.origin, "未知来源"),
        warning_codes: Array.isArray(sourceItem.warning_codes) ? sourceItem.warning_codes.filter((code): code is string => typeof code === "string") : [],
      };
    }).filter((item) => item.source.source_id) : [],
    sources_has_more: data.sources_has_more === true,
    impacts: Array.isArray(data.impacts) ? data.impacts.map((item) => {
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
    targets: Array.isArray(data.targets) ? data.targets.map((item) => {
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
    decisions: Array.isArray(data.decisions) ? data.decisions.map((item) => {
      const decision = asObject(item);
      return { decision_id: text(decision.decision_id, ""), decided_at: text(decision.decided_at, ""), title: text(decision.title, "无标题 决策") };
    }).filter((item) => item.decision_id) : [],
    coverage: {
      sources: text(asObject(data.coverage).sources, "UNKNOWN"),
      impacts: text(asObject(data.coverage).impacts, "UNKNOWN"),
      impact_history: text(asObject(data.coverage).impact_history, "UNKNOWN"),
    },
  };
}

function sourceLabel(item: EvidenceSource): string {
  const ref = item.source;
  const suffix = ref.kind === "MONITOR" && ref.rule_code ? ` · ${ref.rule_code}` : "";
  return `${item.title} · ${displayCode(ref.kind)} · ${ref.source_id}${suffix}`;
}

function impactTargetKey(impact: EvidenceImpact): string {
  return `${impact.thesis_revision_id}:${impact.assumption_id}`;
}

function targetLabel(target: EvidenceTarget): string {
  const current = target.is_current ? "当前版本" : "历史版本";
  return `${target.thesis_title} · v${target.revision_no} · ${current} · ${target.statement}`;
}

function sourceOptionForImpact(impact: EvidenceImpact): EvidenceSource {
  return {
    source: impact.source,
    title: "与本影响相关的历史数据源",
    fact_at: null,
    recorded_at: null,
    origin: "历史不可变参考",
    warning_codes: impact.source_available === false ? ["SOURCE_UNAVAILABLE"] : [],
  };
}

function draftLocation(impact: EvidenceImpact): Pick<ImpactDraft, "sourceLocation" | "locationInvalid"> {
  try { return { sourceLocation: parseLocationSelection(impact.source_locator, impact.source_reviewed_as_of, impact.source.kind), locationInvalid: false }; }
  catch { return { sourceLocation: null, locationInvalid: true }; }
}

export function EvidenceImpactPanel({ subjectId, onWrite, onRefresh, busy, linksRead }: Props) {
  const [snapshot, setSnapshot] = useState<EvidenceLinks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<ImpactDraft | null>(null);
  useResearchDraftGuard(draft !== null, "尚有未保存的证据关联草稿。离开会丢失草稿和所选引用位置，仍要继续吗？");
  const draftRef = useRef(draft); draftRef.current = draft;
  const suggestionOrigins = useRef(new Map<string, string>());
  const [associationOrigin, setAssociationOrigin] = useState<{ identity: AssociationIdentity; context: AssociationContext; binding: AssociationDraft; targetIndex: number } | null>(null);
  const [researchOrigin, setResearchOrigin] = useState<{ url: string; handoff: ResearchSourceHandoff; source: EvidenceSource } | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writeSuccess, setWriteSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (linksRead) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getJson(`/api/research/${encodeURIComponent(subjectId)}/evidence-links`, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        const next = normalizeSnapshot(response, subjectId);
        if (next.subject_id !== subjectId) throw new Error("证据关联属于不同的研究标的。");
        setSnapshot(next);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "证据关联无法读取。");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [linksRead, subjectId, reload]);

  useEffect(() => {
    setDraft(null);
    setAssociationOrigin(null); suggestionOrigins.current.clear();
    setWriteError(null);
    setWriteSuccess(null);
  }, [subjectId]);

  const sharedSnapshot = linksRead?.data == null ? null : normalizeSnapshot(linksRead.data, subjectId);
  const currentSnapshot = linksRead ? sharedSnapshot : snapshot;
  const readLoading = linksRead?.loading ?? loading;
  const readError = linksRead?.error ?? error;
  const sourceCoverageUnavailable = currentSnapshot?.coverage.sources === "UNAVAILABLE";
  const sourceOptions = useMemo(() => {
    const values = [...(currentSnapshot?.sources ?? [])];
    const seen = new Set(values.map((item) => sourceKey(item.source)));
    for (const impact of currentSnapshot?.impacts ?? []) {
      const key = sourceKey(impact.source);
      if (!seen.has(key)) values.push(sourceOptionForImpact(impact));
    }
    if (researchOrigin && !seen.has(sourceKey(researchOrigin.source.source))) values.push(researchOrigin.source);
    if (associationOrigin && !seen.has(sourceKey(associationOrigin.binding.source))) values.push({ source: associationOrigin.binding.source, title: "来自已保存建议的对应来源", fact_at: null, recorded_at: null, origin: "已保存的关联结果", warning_codes: [] });
    return values;
  }, [currentSnapshot, researchOrigin, associationOrigin]);
  const targetOptions = [...(currentSnapshot?.targets ?? [])];
  if (associationOrigin && !targetOptions.some(target => target.thesis_revision_id === associationOrigin.binding.target.thesis_revision_id && target.assumption_id === associationOrigin.binding.target.assumption_id)) targetOptions.push({ ...associationOrigin.binding.target, thesis_title: "拟定投资判断" });

  function useSuggestion(binding: AssociationDraft, suggestion: AssociationSuggestion, context: AssociationContext, identity: AssociationIdentity) {
    if (binding.subject_id !== subjectId || busy) return;
    const current = draftRef.current;
    const unchangedOrigin = current && suggestionOrigins.current.get(context.material_fingerprint) === JSON.stringify(current);
    if (current && !unchangedOrigin && !window.confirm("证据关联草稿已修改或属于另一项操作。是否用这条建议替换当前草稿？尚未提交或确认候选项。")) return;
    setResearchOrigin(null); setAssociationOrigin({ identity, context, binding, targetIndex: suggestion.target_index });
    setDraft({ ...emptyDraft(subjectId), mode: binding.action, impactId: binding.impact_id, expectedVersion: binding.expected_version, targetKey: `${binding.target.thesis_revision_id}:${binding.target.assumption_id}`, sourceKey: sourceKey(binding.source), sourceLocation: { locator: binding.source_locator, asOf: binding.source_reviewed_as_of }, stance: suggestion.stance, rationale: suggestion.rationale });
    setWriteError(null); setWriteSuccess("建议已复制到可编辑的链接草稿中。在提出候选前，请先复核其理由和局限性。");
  }

  function startCreate() {
    setAssociationOrigin(null);
    setResearchOrigin(null);
    setWriteError(null);
    setWriteSuccess(null);
    setDraft(emptyDraft(subjectId));
  }

  function startRevise(impact: EvidenceImpact) {
    setAssociationOrigin(null);
    setResearchOrigin(null);
    setWriteError(null);
    setWriteSuccess(null);
    setDraft({
      mode: "revise",
      ...draftLocation(impact),
      impactId: impact.impact_id,
      expectedVersion: impact.version,
      targetKey: impactTargetKey(impact),
      sourceKey: sourceKey(impact.source),
      stance: impact.stance === "supports" || impact.stance === "contradicts" ? impact.stance : "uncertain",
      rationale: impact.rationale,
      attemptKey: attemptKey("evidence-impact-revise", subjectId),
    });
  }

  function startRetract(impact: EvidenceImpact) {
    setAssociationOrigin(null);
    setResearchOrigin(null);
    setWriteError(null);
    setWriteSuccess(null);
    setDraft({
      mode: "retract",
      impactId: impact.impact_id,
      expectedVersion: impact.version,
      targetKey: impactTargetKey(impact),
      sourceKey: sourceKey(impact.source),
      stance: impact.stance === "supports" || impact.stance === "contradicts" ? impact.stance : "uncertain",
      rationale: "",
      attemptKey: attemptKey("evidence-impact-retract", subjectId),
    });
  }

  function selectedTarget(): EvidenceTarget | null {
    return targetOptions.find((target) => `${target.thesis_revision_id}:${target.assumption_id}` === draft?.targetKey) ?? null;
  }

  function selectedSource(): EvidenceSource | null {
    return sourceOptions.find((source) => sourceKey(source.source) === draft?.sourceKey) ?? null;
  }

  async function submitImpact() {
    if (!draft || !currentSnapshot || readLoading || readError) return;
    setWriteError(null);
    setWriteSuccess(null);
    if (!draft.rationale.trim()) { setWriteError("每个证据关联提案都需要有理由。"); return; }
    if (sourceCoverageUnavailable && draft.mode !== "retract") { setWriteError("源覆盖范围不可用。新的证据关联提案被阻断，直到恢复。"); return; }
    const target = selectedTarget();
    const source = selectedSource();
    if (draft.mode !== "retract" && !target) { setWriteError("请选择一个可读的投资判断修订版和假设目标。"); return; }
    if (draft.mode !== "retract" && draft.locationInvalid) { setWriteError("已保存的字段位置无法读取。请明确选择可读取的字段，或在提出修订前使用完整源数据。"); return; }
    if (draft.mode !== "retract" && !source) { setWriteError("在提出此链接前，请先选择可读的来源。"); return; }
    if (!draft.impactId && draft.mode !== "create") { setWriteError("所选影响已不可用。请刷新后重试。"); return; }
    const payload: Dict = draft.mode === "retract"
      ? { kind: "evidence_impact", action: "retract", impact_id: draft.impactId, expected_version: draft.expectedVersion, rationale: draft.rationale.trim() }
      : {
        kind: "evidence_impact",
        action: draft.mode,
        ...(draft.mode === "revise" ? { impact_id: draft.impactId, expected_version: draft.expectedVersion } : {}),
        thesis_revision_id: target?.thesis_revision_id,
        assumption_id: target?.assumption_id,
        source: source?.source,
        ...(draft.sourceLocation ? { source_locator: draft.sourceLocation.locator, source_reviewed_as_of: draft.sourceLocation.asOf } : {}),
        stance: draft.stance,
        rationale: draft.rationale.trim(),
      };
    if (researchOrigin) {
      try {
        const current = await readResearchSourceHandoff(researchOrigin.url, subjectId);
        if (current.context_status !== "CURRENT" || !current.sources.some((item) => sourceKey(item.source) === draft.sourceKey)) throw new Error("准备的问题或来源已变更。请重新准备研究。");
        if (current.context.thesis_revision_id && draft.targetKey !== `${current.context.thesis_revision_id}:${current.context.assumption_id}`) throw new Error("此结果基于不同的假设。取消此草稿以创建独立链接。");
      } catch (cause) { setWriteError(cause instanceof Error ? cause.message : "源数据不可用"); return; }
    }
    if (associationOrigin) {
      try {
        const fresh = parseAssociationResult(await getJson(associationResultUrl(associationOrigin.identity, associationOrigin.targetIndex)), associationOrigin.identity, associationOrigin.targetIndex);
        const current = fresh.targets.find(item => item.target_index === associationOrigin.targetIndex);
        if (!current?.available || !current.draft || JSON.stringify(current.draft) !== JSON.stringify(associationOrigin.binding)) throw new Error("数据源、假设或现有关联已变更。在提出建议前，请重新阅读已保存的建议，您的草稿已保留。");
        if (draftRef.current !== draft) throw new Error("您的草稿在绑定审核期间被修改。请复核并重新提交。");
      } catch (cause) { setWriteError(cause instanceof Error ? cause.message : "已保存的关联绑定不可用。"); return; }
    }
    const fingerprint = JSON.stringify(payload);
    const submissionKey = draft.submittedFingerprint && draft.submittedFingerprint !== fingerprint ? attemptKey("evidence-impact", subjectId) : draft.attemptKey;
    setDraft({ ...draft, attemptKey: submissionKey, submittedFingerprint: fingerprint });
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: subjectId,
        payload,
        proposed_by: "user",
        proposed_by_rationale: draft.rationale.trim(),
        idempotency_key: submissionKey,
      }, "research_judgment_propose");
      setDraft(null); setAssociationOrigin(null);
      setWriteSuccess("已生成候选提案。请在“待确认候选”中复核。");
      onRefresh();
      if (linksRead) linksRead.refresh(); else setReload((value) => value + 1);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : "证据关联提案失败。");
    }
  }

  const effectiveSnapshot = currentSnapshot;
  return <Card id="research-section-evidence-impact" className="research-evidence-card" kicker="证据工作流" title="假设关联" description="将可靠来源精确连接到其所支持、反驳或留下不确定的特定投资判断修订版和假设。每次变更将生成一个可复核的候选项。">
    <ActionGroup className="research-form-actions">
      <ActionButton onClick={startCreate} disabled={Boolean(draft) || sourceCoverageUnavailable}>将证据关联到投资判断</ActionButton>
      <Button type="button" disabled={readLoading} onClick={() => { if (linksRead) linksRead.refresh(); else setReload((value) => value + 1); }}>{readLoading ? "刷新中…" : "刷新证据关联"}</Button>
    </ActionGroup>
    {readLoading && <p role="status">加载已存证据关联…</p>}
    {readError && <ErrorNote role="alert">无法读取证据关联。请在来源恢复后再提交变更。 {readError}</ErrorNote>}
    {sourceCoverageUnavailable && <ErrorNote role="alert">来源覆盖范围不可用。新的证据-链接提案仍处于禁用状态，已保存的历史链接仍会显示。</ErrorNote>}
    {effectiveSnapshot && <>
      <DescriptionList columns={3} items={[{ label: "来源", value: <Badge value={effectiveSnapshot.coverage.sources} /> }, { label: "影响", value: <Badge value={effectiveSnapshot.coverage.impacts} /> }, { label: "快照时间", value: formatDate(effectiveSnapshot.as_of) }]} />
      {effectiveSnapshot.sources_has_more && <p className="muted" role="status">最近的来源有边界限制。历史链接保留其不可变的来源 ID。</p>}
      {writeSuccess && <div className="inline-success" role="status">{writeSuccess}</div>}
      {writeError && <ErrorNote role="alert">{writeError}</ErrorNote>}
      <ResearchResultSources subjectId={subjectId} disabled={Boolean(draft) || busy || readLoading} onUse={(source, handoff, url) => {
      if (draft || busy) return;
      setResearchOrigin({ source, handoff, url });
      const targetKey = handoff.context.thesis_revision_id ? `${handoff.context.thesis_revision_id}:${handoff.context.assumption_id}` : "";
      const existing = currentSnapshot?.impacts.find((impact) => impact.state === "ACTIVE" && impactTargetKey(impact) === targetKey && sourceKey(impact.source) === sourceKey(source.source));
      setDraft({ ...emptyDraft(subjectId), sourceKey: sourceKey(source.source), targetKey,
        ...(existing ? { ...draftLocation(existing), mode: "revise" as const, impactId: existing.impact_id, expectedVersion: existing.version, stance: existing.stance === "supports" || existing.stance === "contradicts" ? existing.stance : "uncertain" as const } : {}) });
      setWriteError(null); setWriteSuccess(null);
    }} />
    <AssociationSuggestionResults subjectId={subjectId} disabled={busy || readLoading} onUse={useSuggestion} />
    <EvidenceComparison subjectId={subjectId} snapshot={effectiveSnapshot} linksRead={linksRead} />
      {draft && <section className="continuity-editor" aria-label={`${draft.mode === "create" ? "创建" : draft.mode === "revise" ? "修订" : "撤回"}证据关联`}>
        {researchOrigin && <p>准备问题v{researchOrigin.handoff.context.question_version} · 截止日期 {formatDate(researchOrigin.handoff.context.evidence_cutoff)}。此草稿保留了完全相同的上下文。</p>}
      <div className="continuity-heading"><div><p className="card-kicker">候选草稿</p><h3>{draft.mode === "create" ? "链接证据" : draft.mode === "revise" ? "修订证据关联" : "撤回证据关联"}</h3></div><Badge value="PENDING_REVIEW" /></div>
        {draft.mode === "retract" ? <DescriptionList columns={3} items={[{ label: "影响", value: draft.impactId ?? "—" }, { label: "预期版本", value: `v${draft.expectedVersion ?? 1}` }, { label: "当前链接", value: `${displayCode(draft.stance)} · ${draft.sourceKey}` }]} /> : <div className="research-form-grid">
          <FormField label="投资判断修订与假设" required={!associationOrigin}><Select disabled={busy || Boolean(associationOrigin)} required={!associationOrigin} aria-required={!associationOrigin} value={draft.targetKey} onChange={(event) => setDraft({ ...draft, targetKey: event.target.value })}><option value="">请选择已复核的目标</option>{targetOptions.map((target) => <option key={`${target.thesis_revision_id}:${target.assumption_id}`} value={`${target.thesis_revision_id}:${target.assumption_id}`}>{targetLabel(target)}</option>)}</Select></FormField>
          <FormField label="证据来源" required={!associationOrigin}><Select disabled={busy || Boolean(associationOrigin)} required={!associationOrigin} aria-required={!associationOrigin} value={draft.sourceKey} onChange={(event) => setDraft({ ...draft, sourceKey: event.target.value, sourceLocation: null, locationInvalid: false })}><option value="">选择来源</option>{sourceOptions.map((source) => <option key={sourceKey(source.source)} value={sourceKey(source.source)}>{sourceLabel(source)}</option>)}</Select></FormField>
          <FormField label="立场" required><Select disabled={busy} required aria-required="true" value={draft.stance} onChange={(event) => setDraft({ ...draft, stance: event.target.value as ImpactDraft["stance"] })}><option value="uncertain">不确定</option><option value="supports">支持</option><option value="contradicts">反驳</option></Select></FormField>
          {selectedTarget() && <div className="research-field"><span>目标标的</span><p>{targetLabel(selectedTarget() as EvidenceTarget)}</p><small>固定此版本将记录你的解读，它不会改变投资判断。</small></div>}
        </div>}
        <FormField label="判断依据" required><Textarea disabled={busy} required aria-required="true" rows={4} value={draft.rationale} onChange={(event) => setDraft({ ...draft, rationale: event.target.value })} placeholder="请解释该来源如何改变对本投资判断假设的解读。" /></FormField>
        {draft.mode !== "retract" && selectedSource() && <p className="muted">来源范围： {sourceLabel(selectedSource() as EvidenceSource)}. 记录 {formatDate((selectedSource() as EvidenceSource).recorded_at)}.</p>}
        {draft.mode !== "retract" && selectedSource() && <>
          {draft.locationInvalid ? <ErrorNote role="alert">保存的字段位置不可用。请选择字段，或明确使用完整源内容来修改此链接。</ErrorNote> : <SavedEvidenceLocation subjectId={subjectId} source={(selectedSource() as EvidenceSource).source} locator={draft.sourceLocation?.locator} asOf={draft.sourceLocation?.asOf} />}
          {!associationOrigin && (draft.sourceLocation || draft.locationInvalid) && <Button type="button" disabled={busy} onClick={() => setDraft({ ...draft, sourceLocation: null, locationInvalid: false })}>使用完整来源</Button>}
          <EvidenceSourceReader subjectId={subjectId} source={(selectedSource() as EvidenceSource).source} asOf={researchOrigin?.handoff.context.evidence_cutoff ?? effectiveSnapshot.as_of} disabled={busy || Boolean(associationOrigin)} onSelectLocation={(selection) => setDraft((current) => current && current.mode !== "retract" && current.sourceKey === draft.sourceKey ? { ...current, sourceLocation: selection, locationInvalid: false } : current)} />
        </>}
        {draft.mode !== "retract" && draft.sourceLocation && !draft.locationInvalid && selectedSource() && !associationOrigin && <PrepareAssociationSuggestions subjectId={subjectId} source={(selectedSource() as EvidenceSource).source as AssociationSource} location={draft.sourceLocation} targets={targetOptions} disabled={busy || readLoading || Boolean(readError)} draftFingerprint={JSON.stringify(draft)} onPrepared={(context, origin) => { suggestionOrigins.current.set(context.material_fingerprint, origin); }} />}
        {associationOrigin && <p>源字段和假设保持与已保存建议绑定。您可以编辑立场和理由，取消此草稿以选择其他源或假设。</p>}
        <FormActions className="research-form-actions"><Button type="button" disabled={busy} onClick={() => { setDraft(null); setAssociationOrigin(null); setResearchOrigin(null); }}>取消</Button>
<ActionButton onClick={() => { void submitImpact(); }} busy={busy} disabled={readLoading || Boolean(readError) || (sourceCoverageUnavailable && draft.mode !== "retract")} primary>提交提议</ActionButton></FormActions>
      </section>}
      <div className="research-selection-subhead"><strong>已保存的证据关联 · {effectiveSnapshot.impacts.filter((impact) => impact.state === "ACTIVE").length + effectiveSnapshot.impacts.filter((impact) => impact.state === "RETRACTED").length}</strong></div>
      {effectiveSnapshot.impacts.filter((impact) => impact.state === "ACTIVE").length === 0 && effectiveSnapshot.impacts.filter((impact) => impact.state === "RETRACTED").length === 0 ? <Empty>目前尚无证据关联已确认该研究标的。</Empty> : <div className="research-selection-list">{[...effectiveSnapshot.impacts.filter((impact) => impact.state === "ACTIVE"), ...effectiveSnapshot.impacts.filter((impact) => impact.state === "RETRACTED")].map((impact) => {
        const target = effectiveSnapshot.targets.find((item) => impactTargetKey(impact) === `${item.thesis_revision_id}:${item.assumption_id}`);
        return <article className="research-selection-item" key={`${impact.impact_id}:${impact.version}`}><div><strong>{target?.thesis_title ?? "历史投资判断修订"} · {displayCode(impact.stance)}</strong><small>{target ? `v${target.revision_no} · ${target.statement}` : `投资判断修订 ${impact.thesis_revision_id} · 假设 ${impact.assumption_id}`}</small><small>{displayCode(impact.source.kind)} · {impact.source.source_id}{impact.source.monitor_id ? ` · 监控 ${impact.source.monitor_id}` : ""}{impact.source.rule_code ? ` · ${impact.source.rule_code}` : ""}</small><p>{impact.rationale}</p><small>v{impact.version} · 确认 {formatDate(impact.confirmed_at)}{impact.confirmed_by ? ` · 确认人 ${displayCode(impact.confirmed_by)}` : ""}</small><SavedEvidenceLocation subjectId={subjectId} source={impact.source} locator={impact.source_locator} asOf={impact.source_reviewed_as_of} />{impact.source_available === false && <span className="muted" role="status">历史源目前不可用，不可变链接仍保留。</span>}{effectiveSnapshot.impact_history.some((row) => row.impact_id === impact.impact_id && row.version < impact.version) && <Disclosure title="复核历史"><ul>{effectiveSnapshot.impact_history.filter((row) => row.impact_id === impact.impact_id).map((row) => <li key={row.version}><strong>v{row.version} · {displayCode(row.state)} · {displayCode(row.stance)}</strong><p>{row.rationale}</p><small>{displayCode(row.source.kind)} · {row.source.source_id}{row.source.monitor_id ? ` · ${row.source.monitor_id} / ${row.source.rule_code}` : ""} · 投资判断修订 {row.thesis_revision_id} · 假设 {row.assumption_id}</small><small>{formatDate(row.confirmed_at)} · {displayCode(row.confirmed_by)}</small><SavedEvidenceLocation subjectId={subjectId} source={row.source} locator={row.source_locator} asOf={row.source_reviewed_as_of} /></li>)}</ul></Disclosure>}</div><ActionGroup className="research-selection-actions" align="end"><Badge value={impact.state} />{impact.state === "ACTIVE" && <><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startRevise(impact)}>修订</Button><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startRetract(impact)}>撤回</Button></>}</ActionGroup></article>;
      })}</div>}
      {["PARTIAL", "UNAVAILABLE"].includes(effectiveSnapshot.coverage.impact_history) && <p role="status">此视图中的复核历史不完整，已保存的版本仍被保留。</p>}
      {effectiveSnapshot.impacts_has_more && <p className="muted" role="status">历史证据关联仍超出本视图的边界。</p>}
    </>}
  </Card>;
}
