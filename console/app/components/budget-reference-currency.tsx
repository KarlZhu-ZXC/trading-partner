"use client";

import { useEffect, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { matchesBudgetResult, type BudgetResult } from "../lib/portfolio-budget";
import { previewValue } from "../lib/note-position-preview";
import { Button, DescriptionList, Disclosure, ErrorNote, FormField, Select, formatDate } from "./ui";

type Reference = Pick<BudgetResult, "account" | "inputs" | "execution_effect"> & {
  currency: string; rate_date: string; observed_at: string; usd_per_eur: string; cny_per_eur: string; hkd_per_eur?: string | null;
  amounts: Pick<BudgetResult, "total_allocated" | "residual_cash" | "revalued_nav">;
};
const currencies = ["USD", "CNY", "EUR", "HKD"];

export function BudgetReferenceCurrency({ budget }: { budget: BudgetResult }) {
  const choices = currencies.filter(code => code !== budget.account.currency);
  const [target, setTarget] = useState(choices[0]);
  const [result, setResult] = useState<Reference | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  if (!currencies.includes(budget.account.currency)) return null;

  async function read() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError(false); setResult(null);
    const { snapshot_id, provider, environment, account_ref } = budget.account;
    try {
      const { data } = await postApi<{ data: Reference }>(`/api/portfolio/budget/reference-currency/${target}`, {
        snapshot_id, provider, environment, account_ref, items: budget.inputs,
      }, { signal: controller.signal });
      if (!matchesBudgetResult(data, budget.account, budget.inputs) || data.currency !== target
        || !data.amounts || !data.rate_date || !data.observed_at) throw new Error();
      if (!controller.signal.aborted) setResult(data);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  return <Disclosure title="按参考汇率查看预算" variant="compact">
    <FormField label="显示币种"><Select value={target} disabled={loading} onChange={e => {
      setTarget(e.target.value); setResult(null); setError(false);
    }}>{choices.map(code => <option key={code}>{code}</option>)}</Select></FormField>
    <Button disabled={loading} onClick={() => { void read(); }}>{loading ? "读取汇率中…" : "读取 ECB 汇率并折算"}</Button>
    {error && <ErrorNote>暂时无法核对预算或汇率。上方仍显示原币预算。</ErrorNote>}
    {result && <>
      <p>ECB 欧元参考汇率 · 汇率日期 {result.rate_date} · 读取于 {formatDate(result.observed_at)}。1 EUR = {result.usd_per_eur} USD = {result.cny_per_eur} CNY{result.hkd_per_eur ? ` = ${result.hkd_per_eur} HKD` : ""}。</p>
      <DescriptionList items={[
        { label: "拟投入折合", value: previewValue(result.amounts.total_allocated, ` ${target}`) },
        { label: "剩余账面现金折合", value: previewValue(result.amounts.residual_cash, ` ${target}`) },
        { label: "情景净资产折合", value: previewValue(result.amounts.revalued_nav, ` ${target}`) },
      ]} />
      <p>账户快照截至 {formatDate(budget.account.account_as_of)}。折算使用本次读取的参考汇率，仅供比较；历史收益及实际换汇成本需另行核实。</p>
    </>}
  </Disclosure>;
}
