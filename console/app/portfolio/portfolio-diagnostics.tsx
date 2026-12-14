"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { postApi } from "../lib/api";
import { formatDecimal } from "../lib/financial-format";
import { historicalTime } from "../lib/historical-trade-plan";
import { ActionGroup, Button, DescriptionList, Disclosure, ErrorNote, FormField, Input, Textarea } from "../components/ui";
import styles from "../styles/activity-review.module.css";

type Account = Record<string, unknown>;
type Amount = string | null;
const cashGaps: Record<string, string> = {
  STATUS: "委托状态未知", AFTER_FETCH: "委托时间晚于快照", REMAINING: "成交进度或剩余数量待核对",
  LIMIT: "未核实单一限价", BASIS: "证券类型或币种不满足估值条件",
};
const gaps: Record<string, string> = {
  TRADE_WINDOW: "成交覆盖不完整", SECURITY_EVENT: "证券变动待核对", OPENING_MARK: "缺少期初价格",
  QUANTITY_MISMATCH: "流水与数量变化不符", CASH_WINDOW: "外部资金未核实",
};
type Change = { gaps?: string[]; opening_quantity?: string; closing_quantity?: string; opening_value?: string; closing_value?: string; instrument_id: string; unavailable?: boolean; weight_change_pp: Amount;
  quantity_pp: Amount; price_pp: Amount; nav_pp: Amount; external_cash_pp: Amount; other_nav_pp: Amount };
type Fund = { fund_id: string; effective_at: string; published_at: string; observed_at: string; source_url: string };
type Report = {
  account: Account; currency: string; as_of: string; fetched_at: string; execution_effect: boolean;
  cash: Amount; nav: Amount; cash_pct: Amount; cash_on_hold: Amount; warnings: string[];
  buy_gaps?: { count: number; conflicts: number; items: { instrument_id: string; reasons: string[] }[] };
  limit_buys: { observed_count: number; priced_count: number; priced_limit_notional: Amount } | null;
  scenario: {
    components_complete: boolean; change: Amount; nav_change_pct: Amount; adjustment_cost: Amount;
    market_change: Amount; sector_change: Amount; fx_change: Amount; component_sources: Fund[];
    gaps: { instrument_id: string; reason: string; unknown_pct?: string }[];
    overlaps: { instrument_id: string; gross: string; net: string; legs: Record<string, string>; gross_nav_pct: Amount }[];
  };
  comparison: { from: string; through: string; previous_snapshot_id: string; activity_count: number;
    opening_nav?: string; closing_nav?: string; coverage_receipts?: Record<string, string[]>; receipt_ids: string[]; external_cash: Amount; fees: Amount; changes: Change[] } | null;
};

function amount(v: Amount, suffix = "") {
  return v == null ? "未知" : formatDecimal(v, 6) + suffix;
}

