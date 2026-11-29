"use client";

import { useId, type ReactNode } from "react";
import { ArrowLeftRight, BookOpenText, FileText, MessageSquareText } from "lucide-react";
import { groupTimelineEntries } from "../lib/timeline";
import { CardTrigger, Badge, formatDate } from "./ui";
import styles from "../styles/activity-timeline.module.css";

export type TimelineEntry = { key: string; kind: string; title: string; occurredAt: unknown; content: ReactNode; summary?: ReactNode; onToggle?: () => void; expanded?: boolean; actionLabel?: string };

export function ActivityTimeline({ entries, label = "Journal Timeline" }: { entries: readonly TimelineEntry[]; label?: string }) {
  const id = useId();
  return <section className={styles.root} aria-label={label}>
    {groupTimelineEntries(entries).map(group => <section className={styles.day} key={group.key} aria-label={group.label}>
      <h3>{group.label}</h3>
      <ol className={styles.events}>{group.entries.map(entry => {
        const Icon = /ACTIVITY|TRADE/.test(entry.kind) ? ArrowLeftRight : /DISCUSSION|JOURNAL/.test(entry.kind) ? MessageSquareText : /NOTE/.test(entry.kind) ? BookOpenText : FileText;
        const validDate = typeof entry.occurredAt === "string" && Number.isFinite(Date.parse(entry.occurredAt));
        return <li key={entry.key}>
          <Icon aria-hidden="true" className={styles.marker} />
          <article>{entry.onToggle ? <>
            <CardTrigger aria-label={entry.actionLabel ?? entry.title} aria-expanded={Boolean(entry.expanded)} aria-controls={`${id}-${entry.key}`} onClick={entry.onToggle}>
              <Badge value={entry.kind.replaceAll("_", " ")} /><strong>{entry.title}</strong>
              <small>{validDate ? formatDate(entry.occurredAt) : "Time unavailable"}</small>{entry.summary}
            </CardTrigger>
            <div id={`${id}-${entry.key}`} className={styles.content} hidden={!entry.expanded}>{entry.content}</div>
          </> : <><header><div><Badge value={entry.kind.replaceAll("_", " ")} /><h4>{entry.title}</h4></div><time dateTime={validDate ? String(entry.occurredAt) : undefined}>{validDate ? formatDate(entry.occurredAt) : "Time unavailable"}</time></header><div className={styles.content}>{entry.content}</div></>}</article>
        </li>;
      })}</ol>
    </section>)}
  </section>;
}
