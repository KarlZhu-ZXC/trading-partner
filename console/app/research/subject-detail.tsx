"use client";

import { displayCode } from "../lib/display-code";
import { ASSOCIATION_REVIEW_EVENT, associationResultUrl, type AssociationIdentity } from "../lib/association-suggestions";
import { Tag } from "../components/ui/controls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Search } from "lucide-react";
import { ActionGroup, ActionButton, Badge, Card, ConfirmationDialog, DescriptionList, Disclosure, ErrorNote, Empty, HorizontalTabs, PageActionMenu, TextInputDialog, displayJson, formatDate, shortId, Button, Input, LinkButton, Select, SelectableRow } from "../components/ui";
import { envelopeData, listOf, postApi, useApi } from "../lib/api";
import { type ObservationResearchSeed } from "../lib/observation-research-draft";
import { clearNoteThesisDraft, rememberNoteThesisDraft, restoreNoteThesisDraft, type ThesisDraft } from "../lib/note-thesis-draft";
import { QuickReview } from "./quick-review";
import { ValuationLedger } from "./valuation-ledger";
import { JudgmentCalibration } from "./judgment-calibration";
import { chartResearchProvenance, readChartResearchContext, consumeChartResearchContext, type ChartResearchContext } from "../lib/chart-research-context";
import { ResearchContinuity } from "./research-continuity";
import { ResearchChanges } from "./research-changes";
import { ObservationResearchSource } from "./observation-research-source";
import { asObject as asDict, textDash as text } from "../lib/coerce";
import { sourceKey } from "../lib/research-source-reader";
import { exactTargetKey, normalizeEvidenceLinks, type SharedEvidenceLinksRead } from "../lib/evidence-links";
import { EvidenceImpactPanel } from "./evidence-impact-panel";
import { useResearchDraftGuard } from "../lib/draft-guard";
import { QuestionResearchPanel, type QuestionReference } from "./question-research-panel";
import { HistoricalThesisRevision } from "./historical-thesis-revision";
import { DecisionReplayPanel } from "./decision-replay-panel";
import { ProbabilityCalibration } from "./probability-calibration";
import { useThesisProposal } from "./use-thesis-proposal";
import { optionLabel, type SubjectAggregate, type Dict, stateData, stateError, latestRevisionByThesis, ATTACHED_INSTRUMENT_STATUSES, subjectDraftFrom, type ResearchModule, RESEARCH_MODULE_KEYS, resultEnvelope, splitList, idempotencyKey, LIVE_THESIS_STATUSES, isNoteDraftSubject, stringList, RESEARCH_MODULES } from "./research-library";
import { EMPTY_THESIS_DRAFT, thesisDraftFromObservation, thesisDraftFrom, ThesisEditor } from "./thesis-editor";
import { reveal } from "../lib/reading-focus";
import { useSubjectChanges, instrumentMarket, type InstrumentSuggestion, instrumentSuggestions, SubjectEditor, Field, CANDIDATE_MARKETS } from "./subject-editor";
import { noteThesisProvenance, PendingCandidate, ThesisRelationshipList, MonitorLinks } from "./subject-candidates";