function DiagnosticResults({ data }: { data: Report }) {
  const { scenario: s, comparison: prior, limit_buys: buys } = data;
  return <div className={styles.body} aria-label="情景试算结果">
    <p>本账户 · {data.currency} · 估值 {data.as_of} · 抓取 {data.fetched_at} · {String(data.account.snapshot_id)}</p>
    {data.warnings.includes("ACCOUNT_SNAPSHOT_OLDER_THAN_24H") && <ErrorNote>账户快照已超过 24 小时。</ErrorNote>}
    <h3>现金与资金占用</h3>
    <DescriptionList columns={4} items={[
      { label: "账面现金", value: amount(data.cash) },
      { label: "现金占净资产", value: amount(data.cash_pct, "%") },
      { label: "券商报告冻结", value: amount(data.cash_on_hold) },
      { label: "可估值待买额", value: amount(buys?.priced_limit_notional ?? null),
        detail: buys ? "已估 " + buys.priced_count + " / 已见 " + buys.observed_count + " 笔" : "未见可核对的待买单" },
    ]} />
    <p>账面现金未必可用。待买额仅汇总有明确限价与成交进度的部分，不从现金重复扣减。</p>
    {buys && buys.observed_count > buys.priced_count && <p role="status">有 {buys.observed_count - buys.priced_count} 笔待买单无法估值。请核对原快照中的限价、币种和剩余数量。不可把部分金额当作总占用。</p>}
    {data.buy_gaps && data.buy_gaps.count + data.buy_gaps.conflicts > 0 &&
      <Disclosure title={"待买单估值缺口 · " + (data.buy_gaps.count + data.buy_gaps.conflicts) + " 笔"} variant="compact">
        <p>快照 {String(data.account.snapshot_id)} · 未核实部分会影响资金占用与风险判断。</p>
        {data.buy_gaps.conflicts > 0 && <p>同一订单的记录冲突 · {data.buy_gaps.conflicts} 笔</p>}
        {data.buy_gaps.items.map((gap, i) => <p key={i}>{gap.instrument_id} · {gap.reasons.map(key => cashGaps[key] ?? key).join("、")}</p>)}
        {data.buy_gaps.count > data.buy_gaps.items.length && <p>仅展示前 {data.buy_gaps.items.length} 条，请核对账户订单明细。</p>}
      </Disclosure>}
    {data.cash_on_hold == null && <p>冻结额未知，不能据此推断购买力。</p>}
    <h3>压力情景</h3>
    <DescriptionList columns={3} items={[
      { label: "市场影响", value: amount(s.market_change) },
      { label: "行业追加影响", value: amount(s.sector_change) },
      { label: "汇率追加影响", value: amount(s.fx_change) },
      { label: "情景市值变化", value: amount(s.change) },
      { label: "占原净资产", value: amount(s.nav_change_pct, "%") },
      { label: "另计调仓成本", value: amount(s.adjustment_cost) },
    ]} />
    <p>按市场、行业、汇率依次叠加，假设数量不变。仅估算股票和 ETF 持仓，不含现金汇兑、挂单、税费和交易执行。</p>
    <h3>持仓重叠</h3>
    {!s.components_complete && <p role="status">成分、估值或持仓覆盖不足。仅列出已识别的重叠。</p>}
    {s.gaps.map(g => <p key={g.instrument_id}>{g.instrument_id} · {g.unknown_pct != null ? "缺少成分权重 " + g.unknown_pct + "%" : "估值、币种或资产类型待核实"}</p>)}
    {s.overlaps.map(row => <div className={styles.event} key={row.instrument_id}>
      <strong>{row.instrument_id} · 总敞口 {amount(row.gross)} · 净敞口 {amount(row.net)} · 总敞口占净资产 {amount(row.gross_nav_pct, "%")}</strong>
      {Object.entries(row.legs).map(([ref, value]) => <small key={ref}>{ref} · {amount(value)}</small>)}
    </div>)}
    {s.components_complete && s.overlaps.length === 0 && <p>在上述假设范围内未发现重复持有。</p>}
    {s.component_sources.map(f => <small key={f.fund_id}>{f.fund_id} · 成分日期 {f.effective_at} · 发布 {f.published_at} · 观测 {f.observed_at} · {f.source_url}</small>)}
    <h3>持仓权重变化</h3>
    {!prior ? <p>没有可核对的前一期记录。</p> : <>
      <small>{prior.previous_snapshot_id} · {prior.from} 至 {prior.through} · {prior.activity_count} 笔流水</small>
      <p>外部净流入 {amount(prior.external_cash)} · 本币已核实费用 {amount(prior.fees)}。下列变化以百分点计，按期初价格计算数量影响，按期末数量计算价格影响。</p>
      {prior.changes.length === 0 && <p>没有可比较的本币持仓或净资产数据。</p>}
      {prior.changes.map(row => <div key={row.instrument_id} className={styles.event}>
        <strong>{row.instrument_id} · 权重变化 {amount(row.weight_change_pp)}</strong>
        {row.unavailable && <p>两期持仓的数量、估值或币种不完整，无法拆分。</p>}
        {row.gaps?.length ? <p>{row.gaps.map(code => gaps[code] ?? code).join(" · ")}</p> : null}
        {row.opening_quantity != null && <Disclosure title="核对权重计算" variant="compact">
          <p>数量 {row.opening_quantity} → {row.closing_quantity} · 市值 {row.opening_value} → {row.closing_value} {data.currency}</p>
          <p>净资产 {prior.opening_nav} → {prior.closing_nav} {data.currency}。各期市值除以同期净资产，两者相减后乘 100 得到百分点变化。</p>
        </Disclosure>}
        {!row.unavailable && <p>成交数量 {amount(row.quantity_pp)} · 价格 {amount(row.price_pp)} · 净资产分母 {amount(row.nav_pp)}，其中外部资金 {amount(row.external_cash_pp)}、其他变化 {amount(row.other_nav_pp)}</p>}
      </div>)}
      <p>缺少期初价格、流水覆盖或数量无法核对时，单项影响保留未知。净资产变化可同时包含市场波动与其他资金变化。</p>
    </>}
    <Disclosure title="数据来源与限制" variant="compact">
      <p>依据已存快照和回执，成分与汇率来自本次输入，系统未独立验证发行方。当前试算不会更新风险政策或产生订单。</p>
      {prior?.coverage_receipts && Object.entries(prior.coverage_receipts).map(([key, ids]) =>
        <p key={key}>{({trades:"成交",cash:"资金",fees:"费用"} as Record<string,string>)[key]} · {ids.join(" · ") || "未覆盖完整区间"}</p>)}
      {prior && <p>覆盖回执 · {prior.receipt_ids.join(" · ") || "无"}</p>}
      <p>{data.warnings.join(" · ")}</p>
    </Disclosure>
  </div>;
}

