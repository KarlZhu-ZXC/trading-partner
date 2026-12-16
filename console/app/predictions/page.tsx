"use client";

import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { useEffect, useState } from "react";
import { ConsoleShell } from "../components/console-shell";
import { ActionGroup, Button, Card, ErrorNote, FormField, Input, LinkButton, Select, formatDate } from "../components/ui";
import { historicalTime } from "../lib/historical-trade-plan";
import { postApi, useApi } from "../lib/api";
import { safeHttpUrl } from "../lib/presentation-links";
import styles from "./markets.module.css";

import { PriceHistory, change, percent, type Point } from "./history";
type Market = {
  liquidity?: string | null; best_bid?: string | null; best_ask?: string | null; updated_at?: string | null;
  market_id: string; question: string; closed: boolean; closed_at: string | null;
  outcomes: [string, string][]; history: Point[]; volume: string | null; url: string | null;
  resolution_at: string | null; weekly_change: string | null;
};
type Result = { as_of: string; markets: Market[] };
type Query = { topic: string; include_closed: boolean; history_market_id?: string; history_end?: string };

const volume = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });
const label = (text: string) => text === "Yes" ? "是" : text === "No" ? "否" : text;
const aliases: Record<string,string> = {
  黄仁勋: "Jensen Huang", 英伟达: "Nvidia", 辉达: "Nvidia", 马斯克: "Elon Musk",
  特斯拉: "Tesla", 苹果: "Apple", 微软: "Microsoft", 谷歌: "Google", 台积电: "TSMC",
  美联储: "Fed", 降息: "rate cut", 加息: "rate hike", 利率: "rates", 通胀: "inflation",
  比特币: "Bitcoin", 辞职: "resignation", 离职: "out", 关税: "tariff", 经济衰退: "recession",
};
function publicQuery(input: string) {
  if (input.includes("://")) return input;
  return input.replace(new RegExp(Object.keys(aliases).join("|"), "g"), key => " " + aliases[key] + " ").trim().replace(/\s+/g," ");
}

async function readMarkets(query: Query): Promise<Result> {
  const response = await postApi<{ result: { ok: boolean; data?: Result } }>("/api/tools/invoke", {
    tool_name: "us_get_facts", arguments: { request: { operation: "prediction_market", ...query, limit: 20 } },
    preserve_full_result: true,
  });
  const reply = response.result;
  if (!reply?.ok || !Array.isArray(reply.data?.markets)) throw new Error("行情暂不可用");
  return reply.data;
}

type LocalRow = { external_note_revision_id?: string; entity_id: string; entity_type: string; title: string; visible_at: string; occurred_at: string };

function LocalHistory({ subject, first, last }: { subject: string; first: string; last: string }) {
  const [rows, setRows] = useState<LocalRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  async function compare() {
    setLoading(true);
    try {
      const { result } = await postApi<{result: {ok: boolean; data: {items: LocalRow[]; total: number}}}>("/api/tools/invoke", {
        tool_name: "research_get", arguments: {request: {operation: "timeline", case_id: subject,
          entity_types: ["journal", "decision"], occurred_from: first, occurred_to: last, as_of: last, limit: 100}},
        preserve_full_result: true,
      });
      const end = historicalTime(last);
      if (!result.ok || !result.data || end === null) throw new Error();
      const items = result.data.items.filter(item => [item.occurred_at, item.visible_at].every(date => {
        const time = historicalTime(date);
        return time !== null && time <= end;
      }));
      setRows(items);
      setMessage(result.data.total > 100 ? "仅展示最近 100 条中的可见记录。" : items.length ? "" : "截至该时点没有可见的关联日志或判断。");
    } catch { setMessage("暂时无法核对研究历史。"); }
    finally { setLoading(false); }
  }
  return <div>
    <Button size="sm" busy={loading} onClick={() => void compare()}>对照此前的日志与判断</Button>
    {message && <p role="status">{message}</p>}
    {rows?.map(item => <div key={item.entity_id}>
      <p>{formatDate(item.visible_at)} · {item.entity_type === "decision" ? "正式判断" : "研究日志"} · {item.title}</p>
      {item.external_note_revision_id && <InvestmentProcessEntry
        anchor={{kind: "note", note_revision_id: item.external_note_revision_id}}
        viewLabel="核对原笔记与后续记录" />}
    </div>)}
  </div>;
}

