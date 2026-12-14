"use client";

import { asObject as asDict, textStringified as text, numberOrZero as number } from "../lib/coerce";

import { Button, Input, Textarea } from "../components/ui/controls";

import { useAccountLabel } from "../components/account-aliases";

import { useEffect, useMemo, useRef, useState } from "react";
import { ActionGroup, FormActions, ActionButton, Badge, Disclosure, ErrorNote, formatDate, shortId } from "../components/ui";
import { MultiSelectAutosuggest, type AutosuggestOption } from "../components/multi-select-autosuggest";
import { listOf, postApi } from "../lib/api";
import { requireCycleOverridePreview, requireCycleOverrideReceipt } from "./cycle-adjustment-response";

type Dict = Record<string, unknown>;
type Operation = "SPLIT" | "MERGE" | "RELINK";
type SplitGroup = "A" | "B";

function cycleOption(cycle: Dict, accountLabel: (account: Dict) => string): AutosuggestOption {
  return {
    value: text(cycle.cycle_id, ""),
    label: `${shortId(cycle.instrument_id)} · ${formatDate(cycle.opened_at)} → ${cycle.closed_at ? formatDate(cycle.closed_at) : "打开"}`,
    description: `${text(cycle.status, "UNKNOWN")} · ${text(cycle.quality, "UNKNOWN")} · ${accountLabel(cycle)}`,
  };
}