function Scenario({ account }: { account: Account }) {
  const positions = (Array.isArray(account.positions) ? account.positions : []) as Account[];
  const funds = positions.map(p => String(p.instrument_id)).filter(id => id.startsWith("etf:"));
  const currencies = Array.from(new Set(positions.map(p => String(p.currency)).filter(c => c !== account.base_currency)));
  const [required, setRequired] = useState(new Set<string>());
  function updateFields(form: HTMLFormElement) {
    clear();
    const fields = new FormData(form);
    const value = (key: string) => String(fields.get(key) ?? "").trim();
    const needed = new Set<string>();
    if (value("turnover") || value("cost")) needed.add("cost");
    if (Number(value("sector"))) needed.add("members");
    for (const id of funds) {
      if (["-url", "-asof", "-published", "-observed", "-weights"].some(key => value(id + key))) needed.add(id);
    }
    for (const currency of currencies) if (value(currency + "-shock")) needed.add(currency);
    setRequired(needed);
  }
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  function clear() {
    pending.current?.abort(); setBusy(false); setReport(null); setError(false);
  }
  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clear();
    const request = new AbortController();
    pending.current = request;
    const input = new FormData(event.currentTarget);
    const value = (key: string) => String(input.get(key) ?? "").trim();
    const { snapshot_id, account_ref, provider, environment } = account;
    const identity = { snapshot_id, account_ref, provider, environment };
    setBusy(true);
    try {
      const disclosures = funds.flatMap(fund_id => {
        const lines = value(fund_id + "-weights");
        const metadata = ["-url", "-asof", "-published", "-observed"].map(k => value(fund_id + k));
        if (!lines && !metadata.some(Boolean)) return [];
        const components = lines.split(/\n/).filter(line => line.trim()).map(line => {
          const pair = line.trim().split(/[,，\s]+/);
          if (pair.length !== 2) throw new Error();
          return { instrument_id: pair[0], weight_pct: pair[1] };
        });
        const [source_url, effective_at, published_at, observed_at] = metadata;
        return [{ fund_id, basis: "ISSUER_PHYSICAL_EQUITY", components, source_url, effective_at, published_at, observed_at }];
      });
      const fx = currencies.flatMap(currency => value(currency) || value(currency + "-shock") ?
        [{ currency, base_per_unit: value(currency), shock_pct: value(currency + "-shock") || "0" }] : []);
      const { data } = await postApi<{ data: Report }>("/api/portfolio/diagnostics", {
        account: identity, market_pct: value("market") || "0", sector_pct: value("sector") || "0",
        sector: value("members").split(/[,，\s]+/).filter(Boolean), funds: disclosures, fx,
        turnover: value("turnover") || null, cost_bps: value("cost") || null,
      }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (data?.execution_effect !== false || !data?.scenario || data.currency !== account.base_currency ||
        Object.entries(identity).some(([key, expected]) => !expected || data.account?.[key] !== expected) ||
        historicalTime(data.as_of) === null || historicalTime(data.as_of) !== historicalTime(account.account_as_of) ||
        historicalTime(data.fetched_at) === null || historicalTime(data.fetched_at) !== historicalTime(account.fetched_at)) throw new Error();
      setReport(data);
    } catch { if (!request.signal.aborted) setError(true); }
    finally { if (!request.signal.aborted) setBusy(false); }
  }
  return <form onSubmit={calculate} onChange={e => updateFields(e.currentTarget)} className={styles.root} autoComplete="off">
    <p>基于本账户当前显示的快照。只读取本地记录，留空表示不施加该冲击。调仓金额和费率需同时填写。</p>
    <div className={styles.sideBySide}>
      <FormField label="市场变化 %"><Input name="market" inputMode="decimal" /></FormField>
      <FormField label="行业额外变化 %"><Input name="sector" inputMode="decimal" /></FormField>
      <FormField label="假设调仓总额" required={required.has("cost")}><Input required={required.has("cost")} name="turnover" inputMode="decimal" /></FormField>
      <FormField label="假设成本（基点）" required={required.has("cost")}><Input required={required.has("cost")} name="cost" inputMode="decimal" /></FormField>
    </div>
    <FormField label="行业情景中的股票" required={required.has("members")}><Input required={required.has("members")} name="members" placeholder="填完整证券标识，多个用空格分隔" /></FormField>
    {currencies.map(c => <div className={styles.sideBySide} key={c}>
      <FormField label={"每单位 " + c + " 折合本币"} required={required.has(c)}><Input required={required.has(c)} name={c} inputMode="decimal" /></FormField>
      <FormField label={c + " 对本币变化 %"}><Input name={c + "-shock"} inputMode="decimal" /></FormField>
    </div>)}
    {funds.map(id => <Disclosure title={"成分资料 · " + id} variant="compact" key={id}>
      <div className={styles.body}>
        <p>仅接受发行方披露的实物股票持仓。未核实、杠杆、反向或合成产品请留空。提供资料时需完整填写，时间必须含时区且不晚于本次快照。</p>
        <FormField label="发行方公开网址" required={required.has(id)}><Input required={required.has(id)} name={id + "-url"} type="url" /></FormField>
        <FormField label="成分生效时间" required={required.has(id)}><Input required={required.has(id)} name={id + "-asof"} placeholder="2026-01-01T16:00:00-05:00" /></FormField>
        <FormField label="发行方公布时间" required={required.has(id)}><Input required={required.has(id)} name={id + "-published"} /></FormField>
        <FormField label="实际观测时间" required={required.has(id)}><Input required={required.has(id)} name={id + "-observed"} /></FormField>
        <FormField label="股票标识与权重百分比" required={required.has(id)}><Textarea required={required.has(id)} name={id + "-weights"} rows={4} placeholder="每行一个成分，例如 equity:US:SYN 2.5" /></FormField>
      </div>
    </Disclosure>)}
    <ActionGroup><Button type="submit" busy={busy} busyLabel="正在核对…" variant="primary">计算持仓情景</Button></ActionGroup>
    {error && <ErrorNote role="alert">无法核对此次试算，请检查账户、标的、时间、权重和币种对应关系。</ErrorNote>}
    {report && <DiagnosticResults data={report} />}
  </form>;
}

export function PortfolioDiagnostics({ account }: { account: Account }) {
  const [opened, setOpened] = useState(false);
  return <Disclosure title="持仓重叠、压力情景与资金占用" variant="compact" onToggle={yes => { if (yes) setOpened(true); }}>
    {opened && <Scenario account={account} />}
  </Disclosure>;
}
