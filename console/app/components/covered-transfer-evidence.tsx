"use client";

import { displayCode } from "../lib/display-code";
import { postApi } from "../lib/api";
import { cashClassifications, coveredTransferPage, returnWindowRequest, type ReturnEvidenceWindow } from "../lib/covered-return-window";
import { useCashEvidencePages } from "../lib/use-cash-evidence-pages";
import { Button, ErrorNote, Paginator } from "./ui";

export function CoveredTransferEvidence({ series, window, transferFree = false }: {
  series: Record<string, unknown>; window: ReturnEvidenceWindow; transferFree?: boolean;
}) {
  const { page, loading, failedOffset, read } = useCashEvidencePages<
    NonNullable<ReturnType<typeof coveredTransferPage>>["rows"][number]
  >(null, row => row.provider_transaction_id, async (offset, signal, earlier) => {
    const response = await postApi<{ data: unknown }>(
      `/api/portfolio/performance/transfer-evidence?offset=${offset}&include_cash_context=true${transferFree ? "&transfer_free=true" : ""}`,
      returnWindowRequest(series, window), { signal },
    );
    const result = coveredTransferPage(response.data, window, offset);
    if (!result || (transferFree && result.rows.some(row => row.classification !== "INTERNAL_MOVEMENT"))) {
      throw new Error("证据范围传递不匹配");
    }
    const previousExternal = earlier.filter(row => row.classification === "EXTERNAL_TRANSFER").length;
    const currentExternal = result.rows.filter(row => row.classification === "EXTERNAL_TRANSFER");
    if (currentExternal.some((row, index) => row.provider_transaction_id !== window.external_flow_ids[previousExternal + index])
      || (offset + result.rows.length === result.total
        && previousExternal + currentExternal.length !== window.external_flow_ids.length)) {
      throw new Error("转账证据与已保存的时间窗口不匹配");
    }
    return result;
  });

  const total = page?.total ?? window.external_flow_ids.length;
  const rows = page?.rows ?? window.transfers.map(flow => ({
    ...flow, classification: null, source_type: null, mapping_version: null,
    instrument_id: undefined, quantity: undefined,
  }));
  return <>
    {rows.length > 0 && <ul aria-label="区间现金流水">{rows.map(flow => <li key={flow.provider_transaction_id}>
      {flow.occurred_at} · {flow.cash_amount ?? "金额未知"} {flow.currency} · <span>{flow.provider_transaction_id}</span>
      {flow.classification &&
        <span> · {cashClassifications[flow.classification]} · {displayCode(flow.source_type)} · {flow.mapping_version}</span>}
      {flow.instrument_id && <span> · {flow.instrument_id}</span>}
      {flow.quantity && <span> · 股数 {flow.quantity}</span>}
    </li>)}</ul>}
    {page?.total === 0 && <p>此区间没有影响收益核对的现金流水。</p>}
    {!page && total > rows.length && <p>按发生时间列出前 {rows.length} 笔转账。</p>}
    {!page && window.window_id && /^[a-f0-9]{64}$/.test(window.window_id) &&
      <Button disabled={loading} onClick={() => { void read(0); }}>核对逐笔流水来源</Button>}
    {page && total > 20 && <Paginator step={20} offset={page.offset}
      hasMore={!loading && page.offset + rows.length < total} onOffsetChange={offset => { if (!loading) void read(offset); }}
      summary={`${page.offset + 1}–${page.offset + rows.length} / ${total}`} />}
    {loading && <p role="status">正在读取已保存流水…</p>}
    {failedOffset !== null && <>
      <ErrorNote role="alert">暂时无法核对流水。若区间已更新，请重新读取账户收益。</ErrorNote>
      <Button onClick={() => { void read(failedOffset); }}>重试流水页</Button>
    </>}
  </>;
}
