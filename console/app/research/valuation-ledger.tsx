"use client";

import { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Input, Select, Table, Textarea, TextLink, displayJson, formatDate, formatDecimal } from "../components/ui";
import { getJson, sendJsonMethod } from "../lib/api";

const DCF_METHOD = "operating_cash_less_capex_per_share_dcf_v1";
const BANK_METHOD = "bank_common_book_price_to_book_v1";
const INSURANCE_METHOD = "insurance_common_book_price_to_book_v1";
const INSURANCE_EX_AOCI_METHOD = "insurance_common_book_excluding_aoci_price_to_book_v1";
const REIT_METHOD = "reit_reported_diluted_ffo_multiple_v1";
const METHODS = {
  eps: { code: "normalized_diluted_eps_pe_v1", title: "正常化稀释每股收益 × 市盈率", model: "operating_company", modelLabel: "运营公司", purpose: null, sourceLabel: "获取 SEC 年度每股收益" },
  dcf: { code: DCF_METHOD, title: "五年期股权现金流折现", model: "operating_company", modelLabel: "运营公司", purpose: null, sourceLabel: "获取 SEC 年度每股收益" },
  bank: { code: BANK_METHOD, title: "银行每股净资产 × 市净率", model: "bank", modelLabel: "银行", purpose: "bank_book", sourceLabel: "获取 SEC 披露的普通股权益" },
  insurance: { code: INSURANCE_METHOD, title: "保险每股净资产 × 市净率", model: "insurance", modelLabel: "保险", purpose: "insurance_book", sourceLabel: "获取 SEC 披露的普通股权益" },
  insurance_ex_aoci: { code: INSURANCE_EX_AOCI_METHOD, title: "保险每股净资产（剔除 AOCI）× 市净率", model: "insurance", modelLabel: "保险", purpose: "insurance_book", sourceLabel: "获取 SEC 披露的普通股权益" },
  reit: { code: REIT_METHOD, title: "REIT 每股 FFO × P/FFO 倍数", model: "reit", modelLabel: "REIT", purpose: "reit_ffo", sourceLabel: "获取 SEC 年度 FFO" },
} as const;
type Method = keyof typeof METHODS;
const valuationBases = new Map([
  ["USD per diluted share; as-reported annual EPS basis", "美元 / 股，按年报披露的稀释每股收益计算"],
  ["USD per fiscal year-end common share; reported common book", "美元 / 股，按财年末普通股股数及披露的普通股净资产计算"],
  ["USD per fiscal year-end common share; common book excluding all reported AOCI", "美元 / 股，按财年末普通股股数计算，已剔除全部累计其他综合收益（AOCI）"],
  ["USD per fiscal year-end common share; constant share-count scenario", "美元 / 股，假设股数维持财年末普通股股数不变"],
  ["USD per diluted common share; issuer-reported annual FFO", "美元 / 股，按发行人披露的年度 FFO 和稀释后普通股股数计算"],
  ["USD per diluted common share and operating unit · issuer-reported annual FFO", "美元 / 股或单位，按发行人披露的年度 FFO 和稀释后普通股及经营单位数计算"],
]);
const methodTitle = (code: string) => Object.values(METHODS).find(method => method.code === code)?.title ?? code;
const supportedMethod = (code: string) => Object.values(METHODS).some(method => method.code === code);
type FfoSource = {
  ffo_per_diluted_common_share: string;
  diluted_ffo_reported?: string;
  diluted_common_shares_reported?: string;
  ffo_reported_multiplier?: string;
  shares_reported_multiplier?: string;
  reported_input_precision?: string;
  dilution_basis?: string;
  ffo_before_dilution_reported?: string;
  ffo_add_back_reported?: string;
  basic_shares_and_units_reported?: string;
  dilutive_shares_and_units_reported?: string;
  operating_unit_ffo_reported?: string;
  ffo_exhibit_url?: string;
  ffo_exhibit_accession?: string;
  ffo_exhibit_accepted_at?: string;
  document_url: string;
};
type FfoAssumptions = { method: typeof REIT_METHOD; business_model: string; rationale: string; pffo_multiple: string; pffo_step: string };
type BookSource = { parent_stockholders_equity: string; preferred_stock_carrying_amount: string; preferred_stock_concept?: string; preferred_stock_evidence_url?: string; common_shares_outstanding: string; accumulated_other_comprehensive_income?: string };
type BookAssumptions = { method: typeof BANK_METHOD | typeof INSURANCE_METHOD | typeof INSURANCE_EX_AOCI_METHOD; business_model: string; rationale: string; common_share_basis_confirmed: boolean; pb_multiple: string; pb_step: string };
type DcfAssumptions = { method: typeof DCF_METHOD; business_model: string; rationale: string; equity_cash_flow_assumptions_confirmed: boolean; growth_percent: string; discount_percent: string; terminal_percent: string };
type CashSource = { operating_cash_flow: string; capital_expenditure: string; capital_expenditure_concept?: string };
type Assumptions = { normalization_factor: string; normalization_step: string; pe_multiple: string; pe_step: string; business_model: string; rationale: string };
type HistoricalSelection = { period_end: string; filings_through: string };
type Source = { instrument_id: string; source: string; eps_diluted: string | null; currency: string; unit: string; share_basis: string; period_start: string; period_end: string; filed_at: string; accession: string; filing_form: string; as_of: string; filings_through?: string | null; shares_outstanding: string | null; shares_period_end: string | null; net_income?: string | null; warning_codes: string[]; book_source?: BookSource; ffo_source?: FfoSource };
type SourceReceipt = { source_token: string; source: Source; cash_source?: CashSource | null; expires_at: string };
type FilingSide = { filings_through: string; source: Source | null };
type SplitTradingBasis = {
  last_pre_split_session: string; first_post_split_session: string; pre_split_close_as_traded: string;
  pre_split_close_on_new_basis: string; post_split_close_as_traded: string; source: string;
  source_reports: string[]; retrieved_at: string;
};
type SplitEvidence = { new_shares: number; old_shares: number; first_possible_date: string; last_possible_date: string; original_xbrl_url: string; restated_xbrl_url: string; trading_basis?: SplitTradingBasis | null };
type FilingComparison = { instrument_id: string; period_end: string; earlier: FilingSide; later: FilingSide; share_basis: "SAME_REPORTED_FILING" | "DOCUMENTED_SPLIT" | "UNVERIFIED" | "UNAVAILABLE"; split_evidence?: SplitEvidence };
type PriceSessions = { start_session: string; end_session: string };
type PriceComparison = PriceSessions & {
  instrument_id: string; currency: string; status: "COMPARABLE" | "SOURCE_DISAGREEMENT" | "PRICE_UNAVAILABLE";
  original_close: string | null; comparison_close: string | null; close_on_end_share_basis: string | null;
  cumulative_new_shares: string | null; cumulative_old_shares: string | null;
  events: { session: string; shares_before: number | null; shares_after: number | null; independent_factor: string | null; verified: boolean }[];
  price_source: string; price_reports: string[]; price_retrieved_at: string; independent_retrieved_at: string;
};
type Snapshot = { method: string; normalized_eps?: string; cash_source?: CashSource; starting_cash_per_share?: string; annual_cash_per_share?: string[]; common_book_per_share?: string; reported_ffo_per_share?: string; per_share_value: string; sensitivity: { normalization_factor?: string; pe_multiple?: string; discount_percent?: string; terminal_percent?: string; pb_multiple?: string; pffo_multiple?: string; per_share_value: string }[]; value_basis: string; enterprise_value: null; aggregate_equity_value: null; source: Source; assumptions: Assumptions | DcfAssumptions | BookAssumptions | FfoAssumptions; warnings: string[] };
type SavedVersion = { version_id: string; created_at: string; supersedes_version_id: string | null; snapshot: Snapshot };
type History = { items: SavedVersion[]; version_identity: unknown };
const emptyAssumptions = (): Assumptions => ({ normalization_factor: "", normalization_step: "", pe_multiple: "", pe_step: "", business_model: "", rationale: "" });
const dcfFields = [["growth_percent", "年增长率（%）"], ["discount_percent", "权益成本（%）"], ["terminal_percent", "永续增长率（%）"]] as const;
const emptyDcf = () => ({ growth_percent: "", discount_percent: "", terminal_percent: "", equity_cash_flow_assumptions_confirmed: false });
const emptyBook = () => ({ pb_multiple: "", pb_step: "", common_share_basis_confirmed: false });
const bookFields = [["pb_multiple", "市净率倍数"], ["pb_step", "多情景敏感性分析"]] as const;
const numericFields = [
  ["normalization_factor", "每股收益归一化因子"], ["normalization_step", "归一化敏感性步骤"],
  ["pe_multiple", "市盈率倍数"], ["pe_step", "市盈率敏感度步长"],
] as const;

