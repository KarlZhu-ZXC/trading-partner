"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Play, Plus, RefreshCw } from "lucide-react";
import { ConsoleShell } from "../components/console-shell";
import { EntityBrowser } from "../components/entity-browser";
import { ActionGroup, ConfirmationDialog, Disclosure, ErrorNote, ActionButton, Badge, Card, DataBoundary, Empty, HorizontalTabs, PageActionMenu, displayJson, formatDate, formatDecimal, monitorAnchorId, shortId,
  Button,
  Input,
  LinkButton,
  Paginator,
  SelectableRow,
} from "../components/ui";
import { envelopeData, listOf, postApi, useApi } from "../lib/api";
import { monitorRunPresentation } from "../lib/monitor-runs";
import { useAgentPageContext } from "../lib/agent-page-context";
import { MonitorEditor } from "./monitor-editor";
import { BoundPlanReview } from "./bound-plan-review";
import { monitorPlanBinding } from "../lib/monitor-bound-plan";

type Dict = Record<string, unknown>;
type ConfirmationState = { title: string; description: string; confirmLabel?: string; tone?: "default" | "warning"; onConfirm: () => void };
type MonitorPriceObservation = {
  kind: "available" | "unavailable" | "mixed";
  value: unknown;
  factAsOf: unknown;
  extendedHours: boolean;
};

const MONITOR_STATUSES = ["ALL", "ACTIVE", "PAUSED", "ARCHIVED"] as const;
const MONITOR_PAGE_SIZE = {
  initial: 6,
  getSize: (width: number) => width <= 700 ? 1 : width <= 1050 ? 4 : 6,
  target: "viewport" as const,
};
const MONITOR_MODULES = [
  { id: "overview", label: "概览" },
  { id: "rules", label: "规则" },
  { id: "runs", label: "运行历史" },
  { id: "events", label: "事件" },
] as const;
type MonitorModule = (typeof MONITOR_MODULES)[number]["id"];

function compactMonitorRule(rule: Dict): Dict {
  const allowed = [
    "rule_code",
    "description",
    "rule_type",
    "severity",
    "instrument_id",
    "price_threshold",
    "risk_status_threshold",
    "max_fact_age_seconds",
    "fact_type",
    "metric_key",
    "comparator",
    "numeric_threshold",
    "recovery_threshold",
    "technical_interval",
    "event_after",
  ];
  return Object.fromEntries(
    allowed
      .filter((key) => rule[key] !== null && rule[key] !== undefined)
      .map((key) => [key, rule[key]]),
  );
}

function lifecycleUpdateRequest(monitor: Dict, status: "ACTIVE" | "PAUSED"): Dict {
  const optional = (key: string, outputKey = key) => (
    monitor[key] === null || monitor[key] === undefined
      ? {}
      : { [outputKey]: monitor[key] }
  );
  return {
    operation: "update",
    monitor_id: monitor.monitor_id,
    expected_version: monitor.version,
    name: monitor.name,
    cadence: monitor.cadence,
    status,
    rules: listOf<Dict>(monitor, "rules").map(compactMonitorRule),
    confirmed_by: "user",
    idempotency_key: `console-monitor-${status.toLowerCase()}-${String(monitor.monitor_id)}-v${String(monitor.version)}`,
    ...optional("primary_instrument_id"),
    ...optional("subject_id", "case_id"),
    ...optional("trade_plan_id"),
    ...optional("trade_plan_version"),
    ...optional("interval_minutes"),
    ...optional("valid_until"),
    ...optional("judgment_policy"),
  };
}

function MonitorFlipSurface({
  flipped,
  front,
  back,
}: {
  flipped: boolean;
  front: ReactNode;
  back: ReactNode;
}) {
  const frontRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    const activeFace = flipped ? backRef.current : frontRef.current;
    if (!activeFace) return;
    const measure = () => setHeight(activeFace.scrollHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(activeFace);
    return () => observer.disconnect();
  }, [flipped]);

  return (
    <div
      className={`monitor-flip-surface${flipped ? " is-editing" : ""}`}
      style={height === undefined ? undefined : { height }}
    >
      <div className="monitor-flip-face monitor-flip-front" ref={frontRef} aria-hidden={flipped} inert={flipped}>
        {front}
      </div>
      <div className="monitor-flip-face monitor-flip-back" ref={backRef} aria-hidden={!flipped} inert={!flipped}>
        {back}
      </div>
    </div>
  );
}

function isPriceRule(rule: Dict): boolean {
  return ["PRICE_ABOVE", "PRICE_BELOW"].includes(String(rule.rule_type ?? ""))
    || String(rule.fact_type ?? "") === "PRICE";
}

function judgmentQuantityLabel(judgment: Dict): string {
  const minimum = Number(judgment.quantity_min ?? 0);
  const maximum = Number(judgment.quantity_max ?? 0);
  if (minimum === 0 && maximum === 0) return "0 股 · 等待中";
  if (minimum === maximum) return `${minimum} 股`;
  return `${minimum}–${maximum} 股`;
}

function judgmentFeatureLabel(featureId: string): string {
  const latestPrice = featureId.match(/:([^:.]+)\.latest_price$/);
  if (latestPrice) return `${latestPrice[1]} · 最新价格`;
  const quoteReturn = featureId.match(
    /:([^:.]+)\.(?:quote_return_pct|return_from_previous_regular_session_close_pct)$/,
  );
  if (quoteReturn) return `${quoteReturn[1]} · 较上一常规交易时段收盘价涨跌幅`;
  const relativeStrength = featureId.match(
    /^relative_strength\.([^.]+)\.(quote_return|return_from_previous_regular_session_close|return_1h|return_4h|return_1d)_spread_pct$/,
  );
  if (relativeStrength) {
    const windowLabel: Record<string, string> = {
      quote_return: "较上一常规交易时段收盘价",
      return_from_previous_regular_session_close: "较上一常规交易时段收盘价",
      return_1h: "1 小时",
      return_4h: "4 小时",
      return_1d: "1 日",
    };
    return `${relativeStrength[1].replaceAll("_", "/")} · ${windowLabel[relativeStrength[2]]} 涨跌幅之差`;
  }
  if (featureId === "quote_sessions_aligned") return "最新报价 · 时间对齐";
  if (featureId === "hourly_returns_aligned") return "按小时收益 · 窗口对齐";
  if (featureId === "daily_returns_aligned") return "日收益 · 窗口对齐";
  return featureId.replaceAll("_", " ").replaceAll(".", " · ");
}

