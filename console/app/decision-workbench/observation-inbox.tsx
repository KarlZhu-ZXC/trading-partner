"use client";

import { displayCode } from "../lib/display-code";
import { asObject as asDict, textTrimmed as text, numberOrZero as number } from "../lib/coerce";

import { Button, Select, SelectableRow, Tag } from "../components/ui/controls";

import { ObservationVerification } from "./observation-verification";
import { ObservationContext } from "./observation-context";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { NoteProviderReference, savedProviderCodes } from "../components/note-provider-reference";
import { useEffect, useRef, useState } from "react";
import { reveal } from "../lib/reading-focus";
import type { ReactNode } from "react";
import { ActionGroup,
  ActionButton,
  Badge,
  Card,
  Disclosure,
  ErrorNote,
  LinkButton,
  formatDate,
  shortId,
} from "../components/ui";
import { getJson, listOf } from "../lib/api";

type Dict = Record<string, unknown>;
type SubjectAggregate = { subject?: Dict; state?: Dict };
type AttributionDisplayBlock = { speakerLabel: string; body: string };
type AttributionDisplaySection = { dateLabel: string | null; blocks: AttributionDisplayBlock[] };

const DATE_SECTION_LINE = /^(?:(?:20\d{2})[-/.])?\d{1,2}[-/.]\d{1,2}(?=$|\s|[:：])(?:\s*[:：]?\s*)?(.*)$/;

/**
 * The page can adopt this second callback argument without changing the note
 * payload shape. A null value is intentional: the note may not map to an
 * active Research Subject yet.
 */
export type NoteReviewDecisionHandler = (
  item: Dict,
  matchingSubjectId: string | null,
) => void | Promise<void>;
export type NoteDeferReviewHandler = (
  item: Dict,
  matchingSubjectId: string | null,
) => void | Promise<void>;
export type ManualNoteDecisionHandler = (
  item: Dict,
  matchingSubjectId: string | null,
) => void | Promise<void>;

export type ObservationInboxProps = {
  returnTo?: {kind: "note"; note_revision_id: string} | null;
  items: Dict[];
  sources: Dict[];
  activeSubjects: SubjectAggregate[];
  busy: boolean;
  syncMessage: string | null;
  syncError: string | null;
  onRefresh: () => void;
  onSelectSubject: (subjectId: string) => void;
  onReviewDecision: NoteReviewDecisionHandler;
  onManualDecision?: ManualNoteDecisionHandler;
  manualDecisionDisabled?: boolean;
  onDeferReview: NoteDeferReviewHandler;
  analysisBusyId: string | null;
  reviewBusyId: string | null;
  onAnalyzeRevision: (revisionId: string) => void;
  /** Optional host-provided portfolio context for the selected note. */
  positionContext?: ReactNode | ((instrumentId: string) => ReactNode);
  /** Optional host-provided cycle context for the selected note. */
  cyclesContext?: ReactNode | ((instrumentId: string) => ReactNode);
};

const SCENARIOS = [
  "UPSIDE",
  "SIDEWAYS",
  "PULLBACK",
  "INVALIDATION",
] as const;

function upper(value: unknown, fallback = "UNKNOWN"): string {
  return text(value, fallback).toUpperCase();
}

function canonicalSpeakerLabel(value: unknown, speakerKind?: unknown): string | null {
  const label = text(value, "").replace(/^@/, "").trim();
  if (["USER", "\u6211", "\u672c\u4eba", "\u81ea\u5df1"].includes(label.toUpperCase())) return "USER";
  const bossMo = "boss\u58a8";
  if (label.toLocaleLowerCase() === bossMo.toLocaleLowerCase()) return bossMo;
  if (["\u5b9d\u603b", "\u59dc\u6c41\u6c7d\u6c34"].includes(label)) return label;
  return upper(speakerKind, "") === "NAMED_PERSON" && label ? label : null;
}

function noteKey(item: Dict, index: number): string {
  const identity = asDict(item.identity);
  const revision = asDict(item.revision);
  return text(
    identity.note_id,
    text(revision.note_revision_id, `note-${index}`),
  );
}

