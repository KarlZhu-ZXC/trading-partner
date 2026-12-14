"use client";

import { displayCode } from "../lib/display-code";
import { parseSourceRef, sourceKey, type SourceReadRef } from "../lib/research-source-reader";

import { useEffect, useMemo, useState } from "react";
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
  Input,
  Select,
  Textarea,
  TextLink,
  formatDate,
} from "../components/ui";
import { ProspectiveQuestion } from "./prospective-question";
import { EvidenceSourceReader } from "./evidence-source-reader";
import { getJson, useApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { offerQuestionResearch, type PreparedQuestionResearch } from "../lib/question-research";
import { asObject, textDash as text } from "../lib/coerce";
import { applyResearchQuestionTemplate, forecastReminder, getResearchQuestionTemplate, hasProbabilityTerms, probabilityAnswer, RESEARCH_QUESTION_TEMPLATES } from "../lib/research-question-templates";

type Dict = Record<string, unknown>;

type EvidenceSource = {
  source: SourceReadRef;
  title: string;
  fact_at: string | null;
  recorded_at: string | null;
  origin: string;
  warning_codes: string[];
};

type Decision = { decision_id: string; decided_at: string; title: string };

type EvidenceLinks = {
  sources: EvidenceSource[];
  targets?: Array<{ thesis_revision_id: string; assumption_id: string; statement: string }>;
  sources_has_more: boolean;
  decisions: Decision[];
  as_of: string;
  coverage: { sources: string };
  question_history: QuestionHistory[];
};

type QuestionHistory = {
  candidate_id: string;
  question_id: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  action: string;
  payload: Dict;
};

type Question = {
  question_id: string;
  subject_id?: string;
  text: string;
  status: string;
  version: number;
  evidence_requirements: string[];
  due_at: string | null;
  progress_note: string | null;
  source_refs: SourceReadRef[];
  decision_ids: string[];
  answer_summary?: string | null;
  answered_at?: string | null;
  closed_reason?: string | null;
  asked_at?: string | null;
};

type QuestionMode = "create" | "update_research" | "answer" | "link_decision" | "close";

export type QuestionReference = { questionId: string; version: number | null };

type QuestionDraft = {
  mode: QuestionMode;
  questionId: string | null;
  expectedVersion: number | null;
  templateId: string;
  text: string;
  evidenceRequirements: string;
  dueAt: string;
  savedReminder?: { date: string; instant: string };
  progressNote: string;
  answerSummary: string;
  probabilityOutcome: string;
  outcomeObservedAt: string;
  closedReason: string;
  sourceKeys: string[];
  decisionIds: string[];
  criteriaMet: boolean;
  attemptKey: string;
  submittedFingerprint?: string;
};

type Props = {
  subjectId: string;
  questions: Dict[];
  onWrite: (toolName: string, request: Dict, confirmation?: string) => Promise<Dict>;
  onRefresh: () => void;
  busy: boolean;
  reference?: QuestionReference | null;
  linksRead?: import("./evidence-impact-panel").SharedEvidenceLinksRead;
};

function attemptKey(prefix: string, subjectId: string): string {
  return `console-${prefix}-${subjectId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function questionFrom(value: Dict, subjectId: string): Question {
  return {
    question_id: text(value.question_id, ""),
    subject_id: text(value.subject_id, subjectId),
    text: text(value.text, "未命名的研究问题"),
    status: text(value.status, "OPEN").toUpperCase(),
    version: typeof value.version === "number" ? value.version : 1,
    evidence_requirements: Array.isArray(value.evidence_requirements) ? value.evidence_requirements.filter((item): item is string => typeof item === "string") : [],
    due_at: typeof value.due_at === "string" ? value.due_at : null,
    progress_note: typeof value.progress_note === "string" ? value.progress_note : null,
    source_refs: Array.isArray(value.source_refs) ? value.source_refs.map(parseSourceRef).filter((item): item is SourceReadRef => item !== null) : [],
    decision_ids: Array.isArray(value.decision_ids) ? value.decision_ids.filter((item): item is string => typeof item === "string") : [],
    answer_summary: typeof value.answer_summary === "string" ? value.answer_summary : null,
    answered_at: typeof value.answered_at === "string" ? value.answered_at : null,
    closed_reason: typeof value.closed_without_answer_reason === "string" ? value.closed_without_answer_reason : null,
    asked_at: typeof value.asked_at === "string" ? value.asked_at : null,
  };
}

function normalizeSnapshot(value: unknown): EvidenceLinks {
  const data = asObject(asObject(value).data);
  return {
    as_of: text(data.as_of, ""),
    sources: Array.isArray(data.sources) ? data.sources.map((item) => {
      const sourceItem = asObject(item);
      return {
        source: parseSourceRef(sourceItem.source) ?? { kind: "EVIDENCE", source_id: "" },
        title: text(sourceItem.title, "无标题来源"),
        fact_at: typeof sourceItem.fact_at === "string" ? sourceItem.fact_at : null,
        recorded_at: typeof sourceItem.recorded_at === "string" ? sourceItem.recorded_at : null,
        origin: text(sourceItem.origin, "未知来源"),
        warning_codes: Array.isArray(sourceItem.warning_codes) ? sourceItem.warning_codes.filter((code): code is string => typeof code === "string") : [],
      };
    }).filter((item) => item.source.source_id) : [],
    sources_has_more: data.sources_has_more === true,
    targets: Array.isArray(data.targets) ? data.targets as EvidenceLinks["targets"] : [],
    decisions: Array.isArray(data.decisions) ? data.decisions.map((item) => {
      const decision = asObject(item);
      return { decision_id: text(decision.decision_id, ""), decided_at: text(decision.decided_at, ""), title: text(decision.title, "无标题 决策") };
    }).filter((item) => item.decision_id) : [],
    coverage: { sources: text(asObject(data.coverage).sources, "UNKNOWN") },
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
  };
}

function historicalSource(ref: SourceReadRef): EvidenceSource {
  return { source: ref, title: "历史来源与此问题相关联", fact_at: null, recorded_at: null, origin: "历史不可变参考", warning_codes: ["SOURCE_UNAVAILABLE"] };
}

function toDateInput(value: string | null): string {
  if (!value) return "";
  return value.slice(0, 10);
}

function toDueAt(draft: QuestionDraft, forecast: ReturnType<typeof forecastReminder>): string | null {
  if (!draft.dueAt) return null;
  if (draft.savedReminder?.date === draft.dueAt) return draft.savedReminder.instant;
  if (forecast?.date === draft.dueAt) return forecast.cutoff;
  return `${draft.dueAt}T23:59:59Z`;
}

function emptyDraft(subjectId: string): QuestionDraft {
  return { mode: "create", questionId: null, expectedVersion: null, templateId: "", text: "", evidenceRequirements: "", dueAt: "", progressNote: "", answerSummary: "", probabilityOutcome: "", outcomeObservedAt: "", closedReason: "", sourceKeys: [], decisionIds: [], criteriaMet: false, attemptKey: attemptKey("open-question", subjectId) };
}

function historyReferences(payload: Dict): string {
  const refs = Array.isArray(payload.source_refs) ? payload.source_refs.map(parseSourceRef).filter((item): item is SourceReadRef => item !== null).map((item) => `${item.kind}:${item.source_id}`) : [];
  const decisions = Array.isArray(payload.decision_ids) ? payload.decision_ids.filter((item): item is string => typeof item === "string") : [];
  return [...(refs.length > 0 ? [`来源 · ${refs.join(" · ")}`] : []), ...(decisions.length > 0 ? [`决策 · ${decisions.join(" · ")}`] : [])].join(" · ");
}

function HistoricalQuestion({ subjectId, questionId, version }: {
  subjectId: string; questionId: string; version: number;
}) {
  const [open, setOpen] = useState(false);
  const path = `/api/research/${encodeURIComponent(subjectId)}/questions/${encodeURIComponent(questionId)}/versions/${version}`;
  const read = useApi<{ data: Dict }>(path, { enabled: open });
  const row = read.dataRoute === path ? read.data?.data : undefined;
  const details = asObject(row?.details);
  const sourcesAsOf = typeof row?.sources_as_of === "string" ? row.sources_as_of : "";
  const sourceTime = historicalTime(sourcesAsOf), versionTime = historicalTime(row?.confirmed_at);
  const references = Array.isArray(row?.source_refs) ? row.source_refs.map(parseSourceRef) : [];
  const verified = row?.subject_id === subjectId && row.question_id === questionId && row.version === version
    && versionTime !== null && Array.isArray(details.evidence_requirements);
  return <Disclosure title={`阅读已保存的问题 · v${version}`} variant="compact" onToggle={setOpen}>
    {open && (read.loading ? <p role="status">正在阅读保存版本…</p> : read.error || !verified ? <>
      <ErrorNote>请求的问题版本无法验证。</ErrorNote>
      <Button onClick={read.refresh}>重试已保存的问题版本</Button>
    </> : <>
      <p>{text(row.text)}</p>
      <DescriptionList items={[
        { label: "版本状态", value: text(row.status) },
        { label: "确认时间", value: String(row.confirmed_at) },
        { label: "截止时间", value: text(details.due_at) },
        { label: "证据要求", value: (details.evidence_requirements as string[]).join(" · ") || "—" },
        { label: "进展", value: text(details.progress_note) },
        { label: "答案已确认", value: text(details.answer_summary) },
        ...(details.closed_reason ? [{ label: "关闭原因", value: text(details.closed_reason) }] : []),
      ]} />
      {sourceTime !== null && versionTime !== null && sourceTime <= versionTime && references.map(ref => ref &&
        <div key={sourceKey(ref)}>
          <p>{[ref.kind, ref.source_id, ref.monitor_id, ref.rule_code].filter(Boolean).join(" · ")}</p>
          <EvidenceSourceReader subjectId={subjectId} source={ref} asOf={sourcesAsOf} showLocations={false} />
        </div>)}
    </>)}
  </Disclosure>;
}

export function QuestionResearchPanel({ subjectId, questions: questionValues, onWrite, onRefresh, busy, linksRead, reference }: Props) {
  const questions = useMemo(() => questionValues.map((item) => questionFrom(item, subjectId)).filter((item) => item.question_id), [questionValues, subjectId]);
  const referenced = reference && questions.find(question =>
    question.subject_id === subjectId && question.question_id === reference.questionId);
  const focusId = referenced ? `question-${referenced.question_id}` : null;
  useEffect(() => {
    if (!focusId) return;
    const row = document.getElementById(focusId);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  }, [focusId, reference]);
  const [researchQuestion, setResearchQuestion] = useState<Question | null>(null);
  const [researchTarget, setResearchTarget] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [preparationMessage, setPreparationMessage] = useState<string | null>(null);
  async function prepareResearch() {
    if (!researchQuestion) return;
    setPreparing(true); setPreparationMessage(null);
    const query = new URLSearchParams({ version: String(researchQuestion.version) });
    if (researchTarget) { const [revision, assumption] = researchTarget.split("|"); query.set("thesis_revision_id", revision); query.set("assumption_id", assumption); }
    try {
      const response = await getJson(`/api/research/${encodeURIComponent(subjectId)}/questions/${encodeURIComponent(researchQuestion.question_id)}/research-context?${query}`) as { data: PreparedQuestionResearch };
      if (response.data.context.subject_id !== subjectId || response.data.context.question_id !== researchQuestion.question_id) throw new Error("问题范围已更改。");
      if (!await offerQuestionResearch(response.data)) throw new Error("Copilot 已存在草稿或活跃轮次。在准备此问题前，请先完成或清除它。");
      setPreparationMessage("问题和截止时间由 Copilot 生成。先复核提示和预算，然后点击发送以启动研究。");
      setResearchQuestion(null);
    } catch (error) { setPreparationMessage(error instanceof Error ? error.message : "问题无法生成。"); }
    finally { setPreparing(false); }
  }
  const [snapshot, setSnapshot] = useState<EvidenceLinks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<QuestionDraft | null>(null);
  const [retroSeed, setRetroSeed] = useState<{ runId: string; findingKey: string; title: string; detail: string } | null>(null);
  useEffect(() => {
    setRetroSeed(null);
    const params = new URLSearchParams(window.location.search);
    const runId = params.get("retro_run_id"); const findingKey = params.get("retro_finding_key");
    if (!runId || !findingKey) return;
    const controller = new AbortController();
    void getJson(`/api/retro/${encodeURIComponent(runId)}/workflow`, controller.signal).then(response => {
      const data = asObject(asObject(response).data);
      const findings = Array.isArray(data.findings) ? data.findings.map(asObject) : [];
      const finding = findings.find(f => f.finding_key === findingKey);
      const subjects = finding && Array.isArray(finding.subjects) ? finding.subjects.map(asObject) : [];
      if (!controller.signal.aborted && finding && subjects.some(s => s.subject_id === subjectId)) setRetroSeed({ runId, findingKey, title: text(finding.title), detail: text(finding.detail) });
    }).catch(() => { if (!controller.signal.aborted) setError("回溯来源不可用，未准备问题草稿。"); });
    return () => controller.abort();
  }, [subjectId]);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writeSuccess, setWriteSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (linksRead) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getJson(`/api/research/${encodeURIComponent(subjectId)}/evidence-links`, controller.signal)
      .then((response) => { if (!controller.signal.aborted) setSnapshot(normalizeSnapshot(response)); })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取研究来源链接。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [linksRead, subjectId, reload]);

  useEffect(() => {
    setDraft(null);
    setWriteError(null);
    setWriteSuccess(null);
  }, [subjectId]);

  const sourceOptions = useMemo(() => {
    const sharedSnapshot = linksRead?.data == null ? null : normalizeSnapshot(linksRead.data);
    const currentSnapshot = linksRead ? sharedSnapshot : snapshot;
    const values = [...(currentSnapshot?.sources ?? [])];
    const seen = new Set(values.map((item) => sourceKey(item.source)));
    for (const question of questions) for (const ref of question.source_refs) {
      const key = sourceKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(historicalSource(ref));
    }
    return values;
  }, [linksRead, questions, snapshot]);

  const sharedSnapshot = linksRead?.data == null ? null : normalizeSnapshot(linksRead.data);
  const currentSnapshot = linksRead ? sharedSnapshot : snapshot;
  const readLoading = linksRead?.loading ?? loading;
  const readError = linksRead?.error ?? error;

  function startCreate() {
    setWriteError(null);
    setWriteSuccess(null);
    setDraft(emptyDraft(subjectId));
  }

  function startExisting(mode: Exclude<QuestionMode, "create">, question: Question) {
    setWriteError(null);
    setWriteSuccess(null);
    const forecast = forecastReminder(question.text);
    const dueAt = question.due_at && forecast && Date.parse(question.due_at) === Date.parse(forecast.cutoff)
      ? forecast.date : toDateInput(question.due_at);
    setDraft({
      mode,
      questionId: question.question_id,
      expectedVersion: question.version,
      templateId: "",
      text: question.text,
      evidenceRequirements: question.evidence_requirements.join("\n"),
      dueAt,
      savedReminder: question.due_at ? { date: dueAt, instant: question.due_at } : undefined,
      progressNote: question.progress_note ?? "",
      answerSummary: question.answer_summary ?? "",
      probabilityOutcome: "",
      outcomeObservedAt: "",
      closedReason: "",
      sourceKeys: question.source_refs.map(sourceKey),
      decisionIds: [...question.decision_ids],
      criteriaMet: false,
      attemptKey: attemptKey(`open-question-${mode}`, subjectId),
    });
  }

  function applyTemplate(replaceDraft: boolean) {
    if (!draft || draft.mode !== "create") return;
    const template = getResearchQuestionTemplate(draft.templateId);
    if (!template) return;
    const hasAuthoredContent = Boolean(draft.text.trim() || draft.evidenceRequirements.trim());
    if (hasAuthoredContent && !replaceDraft) {
      setWriteError("此草稿已包含问题内容。请选择“用模板替换草稿”以仅覆盖问题和证据要求。");
      return;
    }
    const fields = applyResearchQuestionTemplate(template);
    setWriteError(null);
    setDraft({ ...draft, text: fields.text, evidenceRequirements: fields.evidenceRequirements });
  }

  function toggleSource(key: string) {
    if (!draft) return;
    setDraft({ ...draft, sourceKeys: draft.sourceKeys.includes(key) ? draft.sourceKeys.filter((item) => item !== key) : [...draft.sourceKeys, key] });
  }

  function toggleDecision(id: string) {
    if (!draft) return;
    setDraft({ ...draft, decisionIds: draft.decisionIds.includes(id) ? draft.decisionIds.filter((item) => item !== id) : [...draft.decisionIds, id] });
  }

  function selectedSources(): EvidenceSource[] {
    return sourceOptions.filter((source) => draft?.sourceKeys.includes(sourceKey(source.source)));
  }

  function selectedRefs(): SourceReadRef[] {
    return selectedSources().map((source) => source.source).sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
  }

  const insufficientEvidence = draft?.mode === "answer"
    && hasProbabilityTerms(draft.text) && draft.probabilityOutcome === "INSUFFICIENT_EVIDENCE";
  const requiresAnswerCriteria = draft?.mode === "answer" && !insufficientEvidence
    && draft.evidenceRequirements.split(/\n/).some(item => item.trim());
  const forecast = draft && forecastReminder(draft.text);

  async function submitQuestion() {
    if (!draft || readLoading || readError) return;
    setWriteError(null);
    setWriteSuccess(null);
    const requirements = draft.evidenceRequirements.split(/\n/).map((item) => item.trim()).filter(Boolean);
    const common: Dict = { kind: "open_question", action: draft.mode };
    if (draft.mode === "create") {
      if (!draft.text.trim()) { setWriteError("问题文本是必需的。"); return; }
      common.text = draft.text.trim();
      common.evidence_requirements = requirements;
      common.due_at = toDueAt(draft, forecast);
      common.progress_note = draft.progressNote.trim() || null;
      common.source_refs = selectedRefs();
    } else if (!draft.questionId || draft.expectedVersion === null) {
      setWriteError("此问题版本已不可用。请刷新并重试。");
      return;
    } else if (draft.mode === "update_research") {
      common.question_id = draft.questionId;
      common.expected_version = draft.expectedVersion;
      common.evidence_requirements = requirements;
      common.due_at = toDueAt(draft, forecast);
      common.progress_note = draft.progressNote.trim() || null;
      common.source_refs = selectedRefs();
    } else if (draft.mode === "answer") {
      if (!draft.answerSummary.trim()) { setWriteError("需要摘要回答。"); return; }
      if (requiresAnswerCriteria && !draft.criteriaMet) { setWriteError("在提出答案前，必须确认显式答案标准已满足。"); return; }
      if (requiresAnswerCriteria && selectedRefs().length === 0) { setWriteError("至少需要一个来源来回答跟踪的问题。"); return; }
      common.question_id = draft.questionId;
      common.expected_version = draft.expectedVersion;
      const answer = hasProbabilityTerms(draft.text)
        ? probabilityAnswer(draft.answerSummary, draft.probabilityOutcome, draft.outcomeObservedAt)
        : draft.answerSummary.trim();
      if (answer === null) {
        setWriteError(insufficientEvidence ? "保持完整回答在4,000字符内。"
          : "请输入有效的 UTC 观察时间，并确保完整回答控制在4,000个字符以内。");
        return;
      }
      common.answer_summary = answer;
      common.source_refs = selectedRefs();
      common.criteria_met = !insufficientEvidence && draft.criteriaMet;
    } else if (draft.mode === "link_decision") {
      const existingLinks = questions.find((question) => question.question_id === draft.questionId)?.decision_ids ?? [];
      if (!draft.decisionIds.some((id) => !existingLinks.includes(id))) { setWriteError("选择至少一个额外的决策进行关联。"); return; }
      common.question_id = draft.questionId;
      common.expected_version = draft.expectedVersion;
      common.decision_ids = draft.decisionIds;
    } else {
      if (!draft.closedReason.trim()) { setWriteError("必须填写关闭原因。"); return; }
      common.question_id = draft.questionId;
      common.expected_version = draft.expectedVersion;
      common.closed_reason = draft.closedReason.trim();
    }
    const rationale = draft.mode === "answer" ? draft.answerSummary.trim() : draft.mode === "close" ? draft.closedReason.trim() : draft.progressNote.trim() || draft.text.trim() || `研究问题 ${draft.questionId ?? "created"}`;
    const fingerprint = JSON.stringify(common);
    const submissionKey = draft.submittedFingerprint && draft.submittedFingerprint !== fingerprint ? attemptKey("question-research", subjectId) : draft.attemptKey;
    setDraft({ ...draft, attemptKey: submissionKey, submittedFingerprint: fingerprint });
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: subjectId,
        payload: common,
        proposed_by: "user",
        proposed_by_rationale: rationale,
        idempotency_key: submissionKey,
      }, "research_judgment_propose");
      setDraft(null);
      setWriteSuccess("已生成候选提案。请在“待确认候选”中复核。");
      onRefresh();
      if (linksRead) linksRead.refresh(); else setReload((value) => value + 1);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : "研究问题提案失败。");
    }
  }

  const openCount = questions.filter((question) => question.status === "OPEN").length;
  return <Card id="research-section-questions" className="research-context-card" kicker="调查中" title="研究问题" description="将未解决的问题转化为明确的证据需求、进展及复核后的结论。">
    {reference && !referenced && <ErrorNote role="status">所引用的研究问题在此研究标的中不可用。</ErrorNote>}
    {reference && reference.version !== null && reference.version !== referenced?.version &&
      <HistoricalQuestion key={JSON.stringify([subjectId, reference.questionId, reference.version])}
        subjectId={subjectId} questionId={reference.questionId} version={reference.version} />}
    <ActionGroup className="research-form-actions"><ActionButton onClick={startCreate} disabled={Boolean(draft)}>添加研究问题</ActionButton><Button type="button" disabled={readLoading} onClick={() => { if (linksRead) linksRead.refresh(); else setReload((value) => value + 1); }}>{readLoading ? "刷新中…" : "刷新来源"}</Button></ActionGroup>
    <DescriptionList columns={3} items={[{ label: "打开", value: openCount }, { label: "已回答", value: questions.filter((question) => question.status === "ANSWERED").length }, { label: "源时间戳", value: formatDate(currentSnapshot?.as_of) }]} />
    {readLoading && <p role="status">正在加载持久化源和决策选项…</p>}
    {readError && <ErrorNote role="alert">源和决策选项无法读取。问题撰写将被阻塞，直到该范围可用。 {readError}</ErrorNote>}
    {currentSnapshot?.coverage.sources === "UNAVAILABLE" && <ErrorNote role="alert">来源覆盖不可用。依赖来源的问题提案已禁用，直到恢复为止。</ErrorNote>}
    {writeSuccess && <div className="inline-success" role="status">{writeSuccess}</div>}
    {writeError && <ErrorNote role="alert">{writeError}</ErrorNote>}
    {retroSeed && <section aria-label="回溯发现来源"><p>{retroSeed.title} · {retroSeed.detail}</p><Button disabled={busy || draft !== null} onClick={() => setDraft({ ...emptyDraft(subjectId), text: `什么证据可以解决： ${retroSeed.title}?`, evidenceRequirements: "确定验证发现和下一复核结果所需的事实。", progressNote: `跟进来源： ${retroSeed.runId} / ${retroSeed.findingKey}这是一项复核任务，而非证明此前已遵守。` })}>在问题草稿中使用回溯发现</Button><p>请先复核问题和截止日期，提出建议，然后明确确认。回溯发现保持不变。</p></section>}
    {draft && <section className="continuity-editor" aria-label={`${({ create: "创建", update_research: "更新", answer: "回答", link_decision: "关联决策与", close: "关闭" })[draft.mode]}研究问题`}>
      <div className="continuity-heading"><div><p className="card-kicker">候选草稿</p><h3>{draft.mode === "create" ? "新建研究问题" : draft.mode === "update_research" ? "更新研究计划" : draft.mode === "answer" ? "回答研究问题" : draft.mode === "link_decision" ? "链接决策" : "关闭研究问题"}</h3></div><Badge value="PENDING REVIEW" /></div>
      {draft.mode === "create" && <div className="research-form-grid" aria-label="研究问题模板"><FormField label="问题模板"><Select aria-label="问题模板" disabled={busy} value={draft.templateId} onChange={(event) => setDraft({ ...draft, templateId: event.target.value })}><option value="">自定义问题</option>{RESEARCH_QUESTION_TEMPLATES.map((template) => <option value={template.id} key={template.id}>{template.title} · v{template.version}</option>)}</Select></FormField><div className="research-field"><span>模板操作</span><Button type="button" disabled={busy || !draft.templateId} onClick={() => { void applyTemplate(Boolean(draft.text.trim() || draft.evidenceRequirements.trim())); }}>{draft.text.trim() || draft.evidenceRequirements.trim() ? "用模板替换草稿" : "应用模板"}</Button><p className="card-note">满足了问题和证据要求。提交前需复核并编辑。</p></div></div>}
      {draft.mode === "create" && <ProspectiveQuestion key={draft.attemptKey} busy={busy}
        replacing={Boolean(draft.text || draft.dueAt || draft.evidenceRequirements)}
        apply={fields => { setWriteError(null); setDraft({ ...draft, ...fields, templateId: "" }); }} />}
      {draft.mode === "create" ? <FormField label="问题" required><Textarea disabled={busy} required aria-required="true" rows={3} value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} placeholder="在该投资判断发生变化之前，必须知道什么？" /></FormField> : <div className="research-field"><span>问题</span><p>{draft.text}</p></div>}
      {(draft.mode === "create" || draft.mode === "update_research") && <div className="research-form-grid"><FormField label="证据要求"><Textarea disabled={busy} rows={3} value={draft.evidenceRequirements} onChange={(event) => setDraft({ ...draft, evidenceRequirements: event.target.value })} placeholder="每条要求单独成行" /></FormField><FormField label={forecast ? "提醒日期（UTC）" : "截止时间"}><Input disabled={busy} type="date" value={draft.dueAt} onChange={(event) => setDraft({ ...draft, dueAt: event.target.value })} /></FormField><FormField label="进展笔记" className="research-field-wide"><Textarea disabled={busy} rows={3} value={draft.progressNote} onChange={(event) => setDraft({ ...draft, progressNote: event.target.value })} placeholder="到目前为止已检查了什么？" /></FormField></div>}
      {(draft.mode === "create" || draft.mode === "update_research" || draft.mode === "answer") && <fieldset className="research-field" aria-required={requiresAnswerCriteria || undefined}>
        <legend><span>{requiresAnswerCriteria && <b className="required-mark" aria-hidden="true">*</b>}来源引用</span></legend>
        {sourceOptions.length ? <div className="research-selection-list">
          {sourceOptions.map(({ source, title }) => {
            const key = sourceKey(source);
            return <label className="research-selection-item" key={key}>
              <span>
                <Input disabled={busy} type="checkbox" checked={draft.sourceKeys.includes(key)} onChange={() => toggleSource(key)} />
                <strong>{title}</strong>
                <small>{displayCode(source.kind)} · {source.source_id}{source.monitor_id ? ` · 监控 ${source.monitor_id}` : ""}</small>
              </span>
            </label>;
          })}
        </div> : <p className="muted">暂无可用的源选择。</p>}
        {currentSnapshot?.sources_has_more && <small className="muted">来源列表有上限，本题的历史 ID 仍可使用。</small>}
      </fieldset>}
      {draft.mode === "answer" && <>
        {hasProbabilityTerms(draft.text) && <div className="research-form-grid">
          <FormField label="概率结果"><Select disabled={busy} value={draft.probabilityOutcome} onChange={event => setDraft({ ...draft, probabilityOutcome: event.target.value })}>
            <option value="">未分类</option>
            <option value="INSUFFICIENT_EVIDENCE">证据不足</option>
            <option value="OCCURRED">发生在原始时间窗口内</option>
            <option value="DID_NOT_OCCUR">未在原定截止日期前发生</option>
          </Select></FormField>
          {draft.probabilityOutcome && !insufficientEvidence && <FormField label="结果观察时间（UTC）" required><Input required disabled={busy} type="datetime-local" step="1" value={draft.outcomeObservedAt} onChange={event => setDraft({ ...draft, outcomeObservedAt: event.target.value })} /></FormField>}
          {insufficientEvidence
            ? <p>原窗口结束之后，说明缺失了哪项证据。此回答不纳入校准。</p>
            : <p>使用原始评分规则。对于未发生情况，需填写完整检查时段，并引用结束日期或之后的证据。</p>}
        </div>}
        <FormField label="答案摘要" required><Textarea disabled={busy} required aria-required="true" rows={4} value={draft.answerSummary} onChange={(event) => setDraft({ ...draft, answerSummary: event.target.value })} placeholder="陈述结论以及证据的含义。" /></FormField>
        {requiresAnswerCriteria && <label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>回答标准</span><span><Input disabled={busy} type="checkbox" required checked={draft.criteriaMet} onChange={(event) => setDraft({ ...draft, criteriaMet: event.target.checked })} /> 我已复核所述的证据要求，所选来源均符合这些要求。</span></label>}
      </>}
      {draft.mode === "link_decision" && <fieldset className="research-field" aria-required="true"><legend><span><b className="required-mark" aria-hidden="true">*</b>决策</span></legend><p className="card-note">已保留现有链接。选择答案之后记录的额外决策。</p>{currentSnapshot?.decisions.length ? <div className="research-selection-list">{currentSnapshot.decisions.map((decision) => <label className="research-selection-item" key={decision.decision_id}><span><Input disabled={busy || (questions.find((question) => question.question_id === draft.questionId)?.decision_ids.includes(decision.decision_id) ?? false)} type="checkbox" checked={draft.decisionIds.includes(decision.decision_id)} onChange={() => toggleDecision(decision.decision_id)} /><strong>{decision.title}</strong><small>{formatDate(decision.decided_at)} · {decision.decision_id}</small></span></label>)}</div> : <p className="muted">暂无决策可供关联。</p>}</fieldset>}
      {draft.mode === "close" && <FormField label="关闭原因" required><Textarea disabled={busy} required aria-required="true" rows={3} value={draft.closedReason} onChange={(event) => setDraft({ ...draft, closedReason: event.target.value })} placeholder="说明该问题为何已不再可操作。" /></FormField>}
      <FormActions className="research-form-actions"><Button type="button" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
<ActionButton onClick={() => { void submitQuestion(); }} busy={busy} disabled={readLoading || Boolean(readError) || (currentSnapshot?.coverage.sources === "UNAVAILABLE" && ((draft.mode === "answer" && !insufficientEvidence) || draft.sourceKeys.length > 0))} primary>提交提议</ActionButton></FormActions>
    </section>}
    {preparationMessage && <p role="status">{preparationMessage}</p>}
    {researchQuestion && <section aria-label="准备问题研究"><h3>{researchQuestion.text}</h3><p>版本 {researchQuestion.version}. 准备阶段仅读取持久化上下文，在 Copilot 中点击「发送」才会调用模型。</p><FormField label="研究假设"><Select value={researchTarget} disabled={preparing} onChange={(event) => setResearchTarget(event.target.value)}><option value="">无特定假设</option>{currentSnapshot?.targets?.map((target) => <option key={`${target.thesis_revision_id}|${target.assumption_id}`} value={`${target.thesis_revision_id}|${target.assumption_id}`}>{target.statement}</option>)}</Select></FormField><Button disabled={preparing} onClick={() => { void prepareResearch(); }}>在 Copilot 中准备</Button><Button disabled={preparing} onClick={() => setResearchQuestion(null)}>取消研究准备</Button></section>}
    <div className="research-selection-subhead"><strong>跟踪问题 · {questions.length}</strong></div>
    {questions.length === 0 ? <Empty>没有开放的研究问题。</Empty> : <div className="research-selection-list">{questions.map((question) => <article id={`question-${question.question_id}`} tabIndex={-1} className="research-selection-item" key={question.question_id}><div><strong>{question.text}</strong>{reference && referenced === question && reference.version !== null && reference.version !== question.version && <p role="status">复核链接指向 v{reference.version}当前问题为 v{question.version}.</p>}<small>v{question.version} · 提问 {formatDate(question.asked_at)}{question.due_at ? ` · 到期 ${formatDate(question.due_at)}` : ""}</small>{question.evidence_requirements.length > 0 && <><small>证据要求</small><ul>{question.evidence_requirements.map((requirement) => <li key={requirement}>{requirement}</li>)}</ul></>}{question.progress_note && <p><strong>进展</strong> · {question.progress_note}</p>}{question.answer_summary && <p><strong>回答</strong> · {question.answer_summary}</p>}{question.source_refs.length > 0 && <small>来源 · {question.source_refs.map((ref) => `${ref.kind}:${ref.source_id}`).join(" · ")}</small>}{question.decision_ids.length > 0 && <div><small>与用户关联的决策</small><ul>{question.decision_ids.map((id) => <li key={id}><TextLink href={`/research?${new URLSearchParams({ subject_id: subjectId, section: "evidence", decision_id: id })}`} target="_blank" rel="noopener noreferrer">{currentSnapshot?.decisions.find((decision) => decision.decision_id === id)?.title ?? "历史决策"}</TextLink><small> · {id}</small></li>)}</ul></div>}{question.closed_reason && <p><strong>已关闭</strong> · {question.closed_reason}</p>}</div><ActionGroup className="research-selection-actions" align="end"><Badge value={question.status} />{question.status === "OPEN" && <><Button disabled={Boolean(draft) || busy || preparing} onClick={() => { setResearchQuestion(question); setResearchTarget(""); setPreparationMessage(null); }}>使用 Copilot 进行研究</Button><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startExisting("update_research", question)}>更新计划</Button><Button type="button" disabled={Boolean(draft) || busy} onClick={() => startExisting("answer", question)}>回答</Button></>}{question.status === "ANSWERED" && <Button type="button" disabled={Boolean(draft) || busy} onClick={() => startExisting("link_decision", question)}>链接决策</Button>}{question.status === "OPEN" && <Button type="button" disabled={Boolean(draft) || busy} onClick={() => startExisting("close", question)}>关闭</Button>}</ActionGroup></article>)}</div>}
    {currentSnapshot?.question_history.length ? <Disclosure className="research-question-history" variant="compact" title={`问题历史 · ${currentSnapshot.question_history.length}`}><div className="research-timeline">{currentSnapshot.question_history.map((item) => <article key={item.candidate_id}><div><strong>{item.action.replaceAll("_", " ").toUpperCase()}</strong><time>{formatDate(item.reviewed_at)}</time></div><small>问题 {item.question_id} · 候选人 {item.candidate_id} · 复核人 {item.reviewed_by ?? "unknown"}</small><p>{typeof item.payload.answer_summary === "string" ? item.payload.answer_summary : typeof item.payload.progress_note === "string" ? item.payload.progress_note : typeof item.payload.closed_reason === "string" ? item.payload.closed_reason : "已确认研究问题更新。"}</p>{historyReferences(item.payload) && <small>{historyReferences(item.payload)}</small>}</article>)}</div></Disclosure> : null}
  </Card>;
}
