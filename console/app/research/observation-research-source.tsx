"use client";

import { displayCode } from "../lib/display-code";
import { textTrimmed as text } from "../lib/coerce";
import type { ObservationResearchSeed } from "../lib/observation-research-draft";
import { ActionGroup, Badge, Card, Disclosure, ErrorNote, formatDate, shortId } from "../components/ui";
import { Button } from "../components/ui/controls";
import { OriginalNoteDisclosure } from "../components/original-note-reader";

type ObservationResearchSourceProps = {
  seed: ObservationResearchSeed | null;
  subjectInstrumentId: string;
  thesisEditorOpen: boolean;
  planEditorOpen: boolean;
  noteInEditor?: boolean;
  actionsDisabled?: boolean;
  onUseThesis: () => void;
  onUsePlan: () => void;
};

export function ObservationResearchSource({
  seed,
  subjectInstrumentId,
  thesisEditorOpen,
  planEditorOpen,
  noteInEditor = false,
  actionsDisabled = false,
  onUseThesis,
  onUsePlan,
}: ObservationResearchSourceProps) {
  if (!seed) return null;
  const sourceInstrumentId = text(seed.source.instrument_id, "");
  const instrumentMatches = Boolean(sourceInstrumentId && subjectInstrumentId && sourceInstrumentId === subjectInstrumentId);
  const canImport = Boolean(seed.ready && instrumentMatches && !actionsDisabled);
  const full = seed.source.coverage === "FULL";
  const canDraft = (full || seed.ready) && instrumentMatches && !actionsDisabled;
  const fullReviewText = "fullReviewText" in seed && typeof seed.fullReviewText === "string" ? seed.fullReviewText : "";
  return (
    <Card className="research-observation-source" kicker="复核来源" title="从笔记创建投资判断">
      <div className="research-observation-source-meta">
        <div><span>来源笔记</span><strong>{text(seed.source.title, "未命名笔记")}</strong><small>{shortId(seed.source.note_revision_id)} · v{seed.source.note_version} · {formatDate(seed.source.observed_at)}</small></div>
        <div><span>分析</span><strong>{displayCode(text(seed.source.analysis_kind, "不可用"))}</strong><small>{text(seed.source.model, "模型不可用")} · {text(seed.source.provider, "服务商不可用")}</small></div>
        <Badge value={instrumentMatches ? "标的匹配" : "标的检查必需"} tone={instrumentMatches ? "good" : "warn"} />
      </div>
      {!instrumentMatches ? <ErrorNote>导入字段在研究标的主合约与之完全匹配前将被禁用 {sourceInstrumentId || "源标的"}.</ErrorNote> : null}
      {!seed.ready && <p>{full
        ? "查看原始笔记并在此处填写你的投资判断。"
        : "需提供完整笔记才能从该来源启动投资判断。"}</p>}
      {full && !noteInEditor && <OriginalNoteDisclosure key={seed.source.note_revision_id} revision={seed.source.note_revision_id} />}
      {seed.ready ? <>
        <section className="research-observation-source-section">
          <header><strong>用户投资判断预览</strong><small>可编辑的种子，未自动提交候选。</small></header>
          <p>{text(seed.thesis.statement, "未解析出用户的投资判断陈述。")}</p>
        </section>
        {seed.keyLevels.length > 0 ? <section className="research-observation-source-section"><header><strong>关键水平参考</strong><small>使用前请先验证发言者、日期和角色。</small></header><ul>{seed.keyLevels.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section> : null}
        {seed.otherViewpoints.length > 0 ? <section className="research-observation-source-section"><header><strong>其他发言人引用</strong><small>仅作上下文参考，不会复制到用户投资判断中。</small></header>{seed.otherViewpoints.map((item, index) => <p key={`${item.speaker}-${index}`}><strong>{item.speaker}</strong> · {item.summary}</p>)}</section> : null}
        {fullReviewText ? <Disclosure className="research-observation-source-details" title="解析复核详情" variant="compact"><pre>{fullReviewText}</pre></Disclosure> : null}
      </> : null}
      {seed.warnings.length > 0 ? <div className="research-observation-source-warnings"><strong>来源警告</strong>{seed.warnings.map((warning, index) => <p key={`${warning}-${index}`}>{warning}</p>)}</div> : null}
      <ActionGroup className="research-observation-source-actions">
        <Button type="button" disabled={!canDraft || thesisEditorOpen} onClick={onUseThesis}>
          {thesisEditorOpen ? "投资判断编辑器打开" : seed.ready ? "在投资判断中使用复核" : "笔记中草拟投资判断"}
        </Button>
        <Disclosure title="可选交易计划" variant="compact">
          <p>用于指定仓位大小、预算及执行条件时。</p>
          <Button type="button" disabled={!canImport || planEditorOpen} onClick={onUsePlan}>{planEditorOpen ? "计划编辑器打开" : "在交易计划草稿中使用复核"}</Button>
        </Disclosure>
      </ActionGroup>
    </Card>
  );
}