function unpack<T>(response: unknown): T {
  const value = (response as { data?: T } | null)?.data;
  if (value == null) throw new Error("响应中未包含估值数据。");
  return value;
}

function capitalSpendingLabel(source: CashSource) {
  if (source.capital_expenditure_concept === "us-gaap:PaymentsToAcquireProductiveAssets") return "有产生成效的资产购买（包括已报告的无形资产）";
  if (!source.capital_expenditure_concept || source.capital_expenditure_concept === "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment") return "固定资产购置";
  return "报告的资本支出";
}

function CashFlowFacts({ source }: { source: CashSource }) {
  return <DescriptionList columns={2} items={[
    { label: "报告营业现金", value: `${source.operating_cash_flow} USD` },
    { label: capitalSpendingLabel(source), value: `${source.capital_expenditure} USD`, detail: source.capital_expenditure_concept },
  ]} />;
}

function hasShareAndUnitBasis(source: Source) {
  return ["assumed_share_settled_put", "convertible_preferred_and_operating_units", "reported_common_shares_and_operating_units"].some(
    basis => source.ffo_source?.dilution_basis === basis,
  );
}

function SourceFacts({ source }: { source: Source }) {
  const book = source.book_source;
  const ffo = source.ffo_source;
  const shareAndUnitBasis = hasShareAndUnitBasis(source);
  const scaleLabel = { "1": "", "1000": "千", "1000000": "百万" } as Record<string, string>;
  const ffoScale = scaleLabel[ffo?.ffo_reported_multiplier ?? ""];
  const shareScale = scaleLabel[ffo?.shares_reported_multiplier ?? ""];
  const preferredExhibit = book?.preferred_stock_evidence_url;
  const verifiedExhibit = preferredExhibit?.match(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/(\d{18})\/[a-zA-Z0-9_.-]+\.htm$/);
  const preferredSource = verifiedExhibit && verifiedExhibit[1] === source.accession.replaceAll("-", "")
    ? <TextLink href={preferredExhibit!} target="_blank" rel="noreferrer">{book?.preferred_stock_concept ?? "SEC 附件"}</TextLink>
    : book?.preferred_stock_concept;
  return <DescriptionList columns={2} items={[
    ...(book ? [
      { label: "母公司股东权益", value: `${formatDecimal(book.parent_stockholders_equity)} USD` },
      { label: "优先股账面价值", value: `${formatDecimal(book.preferred_stock_carrying_amount)} USD`, detail: preferredSource },
      { label: "期末普通股数", value: formatDecimal(book.common_shares_outstanding) },
      ...(book.accumulated_other_comprehensive_income == null ? [] : [{ label: "累计其他综合收益（损失）", value: `${formatDecimal(book.accumulated_other_comprehensive_income)} USD`, detail: "包含在已报告的母公司股权中" }]),
    ] : ffo ? [
      {
        label: shareAndUnitBasis ? "披露的稀释后每股及每单位 FFO" : "披露的稀释后每股 FFO",
        value: `${ffo.ffo_per_diluted_common_share} USD`,
        detail: <><TextLink href={ffo.document_url} target="_blank" rel="noreferrer">SEC 年度报告</TextLink>
          {ffo.ffo_exhibit_url && <> · <TextLink href={ffo.ffo_exhibit_url} target="_blank" rel="noreferrer">SEC 收益公告</TextLink>
            {ffo.ffo_exhibit_accession && ` · ${ffo.ffo_exhibit_accession}`}
            {ffo.ffo_exhibit_accepted_at && ` · 已接受 ${ffo.ffo_exhibit_accepted_at}`}</>}</>,
      },
      ...(ffo.diluted_ffo_reported && ffoScale !== undefined
        ? [{ label: "FFO 核对金额", value: `${ffo.diluted_ffo_reported} ${ffoScale}USD`,
          detail: ffo.reported_input_precision === "rounded_millions" ? "披露金额和加权平均股数均以百万为单位取整。"
            : shareAndUnitBasis && ffo.ffo_before_dilution_reported && ffo.ffo_add_back_reported
            ? `${ffo.ffo_before_dilution_reported} 稀释前 + ${ffo.ffo_add_back_reported} ${ffo.dilution_basis === "assumed_share_settled_put" ? "Teraco 少数股东 FFO" : "E 系列优先股分配额"}`
            : ffo.operating_unit_ffo_reported ? `包含 ${ffo.operating_unit_ffo_reported} ${ffoScale}美元来自可交换经营合伙单位` : undefined }] : []),
      ...(ffo.diluted_common_shares_reported && shareScale !== undefined
        ? [{
          label: shareAndUnitBasis ? "加权平均稀释后股数和单位" : "加权平均稀释后股数",
          value: `${ffo.diluted_common_shares_reported} ${shareScale}${shareAndUnitBasis ? "股及单位" : "股"}`,
          detail: shareAndUnitBasis && ffo.basic_shares_and_units_reported && ffo.dilutive_shares_and_units_reported
            ? `${ffo.basic_shares_and_units_reported} 基本股数 + ${ffo.dilutive_shares_and_units_reported} 稀释股数`
            : ffo.dilution_basis === "if_converted_preferred_shares" ? "假设可转换的劣后优先股的转换" : undefined,
        }] : []),
    ] : [{ label: "年度稀释后每股收益", value: `${source.eps_diluted} ${source.currency}`, detail: `${source.unit} · ${source.share_basis}` }]),
    { label: "报告周期", value: `${source.period_start} → ${source.period_end}` },
    { label: "申报文件", value: `${source.filing_form} · ${source.filed_at}`, detail: source.accession },
    { label: "提交截止时间", value: source.filings_through ? `${source.filings_through} (UTC)` : formatDate(source.as_of), detail: source.source },
    ...(!book && !ffo ? [{ label: "报告股数", value: source.shares_outstanding ?? "不可用", detail: source.shares_period_end ?? "无股数日期" }] : []),
    { label: "数据来源限制", value: source.warning_codes.join(" · ") || "无额外来源警告" },
  ]} />;
}

