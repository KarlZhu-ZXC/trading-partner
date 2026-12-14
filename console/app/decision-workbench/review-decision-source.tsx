"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState } from "react";
import { HistoricalTradePlan } from "../components/historical-trade-plan";
import { matchesConclusionScope } from "../components/note-conversation";
import { OriginalNotePassage, useOriginalNote } from "../components/original-note-reader";
import { ReplayThesisDefinitions } from "../components/replay-thesis-definitions";
import { ActionGroup, Button, DescriptionList, Disclosure, Empty, ErrorNote } from "../components/ui";
import { getJson } from "../lib/api";
import { textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { decisionSourceRecord as record, decisionSourceRows as rows, matchesReviewDecision, reviewDecisionBinding, reviewDecisionPath, type DecisionSourceIdentity, type ReviewDecisionBinding } from "../lib/review-decision-source";

type Dict = Record<string, unknown>;

function DecisionNotePassages({ revision, decisionId, cutoff }: { revision: string; decisionId: string; cutoff: string }) {
  const reader = useOriginalNote(revision, note => note.coverage === "FULL"
    && matchesConclusionScope(note, { decision_id: decisionId, decided_at: cutoff }), decisionId);
  return <OriginalNotePassage reader={reader} coverage="FULL" />;
}

function DecisionNote({ replay, decisionId }: { replay: Dict; decisionId: string }) {
  const [open, setOpen] = useState(false);
  const revision = replay.external_note_revision_id;
  if (typeof revision !== "string" || !revision) return null;
  const cutoff = historicalTime(replay.cutoff);
  const visible = cutoff !== null && rows(replay.sources).some(row => {
    const source = record(row.source), recorded = historicalTime(row.recorded_at);
    const fact = historicalTime(row.fact_at);
    return source.kind === "OBSERVATION" && source.source_id === revision
      && recorded !== null && recorded <= cutoff && (row.fact_at === null || (fact !== null && fact <= cutoff));
  });
  if (!visible) return <p>在决策截止时无法验证所链接的笔记版本。</p>;
  return <Disclosure title="阅读原始决策笔记" variant="compact" onToggle={setOpen}>
    {open && <DecisionNotePassages revision={revision} decisionId={decisionId} cutoff={text(replay.cutoff)} />}
  </Disclosure>;
}

function ExactDecisionSource({ binding, item }: { binding: DecisionSourceIdentity; item?: ReviewDecisionBinding }) {
  const [opened, setOpened] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Dict | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { subjectId, decisionId, firstSeenAt } = binding;
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    setBusy(true); setFailed(false);
    getJson(reviewDecisionPath(binding), controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const result = record(record(value).data);
      if (!matchesReviewDecision(result, binding)) { setFailed(true); return; }
      setData(result);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [opened, attempt, subjectId, decisionId, firstSeenAt]);
  const coverage = record(data?.coverage);
  const coverageMissing = Object.keys(coverage).length === 0 || Object.values(coverage).some(value => !["COMPLETE", "NOT_APPLICABLE"].includes(String(value)));
  return <section aria-label={`原始决策 ${decisionId}`}>
    <ActionGroup className="page-actions"><Button disabled={opened && busy} onClick={() => { if (opened) setAttempt(value => value + 1); else setOpened(true); }}>{opened && busy ? "阅读原始决策…" : opened ? "重新加载原决策" : "复核原始决策"}</Button>
      {opened && <Button onClick={() => { setOpened(false); setData(null); }}>关闭原决策</Button>}</ActionGroup>
    {opened && <>
      {item && <p>复核项目 {item.reviewItemId} · v{item.reviewItemVersion} · 首次观察时间 {firstSeenAt}.</p>}
      {busy && <p role="status">正在读取指定的已保存决策…</p>}
      {failed && <ErrorNote role="alert">{data
        ? "重新加载失败。最后已验证的原始决策仍显示。重新加载以重试。"
        : "原始决策不可用或与本来源不匹配。请重新加载以尝试。"}</ErrorNote>}
      {data && <>
        <h4>{text(data.title)}</h4><p>{text(data.rationale)}</p>
        <DescriptionList columns={2} items={[
          { label: "研究标的", value: subjectId }, { label: "原始决策", value: decisionId },
          { label: "决策截止时间", value: text(data.cutoff) }, { label: "记录时间", value: text(data.recorded_at) },
        ]} />
        <p>这是原始决策及其固定的历史背景。后续证据和今日的投资判断超出了此视图范围。回溯型决策以事件时间作为截止点，其理由仍保持为已保存的记录背景。</p>
        {coverageMissing && <ErrorNote>历史覆盖不完整或不可用。缺少历史记录并不意味着没有证据或没有未解决的问题。</ErrorNote>}
        <DecisionNote key={JSON.stringify([data.external_note_revision_id, data.cutoff])} replay={data} decisionId={decisionId} />
        <section aria-label="原始固定投资判断"><h4>已固定的投资判断修订及假设</h4>
          {rows(data.revisions).length === 0 ? <Empty>在此截止时间点，没有已固定的投资判断修订版本。</Empty> : rows(data.revisions).map(revision => <Disclosure key={text(revision.revision_id)} title={text(revision.statement)} description={`投资判断 ${text(revision.thesis_id)} · v${text(revision.revision_no)} · ${text(revision.revision_id)}`}>
            <p>{text(revision.rationale)}</p><p>已确认 {text(revision.confirmed_at)} · {displayCode(revision.confirmed_by)}</p>
            <p>原始失效条件检查： {text(revision.invalidation_check_note, "未记录")}</p>
            {rows(revision.assumptions).length === 0 && <p>此已固定的修订版本中没有可用的假设。</p>}
            <ReplayThesisDefinitions revision={revision} cutoff={data.cutoff} />
          </Disclosure>)}
        </section>
        <HistoricalTradePlan replay={data} subjectId={subjectId} decisionId={decisionId} />
        <Disclosure title="历史覆盖范围及排除项" variant="compact">
          <DescriptionList columns={2} items={Object.entries(coverage).map(([label, value]) => ({ label: displayCode(label), value: displayCode(value) }))} />
          {Array.isArray(data.warnings) && data.warnings.length > 0 && <ul>{data.warnings.map((warning, index) => <li key={index}>{displayCode(warning)}</li>)}</ul>}
          {rows(data.excluded_references).map((item, index) => <p key={index}>{text(item.reference_id)} · {displayCode(item.reason)}</p>)}
        </Disclosure>
        {item && <p>使用提醒中的独立复核操作，决定是否取代此决策。</p>}
      </>}
    </>}
  </section>;
}

export function ReviewDecisionSource({ item }: { item: Dict }) {
  if (item.source_type !== "DECISION_REVIEW_DUE") return null;
  const binding = reviewDecisionBinding(item);
  return binding ? <ExactDecisionSource key={JSON.stringify(binding)} binding={binding} item={binding} /> : <ErrorNote>提醒中的决策来源信息不完整。阅读前请先刷新复核队列。</ErrorNote>;
}

export function FollowUpDecisionSource({ subjectId, decisionId, firstSeenAt }: DecisionSourceIdentity) {
  return <ExactDecisionSource key={JSON.stringify([subjectId, decisionId, firstSeenAt])} binding={{ subjectId, decisionId, firstSeenAt }} />;
}
