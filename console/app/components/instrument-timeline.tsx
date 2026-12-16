"use client";

import { useState, type ReactNode } from "react";
import { displayDate } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { itemKey, sources, type SavedResult, type SavedItem, type Kind } from "../lib/saved-workspace";
import { Button, Disclosure, Empty } from "./ui";
import styles from "../styles/workspace.module.css";

export function InstrumentTimeline({ data, render }: {
  data: SavedResult; render: (row: SavedItem) => ReactNode;
}) {
  const [filter, setFilter] = useState<Kind | null>(null);
  const kinds: Kind[] = ["note", "decision", "trade", "lesson", "plan"];
  const cutoff = historicalTime(data.as_of);
  const entries = kinds.flatMap(kind => data.groups[kind]?.items ?? []).flatMap(row => {
    const at = historicalTime(row.at);
    const source = row.source_at == null ? at : historicalTime(row.source_at);
    return at !== null && cutoff !== null && at <= cutoff && source !== null && source <= cutoff
      ? [{ row, at }] : [];
  }).sort((a, b) => a.at === b.at ? 0 : a.at > b.at ? -1 : 1);
  const visible = filter ? entries.filter(event => event.row.kind === filter) : entries;
  const decisions = entries.filter(e => e.row.kind === "decision");
  return <section className={styles.timeline} aria-label="标的时间线">
    <div className={styles.filter} role="group" aria-label="按记录类型筛选">
      <Button size="sm" aria-pressed={!filter} onClick={() => setFilter(null)}>全部</Button>
      {kinds.filter(k => data.groups[k]?.items.length).map(k =>
        <Button key={k} size="sm" aria-pressed={k === filter} onClick={() => setFilter(k)}>{sources[k]}</Button>)}
    </div>
    <p className={styles.hint}>按已加载记录的时间排列。笔记按观测时间，成交按发生时间，判断按记录时间。同日出现不表示有因果关系。</p>
    {decisions.length > 0 && <Disclosure title="对照判断与反证" variant="compact">
      <p>以下为最近两条可见判断，可能来自不同研究档案。可分别核对原假设及后续证据，只有明确关联的版本才构成修订。</p>
      <div className={styles.comparison}>
        {decisions.slice(0, 2).map(({ row }, i) => <section key={itemKey(row)}>
          <h4>{i ? "更早记录" : "最近记录"} · {displayDate(row.at)}</h4>
          {render(row)}
        </section>)}
      </div>
    </Disclosure>}
    {!visible.length && <Empty>当前已加载资料中没有可按时间排列的记录。</Empty>}
    {visible.map(({ row }) => <article key={itemKey(row)} className={styles.line}>
      <div className={styles.time}><time dateTime={row.at}>{displayDate(row.at)}</time><strong>{sources[row.kind]}</strong></div>
      {render(row)}
    </article>)}
  </section>;
}