function researchDraftHref(identity: Dict, revisionId: string): string | null {
  if (revisionId) {
    const params = new URLSearchParams({ create: "observation", note_revision_id: revisionId });
    return `/research?${params.toString()}`;
  }
  const instrumentId = text(identity.primary_instrument_id, "");
  if (!instrumentId) return null;
  const params = new URLSearchParams({
    create: "observation",
    instrument_id: instrumentId,
    title: text(identity.title, shortId(instrumentId)),
  });
  return `/research?${params.toString()}`;
}

function researchHref(identity: Dict, matchingSubjectId: string | null, revisionId: string): string {
  if (matchingSubjectId) {
    const source = revisionId ? `?note_revision_id=${encodeURIComponent(revisionId)}` : "";
    return `/research${source}#subject-${encodeURIComponent(matchingSubjectId)}`;
  }
  return researchDraftHref(identity, revisionId) ?? "/research";
}

function matchingSubjectsFor(
  identity: Dict,
  activeSubjects: SubjectAggregate[],
): SubjectAggregate[] {
  const instrumentId = text(identity.primary_instrument_id, "");
  if (!instrumentId) return [];
  return activeSubjects.filter(
    (candidate) =>
      text(candidate.subject?.primary_instrument_id, "") === instrumentId,
  );
}

function noteSummary(revision: Dict, payload: Dict): string {
  return text(
    payload.material_change_summary,
    text(revision.summary, "暂无重大变更摘要。"),
  );
}

function scenarioFor(scenarios: Dict[], name: string): Dict | null {
  return (
    scenarios.find((scenario) => upper(scenario.scenario, "") === name) ?? null
  );
}

function renderContext(
  value: ReactNode | ((instrumentId: string) => ReactNode) | undefined,
  instrumentId: string,
): ReactNode {
  return typeof value === "function" ? value(instrumentId) : value;
}

function attributionSections(blocks: Dict[]): AttributionDisplaySection[] {
  const sections: AttributionDisplaySection[] = [];
  let currentDate: string | null = null;
  let currentSpeaker = "USER";
  for (const block of blocks) {
    let body = text(block.body, "");
    const storedDate = text(block.section_date, "");
    if (storedDate && storedDate !== currentDate) {
      currentDate = storedDate;
      currentSpeaker = "USER";
    }
    const dateMatch = body.match(DATE_SECTION_LINE);
    if (dateMatch) {
      const remainder = text(dateMatch[1], "");
      currentDate = body.slice(0, body.length - remainder.length).trim().replace(/[:：]$/, "").trim();
      body = remainder;
      currentSpeaker = "USER";
      if (!body) continue;
    }
    if (!body) continue;
    let section = sections.at(-1);
    if (!section || section.dateLabel !== currentDate) {
      section = { dateLabel: currentDate, blocks: [] };
      sections.push(section);
    }
    const explicitSpeaker = canonicalSpeakerLabel(block.speaker_label, block.speaker_kind);
    if (explicitSpeaker) currentSpeaker = explicitSpeaker;
    const speakerLabel = currentSpeaker;
    const previous = section.blocks.at(-1);
    if (previous?.speakerLabel === speakerLabel) {
      previous.body = `${previous.body}\n\n${body}`;
    } else {
      section.blocks.push({ speakerLabel, body });
    }
  }
  return sections;
}