function CompareReportedFilings({ comparison }: { comparison: FilingComparison }) {
  const { earlier, later } = comparison;
  const split = comparison.share_basis === "DOCUMENTED_SPLIT" ? comparison.split_evidence : null;
  const trading = split?.trading_basis;
  const fields: { label: string; value: (source: Source) => string | null | undefined }[] = [
    { label: "申报编号", value: source => source.accession },
    { label: "表单及可见范围", value: source => `${source.filing_form} · ${source.filed_at}` },
    { label: "报告期间", value: source => `${source.period_start} → ${source.period_end}` },
    { label: "稀释每股收益（美元/股）", value: source => source.eps_diluted },
    { label: "期末股数", value: source => source.shares_outstanding },
    { label: "净利润（美元）", value: source => source.net_income },
    { label: "来源警告", value: source => source.warning_codes.join(" · ") || "暂无报告" },
  ];
  return <section aria-label="历史申报对比">
    {split ? <>
      <p>按报告精度取整后，两版数据与发行人披露的 {split.old_shares} 股拆为 {split.new_shares} 股一致。表中保留各版原始值。</p>
      <DescriptionList columns={2} items={[
        { label: "发行人披露的拆股期间", value: split.first_possible_date === split.last_possible_date ? split.first_possible_date : `${split.first_possible_date} 至 ${split.last_possible_date}`, detail: "财务报表披露日期范围" },
        { label: "SEC XBRL 证据", value: <>
          <TextLink href={split.original_xbrl_url} target="_blank" rel="noreferrer">先前申报</TextLink>{" · "}
          <TextLink href={split.restated_xbrl_url} target="_blank" rel="noreferrer">后续申报</TextLink>
        </> },
      ]} />
      {trading ? <Disclosure title="拆股日价格核对" variant="compact">
        <DescriptionList columns={2} items={[
          { label: "最后除权前收盘价", value: `${formatDecimal(trading.pre_split_close_as_traded, 6)} USD`, detail: trading.last_pre_split_session },
          { label: "拆分前以新股份单位收盘", value: `${formatDecimal(trading.pre_split_close_on_new_basis, 6)} USD` },
          { label: "首次拆分后收盘", value: `${formatDecimal(trading.post_split_close_as_traded, 6)} USD`, detail: trading.first_post_split_session },
          { label: "价格与操作来源", value: `${trading.source} · ${trading.source_reports.join(" · ")}`, detail: formatDate(trading.retrieved_at) },
        ]} />
      </Disclosure> : <p>无法验证分日市场价格。</p>}
    </> : <p>{comparison.share_basis === "SAME_REPORTED_FILING" ? "两个截止日期返回了相同的申报文件。"
      : comparison.share_basis === "UNVERIFIED" ? "这些报告之间的共享依据未经验证。各申报文件中的数值均按各自申报的基准显示。"
      : "每截止日必须有符合资格的 SEC 文件进行对比。"}</p>}
    <Table>
      <thead><tr><th scope="col">已报告事实</th><th scope="col">{earlier.filings_through} (UTC)</th><th scope="col">{later.filings_through} (UTC)</th></tr></thead>
      <tbody>{fields.map(field => <tr key={field.label}><th scope="row">{field.label}</th>
        {[earlier, later].map(side => <td key={side.filings_through}>{(side.source && field.value(side.source)) ?? "不可用"}</td>)}
      </tr>)}</tbody>
    </Table>
  </section>;
}

