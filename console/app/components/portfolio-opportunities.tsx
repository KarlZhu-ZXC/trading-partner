"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useId, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { keepSelectedBudgetAccounts, readBudgetAccounts, selectScenarioInstrument, usePortfolioScenarioDraftGuard, useScenarioInstrumentSearch, type InstrumentSearchRow } from "../lib/portfolio-scenario";
import { type BudgetAccount } from "../lib/portfolio-budget";
import { previewValue } from "../lib/note-position-preview";
import { matchesOpportunityResult, opportunityFunding, opportunitySummary, opportunityWarning, sameOpportunitySnapshot, validateOpportunityInputs, type OpportunityInput, type OpportunityNotes, type OpportunityResult } from "../lib/portfolio-opportunities";
import { FormActions, ActionGroup, Button, Card, DescriptionList, Disclosure, ErrorNote, FormField, Input, Select, Table, Textarea } from "./ui";
import styles from "../styles/portfolio-opportunities.module.css";

const emptyCandidateDraft = { price: "", rationale: "", invalidation: "", horizon: "", opportunityCost: "" };
type Row = OpportunityInput & Omit<OpportunityNotes, "instrument_id"> & InstrumentSearchRow;
const newRow = (id: number): Row => ({ id, market: "US", query: "", instrument_id: "", ...emptyCandidateDraft, hits: [], searching: false, searchError: null });
const statusText = (status: string) => ({ CALCULATED: "普通整股情景", THEORETICAL_ONLY: "仅理论金额情景（A 股单位未知）", UNKNOWN: "部分数据未知", UNAVAILABLE: "资料不足，无法计算" } as Record<string, string>)[status] ?? "未知";

