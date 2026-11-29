"use client";

import { Tag } from "../components/ui/controls";

import { useAccountLabel } from "../components/account-aliases";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, DatabaseZap, ReceiptText, RefreshCw } from "lucide-react";
import { ConsoleShell } from "../components/console-shell";
import { CombinedTransferFreeReturns } from "./combined-transfer-free-returns";
import { CoveredAccountReturns } from "../components/covered-account-returns";
import { PositionSleeves } from "../components/position-sleeves";
import { PortfolioBudget } from "../components/portfolio-budget";
import { PortfolioOpportunities } from "../components/portfolio-opportunities";
import { HeldPairRisk, HeldPortfolioRisk, HeldPositionLiquidity, ThemeExposure } from "./held-position-risk";
import { ActionGroup, FormActions,
  ErrorNote,
  Button,
  FormField,
  ActionButton,
  Badge,
  Card,
  DataBoundary,
  DescriptionList,
  Disclosure,
  Empty,
  HorizontalTabs,
  PageActionMenu,
  Paginator,
  Input,
  Select,
  SortableTableHeader,
  displayJson,
  formatDate,
  formatDecimal,
  shortId,
  Table,
} from "../components/ui";
import { listOf, postApi, useApi } from "../lib/api";
import { useAgentPageContext } from "../lib/agent-page-context";
import { CYCLE_ACTIVITY_COUNTS_HELP, cycleActivityCounts } from "../lib/trade-cycle-counts";
import { asObject as asDict, textDash as text } from "../lib/coerce";

type Dict = Record<string, unknown>;
type Tab = "holdings" | "activity" | "performance" | "risk" | "budget" | "opportunities" | "sleeves";
type PositionSortKey =
  | "instrument_id"
  | "snapshot_price"
  | "side"
  | "quantity"
  | "average_cost"
  | "market_value"
  | "unrealized_pnl"
  | "currency";
type PositionSort = { key: PositionSortKey | null; direction: "asc" | "desc" };

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "holdings", label: "Holdings" },
  { id: "activity", label: "Activity" },
  { id: "performance", label: "Performance" },
  { id: "risk", label: "Risk" },
  { id: "sleeves", label: "Sleeves" },
  { id: "budget", label: "Budget" },
  { id: "opportunities", label: "Opportunities" },
];
const DEFAULT_POSITION_SORT: PositionSort = { key: "market_value", direction: "desc" };
const NUMERIC_POSITION_KEYS = new Set<PositionSortKey>([
  "snapshot_price",
  "quantity",
  "average_cost",
  "market_value",
  "unrealized_pnl",
]);
const ACCOUNT_PROVENANCE_NOTES: Record<string, string> = {
  MOOMOO_CASH_MATCHES_NATIVE_FIELD: "Saved cash was verified against the currency-specific cash field.",
  ACCOUNT_AS_OF_FETCH_TIME: "The broker did not provide an authoritative account timestamp; Data time uses the fetch time.",
  PRICE_TIME_IS_FETCH_TIME: "The broker supplied a position price without its own timestamp; the displayed price time uses the fetch time.",
  PRICE_TIME_UNAVAILABLE: "No broker-native price timestamp is available; Snapshot Price uses the broker valuation and is not a tradable quote.",
  BROKER_VALUATION_PRICE_DERIVED: "Snapshot price is derived from absolute market value divided by quantity; it is valuation-only, not a tradable quote.",
  ASSET_TYPE_ASSUMED_EQUITY: "The broker feed does not reliably distinguish stocks from ETFs; instruments are provisionally classified as equity.",
};
const ACCOUNT_QUALITY_ISSUES: Record<string, string> = {
  MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED: "The reporting currency could not be verified. Aggregate balances are unavailable.",
  MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE: "Reported cash differs from cash held in this currency. This snapshot retains the reported balance.",
  MOOMOO_MARGIN_USAGE_UNAVAILABLE: "Financing usage was unavailable for this snapshot.",
  SCHWAB_CASH_BALANCE_UNAVAILABLE: "The broker did not return a usable cash balance.",
  SCHWAB_OPEN_ORDERS_UNAVAILABLE: "Open Orders could not be verified; an empty list must not be read as zero orders.",
};
const DATA_NOTE_COPY: Record<string, { title: string; detail: string }> = {
  GROSS_POSITION_VALUE: {
    title: "Gross Position Value",
    detail: "Exposure adds the absolute market value of every position, so it is gross exposure—not account NAV or long/short net exposure.",
  },
  MISSING_MARKET_VALUE: {
    title: "Missing Market Value",
    detail: "At least one position has no broker valuation and is excluded from the exposure total.",
  },
  FX_CONVERSION_UNAVAILABLE: {
    title: "FX Conversion Unavailable",
    detail: "Values in different currencies are kept separate because no verified FX conversion was available.",
  },
};

function cyclePnlDisplay(cycle: Dict): {
  label: string;
  value: string;
  detail: string | null;
} {
  const currency = text(cycle.currency, "");
  if (cycle.net_realized_pnl != null) {
    return {
      label: "Net P/L",
      value: `${formatDecimal(cycle.net_realized_pnl)} ${currency}`.trim(),
      detail: null,
    };
  }
  if (cycle.gross_realized_pnl != null) {
    return {
      label: "Gross P/L",
      value: `${formatDecimal(cycle.gross_realized_pnl)} ${currency}`.trim(),
      detail: "Fees unavailable",
    };
  }
  return { label: "P/L", value: "—", detail: null };
}

function cycleStatusTone(value: unknown): "good" | "bad" | "neutral" {
  const status = text(value, "UNKNOWN").toUpperCase();
  if (status === "OPEN") return "good";
  if (status === "UNRESOLVED") return "bad";
  return "neutral";
}


/** Invocation POSTs are {tool_name,result}; direct aggregate fields are envelopes. */
function invocationResult(value: unknown): Dict {
  const record = asDict(value);
  return asDict(record.result ?? record);
}

function envelope(value: unknown): Dict {
  const result = invocationResult(value);
  return result && ("ok" in result || "data" in result || "errors" in result) ? result : {};
}

