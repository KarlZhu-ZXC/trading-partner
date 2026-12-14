"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { activityCoverageLabels, coverageReasons, fillAnchor, fillCycleReview, fillReviewPrompt, type FillReview } from "../lib/fill-cycle-review";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { ReviewedProcessDraft } from "./reviewed-process-draft";
import { Button, DescriptionList, Disclosure, ErrorNote, Paginator, Table, formatDate } from "./ui";

const gaps: Record<string, string> = {
  CYCLE_NOT_RECONSTRUCTED: "现有流水无法将这笔成交放入一个交易周期。",
  CYCLE_MEMBERSHIP_AMBIGUOUS: "这笔成交对应多个周期，归属待核对。",
  CYCLE_RECEIPT_COVERAGE_MISSING: "成交、证券转移和公司行动的来源回执未连续覆盖这个周期。",
  CYCLE_STILL_OPEN: "按已存流水，这个周期尚未平仓。",
  CYCLE_UNRESOLVED_POSITION: "期初持仓或成交数量无法对齐。",
  CYCLE_BOUNDARIES_UNVERIFIED: "周期的起止时间未能与原始买卖核对。",
  CYCLE_MANUAL_CHANGE_REQUIRES_RECOMPUTE: "周期经过人工调整，收益待重新核实。",
  CYCLE_LEDGER_MEMBERSHIP_UNVERIFIED: "周期成员与原始流水无法逐笔对齐。",
  CYCLE_SAME_TIME_ORDER_UNKNOWN: "多笔成交发生在同一时点，先后顺序未知。",
  TRANSACTION_FEES_UNAVAILABLE: "有成交缺少费用记录。",
  CYCLE_FEE_RECEIPT_COVERAGE_MISSING: "券商回执未能连续核对这个周期的成交路径和费用流水。",
  CYCLE_SEPARATE_FEE_UNALLOCATED: "存在无法归属到具体成交的独立费用。",
  CYCLE_UNRESOLVED_SECURITY_ACTIVITY: "期间的公司行动或证券变动尚未纳入成本核对。",
  CYCLE_CONTRACT_BASIS_UNVERIFIED: "该类合约的数量与价格换算口径尚未核实。",
  CYCLE_QUALITY_INCOMPLETE: "成本或持仓路径存在缺项。",
  CYCLE_COST_BASIS_REBASED: "此周期使用了核实的持仓成本检查点，逐笔成交不足以复算整个周期。",
  BASIS_CHECKPOINT_OPENING_DATE_UNAVAILABLE: "成本检查点之前的开仓时间未知。",
  CYCLE_RETURN_UNAVAILABLE: "缺少计算周期回报所需的金额或分母。",
};

export function FillCycleReview({ fill, fromNote = false }: { fill: Record<string, unknown>; fromNote?: boolean }) {
  const anchor = fillAnchor(fill);
  if (!anchor) return null;
  const source = JSON.stringify([anchor, fill.instrument_id, fill.currency, fill.occurred_at, fill.side, fill.quantity, fill.price, fill.fees]);
  return <CurrentFillCycleReview key={source} fill={fill} anchor={anchor} fromNote={fromNote} />;
}

