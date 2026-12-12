"use client";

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
import { confirmNoteDraftDiscard } from "./lib/note-draft-guard";
import { confirmJournalDraftDiscard } from "./lib/journal-draft-guard";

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
  const noteOverview = useApi<Dict>("/api/overview?scope=notes", { enabled: !fullOverview });
  const backgroundOverview = useApi<Dict>("/api/overview", { enabled: fullOverview });
  const result = fullOverview ? backgroundOverview : noteOverview;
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
      setQueueMessage(receipt.complete ? "Review queue updated. The declared source scan is complete; individual reviews retain their own status." : persistence?.status === "UNAVAILABLE" ? "Review queue updated, but the scan receipt could not be saved. Do not repeat completed reviews to recover this receipt." : "Review queue updated from available sources. Some sources remain incomplete.");
      result.refresh();
    } catch (error) {
      setQueueMessage(error instanceof Error ? error.message : "Unable to update review queue.");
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
  const groupedInboxCount = notices.actionItems.length + (otherReviewCount > 0 ? 1 : 0);

  return (
    <ConsoleShell active="overview">
      <HorizontalTabs items={[
        { id: "notes", label: <><BookOpen aria-hidden="true" />我的笔记</> },
        { id: "activity", label: <><History aria-hidden="true" />成交复盘</> },
        { id: "today", label: <><Radar aria-hidden="true" />变化与风险</> },
        { id: "week", label: <><CalendarRange aria-hidden="true" />每周回顾</> },
      ]} value={reviewMode} onChange={value => {
        if (value !== reviewMode && reviewMode === "notes" && !confirmNoteDraftDiscard()) return;
        if (value !== reviewMode && reviewMode === "activity" && !confirmJournalDraftDiscard()) return;
        setDetailsOpen(false);
        setReviewMode(value);
      }} ariaLabel="Review Window" idPrefix="review-window" panelIdPrefix="review-window-panel" />
      {result.error && <div role="status">
        <ErrorNote>{result.error}</ErrorNote>
        <p>{result.data ? "保留上次读取结果，请刷新核对最新状态。" : "尚未核实风险和运行状态，可能仍有待处理事项。"}</p>
        <Button disabled={result.loading} onClick={result.refresh}>重新读取概况</Button>
      </div>}
      {result.loading && result.data && <p role="status">正在核对最新概况，保留现有记录。</p>}
      {compactOverview && exceptionCoverageIncomplete && <ErrorNote>部分风险或恢复记录不完整。请检查缺失的来源。</ErrorNote>}
      {compactOverview && (operationalActions.length > 0 || pendingOperationalReviews.length > 0 || triggered > 0 || blindMonitorCount > 0) &&
        <Card kicker="EXCEPTIONS" title="优先核对">
          {triggered > 0 && <LinkButton href="/monitors">查看触发的 {triggered} 条规则</LinkButton>}
          {blindMonitorCount > 0 && <LinkButton href="/monitors">核实缺失的监控数据</LinkButton>}
          {pendingOperationalReviews.map(item => <p key={String(item.review_item_id ?? item.source_key)}><LinkButton href={String(item.href ?? "/decision-workbench")}>{String(item.title ?? "核对待处理事项")}</LinkButton></p>)}
          {operationalActions.map(item => <p key={item.key}><LinkButton href={item.href}>{item.title}</LinkButton></p>)}
        </Card>}
      <section key={"panel-" + reviewMode} id={`review-window-panel-${reviewMode}`} role="tabpanel" aria-labelledby={`review-window-${reviewMode}`}>{reviewMode === "notes" ? <NoteDesk /> : reviewMode === "activity" ? <ActivityReview /> : reviewMode === "today" ? <TodayReview /> : <WeeklyReview />}</section>
      <Disclosure key={reviewMode} title="查看后台状态与待办" defaultOpen={!compactOverview} onToggle={setDetailsOpen}>
      {fullOverview && <>
      <DataBoundary loading={result.loading && result.data === null} error={result.data ? null : result.error}>
        <div className="workspace-controls">
          <QuickLink href="/operations">System Health and Maintenance</QuickLink>
          <QuickLink href="/monitors">Monitor Status and Runs</QuickLink>
          <QuickLink href="/agenda">Catalyst Agenda</QuickLink>
        </div>

        <div className="summary-strip">
          <div>
            <span>System</span>
            <strong>{String(health?.status ?? "—")}</strong>
          </div>
          <div>
            <span>Public Tools</span>
            <strong>{String(result.data?.capability_count ?? 0)}</strong>
          </div>
          <div>
            <span>Active Monitor</span>
            <strong>{activeMonitorItems.length}</strong>
          </div>
          <div>
            <span>Triggered Rules</span>
            <strong className={triggered ? "text-amber" : ""}>{triggered}</strong>
          </div>
          <RefreshButton onClick={result.refresh} loading={result.loading} />
        </div>

        <div className="dashboard-grid">
          <Card id="review-queue" className="span-12" kicker="SYSTEM FOLLOW-UP" title="Operations & Workflow" action={<Button size="sm" disabled={updatingQueue} onClick={() => { void updateReviewQueue(); }}>{updatingQueue ? "Updating…" : "Update Review Queue"}</Button>}>
            {queueMessage ? <p role="status">{queueMessage}</p> : null}
            {reviewCoverage?.complete === false ? <p className="card-note">Some review sources are incomplete or unavailable. Available items remain visible.</p> : null}
            {reviewCoverage?.materialization_required === true ? <p className="card-note">New follow-up items are available. Update the review queue to track them.</p> : null}
            <p className="card-note">Last observed review item: {formatDate(reviewCoverage?.materialized_at)}</p>
            {scanReceipt && <Disclosure title="Last Queue Refresh">
              <p>Source scan {String(scanReceipt.status ?? "UNAVAILABLE")} · Completed {formatDate(scanWindow?.completed_at)}</p>
              <p>Scanned through {formatDate(scanReceipt.cutoff_at)}. Sources were checked independently; this is not a single database snapshot or confirmation of user review.</p>
              {(scanReceipt.persistence as Dict | undefined)?.status === "UNAVAILABLE" && <p>This receipt is shown only for the current session because persistence was unavailable.</p>}
              <Table><thead><tr><th>Source</th><th>Scan Status</th><th>Rows</th><th>Pages</th></tr></thead><tbody>{scanSources.map(([name, source]) => <tr key={name}><td>{name.replaceAll("_", " ")}</td><td><Badge value={String(source.status ?? "UNAVAILABLE")} /></td><td>{source.status === "UNAVAILABLE" ? "Unavailable" : String(source.row_count ?? "—")}</td><td>{String(source.pages ?? "—")}</td></tr>)}</tbody></Table>
            </Disclosure>}
            {result.data?.recent_refresh_receipt_status === "UNAVAILABLE" && !scanReceipt && <p>The last queue-refresh receipt is unavailable. Available review items remain visible.</p>}
            {operationalActions.length > 0 && <div className="attention-queue" aria-label="Operational Actions">{operationalActions.map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div></Link>)}</div>}
            <Disclosure title="Workflow Details">
            {groupedInboxCount > 0 && <div className="attention-queue">{otherReviewCount > 0 ? <Link href="/decision-workbench#reviews"><Badge value="REVIEW" /><div><strong>Other Review Items</strong><span>{otherReviewCount} open or acknowledged items.</span></div></Link> : null}{notices.actionItems.filter((item) => !operationalActions.includes(item)).map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div></Link>)}</div>}
            </Disclosure>
            {notices.automaticItems.length > 0 ? (
              <div className="automatic-recovery">
                <div className="quality-section-heading"><span>Waiting for Next Evaluation</span><small>Not the Current Source Status</small></div>
                <div className="attention-queue">{notices.automaticItems.slice(0, 6).map((item) => <Link href={item.href} key={item.key}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div><span aria-hidden="true">→</span></Link>)}</div>
              </div>
            ) : null}
            <Disclosure title="Review Metrics"><div className="review-metrics" aria-label="Review Queue Lifecycle Metrics">
              <span>Open<strong>{String(Number(reviewMetrics.open_count ?? 0) + Number(reviewMetrics.acknowledged_count ?? 0))}</strong></span>
              <span>Overdue<strong>{String(reviewMetrics.overdue_count ?? 0)}</strong></span>
              <span>Oldest Current Gap<strong>{durationLabel(reviewMetrics.oldest_current_open_age_seconds)}</strong></span>
              <span>Median Acknowledge<strong>{durationLabel(reviewMetrics.median_open_to_ack_seconds)}</strong><small>n={String(reviewMetrics.acknowledgment_sample_size ?? 0)}</small></span>
              <span>Median Close<strong>{durationLabel(reviewMetrics.median_open_to_close_seconds)}</strong><small>n={String(reviewMetrics.closure_sample_size ?? 0)}</small></span>
              <span>Recurring<strong>{String(reviewMetrics.recurring_count ?? 0)}</strong></span>
            </div>
            </Disclosure>
          </Card>
          <Card
            className="span-12"
            kicker="DATA QUALITY"
            id="data-quality"
            title="Data Quality Center"
            subtitle="Freshness and completeness of persisted facts"
            action={<Badge value={String(quality?.status ?? "UNKNOWN")} />}
          >
            <div className="quality-center-grid">
              <div className="metric-pairs quality-metrics">
                <MetricTile label="Account Snapshots" value={qualityAccounts.length} detail="Latest Durable Versions" />
                <MetricTile label="Activity Coverage" value={qualityActivity.length} detail="Latest Receipt per Account" />
                <MetricTile label="Active Monitors" value={qualityMonitors.length} detail="Latest Runs, Read Only" />
                <MetricTile label="Monitor Blind Spots" value={blindMonitorCount} valueClassName={blindMonitorCount ? "text-amber" : ""} detail="Not Run / Unevaluated / Incomplete" />
                <MetricTile label="24H Provider Fallbacks" value={recentFallbacks} valueClassName={recentFallbacks ? "text-amber" : ""} detail={`${qualityRoutes.length} market/category pairs`} />
                <MetricTile label="24H Provider Failures" value={recentRouteFailures} valueClassName={recentRouteFailures ? "text-amber" : ""} detail="Secret-Safe Route Receipts" />
              </div>
              <div className="quality-issues">
                <div className="quality-section-heading">
                  <span>Current Gaps</span>
                  <small>{notices.qualityItems.length} Groups · No Upstream Requests</small>
                </div>
                {notices.qualityItems.length === 0 ? (
                  <Empty>No quality gaps found in durable evidence.</Empty>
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
                    {notices.qualityItems.length > 6 ? <small>{notices.qualityItems.length - 6} more groups are available in the full system_health machine view.</small> : null}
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
