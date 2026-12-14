"use client";

import { useEffect, useRef, useState } from "react";
import { FormActions, ActionGroup, Button, Card, Disclosure, ErrorNote, FieldLabel, Input, LinkButton, Select, Textarea, formatDate } from "../components/ui";
import { ObservationRefreshStatus, startObservationRefresh } from "../components/observation-refresh-status";
import { readQuickReviewDraft, saveQuickReviewDraft, clearQuickReviewDraft, type QuickPending } from "../lib/quick-review-draft";
import { navigateQuestionResearch } from "../lib/question-research";
import { getJson, postApi } from "../lib/api";

type Dict = Record<string, unknown>;
type ReviewMaterials = {
  prepared_at: string; reference_count: number; references_complete: boolean;
  references: Array<{ kind: string; source_id: string; version: string | null; as_of: string | null }>;
  coverage: Record<string, string>; pending_observation_reviews: number | null;
};
type ReviewReceipt = {
  decision_id: string; action: string; status: string; review_due_at: string | null;
  completion?: {
    decision_recorded: boolean; observation_reviews_changed: boolean;
    remaining_observation_reviews_at_review: number | null;
    materials_status: string; materials_journal_id: string | null;
    materials: ReviewMaterials | null;
  };
};
type Snapshot = {
  review_materials?: ReviewMaterials;
  subject_id: string; title: string; instrument_id: string | null; review_token: string; expires_at: string;
  baseline: { decision_id: string; title: string; rationale?: string; decided_at: string; recorded_at: string; theses: Array<{ thesis_id: string; revision_id: string; statement: string; assumptions?: Dict[]; invalidations?: Dict[] }>; plan: { plan_id: string; version: number } | null } | null;
  changes: Array<{ change_id: string; title: string; kind: string; old_value: unknown; new_value: unknown; occurred_at: string; relation_detail?: string; source_names?: string[] }>;
  coverage: Record<string, string>; warnings: string[]; positions: Array<{ account_ref: string; quantity: string; currency: string; as_of: string; snapshot_id: string }>;
  draft_baseline: null | { thesis_id: string; revision_id: string; revision_no: number; title: string; statement: string; rationale: string };
  latest_thinking: Array<{ note_id: string; note_revision_id: string; version: number; title: string; source_timestamp: string | null; observed_at: string; status: string; user_excerpt: string; user_summary: string; other_viewpoints: Array<{ speaker: string; summary: string }>; warnings: string[]; thinking_date: string | null; thinking_date_basis: string; previous_revision_id: string | null; comparison_basis: string; added_lines: string[]; removed_lines: string[]; comparison_truncated: boolean }>;
  pending_observation_reviews: number; can_maintain: boolean;
};
type ThinkingDraft = { statement: string; rationale: string; sourceRevisionId: string; sourceInstrumentId: string | null; expectedThesisId: string | null; expectedRevisionId: string | null };
const DEFAULT_REASON = "已复核可用变更，维持原有判断，无操作。";
function readable(value: unknown) { return value == null ? "不可用" : typeof value === "string" ? value : JSON.stringify(value, null, 2); }

