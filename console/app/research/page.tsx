"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { ActionGroup, ActionButton, Badge, Card, DataBoundary, ErrorNote, Empty, PageActionMenu, formatDate, shortId, Button, SelectableRow } from "../components/ui";
import { ConsoleShell } from "../components/console-shell";
import { getJson, listOf, postApi, useApi } from "../lib/api";
import { useAgentPageContext } from "../lib/agent-page-context";
import { notifyConsole } from "../lib/notifications";
import { observationResearchSeed, type ObservationResearchDraft } from "../lib/observation-research-draft";
import { clearNoteThesisDraft } from "../lib/note-thesis-draft";
import { ObservationResearchSource } from "./observation-research-source";
import { asObject as asDict, textDash as text } from "../lib/coerce";
import { EntityBrowser } from "../components/entity-browser";
import { confirmResearchDraftDiscard } from "../lib/research-draft-guard";
import { ResearchWriteRejected } from "./use-thesis-proposal";
import { type Dict, type SubjectDraft, EMPTY_SUBJECT_DRAFT, type SubjectAggregate, isNoteDraftSubject, subjectSearchText, stateData, stateError, assertEnvelopeSuccess, splitList, SUBJECT_STATUSES, optionLabel, RESEARCH_PAGE_SIZE } from "./research-library";
import { SubjectEditor, useSubjectChanges } from "./subject-editor";
import { ResearchSubjectDetail } from "./subject-detail";

