"use client";

import { useState } from "react";
import { ConsoleShell } from "../components/console-shell";
import { ActionGroup, Button, Card, Empty, ErrorNote, FormField, Input, LinkButton, Select, formatDate } from "../components/ui";
import { postApi } from "../lib/api";
import { safeHttpUrl } from "../lib/presentation-links";
import styles from "./markets.module.css";

type Point = [string, string, number];
type Market = {
  market_id: string; question: string; closed: boolean; closed_at: string | null;
  outcomes: [string, string][]; history: Point[]; volume: string | null; url: string | null;
  resolution_at: string | null; weekly_change: string | null;
};
type Result = { as_of: string; markets: Market[] };
type Query = { topic: string; include_closed: boolean; history_market_id?: string; history_end?: string };

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
const volume = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });
const label = (text: string) => text === "Yes" ? "是" : text === "No" ? "否" : text;
const change = (diff: number) => (diff > 0 ? "+" : "") + Number((diff * 100).toFixed(2)) + " 个百分点";

async function readMarkets(query: Query): Promise<Result> {
  const response = await postApi<{ result: { ok: boolean; data?: Result } }>("/api/tools/invoke", {
    tool_name: "us_get_facts", arguments: { request: { operation: "prediction_market", ...query, limit: 20 } },
    preserve_full_result: true,
  });
  const reply = response.result;
  if (!reply?.ok || !Array.isArray(reply.data?.markets)) throw new Error("行情暂不可用");
  return reply.data;
}

function PriceHistory({ points, outcome }: { points: Point[]; outcome: string }) {
  if (points.length < 2) return <Empty>这段时间的有效报价不足。可调整截止时间，或到原市场查看。</Empty>;
  const first = points[0];
  const last = points[points.length - 1];
  const start = Date.parse(first[0]);
  const duration = Date.parse(last[0]) - start;
  const prices = points.map(point => Number(point[1]));
  const low = Math.max(0, Math.min(...prices) - 0.02);
  const high = Math.min(1, Math.max(...prices) + 0.02);
  const resolution = first[2];
  const uniform = points.every(point => point[2] === resolution);
  const cadence = uniform ? (resolution === 3600 ? "每小时" : "每 " + resolution / 60 + " 分钟") : "不等间隔";
  const moves = points.slice(1).flatMap(([at, price, seconds], index) => {
    const [previous, before] = points[index];
    return uniform && Date.parse(at) - Date.parse(previous) === seconds * 1000
      ? [{ at, delta: Number(price) - Number(before) }] : [];
  });
  const largest = moves.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
  const line = points.map(([at, price, seconds], index) => {
    const gap = index === 0 || Date.parse(at) - Date.parse(points[index - 1][0]) > seconds * 1000;
    return (gap ? "M" : "L") + ((Date.parse(at) - start) / duration * 800) + " " + ((high - Number(price)) / (high - low) * 110);
  }).join(" ");
  return <figure className={styles.figure}>
    <figcaption>「{outcome}」{cadence}采样 · {points.length} 个时点 · 区间变化 {change(Number(last[1]) - Number(first[1]))}</figcaption>
    {largest && largest.delta !== 0 && <div>{cadence}最大变动 · 截至 {formatDate(largest.at)} · {change(largest.delta)}</div>}
    <div className={styles.plot}>
      <div><span>{percent.format(high)}</span><span>{percent.format(low)}</span></div>
      <svg viewBox="0 0 800 110" preserveAspectRatio="none" role="img" aria-label={outcome + "的市场隐含概率走势"}>
        <path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
    <div className={styles.ends}>{[first, last].map(([date, price]) =>
      <span key={date}>{formatDate(date)} · {percent.format(Number(price))}</span>)}</div>
  </figure>;
}

