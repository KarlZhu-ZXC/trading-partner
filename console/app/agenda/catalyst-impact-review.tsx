"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { authenticatedFetch, responseErrorMessage, useApi, listOf } from "../lib/api";
import { asRecord, textStringified as display } from "../lib/coerce";
import { useNoteDraftGuard } from "../lib/note-draft-guard";
import { impactPath, impactRequestDigest, matchesImpactContext, matchesImpactReceipt, type ImpactBinding, type ImpactRequest } from "../lib/catalyst-impact-review";
import { ActionButton, Button, Card, DescriptionList, Disclosure, ErrorNote, FieldLabel, Select, Textarea, formatDate } from "../components/ui";

type Dict = Record<string, unknown>;
const empty = { affected_assumption: "", valuation_impact: "", review_condition: "", authorization_note: "" };

class ImpactRequestFailure extends Error {
  constructor(message: string, readonly definitelyNotSaved: boolean) { super(message); }
}
async function impactPost(path: string, request: ImpactRequest): Promise<{ data: Dict | null }> {
  const response = await authenticatedFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
  if (!response.ok) {
    const payload = asRecord(await response.clone().json().catch(() => ({})));
    const detail = asRecord(payload.detail);
    throw new ImpactRequestFailure(await responseErrorMessage(response), [401, 403, 422].includes(response.status) || detail.save_state === "NOT_SAVED");
  }
  return response.json() as Promise<{ data: Dict | null }>;
}

function SavedImpact({ value }: { value: Dict }) {
  const event = asRecord(value.event), note = asRecord(value.user_note), valuation = asRecord(value.valuation);
  return <Disclosure title={`已保存影响 · ${display(value.journal_id)}`}>
    <p>{display(event.title)} · {display(event.agenda_item_id)} · v{display(event.version)} · {formatDate(value.created_at)}</p>
    <DescriptionList items={[
      { label: "复核时预期的问题", value: display(event.expected_question) },
      { label: "复核结果", value: display(event.outcome_note), detail: `${formatDate(event.outcome_occurred_at)} · 记录时间 ${formatDate(event.recorded_at)}` },
      { label: "受影响假设", value: display(note.affected_assumption) },
      { label: "估值影响", value: display(note.valuation_impact) },
      { label: "重新检查或操作条件", value: display(note.review_condition) },
      { label: "已存估值版本", value: value.valuation === null ? "未关联" : display(valuation.journal_id) },
    ]} />
  </Disclosure>;
}

