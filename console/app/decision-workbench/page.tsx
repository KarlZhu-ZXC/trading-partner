"use client";

import { displayCode, cycleStatusLabel } from "../lib/display-code";
import { useJournalFilters } from "./use-journal-filters";
import { metricLabel } from "../lib/journal-behavior";
import { accountReturnAvailability } from "../lib/covered-return-window";
import { closedCyclePnl } from "../lib/journal-cycle-pnl";
import { asObject as asDict, textTrimmed as text, numberOrZero as number } from "../lib/coerce";
import { ObservationRefreshStatus, startObservationRefresh } from "../components/observation-refresh-status";
import { Tag } from "../components/ui/controls";
import journalStyles from "./journal.module.css";
import { Button, CardLink, Input, Select, Textarea, Table, SelectableRow, LinkButton, FilterBar, DateRange } from "../components/ui/controls";
import { useAccountLabel } from "../components/account-aliases";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPenLine, RefreshCw } from "lucide-react";
import { ActionGroup, ErrorNote, ActionButton, Badge, Card, ConfirmationDialog, DataBoundary, Disclosure, Empty, FormField, HorizontalTabs, PageActionMenu, Paginator, QuickLink, SortableTableHeader, TextInputDialog, formatDate, formatDecimal, shortId } from "../components/ui";
import { ConsoleShell } from "../components/console-shell";
import { CycleExcursions } from "./cycle-excursions";
import { ActivityTimeline } from "../components/activity-timeline";
import { MultiSelectAutosuggest, type AutosuggestOption } from "../components/multi-select-autosuggest";
import { getJson, listOf, postApi, useApi } from "../lib/api";
import { hasUnverifiedAgendaOutcome } from "../lib/agenda-provider-presentation.mjs";
import { endOfDayIsoOrNull } from "../lib/review-due-date.mjs";
import { useAgentPageContext } from "../lib/agent-page-context";
import { useJournalDraftGuard } from "../lib/draft-guard";
import { CYCLE_ACTIVITY_COUNTS_HELP, cycleActivityCounts } from "../lib/trade-cycle-counts";
import { PinnedObservationStatus, ResearchChangeReview, useResearchChangeReview } from "./research-change-review";
import { ObservationInbox } from "./observation-inbox";
import { RetroReviewList } from "./retro-review-list";
import { RetroActionPeriodSummary } from "./retro-action-period-summary";
import { BehaviorActionHistory } from "./behavior-action-history";
import { BehaviorQuestions } from "./behavior-questions";
import { emptyMethod } from "../lib/behavior-question-scope";
import { FollowUpDecisionSource } from "./review-decision-source";
import { ExecutionReview } from "./execution-review";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { activityKey, executionActivities, type ExecutionDecision } from "../lib/execution-review";
import { ProcessReadingSession } from "../components/process-reading-session";
import { closeJournalObservation, JournalReceiptRecovery } from "./journal-receipt-recovery";
import { PriorReviewActions } from "../components/prior-review-actions";
import { PlaybookPicker } from "../components/playbook-picker";
import type { PlaybookVersion } from "../lib/playbook";
import { journalReceiptMarker, journalReceiptRequest, pendingReceipt, rememberJournalMarker, releaseJournalRequest, verifyJournalReceipt, type PendingReceipt } from "../lib/journal-receipt";
import type { ProcessAnchor } from "../lib/investment-process";
import type { ReadingItem, ReadingScope } from "../lib/process-reading-range";
import { NoteDecisionConclusion } from "./note-decision-conclusion";
import { OriginalNoteDisclosure } from "../components/original-note-reader";
import { PriorDecisionPicker, type PriorDecisionReference } from "./prior-decision-picker";
import { ScenarioDigest } from "./scenario-digest";
import { CycleAdjustmentEditor } from "./cycle-adjustment-editor";
import { type ReviewInput, type Dict, type DecisionAction, type DecisionScenario, type JournalTab, type WeeklyReviewPreview, type PeriodFilter, type ActivityClassification, type CycleStatusFilter, type CycleSortMode, type InstrumentTableSort, type JournalWorkbenchResponse, type SubjectAggregate, type ObservationInboxResponse, type InstrumentTradeRow, type InstrumentTableSortKey, type NextStep } from "./journal-types";
import { selectedPeriodWindow, activityDateParameter, upper, openReviewCountFor, JOURNAL_TABS, cyclePageSizeForViewport, currentTradePlan, selectedInstrumentScope, contextInstrumentScope, cycleReviewTime, INSTRUMENT_TABLE_PAGE_SIZE, TIMELINE_PAGE_SIZE, journalReviewTitle, CYCLE_STATUS_OPTIONS, CLASSIFICATION_OPTIONS } from "./journal-filters";
import { selectCycles } from "./cycle-selection";
import { stateOf, unwrap, monitorItems, latestBy, agendaItems, scorecardRuns, retroRuns, futureDateInput, journalReadState } from "./journal-sources";
import { formatMoney } from "../lib/financial-format";
import { cyclePnlPresentation } from "../lib/journal-cycle-pnl";
import { CyclePnlTotals, cycleStatusTone, cycleQualityTone } from "./cycle-results";
import { DECISION_SCENARIOS, buildDecisionRationale, decisionDialogTitle, decisionDialogDescription, decisionDialogConfirmLabel, DECISION_ACTIONS, decisionDialogNote } from "./decision-review";
import { CurrentViewCard, StepList, BehaviorPanel } from "./review-cards";

export default function DecisionWorkbenchPage() {
  return <Suspense fallback={<ConsoleShell active="decision-workbench">
    <DataBoundary loading error={null}>{null}</DataBoundary>
  </ConsoleShell>}>
    <JournalRoute />
  </Suspense>;
}

function JournalRoute() {
  const revision = useSearchParams().get("note_revision_id");
  return <DecisionWorkbench key={revision ?? ""} />;
}

function clearDecisionCaptureLink() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("capture") !== "decision") return;
  for (const key of ["capture", "supersedes_decision_id", "reminder_observed_at"]) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