export function ResearchSubjectDetail({
  library,
  item,
  monitorData,
  monitorLoading,
  onSelectSubject,
  onRefresh,
  onWrite,
  busy,
  observationSeed,
  autoOpenSeedThesis,
  onSeedThesisOpened,
  onNoteThesisEditingChange,
  subjectReadError,
  noteReadBlocked,
}: {
  library: SubjectAggregate[];
  item: SubjectAggregate;
  monitorData: Dict | null;
  monitorLoading: boolean;
  onSelectSubject: (subjectId: string) => void;
  onRefresh: () => void;
  onWrite: (toolName: string, request: Dict, confirmation?: string) => Promise<Dict>;
  busy: boolean;
  observationSeed: ObservationResearchSeed | null;
  autoOpenSeedThesis: boolean;
  onSeedThesisOpened: () => void;
  onNoteThesisEditingChange: (subjectId: string | null) => void;
  subjectReadError: string | null;
  noteReadBlocked: boolean;
}) {
  const researchSubject = item.subject ?? {};
  const state = stateData(item) ?? {};
  const failure = stateError(item.state);
  const theses = listOf<Dict>(state, "theses");
  const revisions = latestRevisionByThesis(listOf<Dict>(state, "latest_revisions"));
  const assumptions = listOf<Dict>(state, "assumptions");
  const invalidations = listOf<Dict>(state, "invalidations");
  const [openedAt] = useState(() => Date.now());
  function conditionReview(row: Dict) {
    const status = String(row.status).toLowerCase();
    if (status === "triggered") return { priority: 0, label: "已触发，请复核原判断" };
    if (status === "partially_triggered") return { priority: 1, label: "部分触发，请核对剩余条件" };
    const checked = Date.parse(String(row.last_checked_at ?? ""));
    if (!Number.isFinite(checked) || checked > openedAt) return { priority: 2, label: "缺少可核实的检查记录" };
    const days = Math.floor((openedAt - checked) / 86400000);
    if (days >= 30) return { priority: 3, label: "距上次检查 " + days + " 天，建议复查" };
    return { priority: 4, label: "最近检查于 " + formatDate(row.last_checked_at) };
  }
  const checks = invalidations.filter(row => {
    const revision = revisions.get(String(row.thesis_id));
    return revision && String(row.revision_no) === String(revision.revision_no) &&
      String(row.status).toUpperCase() !== "RETIRED";
  }).sort((a,b) => conditionReview(a).priority - conditionReview(b).priority);
  const openQuestions = listOf<Dict>(state, "open_questions");
  const unresolvedQuestionCount = openQuestions.filter((q) => text(q.status).toUpperCase() === "OPEN").length;
  const instrumentCandidates = listOf<Dict>(state, "watchlist_items").filter((candidate) => ATTACHED_INSTRUMENT_STATUSES.has(text(candidate.status, "")));
  const primaryInstrumentId = text(researchSubject.primary_instrument_id, "");
  const sourceMatches = Boolean(observationSeed?.source.instrument_id && primaryInstrumentId === observationSeed.source.instrument_id);
  const canDraftFromNote = sourceMatches && (observationSeed?.ready || observationSeed?.source.coverage === "FULL");
  const additionalInstrumentCandidates = instrumentCandidates.filter((candidate) => text(candidate.instrument_id, "") !== primaryInstrumentId);
  const instrumentInventory = [
    ...(primaryInstrumentId ? [{ instrumentId: primaryInstrumentId, displayName: shortId(primaryInstrumentId), status: "PRIMARY" }] : []),
    ...additionalInstrumentCandidates
      .map((candidate) => ({ instrumentId: text(candidate.instrument_id, `${text(candidate.market)}:${text(candidate.symbol)}`), displayName: text(candidate.display_name, shortId(candidate.instrument_id)), status: "INSTRUMENT" })),
  ];
  const pendingCandidates = listOf<Dict>(state, "pending_candidates").filter((candidate) => (
    candidate._truncated !== true
    && typeof candidate.candidate_id === "string"
    && candidate.candidate_id.length > 0
  ));
  const liveTheses = theses.filter((thesis) => ["active", "strengthened", "weakened"].includes(text(thesis.status, "").toLowerCase()));
  const continuitySignals = [
    ...(String(researchSubject.status).toLowerCase() === "draft"
      ? [{ key: "draft-lifecycle", severity: "ACTION", title: "研究尚未开始追踪", detail: "在做出投资判断或交易计划之前，先开始追踪。草稿研究和决策仍可保留。" }]
      : []),
    ...(String(researchSubject.status).toLowerCase() === "active" && liveTheses.length === 0
      ? [{ key: "live-thesis", severity: "ACTION", title: "暂无生效的投资判断", detail: "追踪已激活，但目前没有有效的可验证投资判断。" }]
      : []),
    ...(liveTheses.length > 0 && assumptions.length === 0
      ? [{ key: "assumptions", severity: "GAP", title: "假设不明确", detail: "记录支撑当前投资判断的关键假设。" }]
      : []),
    ...(liveTheses.some(thesis => !checks.some(row => row.thesis_id === thesis.thesis_id))
      ? [{ key: "invalidations", severity: "GAP", title: "失效条件不明确", detail: "补充一项可验证的条件，说明何时应放弃或下调该判断。" }]
      : []),
    ...(unresolvedQuestionCount > 0
      ? [{ key: "questions", severity: "OPEN", title: `${unresolvedQuestionCount} 个待核实问题`, detail: "在增加信心前，请先核对相关证据。" }]
      : []),
    ...(pendingCandidates.length > 0
      ? [{ key: "candidates", severity: "REVIEW", title: `${pendingCandidates.length} 项候选待复核`, detail: "确认、拒绝或撤回每一条具体提案。" }]
      : []),
  ];
  const [subjectEditor, setSubjectEditor] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState(() => subjectDraftFrom(researchSubject));
  const subjectChanges = useSubjectChanges(subjectEditor, subjectDraft, () => setSubjectEditor(false));
  const [thesisEditor, setThesisEditor] = useState(false);
  const [thesisId, setThesisId] = useState<string | null>(null);
  const [thesisDraft, setThesisDraft] = useState<ThesisDraft>(EMPTY_THESIS_DRAFT);
  const [thesisBaseline, setThesisBaseline] = useState<{ draft: ThesisDraft; statusExplicit: boolean } | null>(null);
  const [thesisStorageFailed, setThesisStorageFailed] = useState(false);
  const [discardThesisOpen, setDiscardThesisOpen] = useState(false);
  const latestThesisRevision = thesisId ? revisions.get(thesisId)?.revision_no : null;
  const thesisBaseError = !thesisId ? null
    : thesisDraft.baseRevisionNo === null || typeof latestThesisRevision !== "number"
      ? "保存的基版本不可用。页面加载后请重新打开投资判断。"
      : thesisDraft.baseRevisionNo !== latestThesisRevision
        ? `投资判断 v${latestThesisRevision} 现已更新。复核之前请查看。你的草稿仍在此处。`
        : null;
  const [thesisStatusExplicit, setThesisStatusExplicit] = useState(false);
  const thesisDirty = thesisEditor && (
    !thesisBaseline
    || thesisBaseline.statusExplicit !== thesisStatusExplicit
    || JSON.stringify(thesisBaseline.draft) !== JSON.stringify(thesisDraft)
  );
  const reviewAfterSubmit = useRef<string | undefined>(undefined);
  const proposal = useThesisProposal(text(researchSubject.subject_id),
    (request) => onWrite("research_judgment_propose", request, "research_judgment_propose"),
    (candidateId) => { reviewAfterSubmit.current = candidateId; closeThesisEditor(); onRefresh(); },
  );
  const savedCandidateId = proposal.saved?.status === "proposed" && pendingCandidates.some(
    candidate => candidate.candidate_id === proposal.saved?.candidate_id,
  ) ? proposal.saved.candidate_id : null;
  const savedRevisionId = proposal.saved?.revision_id;
  useEffect(() => {
    if (!savedCandidateId || reviewAfterSubmit.current !== savedCandidateId) return;
    reviewAfterSubmit.current = undefined;
    goToSection(`research-candidate-${savedCandidateId}`);
  }, [savedCandidateId]);
  useResearchDraftGuard(thesisDirty || (thesisEditor && proposal.pending), proposal.pending
    ? "投资判断提案结果尚未确认。返回时请检查原始提案回执。是否离开？"
    : "是否离开并丢弃未保存的投资判断更改？");
  const [candidateMarket, setCandidateMarket] = useState(() => instrumentMarket(researchSubject.primary_instrument_id));
  const [candidateInstrumentQuery, setCandidateInstrumentQuery] = useState("");
  const [candidateInstrumentId, setCandidateInstrumentId] = useState("");
  const [candidateDisplayName, setCandidateDisplayName] = useState("");
  const [candidateThesisHint, setCandidateThesisHint] = useState("");
  const [candidateSuggestions, setCandidateSuggestions] = useState<InstrumentSuggestion[]>([]);
  const [candidateSuggestionsOpen, setCandidateSuggestionsOpen] = useState(false);
  const [candidateResolving, setCandidateResolving] = useState(false);
  const [candidateResolveMessage, setCandidateResolveMessage] = useState<string | null>(null);
  const [candidateProposalError, setCandidateProposalError] = useState<string | null>(null);
  const [candidateProposalSuccess, setCandidateProposalSuccess] = useState<string | null>(null);
  const [quickAdjustment, setQuickAdjustment] = useState(false);
  const [quickDraftError, setQuickDraftError] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<ResearchModule>("overview");
  const needsEvidenceLinks = activeModule === "evidence" || activeModule === "thesis"
    || (activeModule === "overview" && pendingCandidates.some(candidate => candidate.kind === "evidence_impact"));
  const [evidenceLinksRequested, setEvidenceLinksRequested] = useState(false);
  useEffect(() => {
    if (needsEvidenceLinks) setEvidenceLinksRequested(true);
  }, [needsEvidenceLinks]);
  const evidenceLinksRequest = useApi<Dict>(
    `/api/research/${encodeURIComponent(text(researchSubject.subject_id))}/evidence-links`,
    { enabled: needsEvidenceLinks || evidenceLinksRequested },
  );
  const linksScopeMatches = evidenceLinksRequest.data != null
    && asDict(evidenceLinksRequest.data.data).subject_id === researchSubject.subject_id;
  const scopedEvidence = linksScopeMatches ? evidenceLinksRequest.data : null;
  const evidenceLinksRead: SharedEvidenceLinksRead = {
    snapshot: useMemo(
      () => scopedEvidence ? normalizeEvidenceLinks(asDict(scopedEvidence.data), text(researchSubject.subject_id)) : null,
      [scopedEvidence, researchSubject.subject_id],
    ),
    loading: evidenceLinksRequest.loading,
    refresh: evidenceLinksRequest.refresh,
    error: evidenceLinksRequest.error ?? (evidenceLinksRequest.data && !linksScopeMatches && !evidenceLinksRequest.loading ? "返回的证据与所选研究标的不匹配。" : null),
  };
  const [reviewLink, setReviewLink] = useState<{
    question?: QuestionReference; decisionId?: string; revisionId?: string;
  }>({});
  const [retainCalibration, setRetainCalibration] = useState(false);
  useEffect(() => {
    const receive = (event: Event) => {
      const identity = (event as CustomEvent<AssociationIdentity>).detail;
      if (!identity || identity.subjectId !== researchSubject.subject_id) return;
      try { associationResultUrl(identity); } catch { return; }
      setActiveModule("evidence");
    };
    window.addEventListener(ASSOCIATION_REVIEW_EVENT, receive);
    return () => window.removeEventListener(ASSOCIATION_REVIEW_EVENT, receive);
  }, [researchSubject.subject_id]);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [archiveConfirmation, setArchiveConfirmation] = useState(false);
  const [restoreConfirmation, setRestoreConfirmation] = useState(false);
  const [archiveReasonOpen, setArchiveReasonOpen] = useState(false);
  const evidence = evidenceLinksRead.snapshot;
  const currentTargets = evidence?.targets.filter(target => target.is_current) ?? [];
  const currentEvidence = evidence?.activeImpacts.filter(impact =>
    evidence.targetByKey.get(exactTargetKey(impact))?.is_current) ?? [];
  const linkedTargets = new Set(currentEvidence.map(exactTargetKey));
  const missingEvidence = currentTargets.filter(target => !linkedTargets.has(exactTargetKey(target)));
  const unavailable = currentEvidence.filter(impact => impact.source_available === false).length;
  const opposing = currentEvidence.filter(impact => impact.stance === "contradicts").length;
  const oldestFact = currentEvidence.map(impact => evidence?.sourceByKey.get(sourceKey(impact.source))?.fact_at)
    .filter((at): at is string => Boolean(at && Number.isFinite(Date.parse(at))))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const [archiveReason, setArchiveReason] = useState("研究范围已结束或判断已失效");
  const [archiveReasonError, setArchiveReasonError] = useState<string | null>(null);
  const [thesisSourceRevisionId, setThesisSourceRevisionId] = useState<string | null>(null);
  const [thesisSourceInstrumentId, setThesisSourceInstrumentId] = useState<string | null>(null);
  useEffect(() => {
    onNoteThesisEditingChange(thesisEditor && thesisSourceInstrumentId ? text(researchSubject.subject_id) : null);
    return () => onNoteThesisEditingChange(null);
  }, [thesisEditor, thesisSourceInstrumentId, researchSubject.subject_id, onNoteThesisEditingChange]);
  const thesisSourceNote = thesisSourceRevisionId && primaryInstrumentId && (
    !thesisSourceInstrumentId || (observationSeed?.source.coverage === "FULL"
      && observationSeed.source.note_revision_id === thesisSourceRevisionId)
  ) ? { revision: thesisSourceRevisionId, instrumentId: primaryInstrumentId } : null;
  const [planReviewRequest, setPlanReviewRequest] = useState(0);
  const [planEditorOpen, setPlanEditorOpen] = useState(false);
  const [chartSeed, setChartSeed] = useState<ChartResearchContext | null>(null);
  const [chartSeedError, setChartSeedError] = useState<string | null>(null);
  const [acceptedChartSeed, setAcceptedChartSeed] = useState<ChartResearchContext | null>(null);
  const [chartReviewRequest, setChartReviewRequest] = useState(0);
  useEffect(() => {
    setAcceptedChartSeed(null); setChartReviewRequest(0);
    const id = new URLSearchParams(window.location.search).get("chart_context");
    if (!id) { setChartSeed(null); setChartSeedError(null); return; }
    const seed = readChartResearchContext(window.sessionStorage, id, primaryInstrumentId, text(researchSubject.subject_id, ""));
    setChartSeed(seed);
    setChartSeedError(seed ? null : "图表上下文已过期、不可用，或与当前标的和合约不匹配。请重新打开图表以再次加载。");
  }, [researchSubject.subject_id, primaryInstrumentId]);
  function acceptChartContext() {
    if (!chartSeed || busy || (chartSeed.target === "thesis" ? thesisEditor || !proposal.ready || proposal.pending : planEditorOpen)) return;
    const accepted = consumeChartResearchContext(window.sessionStorage, chartSeed.id, primaryInstrumentId, text(researchSubject.subject_id, ""));
    if (!accepted) { setChartSeedError("图表上下文已过期或发生变更。请重新打开图表。"); return; }
    if (accepted.target === "thesis") {
      setThesisBaseline(null);
      setThesisId(null); setThesisSourceRevisionId(null);
      setThesisDraft({ ...EMPTY_THESIS_DRAFT, title: `${shortId(primaryInstrumentId)} 图表复核`, statement: accepted.note, rationale: chartResearchProvenance(accepted), thesisStatus: "draft" });
      setThesisStatusExplicit(true); setThesisEditor(true); setActiveModule("thesis");
    } else {
      setAcceptedChartSeed(accepted); setChartReviewRequest((value) => value + 1); setActiveModule("trade-plan");
    }
    setChartSeed(null); setChartSeedError(null);
    const url = new URL(window.location.href); url.searchParams.delete("chart_context"); window.history.replaceState(window.history.state, "", url);
  }


  const syncModuleFromUrl = useCallback(() => {
    const query = new URLSearchParams(window.location.search);
    const requested = query.get("section");
    let module = RESEARCH_MODULE_KEYS.has(requested ?? "") ? requested as ResearchModule : "overview";
    const sameSubject = query.get("subject_id") === researchSubject.subject_id;
    const decisionId = sameSubject && ["evidence", "quick-review"].includes(module) ? query.get("decision_id") : null;
    const revisionId = sameSubject && ["thesis", "quick-review"].includes(module) ? query.get("revision_id") : null;
    const questionId = sameSubject && ["thesis", "quick-review"].includes(module) ? query.get("question_id") : null;
    const version = Number(query.get("question_version"));
    if (decisionId) module = "evidence";
    else if (revisionId || questionId) module = "thesis";
    setActiveModule(module);
    setReviewLink({
      decisionId: decisionId ?? undefined,
      revisionId: revisionId ?? undefined,
      question: questionId ? { questionId, version: Number.isSafeInteger(version) && version > 0 ? version : null } : undefined,
    });
  }, [researchSubject.subject_id]);
  useEffect(() => {
    syncModuleFromUrl();
    window.addEventListener("popstate", syncModuleFromUrl);
    return () => window.removeEventListener("popstate", syncModuleFromUrl);
  }, [syncModuleFromUrl]);

  useEffect(() => {
    setQuickAdjustment(false); setQuickDraftError(null);
    setSubjectDraft(subjectDraftFrom(researchSubject));
    setSubjectEditor(false);
    setThesisEditor(false);
    setDiscardThesisOpen(false);
    setThesisId(null);
    setThesisSourceRevisionId(null);
    setThesisSourceInstrumentId(null);
    setPlanReviewRequest(0);
    setPlanEditorOpen(false);
    setThesisStatusExplicit(false);
    setCandidateMarket(instrumentMarket(researchSubject.primary_instrument_id));
    setCandidateInstrumentQuery("");
    setCandidateInstrumentId("");
    setCandidateDisplayName("");
    setCandidateThesisHint("");
    setCandidateSuggestions([]);
    setCandidateSuggestionsOpen(false);
    setCandidateResolving(false);
    setCandidateResolveMessage(null);
    setCandidateProposalError(null);
    setCandidateProposalSuccess(null);
    setDetailError(null);
    setArchiveConfirmation(false);
    setRestoreConfirmation(false);
    setArchiveReasonOpen(false);
  }, [researchSubject.subject_id]);

  useEffect(() => {
    const query = candidateInstrumentQuery.trim();
    if (!query || (candidateInstrumentId && query === candidateInstrumentId)) {
      setCandidateResolving(false);
      setCandidateResolveMessage(null);
      if (!query) setCandidateSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCandidateResolving(true);
      setCandidateResolveMessage(null);
      try {
        const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "instrument_resolve", arguments: { market: candidateMarket, query }, preserve_full_result: true });
        if (cancelled) return;
        const suggestions = instrumentSuggestions(resultEnvelope(response));
        setCandidateSuggestions(suggestions);
        setCandidateSuggestionsOpen(true);
        setCandidateResolveMessage(suggestions.length === 0 ? "无匹配该市场和查询的可选标的。" : null);
      } catch (cause) {
        if (cancelled) return;
        setCandidateSuggestions([]);
        setCandidateSuggestionsOpen(true);
        setCandidateResolveMessage(cause instanceof Error ? cause.message : "标的查找失败。");
      } finally {
        if (!cancelled) setCandidateResolving(false);
      }
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [candidateInstrumentId, candidateInstrumentQuery, candidateMarket]);

  function goToSection(sectionId: string) {
    const section = document.getElementById(sectionId);
    if (!section) return;
    if (!section.hasAttribute("tabindex")) section.tabIndex = -1;
    reveal(section);
  }

  function selectModule(module: ResearchModule) {
    setActiveModule(module);
    setReviewLink({});
    setRetainCalibration(false);
    const url = new URL(window.location.href);
    url.searchParams.set("section", module);
    for (const key of ["decision_id", "revision_id", "question_id", "question_version"]) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    const tabBar = document.querySelector(".research-section-nav");
    tabBar?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function openConfirmedRevision(revisionId: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("subject_id", text(researchSubject.subject_id));
    url.searchParams.set("section", "thesis");
    url.searchParams.set("revision_id", revisionId);
    url.searchParams.delete("question_id");
    url.searchParams.delete("question_version");
    window.history.pushState(window.history.state, "", url);
    syncModuleFromUrl();
  }

  function openQuestionFromCalibration(href: string) {
    setRetainCalibration(true);
    window.history.pushState(window.history.state, "", href);
    syncModuleFromUrl();
    if (!new URL(window.location.href).searchParams.has("question_id")) {
      requestAnimationFrame(() => goToSection("research-section-questions"));
    }
  }


  async function saveSubject() {
    setDetailError(null);
    const title = subjectDraft.title.trim();
    const summary = subjectDraft.summary.trim();
    if (!title || !summary) { setDetailError("请填写标题和摘要。"); return; }
    try {
      await onWrite("investment_case_manage", {
        operation: "update",
        case_id: text(researchSubject.subject_id),
        title,
        summary,
        topic_tags: splitList(subjectDraft.tags),
        linked_case_ids: splitList(subjectDraft.linkedSubjectIds),
        reviewed_by: "user",
        idempotency_key: idempotencyKey("subject-update"),
      }, "investment_case_manage");
      setSubjectEditor(false);
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function archiveSubject() {
    setArchiveConfirmation(true);
  }

  function confirmArchiveSubject() {
    setArchiveConfirmation(false);
    setArchiveReason(archiveReason || "研究范围已结束或判断已失效");
    setArchiveReasonError(null);
    setArchiveReasonOpen(true);
  }

  async function submitArchiveSubject(reason: string) {
    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      setArchiveReasonError("归档原因必填。");
      return;
    }
    setArchiveReasonOpen(false);
    try {
      await onWrite("investment_case_manage", { operation: "archive", case_id: text(researchSubject.subject_id), archived_reason: normalizedReason, reviewed_by: "user", idempotency_key: idempotencyKey("subject-archive") }, "investment_case_manage");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  async function executeRestoreSubject() {
    try {
      const proposed = await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: { kind: "case_status_change", action: "update", new_status: "draft" },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "User requested restoring the archived Research Subject to Draft from the local Research workspace",
        idempotency_key: idempotencyKey("subject-restore-propose"),
      }, "research_judgment_propose");
      const candidate = envelopeData<Dict>(proposed);
      const candidateId = candidate?.candidate_id;
      if (typeof candidateId !== "string" || !candidateId) throw new Error("Restore candidate did not return candidate_id.");
      await onWrite("research_judgment_confirm", {
        operation: "candidate",
        candidate_id: candidateId,
        action: "confirm",
        reviewed_by: "user",
        submitted_via: "direct",
        review_note: "用户撤回了归档，并将研究标的从本地研究工作区恢复为草稿",
      }, "research_judgment_confirm");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function restoreSubject() {
    setRestoreConfirmation(true);
  }

  async function activateSubject() {
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: { kind: "case_status_change", action: "update", new_status: "active" },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "User requested moving the Draft Research Subject to Active tracking from the local Research workspace",
        idempotency_key: idempotencyKey("subject-activate-propose"),
      }, "research_judgment_propose");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function startThesisEditor(target?: Dict, createNew = false, seedOverride?: ObservationResearchSeed | null) {
    if (!proposal.ready || proposal.pending) return;
    reviewAfterSubmit.current = undefined;
    setDetailError(null);
    const thesis = createNew ? undefined : target ?? theses[0];
    const revision = thesis ? revisions.get(String(thesis.thesis_id)) : undefined;
    setThesisId(thesis ? String(thesis.thesis_id) : null);
    const thesisKey = thesis ? String(thesis.thesis_id) : null;
    const revisionNo = revision?.revision_no == null ? null : String(revision.revision_no);
    const revisionAssumptions = assumptions.filter((item) => String(item.thesis_id) === thesisKey && (revisionNo === null || String(item.revision_no) === revisionNo));
    const revisionInvalidations = invalidations.filter((item) => String(item.thesis_id) === thesisKey && (revisionNo === null || String(item.revision_no) === revisionNo));
    const noteSeed = createNew && canDraftFromNote ? seedOverride : null;
    const draft = noteSeed
      ? noteSeed.ready ? thesisDraftFromObservation(noteSeed) : { ...EMPTY_THESIS_DRAFT, title: noteSeed.thesis.title }
      : thesisDraftFrom(thesis, revision, revisionAssumptions, revisionInvalidations);
    if (!thesis && !noteSeed) draft.thesisStatus = String(researchSubject.status).toLowerCase() === "draft" ? "draft" : "active";
    if (!thesis && !noteSeed?.ready && theses.some((item) => text(item.role) === "primary" && LIVE_THESIS_STATUSES.has(text(item.status)))) {
      draft.thesisRole = "competitor";
    }
    setThesisBaseline({ draft, statusExplicit: !thesis });
    setThesisStorageFailed(false);
    setThesisDraft(noteSeed?.source.coverage === "FULL"
      ? restoreNoteThesisDraft(text(researchSubject.subject_id), noteSeed.source.note_revision_id, draft)
      : draft);
    setThesisStatusExplicit(!thesis);
    setThesisSourceRevisionId(noteSeed?.source.note_revision_id ?? null);
    setThesisSourceInstrumentId(noteSeed?.source.instrument_id ?? null);
    setThesisEditor(true);
    if (noteSeed?.source.coverage === "FULL") {
      const url = new URL(window.location.href);
      url.searchParams.set("draft_subject", text(researchSubject.subject_id));
      window.history.replaceState(window.history.state, "", url);
    }
    selectModule("thesis");
  }

  useEffect(() => {
    if (!autoOpenSeedThesis || !observationSeed || !canDraftFromNote || thesisEditor || !proposal.ready || proposal.pending) return;
    startThesisEditor(undefined, true, observationSeed);
    onSeedThesisOpened();
  }, [autoOpenSeedThesis, observationSeed?.source.note_revision_id, canDraftFromNote, thesisEditor, proposal.ready, proposal.pending]);

  function closeThesisEditor() {
    const url = new URL(window.location.href);
    if (url.searchParams.get("draft_subject") === researchSubject.subject_id) {
      const revisionId = url.searchParams.get("note_revision_id");
      if (revisionId) clearNoteThesisDraft(text(researchSubject.subject_id), revisionId);
      url.searchParams.delete("draft_subject");
      window.history.replaceState(window.history.state, "", url);
    }
    setDiscardThesisOpen(false);
    setThesisEditor(false);
    setThesisSourceRevisionId(null);
    setThesisSourceInstrumentId(null);
  }

  function changeThesisDraft(next: ThesisDraft) {
    setThesisDraft(next);
    if (thesisBaseline && thesisSourceRevisionId
      && new URL(window.location.href).searchParams.get("draft_subject") === researchSubject.subject_id) {
      setThesisStorageFailed(!rememberNoteThesisDraft(
        text(researchSubject.subject_id), thesisSourceRevisionId, thesisBaseline.draft, next,
      ));
    }
  }

  const thesisSourceError = thesisSourceInstrumentId
    ? subjectReadError
      ? "研究标的无法验证。你的编辑内容仍保留在此。请先重试“研究详情”再提出判断。"
      : !isNoteDraftSubject(researchSubject, thesisSourceInstrumentId)
        ? "该研究标的已不再匹配笔记内容，或已不再活跃或为草稿状态。你的编辑内容仍保留在此处。"
        : noteReadBlocked || !canDraftFromNote || observationSeed?.source.note_revision_id !== thesisSourceRevisionId
          ? "原始笔记无法验证。你的编辑仍保留在此处。请在提出前重新尝试原始笔记。"
          : null
    : null;
  const proposedThesisStatus = thesisStatusExplicit || !thesisId
    ? thesisDraft.thesisStatus
    : text(theses.find((item) => text(item.thesis_id) === thesisId)?.status);
  const showRoleNextToStatus = LIVE_THESIS_STATUSES.has(proposedThesisStatus) && theses.some(
    (item) => text(item.thesis_id) !== thesisId && text(item.role) === "primary" && LIVE_THESIS_STATUSES.has(text(item.status)),
  );
  const thesisRoleConflict = showRoleNextToStatus && thesisDraft.thesisRole === "primary";

  async function saveThesis() {
    setDetailError(null);
    if (thesisBaseError || thesisSourceError) return;
    const invalidAssumption = thesisDraft.assumptions.findIndex(item => {
      const fields = [item.statement, item.basis, item.falsifiability];
      return fields.some(field => field.trim()) && fields.some(field => !field.trim());
    });
    const invalidInvalidation = thesisDraft.invalidations.findIndex(item =>
      Boolean(item.description.trim() || item.observable.trim() || item.severity !== "soft")
      && (!item.description.trim() || !item.observable.trim()));
    if (invalidAssumption >= 0) { setDetailError(`请补全第 ${invalidAssumption + 1} 条假设的内容、依据和证伪方式。`); return; }
    if (invalidInvalidation >= 0) { setDetailError(`请补全第 ${invalidInvalidation + 1} 个失效条件的描述和可观测信号。`); return; }
    const subjectStatus = String(researchSubject.status).toLowerCase();
    const changesToLiveStatus = ["active", "strengthened", "weakened"].includes(thesisDraft.thesisStatus) && (!thesisId || thesisStatusExplicit);
    if (subjectStatus === "draft" && changesToLiveStatus) { setDetailError("请先启用研究档案，或将研究判断保留为草稿。"); return; }
    if (thesisDraft.thesisRole === "sub" && !thesisDraft.parentThesisId) { setDetailError("子判断必须选择上级主判断。"); return; }
    if (thesisRoleConflict) return;
    const payload: Dict = {
      kind: "thesis_revision",
      title: thesisDraft.title.trim(),
      statement: thesisDraft.statement.trim(),
      rationale: thesisDraft.rationale.trim(),
      confidence_band: thesisDraft.confidenceBand,
      rating: thesisDraft.rating,
      invalidation_check_note: thesisDraft.invalidationCheckNote.trim(),
      assumptions: thesisDraft.assumptions.filter((item) => item.statement.trim()).map((item) => ({ statement: item.statement.trim(), basis: item.basis.trim(), falsifiability: item.falsifiability.trim() })),
      invalidations: thesisDraft.invalidations.filter((item) => item.description.trim()).map((item) => ({ description: item.description.trim(), observable: item.observable.trim(), severity: item.severity })),
      thesis_role: thesisDraft.thesisRole,
      parent_thesis_id: thesisDraft.thesisRole === "sub" ? thesisDraft.parentThesisId : null,
      rival_thesis_ids: thesisDraft.rivalThesisIds,
      replaces_revision_no: thesisDraft.baseRevisionNo,
    };
    if (!thesisId || thesisStatusExplicit) payload.thesis_status = thesisDraft.thesisStatus;
    if (!payload.title || !payload.statement || !payload.rationale || !payload.invalidation_check_note) { setDetailError("请填写标题、判断内容、判断依据和失效检查说明。"); return; }
    const proposedByRationale = thesisSourceRevisionId
      ? noteThesisProvenance(thesisSourceRevisionId)
      : "本地研究工作区提出的投资判断修订";
    await proposal.send({ operation: "thesis_revision", case_id: text(researchSubject.subject_id), thesis_id: thesisId, payload, proposed_by: "user", proposed_by_rationale: proposedByRationale });
  }

  async function decideCandidate(candidate: Dict, action: "confirm" | "reject" | "withdraw", reason?: string) {
    if (proposal.isPending(candidate.idempotency_key)) return;
    const request: Dict = { operation: "candidate", candidate_id: text(candidate.candidate_id), action, reviewed_by: "user", submitted_via: "direct" };
    if (action === "reject") request.rejection_reason = reason;
    else request.review_note = action === "withdraw" ? "用户将该候选标的从本地研究工作区移除" : "已从本地研究工作区确认";
    const finishConfirmation = action === "confirm" && candidate.kind === "thesis_revision"
      ? proposal.watchConfirmation(candidate.idempotency_key) : undefined;
    const result = await onWrite("research_judgment_confirm", request, "research_judgment_confirm");
    const receipt = asDict(result.data);
    const resolved = asDict(receipt.candidate);
    if (action === "confirm" && receipt.affected_entity_type === "thesis_revision"
      && resolved.candidate_id === request.candidate_id && resolved.subject_id === researchSubject.subject_id
      && text(resolved.status).toLowerCase() === "confirmed"
      && typeof receipt.affected_entity_id === "string" && receipt.affected_entity_id.startsWith("rev_")) {
      finishConfirmation?.();
      openConfirmedRevision(receipt.affected_entity_id);
    }
    proposal.dismissReceipt(request.candidate_id);
    if (needsEvidenceLinks || evidenceLinksRequested) evidenceLinksRead.refresh();
    onRefresh();
  }

  async function proposeInstrumentCandidate() {
    setCandidateProposalError(null);
    setCandidateProposalSuccess(null);
    if (!candidateInstrumentId.trim() || !candidateDisplayName.trim()) {
      setCandidateProposalError("在创建提案前，先从建议中选择一个标的。");
      return;
    }
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: {
          kind: "watchlist_item",
          action: "create",
          instrument_id: candidateInstrumentId.trim(),
          display_name: candidateDisplayName.trim(),
          ...(candidateThesisHint.trim() ? { thesis_hint: candidateThesisHint.trim() } : {}),
          triggers: [],
        },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "Instrument attachment proposed from the local Research workspace",
        idempotency_key: idempotencyKey("instrument-candidate-create"),
      }, "research_judgment_propose");
      setCandidateInstrumentQuery("");
      setCandidateInstrumentId("");
      setCandidateDisplayName("");
      setCandidateThesisHint("");
      setCandidateSuggestions([]);
      setCandidateSuggestionsOpen(false);
      setCandidateProposalSuccess("已创建标的提案。请在待审候选中批准，以便直接添加至标的列表。");
      onRefresh();
    } catch (cause) {
      setCandidateProposalError(cause instanceof Error ? cause.message : "候选提案失败。");
    }
  }

  const tags = stringList(researchSubject.topic_tags);
  return (
    <div className="research-detail-stack">
      <ObservationResearchSource
        seed={observationSeed}
        subjectInstrumentId={primaryInstrumentId}
        actionsDisabled={Boolean(subjectReadError)}
        thesisEditorOpen={thesisEditor || proposal.pending}
        planEditorOpen={planEditorOpen}
        noteInEditor={activeModule === "thesis" && thesisEditor && thesisSourceNote !== null}
        onUseThesis={() => {
          if (observationSeed && canDraftFromNote && !thesisEditor) {
            selectModule("thesis");
            startThesisEditor(undefined, true, observationSeed);
          }
        }}
        onUsePlan={() => {
          if (observationSeed?.ready && sourceMatches && !planEditorOpen) {
            selectModule("trade-plan");
            setPlanReviewRequest((current) => current + 1);
          }
        }}
      />
      <ErrorNote>{chartSeedError}</ErrorNote>
      {chartSeed && <Card kicker="来源预览" title="核对图表解读"><p>带入{chartSeed.target === "thesis" ? "新的研究判断草稿" : "交易计划备注"}。仅预填编辑器，审阅和确认仍需单独进行。</p><pre>{chartResearchProvenance(chartSeed)}</pre><p>我的解读 · {chartSeed.note || "未提供解读，可在编辑器补充。"}</p><Button disabled={busy || (chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen)} onClick={acceptChartContext}>将解读带入草稿</Button>{(chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen) && <p>先完成或关闭打开的编辑器，否则草稿将被覆盖。</p>}</Card>}
      <HorizontalTabs className="research-section-nav" items={RESEARCH_MODULES.map((module) => ({ id: module.key, label: module.label, attention: module.key === "overview" && pendingCandidates.length > 0, suffix: module.key === "overview" && pendingCandidates.length > 0 ? <span className="horizontal-tab-count" aria-label={`${pendingCandidates.length} 待审候选`}>{pendingCandidates.length}</span> : undefined }))} value={activeModule} onChange={selectModule} ariaLabel="研究标的模块" idPrefix="research-tab" panelIdPrefix="research-panel" />
      {quickAdjustment && activeModule !== "quick-review" && <Button onClick={() => selectModule("quick-review")}>返回快速回顾</Button>}
      <section id="research-panel-quick-review" role="tabpanel" aria-labelledby="research-tab-quick-review" hidden={activeModule !== "quick-review"}>
        <ErrorNote>{quickDraftError}</ErrorNote>
        <QuickReview key={text(researchSubject.subject_id)} subjectId={text(researchSubject.subject_id)} enabled={activeModule === "quick-review"} onAdjustThesis={(seed) => {
          setQuickDraftError(null);
          if (proposal.pending) { setQuickDraftError("打开新草稿前，请先检查原始投资判断提案。"); return; }
          if (seed && seed.sourceInstrumentId !== primaryInstrumentId) { setQuickDraftError("研究标的与本预览不同。应用前请先刷新研究和快速复核。"); return; }
          const primaryThesis = liveTheses.find((item) => text(item.role).toLowerCase() === "primary");
          if (seed && (thesisEditor || (primaryThesis ? text(primaryThesis.thesis_id) : null) !== seed.expectedThesisId || (primaryThesis ? text(revisions.get(text(primaryThesis.thesis_id))?.revision_id, "") : null) !== seed.expectedRevisionId)) {
            setQuickDraftError(thesisEditor ? "你的正式投资判断编辑器已经打开。在应用此建议草稿前，请先完成或关闭它，已有修改已保留。" : "当前的主要投资判断与该预览内容不同。在应用前，请先刷新研究和快速复核。"); return;
          }
          setQuickAdjustment(true);
          if (!thesisEditor) {
            const currentThesis = seed ? primaryThesis : primaryThesis ?? liveTheses[0];
            startThesisEditor(currentThesis, !currentThesis);
            if (!currentThesis) setThesisDraft((current) => ({ ...current, thesisStatus: "draft" }));
            if (seed) { setThesisDraft((current) => ({ ...current, statement: seed.statement, rationale: [current.rationale, seed.rationale].filter(Boolean).join("\n\n") })); setThesisSourceRevisionId(seed.sourceRevisionId); }
          }
          selectModule("thesis");
        }} onAdjustPlan={() => { setQuickAdjustment(true); if (!planEditorOpen) setPlanReviewRequest((value) => value + 1); selectModule("trade-plan"); }} />
      </section>
      {(proposal.pending || proposal.saved) && <Card kicker="判断提议" title={proposal.pending ? "核对提议状态" : "已存提议"}>
        {proposal.saved && <p role="status">候选项 {proposal.saved.candidate_id} · {displayCode(proposal.saved.status)}。{proposal.saved.status === "proposed" && !savedCandidateId && " 刷新研究以检查是否仍处于待处理状态。"}</p>}
        {savedCandidateId && <Button onClick={() => goToSection(`research-candidate-${savedCandidateId}`)}>查看已存提议</Button>}
        {savedRevisionId && <Button onClick={() => openConfirmedRevision(savedRevisionId)}>读取已确认版本</Button>}
        {proposal.pending && <>
          <p>在创建新提案前，请检查原始请求。仅查看已保存的研究内容。</p>
          <ErrorNote role="alert">{proposal.error}</ErrorNote>
          {proposal.storageWarning && <p>浏览器恢复存储不可用。请保持此标签页打开，以查看原始请求。</p>}
          {proposal.notFound && <p role="status">尚未找到回执。原始请求在您清除此标记后仍可能完成。{!proposal.canRetry && " 草稿文本仅在标签页重新加载前保留。"}</p>}
          <ActionGroup>
            <Button variant="primary" disabled={busy || proposal.working} onClick={() => { void proposal.check(); }}>核对已存提议</Button>
            {proposal.canRetry && <Button disabled={busy || proposal.working} onClick={() => { void proposal.send(); }}>重试原提议</Button>}
            {proposal.notFound && <Button disabled={busy || proposal.working} onClick={proposal.clear}>清除恢复标记</Button>}
          </ActionGroup>
        </>}
      </Card>}
      {pendingCandidates.length > 0 && <Card id="research-section-review" className="research-candidates-card" kicker="等待本人审阅" title="待审阅的提议" description="先核对提议的全部内容，再决定确认、拒绝或撤回当前版本。" action={<Badge value={`${pendingCandidates.length} 项待确认`} />}>{pendingCandidates.map((candidate) => <PendingCandidate key={text(candidate.candidate_id)} candidate={candidate} context={{ ...asDict(scopedEvidence?.data), questions: openQuestions }} subjectStatus={String(researchSubject.status).toLowerCase()} instrumentId={primaryInstrumentId} busy={busy} checkingOutcome={proposal.isPending(candidate.idempotency_key)} onDecision={decideCandidate} />)}</Card>}
      <section id="research-panel-overview" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-overview" hidden={activeModule !== "overview"}>
      <Card id="research-section-overview" className="research-subject-detail" kicker={optionLabel(text(researchSubject.subject_type, "研究档案").toLowerCase())} title={text(researchSubject.title, "无名研究标的")} action={<ActionGroup align="end"><Button type="button" disabled={busy} onClick={() => { if (subjectEditor) { subjectChanges.cancel(); return; } setSubjectDraft(subjectDraftFrom(researchSubject)); setDetailError(null); setSubjectEditor(true); }}>{subjectEditor ? "收起编辑器" : "编辑档案"}</Button>{String(researchSubject.status).toLowerCase() === "draft" && <Button variant="primary" disabled={busy} onClick={() => { void activateSubject(); }}>开始跟踪</Button>}<PageActionMenu ariaLabel="研究标的基本操作" items={String(researchSubject.status).toLowerCase() === "archived" ? [{ id: "restore", label: "恢复为草稿", disabled: busy, onSelect: () => { void restoreSubject(); } }] : [{ id: "archive", label: "归档", disabled: busy, onSelect: archiveSubject }]} /></ActionGroup>}>
        <Badge value={text(researchSubject.status, "UNKNOWN").toUpperCase()} display={optionLabel(text(researchSubject.status, "未知").toLowerCase())} />
        <DescriptionList columns={3} items={[{ label: "关联标的", value: instrumentInventory.length === 0 ? "—" : <span className="research-overview-instruments">{instrumentInventory.map((instrument) => <span key={`${instrument.status}-${instrument.instrumentId}`}><strong>{instrument.displayName}</strong><small>{instrument.status === "PRIMARY" ? "主要标的" : displayCode(instrument.status)}</small></span>)}</span> }, { label: "创建时间", value: formatDate(researchSubject.created_at) }, { label: "更新时间", value: formatDate(researchSubject.updated_at) }]} />
        <p className="research-summary">{text(researchSubject.summary, "无研究标的摘要。")}</p>
        <div className="research-tags" aria-label="研究标的标签">{tags.length === 0 ? <span className="muted">暂无标签</span> : tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</div>
        {stringList(researchSubject.linked_subject_ids).length > 0 && <div className="research-linked-subjects"><span>关联研究档案</span>{stringList(researchSubject.linked_subject_ids).map((subjectId) => <Button type="button" key={subjectId} onClick={() => onSelectSubject(subjectId)}>{text(library.find(record => record.subject?.subject_id === subjectId)?.subject?.title, "档案 …" + subjectId.slice(-8))}</Button>)}</div>}
        {failure && <div className="research-state-error" role="status"><strong>部分资料未能读取</strong><span>{failure}</span><small>仍可编辑档案信息。请在研究资料恢复后再编辑判断。</small></div>}
      <ActionGroup>{primaryInstrumentId && <LinkButton href={`/charts?instrument_id=${encodeURIComponent(primaryInstrumentId)}&subject_id=${encodeURIComponent(text(researchSubject.subject_id))}`}>查看图表</LinkButton>}<LinkButton href={`/decision-workbench?subject_id=${encodeURIComponent(text(researchSubject.subject_id))}&capture=decision`}>记录决策</LinkButton></ActionGroup>
      </Card>
      {subjectChanges.dialog}
      {subjectEditor && <SubjectEditor library={library} currentId={text(researchSubject.subject_id)} draft={subjectDraft} editing busy={busy} error={detailError} onChange={value => { subjectChanges.touch(); setSubjectDraft(value); }} onCancel={subjectChanges.cancel} onSave={() => { void saveSubject(); }} />}
      <ResearchChanges subjectId={text(researchSubject.subject_id)} />
      <Card id="research-section-continuity" className="research-continuity-check" kicker="研究状态" title="完整性检查" action={continuitySignals.length > 0 ? <Badge value={`${continuitySignals.length} 项待处理`} /> : undefined}>
        {continuitySignals.length === 0 ? <div className="attention-clear"><span aria-hidden="true">✓</span><div><strong>关键判断资料已齐全</strong><small>继续分别检查当前事实和催化事件结果。</small></div></div> : <div className="continuity-checklist">{continuitySignals.map((signal) => signal.key === "candidates" ? <Button className="continuity-checklist-action" type="button" key={signal.key} onClick={() => goToSection("research-section-review")}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div><span className="continuity-action-copy">查看队列 <ArrowDown aria-hidden="true" /></span></Button> : <article key={signal.key}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div></article>)}</div>}
      </Card>

      <Disclosure className="research-raw" variant="code" title={<>查看该研究标的的持续状态</>}><pre>{displayJson(state)}</pre></Disclosure>
      </section>
      <section id="research-panel-instruments" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-instruments" hidden={activeModule !== "instruments"}>
      <Card id="research-section-selection" className="research-selection-card" kicker="标的筛选" title="关联标的" action={<Badge value={`${instrumentInventory.length} 个标的`} />}>
        <div className="research-selection-subhead"><strong>提议关联标的</strong></div>
        <div className="research-selection-create">
          <Field label="市场" required><Select value={candidateMarket} required onChange={(event) => { setCandidateMarket(event.target.value); setCandidateInstrumentQuery(""); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestions([]); setCandidateResolveMessage(null); }}>{CANDIDATE_MARKETS.map((market) => <option key={market}>{market}</option>)}</Select></Field>
          <div className="research-field research-instrument-combobox">
            <label htmlFor="candidate-instrument-query"><span><b className="required-mark" aria-hidden="true">*</b>标的代码</span></label>
            <div className={`research-combobox-control${candidateInstrumentId ? " selected" : ""}`}><Search aria-hidden="true" /><Input appearance="embedded" id="candidate-instrument-query" role="combobox" aria-autocomplete="list" aria-expanded={candidateSuggestionsOpen} aria-controls="candidate-instrument-suggestions" required autoComplete="off" value={candidateInstrumentQuery} onFocus={() => { if (candidateSuggestions.length > 0 || candidateResolveMessage) setCandidateSuggestionsOpen(true); }} onBlur={() => window.setTimeout(() => setCandidateSuggestionsOpen(false), 120)} onChange={(event) => { setCandidateInstrumentQuery(event.target.value); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestionsOpen(true); setCandidateProposalError(null); }} placeholder="搜索代码或名称，例如 UCO" />{candidateResolving && <span className="research-combobox-loading">正在查找…</span>}</div>
            {candidateSuggestionsOpen && (candidateSuggestions.length > 0 || candidateResolveMessage) && <div className="research-combobox-options" id="candidate-instrument-suggestions" role="listbox">{candidateSuggestions.map((suggestion) => <SelectableRow type="button" role="option" selected={candidateInstrumentId === suggestion.instrument_id} aria-selected={candidateInstrumentId === suggestion.instrument_id} key={suggestion.instrument_id} onMouseDown={(event) => event.preventDefault()} onClick={() => { setCandidateInstrumentId(suggestion.instrument_id); setCandidateInstrumentQuery(suggestion.instrument_id); setCandidateDisplayName(suggestion.name); setCandidateSuggestionsOpen(false); setCandidateResolveMessage(null); setCandidateProposalError(null); }}><strong>{suggestion.symbol} · {suggestion.name}</strong><small>{suggestion.instrument_id}{suggestion.exchange ? ` · ${suggestion.exchange}` : ""}</small></SelectableRow>)}{candidateSuggestions.length === 0 && candidateResolveMessage && <p role="status">{candidateResolveMessage}</p>}</div>}
          </div>
          <Field label="显示名称" required><Input value={candidateDisplayName} required readOnly placeholder="选择标的后自动填写" /></Field>
          <Field label="理由"><Input value={candidateThesisHint} onChange={(event) => setCandidateThesisHint(event.target.value)} placeholder="可选" /></Field>
          <ActionButton onClick={() => { void proposeInstrumentCandidate(); }} busy={busy || candidateResolving} disabled={!candidateInstrumentId || !candidateDisplayName}>提议关联标的</ActionButton>
        </div>
        {candidateProposalError && <div className="inline-error research-selection-feedback" role="alert">{candidateProposalError}</div>}
        {candidateProposalSuccess && <div className="inline-success research-selection-feedback" role="status">{candidateProposalSuccess}</div>}
        <div className="research-selection-subhead"><strong>当前标的</strong></div>
        {instrumentInventory.length === 0 ? <Empty>此研究标的未关联任何标的。</Empty> : <div className="research-selection-list">{primaryInstrumentId && <article className="research-selection-item status-primary"><div><strong>{shortId(primaryInstrumentId)}</strong><small>{primaryInstrumentId}</small></div><ActionGroup className="research-selection-actions" align="end"><Badge value="PRIMARY" /></ActionGroup></article>}{additionalInstrumentCandidates.map((candidate) => <article className="research-selection-item" key={text(candidate.item_id)}><div><strong>{text(candidate.display_name)}</strong><small>{text(candidate.instrument_id, `${text(candidate.market)}:${text(candidate.symbol)}`)}</small>{text(candidate.thesis_hint, "") ? <p>{text(candidate.thesis_hint)}</p> : null}</div><ActionGroup className="research-selection-actions" align="end"><Badge value="INSTRUMENT" /></ActionGroup></article>)}</div>}
      </Card>
      </section>
      <section id="research-panel-evidence" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-evidence" hidden={activeModule !== "evidence"}>
        <p className="card-note">想了解事件预期的变化？ <LinkButton href="/predictions" size="sm">查阅预测市场</LinkButton></p>
        <EvidenceImpactPanel subjectId={text(researchSubject.subject_id)} onWrite={onWrite} onRefresh={onRefresh} busy={busy} linksRead={evidenceLinksRead} />
        <DecisionReplayPanel key={reviewLink.decisionId ?? ""} subjectId={text(researchSubject.subject_id)} linksRead={evidenceLinksRead} linkedDecisionId={reviewLink.decisionId} />
      </section>
      <section id="research-panel-thesis" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-thesis" hidden={activeModule !== "thesis"}>
      {activeModule === "thesis" && reviewLink.revisionId && <HistoricalThesisRevision
        key={reviewLink.revisionId} subjectId={text(researchSubject.subject_id)} revisionId={reviewLink.revisionId} onReadRevision={openConfirmedRevision} />}
      {String(researchSubject.status).toLowerCase() === "draft" && <div className="research-state-warning">
        <p>启用判断前，请先启用研究档案。</p>
        <ActionButton busy={busy} onClick={() => { void activateSubject(); }}>启用研究档案</ActionButton>
      </div>}
      <Card id="research-section-thesis" className="research-theses-card" kicker="当前观点" title="研究判断" description="逐版记录判断、依据和可验证的失效条件。" action={!thesisEditor ? <ActionButton disabled={!proposal.ready || proposal.pending} onClick={() => startThesisEditor(undefined, true)}>新建研究判断</ActionButton> : <Badge value="EDITING" display="编辑中" />}>
        {thesisEditor && thesisBaseError && <>
          <ErrorNote role="alert">{thesisBaseError}</ErrorNote>
          <LinkButton href={`/research?subject_id=${encodeURIComponent(text(researchSubject.subject_id))}&section=thesis`} target="_blank" rel="noopener noreferrer">在新标签页核对当前判断</LinkButton>
        </>}
        {thesisEditor && thesisStorageFailed && <ErrorNote>您的编辑内容位于本页面。浏览器无法在刷新时保留这些编辑。</ErrorNote>}
        {checks.length > 0 && <Disclosure title="当前版本的失效条件" variant="compact">
          <p>满 30 天仅提示复查，未自动判定失效。</p>
          {checks.map(check => <p key={String(check.invalidation_id)}>
            <Badge value={String(check.status).toUpperCase()} /> {text(check.description)} · 核对信号 {text(check.observable)} ·
            {conditionReview(check).label}
            {check.triggered_at ? " · 触发于 "+formatDate(check.triggered_at)+" · "+text(check.triggered_reason) : ""}
          </p>)}
        </Disclosure>}
        {evidence && currentTargets.length > 0 && !evidenceLinksRead.loading && <p className="card-note">
          {evidence.impacts_has_more || evidence.coverage.impacts !== "COMPLETE" || evidence.coverage.targets !== "COMPLETE" ? "证据记录不完整，暂无法核清证据缺口。" :
            missingEvidence.length > 0 ? `还有${missingEvidence.length} 项当前假设未关联证据。` : "当前假设均已关联证据。"}
          {oldestFact && <>已知证据中最早的事实发生于 {formatDate(oldestFact)}，请核对是否仍适用。</>}
          {unavailable > 0 && `有 ${unavailable} 条证据的原始来源已不可用，请重新核实。`}
          {opposing > 0 && `其中有 ${opposing} 条反证，请核对失效条件。`}
          <Button size="sm" onClick={() => setActiveModule("evidence")}>核对证据</Button>
        </p>}
        {thesisEditor ? <ThesisEditor draft={thesisDraft} thesisId={thesisId} sourceNote={thesisSourceNote} availableTheses={theses} statusExplicit={thesisStatusExplicit} subjectStatus={String(researchSubject.status).toLowerCase()} showRoleNextToStatus={showRoleNextToStatus} busy={busy || proposal.pending} saveDisabled={Boolean(thesisBaseError || thesisSourceError || thesisRoleConflict)} error={thesisSourceError ?? detailError ?? (proposal.pending ? null : proposal.error)} onChange={changeThesisDraft} onStatusExplicitChange={setThesisStatusExplicit} onCancel={() => { if (thesisDirty) setDiscardThesisOpen(true); else closeThesisEditor(); }} onSave={() => { void saveThesis(); }} /> : theses.length === 0 ? <div className="research-no-thesis"><p>尚未有投资判断。请使用上方的“创建投资判断”功能撰写你的观点。</p></div> : <ThesisRelationshipList theses={theses} revisions={revisions} assumptions={assumptions} invalidations={invalidations} onEdit={startThesisEditor} onReadRevision={openConfirmedRevision} busy={busy || proposal.pending} canActivate={String(researchSubject.status).toLowerCase() === "active"} onActivate={target => {
            startThesisEditor(target);
            setThesisDraft(current => ({ ...current, thesisStatus: "active" }));
            setThesisStatusExplicit(true);
          }} />}
      </Card>
      <QuestionResearchPanel subjectId={text(researchSubject.subject_id)} questions={openQuestions} onWrite={onWrite} onRefresh={onRefresh} busy={busy} linksRead={evidenceLinksRead} reference={activeModule === "thesis" ? reviewLink.question : null} />
      </section>
      <ResearchContinuity key={text(researchSubject.subject_id)} chartSeed={acceptedChartSeed} chartReviewRequest={chartReviewRequest} activeModule={activeModule} subject={researchSubject} state={state} onWrite={onWrite} onRefresh={onRefresh} busy={busy} observationSeed={observationSeed} planReviewRequest={planReviewRequest} onPlanEditingChange={setPlanEditorOpen} />
      {activeModule === "valuation" && <section id="research-panel-valuation" role="tabpanel" aria-labelledby="research-tab-valuation"><ValuationLedger subjectId={text(researchSubject.subject_id)} instrumentId={primaryInstrumentId} /></section>}
      {(activeModule === "calibration" || (retainCalibration && activeModule === "thesis")) && <section id="research-panel-calibration" role="tabpanel" aria-labelledby="research-tab-calibration" hidden={activeModule !== "calibration"}>
        <ProbabilityCalibration subjectId={text(researchSubject.subject_id)} onOpenQuestion={openQuestionFromCalibration} />
        {activeModule === "calibration" && <JudgmentCalibration subjectId={text(researchSubject.subject_id)} />}
      </section>}
      <section id="research-panel-monitors" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-monitors" hidden={activeModule !== "monitors"}>
      <MonitorLinks monitorData={monitorData} loading={monitorLoading} subjectId={text(researchSubject.subject_id)} />
      </section>
      <ConfirmationDialog
        open={discardThesisOpen}
        title="放弃判断修改？"
        description="修改仍保留在本标签页。放弃后将丢失这次尚未提交的内容。"
        closeLabel="关闭对话框"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        tone="warning"
        onCancel={() => setDiscardThesisOpen(false)}
        onConfirm={closeThesisEditor}
      />
      <ConfirmationDialog
        open={archiveConfirmation}
        title="归档研究档案"
        description="归档会保留历史判断、证据和监控。请继续填写归档原因，再确认操作。"
        cancelLabel="取消" closeLabel="关闭对话框"
        confirmLabel="填写归档原因"
        tone="warning"
        onCancel={() => setArchiveConfirmation(false)}
        onConfirm={confirmArchiveSubject}
      />
      <TextInputDialog
        open={archiveReasonOpen}
        title="归档研究档案"
        description="说明该档案移出研究范围的原因。提交后，原因将写入归档审计记录。"
        cancelLabel="取消"
        label="归档原因"
        value={archiveReason}
        onChange={(value) => { setArchiveReason(value); setArchiveReasonError(null); }}
        onSubmit={(value) => { void submitArchiveSubject(value); }}
        onCancel={() => setArchiveReasonOpen(false)}
        required
        multiline
        helperText="归档后仍会保留历史判断、证据、监控和审计记录。"
        error={archiveReasonError}
        confirmLabel="归档研究档案"
        tone="warning"
        busy={busy}
      />
      <ConfirmationDialog
        open={restoreConfirmation}
        title="恢复研究档案"
        description="恢复为草稿将保留历史判断、交易计划和审计记录。本次操作将提出并确认恢复提议。"
        cancelLabel="取消" closeLabel="关闭对话框"
        confirmLabel="恢复为草稿"
        onCancel={() => setRestoreConfirmation(false)}
        onConfirm={() => { setRestoreConfirmation(false); void executeRestoreSubject(); }}
        busy={busy}
      />
      <div id={`research-detail-${text(researchSubject.subject_id)}`} className="sr-only">{text(researchSubject.subject_id)}</div>
    </div>
  );
}
