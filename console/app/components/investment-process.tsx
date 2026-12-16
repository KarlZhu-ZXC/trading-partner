"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { authenticatedFetch, listOf, postApi, useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { matchesExecutionDecision } from "../lib/execution-review";
import { withinCutoff, type ReplayWindow } from "../lib/decision-archive";
import { historicalTime, historicalTradePlan } from "../lib/historical-trade-plan";
import { matchesExpectedDecision, matchesProcess, processActivityRows, processAnchorKey, type ExpectedDecision, type ProcessActivity, type ProcessAnchor, type ProcessDecision, type ProcessDetail } from "../lib/investment-process";
import { useAccountLabel } from "./account-aliases";
import { HistoricalTradePlan } from "./historical-trade-plan";
import { ReplayThesisDefinitions } from "./replay-thesis-definitions";
import { DecisionChartArchive } from "./decision-chart-archive";
import { ProcessMaterials } from "./process-materials";
import { conclusionScopeQuery, matchesConclusionScope, SavedNoteEntry } from "./note-conversation";
import { DecisionFollowup } from "./decision-followup";
import { DecisionPlaybook } from "./decision-playbook";
import { PlanExecutionComparison } from "./plan-execution-comparison";
import { ReadLinkedPlan } from "./read-linked-plan";
import { FillCycleReview } from "./fill-cycle-review";
import { OriginalNotePassage, useOriginalNote } from "./original-note-reader";
import { CitedReviewActions, OriginalPeriodReview } from "./original-period-review";
import { ReplaySource, replaySourceIdentity } from "../research/replay-source";
import { ActionGroup, Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Paginator, QuickLink, Select, formatDate, formatDecimal } from "./ui";
import styles from "../styles/investment-process.module.css";

type Row = Record<string, unknown>;
type DecisionAnchor = Extract<ProcessAnchor, { kind: "decision" }>;
const previewQuoteGaps: Record<string, string> = {
  EXACT_ORDER_RECEIPT_UNAVAILABLE: "无法获取指定的本地订单回执。",
  ORDER_SCOPE_MISMATCH: "订单和成交详情不一致。",
  PREVIEW_QUOTE_BASIS_UNAVAILABLE: "原始订单侧报价及其时间戳依据无法验证。",
  PREVIEW_QUOTE_TIME_UNVERIFIED: "在成交前60秒内必须提供已验证的预览报价。",
  FILL_OR_QUOTE_PRICE_UNAVAILABLE: "成交价或预览价不可用。",
  PREVIEW_QUOTE_READ_UNAVAILABLE: "已保存的预览报价无法读取。",
};
const previewReferenceTypes: Record<string, string> = { bid: "买一价", ask: "卖一价", last: "最近成交" };
const previewReferenceTimes: Record<string, string> = {
  provider_quote_time: "券商报价时间", provider_trade_time: "券商交易时间",
  local_retrieval_time: "本地检索时间",
};

function DecisionLinks({ decision, onNavigate }: { decision: ProcessDecision; onNavigate: (anchor: DecisionAnchor) => void }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<{ offset: number; asOf: string } | null>(null);
  const { subject_id, decision_id } = decision;
  const anchor: DecisionAnchor = { kind: "decision", subject_id, decision_id };
  const route = `/api/investment-process/decisions/${encodeURIComponent(subject_id)}/${encodeURIComponent(decision_id)}/links`
    + (page ? "?" + new URLSearchParams({ offset: String(page.offset), as_of: page.asOf }) : "");
  const read = useApi<{ data: { anchor: DecisionAnchor; predecessor: ProcessDecision | null; follow_ups: ProcessDecision[];
    coverage: string; as_of?: string; offset?: number; has_more?: boolean } }>(route, { enabled: open });
  const data = read.data?.data;
  const cutoff = historicalTime(data?.as_of);
  const ready = data && read.dataRoute === route && processAnchorKey(data.anchor) === processAnchorKey(anchor)
    && Array.isArray(data.follow_ups) && (data.offset ?? 0) === (page?.offset ?? 0)
    && (!page || cutoff !== null && cutoff === historicalTime(page.asOf));
  const links = ready ? [
    ...(data.predecessor ? [{ label: "先前决策", row: data.predecessor }] : []),
    ...data.follow_ups.map(row => ({ label: "跟进决策", row })),
  ].filter(({ row }) => row?.subject_id === subject_id && row.decision_id !== decision_id
    && processAnchorKey({ ...anchor, decision_id: row.decision_id })) : [];
  return <Disclosure title="关联决策" variant="compact" onToggle={setOpen}>
    {open && (read.loading ? <p role="status">阅读已保存的决策链接…</p>
      : read.error || !ready ? <><ErrorNote>决策链接不可用。</ErrorNote><Button onClick={read.refresh}>重试决策链接</Button></>
      : <>
        {data.coverage === "PARTIAL" && <p>仅部分已保存的链接在此阅读中可验证。</p>}
        {links.length === 0 && <Empty>此阅读中没有更早或后续的决策记录。</Empty>}
        {links.map(({ label, row }) => <article key={row.decision_id} className={styles.activity}>
          <p>{label} · {formatDate(row.decided_at)} · {displayCode(row.decision_type)}</p>
          <Button wrap onClick={() => onNavigate({ ...anchor, decision_id: row.decision_id })}>查看 {row.title}</Button>
        </article>)}
        {typeof data.as_of === "string" && cutoff !== null && (page?.offset || data.has_more) ? <Paginator
          offset={page?.offset ?? 0} step={20} hasMore={data.has_more === true}
          onOffsetChange={offset => setPage({ offset, asOf: data.as_of! })} /> : null}
      </>)}
  </Disclosure>;
}

