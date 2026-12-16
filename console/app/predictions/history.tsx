"use client";

import { useState } from "react";
import { Button, Empty, FormField, Input, LinkButton, Select, formatDate } from "../components/ui";
import { historicalTime } from "../lib/historical-trade-plan";
import { postApi } from "../lib/api";
import { safeHttpUrl } from "../lib/presentation-links";
import styles from "./markets.module.css";

export type Point = [string, string, number];
export const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
export const change = (diff: number) => (diff > 0 ? "+" : "") + Number((diff * 100).toFixed(2)) + " 个百分点";
const hours = 3600000;

type EventRow = { title: string; visible_time: string; event_type: string; filing?: {url: string}; news_article?: {url: string} };

function Timeline({ points, selected }: { points: Point[]; selected: Point }) {
  const [ticker, setTicker] = useState("");
  const [loadedThrough, setLoadedThrough] = useState("");
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [state, setState] = useState("");
  const first = points[0][0], last = selected[0];
  const cutoff = historicalTime(last);
  const visibleEvents = events?.filter(e => {
    const time = historicalTime(e.visible_time);
    return time != null && cutoff != null && time <= cutoff;
  });
  async function read() {
    setState("读取中"); setEvents(null);
    try {
      const request = { operation: "company_updates", instrument_id: "equity:US:" + ticker, since: first, as_of: last, limit: 50 };
      const { result } = await postApi<{ result: { ok: boolean; degraded: boolean; data?: { events: EventRow[]; degraded?: boolean } } }>("/api/tools/invoke",
        { tool_name: "us_get_facts", arguments: { request }, preserve_full_result: true });
      if (!result.ok || !result.data) throw new Error();
      const rows = result.data.events.filter(e => Date.parse(e.visible_time) >= Date.parse(first) && Date.parse(e.visible_time) <= Date.parse(last))
        .sort((a, b) => Date.parse(a.visible_time) - Date.parse(b.visible_time));
      setLoadedThrough(last); setEvents(rows);
      setState(result.degraded || result.data.degraded || result.data.events.length >= 50 ? "来源或条数有限，仅列可核对的事件。" : rows.length ? "" : "该时段未返回可核实的公司动态。");
    } catch { setState("公司动态暂不可用，历史新闻可能缺少当时可见的记录。"); }
  }
  return <>
    <div className={styles.range}>
      <FormField label="对照新闻与公告（美股代码）"><Input value={ticker} placeholder="例如 NVDA" disabled={state === "读取中"}
        onChange={event => { setTicker(event.target.value.trim().toUpperCase()); setEvents(null); setState(""); }} /></FormField>
      <Button size="sm" busy={state === "读取中"} disabled={!/^[A-Z][A-Z0-9.-]{0,14}$/.test(ticker)} onClick={() => void read()}>按可见时间对齐</Button>
    </div>
    {state && <p role="status">{state}</p>}
    {events && Date.parse(last) > Date.parse(loadedThrough) &&
      <p>新闻只查到 {formatDate(loadedThrough)}，可重新对齐至选中时点。</p>}
    {visibleEvents?.map(e => {
      const at = historicalTime(e.visible_time);
      const prior = points.findLast(p => {
        const stamp = historicalTime(p[0]);
        return stamp != null && at != null && stamp < at;
      });
      const url = safeHttpUrl(e.filing?.url ?? e.news_article?.url);
      return <p key={e.visible_time + e.title}>{formatDate(e.visible_time)} · {e.filing ? "公告" : e.news_article ? "新闻" : "公司动态"} · {e.title}
        {prior && <> · 此前最近报价 {percent.format(+prior[1])}（{formatDate(prior[0])}）</>}
        {url && <LinkButton external href={url} size="sm" target="_blank" rel="noreferrer">原文</LinkButton>}</p>;
    })}
  </>;
}

