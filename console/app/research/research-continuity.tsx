"use client";

import { displayCode, planPhaseLabel } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { ActionGroup, ErrorNote, ActionButton, Badge, Card, DescriptionList, Disclosure, Empty, FormActions, formatDate, formatDecimal, shortId,
  Button,
  Input,
  Select,
  Textarea,
  Table,
  LinkButton,
} from "../components/ui";
import { envelopeData, listOf, postApi, useApi } from "../lib/api";
import { textDash as value } from "../lib/coerce";
import { chartResearchProvenance, type ChartResearchContext } from "../lib/chart-research-context";
import { historicalPlanVersion, historicalTime, type HistoricalPlan } from "../lib/historical-trade-plan";
import type { ObservationResearchSeed } from "../lib/observation-research-draft";

import { PlanWorkflow } from "./plan-workflow";
import { PriorReviewActions } from "../components/prior-review-actions";
import { SavedTradePlan } from "../components/historical-trade-plan";

type Dict = Record<string, unknown>;

function key(prefix: string): string {
  return `console-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function localIso(source?: string): string {
  const at = source ? new Date(source) : new Date();
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function asUtc(value: string, original?: unknown): string {
  if (typeof original === "string" && localIso(original) === value) return original;
  return new Date(value).toISOString();
}

type Write = (toolName: string, request: Dict, confirmation?: string) => Promise<Dict>;

type ConditionDraft = {
  conditionCode: string;
  phase: string;
  mode: string;
  description: string;
  severity: string;
  factType: string;
  metricKey: string;
  comparator: string;
  threshold: string;
  unit: string;
  originalFacts?: { instrument_id: string | null; max_fact_age_seconds: number | null; event_after: string | null };
};

const EMPTY_CONDITION: ConditionDraft = {
  conditionCode: "",
  phase: "REVIEW",
  mode: "MANUAL",
  description: "",
  severity: "MEDIUM",
  factType: "PRICE",
  metricKey: "last_price",
  comparator: "GTE",
  threshold: "",
  unit: "USD",
};

function seedConditionDrafts(seed: ObservationResearchSeed | null): ConditionDraft[] {
  return (seed?.plan.conditions ?? []).map((item) => ({
    conditionCode: item.conditionCode,
    phase: item.phase,
    mode: item.mode,
    description: item.description,
    severity: item.severity,
    factType: item.factType,
    metricKey: item.metricKey,
    comparator: item.comparator,
    threshold: item.threshold,
    unit: item.unit,
  }));
}

function planCondition(condition: Dict): string {
  if (condition.mode === "MANUAL") return "人工复核";
  const comparator = ({ GT: ">", GTE: "≥", LT: "<", LTE: "≤", EQ: "=", OCCURRED: "发生时间" } as Record<string, string>)[value(condition.comparator, "")];
  return comparator === "发生时间"
    ? `${displayCode(condition.fact_type)} · ${displayCode(condition.metric_key)} · 发生`
    : `${displayCode(condition.fact_type)} · ${displayCode(condition.metric_key)} ${comparator ?? "—"} ${formatDecimal(condition.threshold, 4)} ${value(condition.unit, "")}`;
}

function SavedPlanReview({ plan }: { plan: HistoricalPlan }) {
  const [opened, setOpened] = useState(false);
  const { subject_id, plan_id, version } = plan;
  const reason = useApi<{ data: { subject_id: string; plan_id: string; version: number; proposal_reason: string | null } }>(
    `/api/research/${encodeURIComponent(subject_id)}/plans/${encodeURIComponent(plan_id)}/versions/${version}/reason`,
    { enabled: opened },
  );
  const saved = reason.data?.data;
  const verified = saved?.subject_id === subject_id && saved.plan_id === plan_id && saved.version === version;
  return <Disclosure title={`阅读保存的交易计划 v${version}`} onToggle={open => { if (open) setOpened(true); }}>
    {opened && (reason.loading ? <p role="status">正在读取已保存提案原因…</p> : reason.error || !verified
      ? <><ErrorNote>已保存的提案理由无法验证。</ErrorNote><Button onClick={reason.refresh}>重试建议原因</Button></>
      : <DescriptionList items={[{ label: "保存建议原因", value: saved.proposal_reason ?? "无关联提案原因" }]} />)}
    <SavedTradePlan plan={plan} />
  </Disclosure>;
}

function TradePlanWorkspace({ active, subject, state, onWrite, onRefresh, busy, observationSeed, reviewRequest, chartSeed, chartReviewRequest, onEditingChange }: { active: boolean; subject: Dict; state: Dict; onWrite: Write; onRefresh: () => void; busy: boolean; observationSeed: ObservationResearchSeed | null; reviewRequest: number; chartSeed: ChartResearchContext | null; chartReviewRequest: number; onEditingChange: (open: boolean) => void }) {
  const plans = listOf<Dict>(state, "trade_plan_versions");
  const current = state.current_trade_plan && typeof state.current_trade_plan === "object" ? state.current_trade_plan as Dict : null;
  const theses = listOf<Dict>(state, "theses");
  const selectedCandidate = listOf<Dict>(state, "watchlist_items").find((item) => value(item.status, "").toLowerCase() === "selected");
  const liveTheses = theses.filter((item) => ["active", "strengthened", "weakened"].includes(value(item.status, "").toLowerCase()));
  const sourceMatches = Boolean(observationSeed?.ready && observationSeed.source.instrument_id && value(subject.primary_instrument_id, "") === observationSeed.source.instrument_id);
  const [editing, setEditing] = useState(false);
  const [compareVersion, setCompareVersion] = useState("");
  const [thesisId, setThesisId] = useState("");
  const [instrument, setInstrument] = useState("");
  const [status, setStatus] = useState("DRAFT");
  const [currency, setCurrency] = useState("USD");
  const [referencePrice, setReferencePrice] = useState("");
  const [referenceAt, setReferenceAt] = useState(localIso());
  const [validFrom, setValidFrom] = useState(localIso());
  const [validUntil, setValidUntil] = useState("");
  const [target, setTarget] = useState("");
  const [maximum, setMaximum] = useState("");
  const [riskBudget, setRiskBudget] = useState("");
  const [stop, setStop] = useState("");
  const [notes, setNotes] = useState("");
  const [changeReason, setChangeReason] = useState("");
  const [baseVersion, setBaseVersion] = useState<{ subject: unknown; plan: unknown; version: unknown } | null>(null);
  const [conditions, setConditions] = useState<ConditionDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const subjectId = value(subject.subject_id, "");
  const planId = value(current?.plan_id, "");

  useEffect(() => {
    function restoreComparison() {
      const query = new URLSearchParams(window.location.search);
      setCompareVersion(query.get("subject_id") === subjectId && query.get("plan_id") === planId
        ? query.get("compare_plan_version") ?? "" : "");
    }
    restoreComparison();
    window.addEventListener("popstate", restoreComparison);
    return () => window.removeEventListener("popstate", restoreComparison);
  }, [subjectId, planId]);

  function selectComparison(version: string) {
    const url = new URL(window.location.href);
    if (version) {
      url.searchParams.set("subject_id", subjectId);
      url.searchParams.set("section", "trade-plan");
      url.searchParams.set("plan_id", planId);
      url.searchParams.set("compare_plan_version", version);
    } else {
      url.searchParams.delete("plan_id");
      url.searchParams.delete("compare_plan_version");
    }
    window.history.pushState(window.history.state, "", url);
    setCompareVersion(version);
  }

  function openEditor(fromReview = false, fromChart = false) {
    if (editing) return;
    setError(null);
    setChangeReason("");
    setBaseVersion({ subject: subject.subject_id, plan: current?.plan_id ?? null, version: current?.version ?? null });
    setThesisId(value(current?.thesis_id, value(liveTheses[0]?.thesis_id, "")));
    const useSeedForNewPlan = !fromChart && sourceMatches && !current;
    const appendReviewToExisting = sourceMatches && Boolean(current) && fromReview;
    setInstrument(value(current?.instrument_id, useSeedForNewPlan ? value(observationSeed?.plan.instrument, value(subject.primary_instrument_id, "")) : value(subject.primary_instrument_id, value(selectedCandidate?.instrument_id, ""))));
    setStatus(value(current?.status, "DRAFT"));
    setCurrency(value(current?.currency, "USD"));
    setReferencePrice(value(current?.reference_price, ""));
    setReferenceAt(localIso(current?.reference_price_at ? String(current.reference_price_at) : undefined));
    setValidFrom(localIso(current?.valid_from ? String(current.valid_from) : undefined));
    setValidUntil(current?.valid_until ? localIso(String(current.valid_until)) : "");
    setTarget(value(current?.target_position_percent, ""));
    setMaximum(value(current?.max_position_percent, ""));
    setRiskBudget(value(current?.risk_budget_percent, ""));
    setStop(value(current?.stop_price, ""));
    const existingNotes = value(current?.notes, "");
    const importedNotes = value(observationSeed?.plan.notes, "");
    const notesToAppend = importedNotes && !existingNotes.includes(importedNotes) ? importedNotes : "";
    setNotes(appendReviewToExisting ? [existingNotes, notesToAppend].filter(Boolean).join("\n\n") : value(current?.notes, useSeedForNewPlan ? importedNotes : ""));
    const existingConditions = listOf<Dict>(current ?? {}, "conditions").map((item) => ({
      conditionCode: value(item.condition_code, ""), phase: value(item.phase, "REVIEW"), mode: value(item.mode, "MANUAL"), description: value(item.description, ""), severity: value(item.severity, "MEDIUM"), factType: value(item.fact_type, "PRICE"), metricKey: value(item.metric_key, "last_price"), comparator: value(item.comparator, "GTE"), threshold: value(item.threshold, ""), unit: value(item.unit, ""),
      originalFacts: item.mode === "MONITORABLE" ? {
        instrument_id: typeof item.instrument_id === "string" ? item.instrument_id : null,
        max_fact_age_seconds: typeof item.max_fact_age_seconds === "number" ? item.max_fact_age_seconds : null,
        event_after: typeof item.event_after === "string" ? item.event_after : null,
      } : undefined,
    }));
    const importedConditions = !fromChart && sourceMatches ? seedConditionDrafts(observationSeed) : [];
    const existingConditionCodes = new Set(existingConditions.map((item) => item.conditionCode).filter(Boolean));
    const conditionsToAppend = importedConditions.filter((item) => !existingConditionCodes.has(item.conditionCode));
    setConditions(appendReviewToExisting ? [...existingConditions, ...conditionsToAppend] : useSeedForNewPlan ? importedConditions : existingConditions);
    setEditing(true);
  }

  useEffect(() => {
    onEditingChange(editing);
  }, [editing, onEditingChange]);

  useEffect(() => {
    if (reviewRequest > 0 && !editing) openEditor(true);
  }, [reviewRequest]);

  useEffect(() => {
    if (chartReviewRequest <= 0 || !chartSeed || editing || chartSeed.instrument_id !== value(subject.primary_instrument_id, "") || chartSeed.subject_id !== value(subject.subject_id, "")) return;
    openEditor(false, true);
    setNotes([value(current?.notes, ""), chartSeed.note, chartResearchProvenance(chartSeed)].filter(Boolean).join("\n\n"));
  }, [chartReviewRequest]);

  function updateCondition(index: number, field: keyof ConditionDraft, next: string) {
    setConditions((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, [field]: next } : item));
  }

  async function propose() {
    setError(null);
    if (!baseVersion || baseVersion.subject !== subject.subject_id || baseVersion.plan !== (current?.plan_id ?? null) || baseVersion.version !== (current?.version ?? null)) {
      setError("此草稿打开期间，保存的交易计划已发生变更。请在提出修订前先复核当前版本。");
      return;
    }
    if (!thesisId || !instrument || !referencePrice || !target || !maximum || !riskBudget || !notes.trim()) {
      setError("必须提供投资判断、标的、参考价格、持仓限制、风险预算和笔记。");
      return;
    }
    if (status === "ACTIVE" && conditions.length === 0) {
      setError("一个处于激活状态的交易计划至少需要一个条件。");
      return;
    }
    const invalid = conditions.find((item) => !item.conditionCode.trim() || !item.description.trim() || (item.mode === "MONITORABLE" && (!item.metricKey.trim() || (item.comparator !== "OCCURRED" && !item.threshold))));
    if (invalid) { setError("每个条件都需要机器码和明确的含义，可监控的条件还必须有完整的事实对比。"); return; }
    const payload: Dict = {
      kind: "trade_plan",
      plan_id: baseVersion.plan,
      expected_version: baseVersion.version,
      thesis_id: thesisId,
      instrument_id: instrument.trim(),
      status,
      valid_from: asUtc(validFrom, current?.valid_from),
      valid_until: validUntil ? asUtc(validUntil, current?.valid_until) : null,
      currency: currency.trim().toUpperCase(),
      reference_price: referencePrice,
      reference_price_at: asUtc(referenceAt, current?.reference_price_at),
      target_position_percent: target,
      max_position_percent: maximum,
      risk_budget_percent: riskBudget,
      stop_price: stop || null,
      conditions: conditions.map((item) => item.mode === "MANUAL" ? {
        condition_code: item.conditionCode.trim(), phase: item.phase, mode: item.mode, description: item.description.trim(), severity: item.severity,
      } : {
        condition_code: item.conditionCode.trim(), phase: item.phase, mode: item.mode, description: item.description.trim(), severity: item.severity, fact_type: item.factType, metric_key: item.metricKey.trim(), comparator: item.comparator, threshold: item.comparator === "OCCURRED" ? null : item.threshold, unit: item.unit.trim() || null,
        ...(item.originalFacts ?? { instrument_id: instrument.trim() }),
      }),
      notes: notes.trim(),
    };
    try {
      await onWrite("research_judgment_propose", { operation: "research_state", case_id: value(subject.subject_id), payload, proposed_by: "user", proposed_by_rationale: changeReason.trim() || "Trade Plan version proposed from the local Research workspace", idempotency_key: key("trade-plan") }, "research_judgment_propose");
    } catch {
      return; // onWrite already surfaced the failure; keep the editor open.
    }
    setEditing(false);
    onRefresh();
  }

  const history = current ? plans.filter(item => item.plan_id === current.plan_id
    && typeof item.version === "number" && item.version < Number(current.version)) : [];
  const compared = history.find(item => String(item.version) === compareVersion);
  const cutoff = historicalTime(current?.created_at);
  const savedPlan = compared && cutoff !== null ? historicalPlanVersion(compared, {
    subjectId: value(subject.subject_id, ""), planId: value(current?.plan_id, ""),
    version: Number(compareVersion), cutoff,
  }) : null;
  const diffRows = current && savedPlan ? [
    ["状态", displayCode(savedPlan.status), displayCode(current.status)], ["参考", savedPlan.reference_price, current.reference_price], ["目标 %", savedPlan.target_position_percent, current.target_position_percent], ["最大百分比", savedPlan.max_position_percent, current.max_position_percent], ["风险占比", savedPlan.risk_budget_percent, current.risk_budget_percent], ["停止", savedPlan.stop_price, current.stop_price], ["条件", savedPlan.conditions.length, listOf<Dict>(current, "conditions").length],
  ] : [];

  const monitorHandoff = current?.status === "ACTIVE" ? `/monitors?trade_plan_id=${encodeURIComponent(value(current.plan_id, ""))}&trade_plan_version=${encodeURIComponent(value(current.version, ""))}&subject_id=${encodeURIComponent(value(subject.subject_id, ""))}&instrument_id=${encodeURIComponent(value(current.instrument_id, ""))}` : "";

  return <Card id="research-section-plan" className="research-trade-plan-card" kicker="持仓意图" title="交易计划" subtitle="各版本的仓位与复核条件 · 未执行" action={<ActionGroup className="research-detail-actions" align="end">{current && <Badge value={`V${value(current.version)} · ${displayCode(current.status)}`} />}{monitorHandoff && <LinkButton className="close-button" href={monitorHandoff}>从计划中创建监控</LinkButton>}<ActionButton onClick={() => openEditor()}>{current ? "提出新版本" : "创建交易计划"}</ActionButton></ActionGroup>}>
    {current ? <>
      <div className="trade-plan-identity"><div><span>标的</span><strong>{shortId(current.instrument_id)}</strong><small>{value(current.instrument_id)}</small></div><div><span>计划 ID</span><strong>{value(current.plan_id)}</strong><small>{plans.length} 已存版本</small></div><div><span>投资判断</span><strong>{shortId(current.thesis_id)}</strong><small>{value(current.thesis_id)}</small></div><div><span>已确认</span><strong>{formatDate(current.created_at)}</strong><small>{displayCode(current.confirmed_by)}</small></div></div>
      <div className="trade-plan-metrics"><div className="trade-plan-price"><span>参考价格</span><strong>{value(current.currency, "")} {formatDecimal(current.reference_price, 4)}</strong><small>{formatDate(current.reference_price_at)}</small></div><div><span>目标持仓量</span><strong>{formatDecimal(current.target_position_percent, 2)}%</strong></div><div><span>最大持仓</span><strong>{formatDecimal(current.max_position_percent, 2)}%</strong></div><div><span>风险预算</span><strong>{formatDecimal(current.risk_budget_percent, 2)}%</strong></div><div><span>止损价</span><strong>{current.stop_price == null ? "—" : formatDecimal(current.stop_price, 4)}</strong></div></div>
      <PlanWorkflow active={active} key={`${value(current.plan_id)}-${value(current.version)}-${listOf<Dict>(state, "latest_revisions").map(r => value(r.revision_id)).join("-")}`} subjectId={value(subject.subject_id)} plan={current} onEdit={() => openEditor()} />
      <div className="trade-plan-conditions">{listOf<Dict>(current, "conditions").map((condition) => <article key={value(condition.condition_code)}><header><span className="mono">{value(condition.condition_code)}</span><span className="trade-plan-mode">{planPhaseLabel(condition.phase)} · {displayCode(value(condition.mode))}</span></header><strong>{value(condition.description)}</strong><small>{planCondition(condition)}</small></article>)}</div>
      {history.length > 0 && <div className="trade-plan-diff">
        <label><span>与历史对比</span><Select value={compared ? compareVersion : ""} onChange={(event) => selectComparison(event.target.value)}>
          <option value="">选择版本</option>
          {history.map(item => <option value={String(item.version)} key={String(item.version)}>v{value(item.version)} · {formatDate(item.created_at)}</option>)}
        </Select></label>
        {diffRows.length > 0 && <Table><thead><tr><th>字段</th><th>前一版本{compareVersion}</th><th>当前版本{value(current.version)}</th></tr></thead><tbody>{diffRows.map(([label, before, after]) => <tr key={String(label)}><th>{String(label)}</th><td>{value(before)}</td><td className={String(before) !== String(after) ? "changed" : ""}>{value(after)}</td></tr>)}</tbody></Table>}
        {savedPlan ? <SavedPlanReview key={compareVersion} plan={savedPlan} /> : compared && <ErrorNote>所选交易计划版本无法验证。</ErrorNote>}
      </div>}
    </> : <div className="research-trade-plan-empty"><strong>尚无确认交易计划</strong><span>选择一个实时的投资判断，然后提出第一个非执行计划候选。</span></div>}
    {current && <PriorReviewActions key={JSON.stringify([subjectId, planId, current.version])}
      subject={subjectId} instrument={value(current.instrument_id, "")} target="plan" draft={editing ? changeReason : ""}
      locked={busy || (editing && (baseVersion?.subject !== subject.subject_id || baseVersion?.plan !== current.plan_id
        || baseVersion?.version !== current.version || instrument.trim() !== current.instrument_id))}
      onAppend={reason => {
        if (!editing) openEditor();
        setChangeReason(existing => [existing.trimEnd(), reason].filter(Boolean).join("\n\n"));
      }} />}
    {editing && <div className="continuity-editor">
      {current && <label className="research-field"><span>本次修订的原因</span>
        <Textarea maxLength={4000} value={changeReason} onChange={event => setChangeReason(event.target.value)}
          placeholder="与上一交易计划相比发生了什么变化？" /></label>}
      <div className="research-form-grid"><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>关联的投资判断</span><Select required value={thesisId} onChange={(event) => setThesisId(event.target.value)}><option value="">选择一项</option>{liveTheses.map((item) => <option value={value(item.thesis_id)} key={value(item.thesis_id)}>{value(item.title)} · {shortId(item.thesis_id)}</option>)}</Select></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>计划状态</span><Select required value={status} onChange={(event) => setStatus(event.target.value)}>{["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"].map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}</Select></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>执行/持仓标的</span><Input required value={instrument} onChange={(event) => setInstrument(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>币种</span><Input required value={currency} onChange={(event) => setCurrency(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>参考价格</span><Input required type="number" step="any" value={referencePrice} onChange={(event) => setReferencePrice(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>参考价格时间</span><Input required type="datetime-local" value={referenceAt} onChange={(event) => setReferenceAt(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>有效日期</span><Input required type="datetime-local" value={validFrom} onChange={(event) => setValidFrom(event.target.value)} /></label><label className="research-field"><span>有效截止时间</span><Input type="datetime-local" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>目标持仓比例 %</span><Input required type="number" min="0" max="100" step="any" value={target} onChange={(event) => setTarget(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>最大持仓比例%</span><Input required type="number" min="0" max="100" step="any" value={maximum} onChange={(event) => setMaximum(event.target.value)} /></label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>风险预算 %</span><Input required type="number" min="0" max="100" step="any" value={riskBudget} onChange={(event) => setRiskBudget(event.target.value)} /></label><label className="research-field"><span>止损价</span><Input type="number" step="any" value={stop} onChange={(event) => setStop(event.target.value)} /></label><label className="research-field research-field-wide"><span><b className="required-mark" aria-hidden="true">*</b>计划备注</span><Textarea required rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} /></label></div>
      <div className="continuity-heading"><strong>{status === "ACTIVE" && <b className="required-mark" aria-hidden="true">*</b>}计划条件</strong><Button type="button" className="close-button" onClick={() => setConditions((items) => [...items, { ...EMPTY_CONDITION }])}>添加条件</Button></div>{conditions.map((item, index) => <div className="trade-plan-condition-editor" key={`${index}-${item.conditionCode}`}><Input required aria-label="条件代码" placeholder="例如 CONDITION_CODE" value={item.conditionCode} onChange={(event) => updateCondition(index, "conditionCode", event.target.value)} /><Select required aria-label="阶段" value={item.phase} onChange={(event) => updateCondition(index, "phase", event.target.value)}>{["ENTRY", "SCALE", "EXIT", "INVALIDATION", "REVIEW"].map((option) => <option key={option} value={option}>{planPhaseLabel(option)}</option>)}</Select><Select required aria-label="模式" value={item.mode} onChange={(event) => updateCondition(index, "mode", event.target.value)}>{["MANUAL", "MONITORABLE"].map((option) => <option key={option} value={option}>{displayCode(option)}</option>)}</Select><Select required aria-label="严重程度" value={item.severity} onChange={(event) => updateCondition(index, "severity", event.target.value)}>{["INFO", "MEDIUM", "HIGH"].map((option) => <option key={option} value={option}>{displayCode(option)}</option>)}</Select><Textarea required aria-label="条件说明" placeholder="具体且易理解的条件含义" value={item.description} onChange={(event) => updateCondition(index, "description", event.target.value)} />{item.mode === "MONITORABLE" && <><Select required aria-label="事实类型" value={item.factType} onChange={(event) => updateCondition(index, "factType", event.target.value)}>{["PRICE", "VOLUME", "TECHNICAL", "FUNDAMENTAL", "COMPANY_EVENT", "MACRO", "SENTIMENT", "THESIS_STATE", "PORTFOLIO_RISK"].map((option) => <option key={option} value={option}>{displayCode(option)}</option>)}</Select><Input required aria-label="指标键" value={item.metricKey} onChange={(event) => updateCondition(index, "metricKey", event.target.value)} /><Select required aria-label="对比项" value={item.comparator} onChange={(event) => updateCondition(index, "comparator", event.target.value)}>{["GT", "GTE", "LT", "LTE", "EQ", "OCCURRED"].map((option) => <option key={option} value={option}>{displayCode(option)}</option>)}</Select><Input required={item.comparator !== "OCCURRED"} aria-label="阈值" type="number" step="any" disabled={item.comparator === "OCCURRED"} value={item.threshold} onChange={(event) => updateCondition(index, "threshold", event.target.value)} /><Input aria-label="单位" value={item.unit} onChange={(event) => updateCondition(index, "unit", event.target.value)} /></>}<Button type="button" className="close-button warning-text" onClick={() => setConditions((items) => items.filter((_, itemIndex) => itemIndex !== index))}>移除</Button></div>)}
      <ErrorNote role="alert">{error}</ErrorNote><FormActions className="research-form-actions"><Button type="button" className="close-button" onClick={() => setEditing(false)}>取消</Button>
<ActionButton busy={busy} onClick={() => { void propose(); }} primary>提出交易计划候选</ActionButton></FormActions><p className="trade-plan-disclaimer">此操作仅创建一个待定候选项，需在上方的“复核队列”中明确确认，才能生成新版本。</p></div>}
  </Card>;
}

function ResearchMemoryWorkspace({ subject, onWrite, busy }: { subject: Dict; onWrite: Write; busy: boolean }) {
  const subjectId = value(subject.subject_id, "");
  const [timeline, setTimeline] = useState<Dict | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"journal" | "decision" | null>(null);
  const [entryType, setEntryType] = useState("observation");
  const [decisionType, setDecisionType] = useState("research_more");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [expanded, setExpanded] = useState(false);

  async function load() {
    setLoading(true); setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "research_get", arguments: { request: { operation: "timeline", case_id: subjectId, limit: 100 } }, preserve_full_result: true });
      setTimeline(envelopeData<Dict>((response.result ?? response) as Dict));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法加载时间线"); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    setExpanded(false);
    setError(null);
    setTimeline(null);
    setMode(null);
    setTitle(""); setBody("");
    const key = new URLSearchParams(window.location.search).get("prediction");
    if (key) {
      try {
        const seed = JSON.parse(sessionStorage.getItem("prediction:"+key) ?? "null");
        if (seed?.subject === subjectId && typeof seed.body === "string" && typeof seed.question === "string") {
          setTitle(seed.question.slice(0,120)); setBody(seed.body);
          setEntryType("observation"); setMode("journal"); setExpanded(true);
        }
      } catch { setError("预测市场草稿无法读取。"); }
    }
  }, [subjectId]);

  useEffect(() => {
    if (expanded && timeline === null && !loading && !error) void load();
  }, [expanded, timeline, loading]);

  const pendingWrite = useRef<{ signature: string; request: Dict } | null>(null);
  const sending = useRef(false);
  async function submit() {
    if (sending.current || !mode) return;
    setError(null);
    if (!title.trim() || !body.trim()) { setError("标题和内容均为必填项。"); return; }
    const fields = { case_id: subjectId, title: title.trim(), operation: mode };
    const payload = mode === "journal" ? {
      ...fields, entry_type: entryType, body_markdown: body.trim(), authored_by: "user",
      confirmed_by: "user", instrument_ids: subject.primary_instrument_id ? [subject.primary_instrument_id] : [], topic_tags: [],
    } : {
      ...fields, decision_type: decisionType, rationale: body.trim(), decided_by: "user",
      confirmation_mode: "strict_review", primary_instrument_id: subject.primary_instrument_id ?? null,
      thesis_revision_ids: [], evidence_ids: [], report_ids: [],
    };
    const signature = JSON.stringify(payload);
    sending.current = true;
    try {
      const previous = pendingWrite.current;
      let recorded = false;
      if (previous) {
        const requestId = previous.request.idempotency_key;
        const check = await postApi<{request_id: string; status: string; receipt?: Dict}>(
          "/api/investment-process/receipts/read", { request_id: requestId });
        if (check.request_id !== requestId || !["RECORDED", "NOT_FOUND"].includes(check.status)) {
          throw new Error();
        }
        recorded = check.status === "RECORDED";
        if (recorded) {
          const saved = check.receipt;
          const original = previous.request;
          if (!saved || saved.subject_id !== subjectId || (original.operation === "journal"
            ? !saved.journal_id || saved.entry_type !== original.entry_type
            : !saved.decision_id || saved.decision_type !== original.decision_type ||
              historicalTime(saved.decided_at) !== historicalTime(original.decided_at))) throw new Error();
          if (previous.signature !== signature) {
            pendingWrite.current = null;
            await load();
            setError("上一份内容已保存。当前修改仍在草稿中，请核对后再提交。");
            return;
          }
        }
      }
      if (!recorded) {
        if (previous?.signature !== signature) {
          const prefix = mode === "decision" ? "console-journal-decision-" : "console-journal-entry-";
          pendingWrite.current = { signature, request: {
            ...payload, idempotency_key: prefix + crypto.randomUUID(),
            ...(mode === "decision" ? { decided_at: new Date().toISOString() } : {}),
          }};
        }
        await onWrite("research_memory_append", pendingWrite.current!.request, "research_memory_append");
      }
      pendingWrite.current = null;
    } catch {
      setError("暂未核实保存结果。重试时会先查回执，原稿沿用同一提交编号。");
      return;
    } finally { sending.current = false; }
    const draftId = new URLSearchParams(window.location.search).get("prediction");
    if (draftId && mode === "journal") {
      try { sessionStorage.removeItem("prediction:" + draftId); } catch { /* saved */ }
    }
    setMode(null); setTitle(""); setBody(""); await load();
  }

  const items = listOf<Dict>(timeline, "items");
  const references = new Map<string, string>();
  for (const item of items) {
    if (item.entity_type !== "journal") continue;
    const match = /^Polymarket · 合约 ([0-9]{1,30})$/m.exec(value(item.summary));
    if (match && !references.has(match[1])) references.set(match[1], value(item.title));
  }
  return <Card className={`研究-记忆卡 研究-可折叠卡片${expanded ? " expanded" : ""}`} kicker="研究档案" title="研究历史" action={<ActionGroup className="research-detail-actions" align="end">{expanded && <><Button className="close-button" type="button" onClick={() => setMode("journal")}>添加日志条目</Button><Button className="close-button" type="button" onClick={() => setMode("decision")}>记录决策</Button></>}<Button className="research-collapse-toggle" type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? "收起" : `展开${timeline ? ` · ${items.length}` : ""}`}<ChevronDown aria-hidden="true" /></Button></ActionGroup>}>
    {!expanded ? <p className="research-collapsed-hint">日志条目、决策以及完整标的时序默认隐藏。</p> : <>
    {references.size > 0 && <Disclosure title="历史引用的预测市场">
      {[...references].map(([id, title]) => <p key={id}><LinkButton size="sm" href={"/predictions?market="+id}>{title} · 合约 {id}</LinkButton></p>)}
      <p>仅含当前已加载的日志，进入后需手动查询公开市场。</p>
    </Disclosure>}
    {mode && <div className="continuity-editor"><div className="research-form-grid"><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>{mode === "journal" ? "记录类型" : "决策类型"}</span>{mode === "journal" ? <Select required value={entryType} onChange={(event) => setEntryType(event.target.value)}>{["note", "observation", "reflection", "postmortem", "question"].map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}</Select> : <Select required value={decisionType} onChange={(event) => setDecisionType(event.target.value)}>{["watch", "no_action", "initiate_intent", "add_intent", "hold", "reduce_intent", "exit_intent", "avoid", "research_more"].map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}</Select>}</label><label className="research-field"><span><b className="required-mark" aria-hidden="true">*</b>标题</span><Input required value={title} onChange={(event) => setTitle(event.target.value)} /></label><label className="research-field research-field-wide"><span><b className="required-mark" aria-hidden="true">*</b>{mode === "journal" ? "正文（Markdown）" : "决策理由"}</span><Textarea required rows={5} value={body} onChange={(event) => setBody(event.target.value)} /></label></div><FormActions className="research-form-actions"><Button className="close-button" type="button" onClick={() => setMode(null)}>取消</Button>
<ActionButton busy={busy} onClick={() => { void submit(); }} primary>保存</ActionButton></FormActions></div>}
    <ErrorNote>{error}</ErrorNote>{loading ? <Empty>加载时间线…</Empty> : items.length === 0 ? <Empty>目前尚无时间记录。</Empty> : <div className="research-timeline">{items.map((item) => <article key={value(item.entity_id)}><div><Badge value={value(item.entity_type).toUpperCase()} /><time>{formatDate(item.occurred_at)}</time></div><strong>{value(item.title)}</strong><p>{value(item.summary)}</p><small className="mono">{value(item.entity_id)}{item.source_name ? ` · ${value(item.source_name)}` : ""}</small></article>)}</div>}
    </>}
  </Card>;
}

export function ResearchContinuity({ activeModule, subject, state, onWrite, onRefresh, busy, observationSeed, planReviewRequest, chartSeed, chartReviewRequest, onPlanEditingChange }: { activeModule: string; subject: Dict; state: Dict; onWrite: Write; onRefresh: () => void; busy: boolean; observationSeed: ObservationResearchSeed | null; planReviewRequest: number; chartSeed: ChartResearchContext | null; chartReviewRequest: number; onPlanEditingChange: (open: boolean) => void }) {
  return <>
    <section id="research-panel-trade-plan" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-trade-plan" hidden={activeModule !== "trade-plan"}>
    <TradePlanWorkspace active={activeModule === "trade-plan"} subject={subject} state={state} onWrite={onWrite} onRefresh={onRefresh} busy={busy} observationSeed={observationSeed} reviewRequest={planReviewRequest} chartSeed={chartSeed} chartReviewRequest={chartReviewRequest} onEditingChange={onPlanEditingChange} />
    </section>
    <section id="research-panel-history" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-history" hidden={activeModule !== "history"}>
    <ResearchMemoryWorkspace subject={subject} onWrite={onWrite} busy={busy} />
    </section>
  </>;
}
