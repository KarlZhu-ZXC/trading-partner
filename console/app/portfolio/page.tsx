"use client";

import { displayCode, cycleStatusLabel } from "../lib/display-code";
import { sumDecimals } from "../lib/decimal-sums";
import { Tag } from "../components/ui/controls";

import { useAccountLabel } from "../components/account-aliases";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, DatabaseZap, ReceiptText, RefreshCw } from "lucide-react";
import { ConsoleShell } from "../components/console-shell";
import { CombinedTransferFreeReturns } from "./combined-transfer-free-returns";
import { HoldingAllocation } from "./holding-allocation";
import { showInstrument } from "../lib/saved-workspace";
import { PortfolioDiagnostics } from "./portfolio-diagnostics";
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
import { decimalText, formatRatioPercent } from "../lib/financial-format";
import { compareDecimals } from "../lib/note-position-preview";
import { holdingWeight, exposurePositionSummaries, snapshotPrice, snapshotPriceBasis } from "../lib/portfolio-holdings";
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
  { id: "holdings", label: "持仓" },
  { id: "activity", label: "流水" },
  { id: "performance", label: "收益" },
  { id: "risk", label: "风险" },
  { id: "sleeves", label: "仓位职责" },
  { id: "budget", label: "预算" },
  { id: "opportunities", label: "机会" },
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
  MOOMOO_CASH_MATCHES_NATIVE_FIELD: "已将保存的现金金额与特定货币的现金字段进行核对。",
  ACCOUNT_AS_OF_FETCH_TIME: "券商未提供权威的账户时间戳，数据时间使用获取时间。",
  PRICE_TIME_IS_FETCH_TIME: "券商提供的价位没有独立时间戳，显示的价位时间使用获取时间。",
  PRICE_TIME_UNAVAILABLE: "暂无券商原生价格时间戳，快照价格采用券商估值，而非可交易报价。",
  BROKER_VALUATION_PRICE_DERIVED: "快照价格由绝对市场价值除以数量得出，仅用于估值，不是可交易报价。",
  ASSET_TYPE_ASSUMED_EQUITY: "券商数据流无法可靠地区分股票和 ETF，标的暂时归类为权益类。",
};
const ACCOUNT_QUALITY_ISSUES: Record<string, string> = {
  MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED: "无法验证报告货币。汇总余额不可用。",
  MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE: "报告现金与本币持仓现金存在差异。此快照保留报告的余额。",
  MOOMOO_MARGIN_USAGE_UNAVAILABLE: "此快照中融资使用不可用。",
  SCHWAB_CASH_BALANCE_UNAVAILABLE: "券商未返回可用的现金余额。",
  SCHWAB_OPEN_ORDERS_UNAVAILABLE: "无法验证未平仓订单，空列表不应被解读为无订单。",
};
const DATA_NOTE_COPY: Record<string, { title: string; detail: string }> = {
  GROSS_POSITION_VALUE: {
    title: "持仓总市值",
    detail: "总敞口按各持仓市值的绝对值相加。账户净资产和多空净敞口另计。",
  },
  MISSING_MARKET_VALUE: {
    title: "缺少市值",
    detail: "至少一个头寸无券商估值，已从总敞口剔除。",
  },
  FX_CONVERSION_UNAVAILABLE: {
    title: "无法换汇折算",
    detail: "不同货币的数值被分开保存，因为没有可用的已验证汇率转换。",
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
      label: "净盈亏",
      value: `${formatDecimal(cycle.net_realized_pnl)} ${currency}`.trim(),
      detail: null,
    };
  }
  if (cycle.gross_realized_pnl != null) {
    return {
      label: "毛盈亏",
      value: `${formatDecimal(cycle.gross_realized_pnl)} ${currency}`.trim(),
      detail: "费用未知",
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

function sortedExposureItems(items: Dict[]): Dict[] {
  const dimensionOrder = new Map([["currency", 0], ["market", 1], ["instrument", 2]]);
  return [...items].sort((left, right) => {
    const leftDimension = text(left.dimension, "").toLowerCase();
    const rightDimension = text(right.dimension, "").toLowerCase();
    const dimensionDifference = (dimensionOrder.get(leftDimension) ?? 99)
      - (dimensionOrder.get(rightDimension) ?? 99);
    if (dimensionDifference !== 0) return dimensionDifference;
    const leftWeight = decimalText(left.weight);
    const rightWeight = decimalText(right.weight);
    if (leftWeight === null && rightWeight !== null) return 1;
    if (rightWeight === null && leftWeight !== null) return -1;
    if (leftWeight !== null && rightWeight !== null) {
      const order = compareDecimals(rightWeight, leftWeight);
      if (order) return order;
    }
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
        ? compareDecimals(String(leftValue), String(rightValue)) ?? 0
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
      ? <><strong>账户 #{accountNumber(account, index, accountOrder)}</strong><span>{accountLabel(account)}</span></>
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
    {issues.length > 0 && <div className="portfolio-warning-line"><span>覆盖缺口</span><ul>{issues.map((code) => <li key={code}><strong>{code.replaceAll("_", " ").toLowerCase()}</strong><small>{ACCOUNT_QUALITY_ISSUES[code] ?? "此券商限制可能影响账户解读。"}</small></li>)}</ul></div>}
    {notes.length > 0 && <Disclosure className="portfolio-data-notes" variant="compact" title={<>数据来源 · {notes.length} 条说明</>}><ul>{notes.map((code) => <li key={code}><strong>{code.replaceAll("_", " ").toLowerCase()}</strong><span>{ACCOUNT_PROVENANCE_NOTES[code]}</span></li>)}</ul></Disclosure>}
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
    <Button type="button" wrap className="portfolio-account-header" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((current) => !current)}>
      <AccountIdentity account={account} index={index} />
      <span className="portfolio-account-header-actions">
        <span className="portfolio-account-count">{positionCount} 项持仓</span>
        <Badge tone={qualityCodes.length > 0 ? "warn" : "good"} value={qualityCodes.length > 0 ? "资料有限" : "可用"} />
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
  return <div className="portfolio-warning-line"><span>数据说明</span><ul>{[...new Set(codes)].map((code) => { const copy = DATA_NOTE_COPY[code]; return <li key={code}><strong>{copy?.title ?? titleCase(code.replaceAll("_", " ").toLowerCase())}</strong>{copy?.detail && <small>{copy.detail}</small>}</li>; })}</ul></div>;
}

function weightLabel(account: Dict, position: Dict) {
  const value = holdingWeight(account, position);
  return value === null ? "未知" : formatDecimal(value) + "%";
}

function sideLabel(position: Dict) {
  return position.side === "long" ? "多头" : position.side === "short" ? "空头" : "未知";
}

function PositionCard({ position, account }: { position: Dict; account: Dict }) {
  const price = snapshotPrice(position);
  const id = text(position.instrument_id);
  return <Disclosure className="holding-summary" title={
    <span className="holding-pair"><strong>{shortId(id)} · {text(position.currency)}</strong>
      <span>市值 {formatDecimal(position.market_value)}</span></span>
  } description={<span className="holding-pair">
    <span>{sideLabel(position)} {formatDecimal(position.quantity, 4)} · 占比 {weightLabel(account, position)}</span>
    <span>浮盈亏 {formatDecimal(position.unrealized_pnl)}</span>
  </span>}>
    <p>{id}</p>
    <p>成本 {formatDecimal(position.average_cost, 4)} · 快照价 {price == null ? "—" : formatDecimal(price, 4)}</p>
    <p>{snapshotPriceBasis(position) === "BROKER_VALUATION_ONLY" ? "仅供估值，非可交易报价" : "价格时间 " + formatDate(position.market_price_at)}</p>
    {position.instrument_id != null && <Button onClick={() => showInstrument(id)}>查看标的</Button>}
  </Disclosure>;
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
  const exposureData = envelope(exposure).ok === false ? null : data<Dict>(exposure);
  const exposures = sortedExposureItems(listOf<Dict>(exposureData, "exposures"));
  const visibleExposures = exposureExpanded ? exposures : exposures.slice(0, 8);
  const total = exposureData?.total_value;
  const missing = stringList(exposureData?.missing_instrument_ids);
  const exposurePositions = exposurePositionSummaries(accounts);
  return (
    <div className="portfolio-tab-stack">
      <Card kicker="账户快照" title="持仓明细">
        <p className="card-note">仅展示已存账户快照，未连接券商。市值按原币列示，占比按绝对市值除以本账户净资产计算。</p>
        {accounts.length === 0 ? <Empty>尚无已存账户快照。需要时可在页面菜单中单独同步账户。</Empty> : <div className="portfolio-account-grid">{accounts.map((account, index) => {
          const positions = listOf<Dict>(account, "positions");
          const openOrders = listOf<Dict>(account, "open_orders");
          const tableId = text(account.snapshot_id, `account-${index}`);
          const sort = positionSorts[tableId] ?? DEFAULT_POSITION_SORT;
          const visible = sortedPositions(positions, sort);
          return <AccountPanel account={account} index={index} panelId={`portfolio-account-${index + 1}`} positionCount={positions.length} defaultOpen={index === 0} key={tableId}>
            <DescriptionList columns={6} items={[
              { label: "估值时间", value: formatDate(account.account_as_of), detail: String(account.account_as_of) !== String(account.fetched_at) ? `获取时间 ${formatDate(account.fetched_at)}` : undefined },
              { label: "现金", value: `${formatDecimal(account.cash)} ${text(account.base_currency)}` },
              { label: "购买力", value: `${formatDecimal(account.buying_power)} ${text(account.base_currency)}` },
              { label: "净资产", value: `${formatDecimal(account.net_assets)} ${text(account.base_currency)}` },
              { label: "已用保证金", value: `${formatDecimal(account.margin_used)} ${text(account.base_currency)}` },
              { label: "已见挂单", value: openOrders.length },
            ]} />
            <AccountDataQuality account={account} />
            <div className="holding-analysis">
              <HoldingAllocation account={account} positions={positions} />
              <PortfolioDiagnostics account={account} />
            </div>
            {positions.length === 0 ? <Empty>该快照未列出持仓。</Empty> : <>
              <div className="table-wrap portfolio-desktop-table holding-table"><Table><thead><tr>
                <SortableTableHeader label="标的" column="instrument_id" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="快照价" column="snapshot_price" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="方向" column="side" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="数量" column="quantity" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="平均成本" column="average_cost" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="市值" column="market_value" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <th scope="col" title="按本币绝对市值占本账户净资产的比例">占净值</th>
                <SortableTableHeader label="浮动盈亏" column="unrealized_pnl" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
                <SortableTableHeader label="币种" column="currency" activeColumn={sort.key} direction={sort.direction} onSort={(column) => onSort(tableId, column)} />
              </tr></thead><tbody>{visible.map((position) => <tr key={`${tableId}-${text(position.instrument_id)}`}><td><Button size="sm" className="position-link" wrap onClick={() => showInstrument(text(position.instrument_id))}>{shortId(position.instrument_id)}</Button><small className="table-sub mono">{text(position.instrument_id)}</small></td><td>{snapshotPrice(position) == null ? <span>—</span> : <><strong>{formatDecimal(snapshotPrice(position), 4)}</strong><small className="table-sub">{snapshotPriceBasis(position) === "BROKER_VALUATION_ONLY" ? "仅供估值" : formatDate(position.market_price_at)}</small></>}</td><td>{sideLabel(position)}</td><td>{formatDecimal(position.quantity, 4)}</td><td>{formatDecimal(position.average_cost, 4)}</td><td>{formatDecimal(position.market_value)}</td><td>{weightLabel(account, position)}</td><td className={Number(position.unrealized_pnl ?? 0) > 0 ? "text-green" : Number(position.unrealized_pnl ?? 0) < 0 ? "text-red" : ""}>{formatDecimal(position.unrealized_pnl)}</td><td>{text(position.currency)}</td></tr>)}</tbody></Table></div>
              <div className="portfolio-mobile-cards">{visible.map((position) => <PositionCard account={account} key={`${tableId}-${text(position.instrument_id)}`} position={position} />)}</div>
            </>}
          </AccountPanel>;
        })}</div>}
      </Card>
      <Card kicker="原币口径" title="组合敞口">
        {exposureData === null ? <Empty>组合敞口暂不可用。</Empty> : <>
        <div className="portfolio-exposure-summary"><div><span>持仓估值合计</span><strong>{total == null ? "—" : formatDecimal(total)}</strong><small>仅为估值，不代表账户净资产</small></div><div><span>缺少估值的标的</span><strong>{missing.length}</strong><small>{missing.length > 0 ? missing.map(compactInstrumentId).join(" · ") : "无"}</small></div><div><span>状态</span><strong><Badge value={exposureData?.degraded ? "DEGRADED" : "DURABLE"} /></strong><small>{formatDate(exposureData?.as_of)}</small></div></div>
        {exposures.length === 0 ? <Empty>当前没有可展示的分类敞口。</Empty> : <><div className="portfolio-exposure-grid">{visibleExposures.map((item, index) => {
          const position = text(item.dimension).toLowerCase() === "instrument"
            ? exposurePositions.get(text(item.key, ""))
            : undefined;
          return <div key={`${text(item.dimension)}-${text(item.key)}-${index}`}><span>{titleCase(item.dimension)}</span><strong>{exposureKey(item)}</strong><small>{formatDecimal(item.value)} · 权重 {formatRatioPercent(item.weight)}</small>{position && <dl className="portfolio-exposure-position"><div><dt>数量</dt><dd>{formatDecimal(position.quantity, 4)}</dd></div><div><dt>成本</dt><dd>{position.averageCost == null ? "—" : `${formatDecimal(position.averageCost, 4)} ${position.currency}`}</dd></div></dl>}</div>;
        })}</div>{exposures.length > 8 ? <ActionGroup className="portfolio-form-actions"><ActionButton onClick={() => setExposureExpanded((value) => !value)}>{exposureExpanded ? "显示主要敞口" : `显示全部 ${exposures.length} 敞口`}</ActionButton></ActionGroup> : null}</>}
        </>}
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
    <PortfolioSection kicker="按已存流水计算" title="交易周期" defaultOpen summary={<><Badge value={text(cycleData?.status, "UNKNOWN")} /><span>{cycles.length} 个周期</span></>}>
      <p className="card-note">纯多头周期根据账户、合约和本地货币的持久化交易进行重建。缺失的费用、价格、开仓历史、过度卖出以及结果限制仍明确存在，此处不会发生券商刷新。</p>
      {cycles.length === 0 ? <Empty>已存流水中没有可识别的交易周期。</Empty> : <><div className="trade-cycle-list">{visibleCycles.map((cycle, index) => <article key={text(cycle.cycle_id)}><header><div><strong>{shortId(cycle.instrument_id)}</strong><small>{formatDate(cycle.opened_at)} → {cycle.closed_at ? formatDate(cycle.closed_at) : "打开"}</small><AccountIdentity account={cycle} index={cycleOffset + index} accountOrder={accountOrder} compact /></div><ActionGroup className="page-actions"><Tag>{displayCode(text(cycle.classification, "UNCLASSIFIED"))}</Tag><Badge value={text(cycle.status, "UNKNOWN")} display={cycleStatusLabel(cycle.status)} tone={cycleStatusTone(cycle.status)} /></ActionGroup></header><dl><div><dt>{cyclePnlDisplay(cycle).label}</dt><dd>{cyclePnlDisplay(cycle).value}</dd>{cyclePnlDisplay(cycle).detail ? <small>{cyclePnlDisplay(cycle).detail}</small> : null}</div><div><dt>当前平均成本</dt><dd>{cycle.current_average_cost == null ? "不可用" : `${formatDecimal(cycle.current_average_cost, 4)} ${text(cycle.currency, "")}`}</dd><small>剩余 FIFO 批次 · 不包含交易手续费</small></div><div><dt>期末数量</dt><dd>{formatDecimal(cycle.ending_quantity, 4)}</dd></div><div title={CYCLE_ACTIVITY_COUNTS_HELP}><dt>加仓 / 减仓</dt><dd>{cycleActivityCounts(cycle)}</dd><small>交易记录</small></div><div><dt>最大投入</dt><dd>{formatDecimal(cycle.maximum_deployed_capital)} {text(cycle.currency, "")}</dd></div></dl><Disclosure variant="code" title={<>{listOf<string>(cycle, "activity_ids").length} 相关流水 · {text(cycle.quality, "UNKNOWN")}</>}><div className="retro-code-list">{listOf<string>(cycle, "activity_ids").map((item) => <code key={item}>{item}</code>)}</div>{listOf<string>(cycle, "warning_codes").length > 0 ? <small className="table-sub">{listOf<string>(cycle, "warning_codes").join(" · ")}</small> : null}</Disclosure></article>)}</div><Paginator step={cyclePageSize} offset={cycleOffset} hasMore={cycleOffset + cyclePageSize < cycles.length} onOffsetChange={setCycleOffset} summary={<small>{cycleOffset + 1}–{Math.min(cycleOffset + cyclePageSize, cycles.length)} 共 {cycles.length}</small>} /></>}
      <WarningList value={tradeCycles} />
    </PortfolioSection>
    <PortfolioSection kicker="已存流水" title="历史流水" defaultOpen={false} summary={<span>{transactionRows.length} 条记录</span>}>
      <p className="card-note">这些记录仅来自数据库。交易同步是明确的，加载页面时不会刷新券商信息，也不会将缺失的费用视为零。</p>
      {transactionRows.length === 0 ? <Empty>无持久化交易记录。点击上方“同步交易”以获取最新活动。</Empty> : <>
        <div className="table-wrap portfolio-desktop-table"><Table><thead><tr><th>时间</th><th>账户</th><th>标的</th><th>类型</th><th>方向</th><th>数量</th><th>价格</th><th>现金</th><th>费用</th><th>币种</th></tr></thead><tbody>{transactionRows.map((row, index) => <tr key={`${text(row.provider_transaction_id, "tx")}-${index}`}><td>{formatDate(row.occurred_at)}</td><td><AccountIdentity account={row} index={index} accountOrder={accountOrder} compact /></td><td>{row.instrument_id ? <><strong>{shortId(row.instrument_id)}</strong><small className="table-sub mono">{text(row.instrument_id)}</small></> : "现金流水"}</td><td>{displayCode(row.kind)}</td><td>{displayCode(row.side)}</td><td>{formatDecimal(row.quantity, 4)}</td><td>{formatDecimal(row.price, 4)}</td><td>{formatDecimal(row.cash_amount)}</td><td>{formatDecimal(row.fees)}</td><td>{text(row.currency)}</td></tr>)}</tbody></Table></div>
        <div className="portfolio-mobile-cards">{transactionRows.map((row, index) => <article className="portfolio-activity-card" key={`mobile-${text(row.provider_transaction_id, "tx")}-${index}`}><header><strong>{row.instrument_id ? shortId(row.instrument_id) : "现金流水"}</strong><Badge value={text(row.kind)} /></header><AccountIdentity account={row} index={index} accountOrder={accountOrder} compact /><small>{formatDate(row.occurred_at)}</small><dl className="portfolio-position-metrics"><div><dt>方向 / 数量</dt><dd>{displayCode(row.side)} · {formatDecimal(row.quantity, 4)}</dd></div><div><dt>价格</dt><dd>{formatDecimal(row.price, 4)}</dd></div><div><dt>现金 / 费用</dt><dd>{formatDecimal(row.cash_amount)} / {formatDecimal(row.fees)}</dd></div><div><dt>币种</dt><dd>{text(row.currency)}</dd></div></dl></article>)}</div>
      </>}
      <WarningList value={transactions} />
    </PortfolioSection>
    <PortfolioSection kicker="数据回执" title="流水覆盖范围" defaultOpen={false} summary={<><Badge value={text(coverageData?.overall_status, "UNKNOWN")} /><span>{receipts.length} 份回执</span></>}>
      <div className="coverage-overview"><div><span>整体</span><strong><Badge value={text(coverageData?.overall_status, "UNKNOWN")} /></strong></div><div><span>回执</span><strong>{receipts.length}</strong></div><div><span>不可用的数据源</span><strong>{stringList(transactionData?.unavailable_providers).length}</strong></div></div>
      {receipts.length === 0 ? <Empty>暂无覆盖范围回执。</Empty> : <div className="coverage-list">{receipts.map((receipt, index) => <article key={`${text(receipt.receipt_id, "receipt")}-${index}`}><header><AccountIdentity account={receipt} index={index} accountOrder={accountOrder} compact /><Badge value={text(receipt.status, "UNKNOWN")} /></header><div className="coverage-grid"><span>时间范围<strong>{formatDate(receipt.effective_start)} → {formatDate(receipt.effective_end)}</strong></span><span>事件 / 快照<strong>{text(receipt.event_count, "0")} / {text(receipt.snapshot_count, "0")}</strong></span><span>新增 / 重复<strong>{text(receipt.inserted_count, "0")} / {text(receipt.duplicate_count, "0")}</strong></span><span>缺失类别<strong>{stringList(receipt.unavailable_kinds).join(" · ") || "无"}</strong></span></div><small className="table-sub">缺口 {stringList(receipt.gap_codes).join(" · ") || "无"} · 获取时间 {formatDate(receipt.fetched_at)}</small></article>)}</div>}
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
      if (resultEnvelope.ok === false) throw new Error(errorMessage(resultEnvelope, "收益归因失败"));
      setResult(resultEnvelope);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "收益归因失败"); }
    finally { setLoading(false); }
  }
  const performance = data<Dict>(result);
  const accounts = listOf<Dict>(performance, "accounts");
  const seriesData = data<Dict>(seriesEnvelope);
  const series = listOf<Dict>(seriesData, "series");
  const dailyEquity = data<Dict>(dailyEquityEnvelope);
  return <div className="portfolio-tab-stack">
    <Card kicker="原币收益" title="收益序列" action={<span>{series.length} 个账户</span>}>
      <p className="card-note">年度累计数据需要两端估值。当仅有较短区间已验证账户权益和资金划转覆盖时，其日期和收益将单独列出。</p>
      <p className="card-note">日志激活： {dailyEquity?.journal_activation_at ? formatDate(dailyEquity.journal_activation_at) : "不可用"} · {listOf<Dict>(dailyEquity, "items").length} 持久每日股票点数。</p>
      {series.length === 0 ? <Empty>此期间无完整的账户-权益序列数据。</Empty> : <div className="performance-results">{series.map((item, index) => <article className="performance-account" key={`${text(item.account_ref)}-${text(item.currency)}-${index}`}><header><div><AccountIdentity account={item} index={index} accountOrder={accountOrder} compact /><span>{text(item.currency)} · {formatDate(item.period_start)} → {formatDate(item.period_end)}</span></div><Badge value={text(item.status, "UNKNOWN")} /></header><div className="account-summary"><article><span>时间加权收益率</span><strong>{item.twr == null ? "—" : formatRatioPercent(item.twr)}</strong><small>{displayCode(text(item.twr_status, "UNAVAILABLE"))}</small></article><article><span>资金加权收益率</span><strong>{item.xirr == null ? "—" : formatRatioPercent(item.xirr)}</strong><small>{displayCode(text(item.xirr_status, "UNAVAILABLE"))} · 年化收益率（XIRR）</small></article><article><span>最大回撤</span><strong>{item.maximum_drawdown == null ? "—" : formatRatioPercent(item.maximum_drawdown)}</strong><small>{displayCode(text(item.drawdown_status, "UNAVAILABLE"))}</small></article><article><span>收入收益</span><strong>{item.income_return == null ? "—" : formatRatioPercent(item.income_return)}</strong><small>{displayCode(text(item.income_return_status, "UNAVAILABLE"))}</small></article><article><span>费用拖拽</span><strong>{item.fee_drag == null ? "—" : formatRatioPercent(item.fee_drag)}</strong><small>{displayCode(text(item.fee_drag_status, "UNAVAILABLE"))}</small></article><article><span>股权点数</span><strong>{listOf<Dict>(item, "points").length}</strong><small>{listOf<string>(item, "input_activity_ids").length} 账户活动</small></article></div><CoveredAccountReturns series={item} percent={formatRatioPercent} />{listOf<Dict>(item, "cycle_performance").length > 0 ? <Disclosure variant="compact" title={<>{listOf<Dict>(item, "cycle_performance").length} 已平仓周期收益</>}><div className="table-wrap"><Table><thead><tr><th>交易周期</th><th>P/L</th><th>最大投入的收益率</th><th>R倍数</th><th>状态</th></tr></thead><tbody>{listOf<Dict>(item, "cycle_performance").map((cycle) => <tr key={text(cycle.cycle_id)}><td>{shortId(cycle.instrument_id)}</td><td>{cyclePnlDisplay(cycle).label} {cyclePnlDisplay(cycle).value}{cyclePnlDisplay(cycle).detail ? <small className="table-sub"> · {cyclePnlDisplay(cycle).detail}</small> : null}</td><td>{cycle.cycle_return == null ? "—" : formatRatioPercent(cycle.cycle_return)}</td><td>{text(cycle.r_multiple)}</td><td><Badge value={text(cycle.status, "UNAVAILABLE")} display={cycleStatusLabel(cycle.status ?? "UNAVAILABLE")} /></td></tr>)}</tbody></Table></div></Disclosure> : null}{stringList(item.warning_codes).length > 0 ? <small className="table-sub">数据笔记： {stringList(item.warning_codes).map(code => displayCode(code)).join(" · ")}</small> : null}</article>)}</div>}
      <WarningList value={seriesEnvelope} />
      <WarningList value={dailyEquityEnvelope} />
    </Card>
    <CombinedTransferFreeReturns percent={formatRatioPercent} />
    <Card kicker="表现 · 持久归因" title="绩效记录" action={result ? <Badge value={text(performance?.status, "LOADED")} /> : undefined}>
    <p className="card-note">按本地货币重建 FIFO，或使用券商提供的数据，无隐含的汇率转换，且累计盈亏不以期间收益形式呈现。</p>
    <div className="performance-controls"><Field label="开始日期（UTC）" required><Input required type="date" value={start} onChange={(event) => setStart(event.target.value)} /></Field><Field label="截止日期（UTC）" required><Input required type="date" value={end} onChange={(event) => setEnd(event.target.value)} /></Field><Field label="成本基础" required><Select required value={method} onChange={(event) => setMethod(event.target.value as "FIFO" | "BROKER_REPORTED")}><option value="FIFO">FIFO 事件重构</option><option value="BROKER_REPORTED">券商报告</option></Select></Field><ActionButton onClick={() => { void calculate(); }} busy={loading}>计算归因分析</ActionButton></div>
    <ErrorNote role="alert">{error}</ErrorNote>
    <WarningList value={result} />
    {performance && accounts.length === 0 ? <Empty>所选期间无法归因任何持久账户事实。</Empty> : <div className="performance-results">{accounts.map((account, index) => { const instruments = listOf<Dict>(account, "instruments"); return <article className="performance-account" key={`${text(account.account_ref)}-${index}`}><header><div><AccountIdentity account={account} index={index} accountOrder={accountOrder} compact /><span>{text(account.currency)} · {displayCode(account.cost_basis_method)}</span></div><Badge value={text(account.status, "UNKNOWN")} /></header><div className="account-summary"><article><span>已实现盈亏（扣除费用）</span><strong>{formatDecimal(account.realized_pnl_after_fees)}</strong><small>扣费前 {formatDecimal(account.realized_pnl_before_fees)}</small></article><article><span>未实现盈亏</span><strong>{formatDecimal(account.unrealized_pnl_before_fees)}</strong><small>估值快照 {formatDate(account.snapshot_as_of)}</small></article><article><span>股息/利息</span><strong>{formatDecimal(account.dividends)} / {formatDecimal(account.interest)}</strong><small>已知费用 {formatDecimal(account.known_fees)}</small></article><article><span>净外部现金流</span><strong>{formatDecimal(account.net_external_cash_flow)}</strong><small>{instruments.length} 标的详情</small></article></div><Disclosure variant="compact" title="深入查看标的与事件"><div className="table-wrap"><Table><thead><tr><th>标的</th><th>净交易盈亏</th><th>股息收入</th><th>总盈亏</th><th>扣除费用后的已实现收益</th><th>未实现</th><th>期末数量</th><th>基准来源</th><th>警告</th></tr></thead><tbody>{instruments.map((instrument, instrumentIndex) => <tr key={`${text(instrument.instrument_id)}-${instrumentIndex}`}><td><strong>{shortId(instrument.instrument_id)}</strong><small className="table-sub mono">{text(instrument.instrument_id)}</small></td><td>{formatDecimal(instrument.net_trading_pnl)}</td><td>{formatDecimal(instrument.dividend_income)}</td><td><strong>{formatDecimal(instrument.total_pnl)}</strong></td><td>{formatDecimal(instrument.realized_pnl_after_fees)}</td><td>{formatDecimal(instrument.unrealized_pnl_before_fees)}</td><td>{formatDecimal(instrument.ending_quantity, 4)}</td><td>{stringList(instrument.basis_checkpoint_ids).join(" · ") || "—"}</td><td>{stringList(instrument.warning_codes).join(" · ") || "—"}</td></tr>)}</tbody></Table></div></Disclosure></article>; })}</div>}
    </Card>
  </div>;
}

const POLICY_FIELDS: Array<{ key: string; label: string; step?: string }> = [
  { key: "single_position_max_percent", label: "单持仓上限百分比" },
  { key: "gross_exposure_max_percent", label: "总敞口上限 %" },
  { key: "minimum_cash_percent", label: "最低现金占比" },
  { key: "margin_usage_max_percent", label: "保证金使用上限 %" },
  { key: "max_account_age_seconds", label: "最大账户年龄（秒）" },
  { key: "max_price_age_seconds", label: "最高价格年龄（秒）" },
  { key: "risk_budget_max_percent", label: "风险预算上限 %" },
  { key: "theme_exposure_max_percent", label: "主题敞口上限 %" },
  { key: "drawdown_max_percent", label: "最大回撤 %" },
  { key: "liquidity_participation_max_percent", label: "流动性参与上限 %" },
  { key: "correlation_max_absolute", label: "最大绝对相关性", step: "0.01" },
  { key: "event_blackout_days", label: "事件黑停天数" },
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
      if (envelope(invocationResult(response)).ok === false) throw new Error(errorMessage(response, "风险政策更新失败"));
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "风险政策更新失败"); }
    finally { setBusy(false); }
  }
  return <Disclosure className="portfolio-policy-editor" variant="panel" title={<>创建策略版本（预期版本={text(policy.version)})</>}><div className="portfolio-policy-form">{POLICY_FIELDS.map(({ key, label, step }) => <Field label={label} key={key} required><Input required type="number" step={step ?? "0.01"} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} /></Field>)}</div><ErrorNote>{error}</ErrorNote><FormActions className="portfolio-form-actions"><ActionButton onClick={() => { void save(); }} busy={busy} primary>确认追加</ActionButton><small className="muted">用户确认、幂等键和预期版本已记录在审计轨迹中。</small></FormActions></Disclosure>;
}