function DecisionWorkbench() {
  const accountLabel = useAccountLabel();
  const [requestedSubjectId, setRequestedSubjectId] = useState("");
  const [reviewBusy, setReviewBusy] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewInput, setReviewInput] = useState<ReviewInput | null>(null);
  const [reviewInputValue, setReviewInputValue] = useState("");
  const [reviewInputError, setReviewInputError] = useState<string | null>(null);
  const [reviewAcknowledgement, setReviewAcknowledgement] = useState<Dict | null>(null);
  const [decisionOpen, setDecisionOpen] = useState(false);
  const decisionOrigin = useRef<HTMLElement | null>(null);
  const [discardDecision, setDiscardDecision] = useState(false);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const [conclusionId, setConclusionId] = useState<string | null>(null);
  const decisionRequest = useRef<Dict | null>(null);
  const decisionLock = useRef(false);
  const [decisionPending, setDecisionPending] = useState(false);
  const [decisionAction, setDecisionAction] = useState<DecisionAction>("no_action");
  const [decisionScenario, setDecisionScenario] = useState<DecisionScenario>("SIDEWAYS");
  const [decisionReason, setDecisionReason] = useState("");
  const [decisionMethod, setDecisionMethod] = useState<{ version: PlaybookVersion; subjectId: string; review: string } | null>(null);
  const [decisionSourceNote, setDecisionSourceNote] = useState<string | null>(null);
  const [decisionSourceRevisionId, setDecisionSourceRevisionId] = useState<string | null>(null);
  const [decisionSourceReview, setDecisionSourceReview] = useState<{ reviewId: string; version: number } | null>(null);
  const [manualSourceSubjectId, setManualSourceSubjectId] = useState<string | null>(null);
  const [manualPlan, setManualPlan] = useState<{ id: string; version: number } | null>(null);
  const manualSourceReview = manualSourceSubjectId !== null;
  const [decisionReviewPackage, setDecisionReviewPackage] = useState<Dict | null>(null);
  const [observationDefer, setObservationDefer] = useState<{ reviewId: string; version: number; title: string; dueDate: string } | null>(null);
  const [observationDeferBusy, setObservationDeferBusy] = useState(false);
  const [decisionDraftScenarios, setDecisionDraftScenarios] = useState<Dict[]>([]);
  const [decisionReviewDate, setDecisionReviewDate] = useState("");
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [recoveryMarker, setRecoveryMarker] = useState<PendingReceipt | null>(null);
  const [decisionReceipt, setDecisionReceipt] = useState<{
    message: string;
    decision: { id: string; subjectId: string } | null;
    execution: ExecutionDecision | null;
  } | null>(null);
  const [executionDecision, setExecutionDecision] = useState<ExecutionDecision | null>(null);
  const decisionMessage = decisionReceipt?.message;
  const [captureSubjectId, setCaptureSubjectId] = useState<string | null>(null);
  const [captureContextError, setCaptureContextError] = useState<string | null>(null);
  const [priorDecision, setPriorDecision] = useState<PriorDecisionReference | null>(null);
  const decisionDirty = Boolean(decisionReason.trim() || decisionReviewDate || manualPlan || decisionMethod
    || (manualSourceReview && priorDecision) || decisionAction !== "no_action" || decisionScenario !== "SIDEWAYS");
  useJournalDraftGuard(decisionOpen && (decisionDirty || decisionPending), decisionPending);
  const [journalTab, setJournalTab] = useState<JournalTab>("overview");
  const [navigationReady, setNavigationReady] = useState(false);
  const [cyclePage,setCyclePage] = useState({offset:0, id:""});
  const {offset:cycleOffset,id:selectedCycleId} = cyclePage;
  function setCycleOffset(offset:number) { setCyclePage(prev=>({...prev,offset})); }
  function setSelectedCycleId(id:string) { setCyclePage(prev=>({...prev,id})); }
  const [cyclePageSize, setCyclePageSize] = useState<4 | 6 | 8 | 10>(6);
  const [behaviorReviewBusy, setBehaviorReviewBusy] = useState(false);
  const [behaviorReviewError, setBehaviorReviewError] = useState<string | null>(null);
  const [weeklyReviewPreview, setWeeklyReviewPreview] = useState<WeeklyReviewPreview | null>(null);
  const [noteSyncBusy, setNoteSyncBusy] = useState(false);
  const [noteSyncError, setNoteSyncError] = useState<string | null>(null);
  const [noteSyncMessage, setNoteSyncMessage] = useState<string | null>(null);
  const [noteAnalysisBusyId, setNoteAnalysisBusyId] = useState<string | null>(null);
  const [noteReviewBusyId, setNoteReviewBusyId] = useState<string | null>(null);
  const [notesQuery, setNotesQuery] = useState("");
  const [returnAnchor, setReturnAnchor] = useState<ProcessAnchor | null>(null);
  const restoringSubject = useRef<string | null>(null);
  const {
    periodFilter, setPeriodFilter,
    customPeriodStart, setCustomPeriodStart,
    customPeriodEnd, setCustomPeriodEnd,
    restoredFilters, accountFilters, setAccountFilters,
    instrumentFilters, setInstrumentFilters,
    subjectFilters, setSubjectFilters,
    classificationFilters, setClassificationFilters,
    qualityFilter, setQualityFilter,
    cycleStatusFilters, setCycleStatusFilters,
    cycleScope, activeExtra, moreFilters, setMoreFilters, showExtra,
  } = useJournalFilters(journalTab);
  const [cycleSortMode, setCycleSortMode] = useState<CycleSortMode>("LATEST_DESC");
  const [methodFilter, setMethodFilter] = useState(emptyMethod);
  const [pendingNoteDecision, setPendingNoteDecision] = useState<Dict | null>(null);
  const [reviewOffset, setReviewOffset] = useState(0);
  const [timelineOffset, setTimelineOffset] = useState(0);
  const [instrumentTableFilters, setInstrumentTableFilters] = useState<string[]>([]);
  const [instrumentTableSort, setInstrumentTableSort] = useState<InstrumentTableSort>({ key: "lastTradeAt", direction: "desc" });
  const [instrumentTableOffset, setInstrumentTableOffset] = useState(0);
  const selectedPeriod = selectedPeriodWindow(
    periodFilter,
    customPeriodStart,
    customPeriodEnd,
  );
  const selectedPeriodStart = selectedPeriod.start;
  const selectedPeriodEnd = selectedPeriod.end;
  const periodWindowValid = selectedPeriod.valid;
  const activeWindowValid = periodWindowValid || journalTab === "notes" || journalTab === "reviews";
  const usesActivityFilters = journalTab !== "notes" && journalTab !== "reviews";
  const workbenchScope = journalTab;
  const workbenchQuery = [
    `scope=${workbenchScope}`,
    ["overview", "cycles", "behavior", "reviews"].includes(workbenchScope) ? "cycle_view=effective" : "",
    requestedSubjectId ? `subject_id=${encodeURIComponent(requestedSubjectId)}` : "",
    ...subjectFilters.map((value) => `subject_ids=${encodeURIComponent(value)}`),
    ...classificationFilters.map((value) => `classifications=${encodeURIComponent(value)}`),
    ...(usesActivityFilters ? accountFilters : []).map((value) => `account_refs=${encodeURIComponent(value)}`),
    ...instrumentFilters.map((value) => `instrument_ids=${encodeURIComponent(value)}`),
    activityDateParameter("behavior_start", selectedPeriodStart, periodWindowValid, usesActivityFilters),
    activityDateParameter("behavior_end", selectedPeriodEnd, periodWindowValid, usesActivityFilters),
  ].filter(Boolean).join("&");
  const workbenchRoute = `/api/decision-workbench${workbenchQuery ? `?${workbenchQuery}` : ""}`;
  const workbenchApi = useApi<JournalWorkbenchResponse>(workbenchRoute, { enabled: navigationReady && activeWindowValid });
  const currentWorkbench = workbenchApi.dataRoute === workbenchRoute;
  const workbenchReadReady = currentWorkbench && !workbenchApi.loading && !workbenchApi.error
    && (!workbenchApi.data?.scope || workbenchApi.data.scope === workbenchScope);
  const subjects = listOf<SubjectAggregate>(workbenchApi.data, "subjects");
  const activeSubjects = useMemo(
    () => subjects.filter((item) => upper(item.subject?.status) !== "ARCHIVED"),
    [subjects],
  );
  const defaultSubjectId = text(workbenchApi.data?.selected_subject_id, "");
  const subjectId = requestedSubjectId || defaultSubjectId;
  const researchReview = useResearchChangeReview(subjectId);
  const { pinnedRevisionId, pinnedObservationApi } = researchReview;
  const observationApi = useApi<ObservationInboxResponse>("/api/observations?limit=100", {
    enabled: navigationReady && !pinnedRevisionId && journalTab === "notes",
  });
  const observationSummaryApi = useApi<ObservationInboxResponse>("/api/observations?limit=100&view=summary", {
    enabled: navigationReady && !pinnedRevisionId && journalTab === "overview",
  });
  const currentViewApi = useApi<Dict>(
    `/api/current-view?subject_id=${encodeURIComponent(subjectId)}`,
    { enabled: navigationReady && journalTab === "overview" && Boolean(subjectId) },
  );
  useAgentPageContext({
    surface: "decision-workbench",
    selected_subject_id: subjectId || null,
    workbench_subject_id: subjectId || null,
  });
  const partialFailures = listOf<string>(workbenchApi.data, "partial_failures");
  const researchUnavailable = partialFailures.includes("research_state");
  const monitorsUnavailable = partialFailures.includes("monitors");
  const agendaUnavailable = partialFailures.includes("agenda");
  const timelineUnavailable = partialFailures.includes("timeline");
  const accountsUnavailable = partialFailures.includes("accounts");
  const transactionsUnavailable = partialFailures.includes("transactions");
  const tradeCyclesUnavailable = partialFailures.includes("trade_cycles");
  const retroUnavailable = partialFailures.includes("retro");
  const scorecardsUnavailable = partialFailures.includes("scorecards");
  const reviewItemsUnavailable = partialFailures.includes("review_items");
  const allReviewItems = listOf<Dict>(workbenchApi.data, "review_items");
  const reviewItems = allReviewItems.filter((item) =>
    subjectFilters.length === 0 || subjectFilters.includes(text(item.subject_id, ""))
  );
  const reviewItemMetrics = asDict(workbenchApi.data?.review_item_metrics);
  const openReviewCount = reviewItemsUnavailable || partialFailures.includes("review_item_metrics")
    ? null : openReviewCountFor(subjectFilters, reviewItems, reviewItemMetrics);
  const hasOpenReviews = openReviewCount !== null && openReviewCount > 0;
  const behaviorReviewRuns = listOf<Dict>(workbenchApi.data, "behavior_review_runs");
  const observationData = observationApi.data?.data;
  const notesForTab = journalTab === "overview" ? observationSummaryApi.data?.data : observationData;
  const externalNotes = researchReview.latestItems(listOf<Dict>(notesForTab, "external_notes"));
  const observationSources = listOf<Dict>(observationData, "observation_sources");
  const observationReviewWorkflowEnabled = researchReview.reviewWorkflowEnabled(observationData?.review_workflow_enabled !== false);
  const currentView = asDict(currentViewApi.data?.data);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const requested = query.get("subject_id");
    if (requested) {
      setRequestedSubjectId(requested);
      setSubjectFilters([requested]);
    }
    setConclusionId(query.get("conclusion_id"));
    if (query.get("capture") !== "decision") return;
    try {
      if (pendingReceipt("decision")) {
        clearDecisionCaptureLink();
        return;
      }
    } catch { /* Journal Save Recovery reports unreadable markers. */ }
    setCaptureSubjectId(requested ?? "");
    const supersedes = query.get("supersedes_decision_id");
    if (requested && supersedes?.startsWith("decision_")) {
      setPriorDecision({ id: supersedes, subjectId: requested, firstSeenAt: query.get("reminder_observed_at") ?? undefined, fromReminder: true });
    }
  }, []);

  useEffect(() => {
    const update = () => {
      const value = window.location.hash.replace(/^#/, "") as JournalTab;
      if (JOURNAL_TABS.some((item) => item.id === value)) setJournalTab(value);
    };
    update();
    setNavigationReady(true);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  useEffect(() => {
    function updateCyclePageSize() {
      setCyclePageSize(cyclePageSizeForViewport(window.innerWidth, window.innerHeight));
    }
    updateCyclePageSize();
    window.addEventListener("resize", updateCyclePageSize);
    return () => window.removeEventListener("resize", updateCyclePageSize);
  }, []);

  function selectJournalTab(value: JournalTab) {
    setJournalTab(value);
    window.history.replaceState(window.history.state, "", `#${value}`);
  }

  function updateSubjectFilters(values: string[]) {
    setSubjectFilters(values);
    setRequestedSubjectId(values.length === 1 ? values[0] : "");
  }

  function openExecutionSubject(id: string) {
    updateSubjectFilters([id]);
    setInstrumentFilters([]);
  }

  function reviewRelatedFills(decision: ExecutionDecision) {
    setExecutionDecision(decision);
    openExecutionSubject(decision.subjectId);
  }

  function selectSubjectContext(value: string) {
    // Switching Decision context must not silently narrow the cross-note and
    // Review filters.  Explicit filter state remains visible and user-owned.
    setRequestedSubjectId(value);
  }

  function openReviewFollowUp(source: PriorDecisionReference) {
    if (decisionOpen || decisionLock.current) return;
    setPriorDecision(source);
    setRequestedSubjectId(source.subjectId);
    setCaptureSubjectId(source.subjectId);
  }

  const resumeFilters = useRef(restoredFilters);
  useEffect(() => {
    if (resumeFilters.current) { resumeFilters.current = false; return; }
    if (restoringSubject.current === subjectId) { restoringSubject.current = null; return; }
    setInstrumentFilters([]);
    setCyclePage({id:"",offset:0});
  }, [subjectId]);

  useEffect(() => {
    setCyclePage({id:"",offset:0});
  }, [accountFilters, classificationFilters, cycleSortMode, cycleStatusFilters, instrumentFilters, periodFilter, customPeriodStart, customPeriodEnd, qualityFilter, cyclePageSize]);

  const selected = activeSubjects.find((item) => text(item.subject?.subject_id, "") === subjectId);
  const subject = selected?.subject ?? {};
  const state = stateOf(selected);
  const theses = listOf<Dict>(state, "theses");
  const revisions = listOf<Dict>(state, "latest_revisions");
  const liveTheses = theses.filter((item) =>
    ["ACTIVE", "STRENGTHENED", "WEAKENED"].includes(upper(item.status))
  );
  const primaryThesis = liveTheses.find((item) => upper(item.role) === "PRIMARY")
    ?? liveTheses[0]
    ?? null;
  const primaryRevision = revisions.find(
    (item) => text(item.thesis_id, "") === text(primaryThesis?.thesis_id, ""),
  ) ?? null;
  const pendingCandidates = listOf<Dict>(state, "pending_candidates");
  const openQuestions = listOf<Dict>(state, "open_questions");
  const plan = currentTradePlan(state);
  const planId = text(plan?.plan_id, "");
  const planVersion = number(plan?.version);
  const planLinkReady = Boolean(planId && planVersion >= 1);
  const instrumentId = text(plan?.instrument_id, text(subject.primary_instrument_id, ""));
  const decisionInstrumentId = manualSourceReview ? text(subject.primary_instrument_id, "") : instrumentId;
  const explicitDecisionPlan = manualSourceReview || priorDecision?.fromReminder === true;
  const manualPlanAvailable = planLinkReady && text(plan?.instrument_id, "") === decisionInstrumentId;
  const manualPlanChanged = Boolean(manualPlan && (!manualPlanAvailable
    || manualPlan.id !== planId || manualPlan.version !== planVersion));
  const linkedDecisionPlan = explicitDecisionPlan
    ? (manualPlanChanged && !decisionPending ? null : manualPlan)
    : (planLinkReady ? { id: planId, version: planVersion } : null);
  const accountRows = listOf<Dict>(unwrap(asDict(workbenchApi.data?.accounts)), "accounts");
  const allPositions = accountRows.flatMap((account) =>
    listOf<Dict>(account, "positions")
      .map((position): Dict => ({ ...position, account_ref: account.account_ref, provider: account.provider })),
  );
  const transactionData = unwrap(asDict(workbenchApi.data?.transactions));
  const allTransactions = [
    ...listOf<Dict>(transactionData, "transactions"),
    ...listOf<Dict>(transactionData, "cycle_activities"),
  ];
  const filteredSubjects = activeSubjects.filter(item => subjectFilters.includes(text(item.subject?.subject_id, "")));
  const subjectScopeKnown = subjectFilters.every(id => filteredSubjects.some(item => item.subject?.subject_id === id));
  const subjectInstrumentFilters = filteredSubjects
    .map((item) => text(item.subject?.primary_instrument_id, ""))
    .filter(Boolean);
  const activeInstrumentFilters = selectedInstrumentScope(
    instrumentFilters,
    subjectInstrumentFilters,
  );
  const contextInstrumentFilters = contextInstrumentScope(
    activeInstrumentFilters,
    instrumentId,
  );
  const filteredExternalNotes = (subjectScopeKnown ? externalNotes : []).filter((item) => {
    const identity = asDict(item.identity);
    const revision = asDict(item.revision);
    const matchesInstrument = activeInstrumentFilters.length === 0 || activeInstrumentFilters.includes(text(identity.primary_instrument_id, ""));
    const query = journalTab === "notes" ? notesQuery.trim().toLocaleLowerCase() : "";
    return matchesInstrument && (!query || [identity.title, revision.summary].some((value) => text(value, "").toLocaleLowerCase().includes(query)));
  });
  const activePeriodStart = selectedPeriodStart ? Date.parse(selectedPeriodStart) : null;
  const activePeriodEnd = selectedPeriodEnd ? Date.parse(selectedPeriodEnd) : null;
  const relatedPositions = allPositions
    .filter((position) => contextInstrumentFilters.length === 0 || contextInstrumentFilters.includes(text(position.instrument_id, "")))
    .filter((position) => accountFilters.length === 0 || accountFilters.includes(text(position.account_ref, "")));
  const filteredTransactions = allTransactions
    .filter((item) => activeInstrumentFilters.length === 0 || activeInstrumentFilters.includes(text(item.instrument_id, "")))
    .filter((item) => accountFilters.length === 0 || accountFilters.includes(text(item.account_ref, "")))
    .filter((item) => activePeriodStart === null || (Date.parse(text(item.occurred_at, "")) || 0) >= activePeriodStart)
    .filter((item) => activePeriodEnd === null || (Date.parse(text(item.occurred_at, "")) || 0) <= activePeriodEnd)
    .sort((left, right) =>
      (Date.parse(text(right.occurred_at, "")) || 0)
      - (Date.parse(text(left.occurred_at, "")) || 0),
    );
  const relatedTransactions = allTransactions
    .filter((item) => contextInstrumentFilters.length === 0 || contextInstrumentFilters.includes(text(item.instrument_id, "")))
    .filter((item) => accountFilters.length === 0 || accountFilters.includes(text(item.account_ref, "")))
    .filter((item) => activePeriodStart === null || (Date.parse(text(item.occurred_at, "")) || 0) >= activePeriodStart)
    .filter((item) => activePeriodEnd === null || (Date.parse(text(item.occurred_at, "")) || 0) <= activePeriodEnd)
    .sort((left, right) =>
      (Date.parse(text(right.occurred_at, "")) || 0)
      - (Date.parse(text(left.occurred_at, "")) || 0),
    );
  const relatedOrderIntents = listOf<Dict>(workbenchApi.data, "order_intents")
    .filter((item) => activeInstrumentFilters.length === 0 || activeInstrumentFilters.includes(text(item.instrument_id, "")))
    .filter((item) => subjectFilters.length === 0 || !item.case_id || subjectFilters.includes(text(item.case_id, "")));
  const transactionWindowLimited = transactionData.history_complete !== true && allTransactions.length >= 500;
  const commonScope = { subject_id: subjectId, subjects: subjectFilters, instruments: instrumentFilters, sort: "newest" as const };
  const readingScope: ReadingScope = journalTab === "notes"
    ? { ...commonScope, mode: "notes", search: notesQuery }
    : { ...commonScope, mode: "execution", accounts: accountFilters, classifications: classificationFilters, period: periodFilter, start: customPeriodStart, end: customPeriodEnd };
  const readingItems: ReadingItem[] = journalTab === "notes" ? filteredExternalNotes.map(row => {
    const revision = asDict(row.revision);
    return { anchor: { kind: "note", note_revision_id: text(revision.note_revision_id, "") }, at: revision.observed_at };
  }) : journalTab === "execution" ? executionActivities(relatedTransactions).map(row => ({
    anchor: { kind: "activity", provider: text(row.provider), account_ref: text(row.account_ref), provider_transaction_id: text(row.provider_transaction_id) }, at: row.occurred_at,
  })) : [];
  function restoreReadingScope(scope: ReadingScope) {
    if (scope.subject_id !== subjectId) restoringSubject.current = scope.subject_id;
    setRequestedSubjectId(scope.subject_id); setSubjectFilters(scope.subjects); setInstrumentFilters(scope.instruments);
    if (scope.mode === "notes") setNotesQuery(scope.search);
    else {
      setAccountFilters(scope.accounts); setClassificationFilters(scope.classifications as ActivityClassification[]);
      setPeriodFilter(scope.period); setCustomPeriodStart(scope.start); setCustomPeriodEnd(scope.end);
    }
  }
  const latestTransaction = relatedTransactions[0] ?? null;
  const heldQuantity = relatedPositions.reduce(
    (total, position) => total + number(position.quantity),
    0,
  );
  const decisionPositions = manualSourceReview
    ? allPositions.filter(position => position.instrument_id === decisionInstrumentId
      && (!accountFilters.length || accountFilters.includes(text(position.account_ref, ""))))
    : relatedPositions;
  const decisionQuantity = manualSourceReview
    ? decisionPositions.reduce((total, position) => total + number(position.quantity), 0)
    : heldQuantity;
  const timelineItems = listOf<Dict>(
    unwrap(asDict(workbenchApi.data?.timeline)),
    "items",
  );
  const decisionItems = timelineItems.filter((item) => upper(item.entity_type) === "DECISION");
  const latestDecision = decisionItems[0] ?? null;
  const behaviorData = unwrap(asDict(workbenchApi.data?.behavior));
  const performanceSeries = listOf<Dict>(
    unwrap(asDict(workbenchApi.data?.performance_series)),
    "series",
  );
  const activityAnnotations = listOf<Dict>(workbenchApi.data, "activity_annotations");
  const annotationByTransaction = new Map(activityAnnotations.map((item) => [
    activityKey(item),
    item,
  ]));
  const tradeCycleData = unwrap(asDict(workbenchApi.data?.trade_cycles));
  const {
    allTradeCycles, transactionByActivity, cycleLatestActivityTime, overallCycleQuality,
    incompleteCycleCount, unresolvedCycleCount, cycleStatusCounts, cycleIncompleteCount,
    tradeCycles, subjectTradeCycles, tradeCycleOverrides, latestTradeCycle, latestCyclePnl,
    tradeCycleProjectionIncomplete, visibleTradeCycles, selectedCycle, selectedCyclePnl,
    selectedCycleTransactions, closedHoldingCycles,
  } = selectCycles({
    tradeCycleData, allTransactions, activeInstrumentFilters, contextInstrumentFilters,
    accountFilters, classificationFilters, activePeriodStart, activePeriodEnd,
    cycleStatusFilters, qualityFilter, cycleSortMode, cycleOffset, cyclePageSize, selectedCycleId,
  });
  const historyFilterOptions = asDict(workbenchApi.data?.history_filter_options);
  const accountOptions = Array.from(new Set([
    ...listOf<string>(historyFilterOptions, "account_refs"),
    ...accountRows.map((account) => text(account.account_ref, "")),
    ...allTradeCycles.map((cycle) => text(cycle.account_ref, "")),
    ...allTransactions.map((transaction) => text(transaction.account_ref, "")),
  ].filter(Boolean))).sort();
  const instrumentOptions = Array.from(new Set([
    ...listOf<string>(historyFilterOptions, "instrument_ids"),
    ...allTradeCycles.map((cycle) => text(cycle.instrument_id, "")),
    ...allTransactions.map((transaction) => text(transaction.instrument_id, "")),
  ].filter(Boolean))).sort();
  const accountAutosuggestOptions: AutosuggestOption[] = accountOptions.map((value) => {
    const account = accountRows.find((item) => text(item.account_ref, "") === value);
    return {
      value,
      label: accountLabel({ ...account, account_ref: value }),
      description: `${listOf<Dict>(account, "positions").length} 稳定持仓${listOf<Dict>(account, "positions").length === 1 ? "" : "s"}`,
    };
  });
  const instrumentAutosuggestOptions: AutosuggestOption[] = instrumentOptions.map((value) => ({
    value,
    label: shortId(value),
    description: value,
  }));
  const subjectAutosuggestOptions: AutosuggestOption[] = activeSubjects.map((item) => ({
    value: text(item.subject?.subject_id, ""),
    label: text(item.subject?.title, "无标题的研究标的"),
    description: `${displayCode(item.subject?.subject_type, "研究标的")} · ${shortId(item.subject?.primary_instrument_id)}`,
  })).filter((option) => option.value);
  // A deep link or a saved list owns its scope even when the catalogue is partial.
  for (const value of subjectFilters) {
    if (!subjectAutosuggestOptions.some(option => option.value === value)) {
      subjectAutosuggestOptions.push({ value, label: value, description: value });
    }
  }
  const holdingDurations = closedHoldingCycles.map(cycle => ({
    cycle, seconds: typeof cycle.holding_duration_seconds === "number" && Number.isFinite(cycle.holding_duration_seconds)
      && cycle.holding_duration_seconds >= 0 ? cycle.holding_duration_seconds : null,
  }));
  const holdingBuckets = [
    { label: "同日", minimum: 0, maximum: 1 },
    { label: "1–5天", minimum: 1, maximum: 5 },
    { label: "5–20天", minimum: 5, maximum: 20 },
    { label: "20+天", minimum: 20, maximum: Number.POSITIVE_INFINITY },
  ].map(bucket => ({ label: bucket.label, pnl: closedCyclePnl(holdingDurations
    .filter(({ seconds }) => seconds !== null && seconds >= bucket.minimum * 86_400 && seconds < bucket.maximum * 86_400)
    .map(({ cycle }) => cycle)) }));
  const unknownDuration = holdingDurations.filter(row => row.seconds === null).map(row => row.cycle);
  if (unknownDuration.length) holdingBuckets.push({ label: "持续时间未知", pnl: closedCyclePnl(unknownDuration) });
  const cycleStatsByInstrument = tradeCycles.reduce((groups, cycle) => {
    if (upper(cycle.status) !== "CLOSED") return groups;
    const instrument = text(cycle.instrument_id, "");
    if (!instrument) return groups;
    const group = groups.get(instrument) ?? [];
    group.push(cycle);
    groups.set(instrument, group);
    return groups;
  }, new Map<string, Dict[]>());
  const tradedInstrumentRows: InstrumentTradeRow[] = Array.from(filteredTransactions
    .filter((transaction) => upper(transaction.kind) === "TRADE" && text(transaction.instrument_id, ""))
    .reduce((groups, transaction) => {
      const instrument = text(transaction.instrument_id, "");
      const occurredAt = text(transaction.occurred_at, "");
      const current = groups.get(instrument) ?? {
        instrument,
        fills: 0,
        bought: 0,
        sold: 0,
        accountRefs: new Set<string>(),
        firstTradeAt: occurredAt,
        lastTradeAt: occurredAt,
      };
      current.fills += 1;
      if (upper(transaction.side) === "BUY") current.bought += number(transaction.quantity);
      if (upper(transaction.side) === "SELL") current.sold += number(transaction.quantity);
      const accountRef = text(transaction.account_ref, "");
      if (accountRef) current.accountRefs.add(accountRef);
      if ((Date.parse(occurredAt) || 0) < (Date.parse(current.firstTradeAt) || 0)) current.firstTradeAt = occurredAt;
      if ((Date.parse(occurredAt) || 0) > (Date.parse(current.lastTradeAt) || 0)) current.lastTradeAt = occurredAt;
      groups.set(instrument, current);
      return groups;
    }, new Map<string, {
      instrument: string;
      fills: number;
      bought: number;
      sold: number;
      accountRefs: Set<string>;
      firstTradeAt: string;
      lastTradeAt: string;
    }>()).values())
    .map((row) => {
      const pnl = closedCyclePnl(cycleStatsByInstrument.get(row.instrument) ?? []);
      return {
        instrument: row.instrument,
        fills: row.fills,
        bought: row.bought,
        sold: row.sold,
        accounts: row.accountRefs.size,
        closedCycles: pnl.closed,
        pnl,
        firstTradeAt: row.firstTradeAt,
        lastTradeAt: row.lastTradeAt,
      };
    });
  const instrumentTableOptions: AutosuggestOption[] = tradedInstrumentRows
    .map((row) => ({
      value: row.instrument,
      label: shortId(row.instrument),
      description: `${row.instrument} · ${row.fills} 笔成交`,
    }))
    .sort((left, right) => left.label.localeCompare(right.label, "en", { numeric: true }));
  const filteredInstrumentRows = tradedInstrumentRows
    .filter((row) => instrumentTableFilters.length === 0 || instrumentTableFilters.includes(row.instrument))
    .sort((left, right) => {
      const key = instrumentTableSort.key;
      const comparison = key === "instrument"
        ? left.instrument.localeCompare(right.instrument, "en", { numeric: true, sensitivity: "base" })
        : key === "lastTradeAt"
          ? (Date.parse(left.lastTradeAt) || 0) - (Date.parse(right.lastTradeAt) || 0)
          : left[key] - right[key];
      return (instrumentTableSort.direction === "asc" ? comparison : -comparison)
        || left.instrument.localeCompare(right.instrument, "en", { numeric: true });
    });
  const visibleInstrumentRows = filteredInstrumentRows.slice(
    instrumentTableOffset,
    instrumentTableOffset + INSTRUMENT_TABLE_PAGE_SIZE,
  );
  const visibleInstrumentFillCount = filteredInstrumentRows.reduce(
    (total, row) => total + row.fills,
    0,
  );
  const journalTimelineRows = [
    ...timelineItems.map((item) => {
      const id = text(item.entity_id);
      const kind = upper(item.entity_type);
      const owner = text(item.case_id ?? item.subject_id, "");
      return {
        key: id,
        kind,
        title: text(item.title),
        detail: text(item.summary),
        occurredAt: text(item.occurred_at, ""),
        anchor: kind === "DECISION" && id.startsWith("decision_") && owner && owner === subjectId
          ? { kind: "decision", subject_id: owner, decision_id: id } satisfies ProcessAnchor : null,
      };
    }),
    ...filteredTransactions.map((item) => {
      const key = activityKey(item);
      const kind = upper(item.kind);
      const annotation = key ? annotationByTransaction.get(key) : undefined;
      const annotationDetail = partialFailures.includes("activity_annotations") || workbenchApi.data?.activity_annotations_complete === false
        ? "活动链接不可用"
        : `${displayCode(annotation?.status, "未关联")} · ${displayCode(annotation?.classification, "未分类")} · ${annotation?.order_intent_id ? "对应订单关联" : "无订单链接"}`;
      return {
        key: JSON.stringify([item.provider, item.account_ref, item.provider_transaction_id]),
        kind,
        title: `${displayCode(item.side ?? item.kind)} · ${shortId(item.instrument_id)}`,
        detail: `${displayCode(item.provider)} · ${text(item.account_ref)} · ${text(item.quantity, "—")} @ ${text(item.price, "—")} ${text(item.currency, "")} · ${annotationDetail}`,
        occurredAt: text(item.occurred_at, ""),
        anchor: kind === "TRADE" && key ? {
          kind: "activity", provider: text(item.provider), account_ref: text(item.account_ref),
          provider_transaction_id: text(item.provider_transaction_id),
        } satisfies ProcessAnchor : null,
      };
    }),
    ...relatedOrderIntents.map((item) => ({
      key: text(item.order_intent_id),
      kind: `ORDER ${upper(item.status)}`,
      title: `${displayCode(item.instruction)} · ${shortId(item.instrument_id)}`,
      detail: `${text(item.quantity)} · ${displayCode(item.order_type)}${item.limit_price == null ? "" : ` @ ${text(item.limit_price)}`} · ${item.broker_order_id ? "券商已接受" : "无券商订单号"} · ${item.decision_id || item.trade_plan_id ? "研究标的精确链接" : "意图未关联"}`,
      occurredAt: text(item.submitted_at, text(item.updated_at, text(item.created_at, ""))),
      anchor: null,
    })),
  ].sort(
    (left, right) =>
      (Date.parse(right.occurredAt) || 0) - (Date.parse(left.occurredAt) || 0),
  );
  const visibleTimelineRows = journalTimelineRows.slice(
    timelineOffset,
    timelineOffset + TIMELINE_PAGE_SIZE,
  );

  useEffect(() => {
    setTimelineOffset(0);
  }, [accountFilters, instrumentFilters, periodFilter, customPeriodStart, customPeriodEnd, subjectFilters]);

  useEffect(() => {
    if (timelineOffset >= journalTimelineRows.length && timelineOffset !== 0) {
      setTimelineOffset(0);
    }
  }, [journalTimelineRows.length, timelineOffset]);

  useEffect(() => {
    if (cycleOffset >= tradeCycles.length && cycleOffset !== 0) setCycleOffset(0);
  }, [cycleOffset, tradeCycles.length]);

  useEffect(() => {
    setInstrumentTableOffset(0);
  }, [instrumentTableFilters, instrumentTableSort.key, instrumentTableSort.direction]);

  useEffect(() => {
    if (instrumentTableOffset >= filteredInstrumentRows.length && instrumentTableOffset !== 0) {
      setInstrumentTableOffset(0);
    }
  }, [filteredInstrumentRows.length, instrumentTableOffset]);

  function changeInstrumentTableSort(key: InstrumentTableSortKey) {
    setInstrumentTableSort((current) => ({
      key,
      direction: current.key === key && current.direction === "desc" ? "asc" : "desc",
    }));
  }

  const subjectListUnavailable = partialFailures.includes("research_subjects");
  useEffect(() => {
    if (captureSubjectId === null) return;
    if (requestedSubjectId !== captureSubjectId) {
      setCaptureSubjectId(null);
      return;
    }
    if (!workbenchReadReady) return;
    if (!captureSubjectId || !selected) {
      if (subjectListUnavailable) return;
      setCaptureSubjectId(null);
      setCaptureContextError(captureSubjectId
        ? "所请求的研究标的不可用或已归档。在记录决策前，请打开研究模块并选择可用的标的。"
        : "记录决策前需先选择一个研究标的。");
      return;
    }
    setCaptureContextError(null);
    setDecisionError(null);
    setDecisionAction("no_action");
    setDecisionScenario("SIDEWAYS");
    setDecisionReason("");
    setDecisionReviewDate("");
    setManualPlan(null);
    setDecisionSourceNote(null);
    setDecisionSourceRevisionId(null);
    setDecisionSourceReview(null);
    setManualSourceSubjectId(null);
    setDecisionReviewPackage(null);
    setDecisionDraftScenarios([]);
    setDecisionOpen(true);
    setCaptureSubjectId(null);
    if (!priorDecision) clearDecisionCaptureLink();
  }, [captureSubjectId, workbenchReadReady, requestedSubjectId, selected, subjectListUnavailable, priorDecision]);

  async function prepareWeeklyReview() {
    setBehaviorReviewBusy(true); setBehaviorReviewError(null);
    try {
      const schedule = asDict(await getJson("/api/retro?windows_only=true"));
      const windows = asDict(schedule.console_windows);
      const previousWindow = asDict(windows.previous);
      const nextWindow = asDict(windows.next);
      const start = new Date(text(previousWindow.start, ""));
      const end = new Date(text(previousWindow.end, ""));
      const nextStart = new Date(text(nextWindow.start, ""));
      const nextEnd = new Date(text(nextWindow.end, ""));
      if ([start, end, nextStart, nextEnd].some((value) => Number.isNaN(value.getTime()))) {
        throw new Error("标准周度复核窗口不可用。");
      }
      setWeeklyReviewPreview({
        start: start.toISOString(),
        end: end.toISOString(),
        nextStart: nextStart.toISOString(),
        nextEnd: nextEnd.toISOString(),
      });
    } catch (cause) {
      setBehaviorReviewError(cause instanceof Error ? cause.message : "行为复核预览失败");
    } finally { setBehaviorReviewBusy(false); }
  }

  async function createWeeklyReview() {
    if (!weeklyReviewPreview) return;
    setBehaviorReviewBusy(true); setBehaviorReviewError(null);
    const start = new Date(weeklyReviewPreview.start);
    const end = new Date(weeklyReviewPreview.end);
    const nextStart = new Date(weeklyReviewPreview.nextStart);
    const nextEnd = new Date(weeklyReviewPreview.nextEnd);
    try {
      const retroResponse = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "research_workflow_run",
        arguments: { request: {
          operation: "trade_retro",
          action: "run",
          start: start.toISOString(),
          end: end.toISOString(),
          use_llm: false,
          idempotency_key: `console-journal-retro-run-${start.toISOString().slice(0, 10)}`,
        } },
        confirmation: "research_workflow_run",
        preserve_full_result: true,
      });
      const retroEnvelope = asDict(retroResponse.result);
      if (retroEnvelope.ok !== true) {
        const firstError = listOf<Dict>(retroEnvelope, "errors")[0];
        throw new Error(text(firstError?.message, "无法生成不可变周期的复核。"));
      }
      const actionItems = listOf<string>(retroReview, "action_items").map((actionText) => ({
        action_text: actionText,
        review_item_source_keys: reviewItems.map((item) => text(item.source_key, "")).filter(Boolean),
        retro_review_ids: retroReview.review_id ? [text(retroReview.review_id)] : [],
        cycle_ids: tradeCycles.map((item) => text(item.cycle_id)),
        decision_ids: decisionItems.map((item) => text(item.entity_id)),
      }));
      await postApi<Dict>("/api/behavior-reviews", {
        period_kind: "WEEKLY",
        period_start: start.toISOString(),
        period_end: end.toISOString(),
        strategy_code: "strategy_v1",
        instrument_ids: activeInstrumentFilters,
        cycle_ids: tradeCycles.map((item) => text(item.cycle_id)),
        decision_ids: decisionItems.map((item) => text(item.entity_id)),
        retro_run_ids: latestRetro?.run_id ? [text(latestRetro.run_id)] : [],
        retro_review_ids: retroReview.review_id ? [text(retroReview.review_id)] : [],
        review_item_source_keys: reviewItems.map((item) => text(item.source_key, "")).filter(Boolean),
        subject_ids: subjectId ? [subjectId] : [],
        action_items: actionItems,
        source_read_complete: !retroUnavailable && !reviewItemsUnavailable,
        source_error_code: retroUnavailable || reviewItemsUnavailable ? "BEHAVIOR_REVIEW_SOURCE_UNAVAILABLE" : null,
        idempotency_key: `console-behavior-review-${subjectId || "global"}-${start.toISOString().slice(0, 10)}`,
      });
      await postApi<Dict>("/api/tools/invoke", {
        tool_name: "research_workflow_run",
        arguments: { request: {
          operation: "trade_retro",
          action: "prepare",
          start: nextStart.toISOString(),
          end: nextEnd.toISOString(),
          idempotency_key: `console-journal-retro-prepare-${nextStart.toISOString().slice(0, 10)}`,
        } },
        confirmation: "research_workflow_run",
        preserve_full_result: true,
      });
      setWeeklyReviewPreview(null);
      workbenchApi.refresh();
    } catch (cause) {
      setBehaviorReviewError(cause instanceof Error ? cause.message : "行为复核失败");
    } finally { setBehaviorReviewBusy(false); }
  }

  const linkedMonitors = monitorItems(workbenchApi.data).filter(
    (item) => text(asDict(item.monitor).subject_id, "") === subjectId,
  );
  const activeMonitors = linkedMonitors.filter(
    (item) => upper(asDict(item.monitor).status) === "ACTIVE",
  );
  const triggeredRules = linkedMonitors
    .flatMap((item) => listOf<Dict>(item, "rule_states"))
    .filter((item) => upper(item.state) === "TRIGGERED");
  const latestMonitorRun = latestBy(
    linkedMonitors
      .map((item) => asDict(item.latest_run))
      .filter((item) => Object.keys(item).length > 0),
    "completed_at",
  );

  const catalysts = agendaItems(workbenchApi.data);
  const overdueCatalysts = catalysts.filter(hasUnverifiedAgendaOutcome);
  const upcomingCatalysts = catalysts.filter(
    (item) => upper(item.status) === "UPCOMING" && !overdueCatalysts.includes(item),
  );

  const cards = scorecardRuns(workbenchApi.data);
  const latestScorecard = latestBy(cards, "generated_at");
  const scorecardGaps = listOf<Dict>(latestScorecard, "dimensions").filter(
    (item) => upper(item.status) !== "EVALUATED"
      || ["FAIL", "PARTIAL", "NOT_EVALUATED"].includes(upper(item.result_code)),
  );

  const allRetroRuns = retroRuns(workbenchApi.data);
  const relatedRetro = allRetroRuns.filter((run) => {
    if (!subjectId) return true;
    const snapshotSubjectIds = listOf<string>(run, "subject_ids");
    if (snapshotSubjectIds.length > 0) return snapshotSubjectIds.includes(subjectId);
    return listOf<Dict>(run, "findings").some(
      (finding) => (planId && text(finding.plan_id, "") === planId)
        || (instrumentId && text(finding.instrument_id, "") === instrumentId),
    );
  });
  const latestRetro = latestBy(relatedRetro, "generated_at");
  const retroReview = asDict(latestRetro?.latest_review);
  const retroReviewStatus = Object.keys(retroReview).length
    ? upper(retroReview.status)
    : "UNREVIEWED";

  const nextSteps: NextStep[] = [];
  if (!researchUnavailable && upper(subject.status) === "ACTIVE" && liveTheses.length === 0) {
    nextSteps.push({ key: "thesis", severity: "ACTION", title: "创建或激活可验证的投资判断", detail: "正在跟踪该标的，尚无生效的投资判断。", href: `/research#subject-${subjectId}` });
  }
  if (pendingCandidates.length > 0) {
    nextSteps.push({ key: "candidates", severity: "REVIEW", title: `${pendingCandidates.length} 候选标的待复核`, detail: "确认、拒绝或撤回每一条具体提案。", href: `/research#subject-${subjectId}` });
  }
  if (liveTheses.length > 0 && !plan) {
    nextSteps.push({ key: "plan", severity: "GAP", title: "根据当前投资判断制定交易计划", detail: "尚未明确操作意向和复核条件。", href: `/research#subject-${subjectId}` });
  }
  if (!monitorsUnavailable && plan && activeMonitors.length === 0) {
    nextSteps.push({ key: "monitor", severity: "GAP", title: "目前无活跃监控覆盖此交易计划", detail: "在不更改交易计划或持仓的情况下，绑定可监控条件。", href: "/monitors" });
  }
  if (reviewItemsUnavailable && overdueCatalysts.length > 0) {
    nextSteps.push({ key: "catalyst", severity: "ATTENTION", title: `${overdueCatalysts.length} 催化事件结果逾期未完成`, detail: "关联一个已保存的事件、报告或证据事实，或修改预期时间窗口。", href: "/agenda#agenda-detail" });
  }
  if (reviewItemsUnavailable && latestRetro && ["UNREVIEWED", "OPEN", "DISPUTED"].includes(retroReviewStatus)) {
    nextSteps.push({ key: "retro", severity: "REVIEW", title: `周期复核状态为${displayCode(retroReviewStatus)}`, detail: "复核规则检查结果并记录后续行动。", href: "#reviews" });
  }
  if (reviewItemsUnavailable && latestScorecard && scorecardGaps.length > 0) {
    nextSteps.push({ key: "scorecard", severity: "GAP", title: `${scorecardGaps.length} 评分卡维度存在缺失`, detail: "在修改判断前，请先检查证据质量及重复出现的纪律缺陷。", href: `/scorecards?subject_id=${encodeURIComponent(subjectId)}` });
  }
  if (!reviewItemsUnavailable) {
    nextSteps.push(...reviewItems.map((item) => ({
      key: text(item.source_key, text(item.review_item_id)),
      severity: text(item.severity, "ATTENTION"),
      title: journalReviewTitle(item.title),
      detail: `${text(item.detail, "请核对已保存的来源。")} · ${displayCode(item.status)}`,
      href: text(item.href, "/"),
      reviewItem: item,
    })));
  }
  if (partialFailures.length > 0) {
    nextSteps.unshift({ key: "incomplete-context", severity: "UNAVAILABLE", title: "决策上下文不完整", detail: `在解读缺失部分前重试： ${partialFailures.map(code => displayCode(code)).join("、")}.`, href: "#decision-context-status" });
  }
  const compactNextSteps = Array.from(
    nextSteps.reduce((groups, item) => {
      const key = item.reviewItem
        ? `${item.severity}\0${item.title}`
        : `${item.severity}\0${item.title}\0${item.href}`;
      const existing = groups.get(key);
      if (existing) existing.push(item);
      else groups.set(key, [item]);
      return groups;
    }, new Map<string, NextStep[]>()),
  ).map(([key, items]) => items.length === 1 ? items[0] : ({
    key: `group-${key}`,
    severity: items[0].severity,
    title: `${items[0].title} · ${items.length} 项目`,
    detail: `${items[0].detail} 打开“复核”选项卡以处理每个具体项目。`,
    href: "#reviews",
  } satisfies NextStep));
  const reviewPageSize = 12;
  const visibleReviewSteps = nextSteps.slice(reviewOffset, reviewOffset + reviewPageSize);
  useEffect(() => {
    if (reviewOffset >= nextSteps.length && reviewOffset !== 0) setReviewOffset(0);
  }, [nextSteps.length, reviewOffset]);

  function openReviewInput(kind: ReviewInput["kind"], item: Dict, status: ReviewInput["status"]) {
    setReviewInputValue("");
    setReviewInputError(null);
    setReviewInput({ kind, item, status });
  }

  async function persistReviewItem(item: Dict, status: "ACKNOWLEDGED" | "RESOLVED", resolutionNote?: string, dueAt?: string) {
    const reviewItemId = text(item.review_item_id, "");
    if (!reviewItemId) return;
    setReviewBusy(reviewItemId);
    setReviewError(null);
    try {
      await postApi(`/api/review-items/${encodeURIComponent(reviewItemId)}/transition`, {
        status,
        expected_version: Number(item.version),
        resolution_note: resolutionNote,
        due_at: dueAt,
        idempotency_key: `workbench-review-${reviewItemId}-${status.toLowerCase()}-${crypto.randomUUID()}`,
        authorization_note: `User explicitly selected ${status.toLowerCase()} in Workbench.`,
        confirmation: "review_item_update",
      });
      workbenchApi.refresh();
    } catch (cause) {
      setReviewError(cause instanceof Error ? cause.message : "复核项更新失败");
    } finally {
      setReviewBusy(null);
    }
  }

  function transitionReviewItem(item: Dict, status: "ACKNOWLEDGED" | "RESOLVED") {
    if (status === "RESOLVED") {
      openReviewInput("resolution", item, status);
      return;
    }
    if (upper(item.status) === "ACKNOWLEDGED") {
      openReviewInput("due", item, status);
      return;
    }
    setReviewAcknowledgement(item);
  }

  function submitReviewInput(value: string) {
    if (!reviewInput) return;
    const normalized = value.trim();
    if (reviewInput.kind === "resolution") {
      if (!normalized) {
        setReviewInputError("请填写判定说明。");
        return;
      }
      const { item, status } = reviewInput;
      setReviewInput(null);
      void persistReviewItem(item, status, normalized);
      return;
    }
    const dueAt = normalized ? endOfDayIsoOrNull(normalized) : undefined;
    if (normalized && !dueAt) {
      setReviewInputError("到期日期必须使用 YYYY-MM-DD 格式。");
      return;
    }
    const { item, status } = reviewInput;
    setReviewInput(null);
    void persistReviewItem(item, status, undefined, dueAt ?? undefined);
  }

  function resetDecisionDraft() {
    clearDecisionCaptureLink();
    setCaptureSubjectId(null);
    setCaptureContextError(null);
    setDecisionAction("no_action");
    setDecisionScenario("SIDEWAYS");
    setDecisionReason("");
    setDecisionReviewDate("");
    setDecisionMethod(null);
    setManualPlan(null);
    setPriorDecision(null);
    setDecisionSourceNote(null);
    setDecisionSourceRevisionId(null);
    setDecisionSourceReview(null);
    setManualSourceSubjectId(null);
    setDecisionReviewPackage(null);
    setDecisionDraftScenarios([]);
    setDecisionError(null);
  }

  function closeDecision() {
    decisionOrigin.current = null;
    setDiscardDecision(false);
    resetDecisionDraft();
    setDecisionOpen(false);
  }

  async function saveDecision() {
    if (decisionLock.current) return;
    if (!decisionRequest.current && manualSourceSubjectId && manualSourceSubjectId !== subjectId) {
      setDecisionError("草稿中的研究标的已变更。返回原始标的或重新打开笔记复核。");
      return;
    }
    if (!decisionRequest.current && priorDecision && priorDecision.subjectId !== subjectId) {
      setDecisionError("先前的决策属于另一个研究标的。保存前请先复核草稿范围。");
      return;
    }
    if (!decisionRequest.current && decisionMethod && decisionMethod.subjectId !== subjectId) {
      setDecisionError("再次查阅当前研究标的的经验手册。");
      return;
    }
    const reason = decisionReason.trim();
    if (!decisionRequest.current && reason.includes("重新判断条件（待填写）")) {
      setDecisionError("请填写重新判断条件，或删除尚未填写的提示。");
      reasonField.current?.focus();
      return;
    }
    if (!decisionRequest.current && !reason) {
      reasonField.current?.focus();
      setDecisionError("请填写决策理由。");
      return;
    }
    if (
      !decisionRequest.current && decisionScenario === "INVALIDATION"
      && ["initiate_intent", "add_intent", "hold"].includes(decisionAction)
    ) {
      setDecisionError(
        "策略失效后不能开仓、加仓或继续持有。请减仓、退出、回避，或另立新计划。",
      );
      return;
    }
    if (!decisionRequest.current && explicitDecisionPlan && manualPlanChanged) {
      setDecisionError("所选交易计划已变更。请查看其当前版本或清除选择。");
      return;
    }
    if (!decisionRequest.current && ["initiate_intent", "add_intent"].includes(decisionAction) && !linkedDecisionPlan) {
      setDecisionError(
        explicitDecisionPlan && manualPlanAvailable
          ? "请选择确切的交易计划版本以记录启动或新增决策。"
          : "发起或添加需有指定的当前交易计划。首先在研究中创建或确认该计划。",
      );
      return;
    }
    if (!decisionRequest.current && !subjectId) {
      setDecisionError("先选择一个研究标的。");
      return;
    }
    decisionLock.current = true;
    let receiptRetained = false;
    setDecisionBusy(true);
    setDecisionError(null);
    setDecisionReceipt(null);
    const selectedAction = decisionAction.toUpperCase();
    const reviewDueAt = decisionReviewDate ? endOfDayIsoOrNull(decisionReviewDate) : null;
    if (!decisionRequest.current && decisionReviewDate && reviewDueAt === null) {
      decisionLock.current = false;
      setDecisionBusy(false);
      setDecisionError("复核日期必须为有效日期。");
      return;
    }
    const scenarioLines = DECISION_SCENARIOS.map((scenario) => (
      scenario === decisionScenario
        ? `${scenario}: ${selectedAction} · ${reason}`
        : `${scenario}: REVIEW · ${linkedDecisionPlan ? "遵循当前已确认的交易计划，此记录" : "本记录"} 该场景下未授权任何新操作。`
    ));
    const rationale = buildDecisionRationale(
      manualSourceReview,
      decisionScenario,
      selectedAction,
      reason,
      decisionReviewDate,
      decisionSourceNote,
      scenarioLines,
    );
    const revisionId = text(primaryRevision?.revision_id, "");
    try {
      const body = decisionRequest.current ?? {
        tool_name: "research_memory_append",
        arguments: {
          request: {
            operation: "decision",
            case_id: subjectId,
            decision_type: decisionAction,
            title: `${manualSourceReview ? "人工来源复核" : decisionScenario} · ${selectedAction.replaceAll("_", " ")}`,
            rationale,
            decided_at: new Date().toISOString(),
            decided_by: "user",
            confirmation_mode: ["watch", "no_action", "research_more"].includes(decisionAction)
              ? "normal"
              : "strict_review",
            strategy_code: decisionMethod?.version.snapshot.method_code ?? "strategy_v1",
            strategy_version: decisionMethod?.version.version_id ?? null,
            scenario: decisionScenario,
            trade_plan_id: linkedDecisionPlan?.id ?? null,
            trade_plan_version: linkedDecisionPlan?.version ?? null,
            review_due_at: reviewDueAt,
            primary_instrument_id: decisionInstrumentId || null,
            thesis_revision_ids: revisionId ? [revisionId] : [],
            evidence_ids: [],
            report_ids: [],
            supersedes_decision_id: priorDecision?.id ?? null,
            position_context_snapshot_id: null,
            external_note_revision_id: decisionSourceRevisionId,
            idempotency_key: `console-journal-decision-${crypto.randomUUID()}`,
          },
        },
        confirmation: "research_memory_append",
        preserve_full_result: true,
      };
      const submitted = asDict(asDict(body.arguments).request);
      const reviewSource = manualSourceReview ? null : decisionSourceReview;
      const marker = await journalReceiptMarker("decision", submitted, reviewSource);
      receiptRetained = rememberJournalMarker(marker);
      decisionRequest.current = body;
      setDecisionPending(true);
      const response = await postApi<Dict>("/api/tools/invoke", body);
      const result = asDict(response.result);
      if (result.ok === false) {
        releaseJournalRequest("decision", submitted.idempotency_key);
        decisionRequest.current = null; setDecisionPending(false);
        const firstError = listOf<Dict>(result, "errors")[0];
        throw new Error(text(firstError?.message, "决策记录被拒。"));
      }
      const decision = asDict(result.data);
      const saved = result.ok === true && await verifyJournalReceipt(marker, {
        request_id: marker.id, status: "RECORDED",
        receipt: { ...decision, subject_id: decision.subject_id ?? decision.case_id },
      });
      if (!saved || saved.anchor.kind !== "decision") throw new Error("决策保存回执不完整。");
      const { id: decisionId, anchor: { subject_id: savedSubject } } = saved;
      let reviewClosureWarning: string | null = null;
      if (reviewSource) {
        try {
          const revisionId = submitted.external_note_revision_id;
          if (typeof revisionId !== "string") throw new Error();
          await closeJournalObservation({ ...reviewSource, revisionId, subjectId: savedSubject,
            decisionId, status: submitted.decision_type === "no_action" ? "NO_ACTION" : "ADOPTED" });
        } catch {
          reviewClosureWarning = "决策已记录。请在日志中检查观察复核并保存恢复。";
          setRecoveryMarker(marker);
        }
      }
      if (!reviewClosureWarning) releaseJournalRequest("decision", marker.id);
      decisionRequest.current = null; setDecisionPending(false);
      closeDecision();
      setDecisionReceipt({
        message: reviewClosureWarning ?? `已记录${displayCode(decisionScenario)}情景下的操作「${displayCode(selectedAction)}」。`,
        decision: { id: decisionId, subjectId: savedSubject },
        execution: saved.execution ?? null,
      });
      pinnedObservationApi.refresh();
      workbenchApi.refresh();
      observationApi.refresh();
      currentViewApi.refresh();
    } catch (cause) {
      setDecisionError(decisionRequest.current ? `保存结果尚未确认。离开前请重新执行相同决策。 ${receiptRetained ? "重新加载后，日志检查原始回执。" : "重新加载后再次记录前，请先检查已保存的历史记录。"}` : cause instanceof Error ? cause.message : "决策记录失败。");
    } finally {
      decisionLock.current = false;
      setDecisionBusy(false);
    }
  }

  async function checkDecisionReceipt() {
    const body = decisionRequest.current;
    if (decisionLock.current || !body) return;
    decisionLock.current = true;
    setDecisionBusy(true);
    try {
      const submitted = asDict(asDict(body.arguments).request);
      const marker = await journalReceiptMarker("decision", submitted, decisionSourceReview);
      const response = await postApi<Dict>("/api/investment-process/receipts/read", journalReceiptRequest(marker));
      const saved = await verifyJournalReceipt(marker, response);
      if (!saved) {
        setDecisionError("未找到此请求的保存回执。您可以重新检查或重新提交相同的决策。");
        return;
      }
      if (saved.anchor.kind !== "decision") throw new Error();
      if (marker.observation) setRecoveryMarker(marker);
      else releaseJournalRequest("decision", marker.id);
      decisionRequest.current = null;
      setDecisionPending(false);
      closeDecision();
      setDecisionReceipt({
        message: `已核对保存记录 · ${saved.id}`,
        decision: { id: saved.id, subjectId: saved.anchor.subject_id },
        execution: saved.execution ?? null,
      });
      pinnedObservationApi.refresh();
      workbenchApi.refresh();
    } catch {
      setDecisionError("原始回执无法验证。草稿仍在此处。请再次检查或重新提交相同决策。");
    } finally {
      decisionLock.current = false;
      setDecisionBusy(false);
    }
  }

  function primeNoteDecision(item: Dict) {
    const identity = asDict(item.identity);
    const revision = asDict(item.revision);
    const interpretation = asDict(item.interpretation);
    const payload = asDict(interpretation.payload);
    const scenarios = listOf<Dict>(payload, "user_scenarios");
    const sideways = scenarios.find((scenario) => upper(scenario.scenario) === "SIDEWAYS");
    const reason = text(
      payload.material_change_summary,
      text(revision.summary, "复核导入的笔记。"),
    );
    setDecisionScenario("SIDEWAYS");
    setDecisionAction("no_action");
    setDecisionReason(reason);
    setDecisionSourceNote(
      `${text(identity.title, text(revision.title, "来源笔记"))} · v${number(revision.version) || 1}`,
    );
    setDecisionSourceRevisionId(text(revision.note_revision_id, "") || null);
    const review = asDict(item.review);
    const reviewId = text(review.review_id, "");
    const reviewVersion = number(review.version);
    setDecisionSourceReview(
      reviewId && reviewVersion >= 1 ? { reviewId, version: reviewVersion } : null,
    );
    setManualSourceSubjectId(null);
    setDecisionDraftScenarios(scenarios);
    setDecisionError(null);
    setPriorDecision(null);
    setDecisionOpen(true);
    if (sideways && ["HOLD", "NO_ACTION"].includes(upper(sideways.action))) {
      setDecisionAction(upper(sideways.action) === "HOLD" ? "hold" : "no_action");
    }
  }

  function primeManualNoteDecision(item: Dict, matchingSubjectId: string) {
    const identity = asDict(item.identity);
    const revision = asDict(item.revision);
    const revisionId = text(revision.note_revision_id, "");
    setManualSourceSubjectId(matchingSubjectId);
    setManualPlan(null);
    setDecisionAction("no_action");
    setDecisionScenario("SIDEWAYS");
    setDecisionReason("");
    setDecisionSourceNote(
      `${text(identity.title, text(revision.title, "来源笔记"))} · v${number(revision.version) || 1}`,
    );
    setDecisionSourceRevisionId(revisionId || null);
    setDecisionSourceReview(null);
    setDecisionReviewPackage(null);
    setDecisionDraftScenarios([]);
    setDecisionReviewDate("");
    setDecisionError(null);
    setPriorDecision(null);
    setDecisionOpen(true);
  }

  async function reviewNoteAsDecision(item: Dict, matchingSubjectId: string | null) {
    if (!matchingSubjectId) {
      setDecisionError("在作为决策复核此笔记前，必须先创建或选择匹配的研究标的。");
      return;
    }
    const revision = asDict(item.revision);
    const revisionId = text(revision.note_revision_id, "");
    let reviewItem = item;
    let reviewPackage: Dict | null = null;
    if (revisionId && observationReviewWorkflowEnabled) {
      setNoteReviewBusyId(revisionId);
      try {
        const response = await postApi<Dict>(
          `/api/observations/${encodeURIComponent(revisionId)}/review/ensure`,
          { subject_id: matchingSubjectId },
        );
        reviewItem = { ...item, review: asDict(response.data) };
        if (["ADOPTED", "NO_ACTION"].includes(upper(asDict(response.data).status))) {
          setNoteSyncError("该观察复核已有一个确认结果。");
          observationApi.refresh();
          pinnedObservationApi.refresh();
          return;
        }
        const packageResponse = asDict(
          await getJson(
            `/api/observations/${encodeURIComponent(revisionId)}/review`,
          ),
        );
        reviewPackage = asDict(packageResponse.data);
        if (reviewPackage.requires_deep_review === true) {
          await postApi<Dict>(
            `/api/observations/${encodeURIComponent(revisionId)}/deep-review`,
            { force: false },
          );
          const refreshedPackage = asDict(
            await getJson(
              `/api/observations/${encodeURIComponent(revisionId)}/review`,
            ),
          );
          reviewPackage = asDict(refreshedPackage.data);
          const deepReview = asDict(reviewPackage.deep_review);
          const deepPayload = asDict(deepReview.payload);
          if (upper(deepReview.status) === "SUCCEEDED" && Object.keys(deepPayload).length > 0) {
            reviewItem = {
              ...reviewItem,
              interpretation: {
                ...asDict(reviewItem.interpretation),
                payload: deepPayload,
                model: deepReview.model,
                review_layer: "DEEP",
              },
            };
          }
        }
      } catch (cause) {
        setNoteSyncError(
          cause instanceof Error
            ? cause.message
            : "无法准备观察复核。",
        );
        return;
      } finally {
        setNoteReviewBusyId(null);
      }
    }
    setDecisionReviewPackage(reviewPackage);
    if (matchingSubjectId !== subjectId || !selected) {
      setPendingNoteDecision(reviewItem);
      selectSubjectContext(matchingSubjectId);
      return;
    }
    primeNoteDecision(reviewItem);
  }

  function manualNoteAsDecision(item: Dict, matchingSubjectId: string | null) {
    if (decisionOpen || decisionBusy) {
      setDecisionError("已有决策草稿正在打开。请在开启手动来源复核前先完成或取消该草稿。");
      return;
    }
    const identity = asDict(item.identity);
    const revision = asDict(item.revision);
    const revisionId = text(revision.note_revision_id, "");
    const sourceInstrument = text(identity.primary_instrument_id, "");
    const candidate = activeSubjects.find((entry) => text(entry.subject?.subject_id, "") === matchingSubjectId);
    if (!matchingSubjectId || !revisionId || upper(revision.coverage) !== "FULL" || !sourceInstrument || !candidate || sourceInstrument !== text(candidate.subject?.primary_instrument_id, "") || upper(candidate.subject?.status) !== "ACTIVE") {
      setDecisionError("手动源复核需精确匹配的活跃研究标的以及完整的源修订，包含标准标的。");
      return;
    }
    // Opening this dialog disables the original button before the focus trap mounts.
    decisionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const pending = { ...item, _decision_mode: "manual", _matching_subject_id: matchingSubjectId };
    if (matchingSubjectId !== subjectId || !selected) {
      setPendingNoteDecision(pending);
      selectSubjectContext(matchingSubjectId);
      return;
    }
    primeManualNoteDecision(item, matchingSubjectId);
  }

  async function deferNoteReview(item: Dict, matchingSubjectId: string | null) {
    const revision = asDict(item.revision);
    const revisionId = text(revision.note_revision_id, "");
    if (!revisionId) {
      setNoteSyncError("无法获取确切的观察修订内容。");
      return;
    }
    try {
      const response = await postApi<Dict>(
        `/api/observations/${encodeURIComponent(revisionId)}/review/ensure`,
        { subject_id: matchingSubjectId },
      );
      const review = asDict(response.data);
      const reviewId = text(review.review_id, "");
      const version = number(review.version);
      if (!reviewId || version < 1) throw new Error("观测复核身份不可用。");
      setObservationDefer({
        reviewId,
        version,
        title: text(asDict(item.identity).title, "查看修改"),
        dueDate: futureDateInput(7),
      });
    } catch (cause) {
      setNoteSyncError(cause instanceof Error ? cause.message : "无法准备观察复核。");
    }
  }

  async function confirmObservationDefer() {
    if (!observationDefer) return;
    const dueAt = endOfDayIsoOrNull(observationDefer.dueDate);
    if (!dueAt) {
      setNoteSyncError("复核日期必须为有效日期。");
      return;
    }
    setObservationDeferBusy(true);
    try {
      await postApi<Dict>(
        `/api/observation-reviews/${encodeURIComponent(observationDefer.reviewId)}`,
        {
          status: "DEFERRED",
          expected_version: observationDefer.version,
          due_at: dueAt,
          authorization_note: `User deferred review until ${observationDefer.dueDate}.`,
          idempotency_key: `console-observation-defer-${observationDefer.reviewId}-${observationDefer.version}-${observationDefer.dueDate}`,
          confirmation: "observation_review_update",
        },
      );
      setObservationDefer(null);
      setNoteSyncMessage("查看已延期复核且具有持久到期日的记录。");
      observationApi.refresh();
      workbenchApi.refresh();
    } catch (cause) {
      setNoteSyncError(cause instanceof Error ? cause.message : "无法推迟观察复核。");
    } finally {
      setObservationDeferBusy(false);
    }
  }

  useEffect(() => {
    if (!pendingNoteDecision || !selected || text(subject.subject_id, "") !== subjectId) return;
    const pendingSubjectId = text(pendingNoteDecision._matching_subject_id, "");
    if (pendingSubjectId && pendingSubjectId !== subjectId) return;
    if (pendingNoteDecision._decision_mode === "manual") {
      if (decisionOpen || decisionBusy) {
        setPendingNoteDecision(null);
        setDecisionError("决策草稿已打开。待处理的手动来源未导入。");
        return;
      }
      if (upper(subject.status) !== "ACTIVE" || text(subject.primary_instrument_id, "") !== text(asDict(pendingNoteDecision.identity).primary_instrument_id, "")) {
        setPendingNoteDecision(null);
        setDecisionError("所选研究标的已变更。导入手动源前，请先复核其范围。");
        return;
      }
      primeManualNoteDecision(pendingNoteDecision, subjectId);
    }
    else primeNoteDecision(pendingNoteDecision);
    setPendingNoteDecision(null);
  }, [pendingNoteDecision, selected, subject, subjectId, decisionOpen, decisionBusy]);

  useEffect(() => {
    const reload = () => { observationApi.refresh(); workbenchApi.refresh(); };
    window.addEventListener("tp-observation-data-changed", reload);
    return () => window.removeEventListener("tp-observation-data-changed", reload);
  }, [observationApi.refresh, workbenchApi.refresh]);

  async function refreshObservationSources() {
    setNoteSyncBusy(true);
    setNoteSyncError(null);
    setNoteSyncMessage(null);
    try {
      await startObservationRefresh();
      setNoteSyncMessage("刷新已启动。进度和恢复操作仍可在运营中心查看。");
      observationApi.refresh();
    } catch (cause) {
      setNoteSyncError(cause instanceof Error ? cause.message : "观测数据源同步失败。");
    } finally {
      setNoteSyncBusy(false);
    }
  }

  async function analyzeObservation(noteRevisionId: string) {
    setNoteAnalysisBusyId(noteRevisionId);
    setNoteSyncError(null);
    setNoteSyncMessage(null);
    try {
      const started = await postApi<Dict>(
        `/api/observations/${encodeURIComponent(noteRevisionId)}/analyze`,
        { retry_failed: true },
      );
      if (asDict(started.data).analysis_started !== true) {
        setNoteSyncMessage("另一个观察分析正在运行中。请在该任务完成后重试此笔记。");
        return;
      }
      setNoteSyncMessage("分析已在后台启动。");
      for (let attempt = 0; attempt < 45; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        const statusResponse = asDict(await getJson(
          `/api/observations/${encodeURIComponent(noteRevisionId)}/analysis`,
        ));
        const status = asDict(statusResponse.data);
        if (upper(status.status) === "PENDING") continue;
        if (upper(status.status) === "SUCCEEDED") {
          setNoteSyncMessage("观察分析已准备就绪。");
          observationApi.refresh();
          return;
        }
        throw new Error(text(status.error_code, "观察分析失败。"));
      }
      throw new Error("观察分析仍在运行，稍后刷新以查看最终结果。");
    } catch (cause) {
      setNoteSyncError(cause instanceof Error ? cause.message : "观察分析失败。");
    } finally {
      setNoteAnalysisBusyId(null);
    }
  }

  const { loading, error, scopeError } = journalReadState(
    navigationReady, workbenchScope, workbenchApi, observationApi, pinnedRevisionId,
  );
  // Behavior verifies cohort IDs in its own response. A pinned note has an exact revision.
  const needsSubjectChoices = !subjectScopeKnown && journalTab !== "behavior" && !(journalTab === "notes" && pinnedRevisionId);
  const subjectChoicesMissing = needsSubjectChoices && currentWorkbench && !workbenchApi.loading;
  const readyNotes = filteredExternalNotes.filter((item) => {
    const revision = asDict(item.revision);
    const interpretation = asDict(item.interpretation);
    return upper(revision.coverage) === "FULL" && upper(interpretation.status) === "SUCCEEDED";
  }).length;
  const journalTabs = JOURNAL_TABS.map((item) => ({
    ...item,
    suffix: item.id === "notes" && readyNotes > 0
      ? <span className="horizontal-tab-count">{readyNotes} 可审阅</span>
      : item.id === "reviews" && hasOpenReviews
        ? <span className="horizontal-tab-count">{openReviewCount}</span>
        : undefined,
    attention: (item.id === "notes" && readyNotes > 0) || (item.id === "reviews" && hasOpenReviews),
  }));

  function renderJournalPanels() {
    return <>
      <section id="journal-panel-overview" role="tabpanel" aria-labelledby="journal-tab-overview" hidden={journalTab !== "overview"} className="journal-panel-stack">
      <CurrentViewCard subjectId={subjectId} currentView={currentView} subject={subject} loading={currentViewApi.loading} error={currentViewApi.error} />
      <Card title="数据完整性" action={<Badge value={partialFailures.length || transactionWindowLimited || tradeCycleProjectionIncomplete ? "PARTIAL" : "AVAILABLE"} />}>
        <div className="journal-confidence-strip">
          <span>交易记录<strong>{transactionsUnavailable ? "—" : filteredTransactions.length}</strong><small>{transactionWindowLimited ? "限定范围内的记录" : "区间内已存记录"}</small></span>
          <span>完整周期<strong>{allTradeCycles.filter((cycle) => upper(cycle.quality) === "COMPLETE").length} / {allTradeCycles.length}</strong><small>仅多头重建</small></span>
          <span>未解决<strong>{allTradeCycles.filter((cycle) => upper(cycle.status) === "UNRESOLVED").length}</strong><small>未计入结果</small></span>
          <span>账户收益<strong>{accountReturnAvailability(performanceSeries.filter(item => !accountFilters.length || accountFilters.includes(text(item.account_ref))))}</strong><LinkButton href="/portfolio#performance" size="sm">查看账户收益</LinkButton></span>
        </div>
        {partialFailures.length || transactionWindowLimited || tradeCycleProjectionIncomplete ? <div className="journal-remediation"><strong>查看数据缺口</strong><ul>{partialFailures.map((failure) => <li key={failure}>{metricLabel(failure)} 读取失败。请重新加载已存记录后再操作。</li>)}{transactionWindowLimited ? <li>交易历史已达到500行的本地读取边界。</li> : null}{tradeCycleProjectionIncomplete ? <li>{incompleteCycleCount} 部分交易周期缺少完整的价格、费用或重建覆盖。</li> : null}</ul><ActionGroup className="page-actions"><ActionButton onClick={workbenchApi.refresh}>重新读取本地记录</ActionButton><QuickLink href="/#data-quality">打开数据质量中心</QuickLink></ActionGroup></div> : null}
      </Card>

      <div className="journal-overview-grid">
        <Card title="持有特征">
          <div className="journal-pattern-list">{holdingBuckets.map(bucket => <div key={bucket.label}><span>{bucket.label}<small>{bucket.pnl.closed} 已结束的交易周期</small></span><CyclePnlTotals pnl={bucket.pnl} /></div>)}</div>
        </Card>
        <Card title="近期变化" action={<LinkButton href="#notes">查看笔记</LinkButton>}>
          {observationSummaryApi.error && <ErrorNote>近期变化刷新失败。 <Button onClick={observationSummaryApi.refresh}>重试读取近期变化</Button></ErrorNote>}
          {filteredExternalNotes.length > 0 ? <div className="journal-change-list">{filteredExternalNotes.slice(0, 3).map((item) => {
            const identity = asDict(item.identity);
            const revision = asDict(item.revision);
            const interpretation = asDict(item.interpretation);
            const revisionId = text(revision.note_revision_id, "");
            if (!revisionId) return null;
            return <CardLink key={revisionId} href={`/decision-workbench?note_revision_id=${encodeURIComponent(revisionId)}#notes`}>
              <span><strong>{text(identity.title, "未命名笔记")}</strong><small>{shortId(identity.primary_instrument_id)} · {formatDate(revision.observed_at)}</small></span>
              <span><Badge value={text(interpretation.change_relation, text(interpretation.status, text(revision.coverage)))} />
                <small>{text(asDict(interpretation.payload).material_change_summary, text(revision.summary, "等待全文分析。"))}</small></span>
            </CardLink>;
          })}</div> : observationSummaryApi.loading ? <p role="status">正在读取近期变化…</p> : !observationSummaryApi.error && <Empty>无导入笔记修订与当前筛选条件匹配。</Empty>}
        </Card>
      </div>

      <Card className="journal-instrument-card" title="已交易标的" action={<Badge value={transactionWindowLimited ? "BOUNDED" : `${tradedInstrumentRows.length} 个标的`} />}>
        <div className="journal-instrument-toolbar">
          <MultiSelectAutosuggest label="筛选标的" placeholder="搜索已交易的标的" options={instrumentTableOptions} value={instrumentTableFilters} onChange={setInstrumentTableFilters} closeOnSelect />
          <span><strong>{filteredInstrumentRows.length}</strong> 共 {tradedInstrumentRows.length} 标的 · <strong>{visibleInstrumentFillCount}</strong> 成交数</span>
        </div>
        {visibleInstrumentRows.length === 0 ? <Empty>当前筛选范围内没有已交易的标的。</Empty> : <>
          <div className="table-wrap journal-instrument-table"><Table><thead><tr>
            <SortableTableHeader label="标的" column="instrument" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <SortableTableHeader label="成交笔数" column="fills" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <SortableTableHeader label="买一量" column="bought" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <SortableTableHeader label="卖出量" column="sold" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <SortableTableHeader label="账户" column="accounts" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <SortableTableHeader label="已结束周期" column="closedCycles" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
            <th scope="col">已实现盈亏</th>
            <SortableTableHeader label="最近成交" column="lastTradeAt" activeColumn={instrumentTableSort.key} direction={instrumentTableSort.direction} onSort={changeInstrumentTableSort} />
          </tr></thead><tbody>{visibleInstrumentRows.map((row) => <tr key={row.instrument}>
            <td><strong>{shortId(row.instrument)}</strong><small className="table-sub mono">{row.instrument}</small></td>
            <td>{row.fills}</td>
            <td>{formatDecimal(row.bought, 4)}</td>
            <td>{formatDecimal(row.sold, 4)}</td>
            <td>{row.accounts}</td>
            <td>{row.closedCycles}</td>
            <td><CyclePnlTotals pnl={row.pnl} includeGross /></td>
            <td>{formatDate(row.lastTradeAt)}<small className="table-sub">首次 {formatDate(row.firstTradeAt)}</small></td>
          </tr>)}</tbody></Table></div>
          <Paginator step={INSTRUMENT_TABLE_PAGE_SIZE} offset={instrumentTableOffset} hasMore={instrumentTableOffset + INSTRUMENT_TABLE_PAGE_SIZE < filteredInstrumentRows.length} onOffsetChange={setInstrumentTableOffset} summary={<small>{instrumentTableOffset + 1}–{Math.min(instrumentTableOffset + INSTRUMENT_TABLE_PAGE_SIZE, filteredInstrumentRows.length)} 共 {filteredInstrumentRows.length}</small>} />
        </>}
      </Card>

      <Card className="decision-next-card" title="待复查" action={<Badge value={partialFailures.length ? "INCOMPLETE" : compactNextSteps.length ? `${compactNextSteps.length} 组` : "READY"} />}><StepList items={compactNextSteps.slice(0, 4)} busy={reviewBusy} onFollowUp={openReviewFollowUp} onTransition={(item, status) => { void transitionReviewItem(item, status); }} /><ErrorNote>{reviewError}</ErrorNote>{decisionMessage ? <div className="inline-success">{decisionMessage}</div> : null}</Card>

      {selected ? <div className="decision-stage-grid journal-research-context">
        <Card kicker="01 · 判断" title="判断与计划" action={<QuickLink href={`/research#subject-${subjectId}`}>查看研究档案</QuickLink>}>
          <div className="decision-stage-lead"><Badge value={researchUnavailable || timelineUnavailable ? "INCOMPLETE" : latestDecision ? "DECISION" : primaryThesis ? upper(primaryThesis.status) : "MISSING"} /><strong>{researchUnavailable ? "研究状态读取不可用" : timelineUnavailable ? "决策时间线不可用" : text(latestDecision?.title, text(primaryThesis?.title, "暂无生效的投资判断"))}</strong><ScenarioDigest value={researchUnavailable || timelineUnavailable ? "在解读决策链之前，先重试缺失的持久读取。" : text(latestDecision?.summary, text(primaryRevision?.statement, "在定义执行意图前，先提出一个可被证伪的投资判断。"))} /></div>
          <div className="workflow-support-line"><span>交易计划</span><Badge value={researchUnavailable ? "UNAVAILABLE" : plan ? upper(plan.status) : "MISSING"} /><strong>{plan ? `${shortId(plan.instrument_id)} · v${number(plan.version) || "—"}` : "无当前计划"}</strong></div>
          <div className="decision-metrics"><span>近期决策<strong>{decisionItems.length}</strong></span><span>计划条件<strong>{listOf<Dict>(plan, "conditions").length}</strong></span><span>待复查<strong>{pendingCandidates.length + openQuestions.length}</strong></span></div>
        </Card>

        <Card kicker="02 · 观察" title="证据与触发条件" action={<QuickLink href="/monitors">查看监控</QuickLink>}>
          <div className="decision-stage-lead"><Badge value={monitorsUnavailable ? "UNAVAILABLE" : activeMonitors.length ? "ACTIVE" : "UNCOVERED"} /><strong>{monitorsUnavailable ? "监控仪表盘无法读取" : `${linkedMonitors.length} 项已关联 · ${activeMonitors.length} 项生效中`}</strong><p>{monitorsUnavailable ? "覆盖范围未知，缺失不能被解释为无监控。" : latestMonitorRun ? `最近一次运行${displayCode(latestMonitorRun.status)} · ${formatDate(latestMonitorRun.completed_at ?? latestMonitorRun.started_at)}` : "未记录任何关联的监控运行。"}</p></div>
          <div className="workflow-support-line"><span>下一催化事件</span><Badge value={agendaUnavailable ? "UNAVAILABLE" : overdueCatalysts.length ? "OVERDUE" : "TRACKING"} /><strong>{agendaUnavailable ? "日程不可用" : upcomingCatalysts[0] ? `${text(upcomingCatalysts[0].title)} · ${formatDate(upcomingCatalysts[0].window_start)}` : "无即将发生的催化事件"}</strong></div>
          <div className="decision-metrics"><span>已触发规则<strong>{triggeredRules.length}</strong></span><span>近期事件<strong>{upcomingCatalysts.length}</strong></span><span>逾期待回顾<strong>{overdueCatalysts.length}</strong></span></div>
        </Card>

        <Card kicker="03 · 执行" title="持仓与交易周期" action={<QuickLink href="#execution">核对成交</QuickLink>}>
          <div className="decision-stage-lead"><Badge value={accountsUnavailable || transactionsUnavailable || tradeCyclesUnavailable ? "INCOMPLETE" : transactionWindowLimited || tradeCycleProjectionIncomplete ? "PARTIAL" : relatedPositions.length ? "HELD" : relatedTransactions.length ? "有交易记录" : "无活动"} /><strong>{instrumentId ? shortId(instrumentId) : "无执行标的"}</strong><p>{transactionsUnavailable ? "交易记录不可用，不要将空状态解释为无交易。" : latestTransaction ? `${displayCode(latestTransaction.side ?? latestTransaction.kind)} · ${formatDate(latestTransaction.occurred_at)} · ${text(latestTransaction.quantity, "—")} @ ${text(latestTransaction.price, "—")}` : "该执行标的未关联任何持久性活动。"}</p></div>
          <div className="workflow-support-line"><span>最近交易周期</span><Badge value={tradeCyclesUnavailable ? "UNAVAILABLE" : upper(latestTradeCycle?.status, "暂未就绪")} /><strong>{tradeCyclesUnavailable ? "交易周期预测不可用" : latestTradeCycle && latestCyclePnl ? `${formatDate(latestTradeCycle.opened_at)} → ${latestTradeCycle.closed_at ? formatDate(latestTradeCycle.closed_at) : "打开"} · ${latestCyclePnl.label} ${latestCyclePnl.value}${latestCyclePnl.detail ? ` · ${latestCyclePnl.detail}` : ""}${tradeCycleProjectionIncomplete ? " · 覆盖不完整" : ""}` : relatedTransactions.length ? "无可解决的纯多头交易周期，请检查持续性活动的覆盖情况" : "必须有成交才能开启交易周期"}</strong></div>
          <div className="decision-metrics"><span>持仓数量<strong>{heldQuantity || "—"}</strong></span><span>交易周期<strong>{subjectTradeCycles.length}</strong></span><span>当前交易记录<strong>{relatedTransactions.length}</strong></span></div>
        </Card>

        <Card kicker="04 · 回顾" title="表现与行为" action={<ActionGroup className="workflow-card-actions" align="end"><QuickLink href="/portfolio">表现</QuickLink><ActionButton onClick={() => selectJournalTab("reviews")}>复查详情</ActionButton></ActionGroup>}>
          <div className="decision-stage-lead"><Badge value={retroUnavailable ? "UNAVAILABLE" : latestRetro ? retroReviewStatus : "无运行"} /><strong>{retroUnavailable ? "无法获取历史复核记录" : latestRetro ? `${text(latestRetro.period_start).slice(0, 10)} → ${text(latestRetro.period_end).slice(0, 10)}` : "无相关复核"}</strong><p>{retroUnavailable ? "直到持久读取恢复，复核状态和发现均未知。" : latestRetro ? `${listOf<Dict>(latestRetro, "findings").length} 规则检查结果（s）· 生成中 ${formatDate(latestRetro.generated_at)}` : "收益表现在投资组合页查看。保存交易记录和期初计划快照后，即可复盘交易行为。"}</p></div>
          <div className="workflow-support-line"><span>判断校准</span><Badge value={scorecardsUnavailable ? "UNAVAILABLE" : scorecardGaps.length ? "GAPS" : latestScorecard ? "AVAILABLE" : "无运行"} /><strong>{latestScorecard ? `${scorecardGaps.length} 项缺口，涉及 ${listOf<Dict>(latestScorecard, "dimensions").length} 个维度` : "尚无校准证据"}</strong></div>
          <div className="decision-metrics"><span>复查发现<strong>{listOf<Dict>(latestRetro, "findings").length}</strong></span><span>后续行动<strong>{listOf<string>(retroReview, "action_items").length}</strong></span><span>校准缺口<strong>{scorecardGaps.length}</strong></span></div>
        </Card>
      </div> : null}
      </section>

      <section id="journal-panel-timeline" role="tabpanel" aria-labelledby="journal-tab-timeline" hidden={journalTab !== "timeline"} className="journal-panel-stack">
        <Card kicker="决策与交易" title="时间线" action={<Badge value={`${journalTimelineRows.length} 条记录`} />}>
          <p className="card-note">按时间查看研究决策、订单意向与结果，以及已保存的券商流水。缺少历史记录或关联时，时间线可能不完整。打开本页不会刷新券商数据。</p>
          {journalTimelineRows.length === 0 ? <Empty>此研究标的暂无决策或持久活动。</Empty> : <>
            <ActivityTimeline entries={visibleTimelineRows.map(item => ({
              key: `${item.kind}-${item.key}`, kind: item.kind, title: item.title, occurredAt: item.occurredAt,
              content: <><p>{item.detail}</p>{journalTab === "timeline" && currentWorkbench && item.anchor
                && <InvestmentProcessEntry anchor={item.anchor}
                  viewLabel={item.anchor.kind === "decision" ? "查看已存决策" : "打开已保存成交"} />}</>,
            }))} />
            <Paginator step={TIMELINE_PAGE_SIZE} offset={timelineOffset} hasMore={timelineOffset + TIMELINE_PAGE_SIZE < journalTimelineRows.length} onOffsetChange={setTimelineOffset} summary={<small>{timelineOffset + 1}–{Math.min(timelineOffset + TIMELINE_PAGE_SIZE, journalTimelineRows.length)} 共 {journalTimelineRows.length}</small>} />
          </>}
        </Card>
      </section>

      <section id="journal-panel-cycles" role="tabpanel" aria-labelledby="journal-tab-cycles" hidden={journalTab !== "cycles"} className="journal-panel-stack">
        <Card kicker="仅多头 · 按成交重建" title="交易周期" action={<div className="cycle-header-actions"><div className={`cycle-quality-indicator ${overallCycleQuality === "COMPLETE" ? "complete" : "incomplete"}`}><span>数据质量</span><strong>{overallCycleQuality === "COMPLETE" ? "完整" : overallCycleQuality === "INCOMPLETE" ? "不完整" : "未知"}</strong><small>{overallCycleQuality === "COMPLETE" ? `${allTradeCycles.length} 个周期可完整重建` : `${incompleteCycleCount} 个不完整 · ${unresolvedCycleCount} 个待核对`}</small></div>{tradeCycleOverrides.length > 0 ? <Badge value={`${tradeCycleOverrides.length} 条人工调整`} /> : null}<QuickLink href="/portfolio#activity">查看投资组合</QuickLink></div>}>
          <p className="card-note">按账户、标的和原币重建。拆分、合并或重新关联会保留原始周期。</p>
          <div className="cycle-sort-toolbar"><span>按最近成交排序。区间外使用周期结束或开始时间。</span><label><span>周期排序</span><Select value={cycleSortMode} onChange={(event) => setCycleSortMode(event.target.value as CycleSortMode)}><option value="LATEST_DESC">最近交易 · 新到旧</option><option value="LATEST_ASC">最近交易 · 旧到新</option><option value="OPENED_DESC">开始时间 · 新到旧</option><option value="OPENED_ASC">开始时间 · 旧到新</option><option value="INSTRUMENT_ASC">标的 · A到Z</option><option value="INSTRUMENT_DESC">标的 · Z 到 A</option></Select></label></div>
          <div className="cycle-status-guide" aria-label="交易周期状态与质量指南"><span><Badge value="OPEN" display={cycleStatusLabel("OPEN")} tone="good" /><strong>{cycleStatusCounts.OPEN}</strong><small>持仓数量仍高于零。</small></span><span><Badge value="CLOSED" display={cycleStatusLabel("CLOSED")} tone="neutral" /><strong>{cycleStatusCounts.CLOSED}</strong><small>相关交易完成后，持仓数量已归零。</small></span><span><Badge value="UNRESOLVED" display={cycleStatusLabel("UNRESOLVED")} tone="bad" /><strong>{cycleStatusCounts.UNRESOLVED}</strong><small>历史数据无法重建有效的纯多头交易周期。</small></span><span><Badge value="INCOMPLETE" tone="warn" /><strong>{cycleIncompleteCount}</strong><small>周期存在，但费用、价格或覆盖范围缺失。</small></span></div>
          {tradeCycles.length === 0 ? <Empty>当前范围内没有可还原的交易周期。</Empty> : <>
            <div className={`日志-交易周期-浏览器行数-${cyclePageSize}`}>
              <div className="journal-cycle-browser-list" role="list" aria-label="交易周期">
                {visibleTradeCycles.map((cycle) => { const pnl = cyclePnlPresentation(cycle); const latestActivityTime = cycleLatestActivityTime(cycle); return <SelectableRow selected={text(selectedCycle?.cycle_id) === text(cycle.cycle_id)} type="button" role="listitem" className={text(selectedCycle?.cycle_id) === text(cycle.cycle_id) ? "selected" : ""} key={text(cycle.cycle_id)} onClick={() => setSelectedCycleId(text(cycle.cycle_id))}>
                  <span><strong>{shortId(cycle.instrument_id)}</strong><small>{accountLabel(cycle)}</small><small>{formatDate(cycle.opened_at)} → {cycle.closed_at ? formatDate(cycle.closed_at) : "打开"}</small><small>最新活动 {latestActivityTime > 0 ? formatDate(new Date(latestActivityTime).toISOString()) : "不可用"}</small></span>
                  <span><Badge value={text(cycle.status, "UNKNOWN")} display={cycleStatusLabel(cycle.status)} tone={cycleStatusTone(cycle.status)} /><strong className={pnl.tone}>{pnl.label} {pnl.value}</strong>{pnl.detail ? <small>{pnl.detail}</small> : null}</span>
                </SelectableRow>; })}
                <Paginator step={cyclePageSize} offset={cycleOffset} hasMore={cycleOffset + cyclePageSize < tradeCycles.length} onOffsetChange={(value) => { setCycleOffset(value); setSelectedCycleId(""); }} summary={<small>{cycleOffset + 1}–{Math.min(cycleOffset + cyclePageSize, tradeCycles.length)} 共 {tradeCycles.length}</small>} />
              </div>
              {selectedCycle ? <article className="journal-cycle-detail">
                <header><div><span>交易周期</span><h3>{shortId(selectedCycle.instrument_id)}</h3><p>{accountLabel(selectedCycle)} · {formatDate(selectedCycle.opened_at)} → {selectedCycle.closed_at ? formatDate(selectedCycle.closed_at) : "打开"}</p></div><ActionGroup className="page-actions"><Tag>{displayCode(text(selectedCycle.classification, "UNCLASSIFIED"))}</Tag><Badge value={text(selectedCycle.status, "UNKNOWN")} display={cycleStatusLabel(selectedCycle.status)} tone={cycleStatusTone(selectedCycle.status)} /><Badge value={text(selectedCycle.quality, "UNKNOWN")} tone={cycleQualityTone(selectedCycle.quality)} /></ActionGroup></header>
                <div className="journal-result-grid compact cycle-metrics"><span>{selectedCyclePnl?.label ?? "P/L"}<strong className={selectedCyclePnl?.tone}>{selectedCyclePnl?.value ?? "不可用"}</strong>{selectedCyclePnl?.detail ? <small>{selectedCyclePnl.detail}</small> : null}</span><span>最大投入<strong>{selectedCycle.maximum_deployed_capital == null ? "—" : formatMoney(selectedCycle.maximum_deployed_capital, selectedCycle.currency)}</strong></span><span>当前平均成本<strong>{selectedCycle.current_average_cost == null ? "—" : `${formatDecimal(selectedCycle.current_average_cost, 4)} ${text(selectedCycle.currency, "")}`}</strong></span><span>期末数量<strong>{formatDecimal(selectedCycle.ending_quantity)}</strong></span><span title={CYCLE_ACTIVITY_COUNTS_HELP}>加仓 / 减仓<strong>{cycleActivityCounts(selectedCycle)}</strong><small>交易记录</small></span></div><small className="muted">当前平均成本：剩余 FIFO 批次 · 不包含交易费用。</small>
                <CycleExcursions cycle={selectedCycle} />
                <section aria-label="交易周期活动路径"><h4>活动路径</h4>{selectedCycleTransactions.length === 0 ? <Empty>当前持久窗口中无法获取指定的活动详情。</Empty> : <div className="journal-timeline-list">{selectedCycleTransactions.map(transaction => <article key={activityKey(transaction)}>
                  <Badge value={upper(transaction.side, upper(transaction.kind))} />
                  <div><header><strong>{text(transaction.quantity)} @ {text(transaction.price)} {text(transaction.currency, "")}</strong><time>{formatDate(transaction.occurred_at)}</time></header><p>{accountLabel(transaction)}</p>
                    <InvestmentProcessEntry anchor={{ kind: "activity", provider: text(transaction.provider), account_ref: text(transaction.account_ref), provider_transaction_id: text(transaction.provider_transaction_id) }} />
                  </div>
                </article>)}</div>}</section>
                {listOf<string>(selectedCycle, "warning_codes").length > 0 ? <section><h4>数据警告</h4><div className="retro-code-list">{listOf<string>(selectedCycle, "warning_codes").map((warning) => <code key={warning}>{warning}</code>)}</div></section> : null}
              </article> : null}
            </div>
          </>}
          <CycleAdjustmentEditor cycles={tradeCycles} transactions={allTransactions} overrideRevisions={tradeCycleOverrides} onApplied={workbenchApi.refresh} />
        </Card>
      </section>

      <section id="journal-panel-notes" role="tabpanel" aria-labelledby="journal-tab-notes" hidden={journalTab !== "notes"} className="journal-panel-stack">
        <ObservationRefreshStatus />
        <PinnedObservationStatus context={researchReview} />
        <ObservationInbox
          returnTo={returnAnchor?.kind === "note" ? returnAnchor : null}
          items={researchReview.noteItems(journalTab === "notes" ? filteredExternalNotes : [])}
          sources={observationSources}
          activeSubjects={activeSubjects}
          busy={noteSyncBusy}
          syncMessage={noteSyncMessage}
          syncError={noteSyncError}
          onRefresh={() => { if (pinnedRevisionId) pinnedObservationApi.refresh(); else void refreshObservationSources(); }}
          onSelectSubject={selectSubjectContext}
          onReviewDecision={reviewNoteAsDecision}
          onManualDecision={manualNoteAsDecision}
          manualDecisionDisabled={decisionOpen || decisionBusy || noteReviewBusyId !== null}
          onDeferReview={deferNoteReview}
          analysisBusyId={noteAnalysisBusyId}
          reviewBusyId={noteReviewBusyId}
          onAnalyzeRevision={(revisionId) => { void analyzeObservation(revisionId); }}
          positionContext={(noteInstrumentId) => { if (accountsUnavailable) return <div><strong>不可用</strong><small>无法读取已保存的持仓</small></div>; if (!noteInstrumentId) return <div><strong>未核实</strong><small>尚未匹配到标准标的</small></div>; const matches = allPositions.filter((position) => text(position.instrument_id, "") === noteInstrumentId); const quantity = matches.reduce((total, position) => total + number(position.quantity), 0); return <div><strong>{matches.length ? quantity : "无持仓"}</strong><small>{matches.length ? `${matches.length} 账户持仓${matches.length === 1 ? "" : "s"}` : "当前快照中无持久持仓"}</small></div>; }}
          cyclesContext={(noteInstrumentId) => { if (workbenchScope === "notes") return <div><strong>未加载</strong><LinkButton href="#cycles">开放交易周期</LinkButton></div>; if (!noteInstrumentId) return <div><strong>未核实</strong><small>尚未匹配到标准标的</small></div>; const matches = allTradeCycles.filter((cycle) => text(cycle.instrument_id, "") === noteInstrumentId); const latest = [...matches].sort((left, right) => cycleReviewTime(right) - cycleReviewTime(left))[0]; const pnl = latest ? cyclePnlPresentation(latest) : null; return <div><strong>{matches.length} 交易周期{matches.length === 1 ? "" : "s"}</strong><small>{latest && pnl ? `${cycleStatusLabel(latest.status)} · ${pnl.label} ${pnl.value}${pnl.detail ? ` · ${pnl.detail}` : ""}` : "无持久交易周期"}</small></div>; }}
        />
      </section>

      <section id="journal-panel-reviews" role="tabpanel" aria-labelledby="journal-tab-reviews" hidden={journalTab !== "reviews"} className="journal-panel-stack">
        <Card title="复查" action={<ActionGroup className="workflow-card-actions" align="end"><ActionButton busy={behaviorReviewBusy} disabled={!workbenchReadReady} onClick={() => { void prepareWeeklyReview(); }}>预览周度复核</ActionButton>{subjectId ? <QuickLink href={`/scorecards?subject_id=${encodeURIComponent(subjectId)}`}>校准</QuickLink> : null}</ActionGroup>}>
          <div className="decision-metrics"><span>活跃队列<strong>{openReviewCount ?? "—"}</strong><small>已打开并确认</small></span><span>最新运行发现<strong>{listOf<Dict>(latestRetro, "findings").length}</strong><small>并非队列总数</small></span><span>校准缺口<strong>{scorecardGaps.length}</strong></span></div>
          <StepList items={visibleReviewSteps} busy={reviewBusy} onFollowUp={openReviewFollowUp} onTransition={(item, status) => { void transitionReviewItem(item, status); }} />
          {nextSteps.length > reviewPageSize ? <Paginator step={reviewPageSize} offset={reviewOffset} hasMore={reviewOffset + reviewPageSize < nextSteps.length} onOffsetChange={setReviewOffset} summary={<small>{reviewOffset + 1}–{Math.min(reviewOffset + reviewPageSize, nextSteps.length)} 共 {nextSteps.length} 活跃项目</small>} /> : null}
          <ErrorNote>{behaviorReviewError}</ErrorNote>
          <BehaviorActionHistory key={workbenchQuery} runs={behaviorReviewRuns} readFailed={partialFailures.includes("behavior_reviews") || Boolean(workbenchApi.error)} retry={workbenchApi.refresh} retroRuns={allRetroRuns} subjects={subjects} partialFailures={partialFailures} />
        </Card>
        <Card title="阶段复查记录" action={<Badge value={`${relatedRetro.length} 次复盘`} />}>
          <RetroActionPeriodSummary />
          <RetroReviewList runs={relatedRetro} onUpdated={workbenchApi.refresh} />
        </Card>
      </section>
    </>;
  }

  function renderReviewDialogs() {
    return <>
      <TextInputDialog
        open={reviewInput !== null}
        title={reviewInput?.kind === "resolution" ? "解决复核事项" : "更新复核截止日期"}
        description={reviewInput ? `${reviewInput.kind === "resolution" ? "此操作关闭" : "更新可选的截止日期"} “${text(reviewInput.item.title, "此复核项目")}”.` : undefined}
        label={reviewInput?.kind === "resolution" ? "判定说明" : "截止日期"}
        value={reviewInputValue}
        onChange={setReviewInputValue}
        onSubmit={submitReviewInput}
        onCancel={() => setReviewInput(null)}
        required={reviewInput?.kind === "resolution"}
        inputType={reviewInput?.kind === "due" ? "date" : "text"}
        multiline={reviewInput?.kind === "resolution"}
        helperText={reviewInput?.kind === "resolution" ? "记录这一已存事实或完成的操作以关闭该事项。" : "可选。留空以保持当前到期日期。"}
        error={reviewInputError}
        confirmLabel={reviewInput?.kind === "resolution" ? "解决项目" : "保存截止日期"}
        tone={reviewInput?.kind === "resolution" ? "warning" : "default"}
      />
      <ConfirmationDialog
        open={reviewAcknowledgement !== null}
        title="确认复核事项"
        description={reviewAcknowledgement ? `将“${text(reviewAcknowledgement.title, "这项复核")}”标为已读，保留其待处理状态。` : undefined}
        confirmLabel="确认事项"
        busy={reviewAcknowledgement ? reviewBusy === text(reviewAcknowledgement.review_item_id, "") : false}
        onConfirm={() => { if (reviewAcknowledgement) { const item = reviewAcknowledgement; setReviewAcknowledgement(null); void persistReviewItem(item, "ACKNOWLEDGED"); } }}
        onCancel={() => setReviewAcknowledgement(null)}
      >
        <div className="confirmation-facts"><span>状态变更<strong>打开 → 确认</strong></span><span>队列行为<strong>保持活跃</strong></span><p>这是一个持久且版本化的过渡。它并未解决底层源问题。</p></div>
      </ConfirmationDialog>
      <ConfirmationDialog
        open={weeklyReviewPreview !== null}
        title="创建周度复核"
        description="确认后，系统会按下方列出的时间范围分三步写入记录。"
        confirmLabel="执行三步复核"
        busy={behaviorReviewBusy}
        onConfirm={() => { void createWeeklyReview(); }}
        onCancel={() => { if (!behaviorReviewBusy) setWeeklyReviewPreview(null); }}
      >
        {weeklyReviewPreview ? <div className="confirmation-facts"><span>1 · 生成不可变的交易回溯<strong>{weeklyReviewPreview.start.slice(0, 10)} → {weeklyReviewPreview.end.slice(0, 10)}</strong></span><span>2 · 附注行为复核<strong>{subjectId ? shortId(subjectId) : "全部样本"}</strong><small>{tradeCycles.length} 加载了交易周期引用 · {decisionItems.length} 决策引用 · {reviewItems.length} 查看引用</small></span><span>3 · 准备下一周期<strong>{weeklyReviewPreview.nextStart.slice(0, 10)} → {weeklyReviewPreview.nextEnd.slice(0, 10)}</strong></span><p>{retroUnavailable || reviewItemsUnavailable ? "数据源读取不完整，行为复核将保留此限制。" : "当前可读取交易复盘和复核队列。"}</p></div> : null}
        <ErrorNote>{behaviorReviewError}</ErrorNote>
      </ConfirmationDialog>
      <ConfirmationDialog
        open={observationDefer !== null}
        title="推迟查看复核"
        description="保持此指定的观察修订待定，并设定其返回关注的时间。此记录不包含任何投资决策。"
        confirmLabel="推迟复查"
        busy={observationDeferBusy}
        onConfirm={() => { void confirmObservationDefer(); }}
        onCancel={() => { if (!observationDeferBusy) setObservationDefer(null); }}
      >
        <div className="journal-capture-form">
          <div className="confirmation-facts journal-capture-wide"><span>查看变更<strong>{observationDefer?.title ?? "—"}</strong></span></div>
          <FormField label="复查日期" required className="journal-capture-wide"><Input type="date" required value={observationDefer?.dueDate ?? ""} onChange={(event) => setObservationDefer((current) => current ? { ...current, dueDate: event.target.value } : current)} /></FormField>
        </div>
      </ConfirmationDialog>
      <ConfirmationDialog
        open={decisionOpen}
        returnFocusRef={decisionOrigin}
        wide
        cancelLabel="取消"
        closeLabel="关闭对话框"
        busyLabel="正在核对…"
        title={decisionDialogTitle(manualSourceReview, decisionSourceRevisionId)}
        description={decisionDialogDescription(manualSourceReview, priorDecision, decisionSourceRevisionId)}
        confirmLabel={decisionPending ? "重试原决策" : manualSourceReview && priorDecision ? "确认记录后续决策" : decisionDialogConfirmLabel(manualSourceReview, decisionSourceRevisionId)}
        busy={decisionBusy}
        cancelDisabled={decisionPending}
        onConfirm={() => { void saveDecision(); }}
        onCancel={() => {
          if (decisionBusy || decisionPending) return;
          if (decisionDirty) setDiscardDecision(true);
          else closeDecision();
        }}
      >
        <div className="journal-capture-form">
          <div className="confirmation-facts journal-capture-wide"><span>研究档案<strong>{text(subject.title, "未选择档案")}</strong><small>{displayCode(subject.status, "未知")}</small></span><span>交易计划<strong>{linkedDecisionPlan ? `${shortId(decisionInstrumentId)} · v${linkedDecisionPlan.version}` : "未关联确切版本"}</strong></span><span>笔记版本<strong>{decisionSourceNote || "无"}</strong></span><span>当前持仓<strong>{decisionPositions.length ? `${decisionQuantity} · ${decisionPositions.length} 条账户快照` : "当前快照中没有已存持仓记录"}</strong></span></div>
          {decisionOpen && priorDecision && priorDecision.subjectId === subjectId && <div className="journal-capture-wide">
            <FollowUpDecisionSource subjectId={priorDecision.subjectId} decisionId={priorDecision.id} firstSeenAt={priorDecision.firstSeenAt} />
          </div>}
          {decisionSourceRevisionId && <OriginalNoteDisclosure key={decisionSourceRevisionId}
            revision={decisionSourceRevisionId} scope={{ instrumentId: text(subject.primary_instrument_id, "") }}
            className="journal-capture-wide" />}
          {decisionSourceRevisionId ? <Disclosure className="journal-capture-wide" variant="code" title="核对原始版本标识"><pre>{JSON.stringify({ subject_id: subjectId, trade_plan_id: linkedDecisionPlan?.id ?? null, trade_plan_version: linkedDecisionPlan?.version ?? null, note_revision_id: decisionSourceRevisionId, supersedes_decision_id: priorDecision?.id ?? null }, null, 2)}</pre></Disclosure> : null}
          {decisionReviewPackage ? <div className="journal-capture-wide notes-review-baseline"><span className="card-kicker">与已确认观点对照</span><div className="confirmation-facts"><span>本次变化<strong>{text(decisionReviewPackage.material_change_summary, "无变更摘要可用")}</strong></span><span>当前判断<strong>{text(asDict(decisionReviewPackage.thesis).statement, "暂无生效的投资判断")}</strong></span><span>此前决策<strong>{text(asDict(decisionReviewPackage.latest_decision).title, "无前期决策")}</strong></span><span>深入复查<strong>{displayCode(asDict(decisionReviewPackage.deep_review).status, "未配置")}</strong><small>{text(asDict(decisionReviewPackage.deep_review).model, "草稿仍可查看")}</small></span><span>规则检查<strong>{listOf<string>(decisionReviewPackage, "deterministic_flags").map((item) => displayCode(item)).join(" · ") || "未检测到结构冲突"}</strong></span></div><small>Flash 和 Max 的文字均为草稿。判断、计划、持仓、监控与覆盖范围来自本地记录。</small></div> : null}
          {manualSourceReview && decisionSourceRevisionId && decisionSourceRevisionId === pinnedRevisionId && conclusionId && <NoteDecisionConclusion key={`${decisionSourceRevisionId}:${conclusionId}`} revision={decisionSourceRevisionId} journalId={conclusionId} disabled={decisionBusy || decisionPending} occupied={Boolean(decisionReason.trim())} onUse={setDecisionReason} />}
          {explicitDecisionPlan && manualPlanAvailable && !decisionPending && <label className="journal-capture-wide journal-plan-link">
            <Input type="checkbox" disabled={decisionBusy || decisionPending}
              checked={Boolean(linkedDecisionPlan)}
              onChange={event => {
                setManualPlan(event.target.checked ? { id: planId, version: planVersion } : null);
                setDecisionError(null);
              }} />
            {` 关联当前交易计划 v${planVersion}`}
          </label>}
          {explicitDecisionPlan && manualPlanChanged && !decisionPending && <div className="journal-capture-wide">
            <p>已选交易计划的版本已变化。</p>
            <Button disabled={decisionBusy} onClick={() => { setManualPlan(null); setDecisionError(null); }}>清除计划选择</Button>
          </div>}
          {manualSourceSubjectId && <PriorDecisionPicker subjectId={manualSourceSubjectId} prior={priorDecision} locked={decisionBusy || decisionPending} onChange={setPriorDecision} />}
          <FormField label="决策行动" required><Select required disabled={decisionBusy || decisionPending} value={decisionAction} onChange={(event) => setDecisionAction(event.target.value as DecisionAction)}>{DECISION_ACTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></FormField>
          <FormField label="当前情景" required><Select required disabled={decisionBusy || decisionPending} value={decisionScenario} onChange={(event) => setDecisionScenario(event.target.value as DecisionScenario)}>{DECISION_SCENARIOS.map((scenario) => <option key={scenario} value={scenario}>{{ UPSIDE: "上涨", SIDEWAYS: "横盘", PULLBACK: "回调", INVALIDATION: "失效" }[scenario]}</option>)}</Select></FormField>
          {decisionAction === "no_action" && <div className="journal-capture-wide">
            <p>可在理由中写下继续等待的依据、重新判断的条件，并按需设置复查日期。</p>
            <Button size="sm" disabled={decisionBusy || decisionPending || decisionReason.includes("重新判断条件")}
              onClick={() => { setDecisionReason(value => [value.trimEnd(), "重新判断条件（待填写）"].filter(Boolean).join("\n")); reasonField.current?.focus(); }}>添加等待条件</Button>
          </div>}
          <FormField label="决策理由" required className="journal-capture-wide"><Textarea ref={reasonField} required disabled={decisionBusy || decisionPending} value={decisionReason} onChange={(event) => { setDecisionReason(event.target.value); setDecisionError(null); }} placeholder="支撑这项决定的事实、结构或风险约束是什么？" /></FormField>
          {decisionOpen && <PriorReviewActions key={JSON.stringify([subjectId, decisionInstrumentId])} subject={subjectId} instrument={decisionInstrumentId}
            draft={decisionReason} locked={decisionBusy || decisionPending} onAppend={value => setDecisionReason(current => [current.trimEnd(), value].filter(Boolean).join("\n\n"))} />}
          {decisionOpen && <PlaybookPicker key={`playbook-${subjectId}-${decisionInstrumentId}`} instrument={decisionInstrumentId} locked={decisionBusy || decisionPending}
            applied={Boolean(decisionMethod)} onUse={(version, review) => {
            setDecisionMethod({ version, subjectId, review });
            setDecisionReason(current => [current.trimEnd(), review].filter(Boolean).join("\n\n"));
          }} onRemove={() => {
            if (!decisionMethod) return;
            const { review } = decisionMethod;
            setDecisionReason(current => {
              const separator = "\n\n";
              const bounded = separator + current + separator;
              const block = separator + review + separator;
              const start = bounded.lastIndexOf(block);
              return start < 0 ? current
                : (bounded.slice(0, start) + separator + bounded.slice(start + block.length))
                  .slice(separator.length, -separator.length);
            });
            setDecisionMethod(null);
          }} />}
          {decisionMethod && <p className="card-note journal-capture-wide">已选方法 {decisionMethod.version.title} · {decisionMethod.version.version_id}</p>}
          {decisionDraftScenarios.length ? <div className="notes-scenario-grid journal-capture-wide" aria-label="笔记情景草稿">{DECISION_SCENARIOS.map((scenario) => { const draft = decisionDraftScenarios.find((item) => upper(item.scenario) === scenario); return <article className="notes-scenario-card" key={scenario}><header><strong>{displayCode(scenario)}</strong><Badge value={upper(draft?.action, "REVIEW")} /></header><p>{text(draft?.condition, "无导入条件。")}</p></article>; })}</div> : null}
          <FormField label="复查日期" className="journal-capture-wide"><Input type="date" disabled={decisionBusy || decisionPending} value={decisionReviewDate} onChange={(event) => setDecisionReviewDate(event.target.value)} /></FormField>
          <p className="card-note journal-capture-wide">{decisionMethod ? "本次决策将固定已选经验手册版本。BossMo 情景检查仍可用于过程复查。" : decisionDialogNote(manualSourceReview, Boolean(linkedDecisionPlan), linkedDecisionPlan?.version ?? 0, decisionSourceNote)}</p>
          <ErrorNote role="alert">{decisionError}</ErrorNote>
          {decisionPending && <div className="journal-capture-wide">
            <Button disabled={decisionBusy} onClick={() => { void checkDecisionReceipt(); }}>核对原始回执</Button>
          </div>}
        </div>
      </ConfirmationDialog>
      <ConfirmationDialog open={decisionOpen && discardDecision} title="放弃决策草稿？"
        description="放弃后，本次填写的理由、情景与关联选择会丢失。"
        tone="warning" cancelLabel="继续编辑" closeLabel="关闭对话框" confirmLabel="放弃草稿"
        busy={decisionBusy} cancelDisabled={decisionPending} onCancel={() => setDiscardDecision(false)}
        onConfirm={() => { if (!decisionBusy && !decisionPending) closeDecision(); }} />
    </>;
  }

  return <ConsoleShell active="decision-workbench" pageActions={<PageActionMenu ariaLabel="日志页操作" items={[
    { id: "record-decision", primary: true, label: "记录决策", description: "沿用当前判断和交易计划资料", icon: <ClipboardPenLine aria-hidden="true" />, disabled: !selected || loading || decisionOpen, onSelect: () => { decisionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; resetDecisionDraft(); setDecisionOpen(true); } },
    { id: "refresh", label: loading ? "刷新中…" : "刷新", description: "重新读取本地记录", icon: <RefreshCw aria-hidden="true" className={loading ? "spin" : undefined} />, disabled: loading, onSelect: workbenchApi.refresh },
  ]} />}>
    <div className={`${journalStyles.root} decision-workbench`}>
        <HorizontalTabs items={journalTabs} value={journalTab} onChange={selectJournalTab} ariaLabel="日志部分" idPrefix="journal-tab" panelIdPrefix="journal-panel" />
        <ResearchChangeReview context={researchReview} subjectId={subjectId} canRecord={Boolean(selected)} onRecord={(reviewedChange, baselineId) => {
              setDecisionAction("no_action"); setDecisionScenario("SIDEWAYS");
              setDecisionReason(`复核记录变更 ${text(reviewedChange.change_id)}: ${text(reviewedChange.title)}`);
              setDecisionSourceNote(null); setDecisionSourceRevisionId(null); setDecisionSourceReview(null); setManualSourceSubjectId(null);
              setDecisionReviewPackage(null); setDecisionDraftScenarios([]);
              setPriorDecision(baselineId?.startsWith("decision_") ? { id: baselineId, subjectId } : null);
              setDecisionError(null); setDecisionOpen(true);
            }} />
        <FilterBar aria-label="日志筛选" className={journalStyles.filters}>
          {journalTab !== "notes" && journalTab !== "reviews" ? <>
            <FormField label="时间范围"><Select value={periodFilter} onChange={(event) => setPeriodFilter(event.target.value as PeriodFilter)}><option value="ALL">全部历史</option><option value="30D">近 30 天</option><option value="90D">近 90 天</option><option value="YTD">今年以来</option><option value="CUSTOM">自定义区间</option></Select></FormField>
            {periodFilter === "CUSTOM" ? <DateRange startLabel="开始日期" endLabel="结束日期" start={customPeriodStart} end={customPeriodEnd} onStartChange={setCustomPeriodStart} onEndChange={setCustomPeriodEnd} invalid={!periodWindowValid} /> : null}
            <MultiSelectAutosuggest label="账户" placeholder="所有账户" options={accountAutosuggestOptions} value={accountFilters} onChange={setAccountFilters} />
          </> : null}
          {journalTab !== "reviews" ? <MultiSelectAutosuggest label="标的" placeholder="全部标的" options={instrumentAutosuggestOptions} value={instrumentFilters} onChange={setInstrumentFilters} /> : null}
          {journalTab === "notes" ? <FormField label="搜索笔记"><Input placeholder="标题或摘要" value={notesQuery} onChange={(event) => setNotesQuery(event.target.value)} /></FormField> : null}
          {cycleScope && activeExtra === 0 && <Button size="sm" aria-expanded={moreFilters} onClick={() => setMoreFilters(!moreFilters)}>{moreFilters ? "收起筛选" : "更多筛选"}</Button>}
          {showExtra && <>
          {cycleScope ? <>
            <FormField label="完整性"><Select value={qualityFilter} onChange={(event) => setQualityFilter(event.target.value)}><option value="ALL">全部</option><option value="COMPLETE">完整</option><option value="INCOMPLETE">不完整</option></Select></FormField>
            <MultiSelectAutosuggest label="周期状态" placeholder="全部状态" options={CYCLE_STATUS_OPTIONS} value={cycleStatusFilters} onChange={(values) => setCycleStatusFilters(values as CycleStatusFilter[])} />
          </> : null}
          <MultiSelectAutosuggest label="研究档案" placeholder="所有研究档案" options={subjectAutosuggestOptions} value={subjectFilters} onChange={updateSubjectFilters} />
          {["overview", "cycles", "behavior"].includes(journalTab) ? <MultiSelectAutosuggest label="交易分类" placeholder="全部分类" options={CLASSIFICATION_OPTIONS} value={classificationFilters} onChange={(values) => setClassificationFilters(values as ActivityClassification[])} /> : null}
          </>}
          {(showExtra || accountFilters.length || instrumentFilters.length || periodFilter !== "ALL") ? <Button size="sm" onClick={() => { setNotesQuery(""); setPeriodFilter("ALL"); setAccountFilters([]); setInstrumentFilters([]); setClassificationFilters([]); setQualityFilter("ALL"); setCycleStatusFilters([]); updateSubjectFilters([]); }}>清除筛选</Button> : null}
        </FilterBar>
        {usesActivityFilters ? <p className="card-note">区间含首尾两天。成交按执行时间筛选，周期与行为按结束时间筛选，未结束周期按开始时间筛选。重建周期仍包含更早的成交。</p> : null}
        {!activeWindowValid ? <div className="inline-error" role="alert">请填写起止日期，开始日期不能晚于结束日期。</div> : null}

        {captureContextError ? <div className="inline-error" role="alert">{captureContextError}</div> : null}

        {selected ? <section className="decision-subject-hero journal-subject-context">
            <div><span>{displayCode(subject.subject_type, "研究标的")}</span><h2>{text(subject.title, "无名研究标的")}</h2><p>{text(subject.summary, "未记录稳定的研究范围。")}</p></div>
            <div className="decision-subject-meta"><Badge value={upper(subject.status)} /><strong>{shortId(subject.primary_instrument_id)}</strong></div>
          </section> : null}

          {decisionReceipt && <Card title="决策已记录">
            <p role="status">{decisionReceipt.message}</p>
            {decisionReceipt.decision && <InvestmentProcessEntry viewLabel="查看已存决策"
              anchor={{ kind: "decision", subject_id: decisionReceipt.decision.subjectId, decision_id: decisionReceipt.decision.id }} />}
            <ActionGroup>
              {decisionReceipt.execution && <LinkButton href="#execution" onClick={() => reviewRelatedFills(decisionReceipt.execution!)}>复核相关成交</LinkButton>}
              <QuickLink href="#reviews">复核结果及后续跟进</QuickLink>
            </ActionGroup>
          </Card>}
          <JournalReceiptRecovery activeMarker={recoveryMarker} onReviewFills={reviewRelatedFills}
            onObservationClosed={() => { observationApi.refresh(); pinnedObservationApi.refresh(); currentViewApi.refresh(); }} />
          {(journalTab === "execution" || (journalTab === "notes" && !pinnedRevisionId)) && <ProcessReadingSession key={journalTab} scope={readingScope} items={subjectScopeKnown ? readingItems : []}
            ready={subjectScopeKnown && navigationReady && activeWindowValid && workbenchReadReady
              && (journalTab === "notes" ? Boolean(observationData && !observationApi.loading && !observationApi.error) : !transactionsUnavailable)}
            onRestore={restoreReadingScope} onReturn={anchor => setReturnAnchor({ ...anchor })} onCheck={() => { workbenchApi.refresh(); if (journalTab === "notes") observationApi.refresh(); }} />}
          <section id="journal-panel-execution" role="tabpanel" aria-labelledby="journal-tab-execution" hidden={journalTab !== "execution"} className="journal-panel-stack">
            <ExecutionReview transactions={subjectScopeKnown && currentWorkbench ? relatedTransactions : []} annotations={activityAnnotations} decisions={decisionItems} subjectId={subjectId}
              available={subjectScopeKnown && workbenchReadReady && workbenchScope !== "notes" && activeWindowValid && !transactionsUnavailable && !timelineUnavailable && !partialFailures.includes("activity_annotations") && (workbenchApi.data?.activity_annotations_complete ?? activityAnnotations.length < 500)}
              returnTo={returnAnchor?.kind === "activity" ? returnAnchor : null} onSaved={workbenchApi.refresh} recordedDecision={executionDecision}
              onOpenSubject={openExecutionSubject} />
          </section>
          <section id="journal-panel-behavior" role="tabpanel" aria-labelledby="journal-tab-behavior" hidden={journalTab !== "behavior"} className="journal-panel-stack">
            <Card title="交易行为" action={<Badge value={text(behaviorData.algorithm_version, "UNAVAILABLE")} />}>
              <div className="journal-scope-notice"><strong>分组范围</strong><span>{subjectFilters.length ? subjectFilters.map(shortId).join(", ") : subjectId ? shortId(subjectId) : "所有标的"} · {accountFilters.length ? accountFilters.map((account_ref) => accountLabel({ account_ref })).join(", ") : "所有账户"} · {instrumentFilters.length ? instrumentFilters.map(shortId).join(", ") : "全部标的"} · {classificationFilters.length ? classificationFilters.join(", ") : "全部分类"} · {asDict(behaviorData.cohort).start ? formatDate(asDict(behaviorData.cohort).start) : selectedPeriodStart ? formatDate(selectedPeriodStart) : "所有日期"} → {asDict(behaviorData.cohort).end ? formatDate(asDict(behaviorData.cohort).end) : selectedPeriodEnd ? formatDate(selectedPeriodEnd) : "现在"}</span></div>
              {!periodWindowValid ? <ErrorNote>起始日期不得晚于结束日期。在此范围内行为仍不可用。</ErrorNote> : null}
              {periodWindowValid && <BehaviorQuestions summary={behaviorData} cycles={allTradeCycles}
                cycleActivity={(cycle, provider_transaction_id) => transactionByActivity.get(activityKey({ ...cycle, provider_transaction_id }))}
                subjects={subjects} selectedSubjects={subjectFilters.length ? subjectFilters : subjectId ? [subjectId] : []} accounts={accountFilters} method={methodFilter} apply={setMethodFilter} scope={workbenchQuery}
                ready={journalTab === "behavior" && workbenchReadReady}
                renderMetrics={value => <BehaviorPanel value={value} />} />}
            </Card>
          </section>

          {!activeWindowValid ? <Empty>更正日期范围后即可查看日志。</Empty> : scopeError || subjectChoicesMissing ? <><ErrorNote>{subjectChoicesMissing
            ? "未能核实所有已选研究档案。请重试或移除相关筛选。"
            : "暂时无法读取这部分日志，请重试。"}</ErrorNote><ActionButton onClick={workbenchApi.refresh}>重新读取日志</ActionButton></> : <DataBoundary loading={loading || (needsSubjectChoices && !error)} error={workbenchApi.data && !needsSubjectChoices ? null : error}>
      {error && workbenchApi.data && <ErrorNote>{error} · 显示最后加载的上下文，在记录决策前请重新尝试。</ErrorNote>}
          {renderJournalPanels()}
        {partialFailures.length ? <div id="decision-context-status" className="inline-error">已存记录不完整： {partialFailures.map(code => displayCode(code)).join("、")}. 可用部分仍可阅读，在操作前请重新尝试以获取缺失的上下文。</div> : null}
        {renderReviewDialogs()}
      </DataBoundary>}
    </div>
  </ConsoleShell>;
}
