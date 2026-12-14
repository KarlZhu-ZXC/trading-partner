"use client";

import { displayCode } from "../lib/display-code";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Maximize2, Minimize2, PanelRight, RotateCw } from "lucide-react";
import { ChartRecordLink } from "./chart-record-link";
import { remember } from "../lib/reading-shelf";
import type { Passage } from "../lib/note-comparison";
import { PassageComparison } from "./reading-tools";
import { showInstrument } from "../lib/saved-workspace";
import { NoteAccountContext, useNoteAccountContext } from "./note-account-context";
import { NoteHistory } from "./note-history";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { NoteAnalysisContext, type AnalysisSource } from "./note-analysis-context";
import { NotePositionPreview } from "./note-position-preview";
import { NoteStagedPositionPreview } from "./note-staged-position-preview";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { NoteConclusion } from "./note-conclusion";
import { NoteConversation } from "./note-conversation";
import { NoteProviderReference, savedProviderCodes } from "./note-provider-reference";
import { textStringified as text } from "../lib/coerce";
import { OriginalNotePassage, useOriginalNote } from "./original-note-reader";
import { Button, Disclosure, IconButton, LinkButton, formatDate } from "./ui";
import styles from "../styles/note-desk.module.css";

type Dict = Record<string, unknown>;

