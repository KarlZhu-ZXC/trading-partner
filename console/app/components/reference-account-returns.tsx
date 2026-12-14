"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { returnWindowRequest, type CoveredWindow } from "../lib/covered-return-window";
import { historicalTime } from "../lib/historical-trade-plan";
import { referenceCurrencies, referenceGapLabels, referenceReturns, type ReferenceReturns } from "../lib/reference-returns";
import { Button, Disclosure, ErrorNote, FormField, Paginator, Select, Table, TextLink, formatDecimal } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

export function ReferenceAccountReturns({ series, window, percent }: {
  series: Record<string, unknown>; window: CoveredWindow; percent: (v: unknown) => string;
}) {
  const choices = referenceCurrencies.filter(c => c !== series.currency);
  const [target, setTarget] = useState<string>(choices[0]);
  const [result, setResult] = useState<ReferenceReturns | null>(null), [error, setError] = useState(false);
  const [loading, setLoading] = useState(false), [offset, setOffset] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError(false); setResult(null); setOffset(0);
    try {
      const response = await postApi<{ data: unknown }>(
        `/api/portfolio/performance/reference-currency/${target}`,
        returnWindowRequest(series, window), { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const confirmed = referenceReturns(response.data, series, window, target);
      if (!confirmed) throw new Error("范围不匹配");
      setResult(confirmed);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  const rows = result ? [
    ...result.valuations.map(r => ({ ...r, kind: "账户估值" })),
    ...result.transfers.map(r => ({ ...r, kind: "外部转账" })),
  ].sort((a, b) => {
    const left = historicalTime(a.at)!, right = historicalTime(b.at)!;
    return left < right ? -1 : left > right ? 1 : 0;
  }) : [];
  const rates = new Map(result?.rates.map(r => [r.version, r]));
  const ratio = (n: string | null) => n === null ? "无法计算" : percent(n);
  return <Disclosure title="按历史参考汇率复盘" variant="compact">
    <FormField label="收益显示币种" required><Select required value={target} onChange={e => {
      active.current?.abort(); setTarget(e.target.value); setResult(null); setError(false); setLoading(false); setOffset(0);
    }}>{choices.map(c => <option key={c}>{c}</option>)}</Select></FormField>
    <p>按每次估值和转账分别折算。仅采用此前已刊登的欧盟公报，刊登当天的时分未知。出版方只接收公开目录查询和公报文件编号。</p>
    <Button disabled={loading} onClick={() => { void read(); }}>{loading ? "正在核对历史公报…" : "读取公报并计算收益"}</Button>
    {error && <ErrorNote role="alert">暂时无法核对这个区间。请重新读取账户收益后重试。</ErrorNote>}
    {result && <section aria-label="参考币种收益结果">
      <p>{window.period_start} → {window.period_end}</p>
      <Table><thead><tr><th scope="col">区间指标</th><th scope="col">原币 {String(series.currency)}</th><th scope="col">参考币种 {target}</th></tr></thead>
        <tbody>{([["时间加权收益", "twr"], ["年化资金加权收益（XIRR）", "xirr"], ["已存估值间的最大回撤", "maximum_drawdown"]] as const).map(([label, key]) =>
          <tr key={key}><th scope="row">{label}</th><td>{ratio(window[key])}</td><td>{ratio(result[key])}</td></tr>)}</tbody></Table>
      {rows.some(r => r.reference_amount === null) && <p>部分时点缺少折算依据，依赖这些金额的收益保留未知。</p>}
      {result.warning_codes.includes("EXTERNAL_FLOW_CLASSIFICATION_UNVERIFIED") && <p>区间内有资金归属未核实的现金流水，整段收益保留未知。</p>}
      <Disclosure title="查看各时点的金额与汇率" variant="compact">
        <div className={styles.table} role="region" aria-label="历史汇率与金额" tabIndex={0}><Table><thead><tr>
          <th scope="col">时点 / 来源</th><th scope="col">原金额</th><th scope="col">{target} 折合</th><th scope="col">参考汇率依据</th>
        </tr></thead><tbody>{rows.slice(offset, offset + 20).map(r => {
          const notice = r.rate_version ? rates.get(r.rate_version) : null;
          return <tr key={`${r.kind}-${r.source_id}`}><th scope="row">{displayCode(r.kind)} · {r.at}<br />{r.source_id}</th>
            <td>{r.source_amount ?? "未知"} {r.source_currency}</td><td>{r.reference_amount === null ? "未知" : formatDecimal(r.reference_amount, 4)}</td>
            <td>{notice ? <><TextLink href={`https://eur-lex.europa.eu/eli/${notice.document}/oj/eng`} target="_blank" rel="noreferrer">{notice.document}</TextLink>
              <br />汇率日 {notice.rate_date} · 刊登 {notice.published_on}
              <br />1 EUR = {notice.units_per_eur[r.source_currency] ?? "未知"} {r.source_currency} · 1 EUR = {notice.units_per_eur[target] ?? "未知"} {target}
              {r.reference_amount === null && <><br />{referenceGapLabels[r.status]}</>}</> : r.status === "SAME_CURRENCY" ? "原币金额" : referenceGapLabels[r.status]}</td></tr>;
        })}</tbody></Table></div>
        {rows.length > 20 && <Paginator step={20} offset={offset} hasMore={offset + 20 < rows.length} onOffsetChange={setOffset} summary={`${offset + 1}–${Math.min(offset + 20, rows.length)} / ${rows.length}`} />}
        {result.rates.length > 0 && <Disclosure title="查看公报文件版本" variant="compact"><ul>{result.rates.map(r =>
          <li key={r.version}><TextLink href={r.source_url} target="_blank" rel="noreferrer">{r.document} · FORMEX</TextLink> · 读取于 {r.observed_at}<br />SHA-256 · {r.version}</li>)}</ul></Disclosure>}
      </Disclosure>
    </section>}
  </Disclosure>;
}
