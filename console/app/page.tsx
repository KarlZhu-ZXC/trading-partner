"use client";

import { displayCode } from "./lib/display-code";
import { BookOpen, CalendarRange, History, Radar } from "lucide-react";
import dynamic from "next/dynamic";
import { NoteDesk } from "./components/note-desk";
import { useState, useSyncExternalStore } from "react";
import { useAccountLabel } from "./components/account-aliases";

import Link from "next/link";
import { ConsoleShell } from "./components/console-shell";
import {
  Badge,
  Button,
  HorizontalTabs,
  Card,
  DataBoundary,
  LinkButton,
  Disclosure,
  QuickLink,
  Empty,
  ErrorNote,
  MetricTile,
  RefreshButton,
  formatDate,
  Table,
} from "./components/ui";
import { envelopeData, listOf, postApi, useApi } from "./lib/api";
import { buildConsoleNotices } from "./lib/attention";
import { confirmDraftDiscard } from "./lib/draft-guard";

type Dict = Record<string, unknown>;

const ActivityReview = dynamic(() => import("./components/activity-review").then(module => module.ActivityReview));
const TodayReview = dynamic(() => import("./components/today-review").then(module => module.TodayReview));
const WeeklyReview = dynamic(() => import("./components/weekly-review").then(module => module.WeeklyReview));

function reviewWindow() {
  const mode = new URLSearchParams(window.location.search).get("review_window");
  return mode === "week" || mode === "today" || mode === "activity" ? mode : "notes";
}
function subscribeReviewWindow(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener("review-window-change", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("review-window-change", onChange);
  };
}
function setReviewMode(value: string) {
  const url = new URL(window.location.href);
  if (value === "week" || value === "today" || value === "activity") url.searchParams.set("review_window", value);
  else url.searchParams.delete("review_window");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  window.dispatchEvent(new Event("review-window-change"));
}

