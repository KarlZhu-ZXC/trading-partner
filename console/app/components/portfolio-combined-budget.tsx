"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useId, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { keepSelectedBudgetAccounts, readBudgetAccounts, selectScenarioInstrument, usePortfolioScenarioDraftGuard, useScenarioInstrumentSearch, type InstrumentSearchRow } from "../lib/portfolio-scenario";
import { combinedAccountError, combinedFunding, MAX_COMBINED_ACCOUNTS, parseCombinedBudget, parseReferenceBudget, parseReferenceHoldings, validateCombinedRows, type CombinedBudgetAsset, type CombinedBudgetInput, type CombinedBudgetResult, type ReferenceBudget, type ReferenceHoldings } from "../lib/combined-budget";
import { budgetFunding, budgetWarning, type BudgetAccount } from "../lib/portfolio-budget";
import { previewValue } from "../lib/note-position-preview";
import { referenceCurrencies } from "../lib/reference-returns";
import { BudgetFundingFacts } from "./budget-funding-facts";
import { BudgetPolicyComparison } from "./budget-policy-comparison";
import { PortfolioReferenceHoldings, ReferenceRateEvidence } from "./portfolio-reference-holdings";
import { ActionGroup, FormActions, Button, Card, DescriptionList, Disclosure, ErrorNote, FormField, Input, Select, Table } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

type Row = CombinedBudgetInput & InstrumentSearchRow;
const emptyBuy = { price: "", quantity: "" };
const newRow = (id: number): Row => ({ id, snapshot_id: "", instrument_id: "", ...emptyBuy, market: "US", query: "", hits: [], searching: false, searchError: null });
const accountLabel = (account: BudgetAccount) => `${displayCode(account.provider)} · ${account.account_ref} · ${account.currency} · ${account.account_as_of} · 读取 ${account.fetched_at}`;
function valuationLabel(asset: Pick<CombinedBudgetAsset, "valuation_basis" | "selected" | "trade_unit_basis">) {
  if (asset.valuation_basis === "SNAPSHOT_VALUE") return "快照市值 · 未重估";
  if (!asset.selected) return "统一假设价重估 · 本账户未买入";
  return asset.trade_unit_basis === "A_SHARE_ACTION_UNIT_UNKNOWN" ? "统一假设价 · 理论买入" : "统一假设价 · 本账户拟买入";
}

function HoldingsTable({ assets, currency, holdingsOnly, combined = false }: {
  assets: (Omit<CombinedBudgetAsset, "snapshot_ids"> & { snapshot_ids?: string[] })[];
  currency: string; holdingsOnly: boolean; combined?: boolean;
}) {
  if (!assets.length) return null;
  const label = combined ? "所选账户合并持仓" : "账户持仓";
  const period = holdingsOnly ? "" : " 前 → 后";
  return <div className={styles.table} role="region" aria-label={label} tabIndex={0}>
    <Table><thead><tr><th scope="col">标的 / 估值口径</th><th scope="col">市值{period}</th>
      <th scope="col">净资产权重{period}</th>{combined && <th scope="col">覆盖账户快照</th>}
    </tr></thead><tbody>{assets.map(asset => <tr key={asset.instrument_id}>
      <th scope="row">{asset.instrument_id}<br />{combined && asset.valuation_basis === "ASSUMED_PRICE" ? "统一假设价重估" : valuationLabel(asset)}</th>
      <td>{asset.before.market_value}{!holdingsOnly && ` → ${asset.after.market_value}`} {currency}</td>
      <td>{asset.before.weight_percent}%{!holdingsOnly && ` → ${asset.after.weight_percent}%`}</td>
      {combined && <td>{asset.snapshot_ids?.join(" · ")}</td>}
    </tr>)}</tbody></Table>
  </div>;
}
function warning(code: string) { return ({
  SAVED_HOLDINGS_AT_SNAPSHOT_VALUES: "持仓与净资产均使用各自快照的数值。",
  SELECTED_REAL_SAME_CURRENCY_ACCOUNTS_ONLY: "合并仅覆盖所选真实环境、同币种账户；不代表全部资产。",
  CASH_NOT_TRANSFERRED_BETWEEN_ACCOUNTS: "账户现金各自使用；没有假设账户间调拨或融资。",
  SELECTED_ASSETS_REVALUED_AT_COMMON_ASSUMED_PRICES: "同一标的统一按假设价重估所有选中账户的持仓，即使该账户没有买入。",
  ACCOUNT_SNAPSHOT_TIMES_DIFFER: "账户快照或读取时间不同，请按显示的时间范围理解结果。",
} as Record<string, string>)[code] ?? budgetWarning(code); }