function ResearchLink({market, asOf, point, first}: { market: Market; asOf: string; point?: Point; first?: Point }) {
  const [open,setOpen] = useState(false);
  const [error,setError] = useState(false);
  const choices = useApi<{subjects: {subject: {subject_id: string; title: string; status: string}}[]}>("/api/research?scope=library", {enabled:open});
  const [id,setId] = useState("");
  function draft() {
    try {
      const key = crypto.randomUUID();
      const details = point ? [label(market.outcomes[0][0]), percent.format(+point[1]), point[0]].join(" · ") : "仅引用公开事件";
      sessionStorage.setItem("prediction:"+key, JSON.stringify({subject:id, question:market.question,
        body:[market.question, "Polymarket · 合约 "+market.market_id, market.url, details, "查询于 "+asOf, "市场预期仅供参考，需对照公告。"].join("\n")}));
      window.location.assign("/research?subject_id="+encodeURIComponent(id)+"&section=history&prediction="+key);
    } catch { setError(true); }
  }
  if (!open) return <Button size="sm" onClick={()=>setOpen(true)}>关联研究</Button>;
  return <>
    <Select aria-label="关联研究档案" value={id} onChange={event=>setId(event.target.value)}>
      <option value="">选择研究档案</option>
      {choices.data?.subjects?.filter(x=>x.subject?.status?.toLowerCase()!=="archived").map(({subject})=>
        <option key={subject.subject_id} value={subject.subject_id}>{subject.title}</option>)}
    </Select>
    {id && point && first && <LocalHistory key={id + point[0]} subject={id} first={first[0]} last={point[0]} />}
    <Button size="sm" disabled={!id || choices.loading || !!choices.error} onClick={draft}>到研究日志确认</Button>
    {(choices.error || error) && <ErrorNote>档案或草稿暂不可用，请重试。</ErrorNote>}
  </>;
}

