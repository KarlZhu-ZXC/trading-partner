"use client";

import { exactTargetKey, type EvidenceImpact, type EvidenceSource, type EvidenceTarget, type SharedEvidenceLinksRead } from "../lib/evidence-links";
import { displayCode } from "../lib/display-code";
import { sourceKey } from "../lib/research-source-reader";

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
import { ResearchResultSources, readResearchSourceHandoff, type ResearchSourceHandoff } from "./research-result-sources";
import { EvidenceComparison } from "./evidence-comparison";
import { EvidenceSourceReader } from "./evidence-source-reader";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { parseLocationSelection, type SourceLocationSelection } from "../lib/research-source-locations";
import { PrepareAssociationSuggestions, AssociationSuggestionResults } from "./association-suggestion-panel";
import { associationResultUrl, parseAssociationResult, type AssociationContext, type AssociationDraft, type AssociationIdentity, type AssociationSource, type AssociationSuggestion } from "../lib/association-suggestions";
import { useResearchDraftGuard } from "../lib/research-draft-guard";

type Dict = Record<string, unknown>;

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
  linksRead: SharedEvidenceLinksRead;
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

function sourceLabel(item: EvidenceSource): string {
  const ref = item.source;
  const suffix = ref.kind === "MONITOR" && ref.rule_code ? ` · ${ref.rule_code}` : "";
  return `${item.title} · ${displayCode(ref.kind)} · ${ref.source_id}${suffix}`;
}

function targetLabel(target: EvidenceTarget): string {
  const current = target.is_current ? "当前版本" : "历史版本";
  return `${target.thesis_title} · v${target.revision_no} · ${current} · ${target.statement}`;
}

function sourceOptionForImpact(impact: EvidenceImpact): EvidenceSource {
  return {
    source: impact.source,
    title: "历史关联来源",
    fact_at: null,
    recorded_at: null,
    origin: "历史引用",
    warning_codes: impact.source_available === false ? ["SOURCE_UNAVAILABLE"] : [],
  };
}

function draftLocation(impact: EvidenceImpact): Pick<ImpactDraft, "sourceLocation" | "locationInvalid"> {
  try { return { sourceLocation: parseLocationSelection(impact.source_locator, impact.source_reviewed_as_of, impact.source.kind), locationInvalid: false }; }
  catch { return { sourceLocation: null, locationInvalid: true }; }
}

