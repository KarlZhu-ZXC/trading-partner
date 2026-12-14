"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState, type ReactNode } from "react";
import { useApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { readReviewActionCitations, reviewActionLabel, type ReviewReference } from "../lib/review-action-citation";
import { matchesActionHistory, type ActionHistory, type FollowUp } from "../lib/retro-action-history";
import { Badge, Button, DescriptionList, Disclosure, ErrorNote, LinkButton, formatDate } from "./ui";

export type OriginalPeriodReviewSource = ReviewReference & { cutoff: string; action?: number };
export function originalPeriodReviewHref({ runId, reviewId, version, cutoff, action }: OriginalPeriodReviewSource) {
  return `/retro?${new URLSearchParams({
    run_id: runId, review_id: reviewId, version: String(version), cutoff,
    ...(action === undefined ? {} : { action: String(action) }),
  })}`;
}

type ReviewVersion = { run_id: string; review_id: string; version: number; status: string;
  created_at: string; reviewed_by: string; note_markdown: string; action_items: string[];
  finding_reviews?: { finding_key: string; status: string; note: string | null; followup: string | null;
    question_id: string | null; question_version: number | null }[] };
type ActionOutcome = "APPLIED" | "REVISED" | "RESOLVED" | "UNRECORDED" | "UNAVAILABLE";
type ActionSummary = {
  source: { run_id: string; review_id: string; version: number };
  as_of: string;
  total: number; counts: Record<ActionOutcome, number>;
  actions: { action: number; status: ActionOutcome; recorded_at: string | null; due_on: string | null; is_due: boolean | null }[];
  known_due_count: number; known_open_due_count: number; unknown_due_date_count: number;
};
function CitedActionHistory({ runId, reviewId, version, cutoff, action, acceptedAt }:
  OriginalPeriodReviewSource & { action: number; acceptedAt: bigint }) {
  const [boundary, setBoundary] = useState<FollowUp | null>(null);
  const before = boundary?.journal_id ?? null;
  const [verified, setVerified] = useState<ActionHistory | null>(null);
  const query = new URLSearchParams({ run_id: runId, review_id: reviewId,
    version: String(version), action: String(action), through: cutoff,
    ...(before ? { before } : {}) });
  const path = `/api/retro/action-follow-ups?${query}`;
  const read = useApi<{ data: ActionHistory }>(path);
  const data = read.dataRoute === path ? read.data?.data : null;
  const exact = matchesActionHistory(data, { run_id: runId, review_id: reviewId, version, action }, cutoff, boundary, acceptedAt);
  const current = !read.loading && !read.error && exact ? data : null;
  useEffect(() => { if (current) setVerified(current); }, [current]);
  const page = current ?? verified;
  return <section aria-label="在引用截止点后的跟进事项">
    {read.loading ? <p role="status">正在阅读指定截止点的跟进内容…</p> : !current && <>
      <ErrorNote>请求的跟进页面无法验证。</ErrorNote>
      <Button onClick={read.refresh}>重试提及的跟进事项</Button>
    </>}
    {page && <>
      <p>{page.deadline?.due_on ? `到期 ${page.deadline.due_on} (UTC)` : page.deadline ? "已清除到期日" : "截止日期未知"}</p>
      {!page.items.length && <p>在此截止点无已保存的后续跟进。</p>}
      {page.items.map(row => <p key={row.journal_id}><Badge value={row.status} /> {row.note} · {formatDate(row.created_at)}</p>)}
    </>}
    {current?.next_before && <Button onClick={() => setBoundary(current.items.at(-1) ?? null)}>阅读此前引用的跟进内容</Button>}
    {boundary && <Button disabled={read.loading} onClick={() => setBoundary(null)}>返回截止点最新数据</Button>}
  </section>;
}

export function OriginalPeriodReview({ runId, reviewId, version, cutoff, action, linkToFollowUp = true, children, title, findingTitles }: OriginalPeriodReviewSource & {
  linkToFollowUp?: boolean;
  children?: ReactNode;
  title?: string;
  findingTitles?: Record<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [readOutcomes, setReadOutcomes] = useState(false);
  const [readCited, setReadCited] = useState(false);
  const query = new URLSearchParams({ review_id: reviewId, cutoff });
  const read = useApi<{ data: ReviewVersion }>(
    `/api/retro/${encodeURIComponent(runId)}/review-versions/${version}?${query}`,
    { enabled: open },
  );
  const review = read.data?.data;
  const created = historicalTime(review?.created_at), limit = historicalTime(cutoff);
  const exact = review?.run_id === runId && review.review_id === reviewId && review.version === version
    && created !== null && limit !== null && created <= limit && Array.isArray(review.action_items)
    && (action === undefined || typeof review.action_items[action - 1] === "string");
  const disclosureTitle = title ?? (action === undefined ? "查看对应的周期复盘" : `阅读引用的复核操作 ${action}`);
  const accepted = review?.status === "ACCEPTED" && review.reviewed_by === "user";
  const summaryPath = `/api/retro/action-summary?${new URLSearchParams({
    run_id: runId, review_id: reviewId, version: String(version), through: cutoff,
  })}`;
  const summaryRead = useApi<{ data: ActionSummary }>(
    summaryPath,
    { enabled: open && action === undefined && exact && accepted && readOutcomes },
  );
  const loaded = summaryRead.dataRoute === summaryPath ? summaryRead.data?.data : null;
  const summary = loaded?.source?.run_id === runId && loaded.source.review_id === reviewId
    && loaded.source.version === version && loaded.total === review?.action_items.length
    && limit !== null && historicalTime(loaded.as_of) === limit
    && Array.isArray(loaded.actions) && loaded.actions.length === loaded.total && loaded.counts
    && loaded.actions.every((item, index) => {
      const recordedAt = historicalTime(item?.recorded_at);
      return item?.action === index + 1 && (item.recorded_at === null
        || (recordedAt !== null && created !== null && recordedAt >= created && recordedAt <= limit));
    }) ? loaded : null;
  const outcomes = new Map(summary?.actions.map(item => [item.action, item]));
  const followUpHref = (index?: number) => originalPeriodReviewHref({ runId, reviewId, version, cutoff, action: index });
  return <Disclosure title={disclosureTitle} meta={`v${version}`} variant="compact" onToggle={setOpen}>
    {open && (read.loading ? <p role="status">正在读取已保存的复核…</p>
      : read.error || !exact ? <><ErrorNote>无法验证确切的保存复核。</ErrorNote>
        <Button onClick={read.refresh}>重新读取复核记录</Button></>
      : <>
        <p><Badge value={review.status} /> {formatDate(review.created_at)} · {displayCode(review.reviewed_by)}</p>
        {review.note_markdown && <p>{review.note_markdown}</p>}
        {action === undefined && !!review.finding_reviews?.length && <Disclosure title="查找处置情况" variant="compact">
          <ul>{review.finding_reviews.map(finding => <li key={finding.finding_key}>
            <strong>{findingTitles?.[finding.finding_key] ?? finding.finding_key}</strong>{" "}
            <Badge value={finding.status} /> {finding.followup && <span>{finding.followup}</span>}
            {finding.note && <p>{finding.note}</p>}
            {finding.question_id && <p>{finding.question_id} · v{finding.question_version}</p>}
          </li>)}</ul>
        </Disclosure>}
        {action === undefined && accepted && review.action_items.length > 0 && <>
          {!readOutcomes && <Button onClick={() => setReadOutcomes(true)}>阅读操作结果</Button>}
          {readOutcomes && (summaryRead.loading ? <p role="status">阅读已保存的成果…</p>
            : summaryRead.error || !summary ? <><ErrorNote>操作结果不可用。</ErrorNote>
              <Button onClick={summaryRead.refresh}>重试操作结果</Button></>
            : <>
              <DescriptionList columns={3} items={[
                { label: "本版本的操作", value: summary.total },
                { label: "跟进事项已记录", value: summary.counts.APPLIED + summary.counts.REVISED + summary.counts.RESOLVED },
                { label: "明确已解决", value: summary.counts.RESOLVED },
                { label: "已知到期日", value: summary.known_due_count },
                { label: "已知开放和待处理", value: summary.known_open_due_count },
                { label: "截止日期未知", value: summary.unknown_due_date_count },
              ]} />
              <p>计数使用选定截止日期保存的成果和截止日期。日期以 UTC 时间进行评估。</p>
            </>)}
        </>}
        {action === undefined ? <ul>{review.action_items.map((item, index) => {
          const outcome = summaryRead.error ? undefined : outcomes.get(index + 1);
          return <li key={index}>
            <p>{item}</p>
            {outcome && <p><Badge value={outcome.status} /> {outcome.due_on ? `到期 ${outcome.due_on} (UTC)` : "截止日期未知"}</p>}
            {accepted && <LinkButton href={followUpHref(index + 1)}>
              对行动进行跟进 {index + 1}
            </LinkButton>}
          </li>;
        })}</ul>
          : <><p>{review.action_items[action - 1]}</p>
            {accepted && <Disclosure title="在引用截止点后的跟进事项" variant="compact" onToggle={setReadCited}>
              {readCited && created !== null && <CitedActionHistory key={JSON.stringify([runId, reviewId, version, cutoff, action])}
                runId={runId} reviewId={reviewId} version={version} cutoff={cutoff} action={action} acceptedAt={created} />}
            </Disclosure>}
          </>}
        <small>{runId} · {reviewId}</small>
        {linkToFollowUp && <LinkButton href={followUpHref(action)}>开放期复核跟进建议</LinkButton>}
      </>)}
    {exact && accepted && children}
  </Disclosure>;
}

// The saved reason is editable. These references identify cited sources, not action status.
export function CitedReviewActions({ rationale, cutoff }: { rationale: unknown; cutoff: string }) {
  return readReviewActionCitations(rationale).map(({ readAt, ...reference }) => {
    const key = reviewActionLabel(reference);
    if (readAt !== undefined) {
      const readTime = historicalTime(readAt), savedTime = historicalTime(cutoff);
      if (readTime === null || savedTime === null || readTime > savedTime) {
        return <ErrorNote key={key}>引用操作的读取截止时间无法验证。</ErrorNote>;
      }
    }
    return <OriginalPeriodReview key={key} {...reference} cutoff={readAt ?? cutoff} />;
  });
}
