"use client";

import { displayCode } from "../lib/display-code";
import { ActionGroup, Badge, Button, Card, Disclosure, ErrorNote, LinkButton, formatDate } from "./ui";
import { useApi } from "../lib/api";

type View = { subject_id: string; subject_title: string; thesis_id: string; revision_id: string; revision_no: number; confirmed_at: string; kind: string; before_statement: string | null; after_statement: string; changed_fields: string[]; href: string };
type Decision = { subject_id: string; subject_title: string; decision_id: string; decision_type: string; title: string; rationale: string; recorded_at: string; review_due_at: string | null; href: string };
type Question = { subject_id: string; question_id: string; text: string; asked_at: string; status: string; href: string };
type Group = { group_id: string; title: string; priority: string; subjects: { subject_id: string; title: string; href: string }[]; reasons: { reason_id: string; title: string; source_id: string; subject_id: string | null; href: string }[] };
type Weekly = { as_of: string; week_start: string; week_end: string; timezone: string; confirmed_views: View[]; decisions: Decision[]; open_questions: Question[]; due_groups: Group[]; unresolved_groups: Group[]; coverage: Record<string, string>; warnings: string[] };

function ReviewGroups({ groups }: { groups: Group[] }) {
  return <>{groups.map((group) => <article key={group.group_id}>
    <h4>{group.title}</h4><Badge value={group.priority} />
    <ActionGroup className="page-actions">{group.subjects.map((subject) => <LinkButton key={subject.subject_id} href={subject.href}>复核 {subject.title}</LinkButton>)}</ActionGroup>
    <Disclosure title="来源原因">{group.reasons.map((reason) => <p key={reason.reason_id}><LinkButton href={reason.href}>{reason.title}</LinkButton> · {reason.source_id}{reason.subject_id ? ` · ${reason.subject_id}` : ""}</p>)}</Disclosure>
  </article>)}</>;
}

export function WeeklyReview() {
  const request = useApi<{ data: Weekly }>("/api/weekly-review");
  const digest = request.data?.data;
  const partial = !digest || digest.warnings.length > 0 || Object.keys(digest.coverage).length === 0 || Object.values(digest.coverage).some((value) => !["COMPLETE", "NOT_APPLICABLE"].includes(value));
  return <Card id="weekly-review" className="span-12" kicker="投资判断历史" title="周度复核" action={<Button disabled={request.loading} onClick={request.refresh}>刷新周度复核</Button>}>
    <ErrorNote>{request.error}</ErrorNote>{request.loading && <p role="status">阅读本周已保存的复核记录…</p>}
    {digest && <>
      <p>周 {formatDate(digest.week_start)} 至 {formatDate(digest.week_end)} · {digest.timezone}. 记录至 {formatDate(digest.as_of)}.</p>
      <p>数量描述的是复核记录，而非投资收益或胜率。问题及待复核事项反映当前的持续状态。</p>
      {partial && <p role="status">部分来源不完整或不可用。本次复核可能遗漏需要关注的记录。</p>}
      <section aria-label="确认观点"><h3>确认观点 · {digest.confirmed_views.length}</h3>
        {digest.confirmed_views.length === 0 && !partial && <p>本周可用记录中无确认的投资判断修订。</p>}
        {digest.confirmed_views.map((view) => <article key={view.revision_id}>
          <h4>{view.subject_title}</h4><Badge value={view.kind} /><p>{view.after_statement}</p>
          <p>{formatDate(view.confirmed_at)} · {view.thesis_id} · {view.revision_id} (v{view.revision_no})</p>
          <Disclosure title="精确修订差异"><p>之前： {view.before_statement ?? "无前序可查"}</p><p>之后： {view.after_statement}</p><p>变更字段： {view.changed_fields.map(code => displayCode(code)).join("、") || "暂无字段差异可用"}</p></Disclosure>
          <LinkButton href={view.href}>打开已确认修订</LinkButton>
        </article>)}
      </section>
      <section aria-label="未解决疑问"><h3>未解决的问题 · {digest.open_questions.length}</h3>
        {digest.open_questions.map((question) => <article key={question.question_id}><Badge value={question.status} /><p>{question.text}</p><p>{formatDate(question.asked_at)} · {question.question_id}</p><LinkButton href={question.href}>打开研究问题</LinkButton></article>)}
      </section>
      <section aria-label="待复核"><h3>待复核 · {digest.due_groups.length}</h3><ReviewGroups groups={digest.due_groups} /></section>
      <Disclosure title={`其他未解决的复核 · ${digest.unresolved_groups.length}`}><ReviewGroups groups={digest.unresolved_groups} /></Disclosure>
      <Disclosure title={`已记录决策 · ${digest.decisions.length}`}>
        {digest.decisions.map((decision) => <article key={decision.decision_id}><h4>{decision.subject_title} · {decision.title}</h4><Badge value={decision.decision_type} /><p>{decision.rationale}</p><p>{formatDate(decision.recorded_at)} · {decision.decision_id}{decision.review_due_at ? ` · 复核待办 ${formatDate(decision.review_due_at)}` : ""}</p><LinkButton href={decision.href}>开放决策回放</LinkButton></article>)}
      </Disclosure>
      <Disclosure title="数据覆盖范围"><p>{Object.entries(digest.coverage).map(([key, value]) => `${displayCode(key)}：${displayCode(value)}`).join(" · ")}</p><p>{digest.warnings.map(code => displayCode(code)).join(" · ")}</p></Disclosure>
    </>}
  </Card>;
}
