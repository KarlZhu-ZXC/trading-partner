"use client";

import { useEffect, useRef, useState } from "react";
import { ActionButton, ErrorNote, TextLink } from "../components/ui";
import { postApi } from "../lib/api";

type Notice = {
  announcement_id: string;
  disclosure_date: string;
  published_at: string | null;
  source_url: string;
};
type Review = {
  start: string;
  end: string;
  observed_at: string;
  truncated: boolean;
  notices: Notice[];
  revision_review: {
    original_id: string;
    original_notice_number: string;
    original_meeting_date: string;
    unverified_ids: string[];
    revisions: {
      announcement_id: string;
      predecessor_id: string;
      notice_number: string;
      change: "postponed" | "cancelled";
      previous_meeting_date: string;
      meeting_date: string | null;
      matched_by: "issuer_notice_number" | "prior_schedule";
    }[];
  } | null;
};

export function MeetingNoticeReview({ itemId, version }: { itemId: string; version: number }) {
  const [result, setResult] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function read() {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agenda/${encodeURIComponent(itemId)}/meeting-notices/read`;
      const response = await postApi<{ data: Review }>(path, { version }, { signal: controller.signal });
      if (!controller.signal.aborted) setResult(response.data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "巨潮资讯公告不可用。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const review = result?.revision_review;
  const notices = new Map(result?.notices.map(notice => [notice.announcement_id, notice]));
  function noticeLink(id: string, label: string) {
    const notice = notices.get(id);
    if (!notice) return label;
    const disclosure = notice.published_at
      ? `${notice.published_at.slice(0, 19).replace("T", " ")} 中国时间`
      : `${notice.disclosure_date} （仅日期）`;
    return <><TextLink href={notice.source_url} target="_blank" rel="noreferrer">{label}</TextLink> · {disclosure}</>;
  }

  return <section aria-label="巨潮资讯会议通知">
    <ActionButton busy={busy} onClick={() => void read()}>复核会议通知</ActionButton>
    <ErrorNote>{error}</ErrorNote>
    {result && review && <div aria-label="已验证会议通知">
      <p>巨潮资讯 · {result.start} 至 {result.end} · 获取时间 {result.observed_at}</p>
      {result.truncated && <p>该指数在此时间段内不完整。</p>}
      <ol>
        <li>{noticeLink(review.original_id, `原通知 ${review.original_notice_number}`)} · 会议 {review.original_meeting_date}</li>
        {review.revisions.map(row => <li key={row.announcement_id}>
          {noticeLink(row.announcement_id, `${row.change === "postponed" ? "延期" : "取消"} ${row.notice_number}`)}
          {row.meeting_date ? ` · ${row.previous_meeting_date} → ${row.meeting_date}` : ` · 会议 ${row.previous_meeting_date} 已取消`}
          {` · 之前的公告 ${row.predecessor_id} · ${row.matched_by === "issuer_notice_number" ? "发行人公告参考" : "匹配先前会议日期"}`}
        </li>)}
      </ol>
      {review.revisions.length === 0 && <p>本时段内未核实任何延期或取消操作。</p>}
      {review.unverified_ids.length > 0 && <ul aria-label="未核实通知">
        {review.unverified_ids.map(id => <li key={id}>{noticeLink(id, `未核实公告 ${id}`)}</li>)}
      </ul>}
    </div>}
  </section>;
}
