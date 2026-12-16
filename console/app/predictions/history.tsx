"use client";

import { useState } from "react";
import { Button, Empty, FormField, Input, LinkButton, Select, formatDate } from "../components/ui";
import { postApi } from "../lib/api";
import { safeHttpUrl } from "../lib/presentation-links";
import styles from "./markets.module.css";

export type Point = [string, string, number];
export const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
export const change = (diff: number) => (diff > 0 ? "+" : "") + Number((diff * 100).toFixed(2)) + " 个百分点";
const hours = 3600000;

type EventRow = { title: string; visible_time: string; event_type: string; filing?: {url: string}; news_article?: {url: string} };

function Timeline({ points }: { points: Point[] }) {
  const [ticker, setTicker] = useState("");
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [state, setState] = useState("");
  const first = points[0][0], last = points[points.length - 1][0];
  async function read() {
    setState("读取中"); setEvents(null);
    try {
      const request = { operation: "company_updates", instrument_id: "equity:US:" + ticker, since: first, as_of: last, limit: 50 };
      const { result } = await postApi<{ result: { ok: boolean; degraded: boolean; data?: { events: EventRow[]; degraded?: boolean } } }>("/api/tools/invoke",
        { tool_name: "us_get_facts", arguments: { request }, preserve_full_result: true });
      if (!result.ok || !result.data) throw new Error();
      const rows = result.data.events.filter(e => Date.parse(e.visible_time) >= Date.parse(first) && Date.parse(e.visible_time) <= Date.parse(last))
        .sort((a, b) => Date.parse(a.visible_time) - Date.parse(b.visible_time));
      setEvents(rows);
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
    {events?.map(e => {
      const prior = points.findLast(p => Date.parse(p[0]) < Date.parse(e.visible_time));
      const url = safeHttpUrl(e.filing?.url ?? e.news_article?.url);
      return <p key={e.visible_time + e.title}>{formatDate(e.visible_time)} · {e.filing ? "公告" : e.news_article ? "新闻" : "公司动态"} · {e.title}
        {prior && <> · 此前最近报价 {percent.format(+prior[1])}（{formatDate(prior[0])}）</>}
        {url && <LinkButton external href={url} size="sm" target="_blank" rel="noreferrer">原文</LinkButton>}</p>;
    })}
  </>;
}

export function PriceHistory({ points, outcome }: { points: Point[]; outcome: string }) {
  const [range, setRange] = useState(168);
  const [focus, setFocus] = useState<number | null>(null);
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
  const moves = visible.slice(1).flatMap(([at, price, seconds], i) => {
    const [previous, before, interval] = visible[i];
    return interval === seconds && Date.parse(at) - Date.parse(previous) === seconds * 1000
      ? [{ at, delta: +price - +before }] : [];
  });
  const largest = moves.sort((a,b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
  const selected = visible[focus ?? -1] ?? last;
  const deltas = [1,6,24].map(span => {
    const prior = points.find(([date]) => end - Date.parse(date) === span * hours);
    return <span key={span}>{span} 小时 · {prior ? change(+last[1] - +prior[1]) : "缺少同刻报价"}</span>;
  });
  return <>
    <figure className={styles.figure}>
      <figcaption>「{outcome}」{cadence}采样 · {visible.length} 个时点 · {visible.length > 1 ? "区间变化 " + change(+last[1] - prices[0]) : "区间样本不足"}</figcaption>
      <div className={styles.ends}>{deltas}</div>
      {largest && largest.delta !== 0 && <div>相邻时点最大变动 · 截至 {formatDate(largest.at)} · {change(largest.delta)}</div>}
      <div className={styles.plot}>
        <div><span>{percent.format(high)}</span><span>{percent.format(low)}</span></div>
        <svg viewBox="0 0 800 110" preserveAspectRatio="none" role="img" aria-label={outcome + "的市场隐含概率走势"}
          onPointerMove={event => {
            const box = event.currentTarget.getBoundingClientRect();
            const pos = (event.clientX - box.left) / box.width * 800;
            setFocus(visible.reduce((best,p,i) => Math.abs(x(p)-pos)<Math.abs(x(visible[best])-pos) ? i : best,0));
          }}>
          <path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          {visible.map(p => <circle key={p[0]} cx={x(p)} cy={y(p)} r={1.7} fill="currentColor" />)}
          <path d={`M${x(selected)} 0v110 M0 ${y(selected)}h800`} stroke="currentColor" opacity=".6" strokeDasharray="4 4" />
        </svg>
      </div>
      <div className={styles.ends}><span>{formatDate(visible[0][0])}</span><strong>{formatDate(selected[0])} · {percent.format(+selected[1])}</strong><span>{formatDate(last[0])}</span></div>
      <div className={styles.range}>
        <Input aria-label="逐点回看" type="range" min={0} max={visible.length - 1} value={focus ?? visible.length - 1} onChange={event => setFocus(Number(event.target.value))} />
        <Select aria-label="走势范围" value={range} onChange={event => {setRange(+event.target.value);setFocus(null);}}>
          <option value={168}>七天</option><option value={72}>三天</option><option value={24}>一天</option>
        </Select>
      </div>
    </figure>
    <Timeline key={range} points={visible} />
  </>;
}
