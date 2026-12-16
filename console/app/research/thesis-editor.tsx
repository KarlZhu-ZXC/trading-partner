"use client";

import { displayCode } from "../lib/display-code";
import { useLayoutEffect, useRef, useState } from "react";
import { reveal } from "../lib/reading-focus";
import { ActionButton, Badge, Disclosure, ErrorNote, FormActions, Button, Input, Select, Textarea } from "../components/ui";
import { type ObservationResearchSeed } from "../lib/observation-research-draft";
import { type ThesisDraft } from "../lib/note-thesis-draft";
import { OriginalNoteDisclosure } from "../components/original-note-reader";
import { textDash as text } from "../lib/coerce";
import { type Dict, stringList, THESIS_ROLES, optionLabel, THESIS_STATUSES, CONFIDENCE_BANDS, RATINGS, INVALIDATION_SEVERITIES } from "./research-library";
import { Field } from "./subject-editor";

export const EMPTY_THESIS_DRAFT: ThesisDraft = {
  title: "",
  statement: "",
  rationale: "",
  confidenceBand: "medium",
  rating: "watch",
  invalidationCheckNote: "",
  thesisRole: "primary",
  thesisStatus: "draft",
  parentThesisId: "",
  rivalThesisIds: [],
  baseRevisionNo: null,
  assumptions: [],
  invalidations: [],
};

export function thesisDraftFrom(thesis: Dict | undefined, revision: Dict | undefined, revisionAssumptions: Dict[] = [], revisionInvalidations: Dict[] = []): ThesisDraft {
  return {
    title: text(revision?.title, text(thesis?.title, "")),
    statement: text(revision?.statement, ""),
    rationale: text(revision?.rationale, ""),
    confidenceBand: text(revision?.confidence_band, "medium"),
    rating: text(revision?.rating, "watch"),
    invalidationCheckNote: text(revision?.invalidation_check_note, ""),
    thesisRole: text(revision?.thesis_role, text(thesis?.role, "primary")),
    thesisStatus: text(revision?.thesis_status, text(thesis?.status, "active")),
    parentThesisId: text(thesis?.parent_thesis_id, ""),
    rivalThesisIds: stringList(thesis?.rival_thesis_ids),
    baseRevisionNo: typeof revision?.revision_no === "number" ? revision.revision_no : null,
    assumptions: revisionAssumptions.map((item) => ({
      statement: text(item.statement, ""),
      basis: text(item.basis, ""),
      falsifiability: text(item.falsifiability, ""),
    })),
    invalidations: revisionInvalidations.map((item) => ({
      description: text(item.description, ""),
      observable: text(item.observable, ""),
      severity: text(item.severity, "soft"),
    })),
  };
}

export function thesisDraftFromObservation(seed: ObservationResearchSeed): ThesisDraft {
  return {
    ...EMPTY_THESIS_DRAFT,
    title: seed.thesis.title,
    statement: seed.thesis.statement,
    rationale: seed.thesis.rationale,
    invalidationCheckNote: seed.thesis.invalidationCheckNote,
    thesisStatus: "draft",
  };
}