function CurrentFillCycleReview({ fill, anchor, fromNote }: { fill: Record<string, unknown>; anchor: NonNullable<ReturnType<typeof fillAnchor>>; fromNote: boolean }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<FillReview | null>(null);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setOpen(true); setError(false); setData(null); setOffset(0);
    try {
      const response = await postApi<{ data: unknown }>("/api/investment-process/fill-cycle/read", anchor, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const result = fillCycleReview(response.data, fill);
      if (!result) throw new Error("成交记录已更新");
      setData(result);
    } catch { if (!controller.signal.aborted) setError(true); }
  }
  const currency = String(fill.currency);
  const prompt = data ? fillReviewPrompt(data.transaction) : "";
  const security = data?.first_unresolved_security_activity;
  const money = (value: string | null) => value === null ? "未知" : `${value} ${currency}`;
  return <div>
    <Button wrap aria-expanded={open} onClick={() => {
      if (open) { active.current?.abort(); setOpen(false); setData(null); }
      else { void read(); }
    }}>{open ? "收起成交复盘" : "查看成交复盘"}</Button>
    {open && <section aria-label="成交所属交易周期">
      {error ? <><ErrorNote>暂时无法核对这笔成交。</ErrorNote><Button onClick={() => { void read(); }}>重新核对成交</Button></> :
        !data ? <p role="status">正在核对已保存的成交…</p> : <>
          {data.cycle_id && <>
            <h4>{data.cycle_status === "CLOSED" ? "已平仓周期" : data.cycle_status === "OPEN" ? "持仓中的周期" : "待核对的周期"}</h4>
            <p>{data.transaction.instrument_id} · {displayCode(data.transaction.provider)} · {data.transaction.account_ref}
              <br />{data.opened_at ? formatDate(data.opened_at) : "开仓时间未知"} → {data.closed_at ? formatDate(data.closed_at) : "尚无已核实的平仓时间"}</p>
            <DescriptionList items={[
              { label: "逐笔记录的成交费用合计", value: money(data.recorded_fees) },
              { label: "周期价差损益", value: money(data.gross_realized_pnl) },
              { label: "扣成交费用后损益", value: money(data.net_realized_pnl) },
              { label: "周期最高投入本金", value: money(data.maximum_deployed_capital) },
              { label: "周期回报", value: data.cycle_return === null ? "无法计算" : new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 4 }).format(Number(data.cycle_return)) },
            ]} />
            {data.gross_realized_pnl !== null && data.net_realized_pnl === null && <p>已核实的价差损益和本金保留显示。费用资料未齐，费用后结果待核对。</p>}
            <p>周期回报按整段买卖的费用后损益除以最高投入本金计算。股息、税务和整个账户的涨跌另计。</p>
          </>}
          {data.warning_codes.length > 0 && <ul>{data.warning_codes.map(code => <li key={code}>{gaps[code] ?? code}</li>)}</ul>}
          {security && <DescriptionList items={[
            { label: "首条待核对的证券流水", value: security.provider_transaction_id },
            { label: "券商记录时间及类型", value: `${security.occurred_at} · ${security.source_type}` },
            { label: "原记录标的与股数", value: `${security.instrument_id ?? "未知"} · ${security.quantity ?? "未知"}` },
            { label: "原记录现金金额", value: security.cash_amount === null ? "未知" : `${security.cash_amount} ${security.currency}` },
          ]} />}
          {data.coverage_gap && <DescriptionList items={[
            { label: "首段缺少券商回执的区间", value: `${data.coverage_gap.start} → ${data.coverage_gap.end}` },
          ]} />}
          {data.fee_coverage_gap && <DescriptionList items={[
            { label: "首段缺少费用覆盖回执的区间", value: `${data.fee_coverage_gap.start} → ${data.fee_coverage_gap.end}` },
          ]} />}
          {data.coverage_diagnosis && <>
            <p>{coverageReasons[data.coverage_diagnosis.reason]}</p>
            {!!data.coverage_diagnosis.activity_kinds_without_continuous_coverage?.length && <DescriptionList items={[{
              label: "未连续覆盖的流水类别",
              value: data.coverage_diagnosis.activity_kinds_without_continuous_coverage.map(kind => activityCoverageLabels[kind]).join("、"),
            }]} />}
            {data.coverage_diagnosis.receipt_warning_codes.length > 0 && <Disclosure title="查看回执警告" variant="compact">
              <ul>{data.coverage_diagnosis.receipt_warning_codes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
            </Disclosure>}
          </>}
          {data.fills.length > 0 && <Disclosure title="核对周期成交与来源" variant="compact">
            <p>{data.cycle_id} · {data.algorithm_version} · 已核对 {data.fills.length} / {data.activity_ids.length} 笔</p>
            <Table><thead><tr><th scope="col">成交</th><th scope="col">数量 × 价格</th><th scope="col">费用</th></tr></thead>
              <tbody>{data.fills.slice(offset, offset + 20).map(f => <tr key={f.provider_transaction_id}>
                <th scope="row">{f.provider_transaction_id === fill.provider_transaction_id && "当前成交 · "}{f.provider_transaction_id}<br />{formatDate(f.occurred_at)}</th>
                <td>{f.side === "buy" ? "买" : "卖"} {f.quantity ?? "未知"} × {money(f.price)}</td><td>{money(f.fees)}</td></tr>)}</tbody></Table>
            {data.fills.length > 20 && <Paginator offset={offset} step={20} hasMore={offset + 20 < data.fills.length} onOffsetChange={setOffset} summary={`${offset + 1}–${Math.min(offset + 20, data.fills.length)} / ${data.fills.length}`} />}
            {data.receipts.map(r => <p key={r.receipt_id}>覆盖回执 {r.receipt_id}<br />{formatDate(r.effective_start)} → {formatDate(r.effective_end)} · 读取于 {formatDate(r.fetched_at)}</p>)}
            {data.basis_checkpoint_ids?.map(id => <p key={id}>持仓成本检查点 · {id}</p>)}
          </Disclosure>}
          {prompt && <Disclosure title="带到投研对话" variant="compact">
            <p>问题里只附上这笔成交的券商、账户引用和成交编号。可以复制到外部对话，也可以填入 Copilot 草稿，核对文字和模型后再发送。</p>
            <ReviewedProcessDraft key={prompt} prompt={prompt} />
          </Disclosure>}
        </>}
      {fromNote && <InvestmentProcessEntry anchor={anchor} />}
    </section>}
  </div>;
}
