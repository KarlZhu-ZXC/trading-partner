import { displayCode } from "../lib/display-code";
import { useState } from "react";
import { coveredReturnWindow, windowValuations } from "../lib/covered-return-window";
import { historicalTime } from "../lib/historical-trade-plan";
import { DescriptionList, Disclosure, Paginator } from "./ui";
import { ReferenceAccountReturns } from "./reference-account-returns";
import { CoveredTransferEvidence } from "./covered-transfer-evidence";
import { referenceCurrencies } from "../lib/reference-returns";

export function CoveredAccountReturns({ series, percent }: {
  series: Record<string, unknown>; percent: (value: unknown) => string;
}) {
  const [openLedger, setOpenLedger] = useState(false);
  const [pageOffset, setPageOffset] = useState(0);
  const window = coveredReturnWindow(series);
  if (!window) return null;
  const points = openLedger ? windowValuations(series, window)?.points ?? [] : [];
  const offset = pageOffset < points.length ? pageOffset : 0;
  const shorter = historicalTime(window.period_start) !== historicalTime(series.period_start)
    || historicalTime(window.period_end) !== historicalTime(series.period_end);
  const display = (v: string | null) => v === null ? "无法计算" : percent(v);
  const transferFree = window.transfer_free_return;
  const uncertainCash = window.warning_codes.includes("EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED");
  return <section aria-label="可核对区间收益">
    {shorter && <>
      <h4>可核对区间收益</h4>
      <p>{window.period_start} → {window.period_end} · {String(series.currency)}</p>
      <DescriptionList items={[
        { label: "区间时间加权收益", value: display(window.twr) },
        { label: "年化资金加权收益（XIRR）", value: display(window.xirr) },
        { label: "按已存估值计算的最大回撤", value: display(window.maximum_drawdown) },
      ]} />
    </>}
    {transferFree && <section aria-label="未见转账的可核对区间">
      <h4>未见转账的可核对区间</h4>
      <p>{transferFree.period_start} → {transferFree.period_end} · {String(series.currency)}</p>
      <DescriptionList items={[
        { label: "该区间时间加权收益", value: display(transferFree.twr) },
        { label: "估值时点", value: transferFree.valuation_count },
      ]} />
      <Disclosure title="查看该区间来源" variant="compact">
        <DescriptionList items={[
          { label: "起止快照", value: `${transferFree.opening_snapshot_id} → ${transferFree.closing_snapshot_id}` },
          { label: "转账覆盖回执", value: transferFree.coverage_receipt_ids.join("、") },
        ]} />
        <CoveredTransferEvidence key={transferFree.window_id} series={series} transferFree
          window={{ ...transferFree, external_flow_ids: [], transfers: [] }} />
      </Disclosure>
    </section>}
    <Disclosure title="查看收益计算依据" variant="compact">
      {shorter && <p>请求区间 {String(series.period_start)} → {String(series.period_end)}。上列可核对区间以外的日期未计入该段收益。</p>}
      <p>最近一段连续可核对的估值覆盖 {window.valuation_count} 个时点。转账覆盖来自同一账户的已保存回执。</p>
      {window.warning_codes.includes("TWR_CASH_FLOW_BOUNDARY_MISSING") && <p>转账时缺少对应估值，时间加权收益和基于它的回撤无法计算。</p>}
      {window.warning_codes.some(code => code.endsWith("TRANSFER_ORDER_UNVERIFIED")) && <p>转账和估值处于同一读取时点，两者入账先后未知。</p>}
      {window.warning_codes.includes("EXTERNAL_FLOW_VALUE_UNAVAILABLE") && <p>转账缺少估值币种下的金额。</p>}
      {uncertainCash && <p>区间内有资金归属未核实的现金流水，整段收益保留未知。</p>}
      <DescriptionList items={[
        { label: "期初券商净资产", value: `${window.opening_equity} ${String(series.currency)}` },
        { label: "期末券商净资产", value: `${window.closing_equity} ${String(series.currency)}` },
        { label: "起止快照", value: `${window.opening_snapshot_id} → ${window.closing_snapshot_id}` },
        { label: "核对区间", value: `${window.period_start} → ${window.period_end}` },
        { label: "转账覆盖回执", value: window.coverage_receipt_ids.join("、") },
        { label: "区间转账", value: window.external_flow_ids.length ? `${window.external_flow_ids.length} 笔` : uncertainCash ? "外部现金流待核实" : "已核对覆盖，未见转账记录" },
      ]} />
      {window.warning_codes.includes("XIRR_MULTIPLE_ROOTS") && <p>这组现金流对应多个年化收益率，无法确定唯一的 XIRR。</p>}
      {window.warning_codes.includes("XIRR_NON_CONVERGENT") && <p>无法数值验证唯一的 XIRR。</p>}
      <Disclosure title="逐期核对净值与转账" variant="compact" onToggle={setOpenLedger}>
        {openLedger && <>
          <p>{displayCode(series.provider)} · {String(series.account_ref)} · {String(series.currency)}。各期从上个估值之后算起，含本期末。</p>
          <ol start={offset + 1}>{points.slice(offset, offset + 20).map((point, i) => <li key={point.source_snapshot_id}>
            {point.valuation_at} · 净值 {point.equity_value} · {point.source_snapshot_id}
            {offset + i > 0 ? <> · 自上期转账 {point.net_external_cash_flow_since_previous ?? "未知"}
              {Array.isArray(point.external_flow_ids) && point.external_flow_ids.length > 0 && <> · {point.external_flow_ids.join("、")}</>}
            </> : " · 期初估值"}
          </li>)}</ol>
          {points.length > 20 && <Paginator offset={offset} step={20} hasMore={offset + 20 < points.length}
            onOffsetChange={setPageOffset} summary={`${offset + 1}–${Math.min(offset + 20, points.length)} / ${points.length}`} />}
        </>}
      </Disclosure>
      <CoveredTransferEvidence key={window.window_id} series={series} window={window} />
      {window.recorded_flow_difference_count > 0 && <>
        <p>{window.recorded_flow_difference_count} 个估值时点的旧转账小计与流水核对值有差异。本次收益采用流水。</p>
        <ul aria-label="历史转账小计差异">{window.recorded_flow_differences.map(diff => <li key={diff.source_snapshot_id}>
          {diff.valuation_at} · 原记录 {diff.recorded} {String(series.currency)} · 流水核对 {diff.verified} {String(series.currency)}
        </li>)}</ul>
        {window.recorded_flow_difference_count > window.recorded_flow_differences.length && <p>按估值时间列出前 {window.recorded_flow_differences.length} 项。</p>}
      </>}
      {window.warning_codes.includes("ACCOUNT_AS_OF_FETCH_TIME") && <p>来源未提供独立估值时间，快照采用读取时间。</p>}
      {window.warning_codes.includes("PARTIAL_DAILY_EQUITY_NAV_VERIFIED") && <p>部分日净值记录的资料完整度为「部分可用」。本区间已逐点核对券商净资产，并独立核对转账覆盖。</p>}
      {window.warning_codes.includes("RETROSPECTIVE_ENTRY") && <p>区间含事后归档的估值，用于回看历史收益。</p>}
    </Disclosure>
    {typeof window.window_id === "string" && /^[a-f0-9]{64}$/.test(window.window_id)
      && referenceCurrencies.some(c => c === series.currency) &&
      <ReferenceAccountReturns key={window.window_id} series={series} window={window} percent={percent} />}
  </section>;
}