function data<T extends Dict = Dict>(value: unknown): T | null {
  return envelope(value).data && typeof envelope(value).data === "object"
    ? envelope(value).data as T
    : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function idempotencyKey(prefix: string): string {
  return `console-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function dateInput(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function yearStart(): string {
  return `${new Date().getUTCFullYear()}-01-01`;
}

function errorMessage(value: unknown, fallback: string): string {
  const env = envelope(value);
  const first = Array.isArray(env.errors) ? asDict(env.errors[0]) : {};
  return `${text(first.code, "REQUEST_FAILED")} · ${text(first.message, fallback)}`;
}

function warningCodes(value: unknown): string[] {
  const direct = invocationResult(value);
  const env = envelope(value);
  const source = Object.keys(env).length > 0 ? env : direct;
  const warnings = Array.isArray(source.warnings)
    ? source.warnings.flatMap((item) => {
        if (typeof item === "string") return [item];
        const code = asDict(item).code;
        return typeof code === "string" ? [code] : [];
      })
    : [];
  return warnings.concat(stringList(source.warning_codes));
}

function formatRatioPercent(value: unknown): string {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? formatDecimal(numeric * 100) : "—";
}

function snapshotPrice(position: Dict): number | string | null {
  const direct = position.snapshot_price ?? position.market_price;
  if (direct !== null && direct !== undefined && direct !== "") return direct as number | string;
  const marketValue = Number(position.market_value);
  const quantity = Number(position.quantity);
  if (!Number.isFinite(marketValue) || !Number.isFinite(quantity) || quantity <= 0) return null;
  return Math.abs(marketValue) / quantity;
}

function snapshotPriceBasis(position: Dict): string | null {
  if (typeof position.snapshot_price_basis === "string") return position.snapshot_price_basis;
  if (position.market_price !== null && position.market_price !== undefined) return "BROKER_REPORTED_PRICE";
  return snapshotPrice(position) === null ? null : "BROKER_VALUATION_ONLY";
}

function compactInstrumentId(value: unknown): string {
  const instrumentId = text(value).split("/", 1)[0];
  const parts = instrumentId.split(":");
  return parts.length >= 3 ? `${parts[1]}:${parts.slice(2).join(":")}` : instrumentId;
}

function exposureKey(item: Dict): string {
  return text(item.dimension).toLowerCase() === "instrument"
    ? compactInstrumentId(item.key)
    : text(item.key);
}

type ExposurePositionSummary = {
  quantity: number;
  averageCost: number | null;
  currency: string;
};

function exposurePositionSummaries(accounts: Dict[]): Map<string, ExposurePositionSummary> {
  const aggregates = new Map<string, {
    quantity: number;
    costValue: number;
    costQuantity: number;
    costComplete: boolean;
    currency: string;
  }>();
  for (const account of accounts) {
    for (const position of listOf<Dict>(account, "positions")) {
      const instrumentId = text(position.instrument_id, "");
      const currency = text(position.currency, "").toUpperCase();
      const rawQuantity = Number(position.quantity);
      if (!instrumentId || !currency || !Number.isFinite(rawQuantity)) continue;
      const absoluteQuantity = Math.abs(rawQuantity);
      const signedQuantity = text(position.side, "long").toLowerCase() === "short"
        ? -absoluteQuantity
        : absoluteQuantity;
      const averageCost = Number(position.average_cost);
      const key = `${instrumentId}/${currency}`;
      const aggregate = aggregates.get(key) ?? {
        quantity: 0,
        costValue: 0,
        costQuantity: 0,
        costComplete: true,
        currency,
      };
      aggregate.quantity += signedQuantity;
      if (Number.isFinite(averageCost) && absoluteQuantity > 0) {
        aggregate.costValue += averageCost * absoluteQuantity;
        aggregate.costQuantity += absoluteQuantity;
      } else {
        aggregate.costComplete = false;
      }
      aggregates.set(key, aggregate);
    }
  }
  return new Map([...aggregates.entries()].map(([key, aggregate]) => [key, {
    quantity: aggregate.quantity,
    averageCost: aggregate.costComplete && aggregate.costQuantity > 0
      ? aggregate.costValue / aggregate.costQuantity
      : null,
    currency: aggregate.currency,
  }]));
}

function sortedExposureItems(items: Dict[]): Dict[] {
  const dimensionOrder = new Map([["currency", 0], ["market", 1], ["instrument", 2]]);
  return [...items].sort((left, right) => {
    const leftDimension = text(left.dimension, "").toLowerCase();
    const rightDimension = text(right.dimension, "").toLowerCase();
    const dimensionDifference = (dimensionOrder.get(leftDimension) ?? 99)
      - (dimensionOrder.get(rightDimension) ?? 99);
    if (dimensionDifference !== 0) return dimensionDifference;
    const leftWeight = Number(left.weight);
    const rightWeight = Number(right.weight);
    const safeLeftWeight = Number.isFinite(leftWeight) ? leftWeight : -1;
    const safeRightWeight = Number.isFinite(rightWeight) ? rightWeight : -1;
    if (safeLeftWeight !== safeRightWeight) return safeRightWeight - safeLeftWeight;
    return text(left.key, "").localeCompare(text(right.key, ""));
  });
}

function titleCase(value: unknown): string {
  return text(value).replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function sortedPositions(positions: Dict[], sort: PositionSort): Dict[] {
  if (sort.key === null) return positions;
  const key = sort.key;
  return positions
    .map((position, index) => ({ position, index }))
    .sort((left, right) => {
      const leftValue = key === "snapshot_price" ? snapshotPrice(left.position) : left.position[key];
      const rightValue = key === "snapshot_price" ? snapshotPrice(right.position) : right.position[key];
      const leftMissing = leftValue === null || leftValue === undefined || leftValue === "";
      const rightMissing = rightValue === null || rightValue === undefined || rightValue === "";
      if (leftMissing || rightMissing) {
        if (leftMissing && rightMissing) return left.index - right.index;
        return leftMissing ? 1 : -1;
      }
      const comparison = NUMERIC_POSITION_KEYS.has(key)
        ? Number(leftValue) - Number(rightValue)
        : String(leftValue).localeCompare(String(rightValue), "zh-CN", { numeric: true, sensitivity: "base" });
      return (sort.direction === "asc" ? comparison : -comparison) || left.index - right.index;
    })
    .map(({ position }) => position);
}

function accountNumber(account: Dict, fallbackIndex: number, accountOrder?: Map<string, number>): number {
  const reference = text(account.account_ref, "");
  return accountOrder?.get(reference) ?? fallbackIndex + 1;
}

function AccountIdentity({
  account,
  index,
  accountOrder,
  compact = false,
}: {
  account: Dict;
  index: number;
  accountOrder?: Map<string, number>;
  compact?: boolean;
}) {
  const accountLabel = useAccountLabel();
  return <div className={`portfolio-account-identity${compact ? " compact" : ""}`}>
    {compact
      ? <><strong>Account #{accountNumber(account, index, accountOrder)}</strong><span>{accountLabel(account)}</span></>
      : <strong className="portfolio-account-title" role="heading" aria-level={3}>{accountLabel(account)}</strong>}
  </div>;
}

function accountQualityCodes(account: Dict): string[] {
  return [...new Set(stringList(account.warning_codes))].filter((code) => !(code in ACCOUNT_PROVENANCE_NOTES));
}

function AccountDataQuality({ account }: { account: Dict }) {
  const codes = [...new Set(stringList(account.warning_codes))];
  const issues = codes.filter((code) => !(code in ACCOUNT_PROVENANCE_NOTES));
  const notes = codes.filter((code) => code in ACCOUNT_PROVENANCE_NOTES);
  return <>
    {issues.length > 0 && <div className="portfolio-warning-line"><span>Coverage Issue</span><ul>{issues.map((code) => <li key={code}><strong>{code.replaceAll("_", " ").toLowerCase()}</strong><small>{ACCOUNT_QUALITY_ISSUES[code] ?? "This broker limitation may affect account interpretation."}</small></li>)}</ul></div>}
    {notes.length > 0 && <Disclosure className="portfolio-data-notes" variant="compact" title={<>Data Provenance · {notes.length} note{notes.length === 1 ? "" : "s"}</>}><ul>{notes.map((code) => <li key={code}><strong>{code.replaceAll("_", " ").toLowerCase()}</strong><span>{ACCOUNT_PROVENANCE_NOTES[code]}</span></li>)}</ul></Disclosure>}
  </>;
}

function PortfolioSection({
  kicker,
  title,
  summary,
  defaultOpen = true,
  children,
}: {
  kicker: string;
  title: string;
  summary: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = `portfolio-section-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return <section className="card portfolio-collapsible-section">
    <header className="card-head portfolio-section-head">
      <Button type="button" className="portfolio-section-trigger" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((current) => !current)}>
        <span>
          <span className="card-kicker">{kicker}</span>
          <span className="portfolio-section-title" role="heading" aria-level={2}>{title}</span>
        </span>
        <span className="portfolio-disclosure-meta">{summary}<ChevronDown aria-hidden="true" className={open ? "open" : ""} size={17} /></span>
      </Button>
    </header>
    <div id={contentId} className="portfolio-section-body" hidden={!open}>{children}</div>
  </section>;
}