function CompareReportedPrices({ comparison }: { comparison: PriceComparison }) {
  const price = (value: string | null) => value === null ? "不可用" : `${formatDecimal(value, 6)} ${comparison.currency}`;
  return <section aria-label="历史价格对比">
    {comparison.status === "SOURCE_DISAGREEMENT" && <p>该区间内的拆分报告存在分歧。转换后的收盘价不可用。</p>}
    {comparison.status === "PRICE_UNAVAILABLE" && <p>至少有一个交易日缺少交易所原始收盘价。</p>}
    <DescriptionList columns={2} items={[
      { label: "更早的原始收盘价", value: price(comparison.original_close), detail: comparison.start_session },
      { label: "后期原始收盘价", value: price(comparison.comparison_close), detail: comparison.end_session },
      { label: "较早收盘以后期股份单位计", value: price(comparison.close_on_end_share_basis) },
      { label: "累计拆分比例", value: comparison.cumulative_new_shares === null ? "未核实" : `${comparison.cumulative_old_shares} 股拆为 ${comparison.cumulative_new_shares} 股` },
    ]} />
    {comparison.events.length ? <Table>
      <thead><tr><th scope="col">交易日期</th><th scope="col">OpenD 股数单位</th><th scope="col">Alpha Vantage 因子</th><th scope="col">证据</th></tr></thead>
      <tbody>{comparison.events.map(event => <tr key={event.session}>
        <th scope="row">{event.session}</th>
        <td>{event.shares_after === null ? "不可用" : `每 ${event.shares_before} 股变为 ${event.shares_after} 股`}</td>
        <td>{event.independent_factor ?? "不可用"}</td>
        <td>{event.verified ? "一致" : "未核实"}</td>
      </tr>)}</tbody>
    </Table> : <p>两份报告均显示所选会话间无拆股。</p>}
    <p>{comparison.price_source} · {comparison.price_reports.join(" · ")} · {formatDate(comparison.price_retrieved_at)}<br />
      Alpha Vantage · 拆股 · {formatDate(comparison.independent_retrieved_at)}</p>
  </section>;
}

