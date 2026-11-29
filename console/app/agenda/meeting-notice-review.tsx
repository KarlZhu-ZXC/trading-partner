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
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "CNINFO notices are unavailable.");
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
      ? `${notice.published_at.slice(0, 19).replace("T", " ")} China time`
      : `${notice.disclosure_date} (date only)`;
    return <><TextLink href={notice.source_url} target="_blank" rel="noreferrer">{label}</TextLink> · {disclosure}</>;
  }

  return <section aria-label="CNINFO Meeting Notices">
    <ActionButton busy={busy} onClick={() => void read()}>Review Meeting Notices</ActionButton>
    <ErrorNote>{error}</ErrorNote>
    {result && review && <div aria-label="Verified Meeting Notices">
      <p>CNINFO · {result.start} to {result.end} · Retrieved {result.observed_at}</p>
      {result.truncated && <p>The index is incomplete for this window.</p>}
      <ol>
        <li>{noticeLink(review.original_id, `Original notice ${review.original_notice_number}`)} · Meeting {review.original_meeting_date}</li>
        {review.revisions.map(row => <li key={row.announcement_id}>
          {noticeLink(row.announcement_id, `${row.change === "postponed" ? "Postponement" : "Cancellation"} ${row.notice_number}`)}
          {row.meeting_date ? ` · ${row.previous_meeting_date} → ${row.meeting_date}` : ` · Meeting ${row.previous_meeting_date} cancelled`}
          {` · Previous notice ${row.predecessor_id} · ${row.matched_by === "issuer_notice_number" ? "Issuer notice reference" : "Matching prior meeting date"}`}
        </li>)}
      </ol>
      {review.revisions.length === 0 && <p>No postponement or cancellation was verified in this window.</p>}
      {review.unverified_ids.length > 0 && <ul aria-label="Unverified Notices">
        {review.unverified_ids.map(id => <li key={id}>{noticeLink(id, `Unverified notice ${id}`)}</li>)}
      </ul>}
    </div>}
  </section>;
}
