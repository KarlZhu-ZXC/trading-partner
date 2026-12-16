"use client";

import { displayCode } from "../lib/display-code";
import { ActivityQuestion } from "./activity-question";
import { ChartRecordLink } from "./chart-record-link";
import { useReadingTarget } from "../lib/reading-target";

import { ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import { reveal } from "../lib/reading-focus";
import { useEffect, useRef, useState } from "react";
import { useJournalDraftGuard } from "../lib/draft-guard";
import { activityDigest, rememberReceipt } from "../lib/activity-receipt";
import { ActivityRecovery } from "./activity-recovery";
import { showInstrument, statusLabel } from "../lib/saved-workspace";
import { postApi, useApi } from "../lib/api";
import { useAccountLabel } from "./account-aliases";
import { StudyPanels, PortfolioComparison, type Studies, type PortfolioSide, labels } from "./activity-studies";
import { ActivityTimeline, type Judgment, type Candidate, type TimelineAction } from "./activity-memory";
import { FeedbackFields, SavedSentence, describe, type Details } from "./activity-feedback";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { OriginalNoteDisclosure } from "./original-note-reader";
import { historicalTime } from "../lib/historical-trade-plan";
import { FillCycleReview } from "./fill-cycle-review";
import { ActionGroup, Button, Card, ConfirmationDialog, DescriptionList, Disclosure,
  Empty, ErrorNote, FormField, Input, MetricTile, QuickLink, Select, Tag } from "./ui";
import styles from "../styles/activity-review.module.css";

type Sample = { at: string; currency: string; quantity: string | null; weight_pct: string | null;
  cash: string | null; fetch_time_basis: boolean; warnings: string[] };
type Reason = { lesson?: string; inactive?: boolean; has_sentence?: boolean; revised?: boolean; version_id: string; label: string; purpose: string; reminder: string; recorded_at: string };
export type Action = {
  path_class?: string; prior_fifo_price?: string; portfolio_change?: { before: PortfolioSide; after: PortfolioSide };
  outcome?: string | null; feedback_history?: Reason[]; lesson_active?: boolean;
  direction_check?: Pick<Judgment, "subject_id" | "decision_id" | "recorded_at" | "kind">;
  similar?: { adherence?: string; review_key: string; version_id: string; recorded_at: string; last_fill_at: string; has_sentence: boolean; label: string; active: boolean; scope?: string }[];
  plan_links?: { linked: number; late: number; unplanned: number; versions: number } | null;
  check_plan_links?: boolean;
  review_key?: string; dates?: { new_york: string; beijing: string; market_date?: string };
  same_market_day_reentry?: boolean; gross?: string; comparison?: { before: Sample; after: Sample };
  prior_actions?: { action: string; occurred_at: string; review_key: string; reason_at_fill?: Reason; latest_purpose?: string; latest_label?: string; latest_recorded_at?: string }[];
  first_fill: Record<string, unknown>; provider: string; account_ref: string; provider_transaction_id: string;
  instrument_id: string | null; action: string; side: string; quantity: string | null; currency: string;
  occurred_at: string; last_fill_at: string; fill_count: number; order_reference_available: boolean;
  seconds_since_exit: number | null; cash_management: boolean; limitation: string | null;
  verified_net_available: boolean | null; cycle_status: string | null;
  previous_reason?: Reason; reason?: Reason | null; fingerprint?: string;
  product_reference?: { product_type: string; benchmark: string; daily_multiple: number; issuer: string; valid_from?: string; source_url?: string; catalog_version?: string; historical_match?: boolean };
  prior_note?: { visible_at?: string; source_timestamp?: string | null; note_revision_id: string; version: number; observed_at: string; coverage: string;
    owner_block_count: number; owner_terms: string[]; language?: { term: string; mode: string }[] };
  annotation_count?: number; annotations?: { annotation_id: string; status: string; decision_id?: string;
    plan_id?: string; plan_version?: number; fill_at?: string; recorded_at?: string; after_first_fill?: boolean; recorded_after_fill: boolean }[];
};
type Counts = { fill_count: number; cash_fill_count: number; action_count: number;
  instruments: number; by_action: Record<string, number> };
type Report = {
  page_version?: string; active_count?: number; cash_count?: number;
  samples?: Pick<Action, "review_key" | "instrument_id" | "action" | "quantity">[];
  judgments?: Judgment[]; playbook_candidates?: Candidate[];
  studies?: Studies;
  daily?: { questions?: { review_key: string; question: string; scope: string }[]; date: string; today: Counts; yesterday: Counts; unanswered: number };
  by_operations?: { instrument_id: string; currency: string; gross: string | null; fills: number; operations: number;
    net_traded_quantity: string; cycles: number; uncertain: number }[];
  window_start: string; window_end: string; prior_start: string; current: Counts; previous: Counts;
  account_count: number; latest_snapshot_at: string | null; oldest_snapshot_at: string | null;
  closed_cycles: number; verified_net_cycles: number; warning_codes: string[]; actions: Action[];
  top_instruments_by_fills: { instrument_id: string; fills: number; prior_fills: number }[];
  questions: { review_key?: string; code: string; scope: string; question: string }[];
};

const purposes: Record<string, string> = {
  NEW_SIGNAL: "新信号", RETRY: "原判断重试", HEDGE: "对冲", TACTICAL: "战术调整",
  LONG_TERM: "长期配置", CHANGED_VIEW: "判断变化", RISK_REDUCTION: "降低风险", WITHDRAWN: "撤回原因",
};
export const verbs: Record<string, string> = {
  OPEN: "开仓", ADD: "加仓", REDUCE: "减仓", CLOSE: "清仓", REENTER: "同日再入场",
  BUY: "买入", SELL: "卖出", HEDGE: "对冲",
};
const cueLabels: Record<string, string> = {
  NEGATED: "否定", CONDITIONAL: "条件或假设", QUOTED: "引用", REPORTED: "转述",
  OBSERVATION: "观察或分析", CONDITION_MET: "条件已满足", QUESTION: "提问",
  ORDER_ONLY: "委托相关，未确认成交", INTENT: "计划或考虑", SELF_REPORTED: "本人自述操作", UNCERTAIN: "语境不明",
};
const limitations: Record<string, string> = {
  ACTIVITY_NOTE_TIME_TIE: "多篇笔记同时可见，未推断当时依据。",
  CYCLES_UNAVAILABLE: "持仓周期暂时无法核实，保留已存的成交记录。",
  JUDGMENTS_UNAVAILABLE: "部分正式判断暂不可读取。",
  CASH_WINDOW_UNVERIFIED: "现金流水未完整覆盖，资金去向仅供核对。",
  TRADE_WINDOW_UNVERIFIED: "本期交易回执未完整覆盖。仅展示已保存的成交。",
  PRIOR_WINDOW_UNVERIFIED: "上期回执不完整，不能认定其余标的没有成交。",
  NET_RESULTS_PARTIAL: "部分周期的费用或交易路径未核实，已排除其净收益。",
  ACCOUNT_SCOPE_UNVERIFIED: "账户范围尚未核实。", SNAPSHOTS_UNAVAILABLE: "持仓快照暂不可用。",
  ACTIVITY_LINKS_UNAVAILABLE: "成交关联暂不可用。", ACTIVITY_REASONS_UNAVAILABLE: "个人记录暂不可用。",
  HISTORICAL_NOTES_UNAVAILABLE: "部分历史笔记暂不可用。", ACTION_PATH_UNCERTAIN: "部分成交无法确定顺序或仓位变化。",
  RECEIPTS_UNAVAILABLE: "交易回执暂不可用。", ANNOTATION_PREVIEW_LIMIT: "每组最多展示三条标注。",
};
const ny = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", month: "2-digit", day: "2-digit", hour: "2-digit",
  minute: "2-digit", hourCycle: "h23",
});
export function stamp(value: string | null) {
  return value ? ny.format(new Date(value)) : "未知";
}
function symbol(value: string | null) { return value?.split(":").at(-1) || "未知标的"; }

