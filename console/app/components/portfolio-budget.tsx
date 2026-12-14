"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useId, useRef, useState } from "react";
import { PortfolioCombinedBudget } from "./portfolio-combined-budget";
import { BudgetReferenceCurrency } from "./budget-reference-currency";
import { BudgetPolicyComparison } from "./budget-policy-comparison";
import { BudgetFundingFacts } from "./budget-funding-facts";
import { postApi } from "../lib/api";
import { keepSelectedBudgetAccounts, readBudgetAccounts, selectScenarioInstrument, usePortfolioScenarioDraftGuard, useScenarioInstrumentSearch, type InstrumentSearchRow } from "../lib/portfolio-scenario";
import { budgetFunding, budgetWarning, matchesBudgetResult, validateBudgetRows, type BudgetAccount, type BudgetInput, type BudgetResult } from "../lib/portfolio-budget";
import { previewValue } from "../lib/note-position-preview";
import { FormActions, Button, Card, DescriptionList, Disclosure, ErrorNote, FormField, Input, Select, Table } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

type Row = BudgetInput & InstrumentSearchRow;
const emptyBuy = { price: "", quantity: "" };
const newRow = (id: number): Row => ({ id, market: "US", query: "", instrument_id: "", ...emptyBuy, hits: [], searching: false, searchError: null });