function HistoryContent({
  noteId,
  history,
  historyBusy,
  historyError,
}: {
  noteId: string;
  history: Dict[];
  historyBusy: string | null;
  historyError?: string;
}) {
  if (historyBusy === noteId) {
    return <p className="card-note">正在读取历史版本…</p>;
  }
  if (historyError) return <ErrorNote>{historyError}</ErrorNote>;
  if (history.length === 0) {
    return <p className="card-note">没有可用的历史版本。</p>;
  }
  return (
    <div className="observation-history-list">
      {history.map((entry, index) => {
        const historyRevision = asDict(entry.revision);
        const historyInterpretation = asDict(entry.interpretation);
        const added = listOf<string>(historyRevision, "added_lines");
        const removed = listOf<string>(historyRevision, "removed_lines");
        const version = number(historyRevision.version) || "—";
        return (
          <div
            className="observation-history-row"
            key={text(
              historyRevision.note_revision_id,
              `${noteId}-revision-${index}`,
            )}
          >
            <header>
              <strong>v{version}</strong>
              <ActionGroup className="page-actions">
                <Badge value={text(historyRevision.coverage, "UNKNOWN")} />
                <Badge
                  value={text(
                    historyInterpretation.change_relation,
                    number(historyRevision.version) === 1
                      ? "INITIAL"
                      : "UNCLASSIFIED",
                  )}
                />
              </ActionGroup>
            </header>
            <small>
              观察中 {formatDate(historyRevision.observed_at)}
              {historyRevision.source_timestamp
                ? ` · 来源 ${formatDate(historyRevision.source_timestamp)}`
                : ""}
              {` · ${number(historyRevision.text_length)} 个字符`}
            </small>
            {historyInterpretation.material_change_summary ? (
              <p>{text(historyInterpretation.material_change_summary)}</p>
            ) : null}
            {added.map((line, lineIndex) => (
              <code className="diff-added" key={`add-${lineIndex}`}>
                + {line}
              </code>
            ))}
            {removed.map((line, lineIndex) => (
              <code className="diff-removed" key={`remove-${lineIndex}`}>
                − {line}
              </code>
            ))}
          </div>
        );
      })}
    </div>
  );
}