type ReasonDraft = { details: Details; purpose: string; retry?: string };
function ReasonEditor({ item, onSaved, draft, update }: {
  item: Action; onSaved: () => void; draft?: ReasonDraft; update: (draft?: ReasonDraft) => void;
}) {
  const { details = {}, purpose = "", retry } = draft ?? {};
  const [requestId, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const uncertain = Boolean(retry);
  const [saved, setSaved] = useState(false);
  const account = useAccountLabel();
  const extra = purpose === "WITHDRAWN" ? {} : details;
  const incomplete = extra.lesson === "ADOPTED" && (!extra.sentence?.trim() || !extra.applicability);
  async function confirm() {
    if (busy || !purpose || !requestId || !item.fingerprint) return;
    setBusy(true);
    try {
      const digest = await activityDigest(requestId, item.fingerprint, purpose, item.reason?.version_id ?? null, extra).catch(() => null);
      if (digest) rememberReceipt(digest, true);
      const receipt = await postApi<Reason & { request_id: string; scope: string }>("/api/activity-review/reasons", {
        anchor: { kind: "activity", provider: item.provider, account_ref: item.account_ref,
          provider_transaction_id: item.provider_transaction_id },
        request_id: requestId, expected_version_id: item.reason?.version_id ?? null,
        ...extra, purpose, fingerprint: item.fingerprint, confirmed_by: "user", confirmation: "save_activity_reason",
        authorization_note: "Confirm this reason for the selected saved fill.",
      });
      if (receipt.request_id !== requestId || receipt.scope !== item.fingerprint ||
        Object.entries(extra).some(([key, value]) => key === "sentence" ? !receipt.has_sentence :
          (receipt as unknown as Details)[key] !== value) ||
        receipt.purpose !== purpose || !receipt.version_id?.startsWith("journal_")) throw new Error();
      if (digest) rememberReceipt(digest, false);
      setSaved(true); setRequest(""); update(); onSaved();
    } catch { update({ details, purpose, retry: requestId }); } finally { setBusy(false); }
  }
  if (saved) return <p className={styles.saved} role="status"><CheckCircle2 aria-hidden="true" size={16} />已保存。正在核对最新记录。</p>;
  return <div className={styles.editor}>
    <FormField label="这笔成交的原因" required>
      <Select value={purpose} required disabled={uncertain || busy || Boolean(requestId)} onChange={e => update({ details, purpose: e.target.value })}>
        <option value="">选择原因</option>
        {Object.entries(purposes).filter(([key]) => key !== "WITHDRAWN" || (item.reason && item.reason.purpose !== "WITHDRAWN")).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </Select>
    </FormField>
    {purpose !== "WITHDRAWN" && <FeedbackFields value={details} update={value => update({ details: value, purpose })} disabled={busy || uncertain || Boolean(requestId)} />}
    {uncertain && !requestId && <p role="status">上次保存结果待核实。请刷新核对，或重新核对原请求。</p>}
    <Button variant="primary" disabled={!purpose || busy || incomplete || Boolean(extra.sentence && !extra.sentence.trim())} onClick={() => setRequest(retry || requestId || "activity-" + crypto.randomUUID())}>核对原因</Button>
    {draft && !uncertain && !requestId && <Button disabled={busy} onClick={() => update()}>放弃草稿</Button>}
    <ConfirmationDialog open={Boolean(requestId)} title="确认成交原因" busy={busy}
      description={account(item) + " · " + symbol(item.instrument_id) + " · " + stamp(item.occurred_at) + " 美东"}
      confirmLabel={uncertain ? "重试原请求" : "确认保存"} onConfirm={() => void confirm()}
      onCancel={() => setRequest("")}>
      <p>{item.fill_count > 1 ? "仅记录本组第一笔成交" : "仅记录这笔成交"} · {String(item.first_fill.quantity ?? "未知")} 单位 · {item.provider_transaction_id}</p>
      <p>将「{purposes[purpose]}」记入个人日志。正式判断与成交标注保持原样。</p>
      {item.reason && <p>将取代上版记录，未填的补充项会清空。原版留在历史中。</p>}
      <p>{describe(extra)}</p>{extra.sentence && <p>{extra.sentence}</p>}
      {uncertain && <ErrorNote role="alert">未能核对回执。可重试相同请求，或关闭后刷新，核对当前版本。</ErrorNote>}
    </ConfirmationDialog>
  </div>;
}

function Entry({ item, editor, selected, select, navigation }: { item: Action; editor: React.ReactNode;
  selected: boolean; select: () => void; navigation: React.ReactNode }) {
  const account = useAccountLabel();
  const note = item.prior_note, product = item.product_reference;
  const [open, setOpen] = useState(selected);
  const verb = item.action === "REENTER" && item.same_market_day_reentry === false ? "跨日再入场" : verbs[item.action];
  const cutoff = historicalTime(item.occurred_at);
  const readKey = item.review_key || item.fingerprint;
  const evidence = useRef<HTMLDivElement>(null);
  const cycle = useRef<HTMLDivElement>(null);
  const steps = useRef<HTMLDivElement>(null);
  const missing = [
    !item.comparison && "前后快照",
    !item.portfolio_change && "组合变化",
    !note && "成交前笔记",
  ].filter(Boolean);
  return <div className={styles.entry} id={readKey ? "review-" + readKey : undefined}><Disclosure defaultOpen={selected} title={symbol(item.instrument_id) + " · " + verb + " · " + (item.quantity ?? "数量未知")}
    description={<>{account(item)} · {item.side === "buy" ? "买入" : item.side === "sell" ? "卖出" : "方向待核实"} · {item.currency} · {stamp(item.occurred_at)} 美东 · {item.fill_count} 笔成交</>}
    meta={item.reason?.label || (item.seconds_since_exit !== null ? "退出后 " + Math.floor(item.seconds_since_exit / 60) + " 分钟" : undefined)}
    onToggle={value => { setOpen(value); if (value) select(); }} variant="compact">
    {open && <div className={styles.body}>
      {navigation}
      <div className={styles.identity} ref={steps} tabIndex={-1}>
        <strong>{account(item)} · {symbol(item.instrument_id)} · {item.currency}</strong>
        <span>{stamp(item.occurred_at)} 美东
          {Array.from(new Set(item.annotations?.filter(link => link.plan_version != null).map(link => link.plan_version))).map(v =>
            <span key={v}> · 关联计划 v{v}</span>)}
        </span>
      </div>
      <ActionGroup>
        <Button size="sm" onClick={() => reveal(evidence.current, "center")}>定位判断与计划</Button>
        <Button size="sm" onClick={() => reveal(cycle.current, "center")}>定位交易周期</Button>
      </ActionGroup>
      {editor && <div className={styles.reason}>{editor}</div>}
      {item.instrument_id && <ActionGroup>
        <Button size="sm" onClick={() => showInstrument(item.instrument_id!)}>打开标的工作区</Button>
        <ChartRecordLink item={{ kind: "trade", ref: item.provider_transaction_id, instrument_id: item.instrument_id,
          provider: item.provider, account_ref: item.account_ref }} label="查看价格图表" />
      </ActionGroup>}
      <DescriptionList columns={3} items={[
        { label: "成交标的", value: item.instrument_id ?? "未知", detail: item.currency },
        { label: "成交周期", value: statusLabel[item.cycle_status ?? ""] ?? "未知", detail: item.verified_net_available === false ? "净收益未核实" : undefined },
        { label: "最后成交 · 美东", value: stamp(item.last_fill_at), detail: item.order_reference_available ? "有订单来源" : "无订单来源，逐笔列出" },
      ]} />
      {item.dates && <p>美东 {item.dates.new_york} · 北京 {item.dates.beijing} · 交易所当地日期 {item.dates.market_date ?? "未知"}</p>}
      {missing.length > 0 && <p className={styles.periodNote}>资料不完整 · {missing.join("、")} 暂无可核对记录</p>}
      {item.comparison && <div className={styles.compare}>
        <h3>账户快照对照</h3>
        {[item.comparison.before, item.comparison.after].map((sample, index) => <div key={sample.at}>
          <strong>{index ? "后" : "前"} · {stamp(sample.at)} {sample.fetch_time_basis && "（抓取时点）"}</strong>
          <p>数量 {sample.quantity ?? "未知"} · 占净资产 {sample.weight_pct ? Number(sample.weight_pct).toFixed(2) + "%" : "未知"} · 现金 {sample.cash ?? "未知"} {sample.currency}</p>
          {sample.warnings?.length > 0 && <p>{sample.warnings.join(" · ")}</p>}
        </div>)}
        <p>两侧各限 24 小时，区间内还可能有其他成交、资金与价格变化。</p>
      </div>}
      {item.portfolio_change && <PortfolioComparison sample={item.portfolio_change} />}
      {item.prior_fifo_price && item.path_class && <p>{labels[item.path_class]} · 原先进先出单位成本 {item.prior_fifo_price} {item.currency}，未计费用。</p>}
      {item.prior_actions?.map(link => <div key={link.review_key} className={styles.compare}>
        <strong>{stamp(link.occurred_at)} · {link.action === "REENTER" ? "再入场" : verbs[link.action]}</strong>
        <div className={styles.sideBySide}>
          <div><small>本次成交前 · 当时已存原因</small><strong>{link.reason_at_fill?.label ?? "未知"}</strong>
            {link.reason_at_fill?.recorded_at && <small>{stamp(link.reason_at_fill.recorded_at)}</small>}</div>
          <div><small>截至查看时点 · {link.reason_at_fill?.revised ? "后来已修订或撤回" : "有效记录"}</small>
            <strong>{link.latest_purpose === "WITHDRAWN" ? "已撤回" : link.latest_label ?? "未知"}</strong>
            {link.latest_recorded_at && <small>{stamp(link.latest_recorded_at)}</small>}</div>
        </div>
      </div>)}

      {item.reason && <div><p>{item.reason.label} · {stamp(item.reason.recorded_at)} {describe(item.reason as unknown as Details)}</p>
        {item.reason.lesson === "ADOPTED" && !item.lesson_active && <p>该经验已过期，历史记录仍保留。</p>}
        {item.reason.has_sentence && <SavedSentence version={item.reason.version_id} />}</div>}
      {item.direction_check && <div className={styles.compare}>
        <strong>笔记与本期较早的正式判断方向可能相反</strong>
        <p>同标的 · {stamp(item.direction_check.recorded_at)} · {displayCode(item.direction_check.kind)}。请核对是否为不同账户、期限或假设。</p>
        <InvestmentProcessEntry viewLabel="核对原判断" anchor={{kind:"decision",subject_id:item.direction_check.subject_id,decision_id:item.direction_check.decision_id}} />
      </div>}
      {item.similar?.map(sample => <div key={sample.version_id}>
        <p>{stamp(sample.last_fill_at)} · 同标的同类操作 · {sample.label} {sample.active && " · 经验仍适用"}</p>
        <small>{sample.scope === "INSTRUMENT" ? "经确认可跨账户参考" : "仅同一账户"} · 记录于 {stamp(sample.recorded_at)}</small>
        {sample.adherence && <p>当时的执行自评 · {sample.adherence === "FOLLOWED" ? "遵守计划" : sample.adherence === "DEVIATED" ? "偏离计划" : "无计划"}</p>}
        {sample.has_sentence && <SavedSentence version={sample.version_id} />}
      </div>)}
      {item.limitation && <p>仅确认买卖方向，未能核实完整顺序或周期。</p>}
      {product && <p>{product.issuer} · {displayCode(product.product_type)} · {product.benchmark} · 单日目标 {product.daily_multiple}×。{product.historical_match === false && "成交早于资料生效期，仅展示当前参照。"}
        {product.source_url && <QuickLink href={product.source_url}>{product.valid_from} · 发行人资料</QuickLink>} {product.catalog_version}</p>}
      {item.previous_reason && <p>同一账户上次记录的同向操作 · {stamp(item.previous_reason.recorded_at)} · {item.previous_reason.label}。{item.previous_reason.revised ? "此版本后来经过修订。" : item.previous_reason.reminder}</p>}
      <div className={note ? styles.sideBySide : styles.body}>
      {note && <div>
        <p>成交前已入库的同标的笔记 · v{note.version} · 来源 {note.source_timestamp ? stamp(note.source_timestamp) : "时间未知"} · 系统观测 {stamp(note.observed_at)} · {statusLabel[note.coverage] ?? "完整性未知"}</p>
        <p>{note.owner_terms.length ? "本人文字出现过「" + note.owner_terms.map(term => verbs[term]).join("、") + "」等相关词。" : "没有可确定的本人操作关键词。"}同标的只提供线索。</p>
        {note.language?.map(cue => <Tag key={cue.term + cue.mode}>{verbs[cue.term]} · {cueLabels[cue.mode]}</Tag>)}
        {note.coverage === "FULL" && item.instrument_id && cutoff !== null &&
          <OriginalNoteDisclosure revision={note.note_revision_id} scope={{ instrumentId: item.instrument_id, proposedAt: cutoff }} />}
        <QuickLink href={"/decision-workbench?note_revision_id=" + encodeURIComponent(note.note_revision_id) + "#notes"}>在日志中核对笔记</QuickLink>
      </div>}
      <div ref={evidence} tabIndex={-1} role="group" aria-label="判断与计划依据"><p>首笔成交 {stamp(item.occurred_at)}。{note?.visible_at && <>同标的笔记可见于 {stamp(note.visible_at)}。</>}事后关联仅供回看，不能证明成交前已有决策。</p>
      {item.plan_links && <p>已关联计划 {item.plan_links.linked} 笔，其中事后关联 {item.plan_links.late} 笔。明确标为计划外 {item.plan_links.unplanned} 笔。</p>}
      {item.check_plan_links && <p role="status">个人回看与成交标注需对照，或本组关联了多个计划版本。请逐笔核对。</p>}
      <InvestmentProcessEntry viewLabel="对照原判断和计划" anchor={{ kind: "activity", provider: item.provider,
        account_ref: item.account_ref, provider_transaction_id: item.provider_transaction_id }} />
      {item.annotations?.map(link => <p key={link.annotation_id}>{statusLabel[link.status] ?? "关联待核实"} · {link.recorded_after_fill ? "成交后记录" : link.after_first_fill ? "分笔期间记录" : "成交时已记录"} {link.fill_at && link.recorded_at && <>· 成交 {stamp(link.fill_at)} · 关联 {stamp(link.recorded_at)}</>} {link.decision_id} {link.plan_id} {link.plan_version && "v" + link.plan_version}</p>)}
      </div></div>
      {item.fill_count > 1 && <p>同一订单的连续分笔合并展示。下方以第一笔为核对入口。</p>}
      <div ref={cycle} tabIndex={-1} role="group" aria-label="交易周期依据">
        <FillCycleReview fill={item.first_fill} />
      </div>
      <ActionGroup><Button size="sm" onClick={() => reveal(steps.current, "center")}>回到本笔成交</Button></ActionGroup>
    </div>}
  </Disclosure></div>;
}

const cursorName = "tp-activity-position-v1";
const historicalCursor = "tp-activity-history-v1";
const keyOf = (item: Action) => item.review_key || item.fingerprint || "";
const pageSize = 12;
type Page = { actions: Action[]; page_version: string; offset: number };
type Timeline = { actions: TimelineAction[]; page_version?: string; judgments?: Judgment[]; playbook_candidates?: Candidate[] };

function PageNotice({ failed, reload }: { failed: boolean; reload: () => void }) {
  return failed ? <div>
    <ErrorNote role="alert">记录可能已变化，未能核对这一页。</ErrorNote>
    <Button onClick={reload}>重新读取首页</Button>
  </div> : <p role="status">正在读取记录…</p>;
}

function Paging({ start, total, move }: { start: number; total: number; move: (n: number) => void }) {
  return total > pageSize && <ActionGroup>
    <Button disabled={!start} onClick={() => move(start - pageSize)}>较新操作</Button>
    <span>{start + 1}–{Math.min(start + pageSize, total)} / {total}</span>
    <Button disabled={start + pageSize >= total} onClick={() => move(start + pageSize)}>查看更多操作</Button>
  </ActionGroup>;
}

function useActivityPage(base: string, version: string | undefined, start: number, enabled: boolean) {
  const route = base + "&page_size=" + pageSize + "&offset=" + start + "&page_version=" + version;
  const read = useApi<Page>(route, { enabled: Boolean(version && enabled) });
  const matches = read.dataRoute === route && read.data?.page_version === version && read.data?.offset === start;
  return {
    rows: matches && !read.error ? read.data?.actions : undefined,
    failed: Boolean(read.error || (read.dataRoute === route && !matches)),
  };
}

type Located = { page_version: string; review_key: string; index: number | null };

function ReviewLocator({ route, version, target, total, jump, reload }: {
  route: string; version: string; target: string; total: number; jump: (index: number) => void; reload: () => void;
}) {
  const lookup = useApi<Located>(route);
  const row = lookup.data;
  const index = row?.page_version === version && row.review_key === target ? row.index : null;
  const valid = index !== null && Number.isInteger(index) && index >= 0 && index < total;
  useEffect(() => {
    if (valid && !lookup.error) jump(index);
  }, [index, valid, lookup.error, jump]);
  return lookup.error || (!lookup.loading && !valid) ? <PageNotice failed reload={reload} /> :
    <p role="status">正在定位原成交…</p>;
}

export function ActivityReview() {
  const [days, setDays] = useState("7");
  const [offset, setOffset] = useState(0);
  const [through, setThrough] = useState("");
  const [cursor, setCursor] = useState("");
  const [focus, setFocus] = useState("");
  const [skipped, setSkipped] = useState<{ id: string; index: number }[]>([]);
  const [locate, setLocate] = useState("");
  const [targetIndex, setTargetIndex] = useState<number | null>(null);
  const [resume, setResume] = useState("");
  const [resumeVersion, setResumeVersion] = useState("");
  const [origin, setOrigin] = useState("");
  const [showTimeline, setTimeline] = useState(false);
  const [showCash, setCash] = useState(false);
  const [cashOffset, setCashOffset] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, ReasonDraft>>({});
  const [discard, setDiscard] = useState(false);
  const pending = Object.values(drafts);
  useJournalDraftGuard(pending.length > 0, pending.some(d => Boolean(d.retry)), "成交原因");
  useEffect(() => {
    try {
      const archived = sessionStorage.getItem(historicalCursor);
      const match = archived?.match(/^(\d{4}-\d{2}-\d{2}):(1|7|30|90):([a-f0-9]{64}):([a-f0-9]{64})?$/);
      if (match) {
        setThrough(match[1]); setDays(match[2]); setResume(match[3]); setResumeVersion(match[4] ?? "");
        return;
      }
      const saved = sessionStorage.getItem(cursorName);
      if (saved && /^(1|7|30|90):[a-f0-9]{64}$/.test(saved)) {
        const [period, key] = saved.split(":"); setDays(period); setResume(key);
      }
    } catch { /* Storage is optional. */ }
  }, []);
  const base = "/api/activity-review?days=" + days + (through ? "&through=" + through : "");
  const route = base + "&page_size=" + pageSize;
  const request = useApi<Report>(route);
  const data = request.dataRoute === route ? request.data : null;
  const actions = data?.actions.filter(item => !item.cash_management) ?? [];
  const cash = data?.actions.filter(item => item.cash_management) ?? [];
  const total = data?.active_count ?? actions.length;
  const version = data?.page_version;
  const pageStart = Math.min(offset, Math.floor(Math.max(0, total - 1) / pageSize) * pageSize);
  const next = useActivityPage(base, version, pageStart, pageStart > 0);
  const visible = version && pageStart ? next.rows : actions.slice(pageStart, pageStart + pageSize);
  const lookupRoute = base.replace("activity-review?", "activity-review/position/" + encodeURIComponent(locate) + "?") + "&page_version=" + version;
  const cashCount = data?.cash_count ?? cash.length;
  const cashPage = useActivityPage(base + "&view=cash", version, cashOffset, showCash && cashCount > 0);
  const cashRows = version ? cashPage.rows : cash.slice(cashOffset, cashOffset + pageSize);
  const timelineRoute = base + "&view=timeline&page_version=" + version;
  const history = useApi<Timeline>(timelineRoute, { enabled: Boolean(version && showTimeline && total) });
  const timeline = !version ? { ...data, actions } :
    history.dataRoute === timelineRoute && history.data?.page_version === version && !history.error ? history.data : null;
  useEffect(() => {
    if (!focus) return;
    const summary = document.getElementById("review-" + focus)?.querySelector("summary");
    if (summary) reveal(summary);
  }, [focus, next.rows]);
  function reload() {
    setLocate(""); setTargetIndex(null); setCashOffset(0); setOffset(0); setFocus(""); setOrigin(""); setSkipped([]);
    request.refresh();
  }
  function remember(key: string) {
    if (!key) return;
    setCursor(key); setResume("");
    try {
      if (through) sessionStorage.setItem(historicalCursor, [through,days,key,version ?? ""].join(":"));
      else sessionStorage.setItem(cursorName, days + ":" + key);
    } catch { /* In-memory only. */ }
  }
  function goByIndex(index: number) {
    if (index < 0 || index >= total) return;
    setLocate("");
    setOffset(Math.floor(index / pageSize) * pageSize);
    setTargetIndex(index);
  }
  useEffect(() => {
    if (targetIndex === null || !visible) return;
    const row = visible[targetIndex - pageStart];
    if (row) {
      const id = keyOf(row);
      setFocus(id); remember(id); setTargetIndex(null);
    }
  }, [targetIndex, pageStart, visible]);
  function go(key: string, source?: string) {
    if (!key) return;
    const relative = visible?.findIndex(item => keyOf(item) === key) ?? -1;
    const index = version ? (relative >= 0 ? relative + pageStart : -1) : actions.findIndex(item => keyOf(item) === key);
    setTargetIndex(null);
    if (index < 0) {
      if (version) {
        if (source) setOrigin(source);
        setLocate(key);
      }
      return;
    }
    setLocate("");
    if (source) setOrigin(source);
    remember(key); setOffset(Math.floor(index / pageSize) * pageSize);
    if (focus === key) {
      const summary = document.getElementById("review-" + key)?.querySelector("summary");
      if (summary?.parentElement?.getAttribute("open") === null) summary?.click();
      reveal(summary);
    } else setFocus(key);
  }
  const positions = new Map((visible ?? []).map((row, i) => [keyOf(row), pageStart + i]));
  useReadingTarget(visible?.find(item => keyOf(item) === cursor)?.instrument_id, "成交");
  const dailyQuestions = data?.daily?.questions ?? [];
  const otherQuestions = data?.questions.filter(q =>
    !dailyQuestions.some(d => d.review_key === q.review_key)
  ).slice(0, Math.max(0, 3 - dailyQuestions.length)) ?? [];
  const render = (item: Action) => {
    const id = keyOf(item);
    const draftKey = JSON.stringify([item.fingerprint, item.reason?.version_id]);
    const editor = !through && item.fingerprint && <ReasonEditor key={draftKey} item={item}
      onSaved={() => { setSkipped([]); request.refresh(); }} draft={drafts[draftKey]} update={draft => setDrafts(values => {
        const copy = { ...values };
        if (draft && (draft.purpose || Object.keys(draft.details).length)) copy[draftKey] = draft;
        else delete copy[draftKey];
        return copy;
      })} />;
    const index = item.cash_management ? -1 : positions.get(id) ?? -1;
    let prev = index - 1, following = index + 1;
    while (prev >= 0 && skipped.some(s => s.index === prev)) prev--;
    while (following < total && skipped.some(s => s.index === following)) following++;
    const controls = id && index >= 0 && <ActionGroup className={styles.stepper}>
      <span className={styles.progress} aria-live="polite">第 {index + 1} / {total} 条</span>
      <Button disabled={prev < 0} onClick={() => goByIndex(prev)}><ArrowLeft aria-hidden="true" />上一条</Button>
      <Button disabled={following >= total} onClick={() => goByIndex(following)}>下一条<ArrowRight aria-hidden="true" /></Button>
      <Button disabled={skipped.some(s => s.id === id)} onClick={() => {
        setSkipped(list => [...list, { id, index }]); goByIndex(following < total ? following : prev);
      }}>暂时跳过</Button>
      {origin && origin !== id && <Button onClick={() => { go(origin); setOrigin(""); }}>返回原位置</Button>}
      <Button onClick={() => reveal(document.querySelector<HTMLElement>("#review-window-activity"))}>返回摘要</Button>
    </ActionGroup>;
    return <Entry key={JSON.stringify([item.provider, item.account_ref, item.provider_transaction_id, id === focus])}
      item={item} editor={editor} selected={Boolean(id && id === focus)}
      select={() => { if (!item.cash_management) remember(id); }} navigation={controls} />;
  };
  function reset() {
    setOffset(0); setFocus(""); setCursor(""); setResume(""); setOrigin(""); setSkipped([]);
    setLocate(""); setTargetIndex(null); setTimeline(false); setCash(false); setCashOffset(0);
    setResumeVersion("");
    try { sessionStorage.removeItem(historicalCursor); } catch { /* Optional. */ }
  }
  return <Card id="activity-review" className="span-12" kicker="已存成交" title="回看操作"
    action={<ActionGroup className={styles.period}>
      <FormField label="截至美东日期"><Input type="date" value={through} onChange={e => { setThrough(e.target.value); reset(); }} /></FormField>
      {through && <Button onClick={() => { setThrough(""); reset(); }}>返回最新</Button>}
      <Select aria-label="活动窗口" value={days} onChange={e => { setDays(e.target.value); reset(); }}>
        <option value="1">{through ? "当日" : "今日"}</option><option value="7">近 7 天</option><option value="30">近 30 天</option><option value="90">近 90 天</option>
      </Select>
      <Button onClick={reload} disabled={request.loading}>刷新记录</Button>
    </ActionGroup>}>
    {request.error && <ErrorNote role="alert">{data ? "刷新失败，保留上次读取的结果。" : "成交记录暂不可用，请重试。"}</ErrorNote>}
    <ActivityRecovery />
    {locate && version && <ReviewLocator key={lookupRoute} route={lookupRoute} target={locate}
      version={version} total={total} reload={reload} jump={index => {
        setOffset(Math.floor(index / pageSize) * pageSize);
        setFocus(locate); remember(locate); setLocate("");
      }} />}
    {request.loading && <p role="status">正在核对已存成交…</p>}
    {pending.length > 0 && <div>
      <p role="status">有 {pending.length} 份草稿仅保留在当前页面。翻页后可回到原成交继续，已变更的版本不会自动带入草稿。</p>
      <Button onClick={() => setDiscard(true)}>清除本页草稿</Button>
      <ConfirmationDialog open={discard} title="清除所有成交原因草稿" confirmLabel="确认清除"
        onCancel={() => setDiscard(false)} onConfirm={() => { setDiscard(false); setDrafts({}); }}
        description="所有时段未保存的草稿会丢失，已保存的记录保持不变。">
        {pending.some(d => d.retry) && <ErrorNote role="alert">仍有保存结果未核实。清除将丢失原请求，请先核对已保存的版本。</ErrorNote>}
      </ConfirmationDialog>
    </div>}
    {data && <div className={styles.root}>
      <p className={styles.periodNote}>{stamp(data.window_start)} 至 {stamp(data.window_end)} · 美东时间 · {data.account_count} 个可见账户</p>
      {through && <p>按所选美东日截止时的记录查看。返回最新后可修改原因。</p>}
      {resume && (resumeVersion && version !== resumeVersion
        ? <p role="status">原时段的记录已变更，已保留查看日期，请从当前列表重新选择。</p>
        : version || actions.some(a => keyOf(a) === resume)
          ? <Button onClick={() => go(resume)}>从上次位置继续</Button>
          : <p role="status">原记录已不在当前时段，请重新选择。</p>)}
      {data.daily && <section className={styles.questions} aria-label="每日摘要">
        <h3>{data.daily.date} · 美东当日</h3>
        <p>已见 {data.daily.today.action_count} 次操作，前一天截至相同时刻有 {data.daily.yesterday.action_count} 次。{data.daily.unanswered} 次尚未记录原因，可按需回看。</p>
        {(data.studies?.review_plan_count ?? 0) > 0 && <p>
          本期有 {data.studies?.review_plan_count} 组计划关联待核对。
          {data.studies?.review_plan_keys?.[0] && <Button size="sm" onClick={() => go(data.studies!.review_plan_keys![0], cursor)}>定位首组</Button>}
        </p>}
        {data.daily.questions?.map(q => <ActivityQuestion prompt={q} key={q.review_key + q.question}><p>{symbol(q.scope)} · {q.question}</p>
          <Button onClick={() => go(q.review_key, cursor)}>回看这次操作</Button></ActivityQuestion>)}

        {skipped.length > 0 && <Button onClick={() => { go(skipped[0].id); setSkipped([]); }}>回看跳过的 {skipped.length} 条</Button>}
      </section>}
      {data.warning_codes.length > 0 && <div className={styles.caution} role="status">{data.warning_codes.map(code => <p key={code}>{limitations[code] ?? displayCode(code)}</p>)}</div>}
      {otherQuestions.length > 0 && <section className={styles.questions} aria-label="值得回看">
        <h3>值得回看</h3>
        {otherQuestions.map(q => <ActivityQuestion prompt={q} key={(q.review_key || q.code + q.scope) + q.question}><p><strong>{symbol(q.scope)}</strong> {q.question}
          {q.review_key && <Button onClick={() => go(q.review_key!, cursor)}>定位操作</Button>}</p></ActivityQuestion>)}
      </section>}
      <section className={styles.body} aria-label="逐项核对">
        <h3>操作记录</h3>
        {!total ? <Empty>这个时段没有可展示的非现金管理成交。</Empty> :
          visible ? visible.map(render) : <PageNotice failed={next.failed} reload={reload} />}
        <Paging start={pageStart} total={total} move={n => { setFocus(""); setTargetIndex(null); setLocate(""); setOffset(n); }} />
        {cashCount > 0 && <Disclosure title="现金管理" variant="compact" onToggle={setCash} meta={<Tag>{data.current.cash_fill_count} 笔</Tag>}>
          {showCash && (cashRows ? cashRows.map(render) : <PageNotice failed={cashPage.failed} reload={reload} />)}
          <Paging start={cashOffset} total={cashCount} move={setCashOffset} />
        </Disclosure>}
        <p className={styles.periodNote}>各账户最近快照的时间范围 · {stamp(data.oldest_snapshot_at)} 至 {stamp(data.latest_snapshot_at)}。未连接券商刷新。</p>
      </section>
      <div className={styles.metrics}>
        <MetricTile label="已存成交" value={data.current.fill_count} detail={"现金管理 " + data.current.cash_fill_count + " 笔"} />
        <MetricTile label="非现金管理操作" value={data.current.action_count} detail={"上期记录 " + data.previous.action_count + " 次"} />
        <MetricTile label="再入场" value={data.current.by_action.REENTER ?? 0} detail="含尚未平仓的周期" />
        <MetricTile label="净收益可核实" value={data.closed_cycles ? data.verified_net_cycles + " / " + data.closed_cycles : "—"} detail={data.closed_cycles ? "按已平仓周期计" : "暂无平仓样本"} />
      </div>
      {data.studies && <StudyPanels studies={data.studies} actions={data.samples ?? actions} jump={key => go(key, cursor)} />}
      {total > 0 && <Disclosure title="标的时间线与个人经验" variant="compact" onToggle={setTimeline}>
        {showTimeline && (timeline ?
          <ActivityTimeline actions={timeline.actions} judgments={timeline.judgments ?? []} candidates={through ? [] : timeline.playbook_candidates ?? []} days={days} jump={key => go(key, cursor)} />
          : <PageNotice failed={Boolean(history.error || history.dataRoute === timelineRoute)} reload={reload} />)}
      </Disclosure>}
      {Boolean(data.by_operations?.length) && <Disclosure title="按操作组比较" variant="compact">
        <p>按组数列前五，跨账户汇总，币种分开。成交额为双向合计，不含费用。净买卖量不含转仓。</p>
        {data.by_operations?.map(row => <p key={row.instrument_id + row.currency}><strong>{symbol(row.instrument_id)}</strong> · {row.operations} 组 / {row.fills} 笔 · {row.gross ?? "金额未知"} {row.currency} · 净买卖 {row.net_traded_quantity} · {row.cycles} 个周期，{row.uncertain} 组待核实</p>)}
      </Disclosure>}
      {data.top_instruments_by_fills.length > 0 && <Disclosure title="成交最频繁的标的" variant="compact"><div className={styles.compare}>
        <p>按笔数比较 · 上期从 {stamp(data.prior_start)} 开始 · 不代表资金占比</p>
        {data.top_instruments_by_fills.map(row => <div className={styles.pair} key={row.instrument_id}>
          <strong>{symbol(row.instrument_id)}</strong><span>上期 {row.prior_fills}</span>
          <span>本期 {row.fills}</span>
        </div>)}
      </div></Disclosure>}

    </div>}
  </Card>;
}