function ReferenceBudgetDetails({ result }: { result: ReferenceBudget }) {
  const target = result.target_currency;
  const deficit = result.accounts.some(row => row.native.funding_status === "EXCEEDS_BOOK_CASH");
  const amount = (value: string | null) => previewValue(value, ` ${target}`);
  return <section aria-label="参考币种预算">
    <h3>所选账户参考预算</h3>
    {deficit && <ErrorNote role="status">至少一个账户存在资金缺口。</ErrorNote>}
    <p>各账户使用自己的原币测算。参考金额使用各快照当时可见的公报汇率，现金仍由各账户独立承担。</p>
    <DescriptionList columns={2} items={[
      { label: "合计参考重估净资产", value: amount(result.reference_revalued_nav) },
      { label: "合计参考拟投入", value: amount(result.reference_total_allocated) },
    ]} />
    <div className={styles.table} role="region" aria-label="逐账户参考预算" tabIndex={0}><Table>
      <thead><tr><th scope="col">账户 / 快照</th><th scope="col">原币拟投入 / 剩余账面现金</th>
        <th scope="col">参考拟投入 / 剩余账面现金</th><th scope="col">汇率依据</th></tr></thead>
      <tbody>{result.accounts.map(({ native, reference, rate, fx_status }) => {
        const { account } = native;
        return <tr key={account.snapshot_id}>
          <th scope="row">{displayCode(account.provider)} · {account.account_ref}<br />{account.account_as_of}</th>
          <td>{previewValue(native.total_allocated, ` ${account.currency}`)}<br />
            {previewValue(native.residual_cash, ` ${account.currency}`)}<br />{budgetFunding(native.funding_status)}</td>
          <td>{amount(reference.total_allocated)}<br />{amount(reference.residual_cash)}</td>
          <td><ReferenceRateEvidence rate={rate} source={account.currency} target={target} status={fx_status} /></td>
        </tr>;
      })}</tbody>
    </Table></div>
    {result.accounts.map(({ native }) => <Disclosure key={native.account.snapshot_id}
      title={`查看账户详情 · ${native.account.account_ref}`} variant="compact">
      <BudgetFundingFacts result={native} />
      <HoldingsTable assets={native.assets} currency={native.account.currency} holdingsOnly={false} />
      <BudgetPolicyComparison result={native} currency={native.account.currency} holdingsOnly={false} />
      <ul>{native.warning_codes.map(code => <li key={code}>{warning(code)}</li>)}</ul>
    </Disclosure>)}
  </section>;
}