export function PortfolioBudget() {
  const [accounts, setAccounts] = useState<BudgetAccount[]>([]);
  const [snapshot, setSnapshot] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [policyAtSnapshot, setPolicyAtSnapshot] = useState(false);
  const [rows, setRows] = useState<Row[]>([newRow(1)]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [result, setResult] = useState<BudgetResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const nextRow = useRef(1);
  const request = useRef(0);
  const contextRequest = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const account = accounts.find(item => item.snapshot_id === snapshot);
  const errors = attempted ? validateBudgetRows(rows) : [];
  const hasDraft = rows.length > 1 || rows.some(row => Boolean(row.query || row.price || row.quantity || row.instrument_id));
  useEffect(() => () => { request.current += 1; contextRequest.current += 1; controller.current?.abort(); }, []);
  usePortfolioScenarioDraftGuard(hasDraft);
  const { search, update: updateSearchRow, forget } = useScenarioInstrumentSearch(setRows);

  function invalidate() { request.current += 1; controller.current?.abort(); setResult(null); setBusy(false); setError(null); }
  function updateRow(id: number, update: Partial<Row>) {
    if (!("query" in update)) invalidate();
    updateSearchRow(id, update);
  }
  async function loadAccounts() {
    const version = ++contextRequest.current;
    setLoading(true); setError(null);
    try {
      const savedAccounts = await readBudgetAccounts(cutoff);
      if (version !== contextRequest.current) return;
      setAccounts(old => keepSelectedBudgetAccounts(old, savedAccounts, [snapshot]));
      if (!snapshot && savedAccounts.length === 1) setSnapshot(savedAccounts[0].snapshot_id);
      if (!savedAccounts.length) setError("没有可读的账户快照；不能据此认定没有持仓或资金。请先在投资组合中保存账户快照。");
    } catch { if (version === contextRequest.current) setError("读取账户失败，已有快照和输入已保留。可重试；不会同步券商。"); }
    finally { if (version === contextRequest.current) setLoading(false); }
  }
  async function calculate() {
    const rowErrors = validateBudgetRows(rows);
    setAttempted(true);
    if (!account || rowErrors.some(item => Object.keys(item).length)) {
      invalidate();
      setTimeout(() => root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    const inputs: BudgetInput[] = rows.map(row => ({ instrument_id: row.instrument_id, price: row.price.trim(), quantity: row.quantity.trim() }));
    const version = ++request.current;
    controller.current?.abort(); controller.current = new AbortController();
    setBusy(true); setResult(null); setError(null);
    try {
      const response = await postApi<{ data: BudgetResult }>("/api/portfolio/budget/preview", {
        snapshot_id: account.snapshot_id, provider: account.provider, environment: account.environment, account_ref: account.account_ref, items: inputs,
        ...(policyAtSnapshot ? { policy_at_snapshot: true } : {}),
      }, { signal: controller.current.signal });
      if (version !== request.current) return;
      if (!matchesBudgetResult(response.data, account, inputs)) throw new Error("preview mismatch");
      setResult(response.data);
    } catch { if (version === request.current) setError("暂未取得有效预算结果。输入已保留，请重试；持续失败时重新读取账户与本地标的。同一标的需统一假设价，美股需填整股。"); }
    finally { if (version === request.current) setBusy(false); }
  }

  return <><Card kicker="同时分配" title="组合资金预算">
    <div ref={root} className={styles.root}>
      <p>把同一个账户的 1–3 笔拟买入合起来看：是否重复用了现金、买后集中度如何变化。这里是同时买入的一组情景；账户以外资产不合并。输入只保留在当前页面，刷新或离开会丢失。</p>
      <FormField label="单账户快照截止日（UTC）"><Input type="date" value={cutoff} onChange={event => {
        contextRequest.current += 1; setLoading(false); setError(null); setCutoff(event.target.value);
      }} /></FormField>
      <Button disabled={loading} onClick={() => { void loadAccounts(); }}>{loading ? "正在读取…" : accounts.length ? "重新读取预算账户" : "读取预算账户"}</Button>
      <p>留空读取最新快照。指定截止日后，重新读取并选择相应快照。重读保留当前选择，切换快照后需重新测算。</p>
      <FormField label="预算账户快照" required><Select required value={snapshot} aria-invalid={attempted && !account} aria-describedby={attempted && !account ? `${uid}-account-error` : undefined} onChange={event => { contextRequest.current += 1; setLoading(false); invalidate(); setSnapshot(event.target.value); }}>
        <option value="">请选择账户快照</option>{accounts.map(item => <option key={item.snapshot_id} value={item.snapshot_id}>{displayCode(item.provider)} · {displayCode(item.environment)} · {item.account_ref} · {item.currency} · {item.account_as_of}</option>)}
      </Select></FormField>
      {attempted && !account && <div id={`${uid}-account-error`}><ErrorNote role="alert">请读取并选择一个确切账户快照。</ErrorNote></div>}
      {account && <DescriptionList columns={2} items={[
        { label: "账户 / 环境", value: `${displayCode(account.provider)} / ${displayCode(account.environment)} / ${account.account_ref}` },
        { label: "快照 / 币种", value: `${account.snapshot_id} / ${account.currency}` },
        { label: "账户截至 / 读取时间", value: `${account.account_as_of} / ${account.fetched_at}` },
        { label: "快照净资产 / 账面现金", value: `${previewValue(account.net_assets)} / ${previewValue(account.cash)}` },
      ]} />}
      {account && !result && <BudgetFundingFacts account={account} />}
      {account && <label><Input type="checkbox" checked={policyAtSnapshot}
        onChange={event => { invalidate(); setPolicyAtSnapshot(event.target.checked); }} /> 使用快照时点的风险政策</label>}
      {rows.map((row, index) => <section key={row.id} className={styles.row} aria-label={`拟买入 ${index + 1}`}>
        <h3>拟买入 {index + 1}</h3>
        <div className={styles.fields}>
          <FormField label={`市场 ${index + 1}`} required><Select required value={row.market} onChange={event => updateRow(row.id, { market: event.target.value as Row["market"] })}><option value="US">美股</option><option value="A_SHARE">A 股</option></Select></FormField>
          <FormField label={`本地代码或名称 ${index + 1}`} required={!row.instrument_id}><Input required={!row.instrument_id} maxLength={80} value={row.query} onChange={event => updateRow(row.id, { query: event.target.value })} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void search(row); } }} /></FormField>
        </div>
        <Button disabled={!row.query.trim() || row.searching} onClick={() => { void search(row); }}>{row.searching ? `正在搜索 ${index + 1}…` : `搜索本地标的 ${index + 1}`}</Button>
        <ErrorNote role="alert">{row.searchError}</ErrorNote>
        <div className={styles.fields}>
          <div><FormField label={`确切标的 ${index + 1}`} required><Select required value={row.instrument_id} aria-invalid={Boolean(errors[index]?.instrument_id)} aria-describedby={errors[index]?.instrument_id ? `${uid}-${row.id}-instrument` : undefined} onChange={event => updateRow(row.id, selectScenarioInstrument(row.instrument_id, event.target.value, emptyBuy))}>
            <option value="">请搜索后选择</option>{row.hits.map(item => <option key={item.instrument_id} value={item.instrument_id}>{item.symbol} · {item.name} · {displayCode(item.asset_type)} · {item.currency} · {item.instrument_id}</option>)}
          </Select></FormField><div id={`${uid}-${row.id}-instrument`}><ErrorNote role="alert">{errors[index]?.instrument_id}</ErrorNote></div></div>
          <div><FormField label={`假设价 ${index + 1}`} required={Boolean(row.instrument_id)}><Input required={Boolean(row.instrument_id)} disabled={!row.instrument_id} maxLength={64} inputMode="decimal" value={row.instrument_id ? row.price : ""} aria-invalid={Boolean(row.instrument_id && errors[index]?.price)} aria-describedby={`${uid}-${row.id}-price`} onChange={event => updateRow(row.id, { price: event.target.value })} /></FormField><div id={`${uid}-${row.id}-price`}><ErrorNote role="alert">{row.instrument_id && errors[index]?.price}</ErrorNote></div></div>
          <div><FormField label={`拟买股数 ${index + 1}`} required={Boolean(row.instrument_id)}><Input required={Boolean(row.instrument_id)} disabled={!row.instrument_id} maxLength={64} inputMode="decimal" value={row.instrument_id ? row.quantity : ""} aria-invalid={Boolean(row.instrument_id && errors[index]?.quantity)} aria-describedby={`${uid}-${row.id}-quantity`} onChange={event => updateRow(row.id, { quantity: event.target.value })} /></FormField><div id={`${uid}-${row.id}-quantity`}><ErrorNote role="alert">{row.instrument_id && errors[index]?.quantity}</ErrorNote></div></div>
        </div>
        <p>价格使用标的币种{row.hits.find(item => item.instrument_id === row.instrument_id)?.currency ? `（${row.hits.find(item => item.instrument_id === row.instrument_id)?.currency}）` : ""}；同一标的重复填写时，统一假设价并合并股数。{row.market === "A_SHARE" ? "A 股买入单位未知，只作理论情景。" : "美股按普通整股假设。"}</p>
        {rows.length > 1 && <Button onClick={() => { invalidate(); forget(row.id); setRows(old => old.filter(item => item.id !== row.id)); }}>移除拟买入 {index + 1}</Button>}
      </section>)}
      <FormActions className={styles.actions}>
        <Button disabled={rows.length >= 3} onClick={() => { invalidate(); setRows(old => [...old, newRow(++nextRow.current)]); }}>增加一笔拟买入</Button>
        <Button variant="primary" disabled={busy} onClick={() => { void calculate(); }}>{busy ? "正在测算预算…" : "测算合并预算"}</Button>
      </FormActions>
      <ErrorNote role="alert">{error}</ErrorNote>
      {result && <section aria-label="合并预算结果">
        <h3>{budgetFunding(result.funding_status)}</h3>
        <p>测算状态：{({ CALCULATED: "已计算", THEORETICAL_ONLY: "仅理论情景", UNKNOWN: "部分数据未知", UNAVAILABLE: "资料不足，无法计算" } as Record<string, string>)[result.status] ?? "未知"}。以下仓位权重使用同一个重估净资产；未选资产保持快照市值。</p>
        <DescriptionList columns={2} items={[
          { label: "重估净资产", value: previewValue(result.revalued_nav, ` ${result.account.currency}`) },
          { label: "合计拟投入", value: previewValue(result.total_allocated, ` ${result.account.currency}`) },
          { label: "原账面现金", value: previewValue(result.account.cash, ` ${result.account.currency}`) },
          { label: "剩余账面现金", value: previewValue(result.residual_cash, ` ${result.account.currency}`) },
        ]} />
        <BudgetFundingFacts result={result} />
        {result.assets.length > 0 && <div className={styles.table} role="region" aria-label="合并买入前后集中度" tabIndex={0}><Table><thead><tr><th scope="col">标的 / 口径</th><th scope="col">股数 前 → 后</th><th scope="col">市值 前 → 后</th><th scope="col">净资产权重 前 → 后</th><th scope="col">拟投入</th></tr></thead><tbody>{result.assets.map(item => <tr key={item.instrument_id}>
          <th scope="row">{item.instrument_id}<br />{item.selected ? item.trade_unit_basis === "A_SHARE_ACTION_UNIT_UNKNOWN" ? "用户假设价 · 理论买入" : "用户假设价 · 整股买入" : "快照市值 · 未调整"}</th>
          <td>{item.before.quantity} → {item.after.quantity}</td><td>{item.before.market_value} → {item.after.market_value} {result.account.currency}</td><td>{item.before.weight_percent}% → {item.after.weight_percent}%</td><td>{item.allocated} {result.account.currency}</td>
        </tr>)}</tbody></Table></div>}
        <ul>{result.warning_codes.map(code => <li key={code}>{budgetWarning(code)}</li>)}</ul>
        <BudgetReferenceCurrency budget={result} />
        <BudgetPolicyComparison result={result} currency={result.account.currency} policyCutoff={result.policy_cutoff} />
      </section>}
      <p>未计费用、税费、滑点、换汇、交收、融资及完整组合风险；账面预算不表示可用购买力或风控通过。这里不会保存交易计划、调整持仓或下单。</p>
    </div>
  </Card><Disclosure title="跨账户合并预算" variant="panel"><PortfolioCombinedBudget /></Disclosure></>;
}