export function PriceHistory({ points, outcome, focus, onFocus }: {
  points: Point[]; outcome: string; focus: Point | null; onFocus: (p: Point | null) => void;
}) {
  const [range, setRange] = useState(168);
  const last = points.at(-1);
  if (!last || points.length < 2) return <Empty>有效报价不足，请调整截止时间。</Empty>;
  const end = Date.parse(last[0]);
  const visible = points.filter(([date]) => end - Date.parse(date) <= range * hours);
  const start = Date.parse(visible[0][0]);
  const prices = visible.map(([, p]) => +p);
  const low = Math.max(0, Math.min(...prices) - 0.02);
  const high = Math.min(1, Math.max(...prices) + 0.02);
  const cadence = last[2] === 10800 ? "每三小时" : last[2] === 3600 ? "每小时" : "按来源间隔";
  const x = (p: Point) => (Date.parse(p[0]) - start) / Math.max(1, end - start) * 800;
  const y = (p: Point) => (high - +p[1]) / (high - low) * 110;
  const line = visible.map((p, i) => {
    const gap = !i || Date.parse(p[0]) - Date.parse(visible[i-1][0]) > p[2] * 1000;
    return (gap ? "M" : "L") + x(p) + " " + y(p);
  }).join(" ");
  const selected = focus ?? last;
  const selectedAt = Date.parse(selected[0]);
  const prefix = visible.slice(0, visible.indexOf(selected) + 1);
  const moves = prefix.slice(1).flatMap(([at, price, seconds], i) => {
    const [previous, before, interval] = visible[i];
    return interval === seconds && Date.parse(at) - Date.parse(previous) === seconds * 1000
      ? [{ at, delta: +price - +before }] : [];
  });
  const gaps = prefix.length - 1 - moves.length;
  const tail = moves.slice(-3);
  const trend = prefix.length >= 4 && tail.length === 3 && tail.every((move, i) =>
    move.at === prefix[prefix.length - 3 + i][0] && Math.sign(move.delta) === Math.sign(tail[0].delta))
    ? Math.sign(tail[0].delta) : 0;
  const largest = moves.reduce<(typeof moves)[number] | undefined>((best, move) =>
    !best || Math.abs(move.delta) > Math.abs(best.delta) ? move : best, undefined);
  const deltas = [1,6,24].map(span => {
    const prior = points.find(([date]) => selectedAt - Date.parse(date) === span * hours);
    return <span key={span}>{span} 小时 · {prior ? change(+selected[1] - +prior[1]) : "缺少同刻报价"}</span>;
  });
  return <>
    <figure className={styles.figure}>
      <figcaption>「{outcome}」{cadence}采样 · 截至 {formatDate(selected[0])} · {prefix.length} 个时点 · {prefix.length > 1 ? "区间变化 " + change(+selected[1] - prices[0]) : "区间样本不足"}</figcaption>
      <div className={styles.ends}>{deltas}</div>
      {focus && focus !== last && <Button size="sm" onClick={() => onFocus(null)}>回到最后一个采样点</Button>}
      {gaps > 0 && <p>选中时点之前有 {gaps} 处采样中断或间隔变化，已分段，跨段不判定异动。</p>}
      {trend !== 0 && <p>最近三个完整间隔连续{trend > 0 ? "上升" : "下降"}</p>}
      {largest && largest.delta !== 0 && <div>相邻时点最大变动 · 截至 {formatDate(largest.at)} · {change(largest.delta)}
        {Math.abs(largest.delta) >= 0.05 - Number.EPSILON && " · 单次变动至少 5 个百分点"}
        {largest.at !== selected[0] && <Button size="sm" onClick={() => onFocus(prefix.find(p => p[0] === largest.at) ?? null)}>定位异动</Button>}
      </div>}
      <div className={styles.plot}>
        <div><span>{percent.format(high)}</span><span>{percent.format(low)}</span></div>
        <svg viewBox="0 0 800 110" preserveAspectRatio="none" role="img" aria-label={outcome + "的市场隐含概率走势"}
          onPointerMove={event => {
            const box = event.currentTarget.getBoundingClientRect();
            const pos = (event.clientX - box.left) / box.width * 800;
            onFocus(visible.reduce((best, point) => Math.abs(x(point)-pos) < Math.abs(x(best)-pos) ? point : best));
          }}>
          <path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          {visible.map(p => <circle key={p[0]} cx={x(p)} cy={y(p)} r={1.7} fill="currentColor" />)}
          <path d={`M${x(selected)} 0v110 M0 ${y(selected)}h800`} stroke="currentColor" opacity=".6" strokeDasharray="4 4" />
        </svg>
      </div>
      <div className={styles.ends}><span>{formatDate(visible[0][0])}</span><strong>{formatDate(selected[0])} · {percent.format(+selected[1])}</strong><span>{formatDate(last[0])}</span></div>
      <div className={styles.range}>
        <Input aria-label="逐点回看" type="range" min={0} max={visible.length - 1} value={visible.indexOf(selected)} aria-valuetext={formatDate(selected[0])} onChange={event => onFocus(visible[Number(event.target.value)])} />
        <Select aria-label="走势范围" value={range} onChange={event => {setRange(+event.target.value); onFocus(null);}}>
          <option value={168}>七天</option><option value={72}>三天</option><option value={24}>一天</option>
        </Select>
      </div>
    </figure>
    <Timeline key={range} points={visible} selected={selected} />
  </>;
}