function SavedConclusions({ revision, cutoff }: { revision: string; cutoff: ProcessDecision | null }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const read = useApi<{ data: Row }>(
    `/api/note-desk/${encodeURIComponent(revision)}?${conclusionScopeQuery(cutoff)}&include_portfolio=false`,
    { enabled: open },
  );
  const note = read.data?.data;
  const ready = note?.note_revision_id === revision && matchesConclusionScope(note, cutoff) && Array.isArray(note.discussion_history)
    && ["COMPLETE", "PARTIAL"].includes(String(note.discussion_coverage));
  const conclusions = listOf<Row>(note, "discussion_history").filter(row =>
    row.entry_kind === "PERSONAL_CONCLUSION" && row.note_revision_id === revision && typeof row.journal_id === "string"
    && (!cutoff || withinCutoff(row.created_at, cutoff.decided_at))
  );
  return <Disclosure title="已保存的结论与持仓假设" variant="compact" onToggle={expanded => {
    setOpen(expanded);
    if (!expanded) setSelected(null);
  }}>
    {open && (read.loading ? <p role="status">正在读取已保存的结论标题…</p>
      : read.error || !ready ? <><ErrorNote>结论历史不可用。</ErrorNote><Button onClick={read.refresh}>重试结论历史</Button></>
      : <>
        <p>此笔记版本的个人记录。附加的位置情景记录了你保存的假设。</p>
        {cutoff && <p>由谁保存记录 {formatDate(cutoff.decided_at)}.</p>}
        {note.discussion_coverage === "PARTIAL" && <p>此处仅能查看笔记保存历史的部分内容。</p>}
        {!conclusions.length && <Empty>此修订版在历史记录中无结论。</Empty>}
        {conclusions.map(row => <article key={String(row.journal_id)}>
          <strong>{text(row.title)}</strong> · {formatDate(row.created_at)}
          <Button wrap aria-expanded={selected === row.journal_id} onClick={() => setSelected(selected === row.journal_id ? null : String(row.journal_id))}>
            {selected === row.journal_id ? "关闭已保存的结论" : "阅读已保存的结论"}
          </Button>
          {selected === row.journal_id && <SavedNoteEntry revision={revision} journal={row} label="Conclusion" conclusionScope={cutoff} />}
        </article>)}
      </>)}
  </Disclosure>;
}

function OriginalNote({ revision, coverage, cutoff }: { revision: string; coverage: unknown; cutoff: ProcessDecision | null }) {
  const reader = useOriginalNote(revision, cutoff ? note => matchesConclusionScope(note, cutoff) : undefined, cutoff?.decision_id);
  return <section aria-label={coverage === "FULL" ? "原始私人笔记" : "缓存原始笔记"}>
    <OriginalNotePassage reader={reader} coverage={coverage} />
    <Button wrap onClick={reader.reload}>重新加载原始笔记</Button>
  </section>;
}

