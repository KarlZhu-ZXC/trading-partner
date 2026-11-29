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
  eps: { code: "normalized_diluted_eps_pe_v1", title: "Normalized EPS × P/E", model: "operating_company", modelLabel: "Operating Company", purpose: null, sourceLabel: "Retrieve SEC Annual EPS" },
  dcf: { code: DCF_METHOD, title: "Five-Year Discounted Equity Cash Flow", model: "operating_company", modelLabel: "Operating Company", purpose: null, sourceLabel: "Retrieve SEC Annual EPS" },
  bank: { code: BANK_METHOD, title: "Bank Common Book × P/B", model: "bank", modelLabel: "Bank", purpose: "bank_book", sourceLabel: "Retrieve SEC Common Book" },
  insurance: { code: INSURANCE_METHOD, title: "Insurance Common Book × P/B", model: "insurance", modelLabel: "Insurance", purpose: "insurance_book", sourceLabel: "Retrieve SEC Common Book" },
  insurance_ex_aoci: { code: INSURANCE_EX_AOCI_METHOD, title: "Insurance Common Book Excluding AOCI × P/B", model: "insurance", modelLabel: "Insurance", purpose: "insurance_book", sourceLabel: "Retrieve SEC Common Book" },
  reit: { code: REIT_METHOD, title: "REIT Reported FFO × P/FFO", model: "reit", modelLabel: "REIT", purpose: "reit_ffo", sourceLabel: "Retrieve SEC Annual FFO" },
} as const;
type Method = keyof typeof METHODS;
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
const dcfFields = [["growth_percent", "Annual Growth (%)"], ["discount_percent", "Cost of Equity (%)"], ["terminal_percent", "Terminal Growth (%)"]] as const;
const emptyDcf = () => ({ growth_percent: "", discount_percent: "", terminal_percent: "", equity_cash_flow_assumptions_confirmed: false });
const emptyBook = () => ({ pb_multiple: "", pb_step: "", common_share_basis_confirmed: false });
const bookFields = [["pb_multiple", "Price-to-Book Multiple"], ["pb_step", "Multiple Sensitivity Step"]] as const;
const numericFields = [
  ["normalization_factor", "EPS Normalization Factor"], ["normalization_step", "Normalization Sensitivity Step"],
  ["pe_multiple", "P/E Multiple"], ["pe_step", "P/E Sensitivity Step"],
] as const;

function unpack<T>(response: unknown): T {
  const value = (response as { data?: T } | null)?.data;
  if (value == null) throw new Error("The response did not contain valuation data.");
  return value;
}

function capitalSpendingLabel(source: CashSource) {
  if (source.capital_expenditure_concept === "us-gaap:PaymentsToAcquireProductiveAssets") return "Productive asset purchases (including reported intangibles)";
  if (!source.capital_expenditure_concept || source.capital_expenditure_concept === "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment") return "Property, plant and equipment purchases";
  return "Reported capital spending";
}