function AccountPanel({
  account,
  index,
  panelId,
  positionCount,
  defaultOpen,
  children,
}: {
  account: Dict;
  index: number;
  panelId: string;
  positionCount: number;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = `${panelId}-content`;
  const qualityCodes = accountQualityCodes(account);
  return <article className={`portfolio-account-card${open ? " open" : " collapsed"}`}>
    <Button type="button" className="portfolio-account-header" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((current) => !current)}>
      <AccountIdentity account={account} index={index} />
      <span className="portfolio-account-header-actions">
        <span className="portfolio-account-count">{positionCount} position{positionCount === 1 ? "" : "s"}</span>
        <Badge value={qualityCodes.length > 0 ? "LIMITED" : "AVAILABLE"} />
        <ChevronDown aria-hidden="true" className={open ? "open" : ""} size={18} />
      </span>
    </Button>
    <div id={contentId} className="portfolio-account-body" hidden={!open}>{children}</div>
  </article>;
}

function Field(props: { label: string; children: ReactNode; className?: string; required?: boolean }) {
  return <FormField {...props} className={`portfolio-field ${props.className ?? ""}`} />;
}

function WarningList({ value }: { value: unknown }) {
  const codes = warningCodes(value);
  if (codes.length === 0) return null;
  return <div className="portfolio-warning-line"><span>Data Note</span><ul>{[...new Set(codes)].map((code) => { const copy = DATA_NOTE_COPY[code]; return <li key={code}><strong>{copy?.title ?? titleCase(code.replaceAll("_", " ").toLowerCase())}</strong>{copy?.detail && <small>{copy.detail}</small>}</li>; })}</ul></div>;
}

function PositionCard({ position }: { position: Dict }) {
  const pnl = Number(position.unrealized_pnl ?? 0);
  const displayedPrice = snapshotPrice(position);
  const valuationOnly = snapshotPriceBasis(position) === "BROKER_VALUATION_ONLY";
  return (
    <article className="portfolio-position-card">
      <header><strong>{shortId(position.instrument_id)}</strong><Badge value={text(position.currency, "UNKNOWN")} /></header>
      <small className="mono">{text(position.instrument_id)}</small>
      <dl className="portfolio-position-metrics">
        <div><dt>Snapshot Price</dt><dd>{displayedPrice == null ? "—" : formatDecimal(displayedPrice, 4)}</dd></div>
        <div><dt>Quantity</dt><dd>{formatDecimal(position.quantity, 4)}</dd></div>
        <div><dt>Cost</dt><dd>{formatDecimal(position.average_cost, 4)}</dd></div>
        <div><dt>Market Value (Not NAV)</dt><dd>{formatDecimal(position.market_value)}</dd></div>
        <div><dt>Unrealized P/L</dt><dd className={pnl > 0 ? "text-green" : pnl < 0 ? "text-red" : ""}>{formatDecimal(position.unrealized_pnl)}</dd></div>
        <div><dt>Side</dt><dd>{text(position.side).toUpperCase()}</dd></div>
      </dl>
      <small className="table-sub">{valuationOnly ? "Broker valuation only · not a tradable quote" : `Price Time: ${formatDate(position.market_price_at)}`}</small>
    </article>
  );
}