function OriginalDecision({ decision, activities, complete, window, reviews, readAt }: { decision: ProcessDecision; activities: ProcessActivity[]; complete: boolean; window: ReplayWindow; reviews: Row[]; readAt: string }) {
  const read = useApi<{ data: Row }>(`/api/research/${encodeURIComponent(decision.subject_id)}/decisions/${encodeURIComponent(decision.decision_id)}/replay`);
  const replay = read.data?.data;
  const decidedAt = historicalTime(decision.decided_at), recordedAt = historicalTime(decision.recorded_at);
  const visibleRecord = window === "followup" || withinCutoff(decision.recorded_at, decision.decided_at);
  const ready = !read.loading && !read.error && replay && matchesExecutionDecision(replay, decision.subject_id, decision.decision_id)
    && decidedAt !== null && recordedAt !== null && historicalTime(replay.cutoff) === decidedAt && historicalTime(replay.recorded_at) === recordedAt;
  const planConflict = replay?.trade_plan_id !== undefined
    && (replay.trade_plan_id !== decision.trade_plan_id || replay.trade_plan_version !== decision.trade_plan_version);
  const original = ready && !planConflict ? historicalTradePlan(replay, { subjectId: decision.subject_id, decisionId: decision.decision_id }) : null;
  const planDetail = planConflict ? <ErrorNote>获取到的交易计划参考号与本决策保存版本不一致。</ErrorNote>
    : <HistoricalTradePlan replay={replay} subjectId={decision.subject_id} decisionId={decision.decision_id} />;
  return <section aria-label="原始决策与计划" data-reading-section="decision" className={styles.section}>
    <h3>原始决策与计划</h3>
    <DescriptionList columns={2} items={[
      { label: "决策时间", value: decision.decided_at },
      { label: "记录时间", value: decision.recorded_at },
      { label: "研究标的", value: decision.subject_id },
      { label: "已保存操作", value: visibleRecord ? displayCode(decision.decision_type) : "稍后记录" },
      ...(visibleRecord ? [{
        label: "原始复核截止日期",
        value: historicalTime(decision.review_due_at) !== null ? formatDate(decision.review_due_at) : "未记录",
      }] : []),
    ]} />
    {read.loading && <p role="status">正在阅读原始判断和确切的计划版本…</p>}
    {!read.loading && !ready && <><ErrorNote>原始决策无法验证，已保存的活动仍可查看。</ErrorNote><Button onClick={read.refresh}>重新读取原决策</Button></>}
    {ready && <>
      {visibleRecord ? <p className={styles.prose}>{text(replay.rationale)}</p>
        : <p>该决策提交时间晚于此截止时间。其后续引用指向下文的早期记录。</p>}
      {visibleRecord && <>
        {decision.decision_type.toLowerCase() === "no_action" && <p role="note">
          本次明确选择不行动 · {decision.review_due_at ? "复查时间 " + formatDate(decision.review_due_at) : "未指定复查时间"}。对照原理由与后续证据，缺少记录时保持未判定。
        </p>}
        <DecisionPlaybook decision={decision} />
        <CitedReviewActions rationale={replay.rationale} cutoff={decision.recorded_at} />
      </>}
      <Disclosure title="原始投资判断及来源" variant="compact">
        {listOf<Row>(replay, "revisions").map(row => <article key={text(row.revision_id)}><p className={styles.prose}>{text(row.statement)}</p><small>{text(row.revision_id)} · 已确认 {formatDate(row.confirmed_at)} · 确认人 {displayCode(row.confirmed_by)}</small>
          <ReplayThesisDefinitions revision={row} cutoff={replay.cutoff} /></article>)}
        {listOf<Row>(replay, "sources").map(row => <ReplaySource key={replaySourceIdentity(row.source)}
          row={row} subjectId={decision.subject_id} cutoff={replay.cutoff} />)}
        {listOf<Row>(replay, "impacts").map(row => <p key={text(row.impact_id)}>{displayCode(text(row.stance))} · {text(row.rationale)} · {text(row.assumption_id)} · {displayCode(row.confirmed_by)} · {formatDate(row.confirmed_at)}</p>)}
        <DescriptionList items={Object.entries(asObject(replay.coverage)).map(([label, value]) => ({ label: displayCode(label), value: displayCode(value) }))} />
        <p>历史数据源仍不可用。后续信息无法还原当时已知的内容。</p>
      </Disclosure>
      {!planConflict && asObject(replay.coverage).trade_plan === "COMPLETE" ? <Disclosure title="历史交易计划" meta={`v${decision.trade_plan_version}`} variant="compact">{planDetail}</Disclosure> : planDetail}
      {window === "followup" && <DecisionFollowup decision={decision} revisions={listOf<Row>(replay, "revisions")} />}
    </>}
    {window === "followup" && <PlanExecutionComparison decision={decision} activities={activities} complete={complete}
      original={original ?? { status: "UNAVAILABLE", reason: "INVALID" }} />}
    {ready && <ProcessMaterials key={window} decision={decision} replay={replay} reviews={reviews} window={window} readAt={readAt} />}
    <DecisionChartArchive key={`${window}:${readAt}`} decision={decision} fills={activities} window={window} readAt={readAt} plan={original?.status === "COMPLETE" ? original.plan : null} />
  </section>;
}