export function EvidenceImpactPanel({ subjectId, onWrite, onRefresh, busy, linksRead }: Props) {
  const [draft, setDraft] = useState<ImpactDraft | null>(null);
  useResearchDraftGuard(draft !== null, "尚有未保存的证据关联草稿。离开会丢失草稿和所选引用位置，仍要继续吗？");
  const draftRef = useRef(draft); draftRef.current = draft;
  const suggestionOrigins = useRef(new Map<string, string>());
  const [associationOrigin, setAssociationOrigin] = useState<{ identity: AssociationIdentity; context: AssociationContext; binding: AssociationDraft; targetIndex: number } | null>(null);
  const [researchOrigin, setResearchOrigin] = useState<{ url: string; handoff: ResearchSourceHandoff; source: EvidenceSource } | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writeSuccess, setWriteSuccess] = useState<string | null>(null);

  useEffect(() => {
    setDraft(null);
    setAssociationOrigin(null); suggestionOrigins.current.clear();
    setWriteError(null);
    setWriteSuccess(null);
  }, [subjectId]);

  const { snapshot: currentSnapshot, loading: readLoading, error: readError } = linksRead;
  const sourceCoverageUnavailable = currentSnapshot?.coverage.sources === "UNAVAILABLE";
  const sourceOptions = useMemo(() => {
    const sources = new Map(currentSnapshot?.sourceByKey);
    function include(source: EvidenceSource) {
      const key = sourceKey(source.source);
      if (!sources.has(key)) sources.set(key, source);
    }
    if (researchOrigin) include(researchOrigin.source);
    if (associationOrigin) include({ source: associationOrigin.binding.source, title: "已保存建议的来源", fact_at: null, recorded_at: null, origin: "已保存的关联结果", warning_codes: [] });
    for (const impact of currentSnapshot?.impacts ?? []) {
      if (!sources.has(sourceKey(impact.source))) include(sourceOptionForImpact(impact));
    }
    return sources;
  }, [currentSnapshot, researchOrigin, associationOrigin]);

  const targetOptions = useMemo(() => {
    const targets = new Map(currentSnapshot?.targetByKey);
    const target = associationOrigin?.binding.target;
    if (target && !targets.has(exactTargetKey(target))) {
      targets.set(exactTargetKey(target), { ...target, thesis_title: "拟定投资判断" });
    }
    return targets;
  }, [currentSnapshot, associationOrigin]);

  function useSuggestion(binding: AssociationDraft, suggestion: AssociationSuggestion, context: AssociationContext, identity: AssociationIdentity) {
    if (binding.subject_id !== subjectId || busy) return;
    const current = draftRef.current;
    const unchangedOrigin = current && suggestionOrigins.current.get(context.material_fingerprint) === JSON.stringify(current);
    if (current && !unchangedOrigin && !window.confirm("证据关联草稿已修改或属于另一项操作。是否用这条建议替换当前草稿？尚未提交或确认候选项。")) return;
    setResearchOrigin(null); setAssociationOrigin({ identity, context, binding, targetIndex: suggestion.target_index });
    setDraft({ ...emptyDraft(subjectId), mode: binding.action, impactId: binding.impact_id, expectedVersion: binding.expected_version, targetKey: exactTargetKey(binding.target), sourceKey: sourceKey(binding.source), sourceLocation: { locator: binding.source_locator, asOf: binding.source_reviewed_as_of }, stance: suggestion.stance, rationale: suggestion.rationale });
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
      targetKey: exactTargetKey(impact),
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
      targetKey: exactTargetKey(impact),
      sourceKey: sourceKey(impact.source),
      stance: impact.stance === "supports" || impact.stance === "contradicts" ? impact.stance : "uncertain",
      rationale: "",
      attemptKey: attemptKey("evidence-impact-retract", subjectId),
    });
  }

  const selectedTarget = draft && targetOptions.get(draft.targetKey);
  const selectedSource = draft && sourceOptions.get(draft.sourceKey);

  async function submitImpact() {
    if (!draft || !currentSnapshot || readLoading || readError) return;
    setWriteError(null);
    setWriteSuccess(null);
    if (!draft.rationale.trim()) { setWriteError("每个证据关联提案都需要有理由。"); return; }
    if (sourceCoverageUnavailable && draft.mode !== "retract") { setWriteError("源覆盖范围不可用。新的证据关联提案被阻断，直到恢复。"); return; }
    const target = selectedTarget;
    const source = selectedSource;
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
      linksRead.refresh();
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : "证据关联提案失败。");
    }
  }

  return <Card id="research-section-evidence-impact" className="research-evidence-card" kicker="证据工作流" title="假设关联" description="选择判断版本和假设，记录证据支持还是反驳这项假设，也可以保留不确定性。变更经你复核后生效。">
    <ActionGroup className="research-form-actions">
      <ActionButton onClick={startCreate} disabled={Boolean(draft) || sourceCoverageUnavailable}>将证据关联到投资判断</ActionButton>
      <Button type="button" disabled={readLoading} onClick={linksRead.refresh}>{readLoading ? "刷新中…" : "刷新证据关联"}</Button>
    </ActionGroup>
    {readLoading && <p role="status">加载已存证据关联…</p>}
    {readError && <ErrorNote role="alert">无法读取证据关联。请在来源恢复后再提交变更。 {readError}</ErrorNote>}
    {sourceCoverageUnavailable && <ErrorNote role="alert">来源暂不可用，暂时无法新增证据关联。仍可查看历史关联。</ErrorNote>}
    {currentSnapshot && <>
      <DescriptionList columns={3} items={[{ label: "来源", value: <Badge value={currentSnapshot.coverage.sources} /> }, { label: "影响", value: <Badge value={currentSnapshot.coverage.impacts} /> }, { label: "快照时间", value: formatDate(currentSnapshot.as_of) }]} />
      {currentSnapshot.sources_has_more && <p className="muted" role="status">这里只列出部分近期来源，历史关联仍保留原始来源编号。</p>}
      {writeSuccess && <div className="inline-success" role="status">{writeSuccess}</div>}
      {writeError && <ErrorNote role="alert">{writeError}</ErrorNote>}
      <ResearchResultSources subjectId={subjectId} disabled={Boolean(draft) || busy || readLoading} onUse={(source, handoff, url) => {
      if (draft || busy) return;
      setResearchOrigin({ source, handoff, url });
      const targetKey = handoff.context.thesis_revision_id ? `${handoff.context.thesis_revision_id}:${handoff.context.assumption_id}` : "";
      const existing = currentSnapshot.activeImpacts.find((impact) => exactTargetKey(impact) === targetKey && sourceKey(impact.source) === sourceKey(source.source));
      setDraft({ ...emptyDraft(subjectId), sourceKey: sourceKey(source.source), targetKey,
        ...(existing ? { ...draftLocation(existing), mode: "revise" as const, impactId: existing.impact_id, expectedVersion: existing.version, stance: existing.stance === "supports" || existing.stance === "contradicts" ? existing.stance : "uncertain" as const } : {}) });
      setWriteError(null); setWriteSuccess(null);
    }} />
    <AssociationSuggestionResults subjectId={subjectId} disabled={busy || readLoading} onUse={useSuggestion} />
    <EvidenceComparison subjectId={subjectId} snapshot={currentSnapshot} />
      {draft && <section className="continuity-editor" aria-label={`${draft.mode === "create" ? "创建" : draft.mode === "revise" ? "修订" : "撤回"}证据关联`}>
        {researchOrigin && <p>准备问题v{researchOrigin.handoff.context.question_version} · 截止日期 {formatDate(researchOrigin.handoff.context.evidence_cutoff)}。此草稿保留了完全相同的上下文。</p>}
      <div className="continuity-heading"><div><p className="card-kicker">候选草稿</p><h3>{draft.mode === "create" ? "链接证据" : draft.mode === "revise" ? "修订证据关联" : "撤回证据关联"}</h3></div><Badge value="PENDING_REVIEW" /></div>
        {draft.mode === "retract" ? <DescriptionList columns={3} items={[{ label: "影响", value: draft.impactId ?? "—" }, { label: "预期版本", value: `v${draft.expectedVersion ?? 1}` }, { label: "当前链接", value: `${displayCode(draft.stance)} · ${draft.sourceKey}` }]} /> : <div className="research-form-grid">
          <FormField label="投资判断修订与假设" required={!associationOrigin}><Select disabled={busy || Boolean(associationOrigin)} required={!associationOrigin} aria-required={!associationOrigin} value={draft.targetKey} onChange={(event) => setDraft({ ...draft, targetKey: event.target.value })}><option value="">请选择已复核的目标</option>{Array.from(targetOptions, ([key, target]) => <option key={key} value={key}>{targetLabel(target)}</option>)}</Select></FormField>
          <FormField label="证据来源" required={!associationOrigin}><Select disabled={busy || Boolean(associationOrigin)} required={!associationOrigin} aria-required={!associationOrigin} value={draft.sourceKey} onChange={(event) => setDraft({ ...draft, sourceKey: event.target.value, sourceLocation: null, locationInvalid: false })}><option value="">选择来源</option>{Array.from(sourceOptions, ([key, source]) => <option key={key} value={key}>{sourceLabel(source)}</option>)}</Select></FormField>
          <FormField label="立场" required><Select disabled={busy} required aria-required="true" value={draft.stance} onChange={(event) => setDraft({ ...draft, stance: event.target.value as ImpactDraft["stance"] })}><option value="uncertain">不确定</option><option value="supports">支持</option><option value="contradicts">反驳</option></Select></FormField>
          {selectedTarget && <div className="research-field"><span>目标标的</span><p>{targetLabel(selectedTarget)}</p><small>固定此版本将记录你的解读，它不会改变投资判断。</small></div>}
        </div>}
        <FormField label="判断依据" required><Textarea disabled={busy} required aria-required="true" rows={4} value={draft.rationale} onChange={(event) => setDraft({ ...draft, rationale: event.target.value })} placeholder="请解释该来源如何改变对本投资判断假设的解读。" /></FormField>
        {draft.mode !== "retract" && selectedSource && <p className="muted">{sourceLabel(selectedSource)} · 记录于 {formatDate(selectedSource.recorded_at)}</p>}
        {draft.mode !== "retract" && selectedSource && <>
          {draft.locationInvalid ? <ErrorNote role="alert">保存的字段位置不可用。请选择字段，或明确使用完整源内容来修改此链接。</ErrorNote> : <SavedEvidenceLocation subjectId={subjectId} source={selectedSource.source} locator={draft.sourceLocation?.locator} asOf={draft.sourceLocation?.asOf} />}
          {!associationOrigin && (draft.sourceLocation || draft.locationInvalid) && <Button type="button" disabled={busy} onClick={() => setDraft({ ...draft, sourceLocation: null, locationInvalid: false })}>使用完整来源</Button>}
          <EvidenceSourceReader subjectId={subjectId} source={selectedSource.source} asOf={researchOrigin?.handoff.context.evidence_cutoff ?? currentSnapshot.as_of} disabled={busy || Boolean(associationOrigin)} onSelectLocation={(selection) => setDraft((current) => current && current.mode !== "retract" && current.sourceKey === draft.sourceKey ? { ...current, sourceLocation: selection, locationInvalid: false } : current)} />
        </>}
        {draft.mode !== "retract" && draft.sourceLocation && !draft.locationInvalid && selectedSource && !associationOrigin && <PrepareAssociationSuggestions subjectId={subjectId} source={selectedSource.source as AssociationSource} location={draft.sourceLocation} targets={[...targetOptions.values()]} disabled={busy || readLoading || Boolean(readError)} draftFingerprint={JSON.stringify(draft)} onPrepared={(context, origin) => { suggestionOrigins.current.set(context.material_fingerprint, origin); }} />}
        {associationOrigin && <p>源字段和假设保持与已保存建议绑定。您可以编辑立场和理由，取消此草稿以选择其他源或假设。</p>}
        <FormActions className="research-form-actions"><Button type="button" disabled={busy} onClick={() => { setDraft(null); setAssociationOrigin(null); setResearchOrigin(null); }}>取消</Button>
<ActionButton onClick={() => { void submitImpact(); }} busy={busy} disabled={readLoading || Boolean(readError) || (sourceCoverageUnavailable && draft.mode !== "retract")} primary>提交提议</ActionButton></FormActions>
      </section>}
      <div className="research-selection-subhead"><strong>已保存的证据关联 · {currentSnapshot.savedImpacts.length}</strong></div>
      {currentSnapshot.savedImpacts.length === 0 ? <Empty>该研究标的暂无已确认的证据关联。</Empty> : <div className="research-selection-list">{currentSnapshot.savedImpacts.map((impact) => {
        const target = currentSnapshot.targetByKey.get(exactTargetKey(impact));
        const history = currentSnapshot.historyByImpact.get(impact.impact_id) ?? [];
        return <article className="research-selection-item" key={`${impact.impact_id}:${impact.version}`}><div><strong>{target?.thesis_title ?? "历史投资判断修订"} · {displayCode(impact.stance)}</strong><small>{target ? `v${target.revision_no} · ${target.statement}` : `投资判断修订 ${impact.thesis_revision_id} · 假设 ${impact.assumption_id}`}</small><small>{displayCode(impact.source.kind)} · {impact.source.source_id}{impact.source.monitor_id ? ` · 监控 ${impact.source.monitor_id}` : ""}{impact.source.rule_code ? ` · ${impact.source.rule_code}` : ""}</small><p>{impact.rationale}</p><small>v{impact.version} · 确认 {formatDate(impact.confirmed_at)}{impact.confirmed_by ? ` · 确认人 ${displayCode(impact.confirmed_by)}` : ""}</small><SavedEvidenceLocation subjectId={subjectId} source={impact.source} locator={impact.source_locator} asOf={impact.source_reviewed_as_of} />{impact.source_available === false && <span className="muted" role="status">暂时无法读取历史来源，原有关联已保留。</span>}{history.some((row) => row.version < impact.version) && <Disclosure title="复核历史"><ul>{history.map((row) => <li key={row.version}><strong>v{row.version} · {displayCode(row.state)} · {displayCode(row.stance)}</strong><p>{row.rationale}</p><small>{displayCode(row.source.kind)} · {row.source.source_id}{row.source.monitor_id ? ` · ${row.source.monitor_id} / ${row.source.rule_code}` : ""} · 投资判断修订 {row.thesis_revision_id} · 假设 {row.assumption_id}</small><small>{formatDate(row.confirmed_at)} · {displayCode(row.confirmed_by)}</small><SavedEvidenceLocation subjectId={subjectId} source={row.source} locator={row.source_locator} asOf={row.source_reviewed_as_of} /></li>)}</ul></Disclosure>}</div><ActionGroup className="research-selection-actions" align="end"><Badge value={impact.state} />{impact.state === "ACTIVE" && <><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startRevise(impact)}>修订</Button><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startRetract(impact)}>撤回</Button></>}</ActionGroup></article>;
      })}</div>}
      {["PARTIAL", "UNAVAILABLE"].includes(currentSnapshot.coverage.impact_history) && <p role="status">此视图中的复核历史不完整，已保存的版本仍被保留。</p>}
      {currentSnapshot.impacts_has_more && <p className="muted" role="status">还有部分历史关联未显示。</p>}
    </>}
  </Card>;
}