export function QuickReview({ subjectId, enabled, onAdjustThesis, onAdjustPlan }: { subjectId: string; enabled: boolean; onAdjustThesis: (seed?: ThinkingDraft) => void; onAdjustPlan: () => void }) {
  const [pending, setPending] = useState<QuickPending | null>(null);
  const [recovery, setRecovery] = useState<"checking" | "unknown" | "not_found" | "error" | null>(null);
  const [restored, setRestored] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const storage = useRef<Storage | null>(null);
  const [thinkingDraft, setThinkingDraft] = useState<(ThinkingDraft & { before: string }) | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<"maintain" | "defer">("maintain");
  const [rationale, setRationale] = useState(DEFAULT_REASON);
  const [due, setDue] = useState("");
  const [refreshingNotes, setRefreshingNotes] = useState(false);
  const [notesChanged, setNotesChanged] = useState(false);
  const [notesUpdated, setNotesUpdated] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ReviewReceipt | null>(null);
  const [now, setNow] = useState(Date.now());
  const loaded = useRef(false);
  const [readFailed, setReadFailed] = useState(false);
  const generation = useRef(0);
  const intent = useRef<{ signature: string; key: string } | null>(null);
  async function load(afterNoteRefresh = false) {
    loaded.current = true;
    const sequence = ++generation.current;
    setLoading(true); setError(null); setReadFailed(false);
    try {
      const response = await getJson(`/api/research/${encodeURIComponent(subjectId)}/quick-review`) as { data: Snapshot };
      if (sequence !== generation.current) return;
      if (response.data?.subject_id !== subjectId || !response.data.review_token) throw new Error("快速复核返回了不兼容的研究标的。");
      setSnapshot(response.data); setThinkingDraft(null); setNow(Date.now()); setNotesChanged(false); setNotesUpdated(afterNoteRefresh);
    } catch (cause) { if (sequence === generation.current) { setReadFailed(true); setError(cause instanceof Error ? cause.message : "复核不可用"); } }
    finally { if (sequence === generation.current) setLoading(false); }
  }
  function persist(attempt: QuickPending | null) {
    if (!storage.current || !saveQuickReviewDraft(storage.current, subjectId, { action, rationale, due }, attempt)) setStorageWarning("浏览器存储不可用。您的草稿和恢复密钥仅在页面打开期间保留。");
  }
  function clearSaved() {
    if (storage.current && !clearQuickReviewDraft(storage.current, subjectId)) setStorageWarning("无法清除浏览器恢复存储。重新加载将检查已保存的回执，而不会重新提交。");
  }
  async function recover(attempt: QuickPending) {
    setRecovery("checking");
    try {
      const response = await getJson(`/api/research/${encodeURIComponent(subjectId)}/quick-review/submissions/${encodeURIComponent(attempt.request.idempotency_key)}`) as { data: ReviewReceipt };
      if (response.data.status === "RECORDED" && response.data.decision_id) { setResult(response.data); setPending(null); setRecovery(null); clearSaved(); }
      else if (response.data.status === "NOT_FOUND") setRecovery("not_found");
      else throw new Error("已保存的提交状态不可用。");
    } catch (cause) { setRecovery("error"); setError(cause instanceof Error ? cause.message : "恢复状态不可用"); }
  }
  useEffect(() => {
    try { storage.current = window.sessionStorage; } catch { setStorageWarning("浏览器存储不可用。恢复仅限于当前页面会话。"); }
    if (storage.current) {
      const saved = readQuickReviewDraft(storage.current, subjectId);
      if (saved.value) { setAction(saved.value.draft.action); setRationale(saved.value.draft.rationale); setDue(saved.value.draft.due); setRestored(true); setPending(saved.value.pending); if (saved.value.pending) void recover(saved.value.pending); }
      else if (saved.status === "invalid") setStorageWarning("已保存的草稿已过期或无效，未被恢复。");
      else if (saved.status === "unavailable") setStorageWarning("浏览器存储不可用。恢复仅限于当前页面会话。");
    }
    setStorageReady(true);
  }, [subjectId]);
  useEffect(() => {
    if (!storageReady || result) return;
    if (pending || action !== "maintain" || rationale !== DEFAULT_REASON || due) persist(pending);
    else clearSaved();
  }, [action, rationale, due, pending, storageReady, result]);
  useEffect(() => {
    if (enabled && storageReady && !pending && !result && !loaded.current) { loaded.current = true; void load(); }
  }, [enabled, storageReady, pending, result]);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => { window.clearInterval(timer); generation.current += 1; }; }, []);
  useEffect(() => {
    const changed = () => {
      if (enabled && !sending && !result && !pending && !thinkingDraft) { void load(true); }
      else { setNotesChanged(true); setNotesUpdated(false); }
    };
    window.addEventListener("tp-observation-data-changed", changed);
    return () => window.removeEventListener("tp-observation-data-changed", changed);
  }, [enabled, sending, result, pending, thinkingDraft, subjectId]);
  const expired = !snapshot || !Number.isFinite(Date.parse(snapshot.expires_at)) || now >= Date.parse(snapshot.expires_at);
  const dueIso = due && Number.isFinite(Date.parse(due)) ? new Date(due).toISOString() : null;
  const invalid = !rationale.trim() || (action === "maintain" ? !snapshot?.baseline || !snapshot.can_maintain || snapshot.review_materials?.references_complete === false : !dueIso || Date.parse(dueIso) <= now);
  async function sendAttempt(attempt: QuickPending) {
    setSending(true); setError(null); setPending(attempt); persist(attempt);
    try {
      const response = await postApi<{ data: ReviewReceipt }>(`/api/research/${encodeURIComponent(subjectId)}/quick-review`, attempt.request);
      if (!response.data?.decision_id || response.data.status !== "RECORDED") throw new Error("记录的结果无法验证。请检查或重新提交此保存的条目。");
      setResult(response.data); setPending(null); setRecovery(null); clearSaved();
    } catch (cause) { setRecovery("unknown"); setError(cause instanceof Error ? cause.message : "提交结果不可用。请检查或重试此已保存的提交。"); }
    finally { setSending(false); }
  }
  async function submit() {
    if (!snapshot || pending || readFailed || loading || sending || expired || invalid || result) return;
    const body = { review_token: snapshot.review_token, baseline_decision_id: snapshot.baseline?.decision_id ?? null, action, rationale: rationale.trim(), review_due_at: action === "defer" ? dueIso : null, confirmed: true as const };
    const signature = JSON.stringify(body);
    if (intent.current?.signature !== signature) intent.current = { signature, key: crypto.randomUUID() };
    await sendAttempt({ request: { ...body, idempotency_key: intent.current.key }, expires_at: snapshot.expires_at });
  }
  return <Card kicker="已复核判断" title={result ? "复核回执" : snapshot?.title ?? "快速复核"}>
    <p>复核你最新的观点和变化点。保持原有判断，进行调整，或安排后续跟进。</p>
    {!result && snapshot?.review_materials && <p>材料准备完成 {formatDate(snapshot.review_materials.prepared_at)} · {snapshot.review_materials.reference_count} 精确引用。该列表记录了准备的上下文，它不会标记单个笔记为已阅读或已采纳。</p>}
    {!result && snapshot?.review_materials?.references_complete === false && <p>重要引用内容不完整。请检查单个来源或保存后续跟进后再继续。</p>}
    <ErrorNote>{error}</ErrorNote>
    {storageWarning && <p role="status">{storageWarning}</p>}
    {restored && !result && <p>你的保存的快速复核草稿已恢复。未自动提交任何内容。</p>}
    {pending && !result && <div><p>{recovery === "checking" ? "正在检查已保存的提交…" : recovery === "not_found" ? "未找到您已保存提交的回执。您可以明确重试原始请求。" : "提交结果尚未确定。请先检查其回执或重试原始请求，再更改此复核。"}</p>
      <p>已保存操作： {pending.request.action === "maintain" ? "维持原有判断" : "Follow-up"} · {pending.request.rationale}</p>
      <Disclosure title="保存的复核详情"><p>先前决策 {pending.request.baseline_decision_id ?? "none"} · {pending.request.review_due_at ? `Follow-up ${formatDate(pending.request.review_due_at)}` : "无跟进日期"}</p></Disclosure>
      <Button disabled={sending || recovery === "checking"} onClick={() => { void recover(pending); }}>检查提交</Button>
      <Button disabled={sending || recovery === "checking" || recovery === "error" || now >= Date.parse(pending.expires_at)} onClick={() => { void sendAttempt(pending); }}>重试相同复核</Button>
      {now >= Date.parse(pending.expires_at) && <p>原始复核已过期。请先检查其回执，若无回执，则明确刷新并重新复核。</p>}
      {recovery === "not_found" && <Button disabled={sending} onClick={() => { setPending(null); setRecovery(null); intent.current = null; persist(null); void load(); }}>放弃尝试并刷新</Button>}
    </div>}
    {loading && <p>加载复核上下文…</p>}
    {!result && <Button disabled={loading || sending || Boolean(pending)} onClick={() => { void load(); }}>刷新复核上下文</Button>}
    {snapshot && !result && <>
      <Disclosure title="此前的复核判断" defaultOpen><p>{snapshot.baseline ? snapshot.baseline.title : "无先前已复核的判断，先记录跟进或调整研究。"}</p>{snapshot.baseline && <><p>{snapshot.baseline.rationale}</p><p>已复核 {formatDate(snapshot.baseline.recorded_at)}</p>{snapshot.baseline.theses.map((thesis) => <div key={thesis.revision_id}><p>{thesis.statement}</p>{thesis.assumptions?.length ? <pre>{readable(thesis.assumptions)}</pre> : null}{thesis.invalidations?.length ? <pre>{readable(thesis.invalidations)}</pre> : null}</div>)}<p>{snapshot.baseline.plan ? `已复核交易计划 · 版本 ${snapshot.baseline.plan.version}` : "本复核未关联任何交易计划。"}</p></>}</Disclosure>
      <Disclosure title="最新思考" defaultOpen><p>来自你最新同步的 Moomoo 笔记。需要时刷新笔记以获取最新思考。</p>
      {(snapshot.latest_thinking ?? []).length === 0 && <p>暂无匹配的同步思考。</p>}
      {(snapshot.latest_thinking ?? []).map((thinking) => <div key={thinking.note_revision_id}><h3>{thinking.title}</h3><p>思考日期： {thinking.thinking_date ? `${thinking.thinking_date}${thinking.thinking_date_basis === "INFERRED_YEAR" ? " （年份推断）" : thinking.thinking_date_basis === "UNKNOWN" ? " （日期不确定）" : ""}` : "未知"} · 同步 {formatDate(thinking.observed_at)}</p><p>来源 {formatDate(thinking.source_timestamp)} · {thinking.status === "EXTRACTED" ? "思维提取" : thinking.status === "PENDING" ? "解读中" : thinking.status === "SUMMARY_ONLY" ? "摘要可用" : "解读不可用"}</p><p>{thinking.user_summary || thinking.user_excerpt || "此笔记中目前尚无归因的思考内容。"}</p><Disclosure title="与先前思考的变更">{thinking.comparison_basis === "PREVIOUS_SYNCED_USER_SECTION" ? <><p>与上次同步的本人观点对比。</p><p>已添加</p><pre>{(thinking.added_lines ?? []).join("\n") || "无新增条目"}</pre><p>已移除</p><pre>{(thinking.removed_lines ?? []).join("\n") || "无删除行"}</pre>{thinking.comparison_truncated && <p>此比较已缩短，请查阅原始资料以获取完整信息。</p>}<small>前次修订 {thinking.previous_revision_id}</small></> : <p>{thinking.comparison_basis === "NO_PREVIOUS_REVISION" ? "暂无之前的同步修订版本。" : "上次同步的本人观点不可用或口径不同。"}</p>}</Disclosure>{thinking.user_summary && thinking.user_excerpt && <Disclosure title="原始摘录"><blockquote>{thinking.user_excerpt}</blockquote></Disclosure>}{thinking.other_viewpoints.length > 0 && <Disclosure title="引用他人">{thinking.other_viewpoints.map((other, index) => <p key={index}>{other.speaker}: {other.summary}</p>)}</Disclosure>}{thinking.warnings.length > 0 && <p>部分源信息需要关注，请查看下方的源详情。</p>}{(thinking.user_summary || thinking.user_excerpt) && <Button disabled={sending || Boolean(pending)} onClick={() => setThinkingDraft({ before: snapshot.draft_baseline?.statement ?? "无当前主要投资判断。", expectedThesisId: snapshot.draft_baseline?.thesis_id ?? null, expectedRevisionId: snapshot.draft_baseline?.revision_id ?? null, statement: thinking.user_summary || thinking.user_excerpt, rationale: `Moomoo 用户正在思考复核。标的 ${snapshot.instrument_id}，笔记 ${thinking.note_id}，版本 ${thinking.note_revision_id}; v${thinking.version}，来源 ${thinking.source_timestamp ?? "unknown"}，观察时间 ${thinking.observed_at}，状态 ${thinking.status}.`, sourceRevisionId: thinking.note_revision_id, sourceInstrumentId: snapshot.instrument_id })}>复核投资判断中的思考</Button>}</div>)}
      {thinkingDraft && <Card kicker="可编辑提案" title="复核投资判断变更"><p>当前主要陈述</p><blockquote>{thinkingDraft.before}</blockquote><label><FieldLabel required>拟议声明</FieldLabel><Textarea required maxLength={8000} value={thinkingDraft.statement} onChange={(event) => setThinkingDraft({ ...thinkingDraft, statement: event.target.value })} /></label><p>你的编辑声明将打开正式的投资判断编辑器进行复核，此处没有任何确认。</p><Button disabled={!thinkingDraft.statement.trim() || sending || Boolean(pending)} onClick={() => onAdjustThesis(thinkingDraft)}>使用修订草稿</Button><Button onClick={() => setThinkingDraft(null)}>放弃草稿提案</Button></Card>}
      <Button disabled={refreshingNotes || sending || Boolean(pending)} onClick={async () => { setRefreshingNotes(true); try { await startObservationRefresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : "笔记刷新失败"); } finally { setRefreshingNotes(false); } }}>刷新笔记</Button>
      {notesUpdated && <p>笔记已更新，草稿已保存。确认前请先查看刷新后的上下文。</p>}
      {notesChanged && <p>注意刷新已完成。使用“刷新复核上下文”来检查新的精确修订内容，你的当前复核仍保持固定。</p>}
      {enabled && <ObservationRefreshStatus />}
      </Disclosure>
      {(snapshot.warnings.length > 0 || Object.values(snapshot.coverage).some((value) => ["UNAVAILABLE", "PARTIAL", "FAILED", "INCOMPLETE"].includes(value))) && <p>部分证据缺失或不可用。在考虑该空白处的情况下复核变更，或安排后续跟进。</p>}
      {snapshot.pending_observation_reviews > 0 && <p>{snapshot.pending_observation_reviews} 笔记仍需单独复核。该决策将不采纳它们。 <LinkButton href="/decision-workbench#notes">复核笔记</LinkButton></p>}
      <Disclosure title="来源详情"><pre>{readable({ coverage: snapshot.coverage, warnings: snapshot.warnings, materials: snapshot.review_materials, baseline: snapshot.baseline, notes: (snapshot.latest_thinking ?? []).map(({ user_excerpt: _userExcerpt, user_summary: _userSummary, other_viewpoints: _otherViewpoints, ...source }) => source), positions: snapshot.positions })}</pre></Disclosure>
      <Disclosure title={`复核部分修改 · ${snapshot.changes.length}`} defaultOpen>{snapshot.changes.length === 0 ? <p>在披露的覆盖范围内未返回任何变更。</p> : snapshot.changes.map((change) => <Disclosure key={change.change_id} title={change.title}><p>{formatDate(change.occurred_at)} · {change.source_names?.join(", ")}</p><p>{change.relation_detail}</p><p>前值</p><pre>{readable(change.old_value)}</pre><p>新值</p><pre>{readable(change.new_value)}</pre></Disclosure>)}</Disclosure>
      <Disclosure title="稳健持仓">{snapshot.positions.length === 0 ? <p>未返回持仓，这并不表示券商覆盖完整。</p> : snapshot.positions.map((position) => <p key={`${position.snapshot_id}:${position.account_ref}`}>{position.account_ref}: {position.quantity} · {position.currency} · {formatDate(position.as_of)}</p>)}</Disclosure>
      <ActionGroup className="page-actions"><Button disabled={sending || Boolean(pending)} onClick={() => onAdjustThesis()}>调整投资判断</Button><Button disabled={sending || Boolean(pending)} onClick={onAdjustPlan}>调整计划</Button>{snapshot.instrument_id && <LinkButton href={`/charts?instrument_id=${encodeURIComponent(snapshot.instrument_id)}&subject_id=${encodeURIComponent(subjectId)}`}>查看图表</LinkButton>}<LinkButton href={`/research?subject_id=${encodeURIComponent(subjectId)}&section=valuation`}>查看估值</LinkButton><LinkButton href={`/research?subject_id=${encodeURIComponent(subjectId)}&section=calibration`}>检查校准</LinkButton></ActionGroup>
    </>}
    {result ? <div aria-live="polite">
      <p>已记录 {result.action === "maintain" ? "不行动" : "后续跟进"}{result.review_due_at ? ` · 到期 ${formatDate(result.review_due_at)}` : ""}</p>
      <p>您的决策已保存。个别观察的复核保持独立状态。</p>
      {result.completion?.remaining_observation_reviews_at_review != null && <p>{result.completion.materials?.coverage.OBSERVATION_REVIEWS === "PARTIAL" ? "至少 " : ""}{result.completion.remaining_observation_reviews_at_review} 此时笔记仍处于待处理状态。打开笔记以查看其当前状态。</p>}
      {result.completion?.materials_status === "AVAILABLE" && result.completion.remaining_observation_reviews_at_review == null && <p>在上下文准备时，待笔记数量不可用。请打开笔记以检查当前来源覆盖情况。</p>}
      {result.completion?.materials_status !== "AVAILABLE" && <p>决策已记录，其关键参考回执不可用。核对回执不会提交新的决策。</p>}
      {result.completion?.materials && <>
        <p>已准备 {formatDate(result.completion.materials.prepared_at)} · {result.completion.materials.reference_count} 材料引用 · {result.completion.materials.references_complete ? "参考清单已完整" : "参考清单部分列出"}</p>
        {Object.values(result.completion.materials.coverage).some((value) => ["PARTIAL", "UNAVAILABLE", "FAILED", "INCOMPLETE"].includes(value)) && <p>该决策仍保留已披露的证据缺口，并不证明来源覆盖完整。</p>}
      </>}
      {result.action === "defer" && <LinkButton href={`/research?subject_id=${encodeURIComponent(subjectId)}&section=thesis#research-section-questions`} onClick={(event) => navigateQuestionResearch(event, `/research?subject_id=${encodeURIComponent(subjectId)}&section=thesis#research-section-questions`)}>继续进行研究问题</LinkButton>}
      <Disclosure title="决策回执"><p>{result.decision_id}</p>{result.completion?.materials && <pre>{readable(result.completion.materials)}</pre>}</Disclosure>
      <ActionGroup className="page-actions"><LinkButton href={`/decision-workbench?subject_id=${encodeURIComponent(subjectId)}#notes`}>打开剩余笔记</LinkButton><LinkButton href="/">返回今日复核</LinkButton><Button onClick={() => { setResult(null); intent.current = null; setAction("maintain"); setRationale(DEFAULT_REASON); setDue(""); void load(); }}>查看下个阶段</Button></ActionGroup>
    </div> : <>
      {snapshot && !snapshot.can_maintain && <p>{!snapshot.baseline ? "目前无先前已复核的投资判断可供维持。请调整研究内容或安排后续跟进。" : "此复核中的变更超出可确认范围。请检查变更并调整研究或安排后续跟进。"}</p>}
      {snapshot && expired && <p>复核上下文已过期。请刷新以查看当前证据后再进行复核。</p>}
      <label><FieldLabel required>复核操作</FieldLabel><Select required disabled={sending || Boolean(pending)} value={action} onChange={(event) => { const next = event.target.value as "maintain" | "defer"; setAction(next); if (next === "defer" && rationale === DEFAULT_REASON) setRationale(""); }}><option value="maintain">维持原有判断</option><option value="defer">因证据缺失而延期</option></Select></label>
      <label><FieldLabel required>{action === "defer" ? "证据缺口/跟进原因" : "复核理由"}</FieldLabel><Textarea required maxLength={8000} disabled={sending || Boolean(pending)} value={rationale} onChange={(event) => setRationale(event.target.value)} /></label>
      {action === "defer" && <label><FieldLabel required>跟进日期（本地时间）</FieldLabel><Input required type="datetime-local" disabled={sending || Boolean(pending)} value={due} onChange={(event) => setDue(event.target.value)} /></label>}
      <p>{action === "maintain" ? "确认维持原有判断并记录不行动。" : "保存证据缺口以及下次复核的日期。"}</p>
      <FormActions><Button variant="primary" disabled={Boolean(pending) || readFailed || loading || sending || expired || invalid || (!snapshot)} onClick={() => { void submit(); }}>{sending ? "保存中…" : action === "maintain" ? "确认不行动" : "保存跟进"}</Button></FormActions>
    </>}
  </Card>;
}