export function ObservationInbox({
  returnTo,
  items,
  sources,
  activeSubjects,
  busy,
  syncMessage,
  syncError,
  onRefresh,
  onSelectSubject,
  onReviewDecision,
  onManualDecision,
  manualDecisionDisabled = false,
  onDeferReview,
  analysisBusyId,
  reviewBusyId,
  onAnalyzeRevision,
  positionContext,
  cyclesContext,
}: ObservationInboxProps) {
  const reader = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [selectedNoteKey, setSelectedNoteKey] = useState<string | null>(null);
  const [historyByNote, setHistoryByNote] = useState<Record<string, Dict[]>>(
    {},
  );
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<Record<string, string>>({});
  const [subjectOverrides, setSubjectOverrides] = useState<Record<string, string>>({});
  const visible = items;

  useEffect(() => {
    if (visible.length === 0) {
      if (selectedNoteKey !== null) setSelectedNoteKey(null);
      return;
    }
    if (
      !visible.some((item, index) => noteKey(item, index) === selectedNoteKey)
    ) {
      setSelectedNoteKey(noteKey(visible[0], 0));
    }
  }, [selectedNoteKey, visible]);

  const selectedIndex = visible.findIndex(
    (item, index) => noteKey(item, index) === selectedNoteKey,
  );
  const selected = visible[selectedIndex >= 0 ? selectedIndex : 0] ?? null;
  const [returned, setReturned] = useState<typeof returnTo>(null);
  useEffect(() => {
    if (!returnTo || returned === returnTo) return;
    const index = visible.findIndex(row => asDict(row.revision).note_revision_id === returnTo.note_revision_id);
    if (index < 0) return;
    setSelectedNoteKey(noteKey(visible[index], index)); setReturned(returnTo);
    Array.from(document.querySelectorAll<HTMLElement>("[data-review-note]")).find(node => node.dataset.reviewNote === returnTo.note_revision_id)?.focus();
  }, [visible, returnTo, returned]);

  async function loadHistory(noteId: string) {
    if (!noteId || historyByNote[noteId] || historyBusy === noteId) return;
    setHistoryBusy(noteId);
    setHistoryError((current) => ({ ...current, [noteId]: "" }));
    try {
      const response = asDict(
        await getJson(
          `/api/observations/${encodeURIComponent(noteId)}/history?limit=20`,
        ),
      );
      setHistoryByNote((current) => ({
        ...current,
        [noteId]: listOf<Dict>(asDict(response.data), "items"),
      }));
    } catch (cause) {
      setHistoryError((current) => ({
        ...current,
        [noteId]:
          cause instanceof Error ? cause.message : "修订历史失败。",
      }));
    } finally {
      setHistoryBusy(null);
    }
  }

  const selectedIdentity = asDict(selected?.identity);
  const selectedRevision = asDict(selected?.revision);
  const selectedInterpretation = asDict(selected?.interpretation);
  const selectedReview = asDict(selected?.review);
  const selectedCoverage = upper(selectedRevision.coverage, "UNKNOWN");
  const selectedInterpretationStatus = upper(
    selectedInterpretation.status,
    "PENDING",
  );
  const selectedHasFullText = selectedCoverage === "FULL";
  const selectedReady =
    selectedHasFullText && selectedInterpretationStatus === "SUCCEEDED";
  const excerptPayload = !selectedHasFullText && selectedInterpretationStatus === "SUCCEEDED"
    && selectedInterpretation.schema_version === "note_excerpt_v1"
    ? asDict(selectedInterpretation.payload) : null;
  // Full-source controls require a verified full revision.
  const selectedPayload = selectedReady
    ? asDict(selectedInterpretation.payload)
    : {};
  const selectedScenarios = listOf<Dict>(
    selectedPayload,
    "user_scenarios",
  );
  const selectedBlocks = selectedHasFullText
    ? listOf<Dict>(selectedRevision, "blocks")
    : [];
  const selectedSpeakerLabels = new Set(selectedBlocks.flatMap((block) => {
    const speakerLabel = canonicalSpeakerLabel(block.speaker_label, block.speaker_kind);
    return speakerLabel ? [speakerLabel] : [];
  }));
  const selectedViewpoints = listOf<Dict>(selectedPayload, "viewpoints").flatMap((viewpoint) => {
    const speakerLabel = canonicalSpeakerLabel(
      viewpoint.speaker_label,
      viewpoint.speaker_kind,
    );
    return speakerLabel && selectedSpeakerLabels.has(speakerLabel)
      ? [{ ...viewpoint, speaker_label: speakerLabel } as Dict]
      : [];
  });
  const selectedAttributionSections = attributionSections(selectedBlocks);
  const selectedNoteId = text(selectedIdentity.note_id, "");
  const selectedRevisionId = text(selectedRevision.note_revision_id, "");
  const selectedMatchingSubjects = selected
    ? matchingSubjectsFor(selectedIdentity, activeSubjects)
    : [];
  const selectedSubjectOverride = subjectOverrides[selectedNoteId] ?? "";
  const selectedMatchingSubjectId = selectedMatchingSubjects.some(
    (item) => text(item.subject?.subject_id, "") === selectedSubjectOverride,
  )
    ? selectedSubjectOverride
    : selectedMatchingSubjects.length === 1
      ? text(selectedMatchingSubjects[0].subject?.subject_id, "")
      : null;
  const manualSubjectReady = selectedMatchingSubjects.some((item) =>
    text(item.subject?.subject_id, "") === selectedMatchingSubjectId && upper(item.subject?.status) === "ACTIVE"
  );
  const selectedResearchHref = researchHref(
    selectedIdentity,
    selectedMatchingSubjectId,
    selectedRevisionId,
  );
  const selectedInstrumentIdForContext = text(
    selectedIdentity.primary_instrument_id,
    "",
  );
  const renderedPositionContext = renderContext(
    positionContext,
    selectedInstrumentIdForContext,
  );
  const renderedCyclesContext = renderContext(
    cyclesContext,
    selectedInstrumentIdForContext,
  );

  return (
    <Card
      className="notes-card"
      title="笔记与判断"
      action={
        <ActionGroup className="page-actions">
          <Tag>{sources.length} 个来源</Tag>
          <Tag>{items.length} 篇笔记</Tag>
          <ActionButton busy={busy} onClick={onRefresh}>
            刷新来源
          </ActionButton>
        </ActionGroup>
      }
    >
      <p className="card-note">
        无署名的文字归于本人，带姓名前缀的内容保留原作者。可直接对照原文和判断，按需选择模型解读。
      </p>

      {visible.length === 0 ? (
        <p className="observation-empty-inline">
          没有符合条件的笔记。请调整筛选或刷新来源。
        </p>
      ) : (
        <div className="notes-master-detail">
          <aside className="notes-master" aria-label="笔记目录">
            <div
              className="notes-list"
              role="listbox"
              aria-label="筛选后的笔记"
              aria-orientation="horizontal"
              aria-busy={busy}
            >
              {visible.map((item, index) => {
                const identity = asDict(item.identity);
                const revision = asDict(item.revision);
                const interpretation = asDict(item.interpretation);
                const review = asDict(item.review);
                const key = noteKey(item, index);
                const isSelected = key === selectedNoteKey;
                const status = upper(interpretation.status, "PENDING");
                return (
                  <SelectableRow
                    selected={isSelected}
                    key={key}
                    className={`notes-cell${isSelected ? " selected" : ""}`}
                    type="button"
                    role="option"
                    data-review-note={text(revision.note_revision_id, "")}
                    aria-selected={isSelected}
                    onClick={event => {
                      setSelectedNoteKey(key);
                      trigger.current = event.currentTarget;
                      requestAnimationFrame(() => reveal(reader.current));
                    }}
                  >
                    <span className="notes-cell-heading">
                      <strong>{text(identity.title, "未命名笔记")}</strong>
                    </span>
                    <small>
                      {shortId(identity.primary_instrument_id)} · v{number(revision.version) || 1} · <time>{formatDate(revision.observed_at)}</time>
                    </small>
                    <span className="notes-cell-badges">
                      {review.status ? <Badge value={`复核 · ${displayCode(review.status)}`} tone={["ADOPTED", "NO_ACTION"].includes(upper(review.status)) ? "good" : "warn"} /> : <Badge value={`分析 · ${displayCode(status)}`} tone={status === "FAILED" ? "bad" : status === "SUCCEEDED" ? "good" : "neutral"} />}
                    </span>
                  </SelectableRow>
                );
              })}
            </div>
          </aside>

          <section
            className="notes-detail"
            id="notes-detail"
            ref={reader}
            tabIndex={-1}
            aria-label="当前笔记"
            aria-live="polite"
          >
            {selected ? (
              <>
                <header className="notes-detail-header">
                  <div>
                    <h3>{text(selectedIdentity.title, "未命名笔记")}</h3>
                    <p>
                      {displayCode(selectedIdentity.source, "外部")} ·{" "}
                      {shortId(selectedIdentity.primary_instrument_id)} · v
                      {number(selectedRevision.version) || 1} · 观测于{" "}
                      {formatDate(selectedRevision.observed_at)}
                    </p>
                  </div>
                  <ActionGroup className="page-actions">
                    <Button size="sm" onClick={() => {
                      const option = document.querySelector<HTMLButtonElement>("[data-review-note][aria-selected=true]");
                      reveal(option ?? trigger.current, "center");
                    }}>返回笔记目录</Button>
                    <Badge value={`TEXT · ${selectedCoverage}`} />
                    <Badge value={`分析 · ${displayCode(selectedInterpretationStatus)}`} tone={selectedInterpretationStatus === "FAILED" ? "bad" : selectedInterpretationStatus === "SUCCEEDED" ? "good" : "neutral"} />
                    {selectedReview.status ? <Badge value={`复核 · ${displayCode(selectedReview.status)}`} tone={["ADOPTED", "NO_ACTION"].includes(upper(selectedReview.status)) ? "good" : "warn"} /> : null}
                  </ActionGroup>
                </header>

                <Disclosure key={`source-${selectedRevisionId}`} title="来源与署名" variant="compact" defaultOpen>
                  {selectedHasFullText ? (
                    selectedAttributionSections.length > 0 ? (
                      <div className="notes-attribution-sections">
                        {selectedAttributionSections.map((section, sectionIndex) => <section key={`${section.dateLabel ?? "undated"}-${sectionIndex}`}>
                          <header><span>日期</span><strong>{section.dateLabel ?? "无日期"}</strong></header>
                          <div className="journal-timeline-list">{section.blocks.map((block, blockIndex) => <article key={`${block.speakerLabel}-${blockIndex}`}><Badge value={block.speakerLabel} /><div><p>{block.body}</p></div></article>)}</div>
                        </section>)}
                      </div>
                    ) : (
                      <p className="card-note">
                        本版没有保留完整原文。
                      </p>
                    )
                  ) : (
                    <p className="notes-safety">
                      本版仅保留摘录，详情见下方的版本摘要。
                    </p>
                  )}
                  <NoteProviderReference codes={savedProviderCodes(selectedRevision.related_provider_codes)} />
                </Disclosure>

                {(selectedMatchingSubjects.length > 1 || (selectedHasFullText && manualSubjectReady && onManualDecision)) &&
                  <ActionGroup className="portfolio-form-actions notes-actions">
                  {selectedMatchingSubjects.length > 1 ? <label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>研究档案</span><Select required aria-label="本篇笔记的研究档案" value={selectedMatchingSubjectId ?? ""} onChange={(event) => { const value = event.target.value; setSubjectOverrides((current) => ({ ...current, [selectedNoteId]: value })); if (value) onSelectSubject(value); }}><option value="">选择对应研究档案</option>{selectedMatchingSubjects.map((item) => { const candidate = asDict(item.subject); const candidateId = text(candidate.subject_id, ""); return <option key={candidateId} value={candidateId}>{text(candidate.title, "无标题的研究标的")} · {displayCode(candidate.status)}</option>; })}</Select><small>多个研究标的使用了该标的。需进行选择，系统不会自动推断。</small></label> : null}
                    {selectedHasFullText && manualSubjectReady && onManualDecision && (
                      <ActionButton disabled={manualDecisionDisabled}
                        onClick={() => { void onManualDecision(selected, selectedMatchingSubjectId); }}>
                        单独记录决策
                      </ActionButton>
                    )}
                  </ActionGroup>}

                {!selectedInstrumentIdForContext ? <div className="inline-error">标的资产身份未确定。持仓与交易周期无法验证，决策复核在关联身份前仍不可用。</div> : null}

                {selectedInterpretationStatus === "FAILED" ? <div className="notes-recovery"><strong>分析失败</strong><span>{text(selectedInterpretation.error_code, "无法生成正式草稿。")}</span>{selectedRevisionId ? <ActionButton busy={analysisBusyId === selectedRevisionId} onClick={() => onAnalyzeRevision(selectedRevisionId)}>重试分析</ActionButton> : null}</div> : null}

                <Disclosure key={`summary-${selectedRevisionId}`} title="版本摘要" variant="compact" defaultOpen={!selectedReady}>
                <section className="notes-summary">
                  <header className="notes-section-heading">
                    <div>
                      <span className="card-kicker">版本摘要</span>
                      <h4>本次变化</h4>
                    </div>
                    {selectedReady ? (
                      <Badge
                        value={text(
                          selectedPayload.change_relation,
                          "重大变更",
                        )}
                      />
                    ) : null}
                  </header>
                  <p className="notes-section-copy">
                    {noteSummary(selectedRevision, selectedPayload)}
                  </p>
                  {selectedRevision.source_timestamp ? (
                    <small className="notes-source-meta">
                      来源时间戳 {formatDate(selectedRevision.source_timestamp)}
                    </small>
                  ) : null}
                </section>
                </Disclosure>

                {excerptPayload && <section className="notes-section" aria-label="已存摘录分析">
                  <h3>已存摘录分析</h3>
                  <p>{text(excerptPayload.material_change_summary)}</p>
                  <p>覆盖范围仅限于最新缓存文本。完整笔记复核需完整源数据。</p>
                  <ul>{listOf<string>(excerptPayload, "missing_evidence").map((gap, index) => <li key={index}>{gap}</li>)}</ul>
                </section>}
                <ObservationVerification key={`verification-${selectedRevisionId}`} revision={selectedRevision}
                  interpretation={selectedInterpretation} instrumentId={selectedInstrumentIdForContext}
                  subjectId={selectedMatchingSubjectId} />
                <InvestmentProcessEntry key={`process-${selectedRevisionId}`} anchor={{ kind: "note", note_revision_id: selectedRevisionId }} />

                <section className="notes-section">
                  <header className="notes-section-heading">
                    <div>
                      <span className="card-kicker">情景对照</span>
                      <h4>当前观点</h4>
                    </div>
                    {selectedReady ? <Badge value="4 SCENARIOS" /> : null}
                  </header>
                  {selectedReady ? (
                    <div className="notes-scenario-grid">
                      {SCENARIOS.map((scenario) => {
                        const value = scenarioFor(selectedScenarios, scenario);
                        return (
                          <article className="notes-scenario-card" key={scenario}>
                            <header>
                              <strong>{displayCode(scenario)}</strong>
                              <Badge value={upper(value?.action, "REVIEW")} />
                            </header>
                            <p>{text(value?.condition, "无条件记录。")}</p>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="notes-safety">
                      {!selectedHasFullText
                        ? "全文笔记分析和决策复核需要完整来源。"
                        : selectedInterpretationStatus === "FAILED"
                          ? "该全文修订的分析失败。请重新分析以生成四情景视图。"
                          : "该分析尚未准备就绪以进行全文修订。请分析笔记以生成四情景视图。"}
                    </p>
                  )}
                  {selectedReady && selectedViewpoints.length > 0 ? (
                    <div className="notes-viewpoints">
                      <span className="card-kicker">解读来源</span>
                      {selectedViewpoints.map((viewpoint, index) => (
                        <article key={`${text(viewpoint.speaker_label)}-${index}`}>
                          <header>
                            <strong>{text(viewpoint.speaker_label, "USER")}</strong>
                            <Badge value={upper(viewpoint.direction)} />
                          </header>
                          <p>{text(viewpoint.summary)}</p>
                        </article>
                      ))}
                    </div>
                  ) : null}
                </section>

                <section className="notes-section notes-context">
                  <header className="notes-section-heading">
                    <div>
                      <span className="card-kicker">账户快照</span>
                      <h4>持仓与周期</h4>
                    </div>
                  </header>
                  {renderedPositionContext || renderedCyclesContext ? (
                    <div className="notes-context-grid">
                      {renderedPositionContext ? (
                        <div className="notes-context-slot">
                          <span>持仓</span>
                          {renderedPositionContext}
                        </div>
                      ) : null}
                      {renderedCyclesContext ? (
                        <div className="notes-context-slot">
                          <span>交易周期</span>
                          {renderedCyclesContext}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="card-note">
                      此视图中未提供仓位和周期上下文。
                    </p>
                  )}
                </section>

                <section className="notes-section notes-history">
                  <Disclosure
                    onToggle={(open) => {
                      if (open) void loadHistory(selectedNoteId);
                    }}
                    title="历史版本"
                    variant="compact"
                  >
                    <HistoryContent
                      noteId={selectedNoteId}
                      history={historyByNote[selectedNoteId] ?? []}
                      historyBusy={historyBusy}
                      historyError={historyError[selectedNoteId]}
                    />
                  </Disclosure>
                </section>

                {selectedReady && selectedReview.status ? <ObservationContext key={`review-context-${selectedRevisionId}`} revisionId={selectedRevisionId} /> : null}

                <ActionGroup className="portfolio-form-actions notes-actions">

                  <LinkButton
                    href={selectedResearchHref}
                    onClick={() => {
                      if (selectedMatchingSubjectId) {
                        onSelectSubject(selectedMatchingSubjectId);
                      }
                    }}
                  >
                    查看研究档案
                  </LinkButton>
                  {selectedReady && selectedMatchingSubjectId && !["ADOPTED", "NO_ACTION"].includes(upper(selectedReview.status)) ? (
                    <ActionButton
                      busy={reviewBusyId === text(selectedRevision.note_revision_id, "")}
                      busyLabel="正在准备深入复查…"
                      onClick={() => { void onReviewDecision(selected, selectedMatchingSubjectId); }}
                    >
                      审阅观点变化
                    </ActionButton>
                  ) : null}
                  {selectedReady && !["ADOPTED", "NO_ACTION"].includes(upper(selectedReview.status, "PENDING")) ? (
                    <Button type="button" onClick={() => { void onDeferReview(selected, selectedMatchingSubjectId); }}>
                      推迟复查
                    </Button>
                  ) : null}
                  {selectedHasFullText &&
                  !selectedReady &&
                  selectedRevisionId ? (
                    <ActionButton
                      busy={analysisBusyId === selectedRevisionId}
                      onClick={() => onAnalyzeRevision(selectedRevisionId)}
                    >
                      {selectedInterpretationStatus === "FAILED"
                        ? "重试分析"
                        : "分析笔记"}
                    </ActionButton>
                  ) : null}
                  {!selectedHasFullText ? (
                    <small>
                      完整笔记分析与采纳需完整来源支持。
                    </small>
                  ) : null}
                </ActionGroup>
              </>
            ) : (
              <p className="observation-empty-inline">
                请选择一条笔记以查看其最新思考。
              </p>
            )}
          </section>
        </div>
      )}
      {syncMessage ? (
        <div className="inline-success" role="status" aria-live="polite">
          {syncMessage}
        </div>
      ) : null}
      <ErrorNote>{syncError}</ErrorNote>
    </Card>
  );
}
