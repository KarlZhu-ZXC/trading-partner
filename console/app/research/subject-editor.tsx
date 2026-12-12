"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MultiSelectAutosuggest } from "../components/multi-select-autosuggest";
import { useResearchDraftGuard } from "../lib/research-draft-guard";
import { reveal } from "../lib/reading-focus";
import { ActionButton, Card, ConfirmationDialog, ErrorNote, FormActions, FormField, Button, Input, Select, Textarea } from "../components/ui";
import { textDash as text } from "../lib/coerce";
import { type Dict, type SubjectDraft, type SubjectAggregate, splitList, SUBJECT_TYPES, optionLabel } from "./research-library";

export function Field(props: { label: string; children: ReactNode; className?: string; required?: boolean }) {
  return <FormField {...props} className={`research-field ${props.className ?? ""}`} />;
}

export type InstrumentSuggestion = { instrument_id: string; symbol: string; name: string; market: string; asset_type: string; exchange?: string };
export const CANDIDATE_MARKETS = ["US", "A_SHARE", "KR", "CME", "OTC"];

export function instrumentMarket(instrumentId: unknown): string {
  const market = String(instrumentId ?? "").split(":")[1];
  return CANDIDATE_MARKETS.includes(market) ? market : "US";
}

export function instrumentSuggestions(envelope: Dict): InstrumentSuggestion[] {
  const data = envelope.data && typeof envelope.data === "object" ? envelope.data as Dict : null;
  const instrument = data?.instrument && typeof data.instrument === "object" ? data.instrument as Dict : null;
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const firstError = Array.isArray(envelope.errors) ? envelope.errors[0] as Dict | undefined : undefined;
  const details = firstError?.details && typeof firstError.details === "object" ? firstError.details as Dict : null;
  const previews = Array.isArray(details?.candidates_preview) ? details.candidates_preview : [];
  const source = instrument ? [instrument, ...candidates, ...previews] : [...candidates, ...previews];
  const unique = new Map<string, InstrumentSuggestion>();
  source.forEach((item) => {
    if (!item || typeof item !== "object") return;
    const value = item as Dict;
    const instrumentId = text(value.instrument_id);
    if (!instrumentId) return;
    unique.set(instrumentId, { instrument_id: instrumentId, symbol: text(value.symbol), name: text(value.name, text(value.symbol, instrumentId)), market: text(value.market), asset_type: text(value.asset_type), exchange: text(value.exchange) });
  });
  return [...unique.values()].slice(0, 10);
}

export function useSubjectChanges(open: boolean, draft: SubjectDraft, close: () => void) {
  const [baseline, setBaseline] = useState<SubjectDraft | null>(null);
  const [ask, setAsk] = useState(false);
  const changed = open && baseline !== null && JSON.stringify(baseline) !== JSON.stringify(draft);
  const guard = useResearchDraftGuard(changed, "研究档案有未保存的修改。要离开并放弃修改吗？");
  useLayoutEffect(() => {
    if (!open) { setAsk(false); setBaseline(null); }
  }, [open]);
  return {
    guard,
    touch: () => setBaseline(current => current ?? draft),
    cancel: () => changed ? setAsk(true) : close(),
    dialog: <ConfirmationDialog open={open && ask} title="放弃档案修改？" description="关闭后，本次未保存的内容将丢失。"
      closeLabel="关闭对话框" confirmLabel="放弃修改" cancelLabel="继续编辑" tone="warning"
      onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); close(); }} />,
  };
}

export function SubjectEditor({
  library,
  currentId,
  draft,
  editing,
  busy,
  error,
  onChange,
  onCancel,
  onSave,
}: {
  library: SubjectAggregate[];
  currentId?: string;
  draft: SubjectDraft;
  editing: boolean;
  busy: boolean;
  error?: string | null;
  onChange: (next: SubjectDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const form = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    form.current?.closest(".research-editor-card")?.scrollIntoView({ block: "start", behavior: "instant" });
    form.current?.querySelector<HTMLElement>("input:enabled, select:enabled")?.focus({ preventScroll: true });
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const linkedIds = splitList(draft.linkedSubjectIds);
  const options = library.flatMap(({ subject }) => {
    const id = subject?.subject_id;
    if (typeof id !== "string" || id === currentId) return [];
    const name = text(subject?.title, "未命名档案");
    const instrument = text(subject?.primary_instrument_id, "");
    return [{
      value: id, label: name + (instrument ? " · " + instrument.split(":").at(-1) : ""),
      description: [instrument, optionLabel(text(subject?.status, "").toLowerCase()), "…" + id.slice(-8)].filter(Boolean).join(" · "),
    }];
  });
  for (const id of linkedIds) {
    if (!options.some(item => item.value === id)) {
      options.push({ value: id, label: "暂不可读 · …" + id.slice(-8), description: "保留原关联" });
    }
  }
  const primaryInstrumentRequired = draft.subjectType === "company" || draft.subjectType === "catalyst";
  return (
    <Card className="research-editor-card" kicker={editing ? "档案信息 · 留痕更新" : "研究范围"} title={editing ? "编辑研究档案" : "新建研究档案"}>
      <p className="card-note">{editing ? "可修改标题、摘要、标签和关联档案。档案类型与主要标的在创建后固定。" : "在这里记录研究范围。创建后可继续编辑摘要和关联，研究判断与持仓保持不变。"}</p>
      <fieldset ref={form} className="research-form-grid" disabled={busy}>
        <Field label="档案类型" required={!editing} className={editing ? "research-field-immutable" : ""}><Select value={draft.subjectType} required={!editing} disabled={editing} onChange={(event) => onChange({ ...draft, subjectType: event.target.value })}>{SUBJECT_TYPES.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        <Field label="主要标的代码" required={!editing && primaryInstrumentRequired} className={editing ? "research-field-immutable" : ""}><Input value={draft.instrument} required={!editing && primaryInstrumentRequired} disabled={editing} onChange={(event) => onChange({ ...draft, instrument: event.target.value })} placeholder={draft.subjectType === "theme" ? "可留空" : "equity:US:NVDA"} /></Field>
        <Field label="标题" className="research-field-wide" required><Input value={draft.title} required onChange={(event) => onChange({ ...draft, title: event.target.value })} placeholder="例如，数据中心资本开支跟踪" /></Field>
        <Field label="摘要" className="research-field-wide" required><Textarea value={draft.summary} required onChange={(event) => onChange({ ...draft, summary: event.target.value })} rows={5} placeholder="记录要长期跟踪的问题、范围和边界" /></Field>
        <Field label="主题标签"><Input value={draft.tags} onChange={(event) => onChange({ ...draft, tags: event.target.value })} placeholder="用逗号分隔多个标签" /></Field>
        <MultiSelectAutosuggest label="关联研究档案" placeholder="按标题或标的查找" options={options} value={linkedIds}
          onChange={ids => onChange({ ...draft, linkedSubjectIds: ids.join(", ") })} />
      </fieldset>
      <ErrorNote role="alert">{error}</ErrorNote>
      <FormActions className="research-form-actions"><Button className="close-button" type="button" disabled={busy} onClick={onCancel}>取消</Button>
        <ActionButton onClick={() => {
          const invalid = Array.from(form.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:required,textarea:required") ?? [])
            .find(control => !control.value.trim());
          if (invalid) reveal(invalid, "nearest");
          onSave();
        }} busy={busy} busyLabel="保存中…" primary>{editing ? "保存档案" : "新建研究档案"}</ActionButton></FormActions>
    </Card>
  );
}