export default function ResearchPage() {
  const result = useApi<Dict>("/api/research?scope=library");
  const monitorResult = useApi<Dict>("/api/monitors?run_limit=1&event_limit=1");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [subjectEditor, setSubjectEditor] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState<SubjectDraft>(EMPTY_SUBJECT_DRAFT);
  const subjectEditorTouchedRef = useRef(false);
  const [subjectEditorError, setSubjectEditorError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [observationRevisionId, setObservationRevisionId] = useState<string | null>(null);
  const [creationKey, setCreationKey] = useState<string | null>(null);
  const [creationMissing, setCreationMissing] = useState(false);
  const [checkingCreation, setCheckingCreation] = useState(false);
  const creationLock = useRef(false);
  const creationRequest = useRef<Dict | null>(null);
  const changes = useSubjectChanges(subjectEditor, subjectDraft, () => {
    setSubjectEditor(false);
    if (creationKey) setCreationMissing(false);
  });
  function creationSlot() {
    const revision = new URL(window.location.href).searchParams.get("note_revision_id");
    return `trading-partner:subject-create:${revision ?? "library"}`;
  }
  const observationRoute = `/api/observations/${encodeURIComponent(observationRevisionId ?? "")}/research-draft`;
  const observationRead = useApi<Dict>(observationRoute, { enabled: observationRevisionId !== null });
  const observation = observationRead.dataRoute === observationRoute ? observationRead.data : null;
  const { seed: observationSeed, error: observationError } = useMemo(() => {
    if (!observation) return { seed: null, error: null };
    const draft = asDict(observation.data ?? observation) as ObservationResearchDraft;
    if (asDict(draft.source).note_revision_id !== observationRevisionId) {
      return { seed: null, error: "Research source revision did not match the requested Observation revision." };
    }
    try { return { seed: observationResearchSeed(draft), error: null }; }
    catch { return { seed: null, error: "The saved Observation revision could not be read." }; }
  }, [observation, observationRevisionId]);
  const observationSeedError = observationRead.error ?? observationError;
  const noteReadBlocked = Boolean(observationRevisionId && (observationRead.loading || observationSeedError));
  const [autoOpenSeedSubjectId, setAutoOpenSeedSubjectId] = useState<string | null>(null);
  const [editingNoteSubjectId, setEditingNoteSubjectId] = useState<string | null>(null);
  const [noteThesisRequested, setNoteThesisRequested] = useState(false);
  const [noteThesisResumeId, setNoteThesisResumeId] = useState<string | null>(null);
  useEffect(() => {
    try {
      const key = sessionStorage.getItem(creationSlot());
      if (key && /^console-subject-create-[0-9a-f]{32}$/u.test(key)) setCreationKey(key);
    } catch { /* A same-page recovery remains available. */ }
    const url = new URL(window.location.href);
    const revisionId = url.searchParams.get("note_revision_id")?.trim() ?? "";
    if (revisionId) {
      setObservationRevisionId(revisionId);
      const resumeId = url.searchParams.get("draft_subject");
      setNoteThesisResumeId(resumeId);
      setNoteThesisRequested(url.searchParams.get("draft") === "thesis" || Boolean(resumeId));
      return;
    }
    if (url.searchParams.get("create") !== "observation") return;
    const instrumentId = url.searchParams.get("instrument_id")?.trim() ?? "";
    if (!instrumentId) return;
    const sourceTitle = url.searchParams.get("title")?.trim() || shortId(instrumentId);
    const symbol = shortId(instrumentId);
    setSubjectDraft({
      subjectType: instrumentId.startsWith("equity:") ? "company" : "theme",
      title: `${sourceTitle} Research`,
      summary: `Research ${symbol} fundamentals, catalysts, valuation, market structure, and evolving external observations.`,
      instrument: instrumentId,
      tags: `${symbol.toLowerCase()}, observation_source`,
      linkedSubjectIds: "",
    });
    subjectEditorTouchedRef.current = false;
    setSubjectEditorError(null);
    setSubjectEditor(true);
    url.searchParams.delete("create");
    url.searchParams.delete("instrument_id");
    url.searchParams.delete("title");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (!observationSeed || subjectEditorTouchedRef.current
      || new URL(window.location.href).searchParams.get("create") !== "observation") return;
    setSubjectDraft(observationSeed.subject);
    setSubjectEditorError(null);
    setSubjectEditor(true);
  }, [observationSeed]);
  useAgentPageContext({ surface: "research", selected_subject_id: selectedSubjectId });
  const items = useMemo(() => listOf<SubjectAggregate>(result.data, "subjects"), [result.data]);
  const noteInstrument = observationSeed?.source.coverage === "FULL" ? observationSeed.source.instrument_id : null;
  const noteSubjects = useMemo(() => noteThesisRequested && noteInstrument ? items.flatMap(({ subject }) =>
    typeof subject?.subject_id === "string" && isNoteDraftSubject(subject, noteInstrument)
      ? [subject] : [],
  ) : [], [items, noteThesisRequested, noteInstrument]);
  const resumeSubject = noteThesisResumeId
    ? noteSubjects.find(subject => subject.subject_id === noteThesisResumeId) : null;
  const resumeUnavailable = Boolean(noteThesisRequested && noteThesisResumeId && noteInstrument
    && Array.isArray(result.data?.subjects) && !result.loading && !result.error && !resumeSubject);
  const openNoteThesisFor = useCallback((subjectId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("draft");
    url.searchParams.set("draft_subject", subjectId);
    if (url.searchParams.has("subject_id")) url.searchParams.set("subject_id", subjectId);
    for (const key of ["decision_id", "revision_id", "question_id", "question_version",
      "plan_id", "compare_plan_version", "changes_baseline", "change_id", "changes_offset"]) url.searchParams.delete(key);
    url.hash = `subject-${subjectId}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    setSelectedSubjectId(subjectId);
    setStatus("ALL");
    setAutoOpenSeedSubjectId(subjectId);
    setNoteThesisRequested(false);
  }, []);
  useEffect(() => {
    if (creationKey || !noteThesisRequested || noteReadBlocked || !noteInstrument || !observationSeed
      || !Array.isArray(result.data?.subjects) || result.loading || result.error) return;
    if (resumeSubject) {
      openNoteThesisFor(text(resumeSubject.subject_id));
    } else if (noteThesisResumeId) {
      return;
    } else if (noteSubjects.length === 1) {
      openNoteThesisFor(text(noteSubjects[0].subject_id));
    } else if (noteSubjects.length === 0) {
      setSubjectDraft(observationSeed.subject);
      setSubjectEditor(true);
      setNoteThesisRequested(false);
    }
  }, [creationKey, noteThesisRequested, noteThesisResumeId, resumeSubject, noteInstrument, noteReadBlocked, observationSeed, result.data, result.loading, result.error, noteSubjects, openNoteThesisFor]);
  function stopNoteThesisRequest() {
    const url = new URL(window.location.href);
    if (noteThesisResumeId && observationRevisionId) clearNoteThesisDraft(noteThesisResumeId, observationRevisionId);
    url.searchParams.delete("draft");
    url.searchParams.delete("draft_subject");
    window.history.replaceState(null, "", url);
    setNoteThesisResumeId(null);
    setNoteThesisRequested(false);
    setAutoOpenSeedSubjectId(null);
  }
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = useMemo(() => items.filter((item) => { const researchSubject = item.subject ?? {}; const matchesStatus = status === "ALL" || text(researchSubject.status).toUpperCase() === status; return matchesStatus && (!normalizedQuery || subjectSearchText(item).includes(normalizedQuery)); }), [items, normalizedQuery, status]);
  const selected = items.find((item) => String(item.subject?.subject_id) === selectedSubjectId) ?? null;
  const detailRoute = `/api/research?scope=subject&subject_id=${encodeURIComponent(selectedSubjectId ?? "")}`;
  const detailResult = useApi<Dict>(detailRoute, {
    enabled: !noteThesisRequested && (selected !== null || editingNoteSubjectId !== null),
  });
  const detailData = detailResult.dataRoute === detailRoute ? detailResult.data : null;
  const detail = listOf<SubjectAggregate>(detailData, "subjects")
    .find((item) => item.subject?.subject_id === selectedSubjectId);
  const detailState = detail ? stateData(detail) : null;
  const rawDetailSubject = detailState?.subject;
  const detailSubject = rawDetailSubject === undefined ? undefined : asDict(rawDetailSubject);
  const mismatchedDetail = detailSubject !== undefined && detailSubject.subject_id !== selectedSubjectId;
  const [lastVerifiedDetail, setLastVerifiedDetail] = useState<SubjectAggregate | null>(null);
  useEffect(() => {
    if (detail?.state && detailSubject?.subject_id === selectedSubjectId && selectedSubjectId !== null) {
      setLastVerifiedDetail({ ...detail, subject: detailSubject });
    }
  }, [detail, rawDetailSubject, selectedSubjectId]);
  const selectedDetail = selected && detail?.state && !mismatchedDetail
    ? { ...selected, subject: detailSubject ?? selected.subject, state: detail.state } : null;
  const openingNoteDraft = autoOpenSeedSubjectId === selectedSubjectId && selectedSubjectId !== null;
  const noteDraftScopeChanged = openingNoteDraft && !noteReadBlocked && detailSubject !== undefined
    && !isNoteDraftSubject(detailSubject, noteInstrument);
  const noteDraftReadError = observationSeed && detail && detailSubject === undefined
    ? stateError(detail.state) ?? "The selected Research Subject could not be verified."
    : null;
  const detailError = detailResult.error ?? noteDraftReadError ?? (
    selected && detailData && (!detail || mismatchedDetail) && !detailResult.loading
      ? "Research state does not match the selected Subject. Refresh to retry." : null
  );
  const retainedDetail = !openingNoteDraft && ((observationSeed && selected) || editingNoteSubjectId === selectedSubjectId)
    && lastVerifiedDetail?.subject?.subject_id === selectedSubjectId ? lastVerifiedDetail : null;
  const subjectMissingFromLibrary = Boolean(!selected && retainedDetail);
  const visibleDetail = (!selected || detailSubject === undefined || mismatchedDetail) && retainedDetail
    ? retainedDetail : selectedDetail;
  const subjectReadError = detailError ?? (subjectMissingFromLibrary
    ? "The selected Research Subject is missing from the latest Library results. Refresh Research to verify it."
    : detailResult.loading ? "Checking Research Detail." : null);
  const refreshResearch = useCallback(() => {
    result.refresh();
    detailResult.refresh();
  }, [result.refresh, detailResult.refresh]);

  function selectSubject(subjectId: string) {
    if (selectedSubjectId !== subjectId && !confirmResearchDraftDiscard(changes.guard)) return false;
    if (noteThesisRequested) {
      if (!noteSubjects.some(subject => subject.subject_id === subjectId)) return false;
      openNoteThesisFor(subjectId);
      return;
    }
    const url = new URL(window.location.href);
    // Initial hash restoration retains the exact review context. A real switch
    // clears it before children mount or EntityBrowser writes the new hash.
    if (selectedSubjectId !== null && selectedSubjectId !== subjectId) {
      if (url.searchParams.get("draft_subject") === selectedSubjectId) {
        if (observationRevisionId) clearNoteThesisDraft(selectedSubjectId, observationRevisionId);
        url.searchParams.delete("draft_subject");
        setAutoOpenSeedSubjectId(null);
      }
      url.searchParams.delete("changes_baseline");
      url.searchParams.delete("change_id");
      url.searchParams.delete("changes_offset");
      for (const key of ["decision_id", "revision_id", "question_id", "question_version", "plan_id", "compare_plan_version"]) url.searchParams.delete(key);
    }
    setSelectedSubjectId(subjectId);
    if (url.searchParams.has("subject_id")) url.searchParams.set("subject_id", subjectId);
    url.hash = `subject-${subjectId}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function clearSubjectFilters() {
    setQuery("");
    setStatus("ALL");
  }

  async function write(toolName: string, request: Dict, confirmation?: string): Promise<Dict> {
    setWriting(true);
    setWriteError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: toolName, arguments: { request }, confirmation });
      const envelope = assertEnvelopeSuccess(response);
      if (request.operation !== "thesis_revision") notifyConsole({ title: "研究资料已更新", message: "正在刷新本地记录。", tone: "success" });
      return envelope;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Local write failed";
      if (request.operation !== "thesis_revision") setWriteError(message);
      throw cause;
    } finally {
      setWriting(false);
    }
  }

  function finishSubjectCreation(receipt: Dict, instrument: unknown) {
    const createdId = receipt.case_id;
    if (typeof createdId !== "string" || !createdId.startsWith("case_")) {
      throw new Error("Research Subject receipt could not be verified.");
    }
    try { sessionStorage.removeItem(creationSlot()); } catch { /* Storage can be unavailable. */ }
    setCreationKey(null);
    setCreationMissing(false);
    creationRequest.current = null;
    setQuery("");
    const url = new URL(window.location.href);
    url.hash = `subject-${createdId}`;
    for (const key of ["create", "draft", "instrument_id", "title"]) url.searchParams.delete(key);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if ((observationSeed?.ready || observationSeed?.source.coverage === "FULL")
      && observationSeed.source.instrument_id === instrument) {
      openNoteThesisFor(createdId);
    } else {
      setStatus("DRAFT");
      setSelectedSubjectId(createdId);
    }
    setSubjectEditor(false);
    subjectEditorTouchedRef.current = false;
    setSubjectEditorError(null);
    setWriteError(null);
    setSubjectDraft(EMPTY_SUBJECT_DRAFT);
    refreshResearch();
  }

  async function checkSubjectCreation() {
    if (!creationKey || creationLock.current) return;
    creationLock.current = true;
    setCheckingCreation(true);
    setCreationMissing(false);
    setSubjectEditorError(null);
    try {
      const result = asDict(await getJson(`/api/research/subject-creation-receipt?key=${encodeURIComponent(creationKey)}`));
      if (result.key !== creationKey) throw new Error("Receipt scope changed.");
      if (result.receipt === null) {
        setCreationMissing(true);
        if (!creationRequest.current && !subjectEditor) {
          if (observationSeed) setSubjectDraft(observationSeed.subject);
          setSubjectEditor(true);
        }
      }
      else {
        const receipt = asDict(result.receipt);
        finishSubjectCreation(receipt, receipt.primary_instrument_id);
      }
    } catch { setSubjectEditorError("Could not check the saved Research Subject. Try checking again."); }
    finally { creationLock.current = false; setCheckingCreation(false); }
  }

  async function createSubject() {
    if (creationLock.current || (creationKey && !creationMissing)) return;
    setSubjectEditorError(null);
    let request = creationRequest.current;
    if (!request) {
      const title = subjectDraft.title.trim();
      const summary = subjectDraft.summary.trim();
      const instrument = subjectDraft.instrument.trim();
      if (!title || !summary) { setSubjectEditorError("请填写标题和摘要。"); return; }
      if ((subjectDraft.subjectType === "company" || subjectDraft.subjectType === "catalyst") && !instrument) { setSubjectEditorError("此类档案需要主要标的代码。"); return; }
      if (!confirmResearchDraftDiscard(changes.guard)) return;
      const random = crypto.getRandomValues(new Uint8Array(16));
      const key = creationKey ?? `console-subject-create-${Array.from(random, byte => byte.toString(16).padStart(2, "0")).join("")}`;
      request = { operation: "create", case_type: subjectDraft.subjectType, title, summary, primary_instrument_id: instrument || null, topic_tags: splitList(subjectDraft.tags), linked_case_ids: splitList(subjectDraft.linkedSubjectIds), confirmed_by: "user", idempotency_key: key };
      creationRequest.current = request;
    }
    const key = String(request.idempotency_key);
    creationLock.current = true;
    setCreationKey(key);
    setCreationMissing(false);
    try { sessionStorage.setItem(creationSlot(), key); } catch { /* The request remains available in memory. */ }
    try {
      const response = await write("investment_case_manage", request, "investment_case_manage");
      finishSubjectCreation(asDict(response.data), request.primary_instrument_id);
    } catch (cause) {
      if (!creationKey && cause instanceof ResearchWriteRejected) {
        try { sessionStorage.removeItem(creationSlot()); } catch { /* Storage can be unavailable. */ }
        setCreationKey(null);
        creationRequest.current = null;
        setSubjectEditorError(cause.message);
      } else setSubjectEditorError("Save outcome is unconfirmed. Check the original Research Subject request.");
    } finally { creationLock.current = false; }
  }

  return (
    <ConsoleShell active="research" pageActions={<PageActionMenu ariaLabel="Research Page Actions" items={[
      { id: "create", primary: true, label: subjectEditor ? "关闭新建" : "新建研究档案", description: "打开研究档案编辑器", icon: <Plus aria-hidden="true" />, disabled: creationKey !== null, onSelect: () => { if (subjectEditor) { changes.cancel(); return; } if (noteThesisRequested) stopNoteThesisRequest(); subjectEditorTouchedRef.current = true; setSubjectDraft(EMPTY_SUBJECT_DRAFT); setSubjectEditorError(null); setSubjectEditor((value) => !value); } },
      { id: "refresh", label: result.loading || detailResult.loading ? "刷新中…" : "刷新", description: "重新读取本地研究资料", icon: <RefreshCw aria-hidden="true" className={result.loading || detailResult.loading ? "spin" : undefined} />, disabled: result.loading || detailResult.loading, onSelect: () => { refreshResearch(); if (editingNoteSubjectId !== null) observationRead.refresh(); } },
    ]} />}>
      <DataBoundary loading={result.loading && result.data === null} error={result.data ? null : result.error}>
        {result.data && result.error ? <ErrorNote role="alert">Refresh failed; the last loaded view and your draft are preserved. {result.error}</ErrorNote> : null}
        <div className="research-page">
          {changes.dialog}
          <div className="research-master-detail">
            <aside className="research-index" aria-label="档案列表">
              <Card className="research-index-card">
                {writeError && <div className="inline-error research-library-feedback" role="alert">{writeError}</div>}
                {items.some((item) => item.summary?.available === false) ? <ErrorNote>部分判断摘要暂时不可用。请打开档案核对当前状态。</ErrorNote> : null}
                <EntityBrowser
                  clearLabel="清除筛选"
                  items={items}
                  filteredItems={filtered}
                  selectedId={selectedSubjectId}
                  getId={(item) => String(item.subject?.subject_id ?? "")}
                  onSelect={selectSubject}
                  autoSelect={!creationKey && !noteThesisRequested && !openingNoteDraft && !subjectMissingFromLibrary}
                  onClearSelection={() => { if (confirmResearchDraftDiscard(changes.guard)) setSelectedSubjectId(null); }}
                  hashToId={(hash) => hash.match(/^#subject-(case_.+)$/)?.[1] ?? hash.match(/^#case-(case_.+)$/)?.[1] ?? new URLSearchParams(window.location.search).get("subject_id")}
                  search={{ value: query, onChange: setQuery, label: "搜索档案", placeholder: "标题、标的、标签或判断", ariaLabel: "搜索研究档案" }}
                  status={{ value: status, onChange: setStatus, label: "档案状态", ariaLabel: "筛选档案状态", options: [{ value: "ALL", label: "全部（含已归档）" }, ...SUBJECT_STATUSES.map((value) => ({ value: value.toUpperCase(), label: optionLabel(value) }))] }}
                  onClearFilters={clearSubjectFilters}
                  clearDisabled={!query && status === "ALL"}
                  filteredNotice={<div className="entity-filter-notice" role="status"><span>当前档案不在筛选结果内。</span><Button type="button" onClick={clearSubjectFilters}>显示当前档案</Button></div>}
                  resultLabel={(count) => <><strong>{count}</strong> 个档案</>}
                  emptyMessage={<Empty>还没有研究档案。</Empty>}
                  noMatchesMessage={<Empty>没有符合筛选条件的档案。</Empty>}
                  listAriaLabel="筛选后的研究档案"
                  previousAriaLabel="上一组研究档案"
                  nextAriaLabel="下一组研究档案"
                  rangeAriaLabel={(start, end, total) => `第 ${start}–${end} 项，共 ${total} 个档案`}
                  responsivePageSize={RESEARCH_PAGE_SIZE}
                  showRange={false}
                  hashKey="subject"
                  renderItem={(item, isSelected, select) => {
                    const researchSubject = item.subject ?? {};
                    const subjectId = String(researchSubject.subject_id ?? "");
                    const state = stateData(item) ?? {};
                    const thesisCount = item.summary ? item.summary.thesis_count ?? "—" : listOf<Dict>(state, "theses").length;
                    return <SelectableRow type="button" role="option" selected={isSelected} aria-selected={isSelected} disabled={noteThesisRequested && !noteSubjects.some(subject => subject.subject_id === subjectId)} id={`research-subject-${subjectId}`} className={`research-index-item ${isSelected ? "selected" : ""}`} onClick={() => select(subjectId)} key={subjectId}><span className="research-index-status"><Badge value={text(researchSubject.status, "UNKNOWN")} display={optionLabel(text(researchSubject.status, "未知").toLowerCase())} /></span><strong>{text(researchSubject.title, "Unnamed Research Subject")}</strong><small>{shortId(researchSubject.primary_instrument_id)} · {thesisCount} 条判断</small><time>{formatDate(researchSubject.updated_at)}</time></SelectableRow>;
                  }}
                />
              </Card>
            </aside>
            {creationKey && (!creationMissing || creationRequest.current) ? <Card title="档案保存结果">
              <ErrorNote role="alert">{subjectEditorError}</ErrorNote>
              {creationMissing && <p>暂时未查到本次请求对应的档案。</p>}
              <ActionGroup>
                <ActionButton busy={checkingCreation} disabled={writing || noteReadBlocked} onClick={() => { void checkSubjectCreation(); }}>核对档案保存结果</ActionButton>
                {creationMissing && <Button onClick={() => { void createSubject(); }}>重试原请求</Button>}
              </ActionGroup>
            </Card> : subjectEditor && <SubjectEditor library={items} draft={subjectDraft} editing={false} busy={writing} error={subjectEditorError} onChange={(next) => { changes.touch(); subjectEditorTouchedRef.current = true; setSubjectDraft(next); }} onCancel={changes.cancel} onSave={() => { void createSubject(); }} />}
            {subjectEditor && observationSeed ? <ObservationResearchSource seed={observationSeed} subjectInstrumentId={subjectDraft.instrument} thesisEditorOpen={false} planEditorOpen={false} actionsDisabled onUseThesis={() => undefined} onUsePlan={() => undefined} /> : null}
            <main className="research-detail" aria-live="polite">
              {observationRevisionId && observationRead.loading ? <Card className="research-observation-source-loading" kicker="审阅来源" title="读取笔记版本"><p className="card-note">正在读取指定的笔记版本…</p></Card> : null}
              {!observationRead.loading && observationSeedError ? <ErrorNote role="alert">{observationSeedError} <Button onClick={observationRead.refresh}>重试读取原笔记</Button></ErrorNote> : null}
              {noteThesisRequested ? <>
                {observationSeed && !noteInstrument && <ErrorNote role="alert">Drafting from a note requires a full revision and an exact Instrument.</ErrorNote>}
                {result.error && <ErrorNote role="alert">Research Subjects could not be read. <Button onClick={result.refresh}>重新读取档案列表</Button></ErrorNote>}
                {resumeUnavailable &&
                  <ErrorNote role="alert">The previous draft’s Research Subject is no longer available for this note. <Button onClick={stopNoteThesisRequest}>返回档案列表</Button></ErrorNote>}
                {(!noteThesisResumeId ? noteSubjects.length > 1 : resumeUnavailable && noteSubjects.length > 0) && <Card title="选择研究档案">
                  {!noteThesisResumeId && <p>这篇笔记的标的对应多个档案，请选择要继续的档案。</p>}
                  <ActionGroup>{noteSubjects.map(subject => <Button key={text(subject.subject_id)}
                    onClick={() => openNoteThesisFor(text(subject.subject_id))}>
                    {text(subject.title)} · {optionLabel(text(subject.status, "").toLowerCase())}
                  </Button>)}</ActionGroup>
                </Card>}
              </> : selected || retainedDetail ? <>
                {subjectMissingFromLibrary ? <ErrorNote role="alert">{subjectReadError} <Button type="button" onClick={refreshResearch}>重新读取档案列表</Button></ErrorNote>
                  : detailError ? <ErrorNote role="alert">{detailError} <Button type="button" onClick={detailResult.refresh}>重新读取档案详情</Button></ErrorNote> : null}
                {openingNoteDraft && (detailError || noteDraftScopeChanged) && <ObservationResearchSource
                  seed={observationSeed} subjectInstrumentId={noteInstrument ?? ""} thesisEditorOpen={false}
                  planEditorOpen={false} actionsDisabled onUseThesis={() => undefined} onUsePlan={() => undefined}
                />}
                <DataBoundary loading={!visibleDetail && detailResult.loading} error={null}>
                  {noteDraftScopeChanged ? <ErrorNote role="alert">
                    The selected Research Subject has changed and is no longer eligible for this note.
                    <Button onClick={refreshResearch}>重新读取档案详情</Button>
                    <Button onClick={stopNoteThesisRequest}>返回档案列表</Button>
                  </ErrorNote> : visibleDetail && !(openingNoteDraft && (subjectReadError || noteReadBlocked)) ? <ResearchSubjectDetail library={items} key={selectedSubjectId} item={visibleDetail} monitorData={monitorResult.data} monitorLoading={monitorResult.loading} onSelectSubject={selectSubject} onRefresh={refreshResearch} onWrite={write} busy={writing} observationSeed={subjectEditor ? null : observationSeed} autoOpenSeedThesis={openingNoteDraft} onSeedThesisOpened={() => setAutoOpenSeedSubjectId(null)} onNoteThesisEditingChange={setEditingNoteSubjectId} subjectReadError={subjectReadError} noteReadBlocked={noteReadBlocked} /> : null}
                </DataBoundary>
              </> : <Empty>从上方选择研究档案。</Empty>}
            </main>
          </div>
          {monitorResult.error && <div className="inline-error">Failed to read linked Monitors: {monitorResult.error}. The Research Subject remains available for viewing and editing.</div>}
        </div>
      </DataBoundary>
    </ConsoleShell>
  );
}
