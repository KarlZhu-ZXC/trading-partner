"use client";

import { useReadingTarget } from "../lib/reading-target";

import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { locateTradingDays, withinCutoff, type DayMarker } from "../lib/decision-archive";
import { historicalTime } from "../lib/historical-trade-plan";
import { itemKey, sources, statusLabel, verifiedWorkspace, type Kind, type SavedResult } from "../lib/saved-workspace";
import { useChartSource } from "./chart-record-link";
import { RecordLink } from "./saved-workspace";
import { useAccountLabel } from "./account-aliases";
import type { InteractiveTechnicalScene } from "./interactive-technical-chart";
import { ActionGroup, Button, ErrorNote } from "./ui";
import styles from "../styles/activity-review.module.css";

const kinds: Kind[] = ["trade", "note", "decision"];

export function SavedChartEvents({ scene, cutoff, ready, locate }: {
  scene: InteractiveTechnicalScene; cutoff: string; ready: boolean; locate: (marker: DayMarker | null) => boolean;
}) {
  useReadingTarget(scene.instrument_id, "图表");
  const account = useAccountLabel();
  const [result, setResult] = useState<SavedResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [located, setLocated] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const normalized = cutoff.replace(/T(\d\d:\d\d)Z$/, "T$1:00Z");
  const through = normalized && withinCutoff(normalized, scene.as_of) ? normalized : scene.as_of;
  async function load(kind?: Kind) {
    if (busy || !through) return;
    request.current?.abort();
    const reader = new AbortController();
    request.current = reader;
    setBusy(true); setFailed(false);
    const group = kind && result?.groups[kind];
    try {
      const { data } = await postApi<{ data: SavedResult }>("/api/workspace/read", {
        instrument_id: scene.instrument_id, chart_through: through,
        ...(kind && group ? { kind, offset: group.items.length, boundary: group.next } : {}),
      }, { signal: reader.signal });
      if (reader.signal.aborted) return;
      const more = kind && group && result ? { kind, group, asOf: result.as_of } : undefined;
      if (!verifiedWorkspace(data, scene.instrument_id, more) || !withinCutoff(data.as_of, through)) throw new Error();
      if (kind && group && result) {
        const next = data.groups[kind];
        if (!next || next.offset !== group.items.length) throw new Error();
        setResult({ ...result, groups: { ...result.groups, [kind]: { ...next, items: [...group.items, ...next.items] } } });
      } else setResult(data);
    } catch { if (!reader.signal.aborted) setFailed(true); }
    finally { if (!reader.signal.aborted) setBusy(false); }
  }
  const events = kinds.flatMap(k => result?.groups[k]?.items ?? [])
    .filter(item => withinCutoff(item.at, through) && (!item.source_at || withinCutoff(item.source_at, through)))
    .map(item => ({
      item, label: item.kind === "trade" ? statusLabel[item.status] ?? "成交" :
        item.kind === "note" ? "笔记入库" : item.previous ? "判断修订" : "判断记录",
      instrument: item.instrument_id, time: item.at,
    })).sort((a, b) => {
      const x = historicalTime(a.time), y = historicalTime(b.time);
      return x === null || y === null || x === y ? 0 : x > y ? -1 : 1;
    });
  const { rows } = locateTradingDays(scene, events, through ?? null);
  const source = useChartSource(rows.map(row => row.item));
  const ordered = rows.slice().sort((a, b) => Number(source.matches(b.item)) - Number(source.matches(a.item)));
  return <div className={styles.body}>
    {source.requested && !result && <p>可按需读取本地事件，核对跳转来源与该图表的交易日。</p>}
    <ActionGroup>
      {!result ? <Button disabled={busy || !through} onClick={() => load()}>读取成交、笔记与判断</Button> :
        <Button onClick={() => { request.current?.abort(); setResult(null); setFailed(false); setBusy(false); setLocated(""); locate(null); }}>收起事件并清除标记</Button>}
      {busy && <span role="status">读取本地记录中…</span>}
      {located && <span role="status">{located}</span>}
    </ActionGroup>
    {failed && <ErrorNote role="alert">未能核对对应图表的记录，请重新读取。</ErrorNote>}
    {result && <>
      <p>仅定位交易日。笔记按首次观测时间，判断按记录时间，成交按发生时间。成交价格保留原币种，不参与图表定价。</p>
      {result.unavailable.length > 0 && <ErrorNote>部分来源暂不可用。</ErrorNote>}
      {!rows.length && <p>所选截止时间前没有可展示的事件。</p>}
      {source.missing && <p role="status">当前已读范围未唯一匹配来源记录。可按需查看更多记录或检查截止时间。</p>}
      {ordered.map(({ item, label, date, barAt }) => <div className={styles.event} key={itemKey(item)}>
        {source.matches(item) && <strong>本次跳转来源</strong>}
        <small>{label} · {item.at} · {item.kind === "trade" ? account(item) : item.title} · {item.ref}</small>
        {item.kind === "trade" && <span>{item.quantity} × {item.price ?? "价格未知"} {item.currency}</span>}
        <RecordLink item={item} />
        {barAt ? <ActionGroup><Button size="sm" disabled={!ready} title={ready ? undefined : "等待图表就绪后定位"} onClick={() => {
          setLocated(locate({ timestamp: barAt, label }) ? "已定位 " + date + " · " + label : "当前图表无法定位该记录");
        }}>定位 {date}</Button></ActionGroup> : <span>没有可唯一匹配的日线</span>}
      </div>)}
      <ActionGroup>{kinds.filter(k => result.groups[k]?.next).map(k =>
        <Button key={k} disabled={busy} onClick={() => load(k)}>更早的{sources[k]}</Button>)}</ActionGroup>
    </>}
  </div>;
}
