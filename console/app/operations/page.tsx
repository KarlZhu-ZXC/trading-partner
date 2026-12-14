"use client";

import { displayCode } from "../lib/display-code";
import { HealthSummary } from "./health-summary";
import { ObservationRefreshStatus } from "../components/observation-refresh-status";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ConsoleShell } from "../components/console-shell";
import { ConfirmationDialog, Disclosure, ErrorNote, ActionButton, Badge, Card, DataBoundary, MetricTile, PageActionMenu, displayJson, formatBytes, formatDate,
  Button,
  DescriptionList,
  Table,
} from "../components/ui";
import { envelopeData, listOf, postApi, useApi } from "../lib/api";

type Dict = Record<string, unknown>;
type ConfirmationState = { title: string; description: string; confirmLabel?: string; tone?: "default" | "warning"; onConfirm: () => void };

const oauthFailureReasons: Record<string, string> = {
  SCHWAB_OAUTH_BROWSER_OPEN_FAILED: "无法打开授权浏览器。",
  SCHWAB_OAUTH_FLOW_CANCELLED: "授权流程已被取消。",
  SCHWAB_OAUTH_DEPENDENCY_UNAVAILABLE: "必需的授权依赖关系不可用。",
  SCHWAB_OAUTH_PROXY_FAILED: "授权代理连接失败。",
  SCHWAB_OAUTH_NETWORK_TIMEOUT: "授权网络请求超时。",
  SCHWAB_OAUTH_NETWORK_FAILED: "授权网络请求失败。",
  SCHWAB_OAUTH_LOCAL_PERMISSION_DENIED: "本地授权文件操作被拒绝。",
  SCHWAB_OAUTH_LOCAL_IO_FAILED: "本地授权文件操作失败。",
  SCHWAB_OAUTH_CALLBACK_TIMEOUT: "五分钟内未收到本地回调。",
  SCHWAB_OAUTH_CALLBACK_SERVER_EXITED: "本地回调服务器在授权完成前已停止。",
  SCHWAB_OAUTH_STATE_MISMATCH: "该回调未匹配此授权流程。它可能属于一个旧的标签页。",
  SCHWAB_OAUTH_CODE_REJECTED: "Schwab 拒绝了授权码。它可能已过期或已被使用。",
  SCHWAB_OAUTH_CLIENT_REJECTED: "Schwab 拒绝了配置的应用程序凭据或授权。",
  SCHWAB_OAUTH_ACCESS_DENIED: "Schwab 授权被拒绝。",
  SCHWAB_OAUTH_CODE_MISSING: "回调未包含授权码。",
  SCHWAB_OAUTH_PROVIDER_REJECTED: "Schwab 拒绝了授权请求。",
};

function durationLabel(value: unknown): string {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400) return `${(seconds / 3_600).toFixed(1)}h`;
  return `${(seconds / 86_400).toFixed(1)}d`;
}