function CompositeJudgmentCard({ judgment }: { judgment: Dict }) {
  const sources = listOf<string>(judgment, "web_source_urls");
  const evidence = listOf<string>(judgment, "evidence_feature_ids");
  const warnings = listOf<string>(judgment, "warning_codes");
  const errors = listOf<string>(judgment, "error_codes");
  const urgency = String(judgment.urgency ?? judgment.status ?? "WATCH");
  const conclusion = String(judgment.conclusion ?? judgment.status ?? "—");

  return (
    <section className={`monitor-judgment-card ${urgency.toLowerCase()}`}>
      <header className="monitor-judgment-header">
        <div>
          <span className="monitor-judgment-kicker">综合判断</span>
          <strong>{displayCode(conclusion)}</strong>
        </div>
        <div className="monitor-judgment-header-meta">
          <Badge value={urgency} />
          <time>{formatDate(judgment.created_at)}</time>
        </div>
      </header>

      <div className="monitor-judgment-current">
        <span>当前解读</span>
        <p>{String(judgment.market_state ?? judgment.summary ?? "暂无当前投资判断摘要。")}</p>
      </div>

      <dl className="monitor-judgment-metrics">
        <div><dt>阶段</dt><dd>{String(judgment.phase ?? "—")}</dd></div>
        <div><dt>背离</dt><dd>{String(judgment.divergence ?? "—")}</dd></div>
        <div><dt>建议变更</dt><dd>{judgmentQuantityLabel(judgment)}</dd></div>
      </dl>

      <div className="monitor-judgment-callouts">
        <section className="next">
          <span>下一个触发点</span>
          <p>{String(judgment.next_trigger ?? "未提供下个触发条件。")}</p>
        </section>
        <section className="invalid">
          <span>失效</span>
          <p>{String(judgment.invalidation ?? "未提供失效信息。")}</p>
        </section>
      </div>

      {(evidence.length > 0 || sources.length > 0 || warnings.length > 0 || errors.length > 0) && (
        <Disclosure
          className="monitor-judgment-evidence"
          title={`证据与诊断 · ${evidence.length + sources.length + warnings.length + errors.length}`}
          variant="compact"
        >
          {evidence.length > 0 && <div className="monitor-judgment-features">
            <span>确定性特征</span>
            <ul>{evidence.map((feature) => <li key={feature} title={feature}>{judgmentFeatureLabel(feature)}</li>)}</ul>
          </div>}
          {sources.length > 0 && <div className="monitor-judgment-sources">
            <span>网络来源</span>
            {sources.map((url) => <LinkButton href={url} key={url} rel="noreferrer" target="_blank">{url}</LinkButton>)}
          </div>}
          {warnings.length > 0 && <small className="warn">警告 · {warnings.join(" · ")}</small>}
          {errors.length > 0 && <small className="bad">错误 · {errors.join(" · ")}</small>}
        </Disclosure>
      )}

      <footer>
        <span>{String(judgment.provider ?? "—")} / {String(judgment.model ?? "—")}</span>
        <span>无持仓或阶段发生自动变更。</span>
      </footer>
    </section>
  );
}

function latestFactTime(observations: Dict[]): unknown {
  return observations.reduce<unknown>((latest, observation) => {
    const candidate = observation.fact_as_of;
    if (typeof candidate !== "string") return latest;
    if (typeof latest !== "string") return candidate;
    const candidateTime = new Date(candidate).getTime();
    const latestTime = new Date(latest).getTime();
    if (Number.isNaN(candidateTime)) return latest;
    return Number.isNaN(latestTime) || candidateTime > latestTime ? candidate : latest;
  }, null);
}

function monitorPriceObservation(monitor: Dict, rules: Dict[], latestRun: Dict, states: Dict[]): MonitorPriceObservation | null {
  const priceRuleCodes = new Set(rules.filter(isPriceRule).map((rule) => String(rule.rule_code)));
  if (priceRuleCodes.size === 0) return null;

  const monitorId = String(monitor.monitor_id ?? "");
  const runObservations = listOf<Dict>(latestRun, "observations").filter(
    (observation) => String(observation.monitor_id ?? "") === monitorId
      && priceRuleCodes.has(String(observation.rule_code ?? "")),
  );
  const observations = runObservations.length > 0
    ? runObservations
    : states.filter((state) => priceRuleCodes.has(String(state.rule_code ?? "")));
  const observedValues = [...new Set(
    observations
      .map((observation) => observation.observed_value)
      .filter((value) => value !== null && value !== undefined && value !== "")
      .map(String),
  )];
  const extendedHours = observations.some(
    (observation) => Array.isArray(observation.warning_codes)
      && observation.warning_codes.includes("EXTENDED_HOURS_PRICE"),
  );

  if (observedValues.length === 0) {
    return { kind: "unavailable", value: null, factAsOf: latestRun.completed_at, extendedHours };
  }
  if (observedValues.length > 1) {
    return { kind: "mixed", value: null, factAsOf: latestFactTime(observations), extendedHours };
  }
  return {
    kind: "available",
    value: observedValues[0],
    factAsOf: latestFactTime(observations),
    extendedHours,
  };
}

