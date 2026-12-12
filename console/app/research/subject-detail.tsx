"use client";

import { ASSOCIATION_REVIEW_EVENT, associationResultUrl, type AssociationIdentity } from "../lib/association-suggestions";
import { Tag } from "../components/ui/controls";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { EvidenceImpactPanel } from "./evidence-impact-panel";
import { useResearchDraftGuard } from "../lib/research-draft-guard";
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
      ? [{ key: "draft-lifecycle", severity: "ACTION", title: "Research is not tracking yet", detail: "Start Tracking before making a Thesis or Trade Plan live. Draft research and Decisions remain available." }]
      : []),
    ...(String(researchSubject.status).toLowerCase() === "active" && liveTheses.length === 0
      ? [{ key: "live-thesis", severity: "ACTION", title: "No live Thesis", detail: "Tracking is active, but no current falsifiable judgment is live." }]
      : []),
    ...(liveTheses.length > 0 && assumptions.length === 0
      ? [{ key: "assumptions", severity: "GAP", title: "Assumptions are not explicit", detail: "Record the premises that must remain true for the live Thesis." }]
      : []),
    ...(liveTheses.length > 0 && invalidations.length === 0
      ? [{ key: "invalidations", severity: "GAP", title: "Invalidation is not explicit", detail: "Add a falsifiable condition that would retire or weaken the judgment." }]
      : []),
    ...(unresolvedQuestionCount > 0
      ? [{ key: "questions", severity: "OPEN", title: `${unresolvedQuestionCount} open question${unresolvedQuestionCount === 1 ? "" : "s"}`, detail: "Resolve these with new evidence before increasing conviction." }]
      : []),
    ...(pendingCandidates.length > 0
      ? [{ key: "candidates", severity: "REVIEW", title: `${pendingCandidates.length} candidate${pendingCandidates.length === 1 ? "" : "s"} awaiting review`, detail: "Confirm, reject, or withdraw each exact proposal." }]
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
      ? "The saved base revision is unavailable. Reopen the Thesis after it loads."
      : thesisDraft.baseRevisionNo !== latestThesisRevision
        ? `Thesis v${latestThesisRevision} is now current. Review it before starting another revision. Your draft is still here.`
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
    ? "The Thesis proposal outcome is unconfirmed. Check the original proposal receipt when you return. Leave?"
    : "Leave and discard your unsaved Thesis changes?");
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
  const evidenceLinksRead = {
    ...evidenceLinksRequest,
    data: linksScopeMatches ? evidenceLinksRequest.data : null,
    error: evidenceLinksRequest.error ?? (evidenceLinksRequest.data && !linksScopeMatches && !evidenceLinksRequest.loading ? "Source choices do not match the selected Research Subject." : null),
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
  const [archiveReason, setArchiveReason] = useState("Research scope ended or judgment invalidated");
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
    setChartSeedError(seed ? null : "Chart context expired, is unavailable, or does not match this exact Subject and Instrument. Reopen the chart to stage it again.");
  }, [researchSubject.subject_id, primaryInstrumentId]);
  function acceptChartContext() {
    if (!chartSeed || busy || (chartSeed.target === "thesis" ? thesisEditor || !proposal.ready || proposal.pending : planEditorOpen)) return;
    const accepted = consumeChartResearchContext(window.sessionStorage, chartSeed.id, primaryInstrumentId, text(researchSubject.subject_id, ""));
    if (!accepted) { setChartSeedError("Chart context expired or changed. Reopen the chart."); return; }
    if (accepted.target === "thesis") {
      setThesisBaseline(null);
      setThesisId(null); setThesisSourceRevisionId(null);
      setThesisDraft({ ...EMPTY_THESIS_DRAFT, title: `${shortId(primaryInstrumentId)} Chart Review`, statement: accepted.note, rationale: chartResearchProvenance(accepted), thesisStatus: "draft" });
      setThesisStatusExplicit(true); setThesisEditor(true); setActiveModule("thesis");
    } else {
      setAcceptedChartSeed(accepted); setChartReviewRequest((value) => value + 1); setActiveModule("trade-plan");
    }
    setChartSeed(null); setChartSeedError(null);
    const url = new URL(window.location.href); url.searchParams.delete("chart_context"); window.history.replaceState({}, "", url);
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
        setCandidateResolveMessage(suggestions.length === 0 ? "No selectable Instrument matched this market and query." : null);
      } catch (cause) {
        if (cancelled) return;
        setCandidateSuggestions([]);
        setCandidateSuggestionsOpen(true);
        setCandidateResolveMessage(cause instanceof Error ? cause.message : "Instrument lookup failed.");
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
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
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
    setArchiveReason(archiveReason || "Research scope ended or judgment invalidated");
    setArchiveReasonError(null);
    setArchiveReasonOpen(true);
  }

  async function submitArchiveSubject(reason: string) {
    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      setArchiveReasonError("Archive Reason is required.");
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
        review_note: "User withdrew the archive and restored the Research Subject to Draft from the local Research workspace",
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
      window.history.replaceState(null, "", url);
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
      window.history.replaceState(null, "", url);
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
      ? "The Research Subject could not be verified. Your edits are still here. Retry Research Detail before proposing."
      : !isNoteDraftSubject(researchSubject, thesisSourceInstrumentId)
        ? "This Research Subject no longer matches the note or is no longer active or draft. Your edits are still here."
        : noteReadBlocked || !canDraftFromNote || observationSeed?.source.note_revision_id !== thesisSourceRevisionId
          ? "The original note could not be verified. Your edits are still here. Retry Original Note before proposing."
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
      : "Thesis revision proposed from the local Research workspace";
    await proposal.send({ operation: "thesis_revision", case_id: text(researchSubject.subject_id), thesis_id: thesisId, payload, proposed_by: "user", proposed_by_rationale: proposedByRationale });
  }

  async function decideCandidate(candidate: Dict, action: "confirm" | "reject" | "withdraw", reason?: string) {
    if (proposal.isPending(candidate.idempotency_key)) return;
    const request: Dict = { operation: "candidate", candidate_id: text(candidate.candidate_id), action, reviewed_by: "user", submitted_via: "direct" };
    if (action === "reject") request.rejection_reason = reason;
    else request.review_note = action === "withdraw" ? "User withdrew the candidate from the local Research workspace" : "Confirmed from the local Research workspace";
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
      setCandidateProposalError("Choose an Instrument from the suggestions before creating a proposal.");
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
      setCandidateProposalSuccess("Instrument proposal created. Approve it in Pending Candidates to add it directly to Instruments.");
      onRefresh();
    } catch (cause) {
      setCandidateProposalError(cause instanceof Error ? cause.message : "Candidate proposal failed.");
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
      {chartSeed && <Card kicker="来源预览" title="核对图表解读"><p>带入{chartSeed.target === "thesis" ? "新的研究判断草稿" : "交易计划备注"}。仅预填编辑器，审阅和确认仍需单独进行。</p><pre>{chartResearchProvenance(chartSeed)}</pre><p>我的解读 · {chartSeed.note || "未提供解读，可在编辑器补充。"}</p><Button disabled={busy || (chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen)} onClick={acceptChartContext}>将解读带入草稿</Button>{(chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen) && <p>Finish or close the open editor first; your draft will not be overwritten.</p>}</Card>}
      <HorizontalTabs className="research-section-nav" items={RESEARCH_MODULES.map((module) => ({ id: module.key, label: module.label, attention: module.key === "overview" && pendingCandidates.length > 0, suffix: module.key === "overview" && pendingCandidates.length > 0 ? <span className="horizontal-tab-count" aria-label={`${pendingCandidates.length} Pending Candidates`}>{pendingCandidates.length}</span> : undefined }))} value={activeModule} onChange={selectModule} ariaLabel="Research Subject Modules" idPrefix="research-tab" panelIdPrefix="research-panel" />
      {quickAdjustment && activeModule !== "quick-review" && <Button onClick={() => selectModule("quick-review")}>返回快速回顾</Button>}
      <section id="research-panel-quick-review" role="tabpanel" aria-labelledby="research-tab-quick-review" hidden={activeModule !== "quick-review"}>
        <ErrorNote>{quickDraftError}</ErrorNote>
        <QuickReview key={text(researchSubject.subject_id)} subjectId={text(researchSubject.subject_id)} enabled={activeModule === "quick-review"} onAdjustThesis={(seed) => {
          setQuickDraftError(null);
          if (proposal.pending) { setQuickDraftError("Check the original Thesis proposal before opening another draft."); return; }
          if (seed && seed.sourceInstrumentId !== primaryInstrumentId) { setQuickDraftError("The Research Subject Instrument differs from this preview. Refresh Research and Quick Review before applying it."); return; }
          const primaryThesis = liveTheses.find((item) => text(item.role).toLowerCase() === "primary");
          if (seed && (thesisEditor || (primaryThesis ? text(primaryThesis.thesis_id) : null) !== seed.expectedThesisId || (primaryThesis ? text(revisions.get(text(primaryThesis.thesis_id))?.revision_id, "") : null) !== seed.expectedRevisionId)) {
            setQuickDraftError(thesisEditor ? "Your formal Thesis editor is already open. Finish or close it before applying this proposed draft; existing edits were kept." : "The current PRIMARY Thesis differs from this preview. Refresh Research and Quick Review before applying it."); return;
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
        {proposal.saved && <p role="status">Candidate {proposal.saved.candidate_id} · {proposal.saved.status.toUpperCase()}.{proposal.saved.status === "proposed" && !savedCandidateId && " Refresh Research to check whether it is still pending."}</p>}
        {savedCandidateId && <Button onClick={() => goToSection(`research-candidate-${savedCandidateId}`)}>查看已存提议</Button>}
        {savedRevisionId && <Button onClick={() => openConfirmedRevision(savedRevisionId)}>读取已确认版本</Button>}
        {proposal.pending && <>
          <p>Check the original request before creating another proposal. Checking only reads saved Research.</p>
          <ErrorNote role="alert">{proposal.error}</ErrorNote>
          {proposal.storageWarning && <p>Browser recovery storage is unavailable. Keep this tab open to check the original request.</p>}
          {proposal.notFound && <p role="status">No receipt was found yet. The original request may still finish after you clear this marker.{!proposal.canRetry && " Draft text is kept only until the tab reloads."}</p>}
          <ActionGroup>
            <Button variant="primary" disabled={busy || proposal.working} onClick={() => { void proposal.check(); }}>核对已存提议</Button>
            {proposal.canRetry && <Button disabled={busy || proposal.working} onClick={() => { void proposal.send(); }}>重试原提议</Button>}
            {proposal.notFound && <Button disabled={busy || proposal.working} onClick={proposal.clear}>清除恢复标记</Button>}
          </ActionGroup>
        </>}
      </Card>}
      {pendingCandidates.length > 0 && <Card id="research-section-review" className="research-candidates-card" kicker="等待本人审阅" title="待审阅的提议" description="先核对提议的全部内容，再决定确认、拒绝或撤回当前版本。" action={<Badge value={`${pendingCandidates.length} PROPOSED`} />}>{pendingCandidates.map((candidate) => <PendingCandidate key={text(candidate.candidate_id)} candidate={candidate} context={{ ...asDict(evidenceLinksRead.data?.data), questions: openQuestions }} subjectStatus={String(researchSubject.status).toLowerCase()} instrumentId={primaryInstrumentId} busy={busy} checkingOutcome={proposal.isPending(candidate.idempotency_key)} onDecision={decideCandidate} />)}</Card>}
      <section id="research-panel-overview" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-overview" hidden={activeModule !== "overview"}>
      <Card id="research-section-overview" className="research-subject-detail" kicker={optionLabel(text(researchSubject.subject_type, "研究档案").toLowerCase())} title={text(researchSubject.title, "Unnamed Research Subject")} action={<ActionGroup align="end"><Button type="button" disabled={busy} onClick={() => { if (subjectEditor) { subjectChanges.cancel(); return; } setSubjectDraft(subjectDraftFrom(researchSubject)); setDetailError(null); setSubjectEditor(true); }}>{subjectEditor ? "收起编辑器" : "编辑档案"}</Button>{String(researchSubject.status).toLowerCase() === "draft" && <Button variant="primary" disabled={busy} onClick={() => { void activateSubject(); }}>开始跟踪</Button>}<PageActionMenu ariaLabel="Research Subject Actions" items={String(researchSubject.status).toLowerCase() === "archived" ? [{ id: "restore", label: "恢复为草稿", disabled: busy, onSelect: () => { void restoreSubject(); } }] : [{ id: "archive", label: "归档", disabled: busy, onSelect: archiveSubject }]} /></ActionGroup>}>
        <Badge value={text(researchSubject.status, "UNKNOWN").toUpperCase()} display={optionLabel(text(researchSubject.status, "未知").toLowerCase())} />
        <DescriptionList columns={3} items={[{ label: "关联标的", value: instrumentInventory.length === 0 ? "—" : <span className="research-overview-instruments">{instrumentInventory.map((instrument) => <span key={`${instrument.status}-${instrument.instrumentId}`}><strong>{instrument.displayName}</strong><small>{instrument.status === "PRIMARY" ? "主要标的" : instrument.status}</small></span>)}</span> }, { label: "创建时间", value: formatDate(researchSubject.created_at) }, { label: "更新时间", value: formatDate(researchSubject.updated_at) }]} />
        <p className="research-summary">{text(researchSubject.summary, "No Research Subject summary.")}</p>
        <div className="research-tags" aria-label="Research Subject Tags">{tags.length === 0 ? <span className="muted">暂无标签</span> : tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</div>
        {stringList(researchSubject.linked_subject_ids).length > 0 && <div className="research-linked-subjects"><span>关联研究档案</span>{stringList(researchSubject.linked_subject_ids).map((subjectId) => <Button type="button" key={subjectId} onClick={() => onSelectSubject(subjectId)}>{text(library.find(record => record.subject?.subject_id === subjectId)?.subject?.title, "档案 …" + subjectId.slice(-8))}</Button>)}</div>}
        {failure && <div className="research-state-error" role="status"><strong>部分资料未能读取</strong><span>{failure}</span><small>仍可编辑档案信息。请在研究资料恢复后再编辑判断。</small></div>}
      <ActionGroup>{primaryInstrumentId && <LinkButton href={`/charts?instrument_id=${encodeURIComponent(primaryInstrumentId)}&subject_id=${encodeURIComponent(text(researchSubject.subject_id))}`}>查看图表</LinkButton>}<LinkButton href={`/decision-workbench?subject_id=${encodeURIComponent(text(researchSubject.subject_id))}&capture=decision`}>记录决策</LinkButton></ActionGroup>
      </Card>
      {subjectChanges.dialog}
      {subjectEditor && <SubjectEditor library={library} currentId={text(researchSubject.subject_id)} draft={subjectDraft} editing busy={busy} error={detailError} onChange={value => { subjectChanges.touch(); setSubjectDraft(value); }} onCancel={subjectChanges.cancel} onSave={() => { void saveSubject(); }} />}
      <ResearchChanges subjectId={text(researchSubject.subject_id)} />
      <Card id="research-section-continuity" className="research-continuity-check" kicker="研究状态" title="完整性检查" action={continuitySignals.length > 0 ? <Badge value={`${continuitySignals.length} OPEN`} /> : undefined}>
        {continuitySignals.length === 0 ? <div className="attention-clear"><span aria-hidden="true">✓</span><div><strong>关键判断资料已齐全</strong><small>Continue checking current facts and Catalyst outcomes separately.</small></div></div> : <div className="continuity-checklist">{continuitySignals.map((signal) => signal.key === "candidates" ? <Button className="continuity-checklist-action" type="button" key={signal.key} onClick={() => goToSection("research-section-review")}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div><span className="continuity-action-copy">查看队列 <ArrowDown aria-hidden="true" /></span></Button> : <article key={signal.key}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div></article>)}</div>}
      </Card>

      <Disclosure className="research-raw" variant="code" title={<>View This Research Subject&apos;s Durable State</>}><pre>{displayJson(state)}</pre></Disclosure>
      </section>
      <section id="research-panel-instruments" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-instruments" hidden={activeModule !== "instruments"}>
      <Card id="research-section-selection" className="research-selection-card" kicker="标的筛选" title="关联标的" action={<Badge value={`${instrumentInventory.length} INSTRUMENTS`} />}>
        <div className="research-selection-subhead"><strong>提议关联标的</strong></div>
        <div className="research-selection-create">
          <Field label="市场" required><Select value={candidateMarket} required onChange={(event) => { setCandidateMarket(event.target.value); setCandidateInstrumentQuery(""); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestions([]); setCandidateResolveMessage(null); }}>{CANDIDATE_MARKETS.map((market) => <option key={market}>{market}</option>)}</Select></Field>
          <div className="research-field research-instrument-combobox">
            <label htmlFor="candidate-instrument-query"><span><b className="required-mark" aria-hidden="true">*</b>标的代码</span></label>
            <div className={`research-combobox-control${candidateInstrumentId ? " selected" : ""}`}><Search aria-hidden="true" /><Input appearance="embedded" id="candidate-instrument-query" role="combobox" aria-autocomplete="list" aria-expanded={candidateSuggestionsOpen} aria-controls="candidate-instrument-suggestions" required autoComplete="off" value={candidateInstrumentQuery} onFocus={() => { if (candidateSuggestions.length > 0 || candidateResolveMessage) setCandidateSuggestionsOpen(true); }} onBlur={() => window.setTimeout(() => setCandidateSuggestionsOpen(false), 120)} onChange={(event) => { setCandidateInstrumentQuery(event.target.value); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestionsOpen(true); setCandidateProposalError(null); }} placeholder="Search symbol or name, e.g. UCO" />{candidateResolving && <span className="research-combobox-loading">正在查找…</span>}</div>
            {candidateSuggestionsOpen && (candidateSuggestions.length > 0 || candidateResolveMessage) && <div className="research-combobox-options" id="candidate-instrument-suggestions" role="listbox">{candidateSuggestions.map((suggestion) => <SelectableRow type="button" role="option" selected={candidateInstrumentId === suggestion.instrument_id} aria-selected={candidateInstrumentId === suggestion.instrument_id} key={suggestion.instrument_id} onMouseDown={(event) => event.preventDefault()} onClick={() => { setCandidateInstrumentId(suggestion.instrument_id); setCandidateInstrumentQuery(suggestion.instrument_id); setCandidateDisplayName(suggestion.name); setCandidateSuggestionsOpen(false); setCandidateResolveMessage(null); setCandidateProposalError(null); }}><strong>{suggestion.symbol} · {suggestion.name}</strong><small>{suggestion.instrument_id}{suggestion.exchange ? ` · ${suggestion.exchange}` : ""}</small></SelectableRow>)}{candidateSuggestions.length === 0 && candidateResolveMessage && <p role="status">{candidateResolveMessage}</p>}</div>}
          </div>
          <Field label="显示名称" required><Input value={candidateDisplayName} required readOnly placeholder="Filled after Instrument selection" /></Field>
          <Field label="理由"><Input value={candidateThesisHint} onChange={(event) => setCandidateThesisHint(event.target.value)} placeholder="Optional" /></Field>
          <ActionButton onClick={() => { void proposeInstrumentCandidate(); }} busy={busy || candidateResolving} disabled={!candidateInstrumentId || !candidateDisplayName}>提议关联标的</ActionButton>
        </div>
        {candidateProposalError && <div className="inline-error research-selection-feedback" role="alert">{candidateProposalError}</div>}
        {candidateProposalSuccess && <div className="inline-success research-selection-feedback" role="status">{candidateProposalSuccess}</div>}
        <div className="research-selection-subhead"><strong>当前标的</strong></div>
        {instrumentInventory.length === 0 ? <Empty>No Instruments are attached to this Research Subject.</Empty> : <div className="research-selection-list">{primaryInstrumentId && <article className="research-selection-item status-primary"><div><strong>{shortId(primaryInstrumentId)}</strong><small>{primaryInstrumentId}</small></div><ActionGroup className="research-selection-actions" align="end"><Badge value="PRIMARY" /></ActionGroup></article>}{additionalInstrumentCandidates.map((candidate) => <article className="research-selection-item" key={text(candidate.item_id)}><div><strong>{text(candidate.display_name)}</strong><small>{text(candidate.instrument_id, `${text(candidate.market)}:${text(candidate.symbol)}`)}</small>{text(candidate.thesis_hint, "") ? <p>{text(candidate.thesis_hint)}</p> : null}</div><ActionGroup className="research-selection-actions" align="end"><Badge value="INSTRUMENT" /></ActionGroup></article>)}</div>}
      </Card>
      </section>
      <section id="research-panel-evidence" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-evidence" hidden={activeModule !== "evidence"}>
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
        {thesisEditor && thesisStorageFailed && <ErrorNote>Your edits are in this page. The browser could not keep them for refresh.</ErrorNote>}
        {thesisEditor ? <ThesisEditor draft={thesisDraft} thesisId={thesisId} sourceNote={thesisSourceNote} availableTheses={theses} statusExplicit={thesisStatusExplicit} subjectStatus={String(researchSubject.status).toLowerCase()} showRoleNextToStatus={showRoleNextToStatus} busy={busy || proposal.pending} saveDisabled={Boolean(thesisBaseError || thesisSourceError || thesisRoleConflict)} error={thesisSourceError ?? detailError ?? (proposal.pending ? null : proposal.error)} onChange={changeThesisDraft} onStatusExplicitChange={setThesisStatusExplicit} onCancel={() => { if (thesisDirty) setDiscardThesisOpen(true); else closeThesisEditor(); }} onSave={() => { void saveThesis(); }} /> : theses.length === 0 ? <div className="research-no-thesis"><p>No Thesis yet. Use Create Thesis above to write your judgment.</p></div> : <ThesisRelationshipList theses={theses} revisions={revisions} assumptions={assumptions} invalidations={invalidations} onEdit={startThesisEditor} onReadRevision={openConfirmedRevision} busy={busy || proposal.pending} canActivate={String(researchSubject.status).toLowerCase() === "active"} onActivate={target => {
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