export function PortfolioCombinedBudget() {
  const [accounts, setAccounts] = useState<BudgetAccount[]>([]), [selectedIds, setSelectedIds] = useState(["", ""]);
  const [rows, setRows] = useState<Row[]>([]), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [attempted, setAttempted] = useState(false);
  const [result, setResult] = useState<CombinedBudgetResult | null>(null), [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [reference, setReference] = useState<ReferenceHoldings | ReferenceBudget | null>(null);
  const uid = useId(), root = useRef<HTMLDivElement>(null), nextRow = useRef(0), request = useRef(0), contextRequest = useRef(0), controller = useRef<AbortController | null>(null);
  const selectedAccounts = selectedIds.flatMap(id => { const account = accounts.find(item => item.snapshot_id === id); return account ? [account] : []; });
  const accountError = selectedAccounts.length !== selectedIds.length ? "请为每个账户位置选择一个快照。" : combinedAccountError(selectedAccounts, !target);
  const errors = attempted ? validateCombinedRows(rows, selectedAccounts) : [];
  const hasDraft = selectedIds.some(Boolean) || rows.length > 1 || rows.some(row => Boolean(row.query || row.price || row.quantity || row.instrument_id || row.snapshot_id));
  const holdingsOnly = result?.basis === "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS";
  useEffect(() => () => { request.current++; contextRequest.current++; controller.current?.abort(); }, []);
  usePortfolioScenarioDraftGuard(hasDraft);
  const { search, update: updateSearchRow, forget } = useScenarioInstrumentSearch(setRows);
  function invalidate() { request.current++; controller.current?.abort(); setResult(null); setReference(null); setError(null); setBusy(false); }
  function updateRow(id: number, patch: Partial<Row>) {
    if (!("query" in patch)) invalidate();
    updateSearchRow(id, patch);
  }
  function selectAccount(index: number, id: string) {
    contextRequest.current++; setLoading(false); invalidate(); const next = selectedIds.map((old, current) => current === index ? id : old); setSelectedIds(next);
    setRows(old => old.map(row => next.includes(row.snapshot_id) ? row : { ...row, snapshot_id: "" }));
  }
  function changeAccountCount(add: boolean) {
    contextRequest.current++;
    setLoading(false);
    invalidate();
    const next = add ? [...selectedIds, ""] : selectedIds.slice(0, -1);
    setSelectedIds(next);
    if (!add) setRows(old => old.map(row => next.includes(row.snapshot_id) ? row : { ...row, snapshot_id: "" }));
  }
  function changeCutoff(value: string) {
    contextRequest.current++;
    setLoading(false);
    setCutoff(value);
    setError(null);
  }
  async function loadAccounts() {
    const version = ++contextRequest.current; setLoading(true); setError(null);
    try {
      const savedAccounts = await readBudgetAccounts(cutoff);
      if (version !== contextRequest.current) return;
      setAccounts(old => keepSelectedBudgetAccounts(old, savedAccounts, selectedIds));
      if (savedAccounts.filter(item => item.environment === "real").length < 2) setError("至少需要两个真实环境账户快照。仅展示已有记录，不会同步券商或补造账户。");
    } catch { if (version === contextRequest.current) setError("跨账户快照读取失败。已选账户和输入已保留，可重试。"); }
    finally { if (version === contextRequest.current) setLoading(false); }
  }
  async function calculate() {
    setAttempted(true); const rowErrors = validateCombinedRows(rows, selectedAccounts);
    if (accountError || rowErrors.some(item => Object.keys(item).length)) { invalidate(); setTimeout(() => root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0); return; }
    if (rows.some(row => row.hits.find(item => item.instrument_id === row.instrument_id)?.currency
      !== selectedAccounts.find(account => account.snapshot_id === row.snapshot_id)?.currency)) { invalidate(); setError("拟买入标的必须与账户使用同一币种；暂不换汇。"); return; }
    const inputs = rows.map(({ snapshot_id, instrument_id, price, quantity }) => ({ snapshot_id, instrument_id, price: price.trim(), quantity: quantity.trim() }));
    const version = ++request.current; controller.current?.abort(); controller.current = new AbortController(); setBusy(true); setResult(null); setReference(null); setError(null);
    try {
      const accounts = selectedAccounts.map(({ snapshot_id, provider, environment, account_ref }) => ({ snapshot_id, provider, environment, account_ref }));
      const referenceHoldings = target && inputs.length === 0;
      const route = target ? `/api/portfolio/budget/${referenceHoldings ? "reference-holdings" : "reference-budget"}/${target}`
        : "/api/portfolio/budget/combined-preview";
      const response = await postApi<unknown>(route, referenceHoldings ? { accounts } : { accounts, items: inputs },
        { signal: controller.current.signal });
      if (version !== request.current) return;
      if (referenceHoldings) setReference(parseReferenceHoldings(response, selectedAccounts, target));
      else if (target) setReference(parseReferenceBudget(response, selectedAccounts, inputs, target));
      else setResult(parseCombinedBudget(response, selectedAccounts, inputs));
    } catch { if (version === request.current) setError(target ? "未能核对所选快照的参考金额。已保留账户与输入。" : "暂未取得匹配的跨账户预算。已选账户和输入保留；请重试或核对快照。同一标的须使用相同假设价，不能将跨账户现金互相抵用。"); }
    finally { if (version === request.current) setBusy(false); }
  }
  return <Card kicker="选定账户" title="跨账户资金预算"><div ref={root} className={styles.root}>
    <p>选择 2–{MAX_COMBINED_ACCOUNTS} 个真实账户。用原币核对同币种持仓或拟买入预算，或选参考币种核对跨币种持仓和预算。</p>
    <FormField label="快照截止日（UTC）"><Input type="date" value={cutoff}
      onChange={event => changeCutoff(event.target.value)} /></FormField>
    <p>留空读取各账户最新快照。选择截止日可读取当日结束前已保存的版本。</p>
    <Button disabled={loading} onClick={() => { void loadAccounts(); }}>{loading ? "正在读取跨账户快照…" : "读取跨账户快照"}</Button><p>仅显式读取已保存快照；不刷新券商、不自动测算。</p>
    <div className={styles.fields}>{selectedIds.map((id, index) => <FormField key={index} label={`跨账户快照 ${index + 1}`} required><Select required value={id} aria-invalid={attempted && Boolean(accountError)} aria-describedby={attempted && accountError ? `${uid}-accounts-error` : undefined} onChange={event => selectAccount(index, event.target.value)}><option value="">请选择账户</option>{accounts.map(account => <option key={account.snapshot_id} value={account.snapshot_id} disabled={account.environment !== "real"}>{accountLabel(account)}{account.environment !== "real" ? " · 仅支持实盘账户" : ""}</option>)}</Select></FormField>)}</div>
    <div id={`${uid}-accounts-error`}><ErrorNote role="alert">{attempted ? accountError : null}</ErrorNote></div>
    <ActionGroup className={styles.actions}>
      <Button disabled={selectedIds.length >= MAX_COMBINED_ACCOUNTS} onClick={() => changeAccountCount(true)}>增加账户</Button>
      {selectedIds.length > 2 && <Button onClick={() => changeAccountCount(false)}>移除末尾账户</Button>}
    </ActionGroup>
    <FormField label={rows.length ? "预算显示口径" : "持仓显示口径"}><Select value={target} onChange={event => { invalidate(); setTarget(event.target.value); }}>
      <option value="">同币种快照 · 原币</option>
      {referenceCurrencies.map(currency => <option key={currency} value={currency}>按已刊登汇率查看 · {currency}</option>)}
    </Select></FormField>
    {rows.map((row, index) => <section className={styles.row} key={row.id} aria-label={`跨账户拟买入 ${index + 1}`}><h3>拟买入 {index + 1}</h3><div className={styles.fields}>
      <FormField label={`买入所属账户 ${index + 1}`} required><Select required value={row.snapshot_id} aria-invalid={Boolean(errors[index]?.snapshot_id)} aria-describedby={`${uid}-${row.id}-account`} onChange={event => updateRow(row.id, { snapshot_id: event.target.value })}><option value="">请选择所属账户</option>{selectedAccounts.filter((account, index, all) => all.findIndex(item => item.snapshot_id === account.snapshot_id) === index).map(account => <option key={account.snapshot_id} value={account.snapshot_id}>{accountLabel(account)}</option>)}</Select></FormField>
      <FormField label={`跨账户市场 ${index + 1}`} required><Select required value={row.market} onChange={event => updateRow(row.id, { market: event.target.value as Row["market"] })}><option value="US">美股</option><option value="A_SHARE">A 股</option></Select></FormField>
      <FormField label={`跨账户本地代码或名称 ${index + 1}`} required={!row.instrument_id}><Input required={!row.instrument_id} maxLength={80} value={row.query} onChange={event => updateRow(row.id, { query: event.target.value })} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void search(row); } }} /></FormField>
    </div><div id={`${uid}-${row.id}-account`}><ErrorNote role="alert">{errors[index]?.snapshot_id}</ErrorNote></div>
      <Button disabled={!row.query.trim() || row.searching} onClick={() => { void search(row); }}>{row.searching ? "正在搜索…" : `搜索跨账户标的 ${index + 1}`}</Button><ErrorNote role="alert">{row.searchError}</ErrorNote>
      <div className={styles.fields}>
        <FormField label={`跨账户确切标的 ${index + 1}`} required><Select required value={row.instrument_id} aria-invalid={Boolean(errors[index]?.instrument_id)} aria-describedby={`${uid}-${row.id}-instrument`} onChange={event => updateRow(row.id, selectScenarioInstrument(row.instrument_id, event.target.value, emptyBuy))}><option value="">请搜索后选择</option>{row.hits.map(item => <option key={item.instrument_id} value={item.instrument_id}>{item.symbol} · {item.name} · {item.currency} · {item.instrument_id}</option>)}</Select></FormField>
        <FormField label={`跨账户假设价 ${index + 1}`} required={Boolean(row.instrument_id)}><Input required={Boolean(row.instrument_id)} disabled={!row.instrument_id} maxLength={64} inputMode="decimal" value={row.instrument_id ? row.price : ""} aria-invalid={Boolean(row.instrument_id && errors[index]?.price)} aria-describedby={`${uid}-${row.id}-price`} onChange={event => updateRow(row.id, { price: event.target.value })} /></FormField>
        <FormField label={`跨账户拟买股数 ${index + 1}`} required={Boolean(row.instrument_id)}><Input required={Boolean(row.instrument_id)} disabled={!row.instrument_id} maxLength={64} inputMode="decimal" value={row.instrument_id ? row.quantity : ""} aria-invalid={Boolean(row.instrument_id && errors[index]?.quantity)} aria-describedby={`${uid}-${row.id}-quantity`} onChange={event => updateRow(row.id, { quantity: event.target.value })} /></FormField>
      </div><div id={`${uid}-${row.id}-instrument`}><ErrorNote role="alert">{errors[index]?.instrument_id}</ErrorNote></div><div id={`${uid}-${row.id}-price`}><ErrorNote role="alert">{row.instrument_id && errors[index]?.price}</ErrorNote></div><div id={`${uid}-${row.id}-quantity`}><ErrorNote role="alert">{row.instrument_id && errors[index]?.quantity}</ErrorNote></div>
      <p>同一标的在所有选中账户使用统一假设价。{row.market === "A_SHARE" ? "A 股适用买入单位未知，仅为理论情景。" : "美股按普通整股测算。"}</p>
      <Button onClick={() => { invalidate(); forget(row.id); setRows(old => old.filter(item => item.id !== row.id)); }}>移除跨账户买入 {index + 1}</Button>
    </section>)}
    <FormActions className={styles.actions}><Button disabled={rows.length >= 3} onClick={() => { invalidate(); setRows(old => [...old, newRow(++nextRow.current)]); }}>增加跨账户买入</Button><Button variant="primary" disabled={busy} onClick={() => { void calculate(); }}>{busy ? "正在读取所选账户结果…" : rows.length ? "测算跨账户预算" : target ? "核对参考币种持仓" : "核对所选账户"}</Button></FormActions><ErrorNote role="alert">{error}</ErrorNote>
    {reference?.basis === "SELECTED_HOLDINGS_PRIOR_PUBLICATION_DAY_V1" && <PortfolioReferenceHoldings result={reference} />}
    {reference?.basis === "SELECTED_BUDGET_PRIOR_PUBLICATION_DAY_V1" && <ReferenceBudgetDetails result={reference} />}
    {result && <section aria-label="跨账户预算结果">
      <h3>{holdingsOnly ? "所选账户持仓" : combinedFunding(result.funding_status)}</h3>
      <p>合计范围仅为以下 {result.accounts.length} 个账户。{!holdingsOnly && "任何账户的资金缺口都不能被另一账户的盈余抵销。"}</p>
      <DescriptionList columns={2} items={[
        { label: holdingsOnly ? "合计快照净资产" : "合计重估净资产", value: previewValue(result.revalued_nav, ` ${result.currency}`) },
        { label: holdingsOnly ? "合计账面现金" : "合计原账面现金", value: previewValue(result.original_cash, ` ${result.currency}`) },
        ...(holdingsOnly ? [] : [
          { label: "合计拟投入", value: previewValue(result.total_allocated, ` ${result.currency}`) },
          { label: "合计剩余账面现金（不可跨账户抵用）", value: previewValue(result.residual_cash, ` ${result.currency}`) },
        ]),
        { label: "账户截至时间范围", value: `${result.account_as_of_min} → ${result.account_as_of_max}` },
        { label: "快照读取时间范围", value: `${result.fetched_at_min} → ${result.fetched_at_max}` },
        { label: "核对时间", value: result.as_of },
      ]} />
      <div className={styles.table} role="region" aria-label={holdingsOnly ? "逐账户快照" : "逐账户资金预算"} tabIndex={0}>
        <Table><thead><tr><th scope="col">账户 / 快照</th><th scope="col">账面现金</th>
          {holdingsOnly ? <th scope="col">快照净资产</th> : <><th scope="col">拟投入</th><th scope="col">剩余账面现金</th><th scope="col">本账户资金情况</th></>}
        </tr></thead><tbody>{result.accounts.map(item => <tr key={item.account.snapshot_id}>
          <th scope="row">{displayCode(item.account.provider)} · {item.account.account_ref}<br />{item.account.snapshot_id}</th>
          <td>{previewValue(item.account.cash, ` ${result.currency}`)}</td>
          {holdingsOnly ? <td>{previewValue(item.account.net_assets, ` ${result.currency}`)}</td> : <>
            <td>{previewValue(item.total_allocated, ` ${result.currency}`)}</td>
            <td>{previewValue(item.residual_cash, ` ${result.currency}`)}</td><td>{budgetFunding(item.funding_status)}</td>
          </>}
        </tr>)}</tbody></Table>
      </div>
      {result.status === "UNAVAILABLE" && <ErrorNote role="status">部分账户的持仓或净资产资料不足，合并结果不可用。下方保留各账户可读结果；缺失资料不视为零持仓。</ErrorNote>}
      <HoldingsTable assets={result.assets} currency={result.currency} holdingsOnly={holdingsOnly} combined />
      <BudgetPolicyComparison result={result} currency={result.currency} holdingsOnly={holdingsOnly} scope="SELECTED_ACCOUNTS_BUDGET_THRESHOLDS" />
      {result.accounts.map(item => <Disclosure key={item.account.snapshot_id} title={`查看账户详情 · ${item.account.account_ref}`} variant="compact">
        <section aria-label={`账户详情 ${item.account.account_ref}`}>
          <p>{item.account.account_as_of} · 读取于 {item.account.fetched_at}{!holdingsOnly && ` · ${budgetFunding(item.funding_status)}`}</p>
          <BudgetFundingFacts result={item} />
          {!holdingsOnly && item.inputs.length === 0 && <p>本账户未安排买入；所选标的持仓仍统一按假设价重估。</p>}
          <HoldingsTable assets={item.assets} currency={result.currency} holdingsOnly={holdingsOnly} />
          <ul>{item.warning_codes.map(code => <li key={code}>{warning(code)}</li>)}</ul>
          <BudgetPolicyComparison result={item} currency={result.currency} holdingsOnly={holdingsOnly} />
        </section>
      </Disclosure>)}
      <ul>{result.warning_codes.map(code => <li key={code}>{warning(code)}</li>)}</ul>
    </section>}
    <p>未计费用、税费、滑点、交收及完整组合风险；账面资金不代表可下单购买力。测算不会保存计划、变更政策或发出订单。</p>
  </div></Card>;
}
