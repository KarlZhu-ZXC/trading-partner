"use client";

import { useEffect, useState } from "react";
import { Button, Disclosure, Empty, ErrorNote, FormField, LinkButton, Select, formatDate } from "./ui";
import { originalPeriodReviewHref } from "./original-period-review";
import { authenticatedFetch } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { readReviewActionCitations, reviewActionLabel, reviewActionSource } from "../lib/review-action-citation";
import type { ProcessDecision } from "../lib/investment-process";

type Lesson = { run_id: string; review_id: string; review_version: number; action_index: number; action: string;
  reviewed_at: string; review_note: string | null; period_start: string; period_end: string; source_decisions: ProcessDecision[];
  latest_follow_up?: { journal_id: string; created_at: string; status: "APPLIED" | "REVISED" | "RESOLVED"; note: string } | null;
  latest_deadline?: { journal_id: string; created_at: string; due_on: string | null } | null };
const choices = { APPLY: "适用于本次", SKIP: "本次不适用", REVISE: "准备修订方法" };

function verified(value: unknown, subject: string, instrument: string, now: bigint): value is Lesson {
  if (!value || typeof value !== "object") return false;
  const item = value as Lesson;
  const follow = item.latest_follow_up, deadline = item.latest_deadline;
  const start = historicalTime(item.period_start), end = historicalTime(item.period_end), reviewed = historicalTime(item.reviewed_at);
  const saved = (row: { journal_id: string; created_at: string }) => {
    const at = historicalTime(row.created_at);
    return typeof row.journal_id === "string" && row.journal_id.startsWith("journal_")
      && at !== null && reviewed !== null && reviewed <= at && at <= now;
  };
  return typeof item.run_id === "string" && item.run_id.startsWith("retro_") && typeof item.review_id === "string" && item.review_id.startsWith("retro_review_")
    && Number.isSafeInteger(item.review_version) && item.review_version > 0 && Number.isSafeInteger(item.action_index) && item.action_index >= 0 && item.action_index < 20
    && typeof item.action === "string" && Boolean(item.action.trim()) && (item.review_note === null || typeof item.review_note === "string")
    && start !== null && end !== null && start < end && reviewed !== null && reviewed <= now && start <= reviewed
    && (follow == null || (saved(follow) && ["APPLIED", "REVISED", "RESOLVED"].includes(follow.status) && typeof follow.note === "string"))
    && (deadline == null || (saved(deadline) && (deadline.due_on === null || /^\d{4}-\d{2}-\d{2}$/.test(deadline.due_on))))
    && Array.isArray(item.source_decisions) && item.source_decisions.length > 0 && item.source_decisions.length <= 20
    && item.source_decisions.every(row => {
      const at = historicalTime(row?.recorded_at);
      return row?.subject_id === subject && row.primary_instrument_id === instrument && at !== null && at <= start
        && typeof row.decision_id === "string" && row.decision_id.startsWith("decision_") && typeof row.title === "string";
    });
}