export function ThesisEditor({
  draft,
  thesisId,
  sourceNote,
  availableTheses,
  statusExplicit,
  subjectStatus,
  showRoleNextToStatus,
  busy,
  saveDisabled,
  error,
  onChange,
  onStatusExplicitChange,
  onCancel,
  onSave,
}: {
  draft: ThesisDraft;
  thesisId: string | null;
  sourceNote: { revision: string; instrumentId: string } | null;
  availableTheses: Dict[];
  statusExplicit: boolean;
  subjectStatus: string;
  showRoleNextToStatus: boolean;
  busy: boolean;
  saveDisabled: boolean;
  error?: string | null;
  onChange: (next: ThesisDraft) => void;
  onStatusExplicitChange: (next: boolean) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const fields = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const form = fields.current;
    if (!form?.getClientRects().length) return;
    form.closest(".research-thesis-editor")?.scrollIntoView({ block: "start", behavior: "instant" });
    form.querySelector<HTMLInputElement>("input:enabled")?.focus({ preventScroll: true });
  }, []);
  type Group = "assumptions" | "invalidations";
  const target = useRef<{ group: Group; index: number } | null>(null);
  const [removed, setRemoved] = useState<
    { group: "assumptions"; index: number; item: ThesisDraft["assumptions"][number] }
    | { group: "invalidations"; index: number; item: ThesisDraft["invalidations"][number] }
    | null
  >(null);
  useLayoutEffect(() => {
    if (!target.current) return;
    const { group, index } = target.current;
    target.current = null;
    const area = fields.current?.querySelector<HTMLElement>('[data-group="' + group + '"]');
    const editors = area?.querySelectorAll<HTMLElement>(".research-array-row textarea:first-of-type");
    const row = area?.querySelectorAll<HTMLElement>(".research-array-row")[index];
    reveal(row?.querySelector("textarea") ?? editors?.[0] ?? area?.querySelector("button"), "nearest");
  }, [draft.assumptions, draft.invalidations]);

  function add(group: Group) {
    target.current = { group, index: draft[group].length };
    if (group === "assumptions") onChange({ ...draft, assumptions: [...draft.assumptions, { statement: "", basis: "", falsifiability: "" }] });
    else onChange({ ...draft, invalidations: [...draft.invalidations, { description: "", observable: "", severity: "soft" }] });
  }

  function remove(group: Group, index: number) {
    target.current = { group, index: Math.max(0, index - 1) };
    if (group === "assumptions") {
      setRemoved({ group, index, item: draft.assumptions[index] });
      onChange({ ...draft, assumptions: draft.assumptions.filter((_, i) => i !== index) });
    } else {
      setRemoved({ group, index, item: draft.invalidations[index] });
      onChange({ ...draft, invalidations: draft.invalidations.filter((_, i) => i !== index) });
    }
  }

  function restore() {
    if (!removed) return;
    target.current = removed;
    if (removed.group === "assumptions") {
      const assumptions = [...draft.assumptions];
      assumptions.splice(removed.index, 0, removed.item);
      onChange({ ...draft, assumptions });
    } else {
      const invalidations = [...draft.invalidations];
      invalidations.splice(removed.index, 0, removed.item);
      onChange({ ...draft, invalidations });
    }
    setRemoved(null);
  }

  function submit() {
    const missing = Array.from(fields.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      "input:required:enabled, textarea:required:enabled, select:required:enabled"
    ) ?? []).find(control => !control.value.trim());
    if (missing) {
      const parent = missing.closest("details");
      if (parent) parent.open = true;
      reveal(missing, "nearest");
    }
    onSave();
  }

  const relationshipTargets = availableTheses.filter((item) => text(item.thesis_id) !== thesisId);
  const primaryTargets = relationshipTargets.filter((item) => text(item.role) === "primary");
  const roleFields = <>
    <Field label="判断角色" required><Select value={draft.thesisRole} required onChange={(event) => onChange({ ...draft, thesisRole: event.target.value, parentThesisId: event.target.value === "sub" ? draft.parentThesisId : "" })}>{THESIS_ROLES.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
    {draft.thesisRole === "sub" && <Field label="上级主判断" required><Select value={draft.parentThesisId} required onChange={(event) => onChange({ ...draft, parentThesisId: event.target.value, rivalThesisIds: draft.rivalThesisIds.filter((id) => id !== event.target.value) })}><option value="">选择上级主判断</option>{primaryTargets.map((item) => <option key={text(item.thesis_id)} value={text(item.thesis_id)}>{text(item.title, "未命名 主要内容")} · {displayCode(text(item.status))}</option>)}</Select></Field>}
  </>;
  function updateAssumption(index: number, key: keyof ThesisDraft["assumptions"][number], value: string) {
    const assumptions = draft.assumptions.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item);
    onChange({ ...draft, assumptions });
  }
  function updateInvalidation(index: number, key: keyof ThesisDraft["invalidations"][number], value: string) {
    const invalidations = draft.invalidations.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item);
    onChange({ ...draft, invalidations });
  }
  return (
    <section className="research-thesis-editor" aria-label={thesisId ? "编辑判断版本" : "新建研究判断"}>
      <div className="research-thesis-editor-heading"><div><p className="card-kicker">{thesisId ? "保留历史版本" : "待审阅提议"}</p><h3>{thesisId ? "起草判断新版本" : "起草研究判断"}</h3></div><Badge value={draft.thesisStatus.toUpperCase()} display={"拟定状态 · " + (draft.thesisStatus === "active" ? "生效" : optionLabel(draft.thesisStatus))} /></div>
      <p className="card-note">提交后会生成待审阅提议。请核对内容和目标状态，再单独确认。</p>
      {sourceNote && <OriginalNoteDisclosure key={sourceNote.revision} revision={sourceNote.revision} scope={sourceNote} />}
      {draft.baseRevisionNo !== null && <p className="card-note">基于判断 v{draft.baseRevisionNo}</p>}
      <fieldset ref={fields} className="research-thesis-fields" disabled={busy}>
      <div className="research-form-grid">
        <Field label="标题" className="research-field-wide" required><Input value={draft.title} required onChange={(event) => onChange({ ...draft, title: event.target.value })} /></Field>
        <Field label="判断内容" className="research-field-wide" required><Textarea value={draft.statement} required onChange={(event) => onChange({ ...draft, statement: event.target.value })} rows={5} /></Field>
        <Field label="判断依据" className="research-field-wide" required><Textarea value={draft.rationale} required onChange={(event) => onChange({ ...draft, rationale: event.target.value })} rows={5} /></Field>
        <Field label="失效检查说明" className="research-field-wide" required><Textarea placeholder="哪些事实会推翻当前判断？也可记录最有力的反方理由或待核实的问题。" value={draft.invalidationCheckNote} required onChange={(event) => onChange({ ...draft, invalidationCheckNote: event.target.value })} rows={4} /></Field>
        <div className="research-status-control">
          {thesisId && <label className="research-status-toggle"><Input type="checkbox" checked={statusExplicit} onChange={(event) => onStatusExplicitChange(event.target.checked)} />同时更新状态</label>}
          <Field label="提议状态" required={!thesisId || statusExplicit}>
            <Select value={draft.thesisStatus} required={!thesisId || statusExplicit} disabled={Boolean(thesisId) && !statusExplicit} onChange={(event) => onChange({ ...draft, thesisStatus: event.target.value })}>
              {THESIS_STATUSES.map(value => <option key={value} value={value}>{value === "active" ? "生效" : optionLabel(value)}</option>)}
            </Select>
          </Field>
        </div>
        {showRoleNextToStatus && <>
          {draft.thesisRole === "primary" && <p className="research-state-warning research-field-wide" role="status">当前档案已有生效的主判断，请选择其他角色。</p>}
          {roleFields}
        </>}
      </div>
      {subjectStatus === "draft" && ["active", "strengthened", "weakened"].includes(draft.thesisStatus) && (!thesisId || statusExplicit) && <div className="research-state-warning" role="status">请先提议并确认启用研究档案，或将判断保留为草稿。</div>}
      <Disclosure title="判断关系、信心与评级" defaultOpen={Boolean(thesisId)}>
        <div className="research-form-grid">
        {!showRoleNextToStatus && roleFields}
        <Field label="竞争性判断" className="research-field-wide"><div className="research-thesis-relation-options">{relationshipTargets.length === 0 ? <span className="muted">暂无其他判断。</span> : relationshipTargets.map((item) => { const id = text(item.thesis_id); const disabled = id === draft.parentThesisId; return <label key={id}><Input type="checkbox" checked={draft.rivalThesisIds.includes(id)} disabled={disabled} onChange={(event) => onChange({ ...draft, rivalThesisIds: event.target.checked ? [...draft.rivalThesisIds, id] : draft.rivalThesisIds.filter((value) => value !== id) })} /><span>{text(item.title, "未命名投资判断")} · {displayCode(item.role)} · {displayCode(text(item.status))}</span></label>; })}</div><small>可关联相互竞争的解释或相反的判断。已选上级判断不能同时作为竞争性判断。</small></Field>
        <Field label="信心水平" required><Select value={draft.confidenceBand} required onChange={(event) => onChange({ ...draft, confidenceBand: event.target.value })}>{CONFIDENCE_BANDS.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        <Field label="评级" required><Select value={draft.rating} required onChange={(event) => onChange({ ...draft, rating: event.target.value })}>{RATINGS.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        </div>
      </Disclosure>
      <div className="research-array-editor" data-group="assumptions">
        <div className="research-array-heading">
          <h3>关键假设 · {draft.assumptions.length}</h3>
          <Button onClick={() => add("assumptions")}>添加假设</Button>
        </div>
        {!draft.assumptions.length && <p className="muted">可添加关键假设，方便以后核对判断是否仍然成立。</p>}
        {draft.assumptions.map((item, index) => {
          const required = Boolean(item.statement.trim() || item.basis.trim() || item.falsifiability.trim());
          return <div className="research-array-row" key={index} role="group" aria-label={`假设 ${index + 1}`}>
            <Field label="假设内容" required={required}><Textarea required={required} rows={3} value={item.statement} onChange={event => updateAssumption(index, "statement", event.target.value)} /></Field>
            <Field label="假设依据" required={required}><Textarea required={required} rows={3} value={item.basis} onChange={event => updateAssumption(index, "basis", event.target.value)} /></Field>
            <Field label="证伪方式" required={required}><Textarea required={required} rows={3} value={item.falsifiability} onChange={event => updateAssumption(index, "falsifiability", event.target.value)} /></Field>
            <Button className="close-button" size="sm" variant="danger" aria-label={`移除假设 ${index + 1}`} onClick={() => remove("assumptions", index)}>移除</Button>
          </div>;
        })}
        {removed?.group === "assumptions" && <div className="research-undo" role="status">已移除第 {removed.index + 1} 条假设<Button size="sm" onClick={restore}>撤销移除</Button></div>}
      </div>
      <div className="research-array-editor" data-group="invalidations">
        <div className="research-array-heading">
          <h3>失效条件 · {draft.invalidations.length}</h3>
          <Button onClick={() => add("invalidations")}>添加条件</Button>
        </div>
        {!draft.invalidations.length && <p className="muted">尚未添加失效条件。</p>}
        {draft.invalidations.map((item, index) => {
          const required = Boolean(item.description.trim() || item.observable.trim() || item.severity !== "soft");
          return <div className="research-array-row" key={index} role="group" aria-label={`失效条件 ${index + 1}`}>
            <Field label="条件描述" required={required}><Textarea required={required} rows={3} value={item.description} onChange={event => updateInvalidation(index, "description", event.target.value)} /></Field>
            <Field label="可观测信号" required={required}><Textarea required={required} rows={3} value={item.observable} onChange={event => updateInvalidation(index, "observable", event.target.value)} /></Field>
            <Field label="影响程度"><Select value={item.severity} onChange={event => updateInvalidation(index, "severity", event.target.value)}>{INVALIDATION_SEVERITIES.map(value => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
            <Button className="close-button" size="sm" variant="danger" aria-label={`移除条件 ${index + 1}`} onClick={() => remove("invalidations", index)}>移除</Button>
          </div>;
        })}
        {removed?.group === "invalidations" && <div className="research-undo" role="status">已移除第 {removed.index + 1} 个条件<Button size="sm" onClick={restore}>撤销移除</Button></div>}
      </div>
      </fieldset>
      <ErrorNote role="alert">{error}</ErrorNote>
      <FormActions className="research-form-actions"><Button className="close-button" type="button" disabled={busy} onClick={onCancel}>取消</Button>
<ActionButton onClick={submit} disabled={busy || saveDisabled} primary>提交提议</ActionButton></FormActions>
    </section>
  );
}