function MarketRow({ market, query, asOf }: { market: Market; query: Query; asOf: string }) {
  const [end, setEnd] = useState("");
  const [history, setHistory] = useState<Point[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const link = safeHttpUrl(market.url);
  const source = link?.startsWith("https://polymarket.com/event/") ? link : null;
  const expired = market.resolution_at && Date.parse(market.resolution_at) <= Date.parse(asOf);
  const status = market.closed ? "已关闭" : expired ? "已到期，待确认" : "进行中";
  const firstOutcome = label(market.outcomes[0][0]);
  async function load() {
    setExpanded(true); setBusy(true); setHistory(null); setFailed(false);
    try {
      const data = await readMarkets({
        ...query, topic: source ?? query.topic, history_market_id: market.market_id,
        ...(end ? { history_end: new Date(end).toISOString() } : {}),
      });
      const match = data.markets.find(item => item.market_id === market.market_id);
      if (!match || match.outcomes[0][0] !== market.outcomes[0][0]) throw new Error("市场已变更");
      setHistory(match.history);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return <article className={styles.market}>
    <div className={styles.summary}>
      <div>
        <div className={styles.meta}>{status}
          {market.closed_at ? " · 关闭于 " + formatDate(market.closed_at) : market.resolution_at ? " · 截止 " + formatDate(market.resolution_at) : ""}
          {market.volume != null && " · 累计成交 " + volume.format(Number(market.volume)) + " 美元"}
        </div>
        <h3 lang="en">{market.question}</h3>
      </div>
      <div className={styles.prices}>
        {market.outcomes.map(([name, price]) => <span key={name}>{label(name)} <strong>{percent.format(Number(price))}</strong></span>)}
      </div>
    </div>
    <div className={styles.footer}>
      <span>{market.closed || expired ? "上方为结束后的报价，走势已剔除结算点" :
        market.weekly_change == null ? "暂无一周变化数据" : "「" + firstOutcome + "」近一周 " + change(Number(market.weekly_change))}</span>
      <ActionGroup>
        {source && <LinkButton size="sm" href={source} external target="_blank" rel="noreferrer">原市场</LinkButton>}
        <Button size="sm" busy={busy} busyLabel="读取走势…" aria-expanded={expanded} onClick={() => expanded ? setExpanded(false) : void load()}>{expanded ? "收起走势" : "查看七日走势"}</Button>
      </ActionGroup>
    </div>
    {expanded && <>
      {failed && <ErrorNote>走势读取失败，请稍后重试或查看原市场。</ErrorNote>}
      {history && <PriceHistory points={history} outcome={firstOutcome} />}
      <div className={styles.range}>
        <FormField label="回看截止时间（本地时间）"><Input type="datetime-local" value={end} disabled={busy} onChange={event => { setEnd(event.target.value); setHistory(null); setFailed(false); setInvalidEnd(Date.parse(event.target.value) > Date.now()); }} /></FormField>
        <Button size="sm" disabled={invalidEnd} busy={busy} onClick={() => void load()}>{end ? "回看此前七天" : "按默认时间查询"}</Button>
      </div>
      {invalidEnd && <ErrorNote>截止时间不能晚于当前时间。</ErrorNote>}
    </>}
  </article>;
}

export default function PredictionsPage() {
  const [topic, setTopic] = useState("");
  const [scope, setScope] = useState("all");
  const [result, setResult] = useState<{ query: Query; data: Result } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function search() {
    if (!topic.trim() || busy) return;
    const query = { topic: topic.trim(), include_closed: scope === "all" };
    setBusy(true); setResult(null); setFailed(false);
    try { setResult({ query, data: await readMarkets(query) }); }
    catch { setFailed(true); } finally { setBusy(false); }
  }
  return <ConsoleShell active="predictions">
    <Card kicker="Polymarket · 公开事件" title="市场如何看待这件事？" description="价格反映参与者的预期，不能证明事件已发生。请核对原始公告、合约截止时间和结算条件。">
      <form className={styles.search} onSubmit={event => { event.preventDefault(); void search(); }}>
        <FormField label="公开关键词或事件链接"><Input type="search" value={topic} maxLength={256} required disabled={busy}
          placeholder="例如 Jensen Huang，或粘贴 Polymarket 事件链接" onChange={event => { setTopic(event.target.value); setResult(null); setFailed(false); }} /></FormField>
        <FormField label="市场范围"><Select disabled={busy} value={scope} onChange={event => { setScope(event.target.value); setResult(null); setFailed(false); }}>
          <option value="all">含已结束市场</option><option value="open">仅进行中</option>
        </Select></FormField>
        <Button variant="primary" type="submit" busy={busy} busyLabel="查询中…" disabled={!topic.trim()}>查询市场</Button>
      </form>
      <p className="card-note">仅提交你输入的公开查询。事件标题保留原文，英文关键词通常更易匹配。可粘贴旧事件链接回看。</p>
      {failed && <ErrorNote>未能读取 Polymarket。请检查事件链接、网络或数据源设置后重试。</ErrorNote>}
      <div role="status" className={styles.meta}>{result && (result.data.markets.length ?
        "按累计成交额排序 · " + result.data.markets.length + " 个市场 · 查询于 " + formatDate(result.data.as_of) :
        "没有匹配的市场，请换用英文关键词或具体事件链接。")}</div>
      {result?.data.markets.map(market => <MarketRow key={market.market_id} market={market} asOf={result.data.as_of} query={result.query} />)}
    </Card>
  </ConsoleShell>;
}