function ruleCondition(rule: Dict): string {
  const ruleType = String(rule.rule_type ?? "");
  if (ruleType === "PRICE_ABOVE") return `高于 $${String(rule.price_threshold ?? "—")}`;
  if (ruleType === "PRICE_BELOW") return `低于 $${String(rule.price_threshold ?? "—")}`;
  if (ruleType === "RISK_OVERALL_AT_LEAST") return `组合风险至少 ${String(rule.risk_status_threshold ?? "—")}`;
  const comparator = { GT: ">", GTE: "≥", LT: "<", LTE: "≤", EQ: "=", OCCURRED: "发生时间" }[String(rule.comparator ?? "")] ?? String(rule.comparator ?? "—");
  const threshold = rule.comparator === "OCCURRED" ? "" : ` ${String(rule.numeric_threshold ?? "—")}`;
  const interval = rule.fact_type === "TECHNICAL" ? ` · ${String(rule.technical_interval ?? "1d")}` : "";
  const recovery = rule.recovery_threshold === null || rule.recovery_threshold === undefined ? "" : ` · 恢复 ${String(rule.recovery_threshold)}`;
  return `${String(rule.fact_type ?? "事实")} · ${String(rule.metric_key ?? "—")}${interval} ${comparator}${threshold}${recovery}`;
}

function diagnosticStage(value: unknown): string {
  return {
    weekend_quote_request: "周末代理报价请求",
    weekend_quote: "周末代理报价",
  }[String(value ?? "")] ?? String(value ?? "服务商请求");
}

function diagnosticStatus(diagnostic: Dict): string {
  if (diagnostic.status_code !== null && diagnostic.status_code !== undefined) {
    return `HTTP ${String(diagnostic.status_code)}`;
  }
  if (diagnostic.status_class) return `HTTP ${String(diagnostic.status_class)}`;
  return "未收到 HTTP 响应";
}