export function PortfolioOpportunities() {
  const [accounts, setAccounts] = useState<BudgetAccount[]>([]);
  const [snapshot, setSnapshot] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [allocation, setAllocation] = useState("");
  const [rows, setRows] = useState<Row[]>([newRow(1), newRow(2)]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [result, setResult] = useState<OpportunityResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preference, setPreference] = useState("");
  const [cashDraft, setCashDraft] = useState<{ scope: string; reason: string } | null>(null);
  const [copyText, setCopyText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const nextRow = useRef(2), request = useRef(0), contextRequest = useRef(0), copying = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const account = accounts.find(item => item.snapshot_id === snapshot);
  const errors = validateOpportunityInputs(allocation, rows);
  const cashScope = result ? JSON.stringify([
    result.account.snapshot_id, result.inputs.allocation,
    result.inputs.candidates.map(({ instrument_id, price }) => [instrument_id, price]),
  ]) : "";
  const cashReason = cashDraft?.scope === cashScope ? cashDraft.reason : "";
  const hasDraft = Boolean(allocation || rows.length > 2 || rows.some(row => row.market !== "US" || row.query || row.instrument_id || row.price || row.rationale || row.invalidation || row.horizon || row.opportunityCost));

  useEffect(() => () => { request.current += 1; contextRequest.current += 1; copying.current += 1; controller.current?.abort(); }, []);
  usePortfolioScenarioDraftGuard(hasDraft);
  const { search, update: updateSearchRow, forget } = useScenarioInstrumentSearch(setRows);

  function clearCopy() { copying.current += 1; setCopyText(null); setCopied(false); }
  function invalidate() { request.current += 1; controller.current?.abort(); setBusy(false); setResult(null); setError(null); setPreference(""); clearCopy(); }
  function updateRow(id: number, update: Partial<Row>) {
    // Personal reasoning does not change the numeric basis; only a copied summary
    // becomes stale. Price/identity edits still discard the calculation and preference.
    if ("query" in update) { updateSearchRow(id, update); return; }
    if (Object.keys(update).every(key => ["rationale", "invalidation", "horizon", "opportunityCost"].includes(key))) clearCopy();
    else invalidate();
    updateSearchRow(id, update);
  }
  async function loadAccounts() {
    const version = ++contextRequest.current;
    setLoading(true); setError(null);
    try {
      const savedAccounts = await readBudgetAccounts(cutoff, true);
      if (version !== contextRequest.current) return;
      const returned = savedAccounts.find(item => item.snapshot_id === snapshot);
      if (account && returned && !sameOpportunitySnapshot(account, returned)) {
        setError("重新读取的账户事实与已选快照不一致。原比较及输入已保留，可重试。");
        return;
      }
      setAccounts(old => keepSelectedBudgetAccounts(old, savedAccounts, [snapshot]));
      if (!snapshot && savedAccounts.length === 1) setSnapshot(savedAccounts[0].snapshot_id);
      if (!savedAccounts.length) setError("没有可读账户快照，不能据此认定账户为空。请先在投资组合中保存账户快照。");
    } catch { if (version === contextRequest.current) setError("读取账户失败，已选快照和输入保留。可重试；不会同步券商。"); }
    finally { if (version === contextRequest.current) setLoading(false); }
  }
  async function calculate() {
    setAttempted(true);
    if (!account || errors.allocation || errors.candidates || errors.rows.some(item => item.instrument_id || item.price)) {
      invalidate(); setTimeout(() => root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0); return;
    }
    const candidates = rows.map(row => ({ instrument_id: row.instrument_id, price: row.price.trim() }));
    const fixedAllocation = allocation.trim();
    const version = ++request.current;
    controller.current?.abort(); controller.current = new AbortController();
    setBusy(true); setError(null);
    try {
      const response = await postApi<{ data: OpportunityResult }>("/api/portfolio/opportunities/preview", {
        snapshot_id: account.snapshot_id, provider: account.provider, environment: account.environment, account_ref: account.account_ref, allocation: fixedAllocation, candidates,
      }, { signal: controller.current.signal });
      if (version !== request.current) return;
      if (!matchesOpportunityResult(response.data, account, fixedAllocation, candidates)) throw new Error("comparison mismatch");
      setResult(response.data);
      clearCopy();
    } catch {
      if (version === request.current) {
        setError(`暂未取得匹配当前输入的比较结果。${result ? "仍显示上次核对的结果。" : "输入已保留。"}请重试。`);
      }
    }
    finally { if (version === request.current) setBusy(false); }
  }
  async function copy() {
    if (!result) return;
    const version = ++copying.current;
    const summary = opportunitySummary(result, rows, preference, cashReason);
    try {
      await navigator.clipboard.writeText(summary);
      if (version === copying.current) { setCopied(true); setCopyText(null); }
    } catch { if (version === copying.current) { setCopyText(summary); setCopied(false); } }
  }

  return <Card kicker="一个分配 · 替代性投资" title="资金去向比较">
    <div ref={root} className={styles.root}>
      <p>选择 2–3 个已有持仓或新机会，用同一笔资金分别比较它们与留现金。你填写理由并选择倾向；这里不预测收益、不排序。草稿只保留在当前页面，刷新或离开会丢失。</p>
      <FormField label="快照截止日（UTC）"><Input type="date" value={cutoff} onChange={event => {
        contextRequest.current += 1; setLoading(false); setError(null); setCutoff(event.target.value);
      }} /></FormField>
      <Button disabled={loading} onClick={() => { void loadAccounts(); }}>{loading ? "正在读取比较账户…" : accounts.length ? "重新读取比较账户" : "读取比较账户"}</Button>
      <p>留空读取最新快照。指定截止日后，重新读取并选择相应快照。已选快照会保留，切换后需重新计算。</p>
      <FormField label="比较账户快照" required><Select required value={snapshot} aria-invalid={attempted && !account} aria-describedby={attempted && !account ? `${uid}-account` : undefined} onChange={event => {
        if (hasDraft && account && !window.confirm("切换比较账户后，数值结果与倾向会清除，候选及其判断依据会保留。继续吗？")) return;
        contextRequest.current += 1; setLoading(false); invalidate(); setSnapshot(event.target.value);
      }}><option value="">请选择账户快照</option>{accounts.map(item => <option key={item.snapshot_id} value={item.snapshot_id}>{displayCode(item.provider)} · {displayCode(item.environment)} · {item.account_ref} · {item.currency} · {item.account_as_of}</option>)}</Select></FormField>
      {attempted && !account && <div id={`${uid}-account`}><ErrorNote role="alert">请读取并选择一个确切账户快照。</ErrorNote></div>}
      {account && <DescriptionList columns={2} items={[
        { label: "账户 / 环境", value: `${displayCode(account.provider)} / ${displayCode(account.environment)} / ${account.account_ref}` },
        { label: "快照 / 币种", value: `${account.snapshot_id} / ${account.currency}` },
        { label: "账户截至 / 读取时间", value: `${account.account_as_of} / ${account.fetched_at}` },
        { label: "快照净资产 / 账面现金", value: `${previewValue(account.net_assets)} / ${previewValue(account.cash)}` },
      ]} />}
      {account?.held_instruments === null && <p role="status">已存持仓候选暂不可用，可继续搜索本地标的。</p>}
      <FormField label="同一笔拟分配资金" required><Input required inputMode="decimal" maxLength={64} value={allocation} aria-invalid={attempted && Boolean(errors.allocation)} aria-describedby={`${uid}-allocation`} onChange={event => { invalidate(); setAllocation(event.target.value); }} /></FormField>
      <div id={`${uid}-allocation`}>{attempted && <ErrorNote role="alert">{errors.allocation}</ErrorNote>}<p>使用所选账户币种{account ? `（${account.currency}）` : ""}。美股按此预算向下取整股，未用预算仍留作现金。</p></div>
      {rows.map((row, index) => {
        const held = (account?.held_instruments ?? []).filter(item => item.market === row.market);
        const searched = row.hits.filter(item => !held.some(position => position.instrument_id === item.instrument_id));
        const draft = row.instrument_id ? row : emptyCandidateDraft;
        return <section key={row.id} className={styles.candidate} aria-label={`资金候选 ${index + 1}`}>
        <h3>候选 {index + 1}</h3>
        <div className={styles.fields}>
          <FormField label={`候选市场 ${index + 1}`} required><Select required value={row.market} onChange={event => updateRow(row.id, { market: event.target.value as Row["market"] })}><option value="US">美股</option><option value="A_SHARE">A 股</option></Select></FormField>
          <FormField label={`候选代码或名称 ${index + 1}`} required={!row.instrument_id && !held.length}><Input required={!row.instrument_id && !held.length} maxLength={80} value={row.query} onChange={event => updateRow(row.id, { query: event.target.value })} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void search(row); } }} /></FormField>
        </div>
        <Button disabled={!row.query.trim() || row.searching} onClick={() => { void search(row); }}>{row.searching ? `正在搜索候选 ${index + 1}…` : `搜索候选 ${index + 1}`}</Button>
        <ErrorNote role="alert">{row.searchError}</ErrorNote>
        <div className={styles.fields}>
          <div><FormField label={`确切候选 ${index + 1}`} required><Select required value={row.instrument_id}
            aria-invalid={attempted && Boolean(errors.rows[index]?.instrument_id)} aria-describedby={`${uid}-${row.id}-instrument`}
            onChange={event => {
              const instrumentId = event.target.value;
              const selectedHolding = held.find(item => item.instrument_id === instrumentId);
              const hits = selectedHolding && !row.hits.some(item => item.instrument_id === instrumentId)
                ? [...row.hits, selectedHolding] : row.hits;
              updateRow(row.id, {
                ...selectScenarioInstrument(row.instrument_id, instrumentId, emptyCandidateDraft), hits,
              });
            }}>
            <option value="">{held.length ? "请选择持仓或搜索结果" : "请搜索后选择"}</option>
            {([["快照持仓", held], ["其他候选", searched]] as const).map(([label, items]) =>
              items.length > 0 && <optgroup key={label} label={label}>{items.map(item =>
                <option key={item.instrument_id} value={item.instrument_id}>
                  {item.symbol} · {item.name} · {displayCode(item.asset_type)} · {item.currency} · {item.instrument_id}
                </option>
              )}</optgroup>,
            )}
          </Select></FormField><div id={`${uid}-${row.id}-instrument`}>{attempted && <ErrorNote role="alert">{errors.rows[index]?.instrument_id}</ErrorNote>}</div></div>
          <div><FormField label={`候选假设价 ${index + 1}`} required={Boolean(row.instrument_id)}><Input required={Boolean(row.instrument_id)} disabled={!row.instrument_id} inputMode="decimal" maxLength={64} value={draft.price} aria-invalid={attempted && Boolean(row.instrument_id && errors.rows[index]?.price)} aria-describedby={`${uid}-${row.id}-price`} onChange={event => updateRow(row.id, { price: event.target.value })} /></FormField><div id={`${uid}-${row.id}-price`}>{attempted && row.instrument_id && <ErrorNote role="alert">{errors.rows[index]?.price}</ErrorNote>}</div></div>
        </div>
        <p>{row.market === "A_SHARE" ? "A 股买入单位尚未确认：只比较理论金额与集中度，股数估计不是委托数量。" : "美股按普通整股情景测算。"} 价格是你输入的假设，币种须与账户一致。</p>
        <Disclosure variant="compact" title={`填写候选 ${index + 1} 的判断依据`}>
          <div className={styles.fields}>
            <FormField label={`我的理由 ${index + 1}`}><Textarea maxLength={3000} value={draft.rationale} disabled={!row.instrument_id} onChange={event => updateRow(row.id, { rationale: event.target.value })} /></FormField>
            <FormField label={`反证或放弃条件 ${index + 1}`}><Textarea maxLength={3000} value={draft.invalidation} disabled={!row.instrument_id} onChange={event => updateRow(row.id, { invalidation: event.target.value })} /></FormField>
            <FormField label={`观察或持有期限 ${index + 1}`}><Input maxLength={300} value={draft.horizon} disabled={!row.instrument_id} onChange={event => updateRow(row.id, { horizon: event.target.value })} /></FormField>
            <FormField label={`相对其他去向的机会成本 ${index + 1}`}><Textarea maxLength={3000} value={draft.opportunityCost} disabled={!row.instrument_id} onChange={event => updateRow(row.id, { opportunityCost: event.target.value })} /></FormField>
          </div><p>这些文字只用于当前比较与复制摘要，不交给模型，也不保存为正式判断。</p>
        </Disclosure>
        {rows.length > 2 && <Button onClick={() => { invalidate(); forget(row.id); setRows(old => old.filter(item => item.id !== row.id)); }}>移除候选 {index + 1}</Button>}
      </section>;
      })}
      <FormActions className={styles.actions}><Button disabled={rows.length >= 3} onClick={() => { invalidate(); setRows(old => [...old, newRow(++nextRow.current)]); }}>增加一个候选</Button><Button variant="primary" disabled={busy} onClick={() => { void calculate(); }}>{busy ? "正在比较去向…" : "比较同一笔资金"}</Button></FormActions>
      <ErrorNote role="alert">{error}</ErrorNote>
      {result && <section aria-label="资金去向比较结果">
        <h3>共同基准与独立去向</h3>
        <p>各方案比较同一笔预算的独立去向。{result.revalued_nav === null
          ? "共同净资产无法核实，持仓集中度留空。"
          : "按全部候选的假设价重估已有持仓，各方案共用重估净资产。"}</p>
        <DescriptionList columns={2} items={[
          { label: "共同重估净资产", value: previewValue(result.revalued_nav, ` ${result.account.currency}`) },
          { label: "固定预算 / 原账面现金", value: `${result.inputs.allocation} / ${previewValue(result.account.cash)} ${result.account.currency}` },
        ]} />
        <section className={styles.candidate} aria-label="留现金方案"><h3>留现金</h3><p>新增投入：0。未用预算：{result.cash_alternative.unspent_allocation} {result.account.currency}。剩余账面现金：{previewValue(result.cash_alternative.residual_cash, ` ${result.account.currency}`)}。</p></section>
        {result.alternatives.map((item, index) => <section key={item.instrument_id} className={styles.candidate} aria-label={`候选结果 ${index + 1}`}>
          <h3>{item.symbol} · {item.name}</h3><p>{item.instrument_id} · 用户假设价 {item.assumed_price} {item.currency} · {statusText(item.status)} · {opportunityFunding(item.funding_status)}</p>
          <DescriptionList columns={2} items={[
            { label: "拟增加股数", value: previewValue(item.quantity_added) },
            ...(item.theoretical_quantity === null ? [] : [{ label: "A 股理论数量估计（非委托量）", value: item.theoretical_quantity }]),
            { label: "拟投入 / 未用预算", value: `${previewValue(item.allocated)} / ${previewValue(item.unspent_allocation)} ${result.account.currency}` },
            { label: "剩余账面现金", value: previewValue(item.residual_cash, ` ${result.account.currency}`) },
            { label: "持仓股数 前 → 后", value: `${previewValue(item.before?.quantity)} → ${previewValue(item.after?.quantity)}` },
            { label: "持仓市值 前 → 后", value: `${previewValue(item.before?.market_value, ` ${item.currency}`)} → ${previewValue(item.after?.market_value, ` ${item.currency}`)}` },
            { label: "该持仓集中度 前 → 后", value: `${previewValue(item.before?.weight_percent, "%")} → ${previewValue(item.after?.weight_percent, "%")}` },
          ]} />
          {item.warning_codes.length > 0 && <ul>{item.warning_codes.map(code => <li key={code}>{opportunityWarning(code)}</li>)}</ul>}
        </section>)}
        {result.baseline_assets.length > 0 && <Disclosure variant="compact" title="核对共同基准中的持仓">
          <div className={styles.table} role="region" aria-label="共同基准持仓" tabIndex={0}>
            <Table>
              <thead><tr>
                <th scope="col">标的 / 依据</th><th scope="col">原持仓股数</th>
                <th scope="col">原快照市值 → 基准市值</th><th scope="col">基准权重</th>
              </tr></thead>
              <tbody>{result.baseline_assets.map(item => <tr key={item.instrument_id}>
                <th scope="row">{item.instrument_id}<br />{item.basis === "USER_ASSUMED_PRICE" ? "用户假设价重估" : "快照市值"}</th>
                <td>{previewValue(item.quantity)}</td>
                <td>{previewValue(item.saved_market_value)} → {item.market_value} {result.account.currency}</td>
                <td>{item.weight_percent}%</td>
              </tr>)}</tbody>
            </Table>
          </div>
        </Disclosure>}
        <ul>{result.warning_codes.map(code => <li key={code}>{opportunityWarning(code)}</li>)}</ul>
        <p>集中度百分比显示到小数点后 6 位。完整组合风险、未来收益、费用、融资、交收、挂单预留及可执行购买力未评估。</p>
        <FormField label="我目前的资金去向倾向"><Select value={preference} onChange={event => { clearCopy(); setPreference(event.target.value); }}><option value="">待决定</option><option value="cash">留现金</option>{result.alternatives.map(item => <option key={item.instrument_id} value={item.instrument_id}>{item.symbol} · {item.instrument_id}</option>)}</Select></FormField>
        {preference === "cash" && <FormField label="留现金的理由"><Textarea maxLength={3000} value={cashReason} onChange={event => { clearCopy(); setCashDraft({ scope: cashScope, reason: event.target.value }); }} /></FormField>}
        <ActionGroup className={styles.actions}><Button onClick={() => { void copy(); }}>复制比较摘要</Button>{copied && <span role="status">已复制；尚未保存为研究判断或交易计划。</span>}</ActionGroup>
        {copyText !== null && <FormField label="手动复制比较摘要"><Textarea readOnly rows={12} value={copyText} /><p>自动复制未成功，请从这里手动复制；没有发送给任何服务。</p></FormField>}
      </section>}
    </div>
  </Card>;
}