function LessonAction({ item, cutoff, target, draft, locked, onAppend }: { item: Lesson; cutoff: string; target: "decision" | "plan"; draft: string; locked: boolean; onAppend: (value: string) => void }) {
  const [choice, setChoice] = useState<keyof typeof choices | "">("");
  const citation = { runId: item.run_id, reviewId: item.review_id, version: item.review_version,
    action: item.action_index + 1, readAt: cutoff };
  const reference = reviewActionLabel(citation);
  const added = readReviewActionCitations(draft).some(row => reviewActionLabel(row) === reference);
  function append(choiceLabel?: string) {
    const source = reviewActionSource(citation, item.source_decisions.map(row => row.decision_id));
    onAppend(`复盘行动${choiceLabel ? `（${choiceLabel}）` : ""}：${item.action}\n${source}`);
  }
  const follow = item.latest_follow_up, deadline = item.latest_deadline;
  return <article><strong>{item.action}</strong>
    <p>Owner-reviewed period action · {formatDate(item.reviewed_at)}</p>
    {(follow || deadline) && <p>{follow && `Latest follow-up: ${follow.status.toLowerCase()}`}{follow && deadline && " · "}
      {deadline && (deadline.due_on ? `Due ${deadline.due_on} (UTC)` : "Due date cleared")}</p>}
    <Disclosure title="Original Review and Sample" variant="compact">
      <p>{reference} · {formatDate(item.period_start)} → {formatDate(item.period_end)}</p>
      <p>{item.review_note || "No review note recorded."}</p>
      {follow && <p>{follow.note} · {formatDate(follow.created_at)}</p>}
      {item.source_decisions.map(row => <p key={row.decision_id}>{row.title} · {row.decision_id} · {row.trade_plan_id ? `Plan ${row.trade_plan_id} v${row.trade_plan_version}` : "No Plan bound"}</p>)}
      <LinkButton href={originalPeriodReviewHref({ ...citation, cutoff })} target="_blank" rel="noopener" external wrap>
        Open Action Follow-Up in New Tab
      </LinkButton>
      <p>The action was recorded for this period. Its applicability to today’s Decision needs your review.</p>
    </Disclosure>
    {target === "plan" ? <Button disabled={locked || added} onClick={() => append()}>
      {added ? "Added to Plan Draft" : "Draft Plan Revision"}
    </Button> : <>
    <FormField label="本次适用性"><Select value={choice} disabled={locked || added} onChange={event => setChoice(event.target.value as keyof typeof choices | "")}>
      <option value="">暂不记录</option>{Object.entries(choices).map(([code, title]) => <option key={code} value={code}>{title}</option>)}
    </Select></FormField>
    <Button disabled={!choice || locked || added} onClick={() => {
      if (choice) append(choices[choice]);
    }}>{added ? "Added to Decision Draft" : "Add to Decision Draft"}</Button></>}
  </article>;
}

export function PriorReviewActions({ subject, instrument, target = "decision", draft, locked, onAppend }: {
  subject: string; instrument: string; target?: "plan" | "decision"; draft: string; locked: boolean; onAppend: (value: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ as_of: string; lessons: Lesson[]; coverage: string } | null>(null);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    setBusy(true); setFailed(false);
    void authenticatedFetch("/api/investment-process/lessons/read", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject_id: subject, instrument_id: instrument }),
    }).then(async response => {
      if (!response.ok) throw new Error();
      const value = (await response.json()).data, at = historicalTime(value?.as_of);
      if (value?.scope?.subject_id !== subject || value.scope.instrument_id !== instrument || at === null
        || !["COMPLETE", "PARTIAL", "UNAVAILABLE"].includes(value.coverage) || !Array.isArray(value.lessons) || value.lessons.length > 3
        || (value.coverage === "UNAVAILABLE" && value.lessons.length) || !value.lessons.every((row: unknown) => verified(row, subject, instrument, at))) throw new Error();
      if (!controller.signal.aborted) {
        if (value.coverage === "UNAVAILABLE") setFailed(true);
        else setResult(value);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [subject, instrument, attempt]);
  if (!subject || !instrument) return null;
  return <section aria-label="Prior Review Actions" className="journal-capture-wide">
    <Button disabled={locked || busy} onClick={() => setAttempt(value => value + 1)}>{busy ? "Reading Prior Reviews…" : attempt ? "Reload Prior Review Actions" : "Find Prior Review Actions"}</Button>
    {failed && <ErrorNote>Prior review actions could not be verified. {result
      ? "The previous read is available for review. Reload before adding another action."
      : "You can continue editing."}</ErrorNote>}
    {result && <>
      <p>Up to three accepted actions from recent period reviews, matched to this Research Subject and instrument. {result.coverage === "PARTIAL" ? "Some source history is unavailable." : ""}</p>
      {!result.lessons.length && <Empty>No matching owner-reviewed action in this read.</Empty>}
      {result.lessons.map(item => <LessonAction key={`${item.run_id}:${item.review_id}:${item.review_version}:${item.action_index}`}
        item={item} cutoff={result.as_of} target={target} draft={draft} locked={locked || busy || failed} onAppend={onAppend} />)}
    </>}
  </section>;
}