function MarketRow({ market, query, asOf }: { market: Market; query: Query; asOf: string }) {
  const [end, setEnd] = useState("");
  const [focus, setFocus] = useState<Point | null>(null);
  const [historyReadAt, setHistoryReadAt] = useState(asOf);
  const [history, setHistory] = useState<Point[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const link = safeHttpUrl(market.url);
  const source = link?.startsWith("https://polymarket.com/event/") ? link : null;
  const expired = market.resolution_at && Date.parse(market.resolution_at) <= Date.parse(asOf);
  const status = market.closed ? "已关闭" : expired ? "已到期，待确认" : "进行中";
  const selected = focus ?? history?.at(-1);
  const historical = Boolean(market.closed || expired || end || (focus && focus !== history?.at(-1)));
  const blind = historical && !reveal;
  const firstOutcome = label(market.outcomes[0][0]);
  async function load() {
    setExpanded(true); setBusy(true); setHistory(null); setFocus(null); setFailed(false);
    try {
      const data = await readMarkets({
        ...query, topic: source ?? query.topic, history_market_id: market.market_id,
        ...(end ? { history_end: new Date(end).toISOString() } : {}),
      });
      const match = data.markets.find(item => item.market_id === market.market_id);
      if (!match || match.outcomes[0][0] !== market.outcomes[0][0]) throw new Error("市场已变更");
      setHistoryReadAt(data.as_of); setHistory(match.history);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  const spread = market.best_bid != null && market.best_ask != null ?
    Math.round((Number(market.best_ask)-Number(market.best_bid))*10000)/100 : null;
  const canMonitor = !market.closed && !expired && market.outcomes.some(([name])=>name.toLowerCase()==="yes") && /^\d{1,30}$/.test(market.market_id);
  return <article className={styles.market}>
    <div className={styles.summary}>
      <div>
        {blind ? <div className={styles.meta}>盲看 · 隐藏事后信息</div> : <div className={styles.meta}>{status}
          {market.closed_at ? " · 关闭于 " + formatDate(market.closed_at) : market.resolution_at ? " · 截止 " + formatDate(market.resolution_at) : ""}
          {market.volume != null && " · 累计成交 " + volume.format(Number(market.volume)) + " 美元"}
        </div>}
        <h3 lang="en">{market.question}</h3>
      </div>
      {!blind && <div className={styles.prices}>
        {market.outcomes.map(([name, price]) => <span key={name}>{label(name)} <strong>{percent.format(Number(price))}</strong></span>)}
      </div>}
    </div>
    {!blind && <div className={styles.meta}>
      {market.liquidity == null || spread == null || !market.updated_at ? "报价信息不完整 · " : spread >= 5 ? "价差较宽（≥5 个百分点） · " : ""}流动性 {market.liquidity != null ? volume.format(+market.liquidity)+" 美元" : "未知"} · 买卖价差 {spread == null ? "未知" : spread+" 个百分点"} · 更新于 {market.updated_at ? formatDate(market.updated_at) : "未知"}
      {market.updated_at && Date.parse(asOf) - Date.parse(market.updated_at) > 7200000 && " · 距查询时间已超过两小时"}
    </div>}
    <div className={styles.footer}>
      <span>{blind ? "已隐藏当前报价，研究引用以选中时点为准" : market.closed || expired ? "上方为结束后的报价，走势已剔除结算点" :
        market.weekly_change == null ? "暂无一周变化数据" : "「" + firstOutcome + "」近一周 " + change(Number(market.weekly_change))}</span>
      <ActionGroup>
        {historical && <Button size="sm" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>{reveal ? "隐藏当前信息" : "揭示当前信息"}</Button>}
        <ResearchLink market={market} first={history?.[0]} point={selected} asOf={selected ? historyReadAt : asOf} />
        {!blind && canMonitor && <LinkButton size="sm" href={"/monitors?prediction="+market.market_id+"&question="+encodeURIComponent(market.question)+(market.resolution_at ? "&expires="+encodeURIComponent(market.resolution_at) : "")}>设置概率提醒</LinkButton>}
        {source && <LinkButton size="sm" href={source} external target="_blank" rel="noreferrer">原市场</LinkButton>}
        <Button size="sm" busy={busy} busyLabel="读取走势…" aria-expanded={expanded} onClick={() => expanded ? setExpanded(false) : void load()}>{expanded ? "收起走势" : "查看七日走势"}</Button>
      </ActionGroup>
    </div>
    {expanded && <>
      {failed && <ErrorNote>走势读取失败，请稍后重试或查看原市场。</ErrorNote>}
      {history && <PriceHistory points={history} outcome={firstOutcome} focus={focus}
        onFocus={point => { setFocus(point); setReveal(false); }} />}
      <div className={styles.range}>
        <FormField label="回看截止时间（本地时间）"><Input type="datetime-local" value={end} disabled={busy} onChange={event => { setEnd(event.target.value); setReveal(false); setHistory(null); setFocus(null); setFailed(false); setInvalidEnd(Date.parse(event.target.value) > Date.now()); }} /></FormField>
        <Button size="sm" disabled={invalidEnd} busy={busy} onClick={() => void load()}>{end ? "回看此前七天" : "按默认时间查询"}</Button>
      </div>
      {invalidEnd && <ErrorNote>截止时间不能晚于当前时间。</ErrorNote>}
    </>}
  </article>;
}

export default function PredictionsPage() {
  const [topic, setTopic] = useState("");
  useEffect(() => {
    const market = new URLSearchParams(window.location.search).get("market");
    if (market && /^[0-9]{1,30}$/.test(market)) setTopic("market:" + market);
  }, []);
  const [scope, setScope] = useState("all");
  const [result, setResult] = useState<{ query: Query; data: Result } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function search() {
    if (!topic.trim() || busy) return;
    const query = { topic: publicQuery(topic.trim()), include_closed: scope === "all" };
    setBusy(true); setResult(null); setFailed(false);
    try { setResult({ query, data: await readMarkets(query) }); }
    catch { setFailed(true); } finally { setBusy(false); }
  }
  return <ConsoleShell active="predictions">
    <Card kicker="Polymarket · 公开事件" title="市场如何看待这件事？">
      <form className={styles.search} onSubmit={event => { event.preventDefault(); void search(); }}>
        <FormField label="公开关键词或事件链接"><Input type="search" value={topic} maxLength={256} required disabled={busy}
          placeholder="例如 Jensen Huang，或粘贴 Polymarket 事件链接" onChange={event => { setTopic(event.target.value); setResult(null); setFailed(false); }} /></FormField>
        <FormField label="市场范围"><Select disabled={busy} value={scope} onChange={event => { setScope(event.target.value); setResult(null); setFailed(false); }}>
          <option value="all">含已结束市场</option><option value="open">仅进行中</option>
        </Select></FormField>
        <Button variant="primary" type="submit" busy={busy} busyLabel="查询中…" disabled={!topic.trim()}>查询市场</Button>
      </form>
      <p className="card-note">仅在查询时发送公开关键词。支持常见中文名称和宏观事件，也可粘贴原链接。{publicQuery(topic.trim()) !== topic.trim() && <>将使用「{publicQuery(topic.trim())}」搜索。</>}</p>
      {failed && <ErrorNote>未能读取 Polymarket。请检查事件链接、网络或数据源设置后重试。</ErrorNote>}
      <div role="status" className={styles.meta}>{result && (result.data.markets.length ?
        "按累计成交额排序 · " + result.data.markets.length + " 个市场 · 查询于 " + formatDate(result.data.as_of) :
        "没有匹配的市场，请换用英文关键词或具体事件链接。")}</div>
      {result?.data.markets.map(market => <MarketRow key={market.market_id} market={market} asOf={result.data.as_of} query={result.query} />)}
    </Card>
  </ConsoleShell>;
}