export function CycleAdjustmentEditor({
  cycles,
  transactions,
  overrideRevisions,
  onApplied,
}: {
  cycles: Dict[];
  transactions: Dict[];
  overrideRevisions: Dict[];
  onApplied: () => void;
}) {
  const accountLabel = useAccountLabel();
  const [operation, setOperation] = useState<Operation>("SPLIT");
  const [selectedCycleIds, setSelectedCycleIds] = useState<string[]>([]);
  const [targetCycleId, setTargetCycleId] = useState("");
  const [splitAssignments, setSplitAssignments] = useState<Record<string, SplitGroup>>({});
  const [splitNames, setSplitNames] = useState<Record<SplitGroup, string>>({ A: "前一周期", B: "后续周期" });
  const [relinkActivityIds, setRelinkActivityIds] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Dict | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const generation = useRef(0);
  const requestLock = useRef<object | null>(null);
  type ReviewedRequest = { body: ReturnType<typeof payload>; scope: string };
  type UnconfirmedRequest = { request: ReviewedRequest; generation: number };
  const reviewedRequest = useRef<ReviewedRequest | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedRequest | null>(null);
  const unconfirmedRequest = useRef<UnconfirmedRequest | null>(null);

  function rememberUnconfirmed(value: UnconfirmedRequest | null) {
    unconfirmedRequest.current = value;
    setUnconfirmed(value);
  }
  const scopeSignature = JSON.stringify([cycles, transactions, overrideRevisions]);
  const currentScope = useRef(scopeSignature);
  currentScope.current = scopeSignature;
  const cycleOptions = useMemo(() => cycles.map((cycle) => cycleOption(cycle, accountLabel)), [cycles, accountLabel]);
  const selectedCycles = cycles.filter((cycle) => selectedCycleIds.includes(text(cycle.cycle_id, "")));
  const sourceActivityIds = Array.from(new Set(selectedCycles.flatMap((cycle) => listOf<string>(cycle, "activity_ids"))));
  const activityById = new Map(transactions.map((transaction) => [text(transaction.provider_transaction_id, ""), transaction]));
  const targetOptions = cycleOptions.filter((option) => !selectedCycleIds.includes(option.value));
  const groupA = sourceActivityIds.filter((activityId) => splitAssignments[activityId] === "A");
  const groupB = sourceActivityIds.filter((activityId) => splitAssignments[activityId] === "B");
  const unassigned = sourceActivityIds.filter((activityId) => !splitAssignments[activityId]);

  function invalidatePreview() {
    generation.current += 1;
    reviewedRequest.current = null;
    setPreview(null);
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      generation.current += 1;
      reviewedRequest.current = null;
    };
  }, []);

  useEffect(() => { invalidatePreview(); }, [scopeSignature]);

  useEffect(() => {
    if (!unconfirmed) return;
    for (const revision of overrideRevisions) {
      if (revision.idempotency_key !== unconfirmed.request.body.idempotency_key) continue;
      try {
        requireCycleOverrideReceipt(revision, unconfirmed.request.body);
        rememberUnconfirmed(null);
        setError(null);
        return;
      } catch { /* A foreign or incomplete durable receipt cannot resolve uncertainty. */ }
    }
  }, [overrideRevisions, unconfirmed]);

  useEffect(() => {
    setSplitAssignments((current) => Object.fromEntries(
      Object.entries(current).filter(([activityId]) => sourceActivityIds.includes(activityId)),
    ));
    setRelinkActivityIds((current) => current.filter((activityId) => sourceActivityIds.includes(activityId)));
    invalidatePreview();
  }, [selectedCycleIds.join("|")]);

  useEffect(() => {
    const validIds = new Set(cycles.map((cycle) => text(cycle.cycle_id, "")));
    setSelectedCycleIds((current) => current.filter((cycleId) => validIds.has(cycleId)));
    if (targetCycleId && !validIds.has(targetCycleId)) setTargetCycleId("");
  }, [cycles, targetCycleId]);

  function changeOperation(value: Operation) {
    setOperation(value);
    setSelectedCycleIds([]);
    setTargetCycleId("");
    setSplitAssignments({});
    setRelinkActivityIds([]);
    invalidatePreview();
    setError(null);
  }

  function activityPresentation(activityId: string): { title: string; detail: string } {
    const activity = activityById.get(activityId);
    if (!activity) return { title: shortId(activityId), detail: "持久活动参考" };
    return {
      title: `${text(activity.side, text(activity.kind, "ACTIVITY")).toUpperCase()} · ${text(activity.quantity)} @ ${text(activity.price)} ${text(activity.currency, "")}`,
      detail: `${shortId(activity.instrument_id)} · ${formatDate(activity.occurred_at)} · ${accountLabel(activity)}`,
    };
  }

  function assignChronologicalHalves() {
    const ordered = [...sourceActivityIds].sort((left, right) => {
      const leftTime = Date.parse(text(activityById.get(left)?.occurred_at, "")) || 0;
      const rightTime = Date.parse(text(activityById.get(right)?.occurred_at, "")) || 0;
      return leftTime - rightTime;
    });
    const boundary = Math.max(1, Math.floor(ordered.length / 2));
    setSplitAssignments(Object.fromEntries(ordered.map((activityId, index) => [activityId, index < boundary ? "A" : "B"])));
    invalidatePreview();
  }

  const rootCycleId = selectedCycleIds[0] ?? "";
  const canPreview = operation === "SPLIT"
    ? selectedCycleIds.length === 1 && sourceActivityIds.length >= 2 && groupA.length > 0 && groupB.length > 0 && unassigned.length === 0
    : operation === "MERGE"
      ? selectedCycleIds.length >= 2
      : selectedCycleIds.length >= 1 && Boolean(targetCycleId) && relinkActivityIds.length > 0;

  function payload() {
    const latestVersion = overrideRevisions
      .filter((item) => text(item.root_cycle_id, "") === rootCycleId)
      .reduce((current, item) => Math.max(current, number(item.version)), 0);
    const cycleIds = operation === "RELINK"
      ? [...selectedCycleIds, targetCycleId]
      : selectedCycleIds;
    return {
      root_cycle_id: rootCycleId,
      operation,
      cycle_ids: cycleIds,
      activity_ids: operation === "RELINK" ? relinkActivityIds : [],
      split_groups: operation === "SPLIT" ? [groupA, groupB] : [],
      target_cycle_id: operation === "RELINK" ? targetCycleId : null,
      note: note.trim() || null,
      expected_version: latestVersion,
      idempotency_key: `console-trade-cycle-override-${crypto.randomUUID()}`,
      authorization_note: `User confirmed the ${operation} impact for the exact Trade Cycle projection.`,
    };
  }

  async function previewImpact() {
    if (requestLock.current || unconfirmedRequest.current) return;
    if (!canPreview) {
      setError(operation === "SPLIT"
        ? "将每个来源活动分配到A组或B组，两组都必须包含至少一个活动。"
        : operation === "MERGE"
          ? "至少选择两个交易周期以合并。"
          : "请选择一个或多个源交易周期、至少一项活动，以及一个目标交易周期。");
      return;
    }
    const sequence = ++generation.current;
    const request = payload();
    const lock = {};
    requestLock.current = lock;
    reviewedRequest.current = null;
    setBusy("preview");
    setError(null);
    setPreview(null);
    try {
      const response = requireCycleOverridePreview(await postApi<unknown>("/api/trade-cycle-overrides/preview", request), request);
      if (!active.current || sequence !== generation.current || currentScope.current !== scopeSignature) return;
      reviewedRequest.current = { body: request, scope: scopeSignature };
      setPreview(response);
    } catch (cause) {
      if (active.current && sequence === generation.current && currentScope.current === scopeSignature) {
        setError(cause instanceof Error ? cause.message : "交易周期预览失败。");
      }
    } finally {
      if (active.current && requestLock.current === lock) {
        requestLock.current = null;
        setBusy(null);
      }
    }
  }

  async function applyRevision(original?: UnconfirmedRequest) {
    const reviewed = original?.request ?? reviewedRequest.current;
    const pending = unconfirmedRequest.current;
    if ((!original && !preview) || !reviewed || requestLock.current || reviewed.scope !== currentScope.current
      || (pending && pending.request.body.idempotency_key !== reviewed.body.idempotency_key)) return;
    const request = reviewed.body;
    const sequence = original?.generation ?? generation.current;
    const lock = {};
    requestLock.current = lock;
    setBusy("apply");
    setError(null);
    try {
      // Submit the exact draft and key whose projection the user reviewed.
      requireCycleOverrideReceipt(await postApi<unknown>("/api/trade-cycle-overrides", request), request);
      if (active.current) rememberUnconfirmed(null);
      if (!active.current || currentScope.current !== scopeSignature) return;
      if (sequence === generation.current) {
        invalidatePreview();
        setSelectedCycleIds([]);
        setTargetCycleId("");
        setSplitAssignments({});
        setRelinkActivityIds([]);
        setNote("");
      }
      onApplied();
    } catch (cause) {
      if (active.current) {
        rememberUnconfirmed({ request: reviewed, generation: sequence });
        if (sequence === generation.current && currentScope.current === scopeSignature) {
          setError(cause instanceof Error ? cause.message : "交易周期修订失败。");
        }
      }
    } finally {
      if (active.current && requestLock.current === lock) {
        requestLock.current = null;
        setBusy(null);
      }
    }
  }

  const previewImpacts = listOf<Dict>(preview, "impacts");
  return <Disclosure
    className="cycle-adjustment-disclosure"
    title="周期调整"
    description="拆分一个周期，合并相似周期，或重新连接完全相同的活动。预览是强制性的。"
    meta={preview ? <Badge value="PREVIEW READY" tone="good" /> : <Badge value="APPEND ONLY" tone="neutral" />}
  >
    <div className="cycle-adjustment-editor">
      <div className="cycle-adjustment-operations" role="tablist" aria-label="交易周期调整操作">
        {(["SPLIT", "MERGE", "RELINK"] as Operation[]).map((item) => <Button variant={operation === item ? "primary" : "secondary"} type="button" role="tab" aria-selected={operation === item} className={operation === item ? "selected" : ""} key={item} onClick={() => changeOperation(item)}>{item.charAt(0) + item.slice(1).toLowerCase()}</Button>)}
      </div>

      <section className="cycle-adjustment-step">
        <header><span>1</span><div><strong>{operation === "SPLIT" ? "选择一个来源周期" : "选择来源周期"}</strong><small>{operation === "MERGE" ? "从同一账户、标的、服务商和货币中至少选择两个交易周期。" : operation === "RELINK" ? "请选择当前包含活动的周期进行移动。" : "所选交易周期将被划分为两个衍生交易周期。"}</small></div></header>
        <MultiSelectAutosuggest label={operation === "SPLIT" ? "源周期" : "数据源周期"} placeholder="按证券或日期搜索" options={cycleOptions} value={selectedCycleIds} onChange={(values) => { setSelectedCycleIds(operation === "SPLIT" ? values.slice(-1) : values); invalidatePreview(); }} maxSuggestions={8} closeOnSelect={operation === "SPLIT"} />
      </section>

      {operation === "SPLIT" && rootCycleId ? <section className="cycle-adjustment-step">
        <header><span>2</span><div><strong>将每项活动进行分区</strong><small>请同时命名两个目的地，然后分配每笔成交。未分配的活动将阻止预览。</small></div><div className="cycle-adjustment-counts"><Badge value={`${groupA.length} ${splitNames.A}`} /><Badge value={`${groupB.length} ${splitNames.B}`} /><Badge value={`${unassigned.length} UNASSIGNED`} tone={unassigned.length ? "warn" : "good"} /></div></header>
        <div className="cycle-split-destinations"><label><span>A组目标地点</span><Input value={splitNames.A} onChange={(event) => { setSplitNames((current) => ({ ...current, A: event.target.value })); invalidatePreview(); }} /></label><label><span>B组目标地点</span><Input value={splitNames.B} onChange={(event) => { setSplitNames((current) => ({ ...current, B: event.target.value })); invalidatePreview(); }} /></label><ActionGroup className="page-actions"><Button type="button" onClick={assignChronologicalHalves}>按时间顺序拆分</Button><Button type="button" onClick={() => { setSplitAssignments({}); invalidatePreview(); }}>重置分配</Button></ActionGroup></div>
        <div className="cycle-activity-assignment-list">{sourceActivityIds.map((activityId) => { const presentation = activityPresentation(activityId); const assignment = splitAssignments[activityId]; return <article key={activityId}><div><strong>{presentation.title}</strong><small>{presentation.detail}</small></div><div className="cycle-assignment-buttons" role="group" aria-label={`分配 ${presentation.title}`}><Button variant={assignment === "A" ? "primary" : "secondary"} aria-pressed={assignment === "A"} type="button" className={assignment === "A" ? "selected" : ""} onClick={() => { setSplitAssignments((current) => ({ ...current, [activityId]: "A" })); invalidatePreview(); }}>{splitNames.A || "A组"}</Button><Button variant={assignment === "B" ? "primary" : "secondary"} aria-pressed={assignment === "B"} type="button" className={assignment === "B" ? "selected" : ""} onClick={() => { setSplitAssignments((current) => ({ ...current, [activityId]: "B" })); invalidatePreview(); }}>{splitNames.B || "B组"}</Button></div></article>; })}</div>
      </section> : null}

      {operation === "RELINK" && selectedCycleIds.length > 0 ? <section className="cycle-adjustment-step">
        <header><span>2</span><div><strong>选择要移动的活动</strong><small>仅选定来源交易周期中的精确活动符合资格。</small></div></header>
        <div className="cycle-activity-checklist">{sourceActivityIds.map((activityId) => { const presentation = activityPresentation(activityId); const checked = relinkActivityIds.includes(activityId); return <label key={activityId}><Input type="checkbox" checked={checked} onChange={() => { setRelinkActivityIds((current) => checked ? current.filter((item) => item !== activityId) : [...current, activityId]); invalidatePreview(); }} /><span><strong>{presentation.title}</strong><small>{presentation.detail}</small></span></label>; })}</div>
        <MultiSelectAutosuggest label="目标周期" placeholder="搜索目标交易周期" options={targetOptions} value={targetCycleId ? [targetCycleId] : []} onChange={(values) => { setTargetCycleId(values.at(-1) ?? ""); invalidatePreview(); }} maxSuggestions={8} closeOnSelect />
      </section> : null}

      <section className="cycle-adjustment-step cycle-adjustment-review">
        <header><span>{operation === "MERGE" ? "2" : "3"}</span><div><strong>复核与预览</strong><small>算法预测仍被保留。应用会附加一个不可变的手动修订。</small></div></header>
        <label className="cycle-adjustment-note"><span>修订说明</span><Textarea rows={3} value={note} onChange={(event) => { setNote(event.target.value); invalidatePreview(); }} placeholder="为何需要此项结构修正？" /></label>
        {preview ? <div className="cycle-adjustment-preview"><header><strong>建议生效预测</strong><Badge value={`${previewImpacts.length} IMPACT${previewImpacts.length === 1 ? "" : "S"}`} /></header>{previewImpacts.map((impact, index) => { const resultIds = listOf<string>(impact, "result_cycle_ids"); const effectiveCycles = listOf<Dict>(asDict(preview.effective_projection), "cycles").filter((cycle) => resultIds.includes(text(cycle.cycle_id, ""))); return <div key={`${text(impact.operation)}-${index}`}><span>{text(impact.operation)} · {text(impact.before_activity_count, "0")} → {text(impact.after_activity_count, "0")} 活动</span><small>来源： {listOf<string>(impact, "source_cycle_ids").map(shortId).join(", ")} · 结果： {resultIds.map(shortId).join(", ")}</small>{effectiveCycles.map((cycle, cycleIndex) => <article key={text(cycle.cycle_id)}><strong>{operation === "SPLIT" ? (cycleIndex === 0 ? splitNames.A : splitNames.B) : shortId(cycle.cycle_id)}</strong><span>{formatDate(cycle.opened_at)} → {cycle.closed_at ? formatDate(cycle.closed_at) : "打开"} · {listOf<string>(cycle, "activity_ids").length} 活动</span><small>{listOf<string>(cycle, "activity_ids").map((activityId) => activityPresentation(activityId).title).join(" · ")}</small><em>盈亏和数量在此次结构修订后需重新确定性计算。</em></article>)}<small>{listOf<string>(impact, "warning_codes").join(" · ") || "无额外警告代码。"}</small></div>; })}</div> : null}
        <ErrorNote>{error}</ErrorNote>
        {unconfirmed && <div role="alert" aria-label="应用未确认的结果">
          <strong>应用未确认的结果</strong>
          <p>原始应用结果尚未确认。它可能已被记录。您当前的草稿已保留，在预览其他更正之前，需先解决此原始请求。</p>
          <p>{unconfirmed.request.body.operation} · {shortId(unconfirmed.request.body.root_cycle_id)} · 预期版本 {unconfirmed.request.body.expected_version}</p>
          <p>原修订说明： {unconfirmed.request.body.note ?? "无笔记"}</p>
          <p>原始请求键： <code>{unconfirmed.request.body.idempotency_key}</code></p>
          {unconfirmed.request.scope !== scopeSignature
            ? <p>交易周期上下文已变更。请检查此请求键对应的持久化周期记录，对于变更后的上下文，重试已禁用。</p>
            : <p>检查已保存的交易周期记录，或明确使用相同密钥重新尝试原始已复核的请求。</p>}
          {(!preview || reviewedRequest.current?.body.idempotency_key !== unconfirmed.request.body.idempotency_key) && <ActionButton busy={busy === "apply"} disabled={busy !== null || unconfirmed.request.scope !== scopeSignature} onClick={() => { void applyRevision(unconfirmed); }}>重试原始请求</ActionButton>}
        </div>}
        <FormActions className="cycle-adjustment-actions"><ActionButton busy={busy === "preview"} disabled={busy !== null || Boolean(unconfirmed) || !canPreview} onClick={() => { void previewImpact(); }} primary>预览影响</ActionButton><ActionButton busy={busy === "apply"} disabled={busy !== null || !preview} tone={preview ? "warning" : "default"} onClick={() => { void applyRevision(); }}>应用修订</ActionButton><small>{preview ? "预览为最新状态。应用将追加已复核的结构修订。" : "“应用”功能在当前选择完成预览之前将保持禁用。"}</small></FormActions>
      </section>
    </div>
  </Disclosure>;
}
