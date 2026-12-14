import { displayCode } from "./display-code.ts";
import { monitorAnchorId } from "../components/ui";
import { monitorRunTargets } from "./monitor-runs";

type Dict = Record<string, unknown>;

export type ConsoleNotice = {
  detail: string;
  href: string;
  key: string;
  severity: string;
  title: string;
};

export type ConsoleNoticeGroups = {
  actionItems: ConsoleNotice[];
  automaticItems: ConsoleNotice[];
  qualityItems: ConsoleNotice[];
};

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function formatRunTime(value: unknown): string {
  if (!value || typeof value !== "string") return "时间未记录";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function instrumentSymbol(instrumentId: unknown): string {
  if (typeof instrumentId !== "string" || !instrumentId) return "未知目标";
  return instrumentId.split(":").at(-1) ?? instrumentId;
}

function monitorInfo(item: Dict): { id: string; name: string; status: string; symbol: string } | null {
  const monitor = (item.monitor ?? {}) as Dict;
  const id = stringValue(monitor.monitor_id);
  if (!id) return null;
  return {
    id,
    name: stringValue(monitor.name) ?? "未命名监控",
    status: String(monitor.status ?? "UNKNOWN").toUpperCase(),
    symbol: instrumentSymbol(monitor.primary_instrument_id),
  };
}

function runReason(run: Dict): string {
  const codes = [...stringList(run.error_codes), ...stringList(run.warning_codes)];
  if (codes.includes("OIL_WEEKEND_REFERENCE_UNAVAILABLE")) {
    return "本次运行中周末参考数据不可用，下次计划运行将重新评估，这并不表示数据目前不可用";
  }
  if (codes.includes("MARKET_CLOSED")) return "市场已关闭，调度器将在下一个观测窗口重新启动";
  if (codes.includes("NO_ACTIVE_MONITORS")) return "目标监控已暂停或归档";
  if (codes.includes("PROVIDER_ADMISSION_TIMEOUT")) return "服务商请求在本地队列中超时，将按下次计划重试";
  if (codes.includes("PROVIDER_RATE_LIMIT_ERROR")) return "上游服务商限制了请求速率，下次调度将重试";
  if (codes.includes("DATA_CONTRACT_ERROR")) return "上游数据格式与合约不匹配，请检查服务商路由";
  if (codes.length > 0) return `原因码： ${codes.slice(0, 2).join(" / ")}`;
  return "运行未完成，且未记录明确原因";
}

function isAutomaticRun(run: Dict): boolean {
  const codes = new Set([...stringList(run.error_codes), ...stringList(run.warning_codes)]);
  return [
    "OIL_WEEKEND_REFERENCE_UNAVAILABLE",
    "MARKET_CLOSED",
    "PROVIDER_ADMISSION_TIMEOUT",
    "PROVIDER_RATE_LIMIT_ERROR",
  ].some((code) => codes.has(code));
}

function accountProviderLabel(value: unknown): string {
  const provider = String(value ?? "account").toLowerCase();
  if (provider === "moomoo") return "Moomoo";
  if (provider === "schwab") return "Schwab";
  return provider === "account" ? provider : provider.toUpperCase();
}

function qualityIssueHref(issue: Dict): string {
  const scope = String(issue.scope ?? "");
  const subject = String(issue.subject_ref ?? "");
  if (scope === "monitor" && subject) return `/monitors#${monitorAnchorId(subject)}`;
  if (scope === "research_state" && subject) return `/research#subject-${subject}`;
  if (scope === "account_snapshot") return "/portfolio#holdings";
  if (scope === "account_activity") return "/portfolio#activity";
  if (scope === "provider_route" || scope === "persistence") return "/operations";
  return "/capabilities";
}

function recommendedActionLabel(value: unknown): string | null {
  return ({
    EVALUATE_MONITOR: "运行当前监控版本",
    INSPECT_MONITOR_RUN: "检查最新的监控观察结果和类型错误",
    SYNC_ACCOUNT_TRANSACTIONS: "明确同步账户交易",
    SYNC_ACCOUNTS: "刷新并保存账户快照",
    INSPECT_ACCOUNT_LIMITATIONS: "复核券商人的覆盖限制",
    INSPECT_PROVIDER_ROUTE: "检查最新安全密钥服务商路由的回执",
    REVIEW_RESEARCH_STATE: "复核研究标的的全生命周期",
    CHECK_LOCAL_STORAGE: "检查本地数据库及备份健康状况",
  } as Record<string, string>)[String(value ?? "")] ?? null;
}

function qualityNotice(
  issue: Dict,
  monitorItems: Dict[],
  accountProviderByRef: Map<string, string>,
  activityByRef: Map<string, Dict>,
  routeByRef: Map<string, Dict>,
  accountLabel?: (account: Dict) => string,
): ConsoleNotice {
  const code = String(issue.code ?? "DATA_QUALITY_ISSUE");
  const subject = String(issue.subject_ref ?? "");
  const monitorItem = monitorItems.find((item) => monitorInfo(item)?.id === subject);
  const monitor = monitorItem ? monitorInfo(monitorItem) : null;
  const provider = accountLabel && accountProviderByRef.has(subject)
    ? accountLabel({ account_ref: subject, provider: accountProviderByRef.get(subject) })
    : accountProviderLabel(accountProviderByRef.get(subject));
  const observedAt = formatRunTime(issue.observed_at);
  const href = qualityIssueHref(issue);

  if (code === "MONITOR_LATEST_NOT_EVALUATED" && monitorItem && monitor) {
    const quality = (monitorItem.latest_run ?? {}) as Dict;
    const states = Array.isArray(monitorItem.rule_states) ? monitorItem.rule_states : [];
    const count = states.filter(
      (value) => value && typeof value === "object" && String((value as Dict).state) === "NOT_EVALUATED",
    ).length;
    const reason = stringList(quality.warning_codes).includes("OIL_WEEKEND_REFERENCE_UNAVAILABLE")
      ? "周末参考仅在本次运行中不可用，下一次计划运行将重新评估"
      : "最新运行包含未评估的规则，请检查事实时效性及服务商回执";
    return {
      key: `quality-${code}-${subject}`,
      severity: "WAITING",
      title: `${monitor.symbol} · ${monitor.name}`,
      detail: `${observedAt} 次运行 · ${count || "some"} 规则未评估 · ${reason}`,
      href,
    };
  }

  if (code === "MONITOR_CURRENT_VERSION_NEVER_EVALUATED" && monitor) {
    return {
      key: `quality-${code}-${subject}`,
      severity: "ATTENTION",
      title: `${monitor.symbol} · ${monitor.name}`,
      detail: `当前版本${String(((monitorItem?.monitor ?? {}) as Dict).version ?? "—")} 尚未运行，执行一次监控运行`,
      href,
    };
  }

  if (code === "ACCOUNT_SNAPSHOT_DEGRADED") {
    return {
      key: `quality-${code}-${subject}`,
      severity: "LIMITATION",
      title: `${provider} 账户快照存在数据限制`,
      detail: `${observedAt} 快照 · 估值信息可用，详情请参见账户数据质量说明中的限制`,
      href,
    };
  }

  if (code === "ACCOUNT_PRICE_TIME_INCOMPLETE") {
    return {
      key: `quality-${code}-${subject}`,
      severity: "LIMITATION",
      title: `${provider} 持仓价格缺少券商原生时间戳`,
      detail: `${observedAt} 快照 · 这是 API 覆盖范围披露，无需用户操作`,
      href,
    };
  }

  if (code === "ACCOUNT_ACTIVITY_COVERAGE_INCOMPLETE") {
    const receipt = activityByRef.get(subject) ?? {};
    const gaps = stringList(receipt.gap_codes);
    const gapText = gaps.includes("ACCOUNT_SNAPSHOTS_UNAVAILABLE")
      ? "所选时间窗口内无账户快照可供核对"
      : "部分活动类别或费用尚未完全可用";
    return {
      key: `quality-${code}-${subject}`,
      severity: "LIMITATION",
      title: `${provider} 账户活动覆盖不完整`,
      detail: `${formatRunTime(receipt.fetched_at ?? issue.observed_at)} 份回执 · ${gapText}，无需用户输入数据`,
      href,
    };
  }

  if (code === "PROVIDER_ROUTE_FAILURES_RECENT") {
    const route = routeByRef.get(subject) ?? {};
    return {
      key: `quality-${code}-${subject}`,
      severity: "OBSERVE",
      title: `${subject || "服务商"} 过去24小时内有未收到回执`,
      detail: `${String(route.failure_count ?? "some")} / ${String(route.execution_count ?? "—")} 失败 · 最新记录 ${formatRunTime(route.latest_at ?? issue.observed_at)} · ${String(route.latest_error_code ?? "原因未记录")}`,
      href,
    };
  }

  return {
    key: `quality-${code}-${subject}`,
    severity: String(issue.severity ?? "ATTENTION").toUpperCase(),
    title: displayCode(code),
    detail: `${observedAt} · ${String(issue.detail ?? "查看详情")}`,
    href,
  };
}

function dedupeQuality(items: ConsoleNotice[]): ConsoleNotice[] {
  const grouped = new Map<string, ConsoleNotice & { count: number }>();
  for (const item of items) {
    const key = `${item.severity}:${item.title}`;
    const current = grouped.get(key);
    if (current) {
      current.count += 1;
      continue;
    }
    grouped.set(key, { ...item, count: 1 });
  }
  return [...grouped.values()].map(({ count, ...item }) => ({
    ...item,
    title: count > 1 ? `${item.title} · ${count} 个账户` : item.title,
  }));
}

export function buildConsoleNotices({
  monitorItems,
  runs,
  researchAttention,
  workflowAttention = [],
  notifications,
  qualityIssues,
  qualityAccounts,
  qualityActivity,
  qualityRoutes,
  accountLabel,
}: {
  accountLabel?: (account: Dict) => string;
  monitorItems: Dict[];
  notifications?: Dict;
  qualityAccounts: Dict[];
  qualityActivity: Dict[];
  qualityIssues: Dict[];
  qualityRoutes: Dict[];
  researchAttention: Dict[];
  runs: Dict[];
  workflowAttention?: Dict[];
}): ConsoleNoticeGroups {
  const actionItems: ConsoleNotice[] = workflowAttention.map((item) => ({
    key: String(item.key ?? `workflow-${String(item.source_ref ?? "unknown")}`),
    severity: String(item.severity ?? "ATTENTION").toUpperCase(),
    title: String(item.title ?? "需进行工作流复核"),
    detail: String(item.detail ?? "检查关联的持久工作流状态"),
    href: String(item.href ?? "/"),
  }));
  actionItems.push(...researchAttention.map((item) => ({
    key: `research-${String(item.subject_id)}`,
    severity: "ATTENTION",
    title: `${String(item.title ?? "研究标的")} · ${String(item.pending_count)} 待复核的候选人`,
    detail: "确认、拒绝或撤回所提议的变更",
    href: `/research#subject-${String(item.subject_id)}`,
  })));
  const automaticItems: ConsoleNotice[] = [];

  const activeLatestRunByMonitor = new Map<string, string>();
  for (const item of monitorItems) {
    const monitor = monitorInfo(item);
    if (!monitor || monitor.status !== "ACTIVE") continue;
    const runId = stringValue(((item.latest_run ?? {}) as Dict).run_id);
    if (runId) activeLatestRunByMonitor.set(monitor.id, runId);
    const judgment = (item.latest_judgment ?? {}) as Dict;
    if (String(judgment.status ?? "").toUpperCase() === "FAILED") {
      const codes = stringList(judgment.error_codes);
      automaticItems.push({
        key: `judgment-${monitor.id}-${String(judgment.judgment_id ?? "latest")}`,
        severity: "WAITING",
        title: `${monitor.symbol} · 综合判断不可用`,
        detail: `确定性规则依然有效，下一次实质性评估将重新尝试${codes.length ? ` · ${codes.slice(0, 2).join(" / ")}` : ""}`,
        href: `/monitors#${monitorAnchorId(monitor.id)}`,
      });
    }
  }

  for (const run of runs) {
    const status = String(run.status ?? "UNKNOWN").toUpperCase();
    if (["SUCCEEDED", "SKIPPED"].includes(status)) continue;
    const runId = stringValue(run.run_id);
    if (!runId) continue;
    const targets = monitorRunTargets(run, monitorItems).filter(
      (target) => activeLatestRunByMonitor.get(target.monitorId) === runId,
    );
    for (const target of targets) {
      const item = monitorItems.find((candidate) => monitorInfo(candidate)?.id === target.monitorId);
      const info = item ? monitorInfo(item) : null;
      if (!info) continue;
      const notice: ConsoleNotice = {
        key: `run-${runId}-${target.monitorId}`,
        severity: isAutomaticRun(run) ? "WAITING" : status === "FAILED" ? "ERROR" : "ATTENTION",
        title: `${info.symbol} · ${info.name}`,
        detail: `${formatRunTime(run.completed_at ?? run.started_at)} 次运行 ${status === "FAILED" ? "failed" : "部分完成"} · ${runReason(run)}`,
        href: `/monitors#${monitorAnchorId(target.monitorId)}`,
      };
      (isAutomaticRun(run) ? automaticItems : actionItems).push(notice);
    }
  }

  if (Number(notifications?.dead_letter ?? 0) > 0) {
    actionItems.push({
      key: "outbox-dead",
      severity: "ERROR",
      title: `${String(notifications?.dead_letter)} 通知交付失败`,
      detail: "检查通知配置和交付回执",
      href: "/operations",
    });
  }

  const accountProviderByRef = new Map(
    qualityAccounts.map((item) => [String(item.account_ref), String(item.provider)]),
  );
  const activityByRef = new Map(qualityActivity.map((item) => [String(item.account_ref), item]));
  const routeByRef = new Map(
    qualityRoutes.map((item) => [`${String(item.market)}:${String(item.category)}`, item]),
  );
  const seenMonitorRun = new Set([
    ...actionItems.filter((item) => item.href.startsWith("/monitors#")).map((item) => item.href),
    ...automaticItems.filter((item) => item.href.startsWith("/monitors#")).map((item) => item.href),
  ]);
  const qualityNotices = qualityIssues
    .map((issue) => {
      const notice = qualityNotice(issue, monitorItems, accountProviderByRef, activityByRef, routeByRef, accountLabel);
      const next = recommendedActionLabel(issue.recommended_action_code);
      return next ? { ...notice, detail: `${notice.detail} · 下一步： ${next}` } : notice;
    })
    .filter((item) => !(item.href.startsWith("/monitors#") && seenMonitorRun.has(item.href)));

  for (const item of qualityNotices) {
    if (item.severity === "ATTENTION" || item.severity === "ERROR") actionItems.push(item);
    else if (item.severity === "WAITING") automaticItems.push(item);
  }

  return {
    actionItems,
    automaticItems,
    qualityItems: dedupeQuality(
      qualityNotices.filter((item) => !["ATTENTION", "ERROR", "WAITING"].includes(item.severity)),
    ),
  };
}