function CashFlowFacts({ source }: { source: CashSource }) {
  return <DescriptionList columns={2} items={[
    { label: "Reported Operating Cash", value: `${source.operating_cash_flow} USD` },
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
  const scaleLabel = { "1": "", "1000": "thousand ", "1000000": "million " } as Record<string, string>;
  const ffoScale = scaleLabel[ffo?.ffo_reported_multiplier ?? ""];
  const shareScale = scaleLabel[ffo?.shares_reported_multiplier ?? ""];
  const preferredExhibit = book?.preferred_stock_evidence_url;
  const verifiedExhibit = preferredExhibit?.match(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/(\d{18})\/[a-zA-Z0-9_.-]+\.htm$/);
  const preferredSource = verifiedExhibit && verifiedExhibit[1] === source.accession.replaceAll("-", "")
    ? <TextLink href={preferredExhibit!} target="_blank" rel="noreferrer">{book?.preferred_stock_concept ?? "SEC Exhibit"}</TextLink>
    : book?.preferred_stock_concept;
  return <DescriptionList columns={2} items={[
    ...(book ? [
      { label: "Parent Stockholders’ Equity", value: `${formatDecimal(book.parent_stockholders_equity)} USD` },
      { label: "Preferred Stock Carrying Amount", value: `${formatDecimal(book.preferred_stock_carrying_amount)} USD`, detail: preferredSource },
      { label: "Period-End Common Shares", value: formatDecimal(book.common_shares_outstanding) },
      ...(book.accumulated_other_comprehensive_income == null ? [] : [{ label: "Accumulated Other Comprehensive Income (Loss)", value: `${formatDecimal(book.accumulated_other_comprehensive_income)} USD`, detail: "Included in reported parent equity" }]),
    ] : ffo ? [
      {
        label: shareAndUnitBasis ? "Reported Diluted FFO per Share and Unit" : "Reported Diluted FFO per Common Share",
        value: `${ffo.ffo_per_diluted_common_share} USD`,
        detail: <><TextLink href={ffo.document_url} target="_blank" rel="noreferrer">SEC Annual Report</TextLink>
          {ffo.ffo_exhibit_url && <> · <TextLink href={ffo.ffo_exhibit_url} target="_blank" rel="noreferrer">SEC Earnings Exhibit</TextLink>
            {ffo.ffo_exhibit_accession && ` · ${ffo.ffo_exhibit_accession}`}
            {ffo.ffo_exhibit_accepted_at && ` · Accepted ${ffo.ffo_exhibit_accepted_at}`}</>}</>,
      },
      ...(ffo.diluted_ffo_reported && ffoScale !== undefined
        ? [{ label: "FFO Reconciliation Amount", value: `${ffo.diluted_ffo_reported} ${ffoScale}USD`,
          detail: ffo.reported_input_precision === "rounded_millions" ? "Reconciliation amount and weighted average shares are rounded to millions."
            : shareAndUnitBasis && ffo.ffo_before_dilution_reported && ffo.ffo_add_back_reported
            ? `${ffo.ffo_before_dilution_reported} before dilution + ${ffo.ffo_add_back_reported} ${ffo.dilution_basis === "assumed_share_settled_put" ? "Teraco minority FFO" : "Series E preferred distributions"}`
            : ffo.operating_unit_ffo_reported ? `Includes ${ffo.operating_unit_ffo_reported} thousand USD from exchangeable operating partnership units` : undefined }] : []),
      ...(ffo.diluted_common_shares_reported && shareScale !== undefined
        ? [{
          label: shareAndUnitBasis ? "Weighted Average Diluted Shares and Units" : "Weighted Average Diluted Shares",
          value: `${ffo.diluted_common_shares_reported} ${shareScale}${shareAndUnitBasis ? "shares and units" : "shares"}`,
          detail: shareAndUnitBasis && ffo.basic_shares_and_units_reported && ffo.dilutive_shares_and_units_reported
            ? `${ffo.basic_shares_and_units_reported} basic + ${ffo.dilutive_shares_and_units_reported} dilutive`
            : ffo.dilution_basis === "if_converted_preferred_shares" ? "Assumes conversion of the dilutive preferred shares" : undefined,
        }] : []),
    ] : [{ label: "Annual Diluted EPS", value: `${source.eps_diluted} ${source.currency}`, detail: `${source.unit} · ${source.share_basis}` }]),
    { label: "Reporting Period", value: `${source.period_start} → ${source.period_end}` },
    { label: "Filing", value: `${source.filing_form} · ${source.filed_at}`, detail: source.accession },
    { label: "Filing Cutoff", value: source.filings_through ? `${source.filings_through} (UTC)` : formatDate(source.as_of), detail: source.source },
    ...(!book && !ffo ? [{ label: "Reported Shares", value: source.shares_outstanding ?? "Unavailable", detail: source.shares_period_end ?? "No share-count date" }] : []),
    { label: "Source Limitations", value: source.warning_codes.join(" · ") || "No additional source warnings" },
  ]} />;
}

function CompareReportedFilings({ comparison }: { comparison: FilingComparison }) {
  const { earlier, later } = comparison;
  const split = comparison.share_basis === "DOCUMENTED_SPLIT" ? comparison.split_evidence : null;
  const trading = split?.trading_basis;
  const fields: { label: string; value: (source: Source) => string | null | undefined }[] = [
    { label: "Accession", value: source => source.accession },
    { label: "Form and Visible By", value: source => `${source.filing_form} · ${source.filed_at}` },
    { label: "Reported Period", value: source => `${source.period_start} → ${source.period_end}` },
    { label: "Diluted EPS (USD per Share)", value: source => source.eps_diluted },
    { label: "Period-End Shares", value: source => source.shares_outstanding },
    { label: "Net Income (USD)", value: source => source.net_income },
    { label: "Source Warnings", value: source => source.warning_codes.join(" · ") || "None reported" },
  ];
  return <section aria-label="Historical Filing Comparison">
    {split ? <>
      <p>The filings agree within reported rounding after the issuer’s {split.new_shares}-for-{split.old_shares} split. The table shows each filing’s original values.</p>
      <DescriptionList columns={2} items={[
        { label: "Issuer’s Split Period", value: split.first_possible_date === split.last_possible_date ? split.first_possible_date : `${split.first_possible_date} to ${split.last_possible_date}`, detail: "Financial statement disclosure date range" },
        { label: "SEC XBRL Evidence", value: <>
          <TextLink href={split.original_xbrl_url} target="_blank" rel="noreferrer">Earlier filing</TextLink>{" · "}
          <TextLink href={split.restated_xbrl_url} target="_blank" rel="noreferrer">Later filing</TextLink>
        </> },
      ]} />
      {trading ? <Disclosure title="Split-Day Price Basis" variant="compact">
        <DescriptionList columns={2} items={[
          { label: "Last Pre-Split Close", value: `${formatDecimal(trading.pre_split_close_as_traded, 6)} USD`, detail: trading.last_pre_split_session },
          { label: "Pre-Split Close in New Share Units", value: `${formatDecimal(trading.pre_split_close_on_new_basis, 6)} USD` },
          { label: "First Post-Split Close", value: `${formatDecimal(trading.post_split_close_as_traded, 6)} USD`, detail: trading.first_post_split_session },
          { label: "Price and Action Source", value: `${trading.source} · ${trading.source_reports.join(" · ")}`, detail: formatDate(trading.retrieved_at) },
        ]} />
      </Disclosure> : <p>Split-day market prices could not be verified.</p>}
    </> : <p>{comparison.share_basis === "SAME_REPORTED_FILING" ? "Both cutoffs returned the same reported filing."
      : comparison.share_basis === "UNVERIFIED" ? "Share basis across these reports is unverified. Values are shown on each filing’s reported basis."
      : "The comparison requires an eligible SEC filing at each cutoff."}</p>}
    <Table>
      <thead><tr><th scope="col">Reported Fact</th><th scope="col">{earlier.filings_through} (UTC)</th><th scope="col">{later.filings_through} (UTC)</th></tr></thead>
      <tbody>{fields.map(field => <tr key={field.label}><th scope="row">{field.label}</th>
        {[earlier, later].map(side => <td key={side.filings_through}>{(side.source && field.value(side.source)) ?? "Unavailable"}</td>)}
      </tr>)}</tbody>
    </Table>
  </section>;
}

function CompareReportedPrices({ comparison }: { comparison: PriceComparison }) {
  const price = (value: string | null) => value === null ? "Unavailable" : `${formatDecimal(value, 6)} ${comparison.currency}`;
  return <section aria-label="Historical Price Comparison">
    {comparison.status === "SOURCE_DISAGREEMENT" && <p>The split reports disagree in this interval. The converted close is unavailable.</p>}
    {comparison.status === "PRICE_UNAVAILABLE" && <p>At least one original session close is unavailable.</p>}
    <DescriptionList columns={2} items={[
      { label: "Earlier Raw Close", value: price(comparison.original_close), detail: comparison.start_session },
      { label: "Later Raw Close", value: price(comparison.comparison_close), detail: comparison.end_session },
      { label: "Earlier Close in Later Share Units", value: price(comparison.close_on_end_share_basis) },
      { label: "Cumulative Split Ratio", value: comparison.cumulative_new_shares === null ? "Unverified" : `${comparison.cumulative_new_shares}-for-${comparison.cumulative_old_shares}` },
    ]} />
    {comparison.events.length ? <Table>
      <thead><tr><th scope="col">Trading Date</th><th scope="col">OpenD Share Units</th><th scope="col">Alpha Vantage Factor</th><th scope="col">Evidence</th></tr></thead>
      <tbody>{comparison.events.map(event => <tr key={event.session}>
        <th scope="row">{event.session}</th>
        <td>{event.shares_after === null ? "Unavailable" : `${event.shares_after}-for-${event.shares_before}`}</td>
        <td>{event.independent_factor ?? "Unavailable"}</td>
        <td>{event.verified ? "Agrees" : "Unverified"}</td>
      </tr>)}</tbody>
    </Table> : <p>Both reports list no splits between the selected sessions.</p>}
    <p>{comparison.price_source} · {comparison.price_reports.join(" · ")} · {formatDate(comparison.price_retrieved_at)}<br />
      Alpha Vantage · SPLITS · {formatDate(comparison.independent_retrieved_at)}</p>
  </section>;
}

function ScenarioResult({ snapshot }: { snapshot: Snapshot }) {
  const dcf = snapshot.method === DCF_METHOD;
  const excludesAoci = snapshot.method === INSURANCE_EX_AOCI_METHOD;
  const book = snapshot.method === BANK_METHOD || snapshot.method === INSURANCE_METHOD || excludesAoci;
  const ffo = snapshot.method === REIT_METHOD;
  const ffoUnit = hasShareAndUnitBasis(snapshot.source) ? "Share and Unit" : "Common Share";
  const singleMultiple = book || ffo;
  return <>
    <DescriptionList columns={2} items={[
      { label: "Method", value: snapshot.method },
      { label: ffo ? `Diluted FFO per ${ffoUnit}` : excludesAoci ? "Common Book per Share Excluding AOCI" : book ? "Common Book Value per Share" : dcf ? "Starting Cash Flow per Share" : "Normalized EPS", value: `${ffo ? snapshot.reported_ffo_per_share : book ? snapshot.common_book_per_share : dcf ? snapshot.starting_cash_per_share : snapshot.normalized_eps} ${snapshot.source.currency}` },
      { label: "Scenario Value per Share", value: `${snapshot.per_share_value} ${snapshot.source.currency}`, detail: snapshot.value_basis },
      { label: "Enterprise / Aggregate Equity Value", value: "Not calculated" },
    ]} />
    {singleMultiple ? <p>{ffo ? `Issuer-reported diluted FFO per ${ffoUnit.toLowerCase()} multiplied by your selected P/FFO multiple.` : "Common book value per share multiplied by your selected P/B multiple."}</p>
      : dcf ? <>{snapshot.cash_source && <CashFlowFacts source={snapshot.cash_source} />}<p>Five projected annual cash flows per share: {snapshot.annual_cash_per_share?.join(" · ")} USD. Terminal value grows from year five. Sensitivity varies discount and terminal growth by one percentage point.</p></>
      : <p>Annual diluted EPS × your normalization factor × your P/E. As-reported share basis; no current-share adjustment or investment recommendation.</p>}
    <Table><thead><tr>{!singleMultiple && <th scope="col">{dcf ? "Cost of Equity (%)" : "Normalization"}</th>}<th scope="col">{ffo ? "P/FFO" : book ? "P/B" : dcf ? "Terminal Growth (%)" : "P/E"}</th><th scope="col">Value / Share ({snapshot.source.currency})</th></tr></thead>
      <tbody>{snapshot.sensitivity.map((row, index) => <tr key={index}>{!singleMultiple && <td>{dcf ? row.discount_percent : row.normalization_factor}</td>}<td>{ffo ? row.pffo_multiple : book ? row.pb_multiple : dcf ? row.terminal_percent : row.pe_multiple}</td><td>{row.per_share_value}</td></tr>)}</tbody></Table>
    {snapshot.warnings.length > 0 && <p>{snapshot.warnings.join(" · ")}</p>}
  </>;
}

function ArchivedScenario({ snapshot }: { snapshot: Snapshot }) {
  const { method, per_share_value, value_basis, source, assumptions, sensitivity, warnings } = snapshot;
  return <>
    <DescriptionList columns={2} items={[
      { label: "Method", value: method },
      { label: "Saved Value per Share", value: `${per_share_value} ${source.currency}`, detail: value_basis },
      { label: "Instrument", value: source.instrument_id },
      { label: "Saved Filing", value: source.accession ?? "Unavailable" },
    ]} />
    <p>This version is available for reading. Its calculation method is unavailable in this release.</p>
    <Disclosure title="Saved Source, Assumptions & Sensitivity" variant="code">
      <pre>{displayJson({ source, assumptions, sensitivity, warnings })}</pre>
    </Disclosure>
  </>;
}

export function ValuationLedger({ subjectId, instrumentId }: { subjectId: string; instrumentId: string | null }) {
  if (!instrumentId?.startsWith("equity:US:")) return <Card kicker="ASSUMPTION LEDGER" title="Valuation Scenarios"><Empty>Valuation scenarios currently support US stock Research Subjects only.</Empty></Card>;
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
      if (!Array.isArray(next.items)) throw new Error("Invalid valuation history.");
      setHistory(next);
    }).catch(() => { if (!controller.signal.aborted && active.current) setHistoryError("Valuation history could not be read. Retry to restore coverage."); })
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
      if (active.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Valuation operation failed.");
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
        || Boolean(value.source.ffo_source) !== (method === "reit")) throw new Error("Source does not match this Instrument and method.");
      if (selection && (value.source.period_end !== selection.period_end || value.source.filings_through !== selection.filings_through)) {
        throw new Error("Source does not match the selected fiscal year and filing cutoff.");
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
        throw new Error("The comparison does not match this Instrument, fiscal year and filing cutoffs.");
      }
      setComparison(value);
    });
  }
  function comparePrices() {
    setPriceComparison(null);
    void perform<PriceComparison>("prices", "/compare-prices", priceSessions, value => {
      if (value.instrument_id !== instrumentId || value.start_session !== priceSessions.start_session
        || value.end_session !== priceSessions.end_session) {
        throw new Error("The price comparison does not match this Instrument and session range.");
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
        || value.method !== methodSpec.code) throw new Error("Calculation does not match the selected source and method.");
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
      setMessage("Saved an immutable valuation version. This does not confirm a judgment or authorize a trade.");
      setHistoryNonce((value) => value + 1);
    });
  }
  function restore(version: SavedVersion) {
    if (version.snapshot.source.instrument_id !== instrumentId) { setError("Saved source does not match this Instrument."); return; }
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
    setMessage("Restored user assumptions. Retrieve a source explicitly before calculating a new version; the saved record remains unchanged.");
  }

  return <Card kicker="ASSUMPTION LEDGER" title="Valuation Scenarios">
    <p>Source facts, USER assumptions and calculated scenarios remain separate. Saving a scenario does not confirm a Thesis or Decision.</p>
    <ErrorNote>{error}</ErrorNote>{message && <p role="status">{message}</p>}
    <Disclosure title="Source Facts" defaultOpen>
      <Button variant="secondary" disabled={busy !== null} onClick={() => refreshSource()}>{busy === "source" ? "Retrieving SEC Source…" : methodSpec.sourceLabel}</Button>
      <Disclosure title="Historical Filing" variant="compact">
        <p>Choose a fiscal year end and a completed UTC date. A later filing can restate the same period on a different share basis.</p>
        <FormField label="Fiscal Year End" required><Input type="date" required disabled={busy !== null} value={historical.period_end} onChange={event => { setHistorical({ ...historical, period_end: event.target.value }); setComparison(null); }} /></FormField>
        <FormField label="Filings Through (UTC)" required><Input type="date" required disabled={busy !== null} value={historical.filings_through} onChange={event => { setHistorical({ ...historical, filings_through: event.target.value }); setComparison(null); }} /></FormField>
        <Button disabled={busy !== null || !historical.period_end || !historical.filings_through || historical.period_end > historical.filings_through} onClick={() => refreshSource(historical)}>Retrieve Historical Filing</Button>
        <Disclosure title="Compare With Earlier Filing" variant="compact">
          <FormField label="Earlier Filings Through (UTC)" required><Input type="date" required disabled={busy !== null}
            value={earlierThrough} onChange={event => { setEarlierThrough(event.target.value); setComparison(null); }} /></FormField>
          <Button disabled={busy !== null || !historical.period_end || !earlierThrough
            || earlierThrough < historical.period_end || earlierThrough >= historical.filings_through}
            onClick={compareFilings}>{busy === "comparison" ? "Comparing SEC Filings…" : "Compare Filing Cutoffs"}</Button>
          {comparison && <CompareReportedFilings comparison={comparison} />}
        </Disclosure>
      </Disclosure>
      <Disclosure title="Compare Historical Prices" variant="compact">
        <FormField label="Earlier Trading Session" required><Input type="date" required disabled={busy !== null}
          value={priceSessions.start_session} onChange={event => { setPriceSessions({ ...priceSessions, start_session: event.target.value }); setPriceComparison(null); }} /></FormField>
        <FormField label="Later Trading Session" required><Input type="date" required disabled={busy !== null}
          value={priceSessions.end_session} onChange={event => { setPriceSessions({ ...priceSessions, end_session: event.target.value }); setPriceComparison(null); }} /></FormField>
        <Button disabled={busy !== null || !priceSessions.start_session || !priceSessions.end_session
          || priceSessions.start_session >= priceSessions.end_session}
          onClick={comparePrices}>{busy === "prices" ? "Comparing Prices…" : "Compare Prices"}</Button>
        {priceComparison && <CompareReportedPrices comparison={priceComparison} />}
      </Disclosure>
      {source ? <><SourceFacts source={source.source} /><p>Source receipt expires {formatDate(source.expires_at)}.</p></> : <Empty>No source loaded. Retrieval occurs only when requested.</Empty>}
    </Disclosure>
    <Disclosure title="USER Assumptions" defaultOpen>
      <FormField label="Valuation Method"><Select value={method} disabled={busy !== null} onChange={event => {
        const next = event.target.value as typeof method;
        if (METHODS[next].purpose !== methodSpec.purpose) {
          setSource(null); setBook(emptyBook());
        }
        setMethod(next); clearApproval();
      }}>
        {Object.entries(METHODS).map(([id, entry]) => <option key={id} value={id}>{entry.title}</option>)}
      </Select></FormField>
      <FormField label="Business Model" required><Select required value={assumptions.business_model} disabled={busy !== null} onChange={(event) => edit("business_model", event.target.value)}>
        <option value="">Choose business model</option><option value="operating_company">Operating Company</option><option value="bank">Bank</option><option value="insurance">Insurance</option><option value="reit">REIT</option><option value="other">Other</option>
      </Select></FormField>
      {business_model && !supported && <p role="status">Select {methodSpec.modelLabel} for this method.</p>}
      {method === "eps" && numericFields.map(([key, label]) => <FormField key={key} label={label} required><Input required inputMode="decimal" value={assumptions[key]} disabled={busy !== null} onChange={(event) => edit(key, event.target.value)} /></FormField>)}
      {method === "dcf" && <>
        {source && !source.cash_source && <ErrorNote>Positive operating cash after capital spending and fiscal year-end shares from the same USD filing are required.</ErrorNote>}
        {source?.cash_source && <CashFlowFacts source={source.cash_source} />}
        {dcfFields.map(([key, label]) => <FormField key={key} label={label} required><Input required disabled={busy !== null} inputMode="decimal" value={dcf[key]} onChange={e => { setDcf({ ...dcf, [key]: e.target.value }); clearApproval(); }} /></FormField>)}
        <FormField label="Equity Cash Flow Assumptions" required><Input required type="checkbox" disabled={busy !== null} checked={dcf.equity_cash_flow_assumptions_confirmed} onChange={e => { setDcf({ ...dcf, equity_cash_flow_assumptions_confirmed: e.target.checked }); clearApproval(); }} />
          I assume zero net borrowing, constant common shares, one economic share class and no preferred or noncontrolling claims on this cash flow.</FormField>
      </>}
      {(usesBook || method === "reit") && <>
        {source && missingAoci && <ErrorNote>The filing needs a separately reported AOCI amount for this scenario.</ErrorNote>}
        {bookFields.map(([key, label]) => <FormField key={key} label={method === "reit" && key === "pb_multiple" ? "Price-to-FFO Multiple" : label} required><Input required inputMode="decimal" value={book[key]} disabled={busy !== null} onChange={event => { setBook({ ...book, [key]: event.target.value }); clearApproval(); }} /></FormField>)}
        {usesBook && <FormField label="I confirm the common shares have the same economic rights." required><Input required type="checkbox" checked={book.common_share_basis_confirmed} disabled={busy !== null} onChange={event => { setBook({ ...book, common_share_basis_confirmed: event.target.checked }); clearApproval(); }} /></FormField>}
      </>}
      <FormField label="Assumption Rationale" required><Textarea required value={assumptions.rationale} disabled={busy !== null} onChange={(event) => edit("rationale", event.target.value)} /></FormField>
      <Button disabled={busy !== null || !source || !complete || !supported} onClick={calculate}>{busy === "calculate" ? "Calculating…" : "Calculate Scenarios"}</Button>
    </Disclosure>
    <Disclosure title="Computed Scenarios" defaultOpen>
      {preview ? <ScenarioResult snapshot={preview} /> : <Empty>Complete your assumptions and calculate to inspect the sensitivity scenarios.</Empty>}
    </Disclosure>
    <Disclosure title="Save a Version" defaultOpen>
      <p>{prior ? `New version will supersede exactly ${prior.version_id}.` : "No prior version selected. The saved version will start a new chain."}</p>
      <FormField label="Save Authorization Note" required><Textarea required value={authorization} disabled={busy !== null || !preview} onChange={(event) => { setAuthorization(event.target.value); setConfirmed(false); attempt.current = null; }} /></FormField>
      <FormField label="I reviewed these source facts, assumptions and scenarios and authorize saving this version." required><Input type="checkbox" required checked={confirmed} disabled={busy !== null || !preview} onChange={(event) => setConfirmed(event.target.checked)} /></FormField>
      <Button disabled={busy !== null || !preview || !confirmed || !authorization.trim()} onClick={save}>{busy === "save" ? "Saving Version…" : "Save Valuation Version"}</Button>
    </Disclosure>
    <Disclosure title="Saved History" defaultOpen>
      <Button variant="secondary" disabled={historyLoading || busy !== null} onClick={() => setHistoryNonce((value) => value + 1)}>Refresh History</Button>
      <ErrorNote>{historyError}</ErrorNote>{historyLoading && <p role="status">Reading saved versions…</p>}
      {history?.items.length === 0 && <Empty>No saved valuation versions.</Empty>}
      {history?.items.map((version) => <Disclosure key={version.version_id} title={formatDate(version.created_at)} description={version.version_id}>
        <Badge value={version.version_id === prior?.version_id ? "SELECTED" : "SAVED"} />
        <p>Supersedes: {version.supersedes_version_id ?? "None"}</p>
        {supportedMethod(version.snapshot.method) ? <>
          <SourceFacts source={version.snapshot.source} />
          <DescriptionList columns={2} items={Object.entries(version.snapshot.assumptions).map(([label, value]) => ({ label: `USER · ${label}`, value: String(value) }))} />
          <ScenarioResult snapshot={version.snapshot} />
          <Button variant="secondary" disabled={busy !== null} onClick={() => restore(version)}>Restore Assumptions From This Version</Button>
        </> : <ArchivedScenario snapshot={version.snapshot} />}
      </Disclosure>)}
    </Disclosure>
  </Card>;
}
