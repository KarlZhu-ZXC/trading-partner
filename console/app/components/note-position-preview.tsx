"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useId, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { matchesPreviewInputs, positionRows, positionSummary, positionWarning, previewValue, samePositionAccount, validatePositionInputs, POSITION_LIMITS, type PositionInputErrors, type PositionPreview } from "../lib/note-position-preview";
import { MAX_POSITION_SCENARIOS, positionComparisonRows, positionComparisonSummary, positionScenarioLabel, samePositionScope, type PositionScenario } from "../lib/note-position-comparison";
import { FormActions, Button, ConfirmationDialog, DescriptionList, ErrorNote, FormField, Input, Select, Table } from "./ui";
import { NotePositionAccountLookup, NotePositionAccountSelect, useNotePositionAccounts } from "./note-position-accounts";
import styles from "../styles/note-position-preview.module.css";

type Summary = { summary: string; valid: boolean };
type Props = { revision: string; instrumentId: string | null; onSummaryChange: (value: Summary) => void; onDirtyChange?: (dirty: boolean) => void };

export function NotePositionPreview(props: Props) {
  return <PositionPreviewEditor key={`${props.revision}:${props.instrumentId ?? "unmapped"}`} {...props} />;
}

function PositionPreviewEditor({ revision, instrumentId, onSummaryChange, onDirtyChange }: Props) {
  const [price, setPrice] = useState("");
  const [target, setTarget] = useState("");
  const [stress, setStress] = useState("");
  const [result, setResult] = useState<PositionPreview | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [omitted, setOmitted] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { accounts, account, snapshot, loading, loadAccounts, selectSnapshot } =
    useNotePositionAccounts(revision, instrumentId, setError);
  const [fieldErrors, setFieldErrors] = useState<PositionInputErrors>({});
  const [validationAttempted, setValidationAttempted] = useState(false);
  const [pendingAccount, setPendingAccount] = useState<string | null>(null);
  const [scenarios, setScenarios] = useState<PositionScenario[]>([]);
  const [scenarioName, setScenarioName] = useState("");
  const [preference, setPreference] = useState("");
  const scenarioSequence = useRef(0);
  useNoteDraftGuard(Boolean(scenarioName.trim()));
  const fieldId = useId();
  const form = useRef<HTMLFormElement>(null);
  const request = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onSummaryChange, onDirtyChange });
  callbacks.current = { onSummaryChange, onDirtyChange };

  useEffect(() => {
    const current = result && !scenarios.some(item => item.result === result) ? positionSummary(result) : omitted ? "A1：用户已明确省略当前未完成的测算；已加入比较的方案仍保留。" : scenarios.length ? "" : "A1：未计算仓位调整。";
    callbacks.current.onSummaryChange({ summary: [positionComparisonSummary(scenarios, preference), current].filter(Boolean).join("\n\n"), valid: !invalid });
    callbacks.current.onDirtyChange?.(dirty);
  }, [result, invalid, omitted, dirty, scenarios, preference]);

  useEffect(() => () => { request.current += 1; controller.current?.abort(); }, []);

  function invalidate() {
    request.current += 1; controller.current?.abort(); setBusy(false);
    setResult(null); setInvalid(true); setOmitted(false); setDirty(true); setError(null);
  }

  function chooseAccount(id: string) {
    selectSnapshot(id);
    invalidate(); setPrice(""); setTarget(""); setStress(""); setPendingAccount(null);
    setScenarios([]); setPreference(""); setScenarioName("");
    setFieldErrors({}); setValidationAttempted(false);
  }

  function addScenario() {
    if (!result || invalid || scenarios.length >= MAX_POSITION_SCENARIOS || scenarios.some(item => item.result === result)) return;
    if (scenarios.some(item => !samePositionScope(item.result, result))) {
      setError("方案的笔记、标的或账户快照不一致，无法加入同一比较。"); return;
    }
    const sequence = ++scenarioSequence.current;
    setScenarios(old => [...old, { id: `scenario-${sequence}`, name: scenarioName.trim() || `方案 ${sequence}`, result }]);
    setScenarioName(""); setDirty(true);
  }

  function changeInput(field: keyof PositionPreview["inputs"], value: string) {
    const inputs = { price, target_percent: target, stress_price: stress.trim() || null, [field]: value };
    invalidate();
    if (field === "price") setPrice(value);
    else if (field === "target_percent") setTarget(value);
    else setStress(value);
    if (validationAttempted) setFieldErrors(validatePositionInputs(inputs));
  }

  async function calculate() {
    if (!account || !instrumentId || busy) return;
    const inputs = { price: price.trim(), target_percent: target.trim(), stress_price: stress.trim() || null };
    const errors = validatePositionInputs(inputs);
    setValidationAttempted(true); setFieldErrors(errors);
    if (Object.keys(errors).length) {
      invalidate();
      form.current?.querySelector<HTMLInputElement>(`[name="${Object.keys(errors)[0]}"]`)?.focus();
      return;
    }
    const version = ++request.current;
    controller.current?.abort(); controller.current = new AbortController();
    setBusy(true); setInvalid(true); setResult(null); setOmitted(false); setDirty(true); setError(null);
    try {
      const response = await postApi<{ data: PositionPreview }>(`/api/note-desk/${encodeURIComponent(revision)}/position-preview`, {
        snapshot_id: snapshot, instrument_id: instrumentId, ...inputs,
      }, { signal: controller.current.signal });
      if (version !== request.current) return;
      if (response.data.note_revision_id !== revision || response.data.instrument_id !== instrumentId
        || response.data.snapshot_id !== snapshot || !samePositionAccount(response.data.account, account)
        || response.data.execution_effect !== false || !matchesPreviewInputs(response.data.inputs, inputs)) throw new Error("preview mismatch");
      setResult(response.data); setInvalid(false);
    } catch {
      if (version === request.current) setError("暂未取得有效测算结果，可能是连接或服务异常。输入和已选快照已保留，请重试；仍失败时可重新读取已保存账户。");
    } finally { if (version === request.current) setBusy(false); }
  }

  return <section className={styles.root} aria-label="仓位调整预览">
    <h3>仓位调整预览</h3>
    <p>先测算一个目标，再将结果加入比较，最多保留三个独立方案。价格、比例与压力价均为你的假设；刷新页面会丢失未保存输入。</p>
    {!instrumentId ? <p>笔记尚未精确映射到标的，不能计算仓位。不会根据正文猜测代码。</p> : <>
      <NotePositionAccountLookup label="账户快照截止日 (UTC)" button={accounts.length ? "重新读取已保存账户" : "读取已保存账户"} loading={loading} onLoad={loadAccounts} />
      <p>日期留空时读取最新的本地快照。重新读取会保留已选快照。</p>
      <form ref={form} noValidate onSubmit={event => { event.preventDefault(); void calculate(); }}>
        <div className={styles.fields}>
          <div><NotePositionAccountSelect label="账户快照" descriptionId={`${fieldId}-account-help`} accounts={accounts}
            snapshot={snapshot} onChange={id => { if (dirty) setPendingAccount(id); else chooseAccount(id); }} />
            <p id={`${fieldId}-account-help`}>先读取已保存账户，再选择用于本次比较的快照。</p>
          </div>
          <div><FormField label="假设成交价" required><Input required name="price" inputMode="decimal" aria-invalid={Boolean(fieldErrors.price)} aria-describedby={`${fieldId}-price-help${fieldErrors.price ? ` ${fieldId}-price-error` : ""}`} value={price} onChange={event => changeInput("price", event.target.value)} /></FormField>
            <p id={`${fieldId}-price-help`}>填写你用于测算的价格，使用所选账户币种{account ? `（${account.currency}）` : ""}。</p>
            {fieldErrors.price && <div id={`${fieldId}-price-error`}><ErrorNote role="alert">{fieldErrors.price}</ErrorNote></div>}
          </div>
          <div><FormField label="目标仓位（占账户净资产 %）" required><Input required name="target_percent" inputMode="decimal" aria-invalid={Boolean(fieldErrors.target_percent)} aria-describedby={`${fieldId}-target-help${fieldErrors.target_percent ? ` ${fieldId}-target-error` : ""}`} value={target} onChange={event => changeInput("target_percent", event.target.value)} /></FormField>
            <p id={`${fieldId}-target-help`}>填 5 表示调整后占净资产 5%；填 0 表示目标清仓。无需输入 %。</p>
            {fieldErrors.target_percent && <div id={`${fieldId}-target-error`}><ErrorNote role="alert">{fieldErrors.target_percent}</ErrorNote></div>}
          </div>
          <div><FormField label="压力价"><Input name="stress_price" inputMode="decimal" aria-invalid={Boolean(fieldErrors.stress_price)} aria-describedby={`${fieldId}-stress-help${fieldErrors.stress_price ? ` ${fieldId}-stress-error` : ""}`} value={stress} onChange={event => changeInput("stress_price", event.target.value)} /></FormField>
            <p id={`${fieldId}-stress-help`}>可留空跳过压力测算；填 0 表示价格跌至零的情景，币种与假设价相同。</p>
            {fieldErrors.stress_price && <div id={`${fieldId}-stress-error`}><ErrorNote role="alert">{fieldErrors.stress_price}</ErrorNote></div>}
          </div>
        </div>
        {account && <>
          <DescriptionList columns={2} items={[
            { label: "账户 / 币种", value: `${account.account_ref} / ${account.currency}` },
            { label: "来源 / 环境 / 快照", value: `${displayCode(account.provider)} / ${displayCode(account.environment, "未知")} / ${account.snapshot_id}` },
            { label: "账户截至 / 读取时间", value: `${account.account_as_of} / ${account.fetched_at}` },
            { label: "持仓覆盖", value: displayCode(account.positions_coverage) },
            { label: "快照净资产 / 现金", value: `${previewValue(account.net_assets)} / ${previewValue(account.cash)}` },
            { label: "快照股数 / 可卖量", value: `${previewValue(account.quantity)} / ${previewValue(account.sellable_quantity)}` },
            { label: "快照市值", value: previewValue(account.market_value) },
            { label: "快照价格 / 价格时间", value: `${previewValue(account.market_price)} / ${account.market_price_at ?? "未知"}` },
          ]} />
          {account.market_price && account.market_price_at && <Button onClick={() => changeInput("price", account.market_price!)}>将快照价格用作假设价</Button>}
          {account.warning_codes?.map(code => <p key={code}>{positionWarning(code)}</p>)}
        </>}
        <FormActions className={styles.actions}>
          {invalid && <Button onClick={() => { request.current += 1; controller.current?.abort(); setBusy(false); setResult(null); setInvalid(false); setOmitted(true); }}>省略本次仓位预览</Button>}<Button type="submit" variant="primary" disabled={!account || busy}>{busy ? "正在测算…" : "测算"}</Button></FormActions>
      </form>
    </>}
    <ErrorNote role="alert">{error}</ErrorNote>
    {invalid && <p role="status">当前输入尚未完成测算。请重新测算，或明确省略 A1 后附入其余思考。</p>}
    {omitted && <p role="status">本次摘要将省略仓位预览；输入仍在本页保留。</p>}
    {result && <>
      <p>计算状态：{displayCode(result.status)}；重估账户净资产：{previewValue(result.revalued_nav, ` ${result.account.currency}`)}</p>
      <div className={styles.comparison} role="region" aria-label="仓位前后对比" tabIndex={0}><Table><thead><tr><th scope="col">项目</th><th scope="col">维持现状</th><th scope="col">本次调整</th></tr></thead><tbody>{positionRows(result).map(([label, before, after]) => <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td></tr>)}</tbody></Table></div>
      <DescriptionList columns={2} items={[
        { label: "理论目标股数", value: previewValue(result.theoretical_target_quantity) },
        { label: "理论调整股数 / 金额", value: `${previewValue(result.theoretical_delta_quantity)} / ${previewValue(result.theoretical_delta_value, ` ${result.account.currency}`)}` },
        { label: "交易单位 / 依据", value: `${previewValue(result.trade_unit)} / ${result.trade_unit_basis ?? "未知"}` },
        { label: "压力损失增量", value: result.inputs.stress_price === null ? "未计算" : previewValue(result.stress_loss_delta, ` ${result.account.currency}`) },
      ]} />
      {result.warning_codes.length > 0 && <ul>{result.warning_codes.map(code => <li key={code}>{positionWarning(code)}</li>)}</ul>}
      <div className={styles.fields}><FormField label="方案名称"><Input maxLength={60} value={scenarioName} onChange={event => { setScenarioName(event.target.value); setDirty(true); }} /></FormField></div>
      <Button disabled={scenarios.length >= MAX_POSITION_SCENARIOS || scenarios.some(item => item.result === result)} onClick={addScenario}>加入方案比较</Button>
    </>}
    {scenarios.length > 0 && <section aria-label="独立仓位方案比较">
      <h4>独立仓位方案比较</h4>
      <p>各方案从同一个账户快照出发，表中为各自的“维持 → 调整”。假设价格不同时，净资产也会分别重估；这些方案不连续执行，也不能相加。继续修改上面的价格或比例可测算另一个方案。</p>
      <div className={styles.comparison} role="region" aria-label="仓位方案比较表" tabIndex={0}><Table>
        <thead><tr><th scope="col">项目</th>{scenarios.map((item, index) => <th key={item.id} scope="col">{positionScenarioLabel(item, index)}</th>)}</tr></thead>
        <tbody>{positionComparisonRows(scenarios).map(([label, ...values]) => <tr key={label}><th scope="row">{label}</th>{values.map((value, index) => <td key={scenarios[index].id}>{value}</td>)}</tr>)}</tbody>
      </Table></div>
      {scenarios.map((item, index) => <div key={item.id}>
        <p>{positionScenarioLabel(item, index)}：{item.result.warning_codes.map(positionWarning).join("；") || "无额外数据警告"}</p>
        <Button onClick={() => { setScenarios(old => old.filter(value => value.id !== item.id)); if (preference === item.id) setPreference(""); setDirty(true); }}>移除方案：{positionScenarioLabel(item, index)}</Button>
      </div>)}
      <FormField label="当前倾向"><Select value={preference} onChange={event => { setPreference(event.target.value); setDirty(true); }}>
        <option value="">待决定</option><option value="KEEP_CURRENT">维持现状</option>{scenarios.map((item, index) => <option key={item.id} value={item.id}>{positionScenarioLabel(item, index)}</option>)}
      </Select></FormField>
      <p>倾向和各方案会随“附到我的结论”进入可编辑文字；保存个人结论后才有已存记录。</p>
    </section>}
    <p>{POSITION_LIMITS}</p>
    <ConfirmationDialog open={pendingAccount !== null} title="切换账户快照？" description="本区域的价格、目标、压力价及比较方案会清空，旧测算会失效；判断依据与其他文字保留。" confirmLabel="切换账户" cancelLabel="保留当前输入" onConfirm={() => chooseAccount(pendingAccount ?? "")} onCancel={() => setPendingAccount(null)} />
  </section>;
}