const buyOrderGaps: Record<string, string> = {
  OPEN_ORDER_RECORDS_CONFLICT: "此订单存在记录冲突",
  OPEN_ORDER_AFTER_SNAPSHOT: "提交时间晚于账户快照时间",
  OPEN_ORDER_STATUS_UNKNOWN: "订单状态未知",
  OPEN_ORDER_CURRENCY_UNAVAILABLE: "货币基准不可用",
  OPEN_ORDER_PRICE_UNAVAILABLE: "限价不可用",
  OPEN_ORDER_FILL_QUANTITY_UNAVAILABLE: "成交数量不可用",
  OPEN_ORDER_NOTIONAL_BASIS_UNAVAILABLE: "合约价值基准不可用",
  OPEN_ORDER_TYPE_UNVERIFIED: "单笔限价订单未核实",
};

function RiskChecks({ result }: { result: Dict | null }) {
  const payload = data<Dict>(result);
  const checks = listOf<Dict>(payload, "checks");
  const orders = listOf<Dict>(payload, "buy_order_valuations");
  const known = new Map<string, string[]>();
  for (const order of orders) {
    if (typeof order.value !== "string" || !/^\d+(?:\.\d+)?$/.test(order.value) || typeof order.currency !== "string") continue;
    const values = known.get(order.currency) ?? [];
    values.push(order.value); known.set(order.currency, values);
  }
  if (!result) return <Empty>风险检查尚未运行。</Empty>;
  return <div className="risk-result"><header><strong>风险检查 · {displayCode(text(payload?.overall_status, "UNKNOWN"))}</strong><Badge value={payload?.execution_effect === true ? "EXECUTION_EFFECT" : "READ_ONLY"} /></header><div className="table-wrap"><Table><thead><tr><th>规则</th><th>状态</th><th>实际值</th><th>上限</th><th>范围</th><th>说明</th></tr></thead><tbody>{checks.map((check, index) => <tr key={`${text(check.rule_code)}-${index}`}><td>{text(check.rule_code)}</td><td><Badge value={text(check.status)} /></td><td>{formatDecimal(check.actual)}</td><td>{formatDecimal(check.limit)}</td><td>{displayCode(check.scope)}</td><td>{text(check.message)}</td></tr>)}</tbody></Table></div>{orders.length > 0 && <Disclosure title="待买入订单金额">
    <p>已知订单金额会影响未来的敞口。缺失值会影响集中度和总敞口覆盖率。</p>
    {[...known].map(([currency, values]) => <p key={currency}>已验证买入小计 · {sumDecimals(values)} {currency}</p>)}
    <Table><thead><tr><th>订单 / 快照</th><th>标的</th><th>剩余</th><th>上限</th><th>数值</th><th>覆盖范围</th></tr></thead>
      <tbody>{orders.map(row => <tr key={JSON.stringify([row.snapshot_id, row.provider_order_id, row.instrument_id])}>
        <td>{text(row.provider_order_id)} · {text(row.snapshot_id)}</td><td>{text(row.instrument_id)}</td>
        <td>{text(row.remaining_quantity, "未知")}</td><td>{text(row.limit_price, "未知")}</td>
        <td>{row.value == null ? "未知" : `${text(row.value)} ${text(row.currency)}`}</td>
        <td>{listOf<string>(row, "reasons").map(code => buyOrderGaps[code] ?? code).join(" · ") || "已核实"}</td></tr>)}</tbody></Table>
  </Disclosure>}{payload?.hypothetical ? <div className="portfolio-hypothetical"><span>假设追加</span><strong>{shortId(asDict(payload.hypothetical).instrument_id)} · {formatDecimal(asDict(payload.hypothetical).quantity, 4)} · {formatDecimal(asDict(payload.hypothetical).assumed_price)} {text(asDict(payload.hypothetical).currency)}</strong></div> : null}{payload?.position_sizing ? <Disclosure variant="code" title="仓位大小/约束条件"><pre className="portfolio-json">{displayJson(payload.position_sizing)}</pre></Disclosure> : null}<WarningList value={result} /></div>;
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
      if (envelope(result).ok === false) throw new Error(errorMessage(result, "风险检查失败"));
      setLocalRiskEnvelope(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "风险检查失败"); }
    finally { setBusy(false); }
  }
  // The parent owns the aggregate refresh. Risk check is intentionally local to this tab;
  // a custom event lets the page retain the durable aggregate while replacing this result.
  return <div className="portfolio-tab-stack">
    <Card kicker="风险政策 · 仅追加" title="当前风险政策" action={policy ? <Badge value={policy.is_system_default ? "SYSTEM_DEFAULT" : `VERSION ${text(policy.version)}`} /> : undefined}>
      {!policy ? <Empty>风险政策不可用。</Empty> : <><div className="policy-grid">{POLICY_FIELDS.map(({ key, label }) => <div key={key}><span>{label}</span><strong>{text(policy[key])}</strong></div>)}</div><p className="card-note">确认人： {displayCode(policy.confirmed_by)} · 已创建 {formatDate(policy.created_at)} · 模式 {text(policy.schema_version)}</p><PolicyForm key={`policy-v${text(policy.version, "0")}`} policy={policy} onSaved={onRefresh} /></>}
    </Card>
    <Card kicker="风险检查 · 只读" title="当前风险检查">
      <p className="card-note">默认仅读且已保存的风险检查。假设性增补仅为计算用途，不会影响账户、策略、交易计划或生成订单。</p>
      <RiskChecks result={localRiskEnvelope} />
      <HeldPairRisk accounts={accounts} />
      <HeldPortfolioRisk accounts={accounts} />
      <HeldPositionLiquidity accounts={accounts} />
      <ThemeExposure accounts={accounts} />
      <Disclosure className="portfolio-what-if" variant="panel" title="情景模拟"><div className="portfolio-segmented" role="group" aria-label="情景模拟来源"><Button variant={whatIfMode === "manual" ? "primary" : "secondary"} aria-pressed={whatIfMode === "manual"} type="button" className={whatIfMode === "manual" ? "selected" : ""} onClick={() => setWhatIfMode("manual")}>手动模拟</Button><Button variant={whatIfMode === "trade_plan" ? "primary" : "secondary"} aria-pressed={whatIfMode === "trade_plan"} type="button" className={whatIfMode === "trade_plan" ? "selected" : ""} onClick={() => setWhatIfMode("trade_plan")}>交易计划</Button></div>{whatIfMode === "manual" ? <div className="portfolio-form-grid"><Field label="标的代码" required><Input required value={instrument} onChange={(event) => setInstrument(event.target.value)} placeholder="equity:US:NVDA" /></Field><Field label="数量" required><Input required type="number" min="0" step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></Field><Field label="预设价格" required><Input required type="number" min="0" step="any" value={price} onChange={(event) => setPrice(event.target.value)} /></Field><Field label="本币" required><Input required value={currency} onChange={(event) => setCurrency(event.target.value)} /></Field></div> : <Field label="交易计划 ID" required><Input required value={tradePlan} onChange={(event) => setTradePlan(event.target.value)} placeholder="trade_plan_<uuid7>" /></Field>}<FormActions className="portfolio-form-actions"><ActionButton onClick={() => { void check(); }} busy={busy} primary>运行只读检查</ActionButton></FormActions><ErrorNote>{error}</ErrorNote></Disclosure>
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
      const resultEnvelope = envelope(invocationResult(response)); if (resultEnvelope.ok === false) throw new Error(errorMessage(resultEnvelope, "同步失败"));
      setMessage({ text: `${labels[operation]} 已成功同步，正在刷新持久状态。` }); result.refresh();
    } catch (cause) { setMessage({ text: cause instanceof Error ? cause.message : "同步失败", error: true }); }
    finally { setSyncing(null); }
  }
  return <ConsoleShell active="portfolio" pageActions={<PageActionMenu ariaLabel="投资组合页面操作" items={[
    { id: "sync-accounts", label: syncing === "accounts" ? "同步账户…" : "同步账户", description: "明确刷新券商账户快照", icon: <DatabaseZap aria-hidden="true" />, disabled: syncing !== null, onSelect: () => { void sync("accounts"); } },
    { id: "sync-transactions", label: syncing === "transactions" ? "同步交易中…" : "同步交易", description: "刷新并保存账户流水", icon: <ReceiptText aria-hidden="true" />, disabled: syncing !== null, onSelect: () => { void sync("transactions"); } },
    { id: "refresh", label: result.loading ? "刷新中…" : "刷新", description: tabReadsItsOwnAccounts ? "使用此标签页的账户快照控制功能" : "重新加载持久投资组合数据", icon: <RefreshCw aria-hidden="true" className={result.loading ? "spin" : undefined} />, disabled: result.loading || tabReadsItsOwnAccounts, onSelect: refreshAggregate },
  ]} />}>
    {message && <div className={message.error ? "inline-error" : "inline-success"} role="status">{message.text}</div>}
    <HorizontalTabs items={TABS} value={tab} onChange={selectTab} ariaLabel="投资组合部分" idPrefix="portfolio-tab" panelIdPrefix="portfolio-panel" />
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