function HoldingsTab({
  accounts,
  exposure,
  positionSorts,
  onSort,
}: {
  accounts: Dict[];
  exposure: Dict | null;
  positionSorts: Record<string, PositionSort>;
  onSort: (tableId: string, column: PositionSortKey) => void;
}) {
  const [exposureExpanded, setExposureExpanded] = useState(false);
  const exposureData = data<Dict>(exposure);
  const exposures = sortedExposureItems(listOf<Dict>(exposureData, "exposures"));
  const visibleExposures = exposureExpanded ? exposures : exposures.slice(0, 8);
  const total = exposureData?.total_value;
  const missing = stringList(exposureData?.missing_instrument_ids);
  const exposurePositions = exposurePositionSummaries(accounts);
  return (
    <div className="portfolio-tab-stack">
      <Card kicker="HOLDINGS · DURABLE SNAPSHOTS" title="Accounts & Holdings">
        <p className="card-note">Shows only the latest durable account snapshots. Market value is in native currency, not account NAV; viewing this page never connects to a broker.</p>
        {accounts.length === 0 ? <Empty>No durable account snapshots. Explicitly sync accounts from Activity.</Empty> : <div className="portfolio-account-grid">{accounts.map((account, index) => {
          const positions = listOf<Dict>(account, "positions");
          const openOrders = listOf<Dict>(account, "open_orders");
          const tableId = text(account.snapshot_id, `account-${index}`);
          const sort = positionSorts[tableId] ?? DEFAULT_POSITION_SORT;
          const visible = sortedPositions(positions, sort);
          return <AccountPanel account={account} index={index} panelId={`portfolio-account-${index + 1}`} positionCount={positions.length} defaultOpen={index === 0} key={tableId}>
            <DescriptionList columns={6} items={[
              { label: "Data Time", value: formatDate(account.account_as_of), detail: String(account.account_as_of) !== String(account.fetched_at) ? `Fetched ${formatDate(account.fetched_at)}` : undefined },
              { label: "Cash", value: `${formatDecimal(account.cash)} ${text(account.base_currency)}` },
              { label: "Buying Power", value: `${formatDecimal(account.buying_power)} ${text(account.base_currency)}` },
              { label: "Net Assets / NAV", value: `${formatDecimal(account.net_assets)} ${text(account.base_currency)}` },
              { label: "Margin Used", value: `${formatDecimal(account.margin_used)} ${text(account.base_currency)}` },
              { label: "Open Orders", value: openOrders.length },
            ]} />
            <AccountDataQuality account={account} />
            {positions.length === 0 ? <Empty>This account has no positions.</Empty> : <>
              <div className="table-wrap portfolio-desktop-table"><Table><thead><tr>
                <SortableTableHeader label="Instrument" column="instrument_id" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Snapshot Price" column="snapshot_price" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Side" column="side" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Quantity" column="quantity" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Cost" column="average_cost" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Market Value (Not NAV)" column="market_value" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Unrealized P/L" column="unrealized_pnl" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="Currency" column="currency" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
              </tr></thead><tbody>{visible.map((position) => <tr key={`${tableId}-${text(position.instrument_id)}`}><td><strong>{shortId(position.instrument_id)}</strong><small className="table-sub mono">{text(position.instrument_id)}</small></td><td>{snapshotPrice(position) == null ? <span>—</span> : <><strong>{formatDecimal(snapshotPrice(position), 4)}</strong><small className="table-sub">{snapshotPriceBasis(position) === "BROKER_VALUATION_ONLY" ? "Broker valuation only" : formatDate(position.market_price_at)}</small></>}</td><td>{text(position.side).toUpperCase()}</td><td>{formatDecimal(position.quantity, 4)}</td><td>{formatDecimal(position.average_cost, 4)}</td><td>{formatDecimal(position.market_value)}</td><td className={Number(position.unrealized_pnl ?? 0) > 0 ? "text-green" : Number(position.unrealized_pnl ?? 0) < 0 ? "text-red" : ""}>{formatDecimal(position.unrealized_pnl)}</td><td>{text(position.currency)}</td></tr>)}</tbody></Table></div>
              <div className="portfolio-mobile-cards">{visible.map((position) => <PositionCard key={`${tableId}-${text(position.instrument_id)}`} position={position} />)}</div>
            </>}
          </AccountPanel>;
        })}</div>}
      </Card>
      <Card kicker="EXPOSURE · NATIVE CURRENCY" title="Portfolio Exposure">
        <div className="portfolio-exposure-summary"><div><span>Portfolio Total Value</span><strong>{total == null ? "—" : formatDecimal(total)}</strong><small>Valuation only; not account NAV</small></div><div><span>Instruments Missing Valuation</span><strong>{missing.length}</strong><small>{missing.length > 0 ? missing.map(compactInstrumentId).join(" · ") : "None"}</small></div><div><span>Status</span><strong><Badge value={exposureData?.degraded ? "DEGRADED" : "DURABLE"} /></strong><small>{formatDate(exposureData?.as_of)}</small></div></div>
        {exposures.length === 0 ? <Empty>No exposure data by dimension yet.</Empty> : <><div className="portfolio-exposure-grid">{visibleExposures.map((item, index) => {
          const position = text(item.dimension).toLowerCase() === "instrument"
            ? exposurePositions.get(text(item.key, ""))
            : undefined;
          return <div key={`${text(item.dimension)}-${text(item.key)}-${index}`}><span>{titleCase(item.dimension)}</span><strong>{exposureKey(item)}</strong><small>{formatDecimal(item.value)} · Weight {formatRatioPercent(item.weight)}%</small>{position && <dl className="portfolio-exposure-position"><div><dt>Quantity</dt><dd>{formatDecimal(position.quantity, 4)}</dd></div><div><dt>Cost</dt><dd>{position.averageCost == null ? "—" : `${formatDecimal(position.averageCost, 4)} ${position.currency}`}</dd></div></dl>}</div>;
        })}</div>{exposures.length > 8 ? <ActionGroup className="portfolio-form-actions"><ActionButton onClick={() => setExposureExpanded((value) => !value)}>{exposureExpanded ? "Show Top Exposures" : `Show All ${exposures.length} Exposures`}</ActionButton></ActionGroup> : null}</>}
        <WarningList value={exposure} />
      </Card>
    </div>
  );
}