function ScenarioResult({ snapshot }: { snapshot: Snapshot }) {
  const dcf = snapshot.method === DCF_METHOD;
  const excludesAoci = snapshot.method === INSURANCE_EX_AOCI_METHOD;
  const book = snapshot.method === BANK_METHOD || snapshot.method === INSURANCE_METHOD || excludesAoci;
  const ffo = snapshot.method === REIT_METHOD;
  const ffoUnit = hasShareAndUnitBasis(snapshot.source) ? "每股及每单位" : "每股";
  const singleMultiple = book || ffo;
  return <>
    <DescriptionList columns={2} items={[
      { label: "方法", value: methodTitle(snapshot.method) },
      { label: ffo ? `稀释后${ffoUnit} FFO` : excludesAoci ? "每股普通股账面价值（不含 AOCI）" : book ? "每股普通股账面价值" : dcf ? "每股起始现金流" : "正常化每股收益", value: `${ffo ? snapshot.reported_ffo_per_share : book ? snapshot.common_book_per_share : dcf ? snapshot.starting_cash_per_share : snapshot.normalized_eps} ${snapshot.source.currency}` },
      { label: "情景估值（每股）", value: `${snapshot.per_share_value} ${snapshot.source.currency}`, detail: valuationBases.get(snapshot.value_basis) ?? snapshot.value_basis },
      { label: "企业/总股权价值", value: "未计算" },
    ]} />
    {singleMultiple ? <p>{ffo ? `按发行人披露的稀释后${ffoUnit}运营资金（FFO）乘以所选的 P/FFO 倍数估值。` : "按普通股每股净资产乘以所选市净率估值。"}</p>
      : dcf ? <>{snapshot.cash_source && <CashFlowFacts source={snapshot.cash_source} />}<p>未来五年的每股现金流预测： {snapshot.annual_cash_per_share?.join(" · ")} 。第五年后按永续增长率计算终值。敏感性分析分别将折现率和永续增长率上下调整 1 个百分点。</p></>
      : <p>稀释每股收益 × 调整系数 × 市盈率。采用报告期股本，未按当前股本调整。估值仅供参考。</p>}
    <Table><thead><tr>{!singleMultiple && <th scope="col">{dcf ? "权益成本（%）" : "调整系数"}</th>}<th scope="col">{ffo ? "P/FFO" : book ? "P/B" : dcf ? "永续增长率（%）" : "P/E"}</th><th scope="col">每股价值（{snapshot.source.currency}）</th></tr></thead>
      <tbody>{snapshot.sensitivity.map((row, index) => <tr key={index}>{!singleMultiple && <td>{dcf ? row.discount_percent : row.normalization_factor}</td>}<td>{ffo ? row.pffo_multiple : book ? row.pb_multiple : dcf ? row.terminal_percent : row.pe_multiple}</td><td>{row.per_share_value}</td></tr>)}</tbody></Table>
    {snapshot.warnings.length > 0 && <p>{snapshot.warnings.join(" · ")}</p>}
  </>;
}

function ArchivedScenario({ snapshot }: { snapshot: Snapshot }) {
  const { method, per_share_value, value_basis, source, assumptions, sensitivity, warnings } = snapshot;
  return <>
    <DescriptionList columns={2} items={[
      { label: "方法", value: methodTitle(method) },
      { label: "已保存的每股估值", value: `${per_share_value} ${source.currency}`, detail: valuationBases.get(value_basis) ?? value_basis },
      { label: "标的", value: source.instrument_id },
      { label: "已保存申报", value: source.accession ?? "不可用" },
    ]} />
    <p>该历史版本仅供查阅，当前版本不支持按原方法重新计算。</p>
    <Disclosure title="已保存的来源、假设及敏感性分析" variant="code">
      <pre>{displayJson({ source, assumptions, sensitivity, warnings })}</pre>
    </Disclosure>
  </>;
}

export function ValuationLedger({ subjectId, instrumentId }: { subjectId: string; instrumentId: string | null }) {
  if (!instrumentId?.startsWith("equity:US:")) return <Card kicker="假设日志" title="估值情景"><Empty>估值情景目前仅支持美国股票研究标的。</Empty></Card>;
  return <ValuationWorkspace key={`${subjectId}:${instrumentId}`} subjectId={subjectId} instrumentId={instrumentId} />;
}

