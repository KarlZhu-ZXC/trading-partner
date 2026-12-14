"use client";

import { displayCode } from "../lib/display-code";
import { useState } from "react";
import { CardLink, ActionGroup, Badge, Button, Card, Disclosure, ErrorNote, FilterBar, FormField, Input, LinkButton, Select, Tag, formatDate } from "./ui";
import { useApi } from "../lib/api";
import { filterReviewGroups, normalizeReviewPriority, sourceLabel, type Digest, type ReviewGroup, type ReviewPriority } from "../lib/today-review-presentation";

function Group({ group }: { group: ReviewGroup }) {
  const firstReason = group.reasons[0];
  return <article className="research-selection-item">
    <div><strong>{group.title}</strong>{firstReason && <p className="card-note">触发 · {firstReason.title}</p>}<p><Badge value={group.priority} /> {group.reasons.length} 项 · {[...new Set(group.reasons.map((reason) => sourceLabel(reason.source_type)))].join(" · ")}</p>{group.review_due_at && <small>复核 {formatDate(group.review_due_at)}</small>}
      {group.subjects.length === 1 ? <LinkButton href={group.subjects[0].href}>快速复核</LinkButton> : group.subjects.length > 1 ? <div><p>选择要复核的研究范围</p><ActionGroup className="page-actions">{group.subjects.map((subject) => <LinkButton key={subject.subject_id} href={subject.href}>{subject.title}</LinkButton>)}</ActionGroup></div> : <p>未关联任何研究标的。请打开下方项目。</p>}
      <Disclosure title="复核项目">{group.reasons.map((reason) => <CardLink key={reason.reason_id} href={reason.href}><span><Tag>{sourceLabel(reason.source_type)}</Tag></span><strong>{reason.title}</strong><span>{reason.detail}</span><small>{formatDate(reason.occurred_at)}{reason.due_at ? ` · 到期 ${formatDate(reason.due_at)}` : ""}</small></CardLink>)}</Disclosure>
    </div>
  </article>;
}
export function TodayReview() {
  const request = useApi<{ data: Digest }>("/api/review-digest");
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState<ReviewPriority>("ALL");
  const digest = request.data?.data;
  const active = digest?.groups.filter((group) => group.status === "ACTIVE") ?? [];
  const deferred = digest?.groups.filter((group) => group.status === "DEFERRED") ?? [];
  const reviewed = digest?.groups.filter((group) => group.status === "REVIEWED") ?? [];
  const filteredActive = filterReviewGroups(active, query, priority);
  const filtersActive = query.trim().length > 0 || priority !== "ALL";
  const dueGroups = active.filter((group) => group.priority === "DUE").length;
  const errorGroups = active.filter((group) => group.priority === "ERROR").length;
  const noMatches = filtersActive && filteredActive.length === 0;
  const partial = !digest || Object.keys(digest.coverage).length === 0 || digest.warnings.length > 0 || Object.values(digest.coverage).some((status) => !["COMPLETE", "NOT_APPLICABLE"].includes(status));
  const resetFilters = () => { setQuery(""); setPriority("ALL"); };
  return <Card id="today-review" className="span-12" kicker="决策流程" title="今日复核" action={<Button disabled={request.loading} onClick={request.refresh}>刷新今日复核</Button>}>
    <ErrorNote>{request.error}</ErrorNote>
    {request.loading && <p role="status">{digest ? "正在刷新今日的复核项目…" : "加载今日的复核项目…"}</p>}
    {request.error && digest && <p role="status">显示最后一次成功的复核快照。刷新失败，该数据可能已过时。</p>}
    {!request.loading && !digest && !request.error && <p>复核来源不可用。请刷新后重试。</p>}
    {digest && <>
      <p>快照时间 {formatDate(digest.as_of)} · {digest.timezone}</p>
      {partial && <p role="status">部分复核来源不完整或不可用。以下内容可能并未涵盖所有需要关注的事项。</p>}
      <p role="status">活跃小组： {active.length} · 逾期组： {dueGroups} · 错误分组： {errorGroups}</p>
      <FilterBar aria-label="今日复核筛选">
        <FormField label="搜索复核"><Input type="search" value={query} placeholder="标题、标的、来源" onChange={(event) => setQuery(event.target.value)} /></FormField>
        <FormField label="优先级"><Select value={priority} onChange={(event) => setPriority(normalizeReviewPriority(event.target.value))}><option value="ALL">所有优先级</option><option value="ERROR">错误</option><option value="DUE">到期</option><option value="ATTENTION">注意</option></Select></FormField>
        {filtersActive && <Button type="button" onClick={resetFilters}>重置筛选条件</Button>}
      </FilterBar>
      <p role="status">显示 {filteredActive.length} 共 {active.length} 活跃分组</p>
      {noMatches ? <div><p role="status">无符合当前筛选条件的活跃复核。</p><Button type="button" onClick={resetFilters}>清除筛选器</Button></div> : <div className="research-selection-list">{filteredActive.map((group) => <Group key={group.group_id} group={group} />)}</div>}
      {!request.loading && active.length === 0 && digest.unscoped.length === 0 && !partial && !request.error && !filtersActive && <p>可用来源中没有活跃的复核项目。</p>}
      {digest.unscoped.length > 0 && <section aria-label="其他操作"><h3>其他操作</h3><p>{filtersActive ? "筛选条件仅适用于活跃分组，其他操作始终显示。" : "这些操作需要单独关注。"}</p>{digest.unscoped.map((reason) => <CardLink key={reason.reason_id} href={reason.href}><Badge value={reason.severity} /><strong>{reason.title}</strong><span>{reason.detail}</span></CardLink>)}</section>}
      {deferred.length > 0 && <Disclosure title={`延期 · ${deferred.length}`}><div className="research-selection-list">{deferred.map((group) => <Group key={group.group_id} group={group} />)}</div></Disclosure>}
      {reviewed.length > 0 && <Disclosure title={`已复核 · ${reviewed.length}`}><div className="research-selection-list">{reviewed.map((group) => <Group key={group.group_id} group={group} />)}</div></Disclosure>}
      <Disclosure title="来源详情"><p>截至 {formatDate(digest.as_of)} · {digest.timezone}</p><p>{Object.entries(digest.coverage).map(([source, status]) => `${displayCode(source)}：${displayCode(status)}`).join(" · ")}</p>{digest.warnings.length > 0 && <p>{digest.warnings.map(code => displayCode(code)).join(" · ")}</p>}</Disclosure>
    </>}
    <LinkButton href="/research?section=quick-review">选择研究标的进行复核</LinkButton>
  </Card>;
}