function ActivityTab({
  transactions,
  tradeCycles,
  coverage,
  accountOrder,
}: {
  transactions: Dict | null;
  tradeCycles: Dict | null;
  coverage: Dict | null;
  accountOrder: Map<string, number>;
}) {
  const transactionData = data<Dict>(transactions);
  const cycleData = data<Dict>(tradeCycles);
  const coverageData = data<Dict>(coverage);
  const transactionRows = listOf<Dict>(transactionData, "transactions");
  const cycles = listOf<Dict>(cycleData, "cycles");
  const cyclePageSize = 6;
  const [cycleOffset, setCycleOffset] = useState(0);
  useEffect(() => {
    if (cycleOffset >= cycles.length && cycleOffset !== 0) setCycleOffset(0);
  }, [cycleOffset, cycles.length]);
  const visibleCycles = cycles.slice(cycleOffset, cycleOffset + cyclePageSize);
  const receipts = listOf<Dict>(coverageData, "receipts").length > 0 ? listOf<Dict>(coverageData, "receipts") : listOf<Dict>(transactionData, "coverage_receipts");
  return <div className="portfolio-tab-stack">
    <PortfolioSection kicker="CYCLES · DETERMINISTIC" title="Trade Cycles" defaultOpen summary={<><Badge value={text(cycleData?.status, "UNKNOWN")} /><span>{cycles.length} cycles</span></>}>
      <p className="card-note">Long-only cycles are rebuilt from durable transactions by account, Instrument, and native currency. Missing fees, prices, opening history, oversells, and result limits remain explicit; no Broker refresh occurs here.</p>
      {cycles.length === 0 ? <Empty>No resolvable Trade Cycles in the durable activity ledger.</Empty> : <><div className="trade-cycle-list">{visibleCycles.map((cycle, index) => <article key={text(cycle.cycle_id)}><header><div><strong>{shortId(cycle.instrument_id)}</strong><small>{formatDate(cycle.opened_at)} → {cycle.closed_at ? formatDate(cycle.closed_at) : "Open"}</small><AccountIdentity account={cycle} index={cycleOffset + index} accountOrder={accountOrder} compact /></div><ActionGroup className="page-actions"><Tag>{text(cycle.classification, "UNCLASSIFIED")}</Tag><Badge value={text(cycle.status, "UNKNOWN")} tone={cycleStatusTone(cycle.status)} /></ActionGroup></header><dl><div><dt>{cyclePnlDisplay(cycle).label}</dt><dd>{cyclePnlDisplay(cycle).value}</dd>{cyclePnlDisplay(cycle).detail ? <small>{cyclePnlDisplay(cycle).detail}</small> : null}</div><div><dt>Current Average Cost</dt><dd>{cycle.current_average_cost == null ? "Unavailable" : `${formatDecimal(cycle.current_average_cost, 4)} ${text(cycle.currency, "")}`}</dd><small>Remaining FIFO lots · excludes trade fees</small></div><div><dt>Ending Quantity</dt><dd>{formatDecimal(cycle.ending_quantity, 4)}</dd></div><div title={CYCLE_ACTIVITY_COUNTS_HELP}><dt>Adds / Reductions</dt><dd>{cycleActivityCounts(cycle)}</dd><small>Trade Records</small></div><div><dt>Maximum Deployed</dt><dd>{formatDecimal(cycle.maximum_deployed_capital)} {text(cycle.currency, "")}</dd></div></dl><Disclosure variant="code" title={<>{listOf<string>(cycle, "activity_ids").length} Activity References · {text(cycle.quality, "UNKNOWN")}</>}><div className="retro-code-list">{listOf<string>(cycle, "activity_ids").map((item) => <code key={item}>{item}</code>)}</div>{listOf<string>(cycle, "warning_codes").length > 0 ? <small className="table-sub">{listOf<string>(cycle, "warning_codes").join(" · ")}</small> : null}</Disclosure></article>)}</div><Paginator step={cyclePageSize} offset={cycleOffset} hasMore={cycleOffset + cyclePageSize < cycles.length} onOffsetChange={setCycleOffset} summary={<small>{cycleOffset + 1}–{Math.min(cycleOffset + cyclePageSize, cycles.length)} of {cycles.length}</small>} /></>}
      <WarningList value={tradeCycles} />
    </PortfolioSection>
    <PortfolioSection kicker="ACTIVITY · DURABLE LEDGER" title="Transaction History" defaultOpen={false} summary={<span>{transactionRows.length} records</span>}>
      <p className="card-note">These records come only from the database. Transaction sync is explicit; loading the page never refreshes the broker or treats missing fees as zero.</p>
      {transactionRows.length === 0 ? <Empty>No durable transaction records. Click “Sync Transactions” above to fetch the latest activity.</Empty> : <>
        <div className="table-wrap portfolio-desktop-table"><Table><thead><tr><th>Time</th><th>Account</th><th>Instrument</th><th>Type</th><th>Side</th><th>Quantity</th><th>Price</th><th>Cash</th><th>Fees</th><th>Currency</th></tr></thead><tbody>{transactionRows.map((row, index) => <tr key={`${text(row.provider_transaction_id, "tx")}-${index}`}><td>{formatDate(row.occurred_at)}</td><td><AccountIdentity account={row} index={index} accountOrder={accountOrder} compact /></td><td>{row.instrument_id ? <><strong>{shortId(row.instrument_id)}</strong><small className="table-sub mono">{text(row.instrument_id)}</small></> : "Cash activity"}</td><td>{text(row.kind).toUpperCase()}</td><td>{text(row.side).toUpperCase()}</td><td>{formatDecimal(row.quantity, 4)}</td><td>{formatDecimal(row.price, 4)}</td><td>{formatDecimal(row.cash_amount)}</td><td>{formatDecimal(row.fees)}</td><td>{text(row.currency)}</td></tr>)}</tbody></Table></div>
        <div className="portfolio-mobile-cards">{transactionRows.map((row, index) => <article className="portfolio-activity-card" key={`mobile-${text(row.provider_transaction_id, "tx")}-${index}`}><header><strong>{row.instrument_id ? shortId(row.instrument_id) : "Cash activity"}</strong><Badge value={text(row.kind)} /></header><AccountIdentity account={row} index={index} accountOrder={accountOrder} compact /><small>{formatDate(row.occurred_at)}</small><dl className="portfolio-position-metrics"><div><dt>Side / Quantity</dt><dd>{text(row.side).toUpperCase()} · {formatDecimal(row.quantity, 4)}</dd></div><div><dt>Price</dt><dd>{formatDecimal(row.price, 4)}</dd></div><div><dt>Cash / Fees</dt><dd>{formatDecimal(row.cash_amount)} / {formatDecimal(row.fees)}</dd></div><div><dt>Currency</dt><dd>{text(row.currency)}</dd></div></dl></article>)}</div>
      </>}
      <WarningList value={transactions} />
    </PortfolioSection>
    <PortfolioSection kicker="COVERAGE · RECEIPTS" title="Activity Coverage" defaultOpen={false} summary={<><Badge value={text(coverageData?.overall_status, "UNKNOWN")} /><span>{receipts.length} receipts</span></>}>
      <div className="coverage-overview"><div><span>Overall</span><strong><Badge value={text(coverageData?.overall_status, "UNKNOWN")} /></strong></div><div><span>Receipts</span><strong>{receipts.length}</strong></div><div><span>Unavailable Providers</span><strong>{stringList(transactionData?.unavailable_providers).length}</strong></div></div>
      {receipts.length === 0 ? <Empty>No coverage receipts yet.</Empty> : <div className="coverage-list">{receipts.map((receipt, index) => <article key={`${text(receipt.receipt_id, "receipt")}-${index}`}><header><AccountIdentity account={receipt} index={index} accountOrder={accountOrder} compact /><Badge value={text(receipt.status, "UNKNOWN")} /></header><div className="coverage-grid"><span>Window<strong>{formatDate(receipt.effective_start)} → {formatDate(receipt.effective_end)}</strong></span><span>Events / Snapshots<strong>{text(receipt.event_count, "0")} / {text(receipt.snapshot_count, "0")}</strong></span><span>Inserted / Duplicates<strong>{text(receipt.inserted_count, "0")} / {text(receipt.duplicate_count, "0")}</strong></span><span>Missing Categories<strong>{stringList(receipt.unavailable_kinds).join(" · ") || "None"}</strong></span></div><small className="table-sub">gap: {stringList(receipt.gap_codes).join(" · ") || "None"} · fetched {formatDate(receipt.fetched_at)}</small></article>)}</div>}
    </PortfolioSection>
  </div>;
}