export default function OperationsPage() {
  const result = useApi<Dict>("/api/operations?include_backups=false");
  const oauthResult = useApi<Dict>("/api/schwab/oauth");
  const [readBackups, setReadBackups] = useState(false);
  const backupResult = useApi<Dict>("/api/maintenance/backups", { enabled: readBackups });
  const backupInventory = envelopeData<Dict>(backupResult.data);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<unknown>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationState | null>(null);
  const identity = result.data?.runtime_identity as Dict | undefined;
  const sync = result.data?.post_market_sync as Dict | undefined;
  const oauthFlow = oauthResult.data?.flow as Dict | undefined;
  const oauth = (oauthResult.data?.token_health as Dict | undefined)
    ?? (sync?.schwab_oauth as Dict | undefined);
  const oauthHealthState = oauth?.state;
  const oauthFlowState = String(oauthFlow?.state ?? "IDLE");
  const oauthConfigured = oauthResult.data?.configured !== false;
  const oauthRetryRequiresConfirmation = oauthFlow?.retry_requires_confirmation === true;
  const notification = result.data?.notifications as Dict | undefined;
  const maintenance = result.data?.maintenance as Dict | undefined;
  const observationReviews = result.data?.observation_review_metrics as Dict | undefined;
  const tableCounts = listOf<Dict>(maintenance, "table_counts");
  const retention = listOf<Dict>(maintenance, "retention_rules");
  const health = envelopeData<Dict>(result.data?.health);
  const healthComponents = Object.entries((health?.components as Dict | undefined) ?? {});
  const quality = health?.data_quality as Dict | undefined;
  const providerRoutes = listOf<Dict>(quality, "provider_routes");
  const monitorDashboard = envelopeData<Dict>(result.data?.monitor_dashboard);
  const monitorSchedules = listOf<Dict>(monitorDashboard, "items")
    .map((item) => ({ monitor: (item.monitor ?? {}) as Dict, item }))
    .sort((left, right) => String(left.item.next_due_at ?? "").localeCompare(String(right.item.next_due_at ?? "")));
  const syncReceipts = listOf<Dict>(result.data, "sync_receipts");
  const outboxEntries = listOf<Dict>(result.data, "outbox_entries");

  useEffect(() => {
    if (oauthFlowState !== "ACTIVE") return;
    const timer = window.setInterval(oauthResult.refresh, 1000);
    return () => window.clearInterval(timer);
  }, [oauthFlowState, oauthResult.refresh]);

  async function executeAction(action: string) {
    setBusy(action);
    setActionError(null);
    try {
      const value = await postApi<unknown>("/api/actions/run", {
        action,
        confirmation: action,
        retention_days: 30,
      });
      setActionResult(value);
      result.refresh();
      if (action === "database_backup" && readBackups) backupResult.refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  function runAction(action: string, warning?: string) {
    if (warning) {
      setConfirmation({
        title: "确认操作",
        description: warning,
        confirmLabel: "运行操作",
        tone: action.includes("prune_apply") ? "warning" : "default",
        onConfirm: () => { setConfirmation(null); void executeAction(action); },
      });
      return;
    }
    void executeAction(action);
  }

  async function executeSchwabReauthorization(confirmRetryAfterFailure = false) {
    const action = confirmRetryAfterFailure
      ? "schwab_oauth_renew_confirmed"
      : "schwab_oauth_renew";
    setBusy(action);
    setActionError(null);
    try {
      const value = await postApi<unknown>("/api/actions/run", {
        action,
        confirmation: action,
      });
      setActionResult(value);
      oauthResult.refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "无法启动 Schwab 重授权");
      oauthResult.refresh();
    } finally {
      setBusy(null);
    }
  }

  function startSchwabReauthorization(confirmRetryAfterFailure = false) {
    const warning = confirmRetryAfterFailure
      ? "确认之前 Schwab 的授权标签页已关闭。将创建一个新的 OAuth 状态和浏览器标签页。继续吗？"
      : "将打开一个新的 Schwab 授权标签页，项目将等待最多五分钟的本地回调。仅使用新打开的标签页。继续？";
    setConfirmation({
      title: "确认 Schwab 重新授权",
      description: warning,
      confirmLabel: "打开授权",
      onConfirm: () => { setConfirmation(null); void executeSchwabReauthorization(confirmRetryAfterFailure); },
    });
  }

  const oauthHealthLabel = oauthHealthState === "EXPIRING"
    ? "尽快重新授权"
    : oauthHealthState === "REAUTH_REQUIRED" || oauth?.action_required
      ? "操作必要"
      : "无需操作";
  const oauthFlowMessage = oauthFlowState === "ACTIVE"
    ? "等待 Schwab 的回调。在运行 Trading Partner 的 Mac 上检查默认浏览器，授权页面可能在另一个窗口中。不要启动新的流程。"
    : oauthFlowState === "SUCCEEDED"
      ? oauthHealthState === "REAUTH_REQUIRED"
        ? "Schwab 需重新授权才能恢复 API 访问。"
        : "上一次重新授权完成成功。"
      : oauthFlowState === "FAILED" || oauthFlowState === "INTERRUPTED"
        ? `${oauthFailureReasons[String(oauthFlow?.message_code ?? "")] ?? "前次授权未完成，未记录具体失败原因。"} 仅收到回调并不表示新代币已被存储。开始新流程前必须关闭旧标签页。`
        : "手动启动将创建一个指定的授权流程。";

  return (
    <ConsoleShell active="operations" pageActions={<PageActionMenu ariaLabel="系统页操作" items={[
      { id: "refresh", label: result.loading ? "刷新中…" : "刷新", description: "重新加载本地运营状态", icon: <RefreshCw aria-hidden="true" className={result.loading ? "spin" : undefined} />, disabled: result.loading, onSelect: () => { result.refresh(); oauthResult.refresh(); } },
    ]} />}>
      <ObservationRefreshStatus />
      <DataBoundary loading={result.loading} error={result.error}>
        <HealthSummary data={result.data} inventory={backupInventory} requested={readBackups}
          loading={backupResult.loading} error={backupResult.error} />
        <Card kicker="运行时" title="构建与数据库身份">
          <p className="card-note">来源和构建标识符描述了当前磁盘上的文件。未提交的更改会明确标注，它们并不能证明已运行的进程已加载了哪些编辑。</p>
          <DescriptionList columns={3} items={[
            { label: "应用", value: String(identity?.application_version ?? "不可用") },
            { label: "来源版本", value: String(identity?.git_revision ?? "不可用"), detail: identity?.git_dirty === true ? "未提交的更改" : identity?.git_dirty === false ? "清理工作树" : "工作树不可用" },
            { label: "控制台构建", value: String(identity?.next_build_id ?? "不可用") },
            { label: "数据库修订", value: listOf<string>(identity, "schema_actual_heads").join(" · ") || "不可用" },
            { label: "预期修订", value: String(identity?.schema_expected_head ?? "不可用") },
            { label: "兼容性", value: <Badge value={identity?.schema_compatible === true ? "COMPATIBLE" : identity?.schema_compatible === false ? "INCOMPATIBLE" : "UNKNOWN"} /> },
          ]} />
        </Card>
        <Card className="action-console" kicker="运营" title="常用操作">
          <div className="action-grid">
            <div><strong>监控与同步</strong><span>仅运行应执行的内容，不强制重复运行。</span><div><ActionButton onClick={() => runAction("monitor_run_due")} busy={busy === "monitor_run_due"}>运行待监控任务</ActionButton><ActionButton onClick={() => runAction("post_market_sync_due", "此操作连接到配置的美国账户和监控列表来源。是否运行盘后同步？")} busy={busy === "post_market_sync_due"}>运行盘后同步</ActionButton><ActionButton onClick={() => runAction("post_market_sync_catch_up", "此操作将重新运行最新美国市场时段，但未收到成功回执。是否继续？")} busy={busy === "post_market_sync_catch_up"}>追上最新会话</ActionButton></div></div>
            <div><strong>通知</strong><span>该测试会发送真实 Telegram 消息，仅因出站记录触发进程刷新。</span><div><ActionButton onClick={() => runAction("notification_test", "是否向配置的 Telegram 目标发送测试消息？")} busy={busy === "notification_test"}>发送测试消息</ActionButton><ActionButton onClick={() => runAction("notification_flush")} busy={busy === "notification_flush"}>发送待处理通知</ActionButton></div></div>
            <div><strong>数据保护</strong><span>备份仅限所有者访问，应用前可预览缓存清理。</span><div><ActionButton onClick={() => runAction("database_backup")} busy={busy === "database_backup"}>创建数据库备份</ActionButton><ActionButton onClick={() => runAction("cache_prune_preview")} busy={busy === "cache_prune_preview"}>预览30天缓存清理</ActionButton><ActionButton tone="warning" onClick={() => runAction("cache_prune_apply", "此操作将删除超过30天的过期服务商/Reddit 缓存。研究、监控及账户历史不受影响。继续吗？")} busy={busy === "cache_prune_apply"}>应用缓存修剪</ActionButton></div></div>
          </div>
          <ErrorNote>{actionError}</ErrorNote>
          {actionResult !== null && <div className="action-result"><div className="result-head"><span>最新操作回执</span><Button type="button" onClick={() => setActionResult(null)}>清除</Button></div><pre>{displayJson(actionResult)}</pre></div>}
        </Card>
        <div className="dashboard-grid">
          <Card className="span-6" kicker="盘后同步" title="盘后同步">
            <div className="operation-hero"><Badge value={String(sync?.health ?? "—")} /><strong>{String(sync?.run_status ?? "无回执")}</strong><span>{String(sync?.receipt_session_date ?? "—")}</span></div>
            <dl className="detail-list"><div><dt>账户</dt><dd>{String(sync?.portfolio_status ?? "—")}</dd></div><div><dt>自选列表</dt><dd>{String(sync?.watchlist_status ?? "—")}</dd></div><div><dt>尝试次数</dt><dd>{String(sync?.attempt_count ?? 0)}</dd></div><div><dt>计划时间</dt><dd>{formatDate(sync?.expected_scheduled_for)}</dd></div></dl>
          </Card>
          <Card className="span-3" kicker="Schwab 授权" title="授权健康状态">
            <div className="operation-hero compact"><Badge value={String(oauthHealthState ?? "—")} /><strong>{oauthHealthLabel}</strong><span>重新授权由 {formatDate(oauth?.reauthorization_due_at)}</span></div>
            <div className="oauth-control">
              <div><span>授权流程</span><Badge value={oauthConfigured ? oauthFlowState : "未配置"} /></div>
              <p>{oauthFlowMessage}</p>
              {oauthRetryRequiresConfirmation ? (
                <ActionButton
                  tone="warning"
                  onClick={() => startSchwabReauthorization(true)}
                  busy={busy === "schwab_oauth_renew_confirmed"}
                >
                  关闭旧标签页后重新授权
                </ActionButton>
              ) : (
                <ActionButton
                  onClick={() => startSchwabReauthorization(false)}
                  busy={busy === "schwab_oauth_renew" || oauthFlowState === "ACTIVE"}
                  busyLabel={oauthFlowState === "ACTIVE" ? "等待回调…" : "正在打开授权页面…"}
                >
                  手动重新授权
                </ActionButton>
              )}
            </div>
          </Card>
          <Card className="span-3" kicker="OUTBOX" title="Telegram 通知">
            <div className="operation-hero compact"><Badge value={notification?.configured === true ? Number(notification.dead_letter) > 0 ? "ATTENTION" : "CONFIGURED" : notification?.configured === false ? "未配置" : "UNKNOWN"} /><strong>{String(notification?.pending ?? "—")} 待处理</strong><span>{String(notification?.delivered ?? "—")} 已交付 · {String(notification?.dead_letter ?? "—")} 投递失败</span></div>
          </Card>
          <Card className="span-12" kicker="投资判断输入" title="观察复核健康状况">
            <div className="metric-pairs"><MetricTile label="待处理" value={String(observationReviews?.pending ?? "—")} detail={<>最旧 {durationLabel(observationReviews?.oldest_unresolved_age_seconds)}</>} /><MetricTile label="已暂缓" value={String(observationReviews?.deferred ?? "—")} detail="Explicitly postponed" /><MetricTile label="已采纳" value={String(observationReviews?.adopted ?? "—")} detail="Confirmed Decisions" /><MetricTile label="无操作" value={String(observationReviews?.no_action ?? "—")} detail="Confirmed Decisions" /><MetricTile label="精确溯源" value={`${String(observationReviews?.terminal_with_exact_decision ?? "—")} / ${typeof observationReviews?.adopted === "number" && typeof observationReviews?.no_action === "number" ? observationReviews.adopted + observationReviews.no_action : "—"}`} detail={observationReviews?.truncated === true ? "有界读取" : observationReviews?.truncated === false ? "完成本地读取" : "覆盖范围未知"} /></div>
          </Card>
          <Card className="span-4" kicker="数据库" title="本地数据">
            <div className="big-number">{formatBytes(maintenance?.database_bytes)}</div><p className="mono muted">{String(maintenance?.database_filename ?? "—")}</p>
            <dl className="detail-list"><div><dt>表格</dt><dd>{tableCounts.length}</dd></div><div><dt>服务商缓存</dt><dd>{String(maintenance?.provider_cache_total ?? 0)}</dd></div><div><dt>已过期</dt><dd>{String(maintenance?.provider_cache_expired ?? 0)}</dd></div></dl>
          </Card>
          <Card className="span-4" kicker="备份与制品" title="数据保护" action={
            <ActionButton busy={readBackups && backupResult.loading} onClick={() => {
              if (readBackups) backupResult.refresh();
              else setReadBackups(true);
            }}>读取备份库存</ActionButton>
          }>
            {readBackups && backupResult.loading ? <p role="status">正在读取备份库存…</p>
              : readBackups && backupResult.error ? <ErrorNote>备用库存不可用，请重试。</ErrorNote>
              : readBackups && backupInventory ? <div className="metric-pairs single">
                <MetricTile label="SQLite 备份" value={String(backupInventory.backup_files)} detail={<>最新 {formatDate(backupInventory.latest_backup_at)}</>} />
              </div> : null}
            <code className="command-block">uv run trading-partner-maintenance backup</code>
          </Card>
          <Card className="span-4" kicker="持仓管理" title="保留策略">
            <div className="retention-list">{retention.map((rule) => <div key={String(rule.area)}><span>{String(rule.area)}</span><strong>{String(rule.policy).replaceAll("_", " ")}</strong><small>{rule.days ? `${String(rule.days)} 天` : "从未自动删除"}</small></div>)}</div>
          </Card>
          <Card className="span-12" kicker="表格库存" title="已存数据量" action={<Badge value={`${tableCounts.length} TABLES`} />}>
            <Disclosure title="查看表级行数" variant="compact"><div className="table-inventory">{tableCounts.map((item) => <div key={String(item.table)}><span className="mono">{String(item.table)}</span><strong>{String(item.rows)}</strong></div>)}</div></Disclosure>
          </Card>
          <Card className="span-12" kicker="同步回执" title="盘后同步历史">
            <div className="table-wrap"><Table><thead><tr><th>会话</th><th>已完成</th><th>账户</th><th>自选列表</th><th>快照</th><th>尝试次数</th><th>错误</th><th>状态</th></tr></thead><tbody>{syncReceipts.map((receipt) => <tr key={String(receipt.run_id)}><td><strong>{String(receipt.market_session_date)}</strong><small className="mono">{String(receipt.run_id)}</small></td><td>{formatDate(receipt.completed_at)}</td><td>{displayCode(String(receipt.portfolio_status))}</td><td>{displayCode(String(receipt.watchlist_status))}</td><td>{String(receipt.account_snapshot_count ?? 0)}</td><td>{String(receipt.attempt_count ?? 0)}</td><td className="mono">{listOf<string>(receipt, "error_codes").join(" · ") || "—"}</td><td><Badge value={String(receipt.status)} /></td></tr>)}</tbody></Table></div>
          </Card>
          <Card className="span-12" kicker="待发箱交付" title="通知投递及死信队列">
            <p className="card-note">仅显示标题、来源和交付元数据，以避免泄露消息内容或授权注释。</p>
            <div className="table-wrap"><Table><thead><tr><th>通知</th><th>来源</th><th>已创建</th><th>最后一次尝试/已送达</th><th>尝试次数</th><th>错误</th><th>状态</th></tr></thead><tbody>{outboxEntries.map((entry) => <tr key={String(entry.notification_id)}><td><strong>{String(entry.title)}</strong><small className="mono">{String(entry.notification_id)}</small></td><td><strong>{displayCode(String(entry.source_type))}</strong><small className="mono">{String(entry.source_id)}</small></td><td>{formatDate(entry.created_at)}</td><td>{formatDate(entry.delivered_at ?? entry.last_attempt_at)}</td><td>{String(entry.attempt_count ?? 0)}</td><td className="mono">{String(entry.last_error_code ?? "—")}</td><td><Badge value={String(entry.status)} /></td></tr>)}</tbody></Table></div>
          </Card>
          <Card className="span-6" kicker="调度器" title="监控计划及下次到期时间" action={<Badge value={!Array.isArray(monitorDashboard?.items) || maintenance?.monitor_scheduler_loaded == null ? "UNKNOWN" : !maintenance.monitor_scheduler_loaded || monitorSchedules.some(({ item }) => item.schedule_health !== "OK") ? "ATTENTION" : "READY"} />}>
            <p className="card-note">此显示为定义级别的时间安排健康状况及下次到期时间。launchd 安装仍为明确的本地命令，页面加载不会更改系统配置。</p>
            <dl className="detail-list"><div><dt>启动配置文件</dt><dd><Badge value={maintenance?.monitor_scheduler_plist_present === true ? "INSTALLED" : maintenance?.monitor_scheduler_plist_present === false ? "MISSING" : "UNKNOWN"} /></dd></div><div><dt>launchd 已加载</dt><dd><Badge value={maintenance?.monitor_scheduler_loaded === true ? "LOADED" : maintenance?.monitor_scheduler_loaded === false ? "未加载" : "UNKNOWN"} /></dd></div><div><dt>最近退出</dt><dd>{String(maintenance?.monitor_scheduler_last_exit_code ?? "—")}</dd></div></dl>
            <div className="operations-detail-list">{!Array.isArray(monitorDashboard?.items) ? <span className="muted">监控状态不可用。</span> : monitorSchedules.length === 0 ? <span className="muted">无活跃监控。</span> : monitorSchedules.map(({ monitor, item }) => <div key={String(monitor.monitor_id)}><div><strong>{String(monitor.name ?? "未命名监控")}</strong><small className="mono">{String(monitor.primary_instrument_id ?? "portfolio")}</small></div><div><Badge value={String(item.schedule_health ?? "UNKNOWN")} /><small>下一页 {formatDate(item.next_due_at)}</small></div></div>)}</div>
            <code className="command-block">uv run trading-partner-monitor-scheduler status</code>
            <code className="command-block">uv run trading-partner-monitor-scheduler install</code>
          </Card>
          <Card className="span-6" kicker="配置就绪" title="组件就绪矩阵" action={<Badge value={String(health?.status ?? "UNKNOWN")} />}>
            <p className="card-note">配置表示仅配置就绪，只有标记为 live_probe 的检查代表实际可达性。</p>
            <div className="configuration-matrix">{healthComponents.map(([name, raw]) => { const component = raw as Dict; return <div key={name}><strong>{name.replaceAll("_", " ")}</strong><Badge value={String(component.state ?? "UNKNOWN")} /><span>{String(component.check_kind ?? "configuration")}</span><small>{String(component.detail ?? component.message ?? "—")}</small></div>; })}</div>
          </Card>
          <Card className="span-12" kicker="服务商路由 · 近24小时" title="路由与准入结果">
            <div className="provider-route-table table-wrap"><Table><thead><tr><th>市场/分类</th><th>最新</th><th>已选</th><th>调用次数</th><th>备用方案</th><th>失败记录</th><th>最新错误</th></tr></thead><tbody>{providerRoutes.length === 0 ? <tr><td colSpan={7}>过去24小时内无持久服务商路由回执。</td></tr> : providerRoutes.map((route) => <tr key={`${String(route.market)}-${String(route.category)}`}><td><strong>{String(route.market)}</strong><small>{String(route.category)}</small></td><td>{formatDate(route.latest_at)}</td><td>{String(route.latest_selected_vendor ?? "—")}</td><td>{String(route.execution_count ?? 0)}</td><td className={Number(route.fallback_count ?? 0) > 0 ? "text-amber" : ""}>{String(route.fallback_count ?? 0)}</td><td className={Number(route.failure_count ?? 0) > 0 ? "text-red" : ""}>{String(route.failure_count ?? 0)}</td><td className="mono">{String(route.latest_error_code ?? "—")}</td></tr>)}</tbody></Table></div>
            {quality?.provider_route_window_truncated === true && <p className="card-note text-amber">持久读取限制已达到，此视图并非完整历史记录。</p>}
          </Card>
        </div>
        <ConfirmationDialog
          open={confirmation !== null}
          title={confirmation?.title ?? "确认操作"}
          description={confirmation?.description}
          confirmLabel={confirmation?.confirmLabel}
          tone={confirmation?.tone}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => confirmation?.onConfirm()}
        />
      </DataBoundary>
    </ConsoleShell>
  );
}
