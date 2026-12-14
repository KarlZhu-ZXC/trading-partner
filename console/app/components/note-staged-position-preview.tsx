"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useId, useRef, useState } from "react";
import { postApi } from "../lib/api";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { previewValue, validatePositionInputs, type PositionInputErrors } from "../lib/note-position-preview";
import { matchesStagedPreview, stagedRows, stagedSummary, stagedWarning, STAGED_LIMITS, type StageInput, type StagedPositionPreview } from "../lib/note-staged-position-preview";
import { FormActions, Button, ConfirmationDialog, DescriptionList, Disclosure, ErrorNote, FormField, Input, Table, Textarea } from "./ui";
import { NotePositionAccountLookup, NotePositionAccountSelect, useNotePositionAccounts } from "./note-position-accounts";
import styles from "../styles/note-position-preview.module.css";

type Props = { revision: string; instrumentId: string | null; onSummaryChange: (value: { summary: string; valid: boolean }) => void; onDirtyChange: (dirty: boolean) => void };
const emptyStage = (): StageInput => ({ price: "", target_percent: "", stress_price: null, condition: "" });

export function NoteStagedPositionPreview(props: Props) {
  return <Editor key={`${props.revision}:${props.instrumentId ?? "unmapped"}`} {...props} />;
}

function Editor({ revision, instrumentId, onSummaryChange, onDirtyChange }: Props) {
  const [stages, setStages] = useState<StageInput[]>([emptyStage()]);
  const [errors, setErrors] = useState<PositionInputErrors[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { accounts, account, snapshot, loading, loadAccounts, selectSnapshot } =
    useNotePositionAccounts(revision, instrumentId, setError);
  const [dirty, setDirty] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [omitted, setOmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingAccount, setPendingAccount] = useState<string | null>(null);
  const [result, setResult] = useState<StagedPositionPreview | null>(null);
  const callbacks = useRef({ onSummaryChange, onDirtyChange });
  callbacks.current = { onSummaryChange, onDirtyChange };
  const request = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  useNoteDraftGuard(invalid);
  useEffect(() => {
    callbacks.current.onSummaryChange({ summary: result ? stagedSummary(result) : omitted ? "A3：用户已明确省略本次未完成的分阶段假设。" : "A3：未计算分阶段假设。", valid: !invalid });
    callbacks.current.onDirtyChange(dirty);
  }, [result, omitted, invalid, dirty]);
  useEffect(() => () => { request.current += 1; controller.current?.abort(); }, []);

  function invalidate() {
    request.current += 1; controller.current?.abort(); setBusy(false);
    setResult(null); setInvalid(true); setOmitted(false); setDirty(true); setError(null);
  }
  function chooseAccount(value: string) {
    selectSnapshot(value); invalidate();
    setStages([emptyStage()]); setErrors([]); setPendingAccount(null);
  }
  function updateStage(index: number, field: keyof StageInput, value: string) {
    invalidate();
    const next = stages.map((stage, item) => item === index ? { ...stage, [field]: field === "stress_price" ? value || null : value } : stage);
    setStages(next); if (errors.length) setErrors(next.map(validatePositionInputs));
  }
  async function calculate() {
    if (!account || !instrumentId || busy) return;
    const inputs = stages.map(stage => ({ ...stage, price: stage.price.trim(), target_percent: stage.target_percent.trim(), stress_price: stage.stress_price?.trim() || null, condition: stage.condition.trim() }));
    const validation = inputs.map(validatePositionInputs);
    setErrors(validation);
    const first = validation.findIndex(item => Object.keys(item).length);
    if (first >= 0) {
      invalidate(); form.current?.querySelector<HTMLInputElement>(`[name="stage-${first}-${Object.keys(validation[first])[0]}"]`)?.focus(); return;
    }
    const version = ++request.current;
    controller.current?.abort(); controller.current = new AbortController();
    setBusy(true); setInvalid(true); setDirty(true); setOmitted(false); setResult(null); setError(null);
    try {
      const response = await postApi<{ data: StagedPositionPreview }>(`/api/note-desk/${encodeURIComponent(revision)}/staged-position-preview`, {
        snapshot_id: snapshot, instrument_id: instrumentId, stages: inputs,
      }, { signal: controller.current.signal });
      if (version !== request.current) return;
      if (!matchesStagedPreview(response.data, revision, instrumentId, account, inputs)) throw new Error("scope mismatch");
      setResult(response.data); setInvalid(false);
    } catch { if (version === request.current) setError("未取得匹配当前输入的分阶段结果。输入与原始快照保留，请重试。"); }
    finally { if (version === request.current) setBusy(false); }
  }

  return <Disclosure title="顺序分阶段假设（A3）">
    <section aria-label="顺序分阶段仓位假设" className={styles.root}>
      <p>最多三个阶段，按下列顺序承接上一步的假设股数和余额。每阶段目标是该阶段价格重估后的净资产比例，不是新增比例。与上方独立方案比较分别计算。</p>
      {!instrumentId ? <p>缺少精确标的映射，暂不能测算分阶段仓位。</p> : <>
        <NotePositionAccountLookup label="分阶段账户快照截止日 (UTC)" button="读取分阶段账户快照" loading={loading} onLoad={loadAccounts} />
        <p>日期留空时读取最新的本地快照。重新读取会保留已选快照。</p>
        <form ref={form} noValidate onSubmit={event => { event.preventDefault(); void calculate(); }}>
          <NotePositionAccountSelect label="分阶段账户快照" accounts={accounts} snapshot={snapshot}
            onChange={id => { if (dirty) setPendingAccount(id); else chooseAccount(id); }} />
          {account && <DescriptionList columns={2} items={[
            { label: "原始快照 / 币种", value: `${account.snapshot_id} / ${account.currency}` },
            { label: "原始截至 / 读取时间", value: `${account.account_as_of} / ${account.fetched_at}` },
            { label: "原始净资产 / 市值", value: `${previewValue(account.net_assets)} / ${previewValue(account.market_value)}` },
            { label: "原始股数 / 现金 / 可卖量", value: `${previewValue(account.quantity)} / ${previewValue(account.cash)} / ${previewValue(account.sellable_quantity)}` },
            { label: "原始持仓覆盖", value: displayCode(account.positions_coverage) },
          ]} />}
          {stages.map((stage, index) => <section key={index} aria-label={`阶段 ${index + 1} 输入`}>
            <h4>阶段 {index + 1}</h4><div className={styles.fields}>
              {(["price", "target_percent", "stress_price"] as const).map(field => {
                const label = { price: "假设价", target_percent: "目标仓位 %", stress_price: "压力价" }[field];
                const message = errors[index]?.[field];
                return <div key={field}><FormField label={`阶段 ${index + 1} ${label}`} required={field !== "stress_price"}><Input required={field !== "stress_price"} name={`stage-${index}-${field}`} inputMode="decimal" maxLength={64} value={stage[field] ?? ""} aria-invalid={Boolean(message)} aria-describedby={`${id}-help${message ? ` ${id}-${index}-${field}-error` : ""}`} onChange={event => updateStage(index, field, event.target.value)} /></FormField>
                  {message && <div id={`${id}-${index}-${field}-error`}><ErrorNote role="alert">{message}</ErrorNote></div>}</div>;
              })}
              <FormField label={`阶段 ${index + 1} 用户条件`}><Textarea maxLength={1000} value={stage.condition} onChange={event => updateStage(index, "condition", event.target.value)} /></FormField>
            </div>
            {stages.length > 1 && <Button onClick={() => { invalidate(); setStages(old => old.filter((_, item) => item !== index)); setErrors([]); }}>移除阶段 {index + 1}</Button>}
          </section>)}
          <p id={`${id}-help`}>价格均使用账户币种；目标填 5 表示占该阶段净资产 5%，0 表示目标清仓。压力价可空，填 0 表示跌至零；用户条件仅作文字记录。</p>
          <FormActions className={styles.actions}>
            <Button disabled={stages.length >= 3} onClick={() => { invalidate(); setStages(old => [...old, emptyStage()]); setErrors([]); }}>添加下一阶段</Button>
            <Button type="submit" variant="primary" disabled={!account || busy}>{busy ? "正在测算阶段…" : "测算顺序阶段"}</Button>
            {invalid && <Button onClick={() => { request.current += 1; controller.current?.abort(); setBusy(false); setResult(null); setInvalid(false); setOmitted(true); }}>省略本次分阶段假设</Button>}
          </FormActions>
        </form>
      </>}
      <ErrorNote role="alert">{error}</ErrorNote>
      {invalid && <p role="status">分阶段输入尚未完成测算；请重新测算或明确省略，再附到结论。</p>}
      {omitted && <p role="status">摘要将省略本次分阶段假设，输入仍在本页保留。</p>}
      {result && <section aria-label="分阶段测算结果">
        <p>整体状态：{displayCode(result.status)}；原始快照保持不变，下方均是假设阶段状态。</p>
        {result.stages.map(stage => <section key={stage.index} aria-label={`阶段 ${stage.index} 结果`}>
          <h4>阶段 {stage.index} · {displayCode(stage.status)}</h4><p>用户条件：{stage.inputs.condition || "未填写"}；假设价：{stage.inputs.price}；目标：{stage.inputs.target_percent}%；压力价：{stage.inputs.stress_price ?? "未填写"}</p>
          <p>本阶段重估净资产：{previewValue(stage.revalued_nav)} {result.account.currency}</p>
          <div className={styles.comparison} role="region" aria-label={`阶段 ${stage.index} 前后对比`} tabIndex={0}><Table><thead><tr><th scope="col">项目</th><th scope="col">阶段前</th><th scope="col">阶段后</th></tr></thead><tbody>{stagedRows(stage, result.account.currency).map(([label, before, after]) => <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td></tr>)}</tbody></Table></div>
          <DescriptionList columns={2} items={[
            { label: "理论调整股数 / 金额", value: `${previewValue(stage.theoretical_delta_quantity)} / ${previewValue(stage.theoretical_delta_value)}` },
            { label: "取整调整股数 / 金额", value: `${previewValue(stage.delta_quantity)} / ${previewValue(stage.delta_value)}` },
            { label: "累计资金占用（正为占用）", value: previewValue(stage.total_delta_value, ` ${result.account.currency}`) },
            { label: "假设现金缺口", value: previewValue(stage.cash_deficit, ` ${result.account.currency}`) },
            { label: "剩余原快照可卖量", value: previewValue(stage.original_sellable_remaining) },
            { label: "交易单位 / 依据", value: `${previewValue(stage.trade_unit)} / ${stage.trade_unit_basis}` },
          ]} />
          {stage.warning_codes.length > 0 && <ul>{stage.warning_codes.map(code => <li key={code}>{stagedWarning(code)}</li>)}</ul>}
        </section>)}
        <p>最终假设股数：{previewValue(result.final_quantity)}；最终假设现金：{previewValue(result.final_cash)}；累计资金占用：{previewValue(result.total_delta_value)} {result.account.currency}</p>
        <ul>{result.warning_codes.map(code => <li key={code}>{stagedWarning(code)}</li>)}</ul>
      </section>}
      <p>{STAGED_LIMITS}</p>
      <ConfirmationDialog open={pendingAccount !== null} title="切换分阶段账户？" description="分阶段输入和结果会清空；其他分析区域保持不变。" confirmLabel="切换分阶段账户" cancelLabel="保留阶段输入" onConfirm={() => chooseAccount(pendingAccount ?? "")} onCancel={() => setPendingAccount(null)} />
    </section>
  </Disclosure>;
}