function PerformanceTab({ accountOrder, seriesEnvelope, dailyEquityEnvelope }: { accountOrder: Map<string, number>; seriesEnvelope: Dict | null; dailyEquityEnvelope: Dict | null }) {
  const [start, setStart] = useState(yearStart);
  const [end, setEnd] = useState(() => dateInput(new Date()));
  const [method, setMethod] = useState<"FIFO" | "BROKER_REPORTED">("FIFO");
  const [result, setResult] = useState<Dict | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function calculate() {
    setLoading(true); setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "portfolio_get", arguments: { request: { operation: "performance_summary", start: `${start}T00:00:00Z`, end: `${end}T23:59:59.999999Z`, cost_basis_method: method } }, preserve_full_result: true });
      const resultEnvelope = envelope(invocationResult(response));
      if (resultEnvelope.ok === false) throw new Error(errorMessage(resultEnvelope, "Performance attribution failed"));
      setResult(resultEnvelope);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Performance attribution failed"); }
    finally { setLoading(false); }
  }
  const performance = data<Dict>(result);
  const accounts = listOf<Dict>(performance, "accounts");
  const seriesData = data<Dict>(seriesEnvelope);
  const series = listOf<Dict>(seriesData, "series");
  const dailyEquity = data<Dict>(dailyEquityEnvelope);
  return <div className="portfolio-tab-stack">
    <Card kicker="RETURNS · NATIVE CURRENCY" title="Return Series" action={<span>{series.length} accounts</span>}>
      <p className="card-note">The year-to-date figures require valuations at both ends. When only a shorter interval has verified account equity and transfer coverage, its dates and returns appear separately.</p>
      <p className="card-note">Journal Activation: {dailyEquity?.journal_activation_at ? formatDate(dailyEquity.journal_activation_at) : "Unavailable"} · {listOf<Dict>(dailyEquity, "items").length} durable Daily Equity points.</p>
      {series.length === 0 ? <Empty>No complete account-equity series is available for this period.</Empty> : <div className="performance-results">{series.map((item, index) => <article className="performance-account" key={`${text(item.account_ref)}-${text(item.currency)}-${index}`}><header><div><AccountIdentity account={item} index={index} accountOrder={accountOrder} compact /><span>{text(item.currency)} · {formatDate(item.period_start)} → {formatDate(item.period_end)}</span></div><Badge value={text(item.status, "UNKNOWN")} /></header><div className="account-summary"><article><span>Time-Weighted Return</span><strong>{item.twr == null ? "—" : `${formatRatioPercent(item.twr)}%`}</strong><small>{text(item.twr_status, "UNAVAILABLE")}</small></article><article><span>Money-Weighted Return</span><strong>{item.xirr == null ? "—" : `${formatRatioPercent(item.xirr)}%`}</strong><small>{text(item.xirr_status, "UNAVAILABLE")} · XIRR</small></article><article><span>Maximum Drawdown</span><strong>{item.maximum_drawdown == null ? "—" : `${formatRatioPercent(item.maximum_drawdown)}%`}</strong><small>{text(item.drawdown_status, "UNAVAILABLE")}</small></article><article><span>Income Return</span><strong>{item.income_return == null ? "—" : `${formatRatioPercent(item.income_return)}%`}</strong><small>{text(item.income_return_status, "UNAVAILABLE")}</small></article><article><span>Fee Drag</span><strong>{item.fee_drag == null ? "—" : `${formatRatioPercent(item.fee_drag)}%`}</strong><small>{text(item.fee_drag_status, "UNAVAILABLE")}</small></article><article><span>Equity Points</span><strong>{listOf<Dict>(item, "points").length}</strong><small>{listOf<string>(item, "input_activity_ids").length} account activities</small></article></div><CoveredAccountReturns series={item} percent={formatRatioPercent} />{listOf<Dict>(item, "cycle_performance").length > 0 ? <Disclosure variant="compact" title={<>{listOf<Dict>(item, "cycle_performance").length} Closed Cycle Returns</>}><div className="table-wrap"><Table><thead><tr><th>Cycle</th><th>P/L</th><th>Return on Maximum Deployed</th><th>R-Multiple</th><th>Status</th></tr></thead><tbody>{listOf<Dict>(item, "cycle_performance").map((cycle) => <tr key={text(cycle.cycle_id)}><td>{shortId(cycle.instrument_id)}</td><td>{cyclePnlDisplay(cycle).label} {cyclePnlDisplay(cycle).value}{cyclePnlDisplay(cycle).detail ? <small className="table-sub"> · {cyclePnlDisplay(cycle).detail}</small> : null}</td><td>{cycle.cycle_return == null ? "—" : `${formatRatioPercent(cycle.cycle_return)}%`}</td><td>{text(cycle.r_multiple)}</td><td><Badge value={text(cycle.status, "UNAVAILABLE")} /></td></tr>)}</tbody></Table></div></Disclosure> : null}{stringList(item.warning_codes).length > 0 ? <small className="table-sub">Data Notes: {stringList(item.warning_codes).join(" · ")}</small> : null}</article>)}</div>}
      <WarningList value={seriesEnvelope} />
      <WarningList value={dailyEquityEnvelope} />
    </Card>
    <CombinedTransferFreeReturns percent={formatRatioPercent} />
    <Card kicker="PERFORMANCE · DURABLE ATTRIBUTION" title="Performance Ledger" action={result ? <Badge value={text(performance?.status, "LOADED")} /> : undefined}>
    <p className="card-note">Rebuilds FIFO in native currency or uses broker-reported figures; no implicit FX conversion, and cumulative P/L is not presented as period returns.</p>
    <div className="performance-controls"><Field label="Start Date (UTC)" required><Input required type="date" value={start} onChange={(event) => setStart(event.target.value)} /></Field><Field label="End Date (UTC)" required><Input required type="date" value={end} onChange={(event) => setEnd(event.target.value)} /></Field><Field label="Cost Basis" required><Select required value={method} onChange={(event) => setMethod(event.target.value as "FIFO" | "BROKER_REPORTED")}><option value="FIFO">FIFO Event Reconstruction</option><option value="BROKER_REPORTED">Broker-reported</option></Select></Field><ActionButton onClick={() => { void calculate(); }} busy={loading}>Calculate Attribution</ActionButton></div>
    <ErrorNote role="alert">{error}</ErrorNote>
    <WarningList value={result} />
    {performance && accounts.length === 0 ? <Empty>No durable account facts can be attributed in the selected period.</Empty> : <div className="performance-results">{accounts.map((account, index) => { const instruments = listOf<Dict>(account, "instruments"); return <article className="performance-account" key={`${text(account.account_ref)}-${index}`}><header><div><AccountIdentity account={account} index={index} accountOrder={accountOrder} compact /><span>{text(account.currency)} · {text(account.cost_basis_method)}</span></div><Badge value={text(account.status, "UNKNOWN")} /></header><div className="account-summary"><article><span>Realized P/L (After Fees)</span><strong>{formatDecimal(account.realized_pnl_after_fees)}</strong><small>Before Fees {formatDecimal(account.realized_pnl_before_fees)}</small></article><article><span>Unrealized P/L</span><strong>{formatDecimal(account.unrealized_pnl_before_fees)}</strong><small>Valuation Snapshot {formatDate(account.snapshot_as_of)}</small></article><article><span>Dividends / Interest</span><strong>{formatDecimal(account.dividends)} / {formatDecimal(account.interest)}</strong><small>Known Fees {formatDecimal(account.known_fees)}</small></article><article><span>Net External Cash Flow</span><strong>{formatDecimal(account.net_external_cash_flow)}</strong><small>{instruments.length} instrument facts</small></article></div><Disclosure variant="compact" title="Drill into Instruments & Events"><div className="table-wrap"><Table><thead><tr><th>Instrument</th><th>Net Trading P/L</th><th>Dividend Income</th><th>Total P/L</th><th>Realized After Fees</th><th>Unrealized</th><th>Ending Quantity</th><th>Basis Source</th><th>Warning</th></tr></thead><tbody>{instruments.map((instrument, instrumentIndex) => <tr key={`${text(instrument.instrument_id)}-${instrumentIndex}`}><td><strong>{shortId(instrument.instrument_id)}</strong><small className="table-sub mono">{text(instrument.instrument_id)}</small></td><td>{formatDecimal(instrument.net_trading_pnl)}</td><td>{formatDecimal(instrument.dividend_income)}</td><td><strong>{formatDecimal(instrument.total_pnl)}</strong></td><td>{formatDecimal(instrument.realized_pnl_after_fees)}</td><td>{formatDecimal(instrument.unrealized_pnl_before_fees)}</td><td>{formatDecimal(instrument.ending_quantity, 4)}</td><td>{stringList(instrument.basis_checkpoint_ids).join(" · ") || "—"}</td><td>{stringList(instrument.warning_codes).join(" · ") || "—"}</td></tr>)}</tbody></Table></div></Disclosure></article>; })}</div>}
    </Card>
  </div>;
}