export function CatalystImpactReview({ binding, onClose, onDirty }: { binding: ImpactBinding; onClose: () => void; onDirty: (dirty: boolean) => void }) {
  const query = useApi<{ data: Dict }>(`${impactPath(binding)}?version=${binding.version}`);
  const data = matchesImpactContext(query.data?.data, binding) ? query.data!.data : null;
  const [form, setForm] = useState(empty);
  const [valuation, setValuation] = useState("");
  const [pending, setPending] = useState<ImpactRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Dict | null>(null);
  const [error, setError] = useState("");
  const region = useRef<HTMLElement | null>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  const dirty = Object.values(form).some(value => Boolean(value.trim())) || Boolean(valuation || pending || busy);
  useNoteDraftGuard(dirty);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => { active.current = true; region.current?.focus(); region.current?.scrollIntoView({ block: "start" }); return () => { active.current = false; }; }, []);

  async function save(checkOnly = false) {
    if (inFlight.current || (!pending && (!data || !form.affected_assumption.trim() || !form.authorization_note.trim()))) return;
    const recovering = pending !== null;
    let dispatched = false;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const request: ImpactRequest = pending ?? {
        event_version: binding.version, subject_id: binding.subjectId, instrument_id: binding.instrumentId,
        as_of: data!.as_of as string, valuation_journal_id: valuation || null, ...form,
        confirmed: true, idempotency_key: `impact:${crypto.randomUUID()}`,
      };
      const digest = await impactRequestDigest(binding.agendaItemId, request);
      let response = await impactPost(`${impactPath(binding)}/receipt`, request);
      if (!active.current) return;
      if (response.data === null && !checkOnly) {
        dispatched = true; setPending(request);
        response = await impactPost(impactPath(binding), request);
      }
      if (!active.current) return;
      if (response.data === null) { setError("未找到回执。重试 相同保存提交已保存的文本和关键内容。"); return; }
      if (!matchesImpactReceipt(response.data, binding, request, digest)) throw new Error("回执信息与本次复核内容不一致，请重新核对回执。");
      setReceipt(response.data); setPending(null); setForm(empty); setValuation("");
    } catch (cause) {
      if (active.current) {
        // A failed read/digest has no write outcome to recover. A previously unknown
        // write stays pinned even if a later attempt is rejected.
        if (!recovering && dispatched && cause instanceof ImpactRequestFailure && cause.definitelyNotSaved) setPending(null);
        setError(cause instanceof Error ? cause.message : "保存结果未知。请核对回执后再重试。");
      }
    } finally { inFlight.current = false; if (active.current) setBusy(false); }
  }

  const event = asRecord(data?.event), choices = listOf<Dict>(data, "valuation_versions");
  const selected = choices.find(value => value.journal_id === valuation);
  const selectedSnapshot = asRecord(selected?.snapshot), assumptions = asRecord(selectedSnapshot.assumptions), valuationSource = asRecord(selectedSnapshot.source);
  return <Card kicker="个人复核" title="催化事件-结果-影响">
    <section ref={region} tabIndex={-1} aria-label="催化事件结果影响复核">
      <p>{binding.agendaItemId} · v{binding.version}此笔记记录你对保存结果的解读。保存不会改变研究判断、估值版本、交易计划和提醒。</p>
      <Button disabled={busy} onClick={onClose}>关闭影响复核</Button>
      {query.loading ? <p role="status">正在阅读已保存的事件…</p> : !data || query.error ? <><ErrorNote role="alert">确切事件不可获得。请重新读取，您的草稿将保留在此处。</ErrorNote><Button onClick={query.refresh}>重试事件读取</Button></> : <>
        <DescriptionList columns={2} items={[
          { label: "事件", value: display(event.title) },
          { label: "研究标的/标的", value: `${display(event.subject_id)} / ${display(event.instrument_id)}` },
          { label: "预期问题", value: display(event.expected_question) },
          { label: "记录结果", value: display(event.outcome_note) },
          { label: "结果发生", value: formatDate(event.outcome_occurred_at) },
          { label: "结果已记录", value: formatDate(event.recorded_at) },
          { label: "来源", value: `${displayCode(event.source_vendor)} · ${display(event.source_reference)}` },
          { label: "关联事实", value: [event.linked_event_id, event.linked_report_id, event.linked_evidence_id].filter(Boolean).map(String).join(" · ") || "无" },
        ]} />
        <p>数据读取时间 {formatDate(data.as_of)}后续事件修正不会替代此版本。</p>
        <label><FieldLabel>已存估值版本</FieldLabel><Select aria-label="已存估值版本" value={valuation} disabled={busy || Boolean(pending)} onChange={event => setValuation(event.target.value)}>
          <option value="">无估值关联</option>
          {choices.map(item => <option key={display(item.journal_id)} value={display(item.journal_id)}>{display(item.journal_id)} · {formatDate(item.created_at)}</option>)}
        </Select></label>
        {typeof data.unavailable_valuation_count === "number" && data.unavailable_valuation_count > 0 && <ErrorNote>部分已保存的估值版本来源详情不完整或不一致，无法关联。您可继续操作而不使用估值。</ErrorNote>}
        <p>估值链接是可选的。没有估值的A股事件和复核仍可保存。</p>
        {selected && <Disclosure title="选定的估值假设"><DescriptionList items={[
          { label: "理由", value: display(assumptions.rationale) },
          { label: "归一化因子 / P/E", value: `${display(assumptions.normalization_factor)} / ${display(assumptions.pe_multiple)}` },
          { label: "每股价值", value: `${display(selectedSnapshot.per_share_value)} ${display(valuationSource.currency)}` },
          { label: "已报告稀释后每股收益", value: display(valuationSource.eps_diluted), detail: `${display(valuationSource.source)} · ${display(valuationSource.period_end)}` },
        ]} /></Disclosure>}
        {([
          ["affected_assumption", "受影响假设", true],
          ["valuation_impact", "估值影响", false],
          ["review_condition", "重新检查或操作条件", false],
          ["authorization_note", "保存理由", true],
        ] as const).map(([field, label, required]) => <label key={field}><FieldLabel required={required}>{label}</FieldLabel><Textarea required={required} aria-required={required} rows={3} maxLength={field === "authorization_note" ? 500 : 3000} disabled={busy || Boolean(pending)} value={form[field]} onChange={event => setForm(value => ({ ...value, [field]: event.target.value }))} /></label>)}
        {pending && <p>保存结果尚未确定。您的完整文本、事件、估值和保存键已保留，编辑将在收到回执后恢复。</p>}
        <ErrorNote role="alert">{error}</ErrorNote>
        {pending && <Button disabled={busy} onClick={() => { void save(true); }}>检查保存回执</Button>}
        <ActionButton busy={busy} disabled={!pending && (!form.affected_assumption.trim() || !form.authorization_note.trim())} onClick={() => { void save(); }}>{pending ? "按原请求重试保存" : "保存个人影响笔记"}</ActionButton>
        {receipt && <><p role="status">个人影响笔记已保存 · {display(receipt.journal_id)}</p><SavedImpact value={receipt} /></>}
        {data.history_truncated === true && <ErrorNote>历史记录仅限于本范围内的最新500条日志记录。更早保存的笔记仍保留在日志中。</ErrorNote>}
        {listOf<Dict>(data, "history").filter(item => item.journal_id !== receipt?.journal_id).map(item => <SavedImpact key={display(item.journal_id)} value={item} />)}
      </>}
    </section>
  </Card>;
}