function monitorMatchesInstrument(item: Dict, query: string): boolean {
  if (!query) return true;
  const monitor = (item.monitor ?? {}) as Dict;
  const instrumentIds = [
    monitor.primary_instrument_id,
    ...listOf<Dict>(monitor, "rules").map((rule) => rule.instrument_id),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  return instrumentIds.some((instrumentId) => {
    const normalizedId = instrumentId.toLocaleLowerCase();
    const symbol = String(shortId(instrumentId)).toLocaleLowerCase();
    return normalizedId.includes(query) || symbol.includes(query);
  });
}

function deliveryStatus(info: Dict) {
  if (info.enabled === false) return "通知发送已关闭，规则仍可触发。";
  if (info.enabled !== true || !info.configured) return "暂时无法确认通知通道可用。";
  return `全部通知 · 待发送 ${info.pending} · 已送达 ${info.delivered} · 失败 ${info.dead_letter} · 已过期 ${info.expired}`;
}

export default function MonitorsPage() {
  const result = useApi<Dict>("/api/monitors?scope=dashboard");
  const [running, setRunning] = useState(false);
  const [runReceipt, setRunReceipt] = useState<unknown>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [editingMonitor, setEditingMonitor] = useState<Dict | null | undefined>(undefined);
  const [newMonitorTemplate, setNewMonitorTemplate] = useState<Dict | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [lifecycleId, setLifecycleId] = useState<string | null>(null);
  const [resolutionDraft, setResolutionDraft] = useState<{ eventId: string; action: "ACKNOWLEDGE" | "RESOLVE"; note: string; idempotencyKey: string } | null>(null);
  const [resolvingEvent, setResolvingEvent] = useState(false);
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationState | null>(null);
  const [instrumentFilter, setInstrumentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<(typeof MONITOR_STATUSES)[number]>("ACTIVE");
  const [selectedMonitorId, setSelectedMonitorId] = useState<string | null>(null);
  const [requestedBinding, setRequestedBinding] = useState<{ id: string; version: number } | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<MonitorModule>("overview");
  useAgentPageContext({
    surface: "monitors",
    selected_monitor_id: selectedMonitorId,
    selected_run_id: selectedRunId,
  });
  const dashboardEnvelope = (result.data?.dashboard as Dict | undefined) ?? {};
  const dashboard = envelopeData<Dict>(dashboardEnvelope);
  const dashboardItems = listOf<Dict>(dashboard, "items").filter((item) => (
    item._truncated !== true
    && item.monitor !== null
    && typeof item.monitor === "object"
    && typeof (item.monitor as Dict).monitor_id === "string"
  ));
  const dashboardTruncated = dashboardEnvelope._truncated === true;
  const items = dashboardItems.filter((item) => {
    const monitor = (item.monitor ?? {}) as Dict;
    return statusFilter === "ALL" || String(monitor.status ?? "").toUpperCase() === statusFilter;
  });
  const normalizedInstrumentFilter = instrumentFilter.trim().toLocaleLowerCase();
  const filteredItems = items.filter((item) => monitorMatchesInstrument(item, normalizedInstrumentFilter));
  const selectedMonitor = dashboardItems.find((item) => String(((item.monitor ?? {}) as Dict).monitor_id ?? "") === selectedMonitorId) ?? null;
  const [offset, setOffset] = useState(0);
  const historyOpen = !!selectedMonitorId && (activeModule === "runs" || activeModule === "events");
  const route = `/api/monitors/${encodeURIComponent(selectedMonitorId ?? "")}/history?view=${activeModule}&offset=${offset}`;
  const historyPage = useApi<Dict>(route, { enabled: historyOpen });
  const page = historyPage.dataRoute === route ? historyPage.data : null;
  const visibleRuns = listOf<Dict>(page, "runs");
  const visibleEvents = listOf<Dict>(page, "events");
  const total = Number(page?.total ?? 0);
  function changeModule(next: MonitorModule) {
    setOffset(0);
    setSelectedRunId(null);
    setActiveModule(next);
  }
  function refresh() {
    result.refresh();
    if (historyOpen) historyPage.refresh();
  }
  const navigation = total > 20 || offset > 0 ? <Paginator step={20} offset={offset}
    hasMore={offset + 20 < total} onOffsetChange={next => { setSelectedRunId(null); setOffset(next); }}
    summary={<small>第 {offset / 20 + 1} 页 · 共 {total} 条</small>} /> : null;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const market = params.get("prediction");
    if (market && /^[0-9]{1,30}$/.test(market)) {
      const question = params.get("question")?.trim().slice(0, 154) || "预测市场 " + market;
      setNewMonitorTemplate({
        name: question, cadence: "INTERVAL", interval_minutes: 60,
        valid_until: params.get("expires") ?? "",
        subject_id: params.get("subject_id") ?? "",
        rules: [{rule_code: "PM_" + market, description: "「是」的市场预期 · " + question,
          rule_type: "FACT_COMPARISON", fact_type: "SENTIMENT", severity: "MEDIUM",
          metric_key: "polymarket:" + market, comparator: "GTE", numeric_threshold: "",
          max_fact_age_seconds: 7200}],
      });
      setEditingMonitor(null);
      return;
    }
    const requestedMonitor = params.get("monitor_id");
    if (requestedMonitor) {
      setSelectedMonitorId(requestedMonitor);
      if (params.get("version")) setRequestedBinding({ id: requestedMonitor, version: Number(params.get("version")) });
    }
    const tradePlanId = params.get("trade_plan_id");
    const tradePlanVersion = params.get("trade_plan_version");
    if (!tradePlanId || !tradePlanVersion) return;
    setNewMonitorTemplate({
      name: "交易计划监控",
      trade_plan_id: tradePlanId,
      trade_plan_version: Number(tradePlanVersion),
      compile_trade_plan_conditions: true,
      subject_id: params.get("subject_id") ?? "",
      primary_instrument_id: params.get("instrument_id") ?? "",
    });
    setEditingMonitor(null);
  }, []);


  function selectMonitor(monitorId: string) {
    setSelectedMonitorId(monitorId);
    changeModule("overview");
    setEditingMonitor(undefined);
  }

  function clearMonitorFilters() {
    setInstrumentFilter("");
    setStatusFilter("ALL");
  }

  async function executeRunDue() {
    setRunning(true);
    setRunError(null);
    try {
      const receipt = await postApi<unknown>("/api/actions/run", {
        action: "monitor_run_due",
        confirmation: "monitor_run_due",
      });
      setRunReceipt(receipt);
      refresh();
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "运行失败");
    } finally {
      setRunning(false);
    }
  }

  function runDue() {
    setConfirmation({
      title: "评估待监控项",
      description: "是否需要评估当前到期的监控？这可能会触发事件并发送配置的通知。",
      confirmLabel: "评估待监控项",
      onConfirm: () => { setConfirmation(null); void executeRunDue(); },
    });
  }

  async function executeArchiveMonitor(monitor: Dict) {
    const monitorId = String(monitor.monitor_id ?? "");
    if (!monitorId) return;
    setArchivingId(monitorId);
    setRunError(null);
    try {
      const response = await postApi<Dict>(`/api/monitors/${encodeURIComponent(monitorId)}/archive`, {
        expected_version: Number(monitor.version),
        confirmation: "monitor_archive",
      });
      if (response.ok === false) {
        const first = Array.isArray(response.errors) ? response.errors[0] as Dict | undefined : undefined;
        throw new Error(String(first?.message ?? "无法归档监控"));
      }
      if (String(editingMonitor?.monitor_id ?? "") === monitorId) setEditingMonitor(undefined);
      setRunReceipt(response);
      await refresh();
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "无法归档监控");
    } finally {
      setArchivingId(null);
    }
  }

  function archiveMonitor(monitor: Dict) {
    const monitorId = String(monitor.monitor_id ?? "");
    if (!monitorId) return;
    const name = String(monitor.name ?? "未命名监控");
    setConfirmation({
      title: "归档监控",
      description: `确认归档“${name}”？归档将新增一版记录，保留历史版本、运行记录和事件。`,
      confirmLabel: "归档监控",
      tone: "warning",
      onConfirm: () => { setConfirmation(null); void executeArchiveMonitor(monitor); },
    });
  }

  async function executeChangeMonitorStatus(monitor: Dict, status: "ACTIVE" | "PAUSED") {
    const monitorId = String(monitor.monitor_id ?? "");
    if (!monitorId) return;
    const action = status === "ACTIVE"
      ? String(monitor.status ?? "").toUpperCase() === "ARCHIVED" ? "恢复并启用" : "重新启用"
      : "暂停";
    setLifecycleId(monitorId);
    setRunError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "monitor_manage",
        arguments: { request: lifecycleUpdateRequest(monitor, status) },
        confirmation: "monitor_manage",
      });
      const envelope = response.result as Dict | undefined;
      if (envelope?.ok === false) {
        throw new Error(displayJson(envelope.errors ?? `无法${action}监控`));
      }
      setRunReceipt(response);
      await refresh();
    } catch (error) {
      setRunError(error instanceof Error ? error.message : `无法${action}监控`);
    } finally {
      setLifecycleId(null);
    }
  }

  function changeMonitorStatus(monitor: Dict, status: "ACTIVE" | "PAUSED") {
    const monitorId = String(monitor.monitor_id ?? "");
    if (!monitorId) return;
    const name = String(monitor.name ?? "未命名监控");
    const action = status === "ACTIVE"
      ? String(monitor.status ?? "").toUpperCase() === "ARCHIVED" ? "恢复并启用" : "重新启用"
      : "暂停";
    setConfirmation({
      title: `${action}监控`,
      description: `确认${action}“${name}”？将追加一个新版本，保留全部历史记录。`,
      confirmLabel: action,
      tone: status === "PAUSED" ? "warning" : "default",
      onConfirm: () => { setConfirmation(null); void executeChangeMonitorStatus(monitor, status); },
    });
  }

  function beginResolution(eventId: string, action: "ACKNOWLEDGE" | "RESOLVE") {
    setResolutionError(null);
    setResolutionDraft({
      eventId,
      action,
      note: "",
      idempotencyKey: `console-event-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    });
  }

  async function executeResolution(draft: NonNullable<typeof resolutionDraft>, note: string) {
    setResolvingEvent(true);
    setResolutionError(null);
    try {
      const receipt = await postApi<unknown>("/api/tools/invoke", {
        tool_name: "monitor_manage",
        arguments: {
          request: {
            operation: "resolve_event",
            event_id: draft.eventId,
            action: draft.action,
            note,
            confirmed_by: "user",
            idempotency_key: draft.idempotencyKey,
          },
        },
        confirmation: "monitor_manage",
      });
      setRunReceipt(receipt);
      setResolutionDraft(null);
      refresh();
    } catch (error) {
      setResolutionError(error instanceof Error ? error.message : "事件更新失败");
    } finally {
      setResolvingEvent(false);
    }
  }

  function submitResolution() {
    if (!resolutionDraft) return;
    const note = resolutionDraft.note.trim();
    if (!note) {
      setResolutionError("输入一个处理说明。它将作为不可变审计记录的一部分。");
      return;
    }
    const actionLabel = resolutionDraft.action === "RESOLVE" ? "标记为已解决" : "标记为已读";
    const draft = resolutionDraft;
    setConfirmation({
      title: `确认将事件${actionLabel}`,
      description: `将事件“${draft.eventId}”${actionLabel}？系统会追加一条不可修改的处理记录。`,
      confirmLabel: actionLabel,
      tone: resolutionDraft.action === "RESOLVE" ? "warning" : "default",
      onConfirm: () => { setConfirmation(null); void executeResolution(draft, note); },
    });
  }

  const selectedDefinition = (selectedMonitor?.monitor ?? {}) as Dict;
  const selectedRules = listOf<Dict>(selectedDefinition, "rules");
  const selectedStates = listOf<Dict>(selectedMonitor ?? {}, "rule_states");
  const selectedStatesByCode = new Map(selectedStates.map((state) => [String(state.rule_code), state]));
  const selectedLatestRun = (selectedMonitor?.latest_run ?? {}) as Dict;
  const selectedJudgment = (selectedMonitor?.latest_judgment ?? {}) as Dict;
  const selectedPrice = selectedMonitor ? monitorPriceObservation(selectedDefinition, selectedRules, selectedLatestRun, selectedStates) : null;
  const selectedTriggeredCount = selectedStates.filter((state) => String(state.state ?? "").toUpperCase() === "TRIGGERED").length;
  const selectedUnavailableCount = selectedStates.filter((state) => String(state.state ?? "").toUpperCase() === "NOT_EVALUATED").length;
  const selectedAttentionRules = selectedRules.flatMap((rule) => {
    const state = selectedStatesByCode.get(String(rule.rule_code));
    return state && String(state.state ?? "").toUpperCase() !== "QUIET"
      ? [{ rule, state }]
      : [];
  });
  const editingSelected = editingMonitor !== null && editingMonitor !== undefined && String(editingMonitor.monitor_id) === String(selectedDefinition.monitor_id);
  const planBinding = monitorPlanBinding(selectedDefinition);

  return (
    <ConsoleShell active="monitors" pageActions={<PageActionMenu ariaLabel="监控页面操作" items={[
      { id: "new", primary: true, label: "新增监控", description: "打开一个新的持久监控定义", icon: <Plus aria-hidden="true" />, onSelect: () => { setNewMonitorTemplate(null); setEditingMonitor(null); } },
      { id: "run-due", label: running ? "正在运行待监控项…" : "运行待监控任务", description: "评估当前即将到期的定义", icon: <Play aria-hidden="true" />, disabled: running, onSelect: () => { void runDue(); } },
      { id: "refresh", label: result.loading ? "刷新中…" : "刷新", description: "重新加载持久化监控数据", icon: <RefreshCw aria-hidden="true" className={result.loading ? "spin" : undefined} />, disabled: result.loading, onSelect: refresh },
    ]} />}>
      {Boolean(result.data?.delivery) && <p className="card-note" role="status">
        {deliveryStatus(result.data?.delivery as Dict)} <Link href="/operations">核对通知队列</Link>
      </p>}
      <DataBoundary loading={result.loading} error={result.error}>
        {dashboardTruncated && <ErrorNote role="alert">监控列表未显示完整。请重启本地服务后刷新。</ErrorNote>}
        <ErrorNote>{runError}</ErrorNote>
        <ErrorNote role="alert">{resolutionError}</ErrorNote>
        {runReceipt !== null && <Disclosure className="run-receipt" title="查看运行回执" variant="code"><pre>{displayJson(runReceipt)}</pre></Disclosure>}
        {editingMonitor === null && <MonitorEditor template={newMonitorTemplate ?? undefined} onClose={() => { setEditingMonitor(undefined); setNewMonitorTemplate(null); window.history.replaceState(window.history.state, "", "/monitors"); }} onSaved={(saved) => { setRunReceipt(saved); setEditingMonitor(undefined); setNewMonitorTemplate(null); window.history.replaceState(window.history.state, "", "/monitors"); refresh(); }} />}

        <div className="monitor-workbench">
          <Card
            className="monitor-list-panel monitor-library-card"
            kicker="监控定义"
            title="监控库"
            action={<div className="monitor-library-actions"><span className="monitor-filter-result" aria-live="polite">{filteredItems.length} / {dashboardItems.length}</span></div>}
          >
            <EntityBrowser
              items={dashboardItems}
              filteredItems={filteredItems}
              selectedId={selectedMonitorId}
              autoSelect={editingMonitor !== null}
              getId={(item) => String(((item.monitor ?? {}) as Dict).monitor_id ?? "")}
              onSelect={selectMonitor}
              onClearSelection={() => setSelectedMonitorId(null)}
              hashToId={(hash) => hash.match(/^#monitor-(.+)$/)?.[1] ?? null}
              search={{ value: instrumentFilter, onChange: setInstrumentFilter, label: "目标过滤", placeholder: "TTWO、TSLA、equity:US:TTWO", ariaLabel: "按标的代码筛选监控" }}
              status={{ value: statusFilter, onChange: (value) => setStatusFilter(value as (typeof MONITOR_STATUSES)[number]), label: "状态", ariaLabel: "按监控状态过滤", options: MONITOR_STATUSES.map((value) => ({ value, label: value === "ALL" ? "全部（包括归档）" : displayCode(value) })) }}
              onClearFilters={clearMonitorFilters}
              clearDisabled={!instrumentFilter && statusFilter === "ALL"}
              filteredNotice={<div className="entity-filter-notice" role="status"><span>当前监控处于该过滤器之外。</span><Button type="button" onClick={clearMonitorFilters}>显示当前</Button></div>}
              emptyMessage={<Empty>尚无监控定义。</Empty>}
              noMatchesMessage={<Empty>没有监控匹配当前筛选条件。</Empty>}
              listAriaLabel="筛选后的监控"
              previousAriaLabel="显示之前的监控"
              nextAriaLabel="显示下一个监控"
              rangeAriaLabel={(start, end, total) => `显示监控任务第 ${start} 至 ${end} 项，共 ${total} 项`}
              responsivePageSize={MONITOR_PAGE_SIZE}
              hashKey="monitor"
              renderItem={(item, isSelected, select) => {
                const monitor = (item.monitor ?? {}) as Dict;
                const monitorId = String(monitor.monitor_id ?? "");
                const ruleStates = listOf<Dict>(item, "rule_states");
                const triggered = ruleStates.filter((state) => String(state.state ?? "").toUpperCase() === "TRIGGERED").length;
                const unavailable = ruleStates.filter((state) => String(state.state ?? "").toUpperCase() === "NOT_EVALUATED").length;
                return <SelectableRow type="button" role="option" selected={isSelected} aria-selected={isSelected} id={`monitor-index-${monitorId}`} className={`monitor-index-item ${isSelected ? "selected" : ""}`} onClick={() => select(monitorId)} key={monitorId}><span className="monitor-index-status"><Badge value={String(monitor.status ?? "UNKNOWN")} /></span><strong>{String(monitor.name ?? "未命名监控")}</strong><small>{shortId(monitor.primary_instrument_id)} · {listOf<Dict>(monitor, "rules").length} 规则</small><span className="monitor-index-health">{triggered > 0 ? `${triggered} 次触发` : unavailable > 0 ? `${unavailable} 项不可用` : "一切正常"}</span></SelectableRow>;
              }}
            />
          </Card>

          <main className="monitor-detail" aria-live="polite">
            {!selectedMonitor ? <Empty>请选择上方的监控。</Empty> : <section className="monitor-card monitor-workspace-card" id={monitorAnchorId(selectedDefinition.monitor_id)}>
              <MonitorFlipSurface
                flipped={editingSelected}
                front={<div className="monitor-workspace-front">
                  {requestedBinding?.id === String(selectedDefinition.monitor_id) && requestedBinding.version !== Number(selectedDefinition.version) && <ErrorNote>关联的监控版本已更新。在编辑或暂停前，请先复核当前版本。</ErrorNote>}
                  <div className="monitor-title-row">
                    <div className="symbol-tile large">{shortId(selectedDefinition.primary_instrument_id)}</div>
                    <div className="monitor-copy"><h2>{String(selectedDefinition.name ?? "未命名监控")}</h2><span className="mono">{String(selectedDefinition.monitor_id)} · v{String(selectedDefinition.version ?? "—")}</span></div>
                    <ActionGroup className="monitor-title-actions" align="end">
                      {selectedDefinition.primary_instrument_id ? <LinkButton href={`/charts?instrument_id=${encodeURIComponent(String(selectedDefinition.primary_instrument_id))}${selectedDefinition.subject_id ? `&subject_id=${encodeURIComponent(String(selectedDefinition.subject_id))}` : ""}`}>查看图表</LinkButton> : null}
                      {selectedDefinition.subject_id ? <Link href={`/decision-workbench?subject_id=${encodeURIComponent(String(selectedDefinition.subject_id))}&capture=decision`}>记录决策</Link> : null}
                      <Button type="button" onClick={() => setEditingMonitor(selectedDefinition)}>编辑</Button>
                      {String(selectedDefinition.status ?? "").toUpperCase() === "ACTIVE" ? <Button type="button" disabled={lifecycleId === String(selectedDefinition.monitor_id)} onClick={() => { void changeMonitorStatus(selectedDefinition, "PAUSED"); }}>{lifecycleId === String(selectedDefinition.monitor_id) ? "处理中…" : "暂停"}</Button> : <Button className="restore-text" type="button" disabled={lifecycleId === String(selectedDefinition.monitor_id)} onClick={() => { void changeMonitorStatus(selectedDefinition, "ACTIVE"); }}>{lifecycleId === String(selectedDefinition.monitor_id) ? "处理中…" : String(selectedDefinition.status ?? "").toUpperCase() === "ARCHIVED" ? "恢复并激活" : "启用"}</Button>}
                      {String(selectedDefinition.status ?? "").toUpperCase() !== "ARCHIVED" && <Button variant="danger" className="monitor-delete-button" type="button" disabled={archivingId === String(selectedDefinition.monitor_id)} onClick={() => { void archiveMonitor(selectedDefinition); }}>{archivingId === String(selectedDefinition.monitor_id) ? "归档中…" : "归档"}</Button>}
                      <Badge value={String(selectedDefinition.status ?? "—")} />
                    </ActionGroup>
                  </div>

                  <HorizontalTabs className="monitor-section-nav" items={MONITOR_MODULES} value={activeModule} onChange={changeModule} ariaLabel="监控模块" idPrefix="monitor-tab" panelIdPrefix="monitor-panel" />

                  <section id="monitor-panel-overview" className="monitor-module-panel" role="tabpanel" aria-labelledby="monitor-tab-overview" hidden={activeModule !== "overview"}>
                    {planBinding ? <BoundPlanReview key={JSON.stringify(planBinding)} binding={planBinding} /> : selectedDefinition.trade_plan_id != null && <ErrorNote>已保存的计划绑定不完整。请在打开计划前先复核监控定义。</ErrorNote>}
                    <div className="monitor-runtime-strip">
                      {selectedPrice && <section className={`monitor-price-observation ${selectedPrice.kind}`} aria-label="最新运行价格"><div className="monitor-price-value"><span>最新价格</span><strong>{selectedPrice.kind === "available" ? formatDecimal(selectedPrice.value, 4) : "—"}</strong></div><div className="monitor-price-time"><span>{selectedPrice.kind === "mixed" ? "观测状态" : "事实时间"}</span><strong>{selectedPrice.kind === "mixed" ? "多个价格观测值" : formatDate(selectedPrice.factAsOf)}</strong><small>{selectedPrice.kind === "unavailable" ? "无可用价格" : selectedPrice.kind === "mixed" ? "检查单个价格规则" : selectedPrice.extendedHours ? "盘前/盘后市场" : "关闭观测"}</small></div></section>}
                      <div className="monitor-facts"><span>监控频率 <strong>{displayCode(selectedDefinition.cadence)}</strong></span><span>已创建 <strong>{formatDate(selectedMonitor.monitor_created_at ?? selectedDefinition.created_at)}</strong></span><span>最后编辑时间 <strong>{formatDate(selectedMonitor.monitor_updated_at ?? selectedDefinition.created_at)}</strong></span><span>最新运行 <strong>{formatDate(selectedLatestRun.completed_at)}</strong></span></div>
                    </div>
                    <div className="monitor-overview-metrics"><div><span>规则</span><strong>{selectedRules.length}</strong><small>持久定义</small></div><div><span>已触发</span><strong>{selectedTriggeredCount}</strong><small>规则命中</small></div><div><span>不可用</span><strong>{selectedUnavailableCount}</strong><small>需数据复核</small></div><div><span>事件</span><Button size="sm" onClick={() => changeModule("events")}>查看事件</Button></div></div>
                    {selectedAttentionRules.length > 0 ? <div className="monitor-attention-list">{selectedAttentionRules.map(({ rule, state }) => <Button type="button" key={String(rule.rule_code)} onClick={() => setActiveModule("rules")}><Badge value={String(state.state ?? "NOT_EVALUATED")} /><div><strong>{String(rule.description ?? rule.rule_code)}</strong><span>{ruleCondition(rule)} · 当前状态 {String(state.observed_value ?? "未知")}</span></div><span aria-hidden="true">→</span></Button>)}</div> : <p className="monitor-judgment-note">截至最近一次检查，所有规则均未触发。</p>}
                    {selectedJudgment.judgment_id ? <CompositeJudgmentCard judgment={selectedJudgment} /> : <p className="monitor-judgment-note">暂无综合判断，请以规则检查结果为准。</p>}
                  </section>

                  <section id="monitor-panel-rules" className="monitor-module-panel" role="tabpanel" aria-labelledby="monitor-tab-rules" hidden={activeModule !== "rules"}><div className="rule-grid">{selectedRules.map((rule) => { const state = selectedStatesByCode.get(String(rule.rule_code)) ?? { rule_code: rule.rule_code, state: "NOT_EVALUATED" }; const showIndividualObservation = !isPriceRule(rule) || selectedPrice?.kind === "mixed"; return <article className={`rule-card ${String(state.state ?? "").toLowerCase()}`} key={String(state.rule_code)}><div className="rule-card-head"><span className="mono">{String(state.rule_code)}</span><div className="rule-card-meta"><span className={`rule-state ${String(state.state ?? "").toLowerCase()}`}>{String(state.state ?? "—")}</span><span className={`rule-severity ${String(rule.severity ?? "").toLowerCase()}`}>{displayCode(rule.severity)}</span></div></div><strong className="rule-description">{String(rule.description ?? "旧版本没有可读的人类含义")}</strong><small className="rule-condition">{ruleCondition(rule)}</small>{showIndividualObservation && <span className="rule-observed">当前 {String(state.observed_value ?? "N/A")}</span>}{showIndividualObservation && <time>{formatDate(state.fact_as_of)}</time>}</article>; })}</div></section>

                  <section id="monitor-panel-runs" className="monitor-module-panel" role="tabpanel" aria-labelledby="monitor-tab-runs" hidden={activeModule !== "runs"}><DataBoundary loading={historyPage.loading || (!page && !historyPage.error)} error={historyPage.error}><Card kicker="历史记录" title={`最近运行 · ${total}`}>{visibleRuns.length === 0 ? <Empty>此监控暂无运行记录。</Empty> : <div className="timeline-list">{visibleRuns.map((run) => { const identity = monitorRunPresentation(run, dashboardItems); const observations = listOf<Dict>(run, "observations").filter((observation) => String(observation.monitor_id ?? "") === selectedMonitorId); const warningCodes = listOf<string>(run, "warning_codes"); const errorCodes = listOf<string>(run, "error_codes"); return <article className="monitor-run-detail-row" key={String(run.run_id)}><i className={`timeline-dot ${String(run.status ?? "").toLowerCase()}`} /><div className="run-identity">{identity.targets.length === 1 ? <Link className="monitor-run-link" href={`#${monitorAnchorId(identity.targets[0].monitorId)}`} onClick={() => selectMonitor(identity.targets[0].monitorId)}>{identity.symbolLabel} · {identity.nameLabel}</Link> : <strong>{identity.symbolLabel} · {identity.nameLabel}</strong>}<span>{displayCode(run.cadence, "手动")} · {formatDate(run.completed_at)} · {String(run.rules_evaluated ?? 0)} 规则</span><Disclosure className="run-error-drilldown" title={`运行回执 · ${String(run.run_id)}`} variant="code" onToggle={(open) => { const runId = String(run.run_id ?? ""); if (open) setSelectedRunId(runId || null); else setSelectedRunId((current) => current === runId ? null : current); }}><div className="run-code-groups">{warningCodes.length > 0 && <div><strong>注意事项</strong><span>{warningCodes.join(" · ")}</span></div>}{errorCodes.length > 0 && <div><strong>错误</strong><span>{errorCodes.join(" · ")}</span></div>}{warningCodes.length === 0 && errorCodes.length === 0 && <span>没有运行级别警告或错误代码。</span>}</div><div className="run-observations">{observations.map((observation) => <div key={`${String(observation.monitor_id)}-${String(observation.rule_code)}`}><header><strong>{String(observation.rule_code)}</strong><Badge value={String(observation.state ?? "—")} /></header><span>{String(observation.message ?? "")}</span><small>事实 {formatDate(observation.fact_as_of)} · 观测到 {String(observation.observed_value ?? "N/A")} · 阈值 {String(observation.threshold_value ?? "N/A")}</small>{listOf<string>(observation, "warning_codes").length > 0 && <code>{listOf<string>(observation, "warning_codes").join(" · ")}</code>}{listOf<string>(observation, "error_codes").length > 0 && <code className="text-red">{listOf<string>(observation, "error_codes").join(" · ")}</code>}{listOf<Dict>(observation, "diagnostics").map((diagnostic, index) => <section className="provider-diagnostic" key={`${String(diagnostic.provider)}-${String(diagnostic.stage)}-${index}`}><header><strong>{String(diagnostic.provider).toUpperCase()}</strong><span>{diagnosticStage(diagnostic.stage)}</span></header><dl><div><dt>失败</dt><dd>{String(diagnostic.error_code)}</dd></div><div><dt>类型</dt><dd>{String(diagnostic.error_type ?? "unknown")}</dd></div><div><dt>状态</dt><dd>{diagnosticStatus(diagnostic)}</dd></div><div><dt>尝试次数</dt><dd>{String(diagnostic.attempt_count)}</dd></div><div><dt>可重试</dt><dd>{diagnostic.retryable ? "是" : "否"}</dd></div></dl></section>)}</div>)}</div></Disclosure></div><Badge value={String(run.status ?? "—")} /></article>; })}</div>}{navigation}</Card></DataBoundary></section>

                  <section id="monitor-panel-events" className="monitor-module-panel" role="tabpanel" aria-labelledby="monitor-tab-events" hidden={activeModule !== "events"}><DataBoundary loading={historyPage.loading || (!page && !historyPage.error)} error={historyPage.error}><Card kicker="状态转换" title={`事件流 · ${total}`}>{visibleEvents.length === 0 ? <Empty>此监控暂无事件。</Empty> : <div className="timeline-list">{visibleEvents.map((event) => <article key={String(event.event_id)}><i className={`timeline-dot ${String(event.event_type ?? "").toLowerCase()}`} /><div className="event-copy"><strong>{String(event.rule_code ?? "监控事件")}</strong><span>{formatDate(event.created_at)} · {displayCode(event.severity)} · {String(event.observed_value ?? "未知")} / {String(event.threshold_value ?? "未知")}</span><small>{String(event.message ?? "")}</small>{event.latest_resolution ? <small className="event-resolution">已处理： {displayCode((event.latest_resolution as Dict).action)} · {String((event.latest_resolution as Dict).note ?? "")}</small> : resolutionDraft?.eventId === String(event.event_id) ? <div className="event-resolution-editor"><label><span><b className="required-mark" aria-hidden="true">*</b>判定说明</span><Input required autoFocus value={resolutionDraft.note} onChange={(change) => setResolutionDraft({ ...resolutionDraft, note: change.target.value })} placeholder="记录投资判断、后续行动或解决原因" /></label><div><ActionButton onClick={submitResolution} busy={resolvingEvent}>{resolutionDraft.action === "RESOLVE" ? "确认判定结果" : "确认已读"}</ActionButton><Button type="button" onClick={() => setResolutionDraft(null)}>取消</Button></div></div> : <ActionGroup className="event-actions" align="end"><Button type="button" onClick={() => beginResolution(String(event.event_id), "ACKNOWLEDGE")}>确认已读</Button><Button type="button" onClick={() => beginResolution(String(event.event_id), "RESOLVE")}>标为已解决</Button></ActionGroup>}</div><Badge value={String(event.event_type ?? "—")} /></article>)}</div>}{navigation}</Card></DataBoundary></section>
                </div>}
                back={<MonitorEditor embedded initialMonitor={selectedDefinition} onClose={() => setEditingMonitor(undefined)} onSaved={(saved) => { setRunReceipt(saved); setEditingMonitor(undefined); refresh(); }} />}
              />
            </section>}
          </main>
        </div>
        <ConfirmationDialog
          open={confirmation !== null}
          title={confirmation?.title ?? "确认监控操作"}
          description={confirmation?.description}
          confirmLabel={confirmation?.confirmLabel}
          tone={confirmation?.tone}
          busy={running || archivingId !== null || lifecycleId !== null || resolvingEvent}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => confirmation?.onConfirm()}
        />
      </DataBoundary>
    </ConsoleShell>
  );
}