const POLICY_FIELDS: Array<{ key: string; label: string; step?: string }> = [
  { key: "single_position_max_percent", label: "Single-Position Cap %" },
  { key: "gross_exposure_max_percent", label: "Gross Exposure Cap %" },
  { key: "minimum_cash_percent", label: "Minimum Cash %" },
  { key: "margin_usage_max_percent", label: "Margin Usage Cap %" },
  { key: "max_account_age_seconds", label: "Max Account Age (Seconds)" },
  { key: "max_price_age_seconds", label: "Max Price Age (Seconds)" },
  { key: "risk_budget_max_percent", label: "Risk Budget Cap %" },
  { key: "theme_exposure_max_percent", label: "Theme Exposure Cap %" },
  { key: "drawdown_max_percent", label: "Max Drawdown %" },
  { key: "liquidity_participation_max_percent", label: "Liquidity Participation Cap %" },
  { key: "correlation_max_absolute", label: "Max Absolute Correlation", step: "0.01" },
  { key: "event_blackout_days", label: "Event Blackout Days" },
];

function PolicyForm({ policy, onSaved }: { policy: Dict; onSaved: () => void }) {
  const initial = Object.fromEntries(POLICY_FIELDS.map(({ key }) => [key, text(policy[key], "0")])) as Record<string, string>;
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true); setError(null);
    try {
      const request: Dict = { ...Object.fromEntries(POLICY_FIELDS.map(({ key }) => [key, Number(values[key])])), expected_version: Number(policy.version), confirmed_by: "user", idempotency_key: idempotencyKey("risk-policy") };
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "risk_policy_update", arguments: request, confirmation: "risk_policy_update" });
      if (envelope(invocationResult(response)).ok === false) throw new Error(errorMessage(response, "Risk Policy update failed"));
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Risk Policy update failed"); }
    finally { setBusy(false); }
  }
  return <Disclosure className="portfolio-policy-editor" variant="panel" title={<>Create Policy Version (expected_version={text(policy.version)})</>}><div className="portfolio-policy-form">{POLICY_FIELDS.map(({ key, label, step }) => <Field label={label} key={key} required><Input required type="number" step={step ?? "0.01"} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} /></Field>)}</div><ErrorNote>{error}</ErrorNote><FormActions className="portfolio-form-actions"><ActionButton onClick={() => { void save(); }} busy={busy} primary>Confirm Append</ActionButton><small className="muted">User confirmation, idempotency key, and expected_version are recorded in the audit trail.</small></FormActions></Disclosure>;
}

function RiskChecks({ result }: { result: Dict | null }) {
  const payload = data<Dict>(result);
  const checks = listOf<Dict>(payload, "checks");
  if (!result) return <Empty>Risk check has not run yet.</Empty>;
  return <div className="risk-result"><header><strong>Risk Check · {text(payload?.overall_status, "UNKNOWN")}</strong><Badge value={payload?.execution_effect === true ? "EXECUTION_EFFECT" : "READ_ONLY"} /></header><div className="table-wrap"><Table><thead><tr><th>Rule</th><th>Status</th><th>Actual</th><th>Limit</th><th>Scope</th><th>Explanation</th></tr></thead><tbody>{checks.map((check, index) => <tr key={`${text(check.rule_code)}-${index}`}><td>{text(check.rule_code)}</td><td><Badge value={text(check.status)} /></td><td>{formatDecimal(check.actual)}</td><td>{formatDecimal(check.limit)}</td><td>{text(check.scope)}</td><td>{text(check.message)}</td></tr>)}</tbody></Table></div>{payload?.hypothetical ? <div className="portfolio-hypothetical"><span>Hypothetical Addition</span><strong>{shortId(asDict(payload.hypothetical).instrument_id)} · {formatDecimal(asDict(payload.hypothetical).quantity, 4)} · {formatDecimal(asDict(payload.hypothetical).assumed_price)} {text(asDict(payload.hypothetical).currency)}</strong></div> : null}{payload?.position_sizing ? <Disclosure variant="code" title="Position Sizing / Constraints"><pre className="portfolio-json">{displayJson(payload.position_sizing)}</pre></Disclosure> : null}<WarningList value={result} /></div>;
}

function RiskTab({ policyEnvelope, riskEnvelope, accounts, onRefresh }: { policyEnvelope: Dict | null; riskEnvelope: Dict | null; accounts: Dict[]; onRefresh: () => void }) {
  const policy = data<Dict>(policyEnvelope);
  const [localRiskEnvelope, setLocalRiskEnvelope] = useState<Dict | null>(riskEnvelope);
  const [whatIfMode, setWhatIfMode] = useState<"manual" | "trade_plan">("manual");
  const [instrument, setInstrument] = useState("");
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [tradePlan, setTradePlan] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setLocalRiskEnvelope(riskEnvelope), [riskEnvelope]);
  async function check() {
    setBusy(true); setError(null);
    try {
      const request: Dict = { operation: "check" };
      if (whatIfMode === "manual") Object.assign(request, { hypothetical_instrument_id: instrument.trim(), hypothetical_quantity: Number(quantity), hypothetical_assumed_price: Number(price), hypothetical_currency: currency.trim() });
      else request.trade_plan_id = tradePlan.trim();
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "portfolio_risk_get", arguments: { request }, preserve_full_result: true });
      const result = invocationResult(response);
      if (envelope(result).ok === false) throw new Error(errorMessage(result, "Risk check failed"));
      setLocalRiskEnvelope(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Risk check failed"); }
    finally { setBusy(false); }
  }
  // The parent owns the aggregate refresh. Risk check is intentionally local to this tab;
  // a custom event lets the page retain the durable aggregate while replacing this result.
  return <div className="portfolio-tab-stack">
    <Card kicker="RISK POLICY · APPEND ONLY" title="Current Risk Policy" action={policy ? <Badge value={policy.is_system_default ? "SYSTEM_DEFAULT" : `VERSION ${text(policy.version)}`} /> : undefined}>
      {!policy ? <Empty>Risk Policy unavailable.</Empty> : <><div className="policy-grid">{POLICY_FIELDS.map(({ key, label }) => <div key={key}><span>{label}</span><strong>{text(policy[key])}</strong></div>)}</div><p className="card-note">Confirmed by: {text(policy.confirmed_by)} · Created {formatDate(policy.created_at)} · schema {text(policy.schema_version)}</p><PolicyForm key={`policy-v${text(policy.version, "0")}`} policy={policy} onSaved={onRefresh} /></>}
    </Card>
    <Card kicker="RISK CHECK · READ ONLY" title="Current Risk Check">
      <p className="card-note">Read-only durable risk_check by default. Hypothetical Additions are calculation-only; they do not change accounts, Policy, Trade Plan, or create orders.</p>
      <RiskChecks result={localRiskEnvelope} />
      <HeldPairRisk accounts={accounts} />
      <HeldPortfolioRisk accounts={accounts} />
      <HeldPositionLiquidity accounts={accounts} />
      <ThemeExposure accounts={accounts} />
      <Disclosure className="portfolio-what-if" variant="panel" title="Run What-If"><div className="portfolio-segmented" role="group" aria-label="What-If Source"><Button variant={whatIfMode === "manual" ? "primary" : "secondary"} aria-pressed={whatIfMode === "manual"} type="button" className={whatIfMode === "manual" ? "selected" : ""} onClick={() => setWhatIfMode("manual")}>Manual Hypothetical</Button><Button variant={whatIfMode === "trade_plan" ? "primary" : "secondary"} aria-pressed={whatIfMode === "trade_plan"} type="button" className={whatIfMode === "trade_plan" ? "selected" : ""} onClick={() => setWhatIfMode("trade_plan")}>Trade Plan</Button></div>{whatIfMode === "manual" ? <div className="portfolio-form-grid"><Field label="Instrument ID" required><Input required value={instrument} onChange={(event) => setInstrument(event.target.value)} placeholder="equity:US:NVDA" /></Field><Field label="Quantity" required><Input required type="number" min="0" step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></Field><Field label="Assumed Price" required><Input required type="number" min="0" step="any" value={price} onChange={(event) => setPrice(event.target.value)} /></Field><Field label="Native Currency" required><Input required value={currency} onChange={(event) => setCurrency(event.target.value)} /></Field></div> : <Field label="Trade Plan ID" required><Input required value={tradePlan} onChange={(event) => setTradePlan(event.target.value)} placeholder="trade_plan_<uuid7>" /></Field>}<FormActions className="portfolio-form-actions"><ActionButton onClick={() => { void check(); }} busy={busy} primary>Run Read-Only Check</ActionButton></FormActions><ErrorNote>{error}</ErrorNote></Disclosure>
    </Card>
  </div>;
}