function durationLabel(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h`;
  return `${(seconds / 86400).toFixed(1)}d`;
}

export default function OverviewPage() {
  const reviewMode = useSyncExternalStore(subscribeReviewWindow, reviewWindow, () => "notes");
  const [updatingQueue, setUpdatingQueue] = useState(false);
  const [queueMessage, setQueueMessage] = useState<string | null>(null);
  const [submittedReceipt, setSubmittedReceipt] = useState<Dict | null>(null);
  const accountLabel = useAccountLabel();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const compactOverview = reviewMode === "notes" || reviewMode === "activity";
  const fullOverview = !compactOverview || detailsOpen;
  const backgroundOverview = useApi<Dict>("/api/overview", { enabled: fullOverview });
  const noteOverview = useApi<Dict>("/api/overview?scope=notes", {
    enabled: !fullOverview && !backgroundOverview.data,
  });
  const result = fullOverview || backgroundOverview.data ? backgroundOverview : noteOverview;
  const reviewCoverage = result.data?.review_coverage as Dict | undefined;
  const scanReceipt = submittedReceipt ?? result.data?.recent_refresh_receipt as Dict | undefined;
  const scanWindow = scanReceipt?.receipt_window as Dict | undefined;
  const scanSources = Object.entries((scanReceipt?.sources ?? {}) as Record<string, Dict>);
  async function updateReviewQueue() {
    setUpdatingQueue(true);
    setQueueMessage(null);
    try {
      const receipt = await postApi<{ complete: boolean; scan_receipt?: Dict }>("/api/review-items/refresh", {
        confirmation: "refresh_review_items",
      });
      setSubmittedReceipt(receipt.scan_receipt ?? null);
      const persistence = receipt.scan_receipt?.persistence as Dict | undefined;
      setQueueMessage(receipt.complete ? "复核队列已更新。指定来源已扫描完成，各事项保留原复核状态。" : persistence?.status === "UNAVAILABLE" ? "队列已更新，但未能保存扫描回执。请勿为找回回执而重复已完成的复核。" : "已按可用来源更新队列，部分来源仍不完整。");
      result.refresh();
    } catch (error) {
      setQueueMessage(error instanceof Error ? error.message : "无法更新复核队列。");
    } finally {
      setUpdatingQueue(false);
    }
  }
  const health = envelopeData<Dict>(result.data?.health);
  const monitorData = envelopeData<Dict>(result.data?.monitor_dashboard);
  const monitorItems = listOf<Dict>(monitorData, "items");
  const activeMonitorItems = monitorItems.filter((item) => {
    const monitor = (item.monitor ?? {}) as Dict;
    return String(monitor.status ?? "").toUpperCase() === "ACTIVE";
  });
  const runsData = envelopeData<Dict>(result.data?.recent_runs);
  const runs = listOf<Dict>(runsData, "runs");
  const triggered = activeMonitorItems.flatMap((item) => listOf<Dict>(item, "rule_states"))
    .filter((rule) => rule.state === "TRIGGERED").length;
  const notifications = result.data?.notifications as Dict | undefined;
  const quality = health?.data_quality as Dict | undefined;
  const qualityIssues = listOf<Dict>(quality, "issues");
  const qualityAccounts = listOf<Dict>(quality, "account_snapshots");
  const qualityActivity = listOf<Dict>(quality, "account_activity");
  const qualityMonitors = listOf<Dict>(quality, "monitors");
  const qualityRoutes = listOf<Dict>(quality, "provider_routes");
  const recentFallbacks = qualityRoutes.reduce(
    (total, item) => total + Number(item.fallback_count ?? 0),
    0,
  );
  const recentRouteFailures = qualityRoutes.reduce(
    (total, item) => total + Number(item.failure_count ?? 0),
    0,
  );
  const blindMonitorCount = new Set(
    qualityIssues
      .filter((item) => item.scope === "monitor")
      .map((item) => String(item.subject_ref)),
  ).size;
  const researchAttention = listOf<Dict>(result.data, "research_attention");
  const workflowAttention = listOf<Dict>(result.data, "workflow_attention");
  const reviewItems = listOf<Dict>(result.data, "review_items");
  const observationReviewItems = reviewItems.filter(
    (item) => String(item.source_type ?? "").toUpperCase() === "OBSERVATION_REVIEW_DUE",
  );
  const reviewMetrics = (result.data?.review_item_metrics ?? {}) as Dict;
  const unresolvedReviewCount = Number(reviewMetrics.open_count ?? 0)
    + Number(reviewMetrics.acknowledged_count ?? 0);
  const otherReviewCount = Math.max(0, unresolvedReviewCount - observationReviewItems.length);
  const notices = buildConsoleNotices({
    accountLabel,
    monitorItems,
    runs,
    researchAttention,
    workflowAttention,
    notifications,
    qualityIssues,
    qualityAccounts,
    qualityActivity,
    qualityRoutes,
  });
  const pendingOperationalReviews = [...new Map([...reviewItems, ...listOf<Dict>(result.data, "workflow_attention_projection")]
    .filter(item => ["BROKER_ORDER_INTENT", "AGENT_PENDING_ACTION"].includes(String(item.source_type)) && !["RESOLVED", "AUTO_RESOLVED", "CANCELLED"].includes(String(item.status)))
    .map(item => [`${String(item.source_type)}:${String(item.source_ref ?? item.source_key ?? item.review_item_id)}`, item])).values()];
  const operationalActions = notices.actionItems.filter((item) => ["/operations", "/monitors", "/portfolio"].some(prefix => item.href.startsWith(prefix)) || item.key === "outbox-dead");
  const exceptionCoverageIncomplete = result.data && (
    reviewCoverage?.complete === false
    || ["health", "monitor_dashboard", "recent_runs"].some(key => (result.data?.[key] as Dict | undefined)?.ok === false)
    || (notifications?.ok === false)
  );
  const attention = [
    ...pendingOperationalReviews.map(item => ({
      key: String(item.review_item_id ?? item.source_key),
      href: String(item.href ?? "/decision-workbench"), title: String(item.title ?? "核对待处理事项"),
    })),
    ...operationalActions,
  ];
  const uniqueAttention = [...new Map(attention.map(item => [item.key, item])).values()];
  const alertLink = (item: typeof uniqueAttention[number]) =>
    <p key={item.key}><LinkButton href={item.href}>{item.title}</LinkButton></p>;
  const groupedInboxCount = notices.actionItems.length + (otherReviewCount > 0 ? 1 : 0);

  return (
    <ConsoleShell active="overview">
      <HorizontalTabs items={[
        { id: "notes", label: <><BookOpen aria-hidden="true" />我的笔记</> },
        { id: "activity", label: <><History aria-hidden="true" />成交复盘</> },
        { id: "today", label: <><Radar aria-hidden="true" />变化与风险</> },
        { id: "week", label: <><CalendarRange aria-hidden="true" />每周回顾</> },
      ]} value={reviewMode} onChange={value => {
        if (value !== reviewMode && reviewMode === "notes" && !confirmDraftDiscard("notes")) return;
        if (value !== reviewMode && reviewMode === "activity" && !confirmDraftDiscard("journal")) return;
        setDetailsOpen(false);
        setReviewMode(value);
      }} ariaLabel="复盘时间范围" idPrefix="review-window" panelIdPrefix="review-window-panel" />
      {result.error && <div role="status">
        <ErrorNote>{result.error}</ErrorNote>
        <p>{result.data ? "保留上次读取结果，请刷新核对最新状态。" : "尚未核实风险和运行状态，可能仍有待处理事项。"}</p>
        <Button disabled={result.loading} onClick={result.refresh}>重新读取概况</Button>
      </div>}
      {result.loading && result.data && <p role="status">正在核对最新概况，保留现有记录。</p>}
      {compactOverview && exceptionCoverageIncomplete && <ErrorNote>部分风险或恢复记录不完整。请检查缺失的来源。</ErrorNote>}
      {compactOverview && (operationalActions.length > 0 || pendingOperationalReviews.length > 0 || triggered > 0 || blindMonitorCount > 0) &&
        <Card kicker="异常事项" title="优先核对">
          {triggered > 0 && <LinkButton href="/monitors">查看触发的 {triggered} 条规则</LinkButton>}
          {blindMonitorCount > 0 && <LinkButton href="/monitors">核实缺失的监控数据</LinkButton>}
          {uniqueAttention.slice(0, 3).map(alertLink)}
          {uniqueAttention.length > 3 && <Disclosure title={"其余待核对事项 · " + (uniqueAttention.length - 3)} variant="compact">
            {uniqueAttention.slice(3).map(alertLink)}
          </Disclosure>}
        </Card>}
      <section key={"panel-" + reviewMode} id={`review-window-panel-${reviewMode}`} role="tabpanel" aria-labelledby={`review-window-${reviewMode}`}>{reviewMode === "notes" ? <NoteDesk /> : reviewMode === "activity" ? <ActivityReview /> : reviewMode === "today" ? <TodayReview /> : <WeeklyReview />}</section>
      <Disclosure key={reviewMode} title="查看后台状态与待办" defaultOpen={!compactOverview} onToggle={setDetailsOpen}>
      {fullOverview && <>
      <DataBoundary loading={result.loading && result.data === null} error={result.data ? null : result.error}>
        <div className="workspace-controls">
          <QuickLink href="/operations">系统状态与维护</QuickLink>
          <QuickLink href="/monitors">监控状态与运行记录</QuickLink>
          <QuickLink href="/agenda">事件日历</QuickLink>
        </div>

        <div className="summary-strip">
          <div>
            <span>系统</span>
            <strong>{displayCode(health?.status)}</strong>
          </div>
          <div>
            <span>公开工具</span>
            <strong>{String(result.data?.capability_count ?? 0)}</strong>
          </div>
          <div>
            <span>运行中的监控</span>
            <strong>{activeMonitorItems.length}</strong>
          </div>
          <div>
            <span>已触发规则</span>
            <strong className={triggered ? "text-amber" : ""}>{triggered}</strong>
          </div>
          <RefreshButton onClick={result.refresh} loading={result.loading} />
        </div>

        <div className="dashboard-grid">
          <Card id="review-queue" className="span-12" kicker="系统待办" title="运行状态与待办" action={<Button size="sm" disabled={updatingQueue} onClick={() => { void updateReviewQueue(); }}>{updatingQueue ? "更新中…" : "更新复核队列"}</Button>}>
            {queueMessage ? <p role="status">{queueMessage}</p> : null}
            {reviewCoverage?.complete === false ? <p className="card-note">部分复核来源不完整或不可用。可用项目仍可见。</p> : null}
            {reviewCoverage?.materialization_required === true ? <p className="card-note">有新的跟进事项可用。请更新复核队列以跟踪这些事项。</p> : null}
            <p className="card-note">最近发现的待办 {formatDate(reviewCoverage?.materialized_at)}</p>
            {scanReceipt && <Disclosure title="上次队列刷新">
              <p>来源扫描 {displayCode(scanReceipt.status, "不可用")} · 完成时间 {formatDate(scanWindow?.completed_at)}</p>
              <p>已扫描至 {formatDate(scanReceipt.cutoff_at)}. 源数据已独立核查，这并非同一时刻的数据库快照或用户复核的确认。</p>
              {(scanReceipt.persistence as Dict | undefined)?.status === "UNAVAILABLE" && <p>回执未能保存，仅在本次会话中显示。</p>}
              <Table><thead><tr><th>来源</th><th>扫描状态</th><th>记录数</th><th>页数</th></tr></thead><tbody>{scanSources.map(([name, source]) => <tr key={name}><td>{displayCode(name)}</td><td><Badge value={String(source.status ?? "UNAVAILABLE")} /></td><td>{source.status === "UNAVAILABLE" ? "不可用" : String(source.row_count ?? "—")}</td><td>{String(source.pages ?? "—")}</td></tr>)}</tbody></Table>
            </Disclosure>}
            {result.data?.recent_refresh_receipt_status === "UNAVAILABLE" && !scanReceipt && <p>最后的队列刷新回执不可用。可用的复核项目仍可见。</p>}
            {operationalActions.length > 0 && <div className="attention-queue" aria-label="运维操作">{operationalActions.map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div></Link>)}</div>}
            <Disclosure title="处理详情">
            {groupedInboxCount > 0 && <div className="attention-queue">{otherReviewCount > 0 ? <Link href="/decision-workbench#reviews"><Badge value="REVIEW" /><div><strong>其他待复核事项</strong><span>{otherReviewCount} 项待处理或已读。</span></div></Link> : null}{notices.actionItems.filter((item) => !operationalActions.includes(item)).map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div></Link>)}</div>}
            </Disclosure>
            {notices.automaticItems.length > 0 ? (
              <div className="automatic-recovery">
                <div className="quality-section-heading"><span>等待下一次评估</span><small>当前来源状态可能已变化</small></div>
                <div className="attention-queue">{notices.automaticItems.slice(0, 6).map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div><span aria-hidden="true">→</span></Link>)}</div>
              </div>
            ) : null}
            <Disclosure title="复核统计"><div className="review-metrics" aria-label="复核队列处理统计">
              <span>打开<strong>{String(Number(reviewMetrics.open_count ?? 0) + Number(reviewMetrics.acknowledged_count ?? 0))}</strong></span>
              <span>已逾期<strong>{String(reviewMetrics.overdue_count ?? 0)}</strong></span>
              <span>最早未补齐的缺口<strong>{durationLabel(reviewMetrics.oldest_current_open_age_seconds)}</strong></span>
              <span>确认用时中位数<strong>{durationLabel(reviewMetrics.median_open_to_ack_seconds)}</strong><small>n={String(reviewMetrics.acknowledgment_sample_size ?? 0)}</small></span>
              <span>处理用时中位数<strong>{durationLabel(reviewMetrics.median_open_to_close_seconds)}</strong><small>n={String(reviewMetrics.closure_sample_size ?? 0)}</small></span>
              <span>重复出现<strong>{String(reviewMetrics.recurring_count ?? 0)}</strong></span>
            </div>
            </Disclosure>
          </Card>
          <Card
            className="span-12"
            kicker="数据质量"
            id="data-quality"
            title="数据质量中心"
            subtitle="已存数据的时效和完整性"
            action={<Badge value={String(quality?.status ?? "UNKNOWN")} />}
          >
            <div className="quality-center-grid">
              <div className="metric-pairs quality-metrics">
                <MetricTile label="账户快照" value={qualityAccounts.length} detail="Latest Durable Versions" />
                <MetricTile label="流水覆盖范围" value={qualityActivity.length} detail="Latest Receipt per Account" />
                <MetricTile label="运行中的监控" value={qualityMonitors.length} detail="Latest Runs, Read Only" />
                <MetricTile label="监控盲区" value={blindMonitorCount} valueClassName={blindMonitorCount ? "text-amber" : ""} detail="Not Run / Unevaluated / Incomplete" />
                <MetricTile label="近 24 小时切换备用数据源" value={recentFallbacks} valueClassName={recentFallbacks ? "text-amber" : ""} detail={`${qualityRoutes.length} 个市场与类别组合`} />
                <MetricTile label="近 24 小时数据源失败" value={recentRouteFailures} valueClassName={recentRouteFailures ? "text-amber" : ""} detail="Secret-Safe Route Receipts" />
              </div>
              <div className="quality-issues">
                <div className="quality-section-heading">
                  <span>当前缺口</span>
                  <small>{notices.qualityItems.length} 组 · 未请求上游数据</small>
                </div>
                {notices.qualityItems.length === 0 ? (
                  <Empty>在已存证据中未发现质量缺口。</Empty>
                ) : (
                  <div className="quality-issue-list">
                    {notices.qualityItems.slice(0, 6).map((item) => (
                      <Link className="quality-issue-link" href={item.href} key={item.key}>
                      <article>
                        <Badge value={item.severity} />
                        <div>
                          <strong>{item.title}</strong>
                          <span>{item.detail}</span>
                        </div>
                      </article>
                      </Link>
                    ))}
                    {notices.qualityItems.length > 6 ? <small>{notices.qualityItems.length - 6} 完整系统健康视图中还有更多分组可用。</small> : null}
                  </div>
                )}
              </div>
            </div>
          </Card>

        </div>
      </DataBoundary>
      </>}
      </Disclosure>
    </ConsoleShell>
  );
}
