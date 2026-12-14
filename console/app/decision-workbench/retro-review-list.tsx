"use client";

import { displayCode } from "../lib/display-code";
import { asObject as asDict, textStringified as text } from "../lib/coerce";

import { Button, Input, Select, Textarea } from "../components/ui/controls";

import { useEffect, useRef, useState } from "react";
import { ActionGroup, FormActions, ActionButton, Badge, Disclosure, Empty, ErrorNote, FormField, Table, formatDate, shortId } from "../components/ui";
import { getJson, listOf, postApi, useApi } from "../lib/api";
import { OriginalPeriodReview, type OriginalPeriodReviewSource } from "../components/original-period-review";
import { historicalTime } from "../lib/historical-trade-plan";

import { loadRetroDraft, saveRetroDraft, clearRetroDraft, retroReviewRequest, type RetroDraft } from "../lib/retro-review-draft";

type Dict = Record<string, unknown>;
import { FindingFollowup, RetroCoverage, SavedFollowup, type FollowupEdit } from "./retro-workflow";
import { FindingChoiceComparison } from "./retro-comparison";
type FindingEdit = FollowupEdit;

const findingCopy = new Map([
  ["成交前没有可证明的 Trade Plan 快照", "没有可核实的成交前交易计划快照"],
  ["同一成交标的存在多个事前 Trade Plan", "同一标的在成交前有多份交易计划"],
  ["成交时对应 Trade Plan 并非 ACTIVE", "成交时对应的交易计划未生效"],
  ["Trade Plan 没有 stop_price，也没有可识别的失效/止损条件。", "交易计划未设止损价，也没有可识别的失效或止损条件。"],
  ["成交缺少匹配的事前 Decision Record", "成交前缺少匹配的决策记录"],
]);

function findingText(value: unknown, fallback = "—") {
  const original = text(value, fallback);
  return findingCopy.get(original) ?? original;
}

function savedReviewSource(runId: string, receipt: Dict, original: Dict, requestKey: unknown): OriginalPeriodReviewSource | null {
  const ordered = (value: unknown, expected: unknown) => Array.isArray(value) && Array.isArray(expected)
    && value.length === expected.length && value.every((item, index) => item === expected[index]);
  const savedFindings = receipt.finding_reviews, originalFindings = original.finding_reviews;
  const { review_id: reviewId, created_at: cutoff, version } = receipt;
  return typeof reviewId === "string" && Boolean(reviewId)
    && typeof cutoff === "string" && historicalTime(cutoff) !== null
    && typeof version === "number"
    && requestKey === original.idempotency_key && receipt.run_id === original.run_id
    && receipt.version === Number(original.expected_version) + 1
    && receipt.status === original.review_status && receipt.note_markdown === original.note_markdown
    && receipt.reviewed_by === original.confirmed_by && receipt.authorization_note === original.authorization_note
    && ordered(receipt.action_items, original.action_items)
    && Array.isArray(savedFindings) && Array.isArray(originalFindings)
    && savedFindings.length === originalFindings.length
    && savedFindings.every((item, index) => {
      const saved = asDict(item), submitted = asDict(originalFindings[index]);
      return ["finding_key", "status", "note", "followup", "question_id", "question_version"]
        .every(field => (saved[field] ?? null) === (submitted[field] ?? null));
    }) ? { runId, reviewId, version, cutoff } : null;
}

function editsFrom(review: Dict): Record<string, FindingEdit> {
  return Object.fromEntries(listOf<Dict>(review, "finding_reviews").map((item) => [
    text(item.finding_key, ""),
    { status: text(item.status, ""), note: text(item.note, ""), followup: text(item.followup, ""), question_id: item.question_id as string | null, question_version: item.question_version as number | null },
  ]).filter(([key]) => key));
}