type ExecutionTime = {
  anchor: ProcessActivity["identity"]; source: string; executed_at: string; observed_at: string;
  fractional_digits: number; matched_by: string; execution_effect: false;
  market_quote_unavailable?: boolean;
  market_quote_range?: { source: "alpaca_sip"; side: "bid" | "ask"; window_start: string;
    window_end: string; opening_quote_at: string; updates: number; low: string; high: string;
    adverse_price_difference_low?: string; adverse_price_difference_high?: string;
    adverse_basis_points_low?: string; adverse_basis_points_high?: string } | null;
};

const schwabAuthorizationUnavailable = "Schwab authorization could not be verified. Check Schwab sign-in in Operations.";

const nanosPerSecond = BigInt(1_000_000_000);

function BrokerExecutionTime({ anchor, fill, marketConfigured }: {
  anchor: ProcessActivity["identity"]; fill: Row; marketConfigured: boolean;
}) {
  const [data, setData] = useState<ExecutionTime | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read(includeMarket = false) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(null);
    setData(previous => previous && { ...previous, market_quote_range: null, market_quote_unavailable: false });
    try {
      const { data: value } = await postApi<{ data: ExecutionTime }>("/api/investment-process/broker-execution-time/read", {
        anchor, confirmation: includeMarket ? "read_broker_execution_and_sip" : "read_broker_execution",
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const executed = historicalTime(value.executed_at), observed = historicalTime(value.observed_at);
      const saved = historicalTime(fill.occurred_at);
      if (processAnchorKey(value.anchor) !== processAnchorKey(anchor)
        || value.source !== "schwab_order_detail" || value.execution_effect !== false
        || executed === null || observed === null || saved === null || executed > observed
        || !Number.isInteger(value.fractional_digits) || value.fractional_digits < 0 || value.fractional_digits > 6
        || (value.matched_by === "EXACT_TIMESTAMP" ? executed !== saved
          : value.matched_by !== "SAME_SECOND" || saved % nanosPerSecond !== BigInt(0)
            || executed <= saved || executed >= saved + nanosPerSecond)) throw new Error();
      const quote = value.market_quote_range;
      if (quote) {
        const unit = BigInt(10) ** BigInt(9 - value.fractional_digits);
        const open = historicalTime(quote.opening_quote_at);
        if (!includeMarket || quote.source !== "alpaca_sip"
          || quote.side !== (fill.side === "buy" ? "ask" : "bid")
          || historicalTime(quote.window_start) !== executed - unit
          || historicalTime(quote.window_end) !== executed + unit
          || open === null || open >= executed - unit || open < executed - unit - BigInt(2) * nanosPerSecond) {
          setData({ ...value, market_quote_range: null, market_quote_unavailable: true });
          return;
        }
      }
      setData(value);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof Error && cause.message === schwabAuthorizationUnavailable) {
        setError("无法验证 Schwab 授权。请在系统页检查 Schwab 登录状态。");
      } else {
        setError(includeMarket ? "无法验证 SIP 对比结果。"
          : "无法验证此成交的唯一 Schwab 执行时间。");
      }
    }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const quote = data?.market_quote_range;
  return <div>
    <ActionGroup>
      <Button busy={busy} onClick={() => { void read(); }}>读取 Schwab 执行时间</Button>
      {marketConfigured && <Button disabled={busy} onClick={() => { void read(true); }}>与 SIP 报价对比</Button>}
    </ActionGroup>
    {error && <ErrorNote>{error}{data && " 显示最后已验证的券商时间。"}</ErrorNote>}
    {data && <DescriptionList columns={2} items={[
      { label: "嘉信理财逐笔成交时间", value: data.executed_at, detail: data.fractional_digits ? `${data.fractional_digits} 位小数` : "时间精确到秒" },
      { label: "匹配至已保存成交", value: data.matched_by === "EXACT_TIMESTAMP" ? "相同时间戳" : "同一秒", detail: `读取订单详情 ${formatDate(data.observed_at)}` },
    ]} />}
    {data?.market_quote_unavailable && <ErrorNote>SIP 报价窗口无法验证。</ErrorNote>}
    {quote?.source === "alpaca_sip" && <DescriptionList columns={2} items={[
      { label: `Alpaca SIP ${quote.side === "ask" ? "卖一价" : "买一价"} 范围`,
        value: `${quote.low}–${quote.high} USD` },
      ...(quote.adverse_price_difference_low != null && quote.adverse_price_difference_high != null
        && quote.adverse_basis_points_low != null && quote.adverse_basis_points_high != null ? [{
          label: "成交价与公开报价范围",
          value: `${quote.adverse_price_difference_low} 至 ${quote.adverse_price_difference_high} 美元/股`,
          detail: `${formatDecimal(quote.adverse_basis_points_low, 2)} 至 ${formatDecimal(quote.adverse_basis_points_high, 2)} 基点 · 正值表示不利 · 未计费用`,
        }] : []),
      { label: "对比视图", value: `${quote.window_start} → ${quote.window_end}` },
      { label: "开盘报价", value: quote.opening_quote_at, detail: `${quote.updates} 视图中的更新` },
    ]} />}
  </div>;
}

function ProcessContent({ detail, onNavigate }: { detail: ProcessDetail; onNavigate: (anchor: DecisionAnchor) => void }) {
  const accountLabel = useAccountLabel();
  const [chosen, setChosen] = useState(() =>
    detail.decisions.length === 1 ? detail.decisions[0].decision_id : "",
  );
  const [window, setWindow] = useState<ReplayWindow>("followup");
  const [sourceRevision, setSourceRevision] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<{ detail: ProcessDetail; decisionId: string; offset: number } | null>(null);
  const decision = detail.decisions.find(row => row.decision_id === chosen) ?? null;
  const decisionId = decision?.decision_id ?? "";
  const selectionUnavailable = Boolean(chosen && !decision);
  const needsChoice = !decision && (detail.decisions.length > 0 || selectionUnavailable);
  const activities = needsChoice ? [] : processActivityRows(detail, decisionId);
  const anchorKey = processAnchorKey(detail.anchor);
  const anchorIndex = detail.anchor.kind === "activity"
    ? activities.findIndex(row => processAnchorKey(row.identity) === anchorKey) : 0;
  const offset = selectedPage?.detail === detail && selectedPage.decisionId === decisionId
    ? selectedPage.offset : Math.floor(Math.max(0, anchorIndex) / 6) * 6;
  const cutoffOnly = Boolean(decision && window === "cutoff");
  const sourceNote = detail.note;
  const note = !cutoffOnly || (sourceNote && withinCutoff(sourceNote.observed_at, decision?.decided_at)
    && (sourceNote.source_timestamp == null || withinCutoff(sourceNote.source_timestamp, decision?.decided_at))) ? sourceNote : null;
  const observed = historicalTime(sourceNote?.observed_at), decided = historicalTime(decision?.decided_at);
  const sourceTime = historicalTime(sourceNote?.source_timestamp);
  const timingReason = !sourceNote || decided === null ? null
    : observed === null ? "系统观察时间无法验证。"
    : observed > decided ? "系统在决策时间之后首次观察到此笔记版本。"
    : sourceNote.source_timestamp == null ? "未记录来源时间。资格判定使用系统观察时间。"
    : sourceTime === null ? "原始源时间无法验证。"
    : sourceTime > decided ? "原始数据时间晚于决策时间。"
    : null;
  const sourceOpen = Boolean(note && sourceRevision === note.note_revision_id);
  const reviews = detail.reviews.filter(row => Boolean(decisionId) && listOf<string>(row, "decision_ids").includes(decisionId));
  const incomplete = Object.values(detail.coverage).some(value => ["PARTIAL", "UNAVAILABLE"].includes(value));
  return <>
    <p className={styles.meta}>{cutoffOnly ? `按以下方式查看记录： ${formatDate(decision?.decided_at)}` : <>阅读 {formatDate(detail.generated_at)} · {incomplete ? "部分来源不完整或不可用" : "已加载保存的关系"}</>}</p>
    {decision && <FormField label="回放周期"><Select value={window} onChange={event => { setSourceRevision(null); setWindow(event.target.value as ReplayWindow); }}>
      <option value="followup">完整流程及后续跟进</option><option value="cutoff">在决策时刻</option>
    </Select></FormField>}
    <section aria-label="原始依据" data-reading-section="basis" className={styles.section}>
      <h3>原始依据</h3>
      {note ? <>
        <strong>{text(note.title)}</strong>
        <p>版本 {text(note.version)} · 系统记录于 {formatDate(note.observed_at)} · 来源 {formatDate(note.source_timestamp)} · <Badge value={text(note.coverage)} /></p>
        {decision && <small>决策 {decision.decided_at} · 观察中 {text(note.observed_at)} · 来源 {text(note.source_timestamp, "不可用")}</small>}
        <small>{text(note.note_revision_id)}</small>
        <ActionGroup className={styles.actions}>
          <Button wrap aria-expanded={sourceOpen} onClick={() => setSourceRevision(sourceOpen ? null : text(note.note_revision_id))}>
            {sourceOpen ? "关闭原始笔记" : note.coverage === "FULL" ? "读取原始私人笔记" : "读取缓存的原始文本"}
          </Button>
          <QuickLink href={`/decision-workbench?note_revision_id=${encodeURIComponent(text(note.note_revision_id))}#notes`}>在日志中打开笔记复核</QuickLink>
        </ActionGroup>
        {sourceOpen && <OriginalNote key={text(note.note_revision_id)} revision={text(note.note_revision_id)} coverage={note.coverage}
          cutoff={cutoffOnly ? decision : null} />}
        {note.coverage === "FULL" && <SavedConclusions
          key={`conclusions-${text(note.note_revision_id)}-${cutoffOnly ? decision?.decision_id : "followup"}`}
          revision={text(note.note_revision_id)} cutoff={cutoffOnly ? decision ?? null : null} />}
      </> : <Empty>{cutoffOnly ? "无法验证此截止日期的关联笔记版本。" : detail.coverage.note === "UNAVAILABLE" ? "精确关联的笔记不可用。其他已保存记录仍可见。" : "此活动未记录确切的源笔记链接。"}</Empty>}
      {timingReason && <p>{timingReason}</p>}
    </section>
    {(detail.decisions.length > 1 || (needsChoice && detail.decisions.length > 0)) && <FormField label="已保存决策" required><Select required value={decisionId} onChange={event => { setChosen(event.target.value); setWindow("followup"); setSourceRevision(null); }}>
      <option value="">选择一个已记录的决策</option>
      {detail.decisions.map(row => <option key={row.decision_id} value={row.decision_id}>{cutoffOnly ? row.decision_id : row.title} · {formatDate(row.decided_at)} · {row.subject_id}</option>)}
    </Select></FormField>}
    {decision && <><h3>{cutoffOnly && !withinCutoff(decision.recorded_at, decision.decided_at) ? "决策记录延迟" : decision.title}</h3><OriginalDecision key={`${decision.subject_id}:${decision.decision_id}`} decision={decision} window={window} activities={activities} reviews={reviews} readAt={detail.generated_at}
      complete={["decisions", "activities", "annotations"].every(key => detail.coverage[key] === "COMPLETE")} /></>}
    {decision && !cutoffOnly && <DecisionLinks key={decisionId} decision={decision} onNavigate={onNavigate} />}
    {detail.decisions.length === 0 && <Empty>{["PARTIAL", "UNAVAILABLE"].includes(detail.coverage.decisions) ? "无法验证决策关系。重新加载以检查已保存的关系。" : detail.anchor.kind === "note" ? "该笔记版本未关联任何决策。您可在此完成复核。" : "该活动无记录的决策关联。"}</Empty>}
    {selectionUnavailable && <p role="status">所选的决策在此阅读中已不可用。</p>}
    {needsChoice && detail.decisions.length > 0 && <p>请选择一个决策以查看其执行情况及周期复核。</p>}
    {!needsChoice && !cutoffOnly && <>
    <section aria-label="相关执行" data-reading-section="execution" className={styles.section}>
      <h3>执行</h3>
      {activities.length === 0 && <Empty>此阅读中没有可用的精确关联活动。</Empty>}
      {activities.slice(offset, offset + 6).map(row => {
        const tx = row.transaction, annotation = row.annotation;
        const quote = row.execution_quote;
        const order = row.order_receipt;
        const filled = historicalTime(tx?.occurred_at), recorded = historicalTime(decision?.recorded_at);
        const hasOrder = order && tx?.kind === "trade" && row.identity.provider === "schwab"
          && order.provider_order_id === row.provider_order_id;
        const executionTime = row.identity.provider === "schwab" && row.provider_order_id && tx?.currency === "USD"
          && /^(?:equity|etf):US:/.test(String(tx.instrument_id))
          ? <BrokerExecutionTime anchor={row.identity} fill={tx} marketConfigured={row.market_quote_configured === true} />
          : null;
        return <article className={styles.activity} key={processAnchorKey(row.identity)}>
          {detail.anchor.kind === "activity" && processAnchorKey(row.identity) === anchorKey && <strong>已选成交</strong>}
          <DescriptionList columns={2} items={[
            { label: "账户 / 服务商", value: `${accountLabel(row.identity)} · ${displayCode(row.identity.provider)}` },
            { label: "交易流水编号", value: row.identity.provider_transaction_id },
            ...(tx?.kind === "trade" ? [{ label: "来源订单", value: row.provider_order_id ?? "不可用" }] : []),
            { label: "标的", value: tx ? text(tx.instrument_id) : "不可用" },
            { label: "执行", value: tx ? `${displayCode(tx.side ?? tx.kind)} ${text(tx.quantity)} @ ${text(tx.price)} ${text(tx.currency)}` : "已无法获取保存的活动" },
            { label: "发生时间", value: filled === null ? "不可用" : text(tx?.occurred_at) },
            { label: "费用", value: tx?.fees == null ? "不可用" : `${text(tx.fees)} ${text(tx.currency)}` },
            { label: "来源", value: tx ? text(tx.source_type) : "不可用" },
            { label: "关系", value: annotation ? `${displayCode(annotation.status)} · v${text(annotation.version)}` : detail.coverage.annotations === "COMPLETE" ? "未记录" : "未核实" },
          ]} />
          {hasOrder && <Disclosure variant="compact" title="保存订单时间线">
            <DescriptionList items={[
              { label: "预览创建", value: order.preview_created_at },
              { label: "券商账本交易时间", value: text(tx?.occurred_at) },
              { label: "本地提交确认", value: order.acknowledged_at },
              { label: "保存预览参考", value: order.reference_price ? `${order.reference_price} USD · ${order.reference_at}` : "不可用" },
              { label: "参考价格基准", value: previewReferenceTypes[order.reference_price_basis ?? ""] ?? "未核实" },
              { label: "参考时间戳基准", value: previewReferenceTimes[order.reference_time_basis ?? ""] ?? "未核实" },
            ]} />
            {executionTime}
          </Disclosure>}
          {quote && <p>相对预览报价的滑点 · {quote.adverse_price_difference} {text(tx?.currency)}/单位 · {formatDecimal(quote.adverse_basis_points, 2)} 基点（正值不利） · Schwab {displayCode(quote.quote_side)} {quote.quote_price} 在 {formatDate(quote.quote_at)}</p>}
          {row.execution_quote_gap && <p>相对预览报价的滑点 · {previewQuoteGaps[row.execution_quote_gap] ?? "不可用"}</p>}
          {!hasOrder && executionTime}
          {annotation && <>
            <p>关联决策： {text(annotation.decision_id, "未记录")} · 关系已记录 {formatDate(annotation.created_at)}</p>
            {decision && annotation.decision_id === decision.decision_id && filled !== null && (
              recorded === null || !withinCutoff(decision.decided_at, tx?.occurred_at) || recorded > filled
            ) && <p>无法确认成交前已有这条决策，请核对决策时间和记录时间。</p>}
            {annotation.trade_plan_id != null && <>
              <p>关联计划 {text(annotation.trade_plan_id)} · v{text(annotation.trade_plan_version)}</p>
              {tx && <ReadLinkedPlan filled={filled} anchor={row.identity} instrument={tx.instrument_id}
                source={{ plan_id: annotation.trade_plan_id, plan_version: annotation.trade_plan_version,
                  annotation_version: annotation.version, subject_id: annotation.subject_id, recorded_at: annotation.created_at }} />}
            </>}
            {annotation.note != null && <p className={styles.prose}>{text(annotation.note)}</p>}
          </>}
          {tx && !cutoffOnly && <FillCycleReview fill={tx} />}
        </article>;
      })}
      {activities.length > 6 && <Paginator offset={offset} step={6} hasMore={offset + 6 < activities.length} onOffsetChange={offset => setSelectedPage({ detail, decisionId, offset })} summary={<span>{offset + 1}–{Math.min(offset + 6, activities.length)} 共 {activities.length} 关联活动</span>} />}
    </section>
    <section aria-label="相关时间段复核" data-reading-section="reviews" className={styles.section}>
      <h3>周期复核及跟进</h3>
      {reviews.length > 0 && <p>每个时期的原始快照均包含此决策。其复核及行动项涵盖整个时期。</p>}
      {reviews.length === 0 && <Empty>该记录决策引用无对应的周期复核，在此受限读取中不可用。</Empty>}
      {reviews.map(row => <article key={text(row.run_id)} className={styles.activity}>
        <p>{formatDate(row.period_start)} → {formatDate(row.period_end)} · <Badge value={text(row.status)} /></p>
        <small>生成时间 {formatDate(row.generated_at)} · {text(row.run_id)}</small>
        <p>人工复核： {displayCode(text(row.review_status, "无可用复核"))} · {formatDate(row.reviewed_at)}</p>
        {row.review_note != null && <p className={styles.prose}>{text(row.review_note)}</p>}
        <ul>{listOf<string>(row, "action_items").map((item, index) => <li key={index}>{item}</li>)}</ul>
        {typeof row.run_id === "string" && typeof row.review_id === "string" && typeof row.review_version === "number"
          && <OriginalPeriodReview runId={row.run_id} reviewId={row.review_id} version={row.review_version} cutoff={detail.generated_at} />}
      </article>)}
      <ActionGroup className={styles.actions}><QuickLink href="/decision-workbench#reviews">打开复核操作</QuickLink>
        <QuickLink href="/portfolio#performance">查看组合表现</QuickLink></ActionGroup>
    </section>
    </>}
    {!cutoffOnly && <Disclosure title="数据覆盖范围" defaultOpen={incomplete}>
      <DescriptionList items={Object.entries(detail.coverage).map(([label, value]) => ({ label: displayCode(label), value: <Badge value={value} /> }))} />
      <p>本次最多读取 20 条决策、100 条关联活动和 50 条周期复盘记录。每笔成交按原币种展示。</p>
      {detail.warnings.map(code => <p key={code}>{displayCode(code)}</p>)}
    </Disclosure>}
  </>;
}

export default function InvestmentProcessReader({ anchor: source, expectedDecision, onReady }: {
  anchor: ProcessAnchor; expectedDecision?: ExpectedDecision; onReady?: () => void;
}) {
  const [destination, setDestination] = useState<DecisionAnchor | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const navigating = useRef(false);
  const anchor = destination ?? source;
  const [detail, setDetail] = useState<ProcessDetail | null>(null);
  const [startingDetail, setStartingDetail] = useState<ProcessDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const anchorJson = JSON.stringify(anchor);
  const startingKey = processAnchorKey(source);
  const predecessorId = expectedDecision?.predecessorId;
  const decidedAt = expectedDecision?.decidedAt;
  const recordedAt = expectedDecision?.recordedAt;
  useEffect(() => {
    const controller = new AbortController();
    const requestedAnchor = JSON.parse(anchorJson) as ProcessAnchor;
    setLoading(true); setError(false);
    void authenticatedFetch("/api/investment-process/read", {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anchor: requestedAnchor }),
    }).then(async response => {
      if (!response.ok) throw new Error("流程读取不可用");
      const payload = asObject(await response.json());
      if (!matchesProcess(payload.data, requestedAnchor)) throw new Error("处理范围不匹配");
      if (processAnchorKey(requestedAnchor) === startingKey
        && decidedAt !== undefined && recordedAt !== undefined
        && !matchesExpectedDecision(payload.data, { predecessorId, decidedAt, recordedAt })) {
        throw new Error("决策来源不匹配");
      }
      if (controller.signal.aborted) return;
      setDetail(payload.data);
      if (processAnchorKey(requestedAnchor) === startingKey) setStartingDetail(payload.data);
    }).catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [anchorJson, nonce, startingKey, predecessorId, decidedAt, recordedAt]);
  const savedDetail = destination ? detail : startingDetail;
  const current = matchesProcess(savedDetail, anchor)
    && (destination || !expectedDecision || matchesExpectedDecision(savedDetail, expectedDecision))
    ? savedDetail : null;
  useEffect(() => {
    if (!current || !onReady || destination) return;
    const frame = requestAnimationFrame(onReady);
    return () => cancelAnimationFrame(frame);
  }, [current, destination, onReady]);
  useEffect(() => {
    if (loading || (!current && !error) || !navigating.current) return;
    navigating.current = false;
    region.current?.focus();
  }, [current, loading, error]);
  function navigate(target: DecisionAnchor | null) {
    navigating.current = true;
    setDestination(target && processAnchorKey(target) !== processAnchorKey(source) ? target : null);
  }
  return <div ref={region} tabIndex={-1} role="region" aria-label="投资流程详情"><Card title="投资流程" className={styles.detail}>
    {destination && <ActionGroup className={styles.actions}><Button onClick={() => navigate(null)}>返回起始记录</Button></ActionGroup>}
    {loading && <p role="status">正在读取已保存的投资记录…</p>}
    {error && <ErrorNote>无法刷新该进程。 {current ? "之前加载的上下文仍显示如下。" : "重新加载尝试再次操作。"}</ErrorNote>}
    {current && <ProcessContent key={processAnchorKey(anchor)} detail={current} onNavigate={navigate} />}
    <Button wrap disabled={loading} onClick={() => setNonce(value => value + 1)}>重新加载投资流程</Button>
  </Card></div>;
}