export default function PortfolioPage() {
  const [selectedTab, setTab] = useState<Tab | null>(null);
  const tab = selectedTab ?? "holdings";
  const tabReadsItsOwnAccounts = tab === "budget" || tab === "opportunities" || tab === "sleeves";
  const route = `/api/portfolio?scope=${tab === "performance" ? "returns" : tab}`;
  const result = useApi<Dict>(route, { enabled: selectedTab !== null && !tabReadsItsOwnAccounts });
  const [syncing, setSyncing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [positionSorts, setPositionSorts] = useState<Record<string, PositionSort>>({});
  useAgentPageContext({ surface: "portfolio", active_tab: tab });
  const aggregate = result.data ?? {};
  const accountsEnvelope = asDict(aggregate.accounts);
  const exposureEnvelope = asDict(aggregate.exposure);
  const transactionsEnvelope = asDict(aggregate.transactions);
  const tradeCyclesEnvelope = asDict(aggregate.trade_cycles);
  const performanceSeriesEnvelope = asDict(aggregate.performance_series);
  const dailyEquityEnvelope = asDict(aggregate.daily_equity);
  const coverageEnvelope = asDict(aggregate.coverage);
  const riskPolicyEnvelope = asDict(aggregate.risk_policy);
  const riskCheckEnvelope = asDict(aggregate.risk_check);
  const accountsData = data<Dict>(accountsEnvelope);
  const accounts = listOf<Dict>(accountsData, "accounts");
  const accountOrder = new Map(accounts.map((account, index) => [text(account.account_ref, ""), index + 1]));

  useEffect(() => {
    const update = () => {
      const value = window.location.hash.replace(/^#/, "") as Tab;
      setTab(TABS.some(item => item.id === value) ? value : "holdings");
    };
    update(); window.addEventListener("hashchange", update); return () => window.removeEventListener("hashchange", update);
  }, []);
  function selectTab(next: Tab) {
    setTab(next); window.history.replaceState(null, "", `#${next}`);
  }
  function changePositionSort(tableId: string, column: PositionSortKey) {
    setPositionSorts((current) => { const previous = current[tableId] ?? DEFAULT_POSITION_SORT; return { ...current, [tableId]: { key: column, direction: previous.key === column && previous.direction === "asc" ? "desc" : "asc" } }; });
  }
  async function refreshAggregate() { result.refresh(); }
  async function sync(operation: "accounts" | "transactions") {
    const labels = { accounts: "accounts", transactions: "transactions" };
    setSyncing(operation); setMessage(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "external_state_sync", arguments: { request: { operation } }, confirmation: "external_state_sync" });
      const resultEnvelope = envelope(invocationResult(response)); if (resultEnvelope.ok === false) throw new Error(errorMessage(resultEnvelope, "Sync failed"));
      setMessage({ text: `${labels[operation]} synced successfully; refreshing durable state.` }); result.refresh();
    } catch (cause) { setMessage({ text: cause instanceof Error ? cause.message : "Sync failed", error: true }); }
    finally { setSyncing(null); }
  }
  return <ConsoleShell active="portfolio" pageActions={<PageActionMenu ariaLabel="Portfolio Page Actions" items={[
    { id: "sync-accounts", label: syncing === "accounts" ? "Syncing Accounts…" : "Sync Accounts", description: "Explicitly refresh broker account snapshots", icon: <DatabaseZap aria-hidden="true" />, disabled: syncing !== null, onSelect: () => { void sync("accounts"); } },
    { id: "sync-transactions", label: syncing === "transactions" ? "Syncing Transactions…" : "Sync Transactions", description: "Explicitly refresh durable account activity", icon: <ReceiptText aria-hidden="true" />, disabled: syncing !== null, onSelect: () => { void sync("transactions"); } },
    { id: "refresh", label: result.loading ? "Refreshing…" : "Refresh", description: tabReadsItsOwnAccounts ? "Use this tab’s account snapshot controls" : "Reload durable Portfolio data", icon: <RefreshCw aria-hidden="true" className={result.loading ? "spin" : undefined} />, disabled: result.loading || tabReadsItsOwnAccounts, onSelect: refreshAggregate },
  ]} />}>
    {message && <div className={message.error ? "inline-error" : "inline-success"} role="status">{message.text}</div>}
    <HorizontalTabs items={TABS} value={tab} onChange={selectTab} ariaLabel="Portfolio sections" idPrefix="portfolio-tab" panelIdPrefix="portfolio-panel" />
    <div className="portfolio-tab-content" id={`portfolio-panel-${tab}`} role="tabpanel" tabIndex={0} aria-labelledby={`portfolio-tab-${tab}`}>
      <div hidden={tab !== "sleeves"}><PositionSleeves active={tab === "sleeves"} /></div>
      <div hidden={tab !== "budget"}><PortfolioBudget /></div>
      <div hidden={tab !== "opportunities"}><PortfolioOpportunities /></div>
      {!tabReadsItsOwnAccounts && <DataBoundary loading={selectedTab === null || result.loading || (!result.error && result.dataRoute !== route)} error={result.error}>
        {tab === "holdings" && <HoldingsTab accounts={accounts} exposure={exposureEnvelope} positionSorts={positionSorts} onSort={changePositionSort} />}
        {tab === "activity" && <ActivityTab transactions={transactionsEnvelope} tradeCycles={tradeCyclesEnvelope} coverage={coverageEnvelope} accountOrder={accountOrder} />}
        {tab === "performance" && <PerformanceTab accountOrder={accountOrder} seriesEnvelope={performanceSeriesEnvelope} dailyEquityEnvelope={dailyEquityEnvelope} />}
        {tab === "risk" && <RiskTab policyEnvelope={riskPolicyEnvelope} riskEnvelope={riskCheckEnvelope} accounts={accounts} onRefresh={result.refresh} />}
      </DataBoundary>}
    </div>
  </ConsoleShell>;
}
