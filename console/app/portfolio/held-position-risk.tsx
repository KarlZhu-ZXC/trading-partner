"use client";

import { displayCode } from "../lib/display-code";
import { useId, useState } from "react";
import { useAccountLabel } from "../components/account-aliases";
import { MultiSelectAutosuggest } from "../components/multi-select-autosuggest";
import { SavedThemeMembership, type ThemeMembershipVersion } from "./saved-theme-membership";
import { ActionGroup, Button, DescriptionList, Disclosure, Empty, ErrorNote, FormActions, FormField, Input, Select, Table, formatDate, formatDecimal, shortId } from "../components/ui";
import { listOf } from "../lib/api";
import { compareDecimals } from "../lib/note-position-preview";
import { accountIdentity, SavedSnapshotsSelect, useScopedRead, type SavedAccountIdentity, type SavedAccountSource } from "./saved-account-scenarios";

type Row = Record<string, unknown>;
type Scope = { snapshot_id: string; instrument_id: string; benchmark_id: string; window: number };
type MarketSide = { source?: string; fetched_at?: string; missing_dates?: string[]; warning_codes?: string[]; source_warning_codes?: string[] };
type Result = {
  scope: Scope; snapshot_as_of: string; correlation: string | null; aligned_observations: number | null;
  missing_reason: string | null; execution_effect: false;
  policy: { version: number; system_default: boolean; max_absolute: string; above_limit: boolean | null } | null;
  market_evidence: { adjustment: string; start_date?: string; end_date?: string; calendar: string; subject: MarketSide; benchmark: MarketSide };
};
type LiquidityScope = { snapshot_id: string; instrument_id: string };
type LiquidityResult = {
  scope: LiquidityScope; execution_effect: false; snapshot_as_of: string; market_value: string | null;
  average_daily_turnover: string | null; participation_percent: string | null;
  above_limit: boolean | null; gap?: string; currency: string;
  policy: { version: number; system_default: boolean; limit_percent: string } | null;
  market_evidence: { source: string; report: string; fetched_at: string; start_date: string; end_date: string;
    sessions: { date: string; turnover: string }[] } | null;
};
type DisplayedSale = {
  requested_shares: string; displayed_shares_used: string; unpriced_shares: string;
  displayed_proceeds: string; displayed_average_price: string; best_bid: string;
  difference_per_share: string; difference_basis_points: string; levels: [string, string][];
};
type OrderBookResult = {
  scope: LiquidityScope & { sell_quantity?: string }; execution_effect: false; currency: string; gap?: string;
  book: { source: string; report: string; fetched_at: string; source_as_of: string | null;
    spread: string | null; bids: [string, string][]; asks: [string, string][]; sale?: DisplayedSale } | null;
};
const marketOf = (identity: string) => identity.split(":")[1];
const orderBookQuantity = /^[0-9]{1,16}(?:\.[0-9]{1,12})?$/u;
const held = (account: Row | undefined) => [...new Set(listOf<Row>(account, "positions").flatMap(row =>
  row.side === "long" && Number(row.quantity) > 0 && typeof row.instrument_id === "string"
    && /^(?:equity|etf):(US|A_SHARE):/.test(row.instrument_id)
    && row.currency === (marketOf(row.instrument_id) === "US" ? "USD" : "CNY") ? [row.instrument_id] : []
))];

function sourceText(side: MarketSide) {
  return [side.source ?? "不可用", side.fetched_at ? formatDate(side.fetched_at) : null,
    side.missing_dates?.length ? `缺少收盘价 ${side.missing_dates.join(", ")}` : null,
    ...new Set([...(side.warning_codes ?? []), ...(side.source_warning_codes ?? [])]),
  ].filter(Boolean).join(" · ");
}

function SnapshotSelect({ accounts, value, onChange }: { accounts: Row[]; value: string; onChange: (id: string) => void }) {
  const accountLabel = useAccountLabel();
  return <FormField label="账户快照" required>
    <Select required value={value} onChange={event => onChange(event.target.value)}>
      <option value="">选择一个账户</option>{accounts.map(account =>
        <option key={String(account.snapshot_id)} value={String(account.snapshot_id)}>{accountLabel(account)} · {formatDate(account.account_as_of)}</option>
      )}
    </Select>
  </FormField>;
}