function ReviewCard({ run, onUpdated, readUnavailable }: { run: Dict; onUpdated: () => void; readUnavailable: boolean }) {
  const runId = text(run.run_id, "");
  const findings = listOf<Dict>(run, "findings");
  const latestReview = asDict(run.latest_review);
  const reviewVersion = Number(latestReview.version ?? 0);
  const [editing, setEditing] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [storageOk, setStorageOk] = useState(true);
  const restored = useRef(false);
  const [saving, setSaving] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [draftVersion, setDraftVersion] = useState(reviewVersion);
  const [attempt, setAttempt] = useState("");
  const [pendingRequest, setPendingRequest] = useState<Dict | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; source?: OriginalPeriodReviewSource } | null>(null);
  const savedSource = feedback?.source;
  const [earlierReviewId, setEarlierReviewId] = useState("");
  const earlierReviews = listOf<Dict>(run, "review_history").filter(review =>
    review.run_id === runId && typeof review.review_id === "string" && Boolean(review.review_id)
    && review.review_id !== savedSource?.reviewId
    && typeof review.version === "number" && Number.isSafeInteger(review.version)
    && review.version > 0 && review.version < reviewVersion && historicalTime(review.created_at) !== null);
  const earlierReview = earlierReviews.find(review => review.review_id === earlierReviewId);
  const findingTitles = Object.fromEntries(findings.map(finding =>
    [text(finding.finding_key), findingText(finding.title, displayCode(finding.code))]));
  const workflow = useApi<{ data: Dict }>(`/api/retro/${encodeURIComponent(runId)}/workflow`, { enabled: inspect || editing });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState(text(latestReview.status, "OPEN"));
  const [note, setNote] = useState(text(latestReview.note_markdown, ""));
  const [actions, setActions] = useState(listOf<string>(latestReview, "action_items").join("\n"));
  const [findingEdits, setFindingEdits] = useState<Record<string, FindingEdit>>(() => editsFrom(latestReview));
  const reviewedCount = findings.filter((finding) => findingEdits[text(finding.finding_key, "")]?.status).length;

  function draftSnapshot(pending = pendingRequest !== null): RetroDraft {
    return { version: draftVersion, attempt, status, note, actions, findings: findingEdits, pending };
  }
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const cached = loadRetroDraft(runId);
    if (cached) {
      setDraftVersion(cached.version); setAttempt(cached.attempt); setStatus(cached.status);
      setNote(cached.note); setActions(cached.actions); setFindingEdits(cached.findings);
      setEditing(true);
      if (cached.pending) {
        const request = retroReviewRequest(runId, cached);
        setPendingRequest(request); void checkReceipt(request);
      } else setFeedback({ message: "已恢复本地草稿。保存前请复核。" });
    }
    setHydrated(true);
  }, [runId]);
  useEffect(() => {
    if (!hydrated) return;
    if (editing || pendingRequest) setStorageOk(saveRetroDraft(runId, draftSnapshot()));
    else clearRetroDraft(runId);
  }, [hydrated, editing, pendingRequest, draftVersion, attempt, status, note, actions, findingEdits, runId]);
  useEffect(() => {
    if (!hydrated || editing) return;
    setStatus(text(latestReview.status, "OPEN"));
    setNote(text(latestReview.note_markdown, ""));
    setActions(listOf<string>(latestReview, "action_items").join("\n"));
    setFindingEdits(editsFrom(latestReview));
  }, [reviewVersion, editing, hydrated]);

  function setFinding(findingKey: string, patch: Partial<FindingEdit>) {
    setFindingEdits((current) => ({
      ...current,
      [findingKey]: { ...(current[findingKey] ?? { status: "", note: "" }), ...patch },
    }));
  }

  async function save() {
    if (saving || pendingRequest || readUnavailable) return;
    if (reviewVersion !== draftVersion) { setError("最新版复核已保存。下方对比查看，你的草稿已保留。"); return; }
    if (Object.values(findingEdits).some(edit => edit.followup && (!edit.status || (edit.followup === "QUESTION" && !edit.question_id) || (edit.followup === "NO_FOLLOWUP" && !edit.note.trim())))) {
      setError("请选择发现的处理方式，并完成其后续跟进或理由说明。"); return;
    }
    const disputedWithoutNote = findings.some((finding) => {
      const edit = findingEdits[text(finding.finding_key, "")];
      return edit?.status === "DISPUTED" && !edit.note.trim();
    });
    if (disputedWithoutNote) {
      setError("一个有争议的发现需要备注。");
      return;
    }
    setFeedback(null);
    const submitted = draftSnapshot(true);
    const request = retroReviewRequest(runId, submitted);
    setStorageOk(saveRetroDraft(runId, submitted));
    setPendingRequest(request);
    await sendReview(request);
  }

  function finishSave(source: OriginalPeriodReviewSource, recovered: boolean) {
    clearRetroDraft(runId); setPendingRequest(null); setError(null); setEditing(false);
    setFeedback({ source, message: `复核 v${source.version} 已保存。${recovered ? " 未重新提交即恢复了原始回执。" : ""}` });
    onUpdated();
  }

  async function checkReceipt(request: Dict) {
    setRecovering(true);
    try {
      const original = asDict(asDict(request.arguments).request);
      const key = text(original.idempotency_key);
      const response = asDict(await getJson(
        `/api/retro/${encodeURIComponent(runId)}/review-receipt?idempotency_key=${encodeURIComponent(key)}`,
      ));
      const source = savedReviewSource(runId, asDict(response.data), original, response.request_id);
      if (source) {
        finishSave(source, true);
      } else {
        setError("保存尚未确认。请再次检查，或使用相同的请求键重新提交原复核。");
      }
    } catch {
      setError("回执读取不可用。您的原始复核仍被保留，未提交新的申请。");
    } finally { setRecovering(false); }
  }

  async function sendReview(request: Dict) {
    setSaving(true); setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", request);
      const envelope = asDict(response.result);
      if (envelope.ok === false) {
        setPendingRequest(null);
        setError(text(listOf<Dict>(envelope, "errors")[0]?.message, "复核修订被拒。"));
        onUpdated();
        return;
      }
      const original = asDict(asDict(request.arguments).request);
      const receipt = asDict(envelope.data);
      const source = savedReviewSource(runId, receipt, original, receipt.idempotency_key);
      if (envelope.ok !== true || !source) {
        throw new Error("未核实的复核保存回复");
      }
      finishSave(source, false);
    } catch {
      setError("保存响应不可用。正在检查原始回执…");
      await checkReceipt(request);
    } finally { setSaving(false); }
  }

  return <article className="journal-review-run" id={`review-${runId}`}>
    <header><div><strong>{text(run.period_start).slice(0, 10)} → {text(run.period_end).slice(0, 10)}</strong><small>{formatDate(run.generated_at)} · {shortId(runId)}</small></div><ActionGroup className="page-actions"><Badge value={text(run.status)} /><Badge value={reviewVersion ? text(latestReview.status) : "UNREVIEWED"} /></ActionGroup></header>
    <p>{findings.length} 规则检查结果{findings.length === 1 ? "" : "s"} · 生成的事实保持不变。</p>
    {findings.length ? <Disclosure className="journal-review-finding-disclosure" title={`查看 ${findings.length} 项检查结果`} variant="compact"><div className="journal-review-findings">{findings.map((finding) => <div key={text(finding.finding_key)}><span><strong>{findingText(finding.title, displayCode(finding.code))}</strong><small>{findingText(finding.detail)}</small></span><Badge value={text(finding.severity)} /></div>)}</div></Disclosure> : <span className="card-note">无规则检查结果。</span>}
    <ActionGroup className="page-actions"><ActionButton disabled={!hydrated || saving || recovering || pendingRequest !== null || (!editing && readUnavailable)} onClick={() => { setFeedback(null); setError(null); if (!editing) { setDraftVersion(reviewVersion); setAttempt(`console-retro-review-${crypto.randomUUID()}`); } setEditing(value => !value); }}>{editing ? "放弃草稿" : reviewVersion ? "修订复核" : "复查发现"}</ActionButton></ActionGroup>
    <Button onClick={() => { setInspect(true); workflow.refresh(); }}>检查覆盖范围并重新加载跟进事项</Button>
    {(inspect || editing) && (workflow.loading ? <p>正在核对已存记录的覆盖情况…</p> : workflow.error ? <ErrorNote>覆盖范围及后续操作选择不可用，原始发现仍被保存。</ErrorNote> : workflow.data?.data ? <RetroCoverage data={workflow.data.data} /> : null)}
    {reviewVersion > 0 && <Disclosure title="保存后续选择"><ul>{listOf<Dict>(latestReview, "finding_reviews").map(row => <SavedFollowup key={text(row.finding_key)} row={row} data={workflow.data?.data} />)}</ul></Disclosure>}
    {reviewVersion > 0 && typeof latestReview.review_id === "string" && typeof latestReview.created_at === "string"
      && (latestReview.review_id !== savedSource?.reviewId || reviewVersion !== savedSource?.version)
      && <OriginalPeriodReview key={latestReview.review_id} runId={runId} reviewId={latestReview.review_id}
        version={reviewVersion} cutoff={latestReview.created_at} findingTitles={findingTitles} />}
    {!storageOk && <ErrorNote>浏览器存储不可用或草稿过大。请保持此页面打开以保存您的编辑。</ErrorNote>}
    {feedback && <p role="status">{feedback.message}</p>}
    {savedSource && <OriginalPeriodReview key={`receipt-${savedSource.reviewId}`} {...savedSource}
      title="阅读已保存的复核" findingTitles={findingTitles} />}
    {!!earlierReviews.length && <Disclosure title="早期复核版本" variant="compact">
      <FormField label="复核版本"><Select value={earlierReview ? earlierReviewId : ""}
        onChange={event => setEarlierReviewId(event.target.value)}>
        <option value="">选择版本</option>
        {earlierReviews.map(review => <option key={text(review.review_id)} value={text(review.review_id)}>
          v{text(review.version)} · {formatDate(review.created_at)}
        </option>)}
      </Select></FormField>
      {earlierReview && <OriginalPeriodReview key={earlierReviewId} runId={runId} reviewId={earlierReviewId}
        version={Number(earlierReview.version)} cutoff={text(earlierReview.created_at)}
        title="阅读之前的复核" findingTitles={findingTitles} />}
    </Disclosure>}
    {pendingRequest && <section aria-label="复核保存恢复"><ErrorNote>{error}</ErrorNote><p>您提交的复核内容保持不变。查看回执不会重新提交。</p><Button disabled={saving || recovering} onClick={() => { void checkReceipt(pendingRequest); }}>检查已保存复核</Button><Button disabled={saving || recovering} onClick={() => { void sendReview(pendingRequest); }}>重试原始复核</Button></section>}
    {editing && !pendingRequest ? <section className="journal-review-editor">
      {reviewVersion !== draftVersion && <section aria-label="复核版本冲突"><h4>已保存较新版本的复核</h4><p>您的草稿始于 v{draftVersion}，保存的复核版本为 v{reviewVersion}. 比较两者后再继续。不会自动合并更改。</p><Table><thead><tr><th>字段</th><th>已保存版本{reviewVersion}</th><th>我的草稿</th></tr></thead><tbody>{[["状态", displayCode(latestReview.status), displayCode(status)], ["笔记", text(latestReview.note_markdown, ""), note], ["操作", listOf<string>(latestReview, "action_items").join("\n"), actions]].map(([label, saved, own]) => <tr key={label}><th>{label}</th><td>{saved || "—"}</td><td>{own || "—"}</td></tr>)}</tbody></Table><FindingChoiceComparison saved={listOf<Dict>(latestReview, "finding_reviews")} draft={findingEdits} findings={findings} /><Button onClick={() => { setDraftVersion(reviewVersion); setAttempt(`console-retro-review-${crypto.randomUUID()}`); setError(null); }}>保留我的草稿并对照版本{reviewVersion}</Button><p>此操作仅更新草稿基础。附注复核修订仍为独立操作。</p></section>}

      <div className="journal-review-progress"><strong>{reviewedCount} / {findings.length} 发现已处理</strong><progress max={Math.max(findings.length, 1)} value={reviewedCount} /><ActionGroup className="page-actions"><Button type="button" onClick={() => setFindingEdits(current => Object.fromEntries(findings.map(finding => { const id = text(finding.finding_key, ""); return [id, { ...current[id], status: "ACCEPTED", note: current[id]?.note ?? "" }]; }))) }>接受全部</Button><Button type="button" onClick={() => setFindingEdits({})}>清除处置状态</Button></ActionGroup></div>
      <div className="portfolio-form-grid"><FormField label="复核状态" required><Select required value={status} onChange={(event) => setStatus(event.target.value)}>{["OPEN", "ACCEPTED", "DISPUTED", "RESOLVED"].map((item) => <option key={item} value={item}>{displayCode(item)}</option>)}</Select></FormField><FormField label="复核笔记"><Textarea rows={4} value={note} onChange={(event) => setNote(event.target.value)} /></FormField><FormField label="待办事项"><Textarea rows={4} value={actions} onChange={(event) => setActions(event.target.value)} placeholder="填写 1 至 3 项具体改进措施，每行一项。" /></FormField></div>
      {findings.length ? <div className="journal-finding-editor">{findings.map((finding, index) => { const key = text(finding.finding_key, ""); const edit = findingEdits[key] ?? { status: "", note: "" }; return <div key={key}><span><strong>{index + 1} · {displayCode(finding.code)}</strong><small>{findingText(finding.title)}</small><small>{findingText(finding.detail)}</small><code>{shortId(key)}</code></span><Select aria-label={`${displayCode(finding.code)} 处理结果`} value={edit.status} onChange={(event) => setFinding(key, { status: event.target.value })}><option value="">未复核</option><option value="ACCEPTED">已采纳</option><option value="DISPUTED">有异议</option><option value="RESOLVED">已解决</option></Select><label><span>{(edit.status === "DISPUTED" || edit.followup === "NO_FOLLOWUP") ? <b className="required-mark" aria-hidden="true">*</b> : null}复核说明</span><Input aria-label={`${displayCode(finding.code)} 备注`} required={edit.status === "DISPUTED" || edit.followup === "NO_FOLLOWUP"} value={edit.note} onChange={(event) => setFinding(key, { note: event.target.value })} placeholder={edit.status === "DISPUTED" ? "需修正备注" : "可选备注"} /></label><FindingFollowup runId={runId} findingKey={key} data={listOf<Dict>(workflow.data?.data, "findings").find(f => f.finding_key === key)} edit={edit} onChange={patch => setFinding(key, patch)} /></div>; })}</div> : null}
      <ErrorNote>{error}</ErrorNote><FormActions className="page-actions journal-review-submit"><ActionButton busy={saving} disabled={reviewVersion !== draftVersion || readUnavailable} onClick={() => { void save(); }} primary>附注复核修订</ActionButton><small>生成的发现保持不变。</small></FormActions>
    </section> : null}
  </article>;
}

export function RetroReviewList({ runs, onUpdated, readUnavailable = false }: { runs: Dict[]; onUpdated: () => void; readUnavailable?: boolean }) {
  if (runs.length === 0) return <Empty>尚未生成任何不可变周期的复核。</Empty>;
  return <div className="journal-review-list">{runs.map((run) => <ReviewCard key={text(run.run_id)} run={run} onUpdated={onUpdated} readUnavailable={readUnavailable} />)}</div>;
}