function ValuationWorkspace({ subjectId, instrumentId }: { subjectId: string; instrumentId: string }) {
  const [history, setHistory] = useState<History | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyNonce, setHistoryNonce] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [method, setMethod] = useState<Method>("eps");
  const methodSpec = METHODS[method];
  const bookMethod = method === "bank" || method === "insurance" || method === "insurance_ex_aoci" ? METHODS[method].code : null;
  const usesBook = bookMethod !== null;
  const [dcf, setDcf] = useState(emptyDcf);
  const [book, setBook] = useState(emptyBook);
  const [source, setSource] = useState<SourceReceipt | null>(null);
  const [historical, setHistorical] = useState<HistoricalSelection>({ period_end: "", filings_through: "" });
  const [earlierThrough, setEarlierThrough] = useState("");
  const [comparison, setComparison] = useState<FilingComparison | null>(null);
  const [priceSessions, setPriceSessions] = useState<PriceSessions>({ start_session: "", end_session: "" });
  const [priceComparison, setPriceComparison] = useState<PriceComparison | null>(null);
  const [assumptions, setAssumptions] = useState<Assumptions>(emptyAssumptions);
  const [preview, setPreview] = useState<Snapshot | null>(null);
  const [prior, setPrior] = useState<SavedVersion | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [authorization, setAuthorization] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);
  const mutation = useRef<AbortController | null>(null);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const base = `/api/research/${encodeURIComponent(subjectId)}/valuation`;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; mutation.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setHistoryLoading(true); setHistoryError(null);
    void getJson(base, controller.signal).then((response) => {
      if (controller.signal.aborted || !active.current) return;
      const next = unpack<History>(response);
      if (!Array.isArray(next.items)) throw new Error("估值历史无效。");
      setHistory(next);
    }).catch(() => { if (!controller.signal.aborted && active.current) setHistoryError("估值历史无法读取。请重试以恢复覆盖范围。"); })
      .finally(() => { if (!controller.signal.aborted && active.current) setHistoryLoading(false); });
    return () => controller.abort();
  }, [base, historyNonce]);

  function clearApproval() { setPreview(null); setConfirmed(false); setAuthorization(""); attempt.current = null; setError(null); setMessage(null); }
  function edit(name: keyof Assumptions, value: string) { setAssumptions((current) => ({ ...current, [name]: value })); clearApproval(); }
  async function perform<T>(kind: string, path: string, body: unknown, apply: (value: T) => void) {
    if (mutation.current) return;
    const controller = new AbortController(); mutation.current = controller;
    setBusy(kind); setError(null); setMessage(null);
    try {
      const response = await sendJsonMethod(`${base}${path}`, "POST", body, controller.signal);
      if (active.current && !controller.signal.aborted) apply(unpack<T>(response));
    } catch (cause) {
      if (active.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "估值操作失败。");
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (active.current && !controller.signal.aborted) setBusy(null);
    }
  }
  function refreshSource(selection?: HistoricalSelection) {
    clearApproval(); setSource(null);
    const { purpose } = methodSpec;
    const body = purpose ? { ...selection, purpose } : selection ?? {};
    void perform<SourceReceipt>("source", "/source", body, (value) => {
      if (value.source.instrument_id !== instrumentId || Boolean(value.source.book_source) !== usesBook
        || Boolean(value.source.ffo_source) !== (method === "reit")) throw new Error("来源不匹配此标的和方法。");
      if (selection && (value.source.period_end !== selection.period_end || value.source.filings_through !== selection.filings_through)) {
        throw new Error("来源不匹配所选的财政年度和申报截止日。");
      }
      setSource(value);
    });
  }
  function compareFilings() {
    setComparison(null);
    const body = { period_end: historical.period_end, earlier_through: earlierThrough, later_through: historical.filings_through };
    void perform<FilingComparison>("comparison", "/compare-filings", body, value => {
      if (value.instrument_id !== instrumentId || value.period_end !== body.period_end
        || value.earlier?.filings_through !== body.earlier_through || value.later?.filings_through !== body.later_through
        || [value.earlier, value.later].some(side => side.source && (side.source.instrument_id !== instrumentId
          || side.source.period_end !== body.period_end || side.source.filings_through !== side.filings_through))) {
        throw new Error("该对比不匹配此证券、会计年度及申报截止日期。");
      }
      setComparison(value);
    });
  }
  function comparePrices() {
    setPriceComparison(null);
    void perform<PriceComparison>("prices", "/compare-prices", priceSessions, value => {
      if (value.instrument_id !== instrumentId || value.start_session !== priceSessions.start_session
        || value.end_session !== priceSessions.end_session) {
        throw new Error("价格对比与该证券及会话时段范围不匹配。");
      }
      setPriceComparison(value);
    });
  }
  const { business_model, rationale } = assumptions;
  const selectedAssumptions: Assumptions | DcfAssumptions | BookAssumptions | FfoAssumptions = method === "eps" ? assumptions
    : bookMethod ? { method: bookMethod, ...book, business_model, rationale }
      : method === "reit" ? { method: REIT_METHOD, pffo_multiple: book.pb_multiple, pffo_step: book.pb_step, business_model, rationale }
      : { method: DCF_METHOD, ...dcf, business_model, rationale };
  const hasMultiple = Boolean(rationale.trim() && bookFields.every(([key]) => book[key].trim()));
  const missingAoci = method === "insurance_ex_aoci" && source?.source.book_source?.accumulated_other_comprehensive_income == null;
  const complete = method === "eps" ? Object.values(assumptions).every(value => value.trim())
    : usesBook ? Boolean(source?.source.book_source && !missingAoci && hasMultiple && book.common_share_basis_confirmed)
      : method === "reit" ? Boolean(source?.source.ffo_source && hasMultiple)
      : Boolean(source?.cash_source && rationale.trim() && dcf.equity_cash_flow_assumptions_confirmed && dcfFields.every(([key]) => dcf[key].trim()));
  const supported = business_model === methodSpec.model;
  function calculate() {
    if (!source || !complete || !supported) return;
    clearApproval();
    void perform<Snapshot>("calculate", "/calculate", { source_token: source.source_token, assumptions: selectedAssumptions }, (value) => {
      if (value.source.instrument_id !== instrumentId || value.source.accession !== source.source.accession
        || value.source.period_end !== source.source.period_end || value.source.as_of !== source.source.as_of
        || value.method !== methodSpec.code) throw new Error("计算结果与所选数据源和方法不匹配。");
      setPreview(value);
    });
  }
  function save() {
    if (!preview || !source || !confirmed || !authorization.trim()) return;
    const body = { source_token: source.source_token, assumptions: selectedAssumptions, supersedes_version_id: prior?.version_id ?? null, authorization_note: authorization.trim(), confirmed: true };
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.payload !== fingerprint) attempt.current = { payload: fingerprint, key: crypto.randomUUID() };
    void perform<SavedVersion>("save", "/versions", { ...body, idempotency_key: attempt.current.key }, (value) => {
      setPrior(value); setConfirmed(false); setAuthorization(""); setPreview(null); attempt.current = null;
      setMessage("保存了一个不可变的估值版本。这并不表示投资判断或授权交易。");
      setHistoryNonce((value) => value + 1);
    });
  }
  function restore(version: SavedVersion) {
    if (version.snapshot.source.instrument_id !== instrumentId) { setError("保存的源与该证券不匹配。"); return; }
    const saved = version.snapshot.assumptions;
    setPrior(version); setSource(null); clearApproval();
    if ("pb_multiple" in saved) {
      setMethod(saved.method === BANK_METHOD ? "bank" : saved.method === INSURANCE_EX_AOCI_METHOD ? "insurance_ex_aoci" : "insurance");
      setBook({ pb_multiple: saved.pb_multiple, pb_step: saved.pb_step, common_share_basis_confirmed: false });
      setAssumptions({ ...emptyAssumptions(), business_model: saved.business_model, rationale: saved.rationale });
    } else if ("method" in saved && saved.method === REIT_METHOD) {
      setMethod("reit"); setBook({ pb_multiple: saved.pffo_multiple, pb_step: saved.pffo_step, common_share_basis_confirmed: false });
      setAssumptions({ ...emptyAssumptions(), business_model: saved.business_model, rationale: saved.rationale });
    } else if ("method" in saved) {
      setMethod("dcf"); setDcf({ growth_percent: saved.growth_percent, discount_percent: saved.discount_percent, terminal_percent: saved.terminal_percent, equity_cash_flow_assumptions_confirmed: false });
      setAssumptions({ ...emptyAssumptions(), business_model: saved.business_model, rationale: saved.rationale });
    } else { setMethod("eps"); setAssumptions({ ...saved }); }
    setMessage("恢复了用户假设。计算新版本前必须明确检索来源，保存的记录保持不变。");
  }

  return <Card kicker="假设日志" title="估值情景">
    <p>源事实、用户假设和计算情景仍相互独立。保存一个情景并不确认投资判断或决策。</p>
    <ErrorNote>{error}</ErrorNote>{message && <p role="status">{message}</p>}
    <Disclosure title="事实来源" defaultOpen>
      <Button variant="secondary" disabled={busy !== null} onClick={() => refreshSource()}>{busy === "source" ? "获取 SEC 来源中…" : methodSpec.sourceLabel}</Button>
      <Disclosure title="历史申报文件" variant="compact">
        <p>请选择一个会计年度结束日和一个已完成的 UTC 日期。后续申报可对同一期间以不同的股数基础进行重述。</p>
        <FormField label="财政年度结束日" required><Input type="date" required disabled={busy !== null} value={historical.period_end} onChange={event => { setHistorical({ ...historical, period_end: event.target.value }); setComparison(null); }} /></FormField>
        <FormField label="申报截止日（UTC）" required><Input type="date" required disabled={busy !== null} value={historical.filings_through} onChange={event => { setHistorical({ ...historical, filings_through: event.target.value }); setComparison(null); }} /></FormField>
        <Button disabled={busy !== null || !historical.period_end || !historical.filings_through || historical.period_end > historical.filings_through} onClick={() => refreshSource(historical)}>获取历史申报</Button>
        <Disclosure title="与前期申报对比" variant="compact">
          <FormField label="对比申报截止日（UTC）" required><Input type="date" required disabled={busy !== null}
            value={earlierThrough} onChange={event => { setEarlierThrough(event.target.value); setComparison(null); }} /></FormField>
          <Button disabled={busy !== null || !historical.period_end || !earlierThrough
            || earlierThrough < historical.period_end || earlierThrough >= historical.filings_through}
            onClick={compareFilings}>{busy === "comparison" ? "比对 SEC 申报文件…" : "比对申报截止日期"}</Button>
          {comparison && <CompareReportedFilings comparison={comparison} />}
        </Disclosure>
      </Disclosure>
      <Disclosure title="对比历史价格" variant="compact">
        <FormField label="前一交易会话" required><Input type="date" required disabled={busy !== null}
          value={priceSessions.start_session} onChange={event => { setPriceSessions({ ...priceSessions, start_session: event.target.value }); setPriceComparison(null); }} /></FormField>
        <FormField label="后续交易时段" required><Input type="date" required disabled={busy !== null}
          value={priceSessions.end_session} onChange={event => { setPriceSessions({ ...priceSessions, end_session: event.target.value }); setPriceComparison(null); }} /></FormField>
        <Button disabled={busy !== null || !priceSessions.start_session || !priceSessions.end_session
          || priceSessions.start_session >= priceSessions.end_session}
          onClick={comparePrices}>{busy === "prices" ? "价格对比…" : "比较价格"}</Button>
        {priceComparison && <CompareReportedPrices comparison={priceComparison} />}
      </Disclosure>
      {source ? <><SourceFacts source={source.source} /><p>来源回执即将过期 {formatDate(source.expires_at)}.</p></> : <Empty>无数据源加载。仅在请求时才进行检索。</Empty>}
    </Disclosure>
    <Disclosure title="用户假设" defaultOpen>
      <FormField label="估值方法"><Select value={method} disabled={busy !== null} onChange={event => {
        const next = event.target.value as typeof method;
        if (METHODS[next].purpose !== methodSpec.purpose) {
          setSource(null); setBook(emptyBook());
        }
        setMethod(next); clearApproval();
      }}>
        {Object.entries(METHODS).map(([id, entry]) => <option key={id} value={id}>{entry.title}</option>)}
      </Select></FormField>
      <FormField label="商业模式" required><Select required value={assumptions.business_model} disabled={busy !== null} onChange={(event) => edit("business_model", event.target.value)}>
        <option value="">选择商业模式</option><option value="operating_company">运营公司</option><option value="bank">银行</option><option value="insurance">保险</option><option value="reit">REIT</option><option value="other">其他</option>
      </Select></FormField>
      {business_model && !supported && <p role="status">使用该估值方法时，请将商业模式设为“{methodSpec.modelLabel}”。</p>}
      {method === "eps" && numericFields.map(([key, label]) => <FormField key={key} label={label} required><Input required inputMode="decimal" value={assumptions[key]} disabled={busy !== null} onChange={(event) => edit(key, event.target.value)} /></FormField>)}
      {method === "dcf" && <>
        {source && !source.cash_source && <ErrorNote>需使用同一份以美元披露的年报中的经营活动现金流、资本支出和期末股数。经营活动现金流扣除资本支出后须为正。</ErrorNote>}
        {source?.cash_source && <CashFlowFacts source={source.cash_source} />}
        {dcfFields.map(([key, label]) => <FormField key={key} label={label} required><Input required disabled={busy !== null} inputMode="decimal" value={dcf[key]} onChange={e => { setDcf({ ...dcf, [key]: e.target.value }); clearApproval(); }} /></FormField>)}
        <FormField label="股权现金流假设" required><Input required type="checkbox" disabled={busy !== null} checked={dcf.equity_cash_flow_assumptions_confirmed} onChange={e => { setDcf({ ...dcf, equity_cash_flow_assumptions_confirmed: e.target.checked }); clearApproval(); }} />
          我假设无净借款，普通股数量恒定，只有一个经济股类，且无优先股或少数股权益对这一现金流的影响。</FormField>
      </>}
      {(usesBook || method === "reit") && <>
        {source && missingAoci && <ErrorNote>该申报情形需单独披露其他综合收益（AOCI）金额。</ErrorNote>}
        {bookFields.map(([key, label]) => <FormField key={key} label={method === "reit" && key === "pb_multiple" ? "市价与 FFO 比率（P/FFO）" : label} required><Input required inputMode="decimal" value={book[key]} disabled={busy !== null} onChange={event => { setBook({ ...book, [key]: event.target.value }); clearApproval(); }} /></FormField>)}
        {usesBook && <FormField label="我确认普通股具有相同的经济权利。" required><Input required type="checkbox" checked={book.common_share_basis_confirmed} disabled={busy !== null} onChange={event => { setBook({ ...book, common_share_basis_confirmed: event.target.checked }); clearApproval(); }} /></FormField>}
      </>}
      <FormField label="假设理由" required><Textarea required value={assumptions.rationale} disabled={busy !== null} onChange={(event) => edit("rationale", event.target.value)} /></FormField>
      <Button disabled={busy !== null || !source || !complete || !supported} onClick={calculate}>{busy === "calculate" ? "计算中…" : "计算情景"}</Button>
    </Disclosure>
    <Disclosure title="计算情景" defaultOpen>
      {preview ? <ScenarioResult snapshot={preview} /> : <Empty>完善你的假设并计算以查看敏感性情景。</Empty>}
    </Disclosure>
    <Disclosure title="保存版本" defaultOpen>
      <p>{prior ? `新版本将完全取代旧版本 ${prior.version_id}.` : "未选择先前版本。将从保存的版本开始一条新链。"}</p>
      <FormField label="保存授权说明" required><Textarea required value={authorization} disabled={busy !== null || !preview} onChange={(event) => { setAuthorization(event.target.value); setConfirmed(false); attempt.current = null; }} /></FormField>
      <FormField label="我已复核了这些来源事实、假设和情景，现授权保存此版本。" required><Input type="checkbox" required checked={confirmed} disabled={busy !== null || !preview} onChange={(event) => setConfirmed(event.target.checked)} /></FormField>
      <Button disabled={busy !== null || !preview || !confirmed || !authorization.trim()} onClick={save}>{busy === "save" ? "保存版本…" : "保存估值版本"}</Button>
    </Disclosure>
    <Disclosure title="保存的历史记录" defaultOpen>
      <Button variant="secondary" disabled={historyLoading || busy !== null} onClick={() => setHistoryNonce((value) => value + 1)}>刷新历史</Button>
      <ErrorNote>{historyError}</ErrorNote>{historyLoading && <p role="status">阅读已保存的版本…</p>}
      {history?.items.length === 0 && <Empty>无保存的估值版本。</Empty>}
      {history?.items.map((version) => <Disclosure key={version.version_id} title={formatDate(version.created_at)} description={version.version_id}>
        <Badge value={version.version_id === prior?.version_id ? "SELECTED" : "SAVED"} />
        <p>取代： {version.supersedes_version_id ?? "无"}</p>
        {supportedMethod(version.snapshot.method) ? <>
          <SourceFacts source={version.snapshot.source} />
          <DescriptionList columns={2} items={Object.entries(version.snapshot.assumptions).map(([label, value]) => ({ label: `USER · ${label}`, value: String(value) }))} />
          <ScenarioResult snapshot={version.snapshot} />
          <Button variant="secondary" disabled={busy !== null} onClick={() => restore(version)}>从本版本恢复假设</Button>
        </> : <ArchivedScenario snapshot={version.snapshot} />}
      </Disclosure>)}
    </Disclosure>
  </Card>;
}