function usePositionRiskRead<T extends { scope: { snapshot_id: string }; execution_effect: false }>(route: string) {
  return useScopedRead<T, T["scope"]>(route, (data, scope) => {
    const returned = new Map(Object.entries(data.scope ?? {}));
    return Object.entries(scope).every(([key, value]) => returned.get(key) === value);
  });
}

export function HeldPairRisk({ accounts }: { accounts: Row[] }) {
  const [snapshot, setSnapshot] = useState("");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [window, setWindow] = useState(20);
  const { clear, run, busy, error, result } = usePositionRiskRead<Result>("/api/portfolio/risk/held-pair");
  const candidates = accounts.filter(account => {
    const markets = held(account).map(marketOf);
    return typeof account.snapshot_id === "string" && new Set(markets).size < markets.length;
  });
  const holdings = held(candidates.find(account => account.snapshot_id === snapshot));
  const ready = holdings.includes(first) && holdings.includes(second) && first !== second && marketOf(first) === marketOf(second);
  return <Disclosure title="持仓对相关性" variant="panel">
    <p>比较同一保存账户中两个长期股票或 ETF 持仓的每日调整后价格收益。</p>
    {candidates.length === 0 ? <Empty>未发现任何已保存账户中存在同一市场的两个合格持仓。</Empty> :
      <form onSubmit={event => { event.preventDefault(); if (ready && !busy) void run({ snapshot_id: snapshot, instrument_id: first, benchmark_id: second, window }); }}>
        <div className="portfolio-form-grid">
          <SnapshotSelect accounts={candidates} value={snapshot} onChange={id => {
            clear(); setSnapshot(id); setFirst(""); setSecond("");
          }} />
          <FormField label="首次持仓" required><Select required value={first} disabled={!snapshot} onChange={event => {
            clear(); setFirst(event.target.value); setSecond("");
          }}><option value="">选择持仓</option>{holdings.map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="第二持仓" required><Select required value={second} disabled={!first} onChange={event => {
            clear(); setSecond(event.target.value);
          }}><option value="">选择持仓</option>{holdings.filter(id => id !== first && marketOf(id) === marketOf(first))
            .map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="日收益窗口"><Select value={window} onChange={event => {
            clear(); setWindow(Number(event.target.value));
          }}><option value={20}>20个完整收益</option><option value={60}>60个完整收益</option></Select></FormField>
        </div>
        <FormActions><Button type="submit" disabled={!ready || busy}>{busy ? "读取价格历史…" : "比较持仓配对"}</Button></FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result && <>
      {result.missing_reason && <ErrorNote>{result.missing_reason}</ErrorNote>}
      <DescriptionList items={[
        { label: "皮尔逊相关性", value: result.correlation === null ? "不可用" : formatDecimal(result.correlation, 4) },
        { label: "对齐日收益率", value: result.aligned_observations === null ? "不可用" : String(result.aligned_observations) },
        { label: "时间范围", value: result.market_evidence.start_date ? `${result.market_evidence.start_date} – ${result.market_evidence.end_date} · ${result.market_evidence.calendar}` : "不可用" },
        { label: "政策限制（绝对值）", value: result.policy ? `${result.policy.max_absolute} · v${result.policy.version}${result.policy.system_default ? " · 系统默认" : ""}${result.policy.above_limit === null ? "" : result.policy.above_limit ? " · 超过限额" : " · 在限额内"}` : "不可用" },
        { label: "调整", value: displayCode(result.market_evidence.adjustment) },
        { label: "快照时间", value: formatDate(result.snapshot_as_of) },
        { label: `${shortId(first)} 来源`, value: sourceText(result.market_evidence.subject) },
        { label: `${shortId(second)} 来源`, value: sourceText(result.market_evidence.benchmark) },
      ]} />
    </>}
  </Disclosure>;
}

type PortfolioScope = { market: string; window: number } & ({ snapshot_id: string } | { accounts: SavedAccountIdentity[] });
type PortfolioResult = {
  scope: PortfolioScope; execution_effect: false; currency: string; accounts: SavedAccountSource[];
  weighted_correlation: string | null; above_limit_pair_weight_percent: string | null;
  evaluated_pair_weight_percent: string | null; market_values: Record<string, string | null>;
  incomplete_position_snapshots?: string[];
  position_sources: Record<string, { snapshot_id: string; market_value: string | null }[]>;
  policy: { max_absolute: string; version: number; system_default: boolean } | null;
  pairs: { instrument_ids: [string, string]; correlation: string | null; above_limit: boolean | null; missing_reason: string | null }[];
  excluded_positions: { snapshot_id: string; instrument_id: string; currency: string; side: string }[];
  market_evidence: { adjustment: string; calendar: string; session_dates: string[];
    sources: (MarketSide & { instrument_id: string })[] };
};
const eligiblePortfolioMarkets = (accounts: Row[]) => ["US", "A_SHARE"].filter(market => {
  const count = new Set(accounts.flatMap(held).filter(id => marketOf(id) === market)).size;
  return count >= 2 && count <= 16;
});

export function HeldPortfolioRisk({ accounts }: { accounts: Row[] }) {
  const accountLabel = useAccountLabel();
  const [selected, setSelected] = useState<string[]>([]);
  const [market, setMarket] = useState("");
  const [window, setWindow] = useState(20);
  const { clear, run, busy, error, result } = useScopedRead<PortfolioResult, PortfolioScope>(
    "/api/portfolio/risk/held-portfolio", (data, scope) => {
      const ids = "accounts" in scope ? scope.accounts.map(row => row.snapshot_id) : [scope.snapshot_id];
      return data.scope.market === scope.market && data.scope.window === scope.window &&
        JSON.stringify(data.accounts.map(row => row.snapshot_id)) === JSON.stringify(ids);
    },
  );
  const candidates = accounts.filter(account => typeof account.snapshot_id === "string");
  const hasEligibleHoldings = candidates.some(account => held(account).length > 0);
  const byId = new Map(candidates.map(row => [row.snapshot_id, row]));
  const selectedAccounts = (ids: string[]) => ids.flatMap(id => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  const scoped = selectedAccounts(selected);
  const markets = eligiblePortfolioMarkets(scoped);
  const validAccounts = scoped.length <= 10 && scoped.length === selected.length &&
    (scoped.length === 1 || (scoped.every(row => row.environment === "real") &&
      new Set(scoped.map(row => JSON.stringify([row.provider, row.account_ref]))).size === scoped.length));
  const ready = validAccounts && markets.includes(market);
  const dates = result?.market_evidence.session_dates;
  function metric(value: string | null, suffix = "") {
    return value === null ? "不可用" : formatDecimal(value, 4) + suffix;
  }
  function sourceAccount(id: string) {
    const row = result?.accounts.find(account => account.snapshot_id === id);
    return row ? `${accountLabel(row)} · ${formatDate(row.account_as_of)}` : "不可用";
  }
  return <Disclosure title="组合相关性" variant="panel">
    <p>选择同一市场的 2 至 16 只不同股票或 ETF 多头持仓，最多使用 10 个已保存账户。先跨账户汇总每个标的的持仓市值，再计算各对标的的权重。</p>
    {!hasEligibleHoldings ? <Empty>未找到符合条件的持仓账户。</Empty> :
      <form onSubmit={event => {
        event.preventDefault();
        if (ready && !busy) void run(scoped.length === 1 ? { snapshot_id: selected[0], market, window } :
          { accounts: scoped.map(accountIdentity), market, window });
      }}>
        <div className="portfolio-form-grid">
          <SavedSnapshotsSelect accounts={candidates} value={selected} onChange={ids => {
            clear(); setSelected(ids);
            const available = eligiblePortfolioMarkets(selectedAccounts(ids));
            setMarket(available.includes(market) ? market : available.length === 1 ? available[0] : "");
          }} />
          <FormField label="市场" required><Select required value={market} disabled={!markets.length} onChange={event => {
            clear(); setMarket(event.target.value);
          }}><option value="">选择一个市场</option>{markets.map(id =>
            <option key={id} value={id}>{id === "US" ? "美国 · 美元" : "A股 · 人民币"}</option>
          )}</Select></FormField>
          <FormField label="日收益窗口"><Select value={window} onChange={event => {
            clear(); setWindow(Number(event.target.value));
          }}><option value={20}>20个完整收益</option><option value={60}>60个完整收益</option></Select></FormField>
        </div>
        {selected.length > 0 && !validAccounts && <ErrorNote>最多选择10个不同账户。多个快照需使用真实账户。</ErrorNote>}
        {selected.length > 0 && validAccounts && !markets.length && <p>选择一个市场内具有2至16只不同合格持仓的账户。</p>}
        <FormActions><Button type="submit" disabled={!ready || busy}>{busy ? "读取价格历史…" : "比较投资组合相关性"}</Button></FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result && <>
      {result.incomplete_position_snapshots?.length ? <ErrorNote>
        该持仓的覆盖范围未经验证 {result.incomplete_position_snapshots.map(sourceAccount).join(" / ")}.
      </ErrorNote> : result.weighted_correlation === null &&
        <ErrorNote>所有配对都需要完整的每日收益和正数保存值才能生成组合结果。</ErrorNote>}
      <DescriptionList items={[
        { label: "加权相关性", value: metric(result.weighted_correlation) },
        { label: "配对权重超过绝对限制", value: metric(result.above_limit_pair_weight_percent, "%") },
        { label: "配对权重评估", value: metric(result.evaluated_pair_weight_percent, "%") },
        { label: "政策限制（绝对值）", value: result.policy ? `${result.policy.max_absolute} · v${result.policy.version}${result.policy.system_default ? " · 系统默认" : ""}` : "不可用" },
        { label: "已保存快照", value: result.accounts.map(row => sourceAccount(row.snapshot_id)).join(" / ") },
        { label: "时间范围", value: dates?.length ? `${dates[0]} – ${dates.at(-1)} · ${result.market_evidence.calendar} · ${displayCode(result.market_evidence.adjustment)}` : "不可用" },
      ]} />
      <Disclosure title="持仓配对" variant="compact"><div className="table-wrap">
        <Table><thead><tr><th scope="col">持仓</th><th scope="col">相关性</th><th scope="col">策略</th></tr></thead>
          <tbody>{result.pairs.map(pair => <tr key={pair.instrument_ids.join("/")}>
            <th scope="row">{pair.instrument_ids.map(shortId).join(" / ")}</th><td>{metric(pair.correlation)}</td>
            <td>{pair.missing_reason ?? (pair.above_limit === null ? "不可用" : pair.above_limit ? "超出限制" : "在限额内")}</td>
          </tr>)}</tbody></Table>
      </div></Disclosure>
      <Disclosure title="持仓来源" variant="compact"><DescriptionList items={Object.entries(result.market_values).map(([id, value]) => {
        const source = result.market_evidence.sources.find(row => row.instrument_id === id);
        const contributions = result.position_sources[id].map(row =>
          `${sourceAccount(row.snapshot_id)} · ${metric(row.market_value, ` ${result.currency}`)}`);
        return { label: shortId(id), value: [metric(value, ` ${result.currency}`),
          source ? sourceText(source) : "标的或历史数据不可用", ...contributions].join(" / ") };
      })} /></Disclosure>
      {result.excluded_positions.length > 0 && <Disclosure title="本比较范围外的持仓" variant="compact">
        <ul>{result.excluded_positions.map(row =>
          <li key={`${row.snapshot_id}/${row.instrument_id}`}>{shortId(row.instrument_id)} · {row.currency} · {displayCode(row.side)} · {sourceAccount(row.snapshot_id)}</li>
        )}</ul>
      </Disclosure>}
    </>}
  </Disclosure>;
}

export function HeldPositionLiquidity({ accounts }: { accounts: Row[] }) {
  const sharesHint = useId();
  const [snapshot, setSnapshot] = useState("");
  const [instrument, setInstrument] = useState("");
  const [shares, setShares] = useState("");
  const { clear, run, busy, error, result } = usePositionRiskRead<LiquidityResult>("/api/portfolio/risk/held-liquidity");
  const depth = usePositionRiskRead<OrderBookResult>("/api/portfolio/risk/held-order-book");
  const candidates = accounts.filter(account => typeof account.snapshot_id === "string" &&
    held(account).some(id => marketOf(id) === "US"));
  const account = candidates.find(row => row.snapshot_id === snapshot);
  const holdings = held(account).filter(id => marketOf(id) === "US");
  const position = listOf<Row>(account, "positions").find(row =>
    row.instrument_id === instrument && row.side === "long" && row.currency === "USD");
  const savedShares = typeof position?.quantity === "string" ? position.quantity : null;
  const ready = holdings.includes(instrument);
  const market = result?.market_evidence;
  const book = depth.result?.book;
  const sale = book?.sale;
  const quantity = shares.trim();
  const validQuantity = !quantity || (orderBookQuantity.test(quantity) && /[1-9]/u.test(quantity));
  const aboveHolding = validQuantity && quantity !== "" && savedShares !== null &&
    compareDecimals(quantity, savedShares) === 1;
  const canUseSavedShares = savedShares !== null && orderBookQuantity.test(savedShares);
  function changeShares(value: string) {
    depth.clear();
    setShares(value);
  }
  function change() {
    clear();
    changeShares("");
  }
  function amount(value: string | null) {
    return value === null ? "不可用" : `${formatDecimal(value)} ${result?.currency}`;
  }
  return <Disclosure title="持仓位置流动性" variant="panel">
    <p>用已保存的美股多头持仓市值，对照最近 20 个完整常规交易时段的成交额。</p>
    {candidates.length === 0 ? <Empty>未保存任何符合条件的美元美股或 ETF 持仓。</Empty> :
      <form onSubmit={event => { event.preventDefault(); if (ready && !busy) void run({ snapshot_id: snapshot, instrument_id: instrument }); }}>
        <div className="portfolio-form-grid">
          <SnapshotSelect accounts={candidates} value={snapshot} onChange={id => { change(); setSnapshot(id); setInstrument(""); }} />
          <FormField label="持仓" required><Select required value={instrument} disabled={!snapshot} onChange={event => {
            change(); setInstrument(event.target.value);
          }}><option value="">选择持仓</option>{holdings.map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="测试卖出股数">
            <Input inputMode="decimal" maxLength={29} disabled={!ready} value={shares}
              aria-describedby={savedShares !== null ? sharesHint : undefined}
              aria-invalid={!validQuantity || aboveHolding}
              onChange={event => changeShares(event.target.value)} />
          </FormField>
        </div>
        {ready && savedShares !== null && <ActionGroup>
          <span id={sharesHint}>已保存持仓： {savedShares} 股</span>
          {canUseSavedShares && <Button type="button" onClick={() => changeShares(savedShares)}>使用已保存的份额</Button>}
        </ActionGroup>}
        <FormActions>
          <Button type="submit" disabled={!ready || busy}>{busy ? "正在读取换手率…" : "与换手率对比"}</Button>
          <Button type="button" disabled={!ready || !validQuantity || aboveHolding || depth.busy} onClick={() => {
            if (ready && validQuantity && !aboveHolding) void depth.run({
              snapshot_id: snapshot, instrument_id: instrument,
              ...(quantity ? { sell_quantity: quantity } : {}),
            });
          }}>{depth.busy ? "阅读订单簿中…" : "读取显示的订单簿"}</Button>
        </FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {!validQuantity && <ErrorNote>请输入正股数量。</ErrorNote>}
    {aboveHolding && <ErrorNote>持仓中请输入有效数量。</ErrorNote>}
    {depth.error && <ErrorNote>{depth.error}</ErrorNote>}
    {depth.result?.gap && <ErrorNote>{depth.result.gap}</ErrorNote>}
    {ready && result && <>
      {result.gap && <ErrorNote>{result.gap}</ErrorNote>}
      <DescriptionList items={[
        { label: "已保存持仓价值", value: `${amount(result.market_value)} · ${formatDate(result.snapshot_as_of)}` },
        { label: "日均成交额", value: amount(result.average_daily_turnover) },
        { label: "平均成交额占比", value: result.participation_percent === null ? "不可用" :
          Number(result.participation_percent) < 0.000001 ? "<0.000001%" : `${formatDecimal(result.participation_percent, 6)}%` },
        { label: "政策限额", value: result.policy ? `${result.policy.limit_percent}% · v${result.policy.version}${result.policy.system_default ? " · 系统默认" : ""}${result.above_limit === null ? "" : result.above_limit ? " · 超过限额" : " · 在限额内"}` : "不可用" },
        { label: "市场来源", value: market ? `${market.source} · ${market.report} · ${formatDate(market.fetched_at)}` : "不可用" },
      ]} />
      {market && <Disclosure title="各会话的换手率" variant="compact"><div className="table-wrap">
        <Table><thead><tr><th scope="col">会话</th><th scope="col">已报告换手率</th></tr></thead>
          <tbody>{market.sessions.map(session => <tr key={session.date}><th scope="row">{session.date}</th><td>{amount(session.turnover)}</td></tr>)}</tbody>
        </Table>
      </div></Disclosure>}
    </>}
    {ready && book && <section aria-label="显示订单簿">
      <DescriptionList items={[
        { label: "书目来源", value: `${book.source} · ${book.report}` },
        { label: "阅读时间", value: formatDate(book.fetched_at) },
        { label: "源报价时间", value: book.source_as_of ? formatDate(book.source_as_of) : "不可用" },
        { label: "显示价差", value: book.spread === null ? "不可用" :
          `${formatDecimal(book.spread, 6)} ${depth.result?.currency}` },
      ]} />
      <p>交易规模由 OpenD 提供。源报价时间和实际成交未经验证。</p>
      {sale && <section aria-label="显示卖出情景">
        <DescriptionList items={[
          { label: "按显示报价的股票", value: `${formatDecimal(sale.displayed_shares_used, 12)} / ${formatDecimal(sale.requested_shares, 12)}` },
          { label: "未定价股份", value: formatDecimal(sale.unpriced_shares, 12) },
          { label: "定价股份的所得额", value: `${formatDecimal(sale.displayed_proceeds, 6)} ${depth.result?.currency}` },
          { label: "定价股份的平均价格", value: `${formatDecimal(sale.displayed_average_price, 6)} ${depth.result?.currency}` },
          { label: "优于当前报价的最低买入价", value: `${formatDecimal(sale.difference_per_share, 6)} ${depth.result?.currency} 每股 · ${formatDecimal(sale.difference_basis_points, 6)} bp` },
        ]} />
      </section>}
      <div className="table-wrap"><Table>
        <thead><tr><th scope="col">价位</th><th scope="col">买入价</th><th scope="col">买一量</th>
          <th scope="col">卖出价</th><th scope="col">卖一量</th>{sale && <th scope="col">使用股数</th>}</tr></thead>
        <tbody>{Array.from({ length: Math.max(book.bids.length, book.asks.length) }, (_, index) =>
          <tr key={index}><th scope="row">{index + 1}</th>
            {[book.bids[index], book.asks[index]].flatMap(side => [side?.[0], side?.[1]]).map((value, cell) =>
              <td key={cell}>{value == null ? "—" : formatDecimal(value, 6)}</td>)}
            {sale && <td>{sale.levels[index] ? formatDecimal(sale.levels[index][1], 12) : "—"}</td>}
          </tr>)}</tbody>
      </Table></div>
    </section>}
  </Disclosure>;
}

type ThemeInput = { accounts: SavedAccountIdentity[] } & ({ instrument_ids: string[] } | { theme_version_id: string });
type ThemeResult = {
  execution_effect: false; snapshot_ids: string[]; instrument_ids: string[];
  accounts: SavedAccountSource[];
  policy: { version: number; is_system_default: boolean; limit_percent: string } | null;
  theme_membership?: ThemeMembershipVersion & { unheld_instrument_ids: string[] };
  groups: { currency: string; selected_value: string | null; denominator_value: string | null;
    value_percent: string | null; status: string; missing_value_instrument_ids: string[];
    members: { instrument_id: string; snapshot_id: string; side: string; market_value: string | null }[] }[];
};

export function ThemeExposure({ accounts }: { accounts: Row[] }) {
  const accountLabel = useAccountLabel();
  const [selected, setSelected] = useState<string[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [version, setVersion] = useState<ThemeMembershipVersion | null>(null);
  const { clear, run, busy, error, result } = useScopedRead<ThemeResult, ThemeInput>(
    "/api/portfolio/risk/theme-exposure",
    (data, scope) => JSON.stringify(data.snapshot_ids) === JSON.stringify(scope.accounts.map(row => row.snapshot_id)) &&
      ("theme_version_id" in scope ? data.theme_membership?.version_id === scope.theme_version_id :
        JSON.stringify(data.instrument_ids) === JSON.stringify(scope.instrument_ids)),
  );
  const scoped = selected.flatMap(id => accounts.filter(account => account.snapshot_id === id));
  const options = [...new Set(scoped.flatMap(account => listOf<Row>(account, "positions")
    .map(row => row.instrument_id).filter((id): id is string => typeof id === "string")))];
  const ready = scoped.length > 0 && scoped.length <= 10 && scoped.length === selected.length &&
    (scoped.length === 1 || scoped.every(account => account.environment === "real")) &&
    (!!version || (members.length > 0 && members.every(id => options.includes(id))));
  function submit() {
    const exactAccounts = scoped.map(accountIdentity);
    void run(version ? { accounts: exactAccounts, theme_version_id: version.version_id } :
      { accounts: exactAccounts, instrument_ids: members });
  }
  return <Disclosure title="主题敞口情景" variant="panel">
    <p>选择属于本比较主题的持仓。敞口使用每种货币的原始记录市场价值。</p>
    <div className="portfolio-form-grid">
      <SavedSnapshotsSelect accounts={accounts} value={selected} onChange={values => {
        clear(); setSelected(values); setMembers([]);
      }} />
      {!version && <MultiSelectAutosuggest label="主题持仓" required placeholder="选择持仓证券"
        options={options.map(value => ({ value, label: shortId(value) }))} value={members}
        onChange={values => { clear(); setMembers(values); }} />}
    </div>
    {version && <ActionGroup><p>使用归属关系 · {shortId(version.version_id)} · {formatDate(version.created_at)}</p>
      <Button onClick={() => { clear(); setVersion(null); }}>手动选择持仓</Button></ActionGroup>}
    <SavedThemeMembership holdings={options} onUse={selectedVersion => { clear(); setVersion(selectedVersion); }} />
    {scoped.length > 1 && scoped.some(account => account.environment !== "real") && <ErrorNote>多个快照必须属于真实账户。</ErrorNote>}
    {selected.length > 10 && <ErrorNote>最多选择10个账户。</ErrorNote>}
    <FormActions><Button disabled={!ready || busy} onClick={submit}>{busy ? "比较主题敞口…" : "比较主题敞口"}</Button></FormActions>
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result?.theme_membership?.unheld_instrument_ids.length ? <p>
      这些快照外的已保存成员 · {result.theme_membership.unheld_instrument_ids.map(shortId).join(", ")}
    </p> : null}
    {ready && result?.groups.map(group => {
      const amount = (value: string | null) => value === null ? "不可用" : `${formatDecimal(value)} ${group.currency}`;
      const policy = result.policy;
      const status = group.status === "BREACH" ? "超出限制" : group.status === "WITHIN_THRESHOLD" ? "在限额内" : "未评估";
      return <section key={group.currency} aria-label={`${group.currency} 主题敞口`}>
        <DescriptionList items={[
          { label: "所选持仓价值", value: amount(group.selected_value) },
          { label: "已记录总额", value: amount(group.denominator_value) },
          { label: "主题敞口", value: group.value_percent === null ? "不可用" : `${formatDecimal(group.value_percent, 6)}%` },
          { label: "政策限额", value: policy ? `${policy.limit_percent}% · v${policy.version}${policy.is_system_default ? " · 系统默认" : ""} · ${status}` : "不可用" },
        ]} />
        {group.missing_value_instrument_ids.length > 0 && <p>缺失市场价值 · {group.missing_value_instrument_ids.map(shortId).join(", ")}</p>}
        {group.members.length > 0 && <Disclosure title="已选持仓来源" variant="compact"><div className="table-wrap"><Table>
          <thead><tr><th scope="col">持仓</th><th scope="col">已保存快照</th><th scope="col">记录值</th></tr></thead>
          <tbody>{group.members.map(member => {
            const source = result.accounts.find(row => row.snapshot_id === member.snapshot_id);
            return <tr key={`${member.snapshot_id}:${member.instrument_id}`}><th scope="row">{shortId(member.instrument_id)} · {displayCode(member.side)}</th>
              <td>{source ? `${accountLabel(source)} · ${formatDate(source.account_as_of)}` : "不可用"}</td><td>{amount(member.market_value)}</td></tr>;
          })}</tbody>
        </Table></div></Disclosure>}
      </section>;
    })}
  </Disclosure>;
}
