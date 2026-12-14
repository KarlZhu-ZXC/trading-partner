"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { HistoricalTradePlan } from "../components/historical-trade-plan";
import { ReplayThesisDefinitions } from "../components/replay-thesis-definitions";
import { Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FilterBar, FormField, Select, TextLink, formatDate } from "../components/ui";
import { useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import type { SharedEvidenceLinksRead } from "./evidence-impact-panel";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { ReplayQuestionSource, ReplaySource, replaySourceIdentity } from "./replay-source";

type Dict = Record<string, unknown>;
const rows = (value: unknown): Dict[] => Array.isArray(value) ? value.map(asObject) : [];

function HistoricalImpactLocation({ impact, subjectId, cutoff }: { impact: Dict; subjectId: string; cutoff: unknown }) {
  if (impact.source_available !== true) return <p>原始来源不可用。已保留复核链接。</p>;
  const source = asObject(impact.source);
  const at = historicalTime(impact.source_reviewed_as_of);
  const confirmed = historicalTime(impact.confirmed_at);
  const visibleBy = historicalTime(cutoff);
  if (impact.subject_id !== subjectId || typeof source.kind !== "string" || typeof source.source_id !== "string" || !source.source_id
    || confirmed === null || visibleBy === null || confirmed > visibleBy
    || (impact.source_reviewed_as_of != null && (at === null || at > confirmed))) {
    return <ErrorNote>在决策截止时间点无法验证已保存的位置。</ErrorNote>;
  }
  return <SavedEvidenceLocation subjectId={subjectId} source={{
    kind: source.kind, source_id: source.source_id,
    monitor_id: typeof source.monitor_id === "string" ? source.monitor_id : null,
    rule_code: typeof source.rule_code === "string" ? source.rule_code : null,
  }} locator={impact.source_locator} asOf={impact.source_reviewed_as_of} />;
}

export function DecisionReplayPanel({ subjectId, linksRead, linkedDecisionId = "" }: {
  subjectId: string; linksRead: SharedEvidenceLinksRead; linkedDecisionId?: string;
}) {
  const [selected, setSelected] = useState(linkedDecisionId);
  const [requested, setRequested] = useState(linkedDecisionId);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (linkedDecisionId) {
      anchor.current?.focus({ preventScroll: true });
      anchor.current?.scrollIntoView({ block: "start" });
    }
  }, [linkedDecisionId]);
  const choices = rows(asObject(asObject(linksRead.data).data).decisions);
  const request = useApi<{ data: Dict }>(`/api/research/${encodeURIComponent(subjectId)}/decisions/${encodeURIComponent(requested)}/replay`, { enabled: Boolean(requested) });
  const result = request.data?.data;
  const choice = choices.find(decision => decision.decision_id === requested);
  const cutoff = historicalTime(result?.cutoff), recorded = historicalTime(result?.recorded_at);
  const replay = result?.subject_id === subjectId && result?.decision_id === requested && requested === selected
    && cutoff !== null && recorded !== null && cutoff <= recorded
    && (!choice || historicalTime(choice.decided_at) === cutoff) ? result : null;
  const coverage = asObject(replay?.coverage);
  const incomplete = Object.values(coverage).some((status) => status !== "COMPLETE" && status !== "NOT_APPLICABLE");
  return <div tabIndex={linkedDecisionId ? -1 : undefined} ref={anchor}><Card id="research-decision-replay" className="research-context-card" kicker="历史背景" title="决策回放" description="在决策时间点已可获取的记录将在此视图中展示。后续证据和答案将不在本视图中显示。">
    <FilterBar aria-label="决策回放控制">
      <FormField label="已复核决策" required><Select required value={selected} disabled={linksRead.loading} onChange={(event) => { setSelected(event.target.value); setRequested(""); }}>
        <option value="">选择一个决策</option>
        {linkedDecisionId && !choices.some(decision => decision.decision_id === linkedDecisionId) && <option value={linkedDecisionId}>{linkedDecisionId}</option>}
        {choices.map((decision) => <option key={text(decision.decision_id)} value={text(decision.decision_id)}>{text(decision.title)} · {formatDate(decision.decided_at)}</option>)}
      </Select></FormField>
      <Button disabled={!selected || request.loading && Boolean(requested)} onClick={() => { if (selected === requested) request.refresh(); else setRequested(selected); }}>{request.loading && requested ? "加载回放…" : "加载回放"}</Button>
    </FilterBar>
    {linksRead.error && <ErrorNote>无法刷新决策选项。 {linksRead.error}</ErrorNote>}
    {asObject(asObject(asObject(linksRead.data).data).coverage).decisions === "PARTIAL" && <p role="status">仅列出可用的决策选项。</p>}
    {!linkedDecisionId && !linksRead.loading && !linksRead.error && choices.length === 0 && <Empty>该研究标的暂无经过复核的决策。</Empty>}
    {requested && request.error && <ErrorNote>{request.error}</ErrorNote>}
    {requested && result && !replay && !request.loading && <ErrorNote>回放响应未匹配所选的决策、研究标的或截止时间。</ErrorNote>}
    {requested && request.loading && <p role="status">正在读取所选的历史范围…</p>}
    {replay && <>
      {request.error && <p role="status">显示上一次回放结果，其刷新失败。</p>}
      <DescriptionList columns={3} items={[{ label: "决策", value: text(replay.title) }, { label: "决策截止时间", value: text(replay.cutoff) }, { label: "稍后记录", value: text(replay.recorded_at) }]} />
      <p>截止时间使用决策事件时间，包括回溯记录。保存的决策理由以记录上下文形式显示。</p>
      <Disclosure title="决策记录"><p>{text(replay.rationale)}</p><small>{text(replay.decision_id)}</small></Disclosure>
      <HistoricalTradePlan replay={replay} subjectId={subjectId} decisionId={requested} />
      {incomplete && <p role="status">历史覆盖不完整。缺失历史并不意味着没有证据或未解决的问题。</p>}
      <section aria-label="历史假设"><h3>投资判断修订与假设</h3>
        {rows(replay.revisions).map((revision) => <article key={text(revision.revision_id)} className="research-selection-item"><div>
          <strong>{text(revision.statement)}</strong><small>修订 {text(revision.revision_id)} · 已确认 {text(revision.confirmed_at)}</small>
          <ReplayThesisDefinitions revision={revision} cutoff={replay.cutoff} />
        </div></article>)}
        {rows(replay.revisions).length === 0 && <Empty>在此截止点，暂无已固定的投资判断修订。请查看下方的覆盖情况。</Empty>}
      </section>
      <section aria-label="历史来源"><h3>当时可用的来源</h3>
        {rows(replay.sources).map((source) => <ReplaySource key={replaySourceIdentity(source.source)}
          row={source} subjectId={subjectId} cutoff={replay.cutoff} />)}
        {rows(replay.sources).length === 0 && <Empty>此历史时间段内无来源记录。请查看下方的覆盖范围。</Empty>}
      </section>
      <section aria-label="历史证据关联"><h3>已复核的链接已可用</h3>
        {rows(replay.impacts).map((impact) => <article key={text(impact.impact_id)} className="research-selection-item"><div><p><Badge value={text(impact.stance).toUpperCase()} /> {text(impact.rationale)}</p><small>{replaySourceIdentity(impact.source)} · 假设 {text(impact.assumption_id)} · v{text(impact.version)}</small><HistoricalImpactLocation impact={impact} subjectId={subjectId} cutoff={replay.cutoff} /></div></article>)}
        {rows(replay.impacts).length === 0 && <p>本切片中无可用链接。</p>}
      </section>
      <section aria-label="问题已存在"><h3>问题已存在</h3>
        {rows(replay.questions).map((question) => {
          const details = asObject(question.details_at_cutoff);
          return <article key={text(question.question_id)} className="research-selection-item"><div>
          <p>{text(question.text)}</p><small>报价 {text(question.asked_at)} · {text(question.question_id)}</small>
          {question.history_availability === "COMPLETE" && typeof question.status_at_cutoff === "string"
            ? <p><Badge value={question.status_at_cutoff.toUpperCase()} /> · v{text(question.version_at_cutoff)} 在决策截止时</p>
            : <p>历史状态不可用</p>}
          {question.history_availability === "COMPLETE" && question.details_at_cutoff != null && <DescriptionList items={[
            { label: "决策截止时间", value: text(details.due_at, "无截止时间") },
            ...(Array.isArray(details.evidence_requirements) && details.evidence_requirements.length > 0
              ? [{ label: "证据要求", value: <ul>{details.evidence_requirements.map(value => <li key={text(value)}>{text(value)}</li>)}</ul> }] : []),
            ...(typeof details.progress_note === "string" ? [{ label: "进展", value: details.progress_note }] : []),
            ...(typeof details.answer_summary === "string" && typeof details.answered_at === "string"
              ? [{ label: "答案已确认", value: details.answer_summary }, { label: "回答时间", value: details.answered_at }] : []),
            ...(typeof details.closed_reason === "string" ? [{ label: "关闭原因", value: details.closed_reason }] : []),
          ]} />}
          {rows(question.confirmed_changes).map(change => {
            const reviewedAt = change.reviewed_at;
            const reviewed = historicalTime(reviewedAt);
            const cutoff = historicalTime(replay.cutoff);
            if (typeof reviewedAt !== "string" || reviewed === null || cutoff === null || reviewed > cutoff) return null;
            const title = { create: "问题已创建", update_research: "研究计划已更新", answer: "答案已确认", close: "问题已关闭", mark_stale: "问题标记为过时", link_decision: "决策已关联" }[String(change.action)];
            if (!title) return null;
            return <Disclosure key={text(change.candidate_id)} title={`${title} · ${formatDate(change.reviewed_at)}`} variant="compact">
              <small>{text(change.reviewed_at)} · {text(change.candidate_id)}</small>
              {typeof change.progress_note === "string" && <p>{change.progress_note}</p>}
              {typeof change.answer_summary === "string" && <p>{change.answer_summary}</p>}
              {typeof change.closed_reason === "string" && <p>{change.closed_reason}</p>}
              {typeof change.due_at === "string" && <p>截止时间 {change.due_at}</p>}
              {Array.isArray(change.evidence_requirements) && change.evidence_requirements.length > 0 && <ul>{change.evidence_requirements.map(value => <li key={text(value)}>{text(value)}</li>)}</ul>}
              {rows(change.source_refs).map(ref => <ReplayQuestionSource key={replaySourceIdentity(ref)}
                reference={ref} subjectId={subjectId} reviewedAt={reviewedAt} />)}
              {Array.isArray(change.decision_ids) && change.decision_ids.map(id => typeof id === "string" && id && <p key={id}>
                <TextLink href={`/research?${new URLSearchParams({ subject_id: subjectId, section: "evidence", decision_id: id })}`}
                  target="_blank" rel="noopener noreferrer">打开关联决策</TextLink> · {id}
              </p>)}
              {Array.isArray(change.unavailable_decision_ids) && change.unavailable_decision_ids.map(id =>
                <p key={text(id)}>关联决策不可用 · {text(id)}</p>)}
            </Disclosure>;
          })}
        </div></article>;
        })}
      </section>
      <Disclosure title="回放覆盖范围及排除项">
        <DescriptionList items={Object.entries(coverage).map(([label, value]) => ({ label: displayCode(label), value: displayCode(value) }))} />
        <DescriptionList items={rows(replay.excluded_references).map((item) => ({label: text(item.reference_id), value: displayCode(item.reason)}))} />
        {Array.isArray(replay.warnings) && replay.warnings.length > 0 && <p>{replay.warnings.map((warning) => displayCode(warning)).join(" · ")}</p>}
      </Disclosure>
      {cutoff !== null && recorded !== null && <InvestmentProcessEntry key={requested}
        expectedDecision={{ decidedAt: cutoff, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subjectId, decision_id: requested }} />}
    </>}
  </Card></div>;
}