export function NoteReader({ item, showHistory = true, onClose, compare, focus, toggleFocus, star }: {
  item: Dict; showHistory?: boolean; onClose?: () => void; compare?: Passage;
  focus?: boolean; toggleFocus?: () => void; star?: ReactNode;
}) {
  const revision = text(item.note_revision_id);
  const [analysisSummary, setAnalysisSummary] = useState({ summary: "C1：尚未填写假设。\nB1：未读取技术摘要。", valid: true });
  const [positionSummary, setPositionSummary] = useState({ summary: "A1：未计算仓位预览。", valid: true });
  const [stagedSummary, setStagedSummary] = useState({ summary: "A3：未计算分阶段假设。", valid: true });
  const [analysisDirty, setAnalysisDirty] = useState(false);
  const [positionDirty, setPositionDirty] = useState(false);
  const [stagedDirty, setStagedDirty] = useState(false);
  const [conclusionDirty, setConclusionDirty] = useState(false);
  const [savedSummary, setSavedSummary] = useState("");
  const [historySources, setHistorySources] = useState<AnalysisSource[]>([]);
  const updateAnalysis = useCallback((summary: string, valid: boolean) => setAnalysisSummary({ summary, valid }), []);
  const summary = `笔记分析与仓位 · 个人记录\n笔记版本：${revision}\n笔记时间：${text(item.observed_at)}\n${analysisSummary.summary}\n\n${positionSummary.summary}\n\n${stagedSummary.summary}\n此摘要可编辑，不是系统认证回执；未改变正式判断、计划或订单。`;
  useNoteDraftGuard(conclusionDirty || ((analysisDirty || positionDirty || stagedDirty) && summary !== savedSummary));
  const addHistorySource = useCallback((source: AnalysisSource) => setHistorySources(previous => [...previous.filter(value => value.id !== source.id), source].slice(-30)), []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { reload: reloadAccounts, ...accounts } = useNoteAccountContext(revision, typeof item.instrument_id === "string" ? item.instrument_id : null);
  const reader = useOriginalNote(revision);
  const { passage, author, block, offset } = reader;
  const sources = useMemo(() => {
    if (!passage) return historySources;
    return [...historySources, {
      id: `${revision}:block:${block}:${offset}`, revision, blockIndex: block, textOffset: offset,
      label: `当前已读段落 ${block + 1} · 偏移 ${offset}`,
      attribution: `${displayCode(passage.speaker_kind)} · ${text(author, "作者未提供")}`,
    }];
  }, [passage, author, block, offset, historySources, revision]);
  const symbolLabel = text(item.instrument_id, "").split(":").at(-1)
    || savedProviderCodes(item.related_provider_codes)[0]
    || "尚未匹配标的";
  const current: Passage | undefined = passage && item.coverage === "FULL" && offset === 0
    && passage.next_text_offset == null && !passage.content_redacted ? {
      note: text(item.note_id, ""), revision, version: Number(item.version), block,
      author: text(author, ""), speaker: text(passage.speaker_kind, ""), text: text(passage.text, ""),
      date: text(reader.blocks.find(b => b.index === block)?.section_date, ""),
    } : undefined;
  const [showContext, setShowContext] = useState(true);
  const id = typeof item.instrument_id === "string" ? item.instrument_id : "";
  useEffect(() => {
    if (showHistory && passage) remember("recent", revision);
  }, [showHistory, revision, passage]);
  return <section aria-label="笔记原文与相关记录" className={styles.reading}>
    <div className={styles.readerBar}>
      {onClose && <Button size="sm" onClick={onClose}><ArrowLeft />返回列表</Button>}
      <span className={styles.instrument}>{symbolLabel}</span>
      <div className={styles.readingActions}>
        {star}
        {toggleFocus && <IconButton size="sm" title={focus ? "退出专注" : "专注阅读"} aria-label="专注阅读" aria-pressed={focus} onClick={toggleFocus}>
          {focus ? <Minimize2 /> : <Maximize2 />}
        </IconButton>}
        {!focus && <IconButton size="sm" aria-label="显示相关资料" aria-expanded={showContext}
          title={showContext ? "收起相关资料" : "展开相关资料"} onClick={() => setShowContext(v => !v)}><PanelRight /></IconButton>}
      </div>
    </div>
    <div className={styles.readerColumns} data-side={showContext && !focus && showHistory}>
      <div className={styles.reader}>
        <header className={styles.readerHeader}>
          <h3 className={styles.readerTitle}>{text(item.title)}</h3>
          <p className={styles.readerMeta}>第 {text(item.version)} 版 · {item.source_timestamp ? "编辑 " + formatDate(item.source_timestamp) : "编辑时间未知"} · 同步 {formatDate(item.observed_at)}</p>
        </header>
        <OriginalNotePassage reader={reader} coverage={item.coverage} reading resumable={showHistory} />
        {compare && current && compare.note === current.note && compare.revision !== revision &&
          <PassageComparison anchor={compare} current={current} />}
        <NoteProviderReference codes={savedProviderCodes(item.related_provider_codes)} />
        <div className={styles.readerToolbar}>
          {id && <>
            <Button size="sm" variant="primary" wrap onClick={() => showInstrument(id)}>打开标的工作区</Button>
            <ChartRecordLink item={{ kind: "note", ref: revision, instrument_id: id }} label="查看图表" />
          </>}
          {item.coverage === "FULL" && id &&
            <LinkButton size="sm" wrap href={`/research?draft=thesis&note_revision_id=${encodeURIComponent(revision)}`}>起草研究判断</LinkButton>}
          {item.coverage === "FULL" &&
            <LinkButton size="sm" wrap href={`/decision-workbench?note_revision_id=${encodeURIComponent(revision)}#notes`}>在日志中复盘</LinkButton>}
          <IconButton size="sm" aria-label="重新读取笔记" title="重新读取笔记" onClick={() => { reloadAccounts(); reader.reload(); }}><RotateCw /></IconButton>
        </div>
        <small className={styles.readerMeta}>保留笔记原意。正式判断需单独确认。</small>
      </div>
      <aside hidden={!showContext || focus} className={styles.context} aria-label="笔记相关资料">
        <NoteAccountContext {...accounts} />
        <InvestmentProcessEntry key={`process-${revision}`} anchor={{ kind: "note", note_revision_id: revision }} />
      </aside>
    </div>
    <div className={styles.editorStack} hidden={focus}>
      {item.coverage === "FULL" && <Disclosure title="分析与仓位">
        <p>按需核对理由、读取技术位置或测算一个目标仓位。各区域可跳过。未保存草稿仅在本页内存中，刷新或离开可能丢失；历史笔记旁采用的是本次选择的账户与技术资料。</p>
        <Disclosure title="怎么填写与保存" variant="compact">
          <ol>
            <li><strong>判断依据（C1）：</strong>点击「添加关键假设」，写下判断、支持材料、反方或缺口、再检查条件。想引用原文时，从上方原文选择已读来源。</li>
            <li><strong>技术位置（B1）：</strong>点击「读取技术摘要」，分别查看日线、周线与资料时间。读取失败时可以继续填写其他区域。</li>
            <li><strong>仓位预览（A1）：</strong>点击「读取已保存账户」，选择快照，填写假设成交价和调整后的目标仓位。例如填 5 表示目标为账户净资产的 5%。压力价可空；填好后点击「测算」，比较前后变化。</li>
            <li><strong>保存结论：</strong>展开下方「我的结论」，点击「附到我的结论」，检查并编辑文字，再点击「保存我的结论」。看到保存成功后，可用「阅读已存结论」回读。</li>
          </ol>
          <p>三个区域都可跳过。改过仓位参数后需重新测算，或选择「省略本次仓位预览」，再追加摘要。保存前请核对结论里的摘要是否对应最新输入。</p>
        </Disclosure>
        <NoteAnalysisContext revision={revision} observedAt={typeof item.observed_at === "string" ? item.observed_at : null} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} sources={sources} onSummaryChange={updateAnalysis} onDirtyChange={setAnalysisDirty} />
        <NotePositionPreview revision={revision} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} onSummaryChange={setPositionSummary} onDirtyChange={setPositionDirty} />
        <NoteStagedPositionPreview revision={revision} instrumentId={typeof item.instrument_id === "string" ? item.instrument_id : null} onSummaryChange={setStagedSummary} onDirtyChange={setStagedDirty} />
        <p>要保留本次思考，请在下方「我的结论」中选择「附到我的结论」，检查后显式保存。</p>
      </Disclosure>}
      {item.coverage !== "FULL" && <p>缓存原文可以阅读；正式审阅仍需完整来源版本。</p>}
      {item.coverage === "FULL" && <Disclosure title="我的结论">
        <NoteConclusion key={revision} revision={revision} analysis={{ summary, valid: analysisSummary.valid && positionSummary.valid && stagedSummary.valid }} onDirtyChange={setConclusionDirty} onSaved={savedBody => { if (savedBody?.includes(summary)) setSavedSummary(summary); }} />
      </Disclosure>}
      {showHistory && <Disclosure title="思考历史" onToggle={open => { if (open) setHistoryOpen(true); }}>
        {historyOpen && <NoteHistory key={revision} revision={revision} onSource={addHistorySource}
          renderReader={row => <NoteReader key={text(row.note_revision_id)} item={{ ...row, observed_at: row.at }} showHistory={false} compare={current} />} />}
      </Disclosure>}
      <Disclosure title="相关讨论">
        <NoteConversation revision={revision} coverage={item.coverage} />
      </Disclosure>

    </div>
  </section>;
}
