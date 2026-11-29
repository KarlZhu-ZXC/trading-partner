"use client";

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
  return [side.source ?? "Unavailable", side.fetched_at ? formatDate(side.fetched_at) : null,
    side.missing_dates?.length ? `Missing closes on ${side.missing_dates.join(", ")}` : null,
    ...new Set([...(side.warning_codes ?? []), ...(side.source_warning_codes ?? [])]),
  ].filter(Boolean).join(" · ");
}

function SnapshotSelect({ accounts, value, onChange }: { accounts: Row[]; value: string; onChange: (id: string) => void }) {
  const accountLabel = useAccountLabel();
  return <FormField label="Saved Account Snapshot" required>
    <Select required value={value} onChange={event => onChange(event.target.value)}>
      <option value="">Choose an account</option>{accounts.map(account =>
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
  return <Disclosure title="Held Pair Correlation" variant="panel">
    <p>Compare daily adjusted-price returns for two long stock or ETF positions in one saved account and market.</p>
    {candidates.length === 0 ? <Empty>No saved account contains two eligible positions in the same market.</Empty> :
      <form onSubmit={event => { event.preventDefault(); if (ready && !busy) void run({ snapshot_id: snapshot, instrument_id: first, benchmark_id: second, window }); }}>
        <div className="portfolio-form-grid">
          <SnapshotSelect accounts={candidates} value={snapshot} onChange={id => {
            clear(); setSnapshot(id); setFirst(""); setSecond("");
          }} />
          <FormField label="First Holding" required><Select required value={first} disabled={!snapshot} onChange={event => {
            clear(); setFirst(event.target.value); setSecond("");
          }}><option value="">Choose a holding</option>{holdings.map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="Second Holding" required><Select required value={second} disabled={!first} onChange={event => {
            clear(); setSecond(event.target.value);
          }}><option value="">Choose a holding</option>{holdings.filter(id => id !== first && marketOf(id) === marketOf(first))
            .map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="Daily Return Window"><Select value={window} onChange={event => {
            clear(); setWindow(Number(event.target.value));
          }}><option value={20}>20 complete returns</option><option value={60}>60 complete returns</option></Select></FormField>
        </div>
        <FormActions><Button type="submit" disabled={!ready || busy}>{busy ? "Reading Price History…" : "Compare Held Pair"}</Button></FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result && <>
      {result.missing_reason && <ErrorNote>{result.missing_reason}</ErrorNote>}
      <DescriptionList items={[
        { label: "Pearson Correlation", value: result.correlation === null ? "Unavailable" : formatDecimal(result.correlation, 4) },
        { label: "Aligned Daily Returns", value: result.aligned_observations === null ? "Unavailable" : String(result.aligned_observations) },
        { label: "Window", value: result.market_evidence.start_date ? `${result.market_evidence.start_date} – ${result.market_evidence.end_date} · ${result.market_evidence.calendar}` : "Unavailable" },
        { label: "Policy Limit (Absolute)", value: result.policy ? `${result.policy.max_absolute} · v${result.policy.version}${result.policy.system_default ? " · System Default" : ""}${result.policy.above_limit === null ? "" : result.policy.above_limit ? " · Above Limit" : " · Within Limit"}` : "Unavailable" },
        { label: "Adjustment", value: result.market_evidence.adjustment },
        { label: "Snapshot Time", value: formatDate(result.snapshot_as_of) },
        { label: `${shortId(first)} Source`, value: sourceText(result.market_evidence.subject) },
        { label: `${shortId(second)} Source`, value: sourceText(result.market_evidence.benchmark) },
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
    return value === null ? "Unavailable" : formatDecimal(value, 4) + suffix;
  }
  function sourceAccount(id: string) {
    const row = result?.accounts.find(account => account.snapshot_id === id);
    return row ? `${accountLabel(row)} · ${formatDate(row.account_as_of)}` : "Unavailable";
  }
  return <Disclosure title="Portfolio Correlation" variant="panel">
    <p>Compare 2–16 distinct long stocks and ETFs in one market across up to 10 saved accounts. A holding’s values are summed across accounts before weighting each pair.</p>
    {!hasEligibleHoldings ? <Empty>No saved account contains eligible holdings.</Empty> :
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
          <FormField label="Market" required><Select required value={market} disabled={!markets.length} onChange={event => {
            clear(); setMarket(event.target.value);
          }}><option value="">Choose a market</option>{markets.map(id =>
            <option key={id} value={id}>{id === "US" ? "US · USD" : "A Share · CNY"}</option>
          )}</Select></FormField>
          <FormField label="Daily Return Window"><Select value={window} onChange={event => {
            clear(); setWindow(Number(event.target.value));
          }}><option value={20}>20 complete returns</option><option value={60}>60 complete returns</option></Select></FormField>
        </div>
        {selected.length > 0 && !validAccounts && <ErrorNote>Choose up to 10 distinct accounts. Multiple snapshots require real accounts.</ErrorNote>}
        {selected.length > 0 && validAccounts && !markets.length && <p>Choose accounts with 2–16 distinct eligible holdings in one market.</p>}
        <FormActions><Button type="submit" disabled={!ready || busy}>{busy ? "Reading Price History…" : "Compare Portfolio Correlation"}</Button></FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result && <>
      {result.incomplete_position_snapshots?.length ? <ErrorNote>
        Holding coverage is unverified for {result.incomplete_position_snapshots.map(sourceAccount).join(" / ")}.
      </ErrorNote> : result.weighted_correlation === null &&
        <ErrorNote>All pairs need complete daily returns and positive saved values for a portfolio result.</ErrorNote>}
      <DescriptionList items={[
        { label: "Weighted Correlation", value: metric(result.weighted_correlation) },
        { label: "Pair Weight Above Absolute Limit", value: metric(result.above_limit_pair_weight_percent, "%") },
        { label: "Pair Weight Evaluated", value: metric(result.evaluated_pair_weight_percent, "%") },
        { label: "Policy Limit (Absolute)", value: result.policy ? `${result.policy.max_absolute} · v${result.policy.version}${result.policy.system_default ? " · System Default" : ""}` : "Unavailable" },
        { label: "Saved Snapshots", value: result.accounts.map(row => sourceAccount(row.snapshot_id)).join(" / ") },
        { label: "Window", value: dates?.length ? `${dates[0]} – ${dates.at(-1)} · ${result.market_evidence.calendar} · ${result.market_evidence.adjustment}` : "Unavailable" },
      ]} />
      <Disclosure title="Holding Pairs" variant="compact"><div className="table-wrap">
        <Table><thead><tr><th scope="col">Holdings</th><th scope="col">Correlation</th><th scope="col">Policy</th></tr></thead>
          <tbody>{result.pairs.map(pair => <tr key={pair.instrument_ids.join("/")}>
            <th scope="row">{pair.instrument_ids.map(shortId).join(" / ")}</th><td>{metric(pair.correlation)}</td>
            <td>{pair.missing_reason ?? (pair.above_limit === null ? "Unavailable" : pair.above_limit ? "Above Limit" : "Within Limit")}</td>
          </tr>)}</tbody></Table>
      </div></Disclosure>
      <Disclosure title="Holding Sources" variant="compact"><DescriptionList items={Object.entries(result.market_values).map(([id, value]) => {
        const source = result.market_evidence.sources.find(row => row.instrument_id === id);
        const contributions = result.position_sources[id].map(row =>
          `${sourceAccount(row.snapshot_id)} · ${metric(row.market_value, ` ${result.currency}`)}`);
        return { label: shortId(id), value: [metric(value, ` ${result.currency}`),
          source ? sourceText(source) : "Instrument or history unavailable", ...contributions].join(" / ") };
      })} /></Disclosure>
      {result.excluded_positions.length > 0 && <Disclosure title="Positions Outside This Comparison" variant="compact">
        <ul>{result.excluded_positions.map(row =>
          <li key={`${row.snapshot_id}/${row.instrument_id}`}>{shortId(row.instrument_id)} · {row.currency} · {row.side} · {sourceAccount(row.snapshot_id)}</li>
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
    return value === null ? "Unavailable" : `${formatDecimal(value)} ${result?.currency}`;
  }
  return <Disclosure title="Held Position Liquidity" variant="panel">
    <p>Compare the saved value of one US long position with 20 complete regular sessions of reported turnover.</p>
    {candidates.length === 0 ? <Empty>No eligible USD US stock or ETF position is saved.</Empty> :
      <form onSubmit={event => { event.preventDefault(); if (ready && !busy) void run({ snapshot_id: snapshot, instrument_id: instrument }); }}>
        <div className="portfolio-form-grid">
          <SnapshotSelect accounts={candidates} value={snapshot} onChange={id => { change(); setSnapshot(id); setInstrument(""); }} />
          <FormField label="Holding" required><Select required value={instrument} disabled={!snapshot} onChange={event => {
            change(); setInstrument(event.target.value);
          }}><option value="">Choose a holding</option>{holdings.map(id => <option key={id} value={id}>{shortId(id)}</option>)}</Select></FormField>
          <FormField label="Shares to Test Selling">
            <Input inputMode="decimal" maxLength={29} disabled={!ready} value={shares}
              aria-describedby={savedShares !== null ? sharesHint : undefined}
              aria-invalid={!validQuantity || aboveHolding}
              onChange={event => changeShares(event.target.value)} />
          </FormField>
        </div>
        {ready && savedShares !== null && <ActionGroup>
          <span id={sharesHint}>Saved Holding: {savedShares} shares</span>
          {canUseSavedShares && <Button type="button" onClick={() => changeShares(savedShares)}>Use Saved Shares</Button>}
        </ActionGroup>}
        <FormActions>
          <Button type="submit" disabled={!ready || busy}>{busy ? "Reading Turnover…" : "Compare With Turnover"}</Button>
          <Button type="button" disabled={!ready || !validQuantity || aboveHolding || depth.busy} onClick={() => {
            if (ready && validQuantity && !aboveHolding) void depth.run({
              snapshot_id: snapshot, instrument_id: instrument,
              ...(quantity ? { sell_quantity: quantity } : {}),
            });
          }}>{depth.busy ? "Reading Order Book…" : "Read Displayed Order Book"}</Button>
        </FormActions>
      </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {!validQuantity && <ErrorNote>Enter a positive share quantity.</ErrorNote>}
    {aboveHolding && <ErrorNote>Enter a quantity within the saved holding.</ErrorNote>}
    {depth.error && <ErrorNote>{depth.error}</ErrorNote>}
    {depth.result?.gap && <ErrorNote>{depth.result.gap}</ErrorNote>}
    {ready && result && <>
      {result.gap && <ErrorNote>{result.gap}</ErrorNote>}
      <DescriptionList items={[
        { label: "Saved Holding Value", value: `${amount(result.market_value)} · ${formatDate(result.snapshot_as_of)}` },
        { label: "Average Daily Turnover", value: amount(result.average_daily_turnover) },
        { label: "Share of Average Turnover", value: result.participation_percent === null ? "Unavailable" :
          Number(result.participation_percent) < 0.000001 ? "<0.000001%" : `${formatDecimal(result.participation_percent, 6)}%` },
        { label: "Policy Limit", value: result.policy ? `${result.policy.limit_percent}% · v${result.policy.version}${result.policy.system_default ? " · System Default" : ""}${result.above_limit === null ? "" : result.above_limit ? " · Above Limit" : " · Within Limit"}` : "Unavailable" },
        { label: "Market Source", value: market ? `${market.source} · ${market.report} · ${formatDate(market.fetched_at)}` : "Unavailable" },
      ]} />
      {market && <Disclosure title="Turnover by Session" variant="compact"><div className="table-wrap">
        <Table><thead><tr><th scope="col">Session</th><th scope="col">Reported Turnover</th></tr></thead>
          <tbody>{market.sessions.map(session => <tr key={session.date}><th scope="row">{session.date}</th><td>{amount(session.turnover)}</td></tr>)}</tbody>
        </Table>
      </div></Disclosure>}
    </>}
    {ready && book && <section aria-label="Displayed Order Book">
      <DescriptionList items={[
        { label: "Book Source", value: `${book.source} · ${book.report}` },
        { label: "Read Time", value: formatDate(book.fetched_at) },
        { label: "Source Quote Time", value: book.source_as_of ? formatDate(book.source_as_of) : "Unavailable" },
        { label: "Displayed Spread", value: book.spread === null ? "Unavailable" :
          `${formatDecimal(book.spread, 6)} ${depth.result?.currency}` },
      ]} />
      <p>Sizes are as reported by OpenD. Source quote time and actual execution are unverified.</p>
      {sale && <section aria-label="Displayed Sale Scenario">
        <DescriptionList items={[
          { label: "Shares Priced by Displayed Bids", value: `${formatDecimal(sale.displayed_shares_used, 12)} of ${formatDecimal(sale.requested_shares, 12)}` },
          { label: "Unpriced Shares", value: formatDecimal(sale.unpriced_shares, 12) },
          { label: "Proceeds for Priced Shares", value: `${formatDecimal(sale.displayed_proceeds, 6)} ${depth.result?.currency}` },
          { label: "Average Price of Priced Shares", value: `${formatDecimal(sale.displayed_average_price, 6)} ${depth.result?.currency}` },
          { label: "Below Best Displayed Bid", value: `${formatDecimal(sale.difference_per_share, 6)} ${depth.result?.currency} per share · ${formatDecimal(sale.difference_basis_points, 6)} bp` },
        ]} />
      </section>}
      <div className="table-wrap"><Table>
        <thead><tr><th scope="col">Level</th><th scope="col">Bid Price</th><th scope="col">Bid Size</th>
          <th scope="col">Ask Price</th><th scope="col">Ask Size</th>{sale && <th scope="col">Shares Used</th>}</tr></thead>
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
  return <Disclosure title="Theme Exposure Scenario" variant="panel">
    <p>Select the holdings that belong to the theme for this comparison. Exposure uses gross recorded market value in each currency.</p>
    <div className="portfolio-form-grid">
      <SavedSnapshotsSelect accounts={accounts} value={selected} onChange={values => {
        clear(); setSelected(values); setMembers([]);
      }} />
      {!version && <MultiSelectAutosuggest label="Theme Holdings" required placeholder="Choose held Instruments"
        options={options.map(value => ({ value, label: shortId(value) }))} value={members}
        onChange={values => { clear(); setMembers(values); }} />}
    </div>
    {version && <ActionGroup><p>Using membership · {shortId(version.version_id)} · {formatDate(version.created_at)}</p>
      <Button onClick={() => { clear(); setVersion(null); }}>Choose Holdings Manually</Button></ActionGroup>}
    <SavedThemeMembership holdings={options} onUse={selectedVersion => { clear(); setVersion(selectedVersion); }} />
    {scoped.length > 1 && scoped.some(account => account.environment !== "real") && <ErrorNote>Multiple snapshots must belong to real accounts.</ErrorNote>}
    {selected.length > 10 && <ErrorNote>Select up to 10 accounts.</ErrorNote>}
    <FormActions><Button disabled={!ready || busy} onClick={submit}>{busy ? "Comparing Theme Exposure…" : "Compare Theme Exposure"}</Button></FormActions>
    {error && <ErrorNote>{error}</ErrorNote>}
    {ready && result?.theme_membership?.unheld_instrument_ids.length ? <p>
      Saved members outside these snapshots · {result.theme_membership.unheld_instrument_ids.map(shortId).join(", ")}
    </p> : null}
    {ready && result?.groups.map(group => {
      const amount = (value: string | null) => value === null ? "Unavailable" : `${formatDecimal(value)} ${group.currency}`;
      const policy = result.policy;
      const status = group.status === "BREACH" ? "Above Limit" : group.status === "WITHIN_THRESHOLD" ? "Within Limit" : "Not Evaluated";
      return <section key={group.currency} aria-label={`${group.currency} Theme Exposure`}>
        <DescriptionList items={[
          { label: "Selected Holdings Value", value: amount(group.selected_value) },
          { label: "Gross Recorded Value", value: amount(group.denominator_value) },
          { label: "Theme Exposure", value: group.value_percent === null ? "Unavailable" : `${formatDecimal(group.value_percent, 6)}%` },
          { label: "Policy Limit", value: policy ? `${policy.limit_percent}% · v${policy.version}${policy.is_system_default ? " · System Default" : ""} · ${status}` : "Unavailable" },
        ]} />
        {group.missing_value_instrument_ids.length > 0 && <p>Missing market values · {group.missing_value_instrument_ids.map(shortId).join(", ")}</p>}
        {group.members.length > 0 && <Disclosure title="Selected Holding Sources" variant="compact"><div className="table-wrap"><Table>
          <thead><tr><th scope="col">Holding</th><th scope="col">Saved Snapshot</th><th scope="col">Recorded Value</th></tr></thead>
          <tbody>{group.members.map(member => {
            const source = result.accounts.find(row => row.snapshot_id === member.snapshot_id);
            return <tr key={`${member.snapshot_id}:${member.instrument_id}`}><th scope="row">{shortId(member.instrument_id)} · {member.side}</th>
              <td>{source ? `${accountLabel(source)} · ${formatDate(source.account_as_of)}` : "Unavailable"}</td><td>{amount(member.market_value)}</td></tr>;
          })}</tbody>
        </Table></div></Disclosure>}
      </section>;
    })}
  </Disclosure>;
}
