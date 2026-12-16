"use client";

import { displayCode } from "../lib/display-code";
import { useState } from "react";
import { FormActions, ErrorNote, ActionButton, Badge, FieldLabel, RequiredMark, displayJson,
  Button,
  Input,
  Select,
  Textarea,
} from "../components/ui";
import { postApi } from "../lib/api";

type Dict = Record<string, unknown>;
type RuleType = "PRICE_ABOVE" | "PRICE_BELOW" | "RISK_OVERALL_AT_LEAST" | "FACT_COMPARISON";

function requiresInstrument(rule: RuleDraft) {
  return FACT_CONFIG[rule.fact_type]?.requiresInstrument &&
    !(rule.fact_type === "SENTIMENT" && /^polymarket:\d{1,30}(?::delta:(?:1|6|24))?$/.test(rule.metric_key.trim()));
}

type RuleDraft = {
  rule_code: string;
  description: string;
  rule_type: RuleType;
  severity: "INFO" | "MEDIUM" | "HIGH";
  instrument_id: string;
  price_threshold: string;
  risk_status_threshold: "PASS" | "WARN" | "BREACH" | "INCOMPLETE";
  max_fact_age_seconds: string;
  fact_type: string;
  metric_key: string;
  comparator: "GT" | "GTE" | "LT" | "LTE" | "EQ" | "OCCURRED";
  numeric_threshold: string;
  recovery_threshold: string;
  technical_interval: "1d" | "1w";
  event_after: string;
};

const FACT_TYPES = [
  "PRICE", "VOLUME", "TECHNICAL", "FUNDAMENTAL", "COMPANY_EVENT",
  "MACRO", "SENTIMENT", "THESIS_STATE", "PORTFOLIO_RISK",
];

const FACT_CONFIG: Record<string, { placeholder: string; help: string; requiresInstrument: boolean }> = {
  PRICE: { placeholder: "last", help: "最新价使用 last。", requiresInstrument: true },
  VOLUME: { placeholder: "volume", help: "日成交量使用 volume。", requiresInstrument: true },
  TECHNICAL: { placeholder: "rsi_14", help: "例如 rsi_14、macd、macd_signal、macd_histogram、atr_14。", requiresInstrument: true },
  FUNDAMENTAL: { placeholder: "revenue", help: "A 股使用标准指标代码，美股营收使用 revenue 或 reported:revenue。", requiresInstrument: true },
  COMPANY_EVENT: { placeholder: "ANY", help: "ANY 匹配所有公司事件，比较符须为 OCCURRED（已发生）。", requiresInstrument: true },
  MACRO: { placeholder: "CPIAUCSL", help: "请输入一个 FRED 系列 ID，例如 CPIAUCSL。", requiresInstrument: false },
  SENTIMENT: { placeholder: "sample_count", help: "美股可用样本数 sample_count 或加权评分 weighted_score。预测市场按合约编号比较“是”的隐含概率或变化幅度。", requiresInstrument: true },
  THESIS_STATE: { placeholder: "status:thesis_…:active", help: "例如 status:<thesis_id>:active 或 hard_invalidation_triggered:<thesis_id>。", requiresInstrument: false },
  PORTFOLIO_RISK: { placeholder: "overall_status", help: "组合风险统一使用 overall_status，0 表示通过，1 表示警告，2 表示超限，3 表示数据不完整。", requiresInstrument: false },
};

const TECHNICAL_METRICS = [
  "rsi_14", "macd", "macd_signal", "macd_histogram", "atr_14", "atr_percent",
  "ema_10", "ema_20", "sma_50", "sma_200", "bollinger_upper", "bollinger_mid",
  "bollinger_lower", "bollinger_width", "adx_14", "plus_di_14", "minus_di_14",
  "stochastic_k", "stochastic_d", "roc_20", "mfi_14", "vwma_20", "obv",
  "relative_volume_20",
];

function factTypePatch(factType: string): Partial<RuleDraft> {
  if (factType === "PRICE") return { fact_type: factType, metric_key: "last" };
  if (factType === "VOLUME") return { fact_type: factType, metric_key: "volume" };
  if (factType === "COMPANY_EVENT") return { fact_type: factType, metric_key: "ANY", comparator: "OCCURRED", numeric_threshold: "" };
  if (factType === "PORTFOLIO_RISK") return { fact_type: factType, metric_key: "overall_status", instrument_id: "" };
  if (factType === "MACRO" || factType === "THESIS_STATE") return { fact_type: factType, instrument_id: "" };
  return { fact_type: factType };
}

function blankRule(instrumentId = ""): RuleDraft {
  return {
    rule_code: "",
    description: "",
    rule_type: "PRICE_ABOVE",
    severity: "MEDIUM",
    instrument_id: instrumentId,
    price_threshold: "",
    risk_status_threshold: "WARN",
    max_fact_age_seconds: "7200",
    fact_type: "PRICE",
    metric_key: "last",
    comparator: "GT",
    numeric_threshold: "",
    recovery_threshold: "",
    technical_interval: "1d",
    event_after: "",
  };
}

function asLocalDateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromMonitorRule(value: Dict, primary: string): RuleDraft {
  return {
    ...blankRule(primary),
    rule_code: String(value.rule_code ?? ""),
    description: String(value.description ?? ""),
    rule_type: String(value.rule_type ?? "PRICE_ABOVE") as RuleType,
    severity: String(value.severity ?? "MEDIUM") as RuleDraft["severity"],
    instrument_id: String(value.instrument_id ?? primary),
    price_threshold: String(value.price_threshold ?? ""),
    risk_status_threshold: String(value.risk_status_threshold ?? "WARN") as RuleDraft["risk_status_threshold"],
    max_fact_age_seconds: String(value.max_fact_age_seconds ?? 7200),
    fact_type: String(value.fact_type ?? "PRICE"),
    metric_key: String(value.metric_key ?? ""),
    comparator: String(value.comparator ?? "GT") as RuleDraft["comparator"],
    numeric_threshold: String(value.numeric_threshold ?? ""),
    recovery_threshold: String(value.recovery_threshold ?? ""),
    technical_interval: String(value.technical_interval ?? "1d") as "1d" | "1w",
    event_after: asLocalDateTime(value.event_after),
  };
}

export function MonitorEditor({
  initialMonitor,
  template,
  onClose,
  onSaved,
  embedded = false,
}: {
  initialMonitor?: Dict;
  template?: Dict;
  onClose: () => void;
  onSaved: (receipt: unknown) => void;
  embedded?: boolean;
}) {
  type ResolverMarket = "US" | "A_SHARE" | "KR";
  const editing = Boolean(initialMonitor);
  const source = initialMonitor ?? template;
  const primaryInitial = String(source?.primary_instrument_id ?? "");
  const sourceRules = Array.isArray(source?.rules) ? source.rules as Dict[] : [];
  const initialCompilePlanConditions = Boolean(template?.compile_trade_plan_conditions);
  const [name, setName] = useState(String(source?.name ?? ""));
  const [market, setMarket] = useState<ResolverMarket>(
    primaryInitial.includes(":A_SHARE:")
      ? "A_SHARE"
      : primaryInitial.includes(":KR:")
        ? "KR"
        : "US",
  );
  const [symbolQuery, setSymbolQuery] = useState(primaryInitial.split(":").at(-1) ?? "");
  const [primaryInstrumentId, setPrimaryInstrumentId] = useState(primaryInitial);
  const [subjectId, setSubjectId] = useState(String(source?.subject_id ?? ""));
  const [cadence, setCadence] = useState(String(source?.cadence ?? "US_POST_MARKET"));
  const [intervalMinutes, setIntervalMinutes] = useState(String(source?.interval_minutes ?? 60));
  const [status, setStatus] = useState(String(source?.status ?? "ACTIVE"));
  const [validUntil, setValidUntil] = useState(asLocalDateTime(source?.valid_until));
  const [tradePlanId, setTradePlanId] = useState(String(source?.trade_plan_id ?? ""));
  const [tradePlanVersion, setTradePlanVersion] = useState(String(source?.trade_plan_version ?? ""));
  const [compilePlanConditions, setCompilePlanConditions] = useState(initialCompilePlanConditions);
  const initialJudgment = (source?.judgment_policy ?? {}) as Dict;
  const [judgmentEnabled, setJudgmentEnabled] = useState(Boolean(source?.judgment_policy));
  const [judgmentPlaybook, setJudgmentPlaybook] = useState(String(initialJudgment.playbook ?? ""));
  const [judgmentInstruments, setJudgmentInstruments] = useState(
    Array.isArray(initialJudgment.reference_instrument_ids)
      ? initialJudgment.reference_instrument_ids.join("\n")
      : "",
  );
  const [relativePairs, setRelativePairs] = useState(
    Array.isArray(initialJudgment.relative_strength_pairs)
      ? initialJudgment.relative_strength_pairs
        .map((item) => Array.isArray(item) ? item.join(" | ") : "")
        .join("\n")
      : "",
  );
  const [confirmedState, setConfirmedState] = useState(
    JSON.stringify(initialJudgment.confirmed_state ?? {}, null, 2),
  );
  const [rules, setRules] = useState<RuleDraft[]>(
    sourceRules.length ? sourceRules.map((rule) => fromMonitorRule(rule, primaryInitial)) : initialCompilePlanConditions ? [] : [blankRule(primaryInitial)],
  );
  const [resolving, setResolving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<unknown>(null);
  const [idempotencyKey] = useState(
    () => `console-monitor-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );

  function updateRule(index: number, patch: Partial<RuleDraft>) {
    setRules((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  }

  function updateMarket(nextMarket: ResolverMarket) {
    setMarket(nextMarket);
    const postMarketCadences = new Set([
      "A_SHARE_POST_MARKET",
      "US_POST_MARKET",
      "KR_POST_MARKET",
    ]);
    if (postMarketCadences.has(cadence)) {
      setCadence(`${nextMarket}_POST_MARKET`);
    }
  }

  async function resolveInstrument() {
    if (!symbolQuery.trim()) return;
    setResolving(true);
    setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "instrument_resolve",
        arguments: { market, query: symbolQuery.trim() },
        preserve_full_result: true,
      });
      const envelope = response.result as Dict | undefined;
      const data = envelope?.data as Dict | undefined;
      const instrument = data?.instrument as Dict | undefined;
      const instrumentId = typeof instrument?.instrument_id === "string" ? instrument.instrument_id : "";
      if (!instrumentId) throw new Error("未找到唯一标的。请检查市场和符号。");
      setPrimaryInstrumentId(instrumentId);
      setRules((items) => items.map((item) => item.instrument_id ? item : { ...item, instrument_id: instrumentId }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "标的解析失败");
    } finally {
      setResolving(false);
    }
  }

  function normalizedRules(): Dict[] {
    return rules.map((rule) => {
      const base: Dict = {
        rule_code: rule.rule_code.trim(),
        description: rule.description.trim(),
        rule_type: rule.rule_type,
        severity: rule.severity,
        max_fact_age_seconds: Number(rule.max_fact_age_seconds),
      };
      if (rule.rule_type === "PRICE_ABOVE" || rule.rule_type === "PRICE_BELOW") {
        return { ...base, instrument_id: rule.instrument_id.trim(), price_threshold: rule.price_threshold.trim() };
      }
      if (rule.rule_type === "RISK_OVERALL_AT_LEAST") {
        return { ...base, risk_status_threshold: rule.risk_status_threshold };
      }
      return {
        ...base,
        ...(rule.instrument_id.trim() ? { instrument_id: rule.instrument_id.trim() } : {}),
        fact_type: rule.fact_type,
        metric_key: rule.metric_key.trim(),
        comparator: rule.comparator,
        ...(rule.comparator !== "OCCURRED" ? { numeric_threshold: rule.numeric_threshold.trim() } : {}),
        ...(rule.recovery_threshold.trim() ? { recovery_threshold: rule.recovery_threshold.trim() } : {}),
        ...(rule.fact_type === "TECHNICAL" ? { technical_interval: rule.technical_interval } : {}),
        ...(rule.event_after ? { event_after: new Date(rule.event_after).toISOString() } : {}),
      };
    });
  }

  function validate(): string | null {
    if (!name.trim()) return "输入监控名称。";
    if (rules.length === 0 && !compilePlanConditions) return "除非整合了交易计划条件，否则至少需要满足一个条件。";
    if (Boolean(tradePlanId.trim()) !== Boolean(tradePlanVersion.trim())) return "交易计划 ID 和版本必须同时提供。";
    if (compilePlanConditions && !tradePlanId.trim()) return "编译交易计划条件需要交易计划 ID 和版本。";
    for (const [index, rule] of rules.entries()) {
      if (!rule.rule_code.trim()) return `条件 ${index + 1} 缺少规则代码。`;
      if (!rule.description.trim()) return `条件 ${index + 1} 缺少条件说明。`;
      if (!Number.isInteger(Number(rule.max_fact_age_seconds)) || Number(rule.max_fact_age_seconds) <= 0) return `条件 ${index + 1} 事实年龄必须是正整数秒数。`;
      if ((rule.rule_type === "PRICE_ABOVE" || rule.rule_type === "PRICE_BELOW") && (!rule.instrument_id.trim() || !(Number(rule.price_threshold) > 0))) return `价格条件 ${index + 1} 需要一个标的和一个正阈值。`;
      if (rule.rule_type === "FACT_COMPARISON" && !rule.metric_key.trim()) return `事实条件 ${index + 1} 需要一个指标键。`;
      if (rule.rule_type === "FACT_COMPARISON" && requiresInstrument(rule) && !rule.instrument_id.trim()) return `${rule.fact_type} 条件 ${index + 1} 需要一个交易品种。`;
      if (rule.rule_type === "FACT_COMPARISON" && rule.fact_type === "COMPANY_EVENT" && rule.comparator !== "OCCURRED") return `公司事件条件 ${index + 1} 必须使用 OCCURRED。`;
      if (rule.rule_type === "FACT_COMPARISON" && rule.fact_type === "PORTFOLIO_RISK" && rule.metric_key !== "overall_status") return `组合风险状况 ${index + 1} 必须使用 overall_status。`;
      if (rule.rule_type === "FACT_COMPARISON" && rule.comparator !== "OCCURRED" && (!rule.numeric_threshold.trim() || !Number.isFinite(Number(rule.numeric_threshold)))) return `事实条件 ${index + 1} 需要数值阈值。`;
      if (rule.recovery_threshold.trim() && !Number.isFinite(Number(rule.recovery_threshold))) return `恢复阈值 ${index + 1} 必须为数值型。`;
      if (rule.rule_type === "FACT_COMPARISON" && rule.fact_type === "SENTIMENT" && rule.metric_key.trim().startsWith("polymarket:")) {
        if (requiresInstrument(rule)) return `请核对条件 ${index + 1} 的预测市场合约编号。`;
        const movement = rule.metric_key.includes(":delta:");
        if (rule.comparator === "OCCURRED" || [rule.numeric_threshold, rule.recovery_threshold].some(
          value => Number(value) < (movement ? -100 : 0) || Number(value) > 100,
        )) return movement ? "变动阈值须在 -100 到 100 个百分点之间。" : "预测市场的触发和恢复阈值均须在 0 到 100 之间。";
      }
      if (rule.recovery_threshold.trim() && ["EQ", "OCCURRED"].includes(rule.comparator)) return `对比项 ${index + 1} 不支持恢复阈值。`;
      if (rule.recovery_threshold.trim() && ["GT", "GTE"].includes(rule.comparator) && Number(rule.recovery_threshold) >= Number(rule.numeric_threshold)) return `恢复阈值 ${index + 1} 必须低于上升规则的触发阈值。`;
      if (rule.recovery_threshold.trim() && ["LT", "LTE"].includes(rule.comparator) && Number(rule.recovery_threshold) <= Number(rule.numeric_threshold)) return `恢复阈值 ${index + 1} 必须高于下行规则的触发阈值。`;
    }
    if (cadence === "INTERVAL" && (Number(intervalMinutes) < 60 || Number(intervalMinutes) % 60 !== 0)) return "监控间隔至少为 60 分钟，且必须是 60 分钟的整数倍。";
    if (judgmentEnabled) {
      if (!judgmentPlaybook.trim()) return "LLM 判断需要一个经验手册。";
      if (!judgmentInstruments.split("\n").some((item) => item.trim())) return "LLM 判断需至少有一个参考标的。";
      try { JSON.parse(confirmedState); } catch { return "确认状态必须为有效 JSON。"; }
      for (const line of relativePairs.split("\n").filter((item) => item.trim())) {
        if (line.split("|").map((item) => item.trim()).length !== 3) return "每条相对强度线必须包含：名称 | 分子标的 | 分母标的。";
      }
    }
    return null;
  }

  async function submit() {
    const validation = validate();
    if (validation) { setError(validation); return; }
    const request: Dict = {
      operation: editing ? "update" : "create",
      name: name.trim(),
      cadence,
      confirmed_by: "user",
      idempotency_key: idempotencyKey,
      rules: normalizedRules(),
      ...(tradePlanId.trim() ? { trade_plan_id: tradePlanId.trim(), trade_plan_version: Number(tradePlanVersion), compile_trade_plan_conditions: compilePlanConditions } : {}),
      ...(primaryInstrumentId ? { primary_instrument_id: primaryInstrumentId } : {}),
      ...(subjectId.trim() ? { case_id: subjectId.trim() } : {}),
      ...(cadence === "INTERVAL" ? { interval_minutes: Number(intervalMinutes) } : {}),
      ...(validUntil ? { valid_until: new Date(validUntil).toISOString() } : {}),
      ...(judgmentEnabled ? {
        judgment_policy: {
          playbook: judgmentPlaybook.trim(),
          reference_instrument_ids: judgmentInstruments.split("\n").map((item) => item.trim()).filter(Boolean),
          relative_strength_pairs: relativePairs.split("\n").map((line) => line.split("|").map((item) => item.trim())).filter((item) => item.length === 3).map(([pairName, numerator, denominator]) => ({ name: pairName, numerator_instrument_id: numerator, denominator_instrument_id: denominator })),
          confirmed_state: JSON.parse(confirmedState),
        },
      } : {}),
      ...(editing ? {
        monitor_id: initialMonitor?.monitor_id,
        expected_version: initialMonitor?.version,
        status,
      } : {}),
    };
    setSaving(true);
    setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "monitor_manage",
        arguments: { request },
        confirmation: "monitor_manage",
      });
      const envelope = response.result as Dict | undefined;
      if (envelope?.ok === false) {
        throw new Error(displayJson(envelope.errors ?? "无法保存监控"));
      }
      setReceipt(response);
      onSaved(response);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存监控");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`monitor-editor${embedded ? " monitor-editor-embedded" : ""}`}>
      <header><div><p className="card-kicker">监控构建器</p><h2>{editing ? "编辑监控" : "新增监控"}</h2></div><Button className="close-button" type="button" onClick={onClose}>关闭</Button></header>
      <div className="monitor-form-grid">
        <label><FieldLabel required>名称</FieldLabel><Input required value={name} onChange={(event) => setName(event.target.value)} placeholder="示例：TTWO 关键水平监控" /></label>
        <label><span>研究标的 ID（可选）</span><Input value={subjectId} onChange={(event) => setSubjectId(event.target.value)} placeholder="case_…" /></label>
        <div className="instrument-resolver"><label><span>市场</span><Select value={market} onChange={(event) => updateMarket(event.target.value as ResolverMarket)}><option value="US">US</option><option value="A_SHARE">A股</option><option value="KR">韩国</option></Select></label><label><span>标的符号/名称</span><Input value={symbolQuery} onChange={(event) => setSymbolQuery(event.target.value)} placeholder="TTWO / 600519 / 005930" /></label><ActionButton onClick={resolveInstrument} busy={resolving}>标为已解决</ActionButton></div>
        <label><span>主要标的 ID</span><Input value={primaryInstrumentId} onChange={(event) => setPrimaryInstrumentId(event.target.value)} placeholder="equity:US:TTWO" /><small>匹配标的后自动填写，也可直接输入标准标识。</small></label>
        <label><span>交易计划 ID（可选）</span><Input value={tradePlanId} onChange={(event) => setTradePlanId(event.target.value)} placeholder="trade_plan_…" /></label>
        <label><span>交易计划版本</span><Input type="number" min="1" step="1" value={tradePlanVersion} onChange={(event) => setTradePlanVersion(event.target.value)} disabled={!tradePlanId.trim()} /></label>
        <label className="monitor-plan-compile"><span>计划条件</span><span><Input type="checkbox" checked={compilePlanConditions} disabled={!tradePlanId.trim()} onChange={(event) => setCompilePlanConditions(event.target.checked)} /> 编译可监控条件</span><small>使用确切确认的交易计划版本，手动条件仍位于监控之外。</small></label>
        <label><FieldLabel required>节奏</FieldLabel><Select required value={cadence} onChange={(event) => setCadence(event.target.value)}><option value="ON_DEMAND">按需</option><option value="INTERVAL">固定间隔</option><option value="A_SHARE_POST_MARKET">A股盘后市场</option><option value="US_POST_MARKET">美国盘后市场</option><option value="KR_POST_MARKET">韩国盘后</option></Select></label>
        {cadence === "INTERVAL" && <label><FieldLabel required>间隔分钟</FieldLabel><Input required type="number" min="60" step="60" value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} /></label>}
        {editing && <label><FieldLabel required>状态</FieldLabel><Select required value={status} onChange={(event) => setStatus(event.target.value)}><option value="ACTIVE">生效中</option><option value="PAUSED">已暂停</option><option value="ARCHIVED">已归档</option></Select></label>}
        <label><span>有效期限（可选）</span><Input type="datetime-local" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} /></label>
      </div>

      <div className="judgment-editor">
        <label className="judgment-toggle"><Input type="checkbox" checked={judgmentEnabled} onChange={(event) => setJudgmentEnabled(event.target.checked)} /><span>启用复合大语言模型判断</span></label>
        <p>监控仍按已设规则触发。模型只解读经核实的数据，无法更改已确认的持仓、阶段或订单。</p>
        {judgmentEnabled && <div className="judgment-editor-grid">
          <label className="wide"><FieldLabel required>经验手册</FieldLabel><Textarea required rows={10} value={judgmentPlaybook} onChange={(event) => setJudgmentPlaybook(event.target.value)} placeholder="描述跨资产的关系、阶段、触发条件及通知要求。" /></label>
          <label><FieldLabel required>参考标的（每行一个标的 ID）</FieldLabel><Textarea required rows={7} value={judgmentInstruments} onChange={(event) => setJudgmentInstruments(event.target.value)} placeholder={"commodity_spot:OTC:XAUUSD\netf:US:GDX\netf:US:GLD"} /></label>
          <label><span>相对强度（名称 | 分子 | 分母）</span><Textarea rows={7} value={relativePairs} onChange={(event) => setRelativePairs(event.target.value)} placeholder="GDX_GLD | etf:US:GDX | etf:US:GLD" /></label>
          <label className="wide"><FieldLabel required>用户确认状态（JSON）</FieldLabel><Textarea required rows={7} value={confirmedState} onChange={(event) => setConfirmedState(event.target.value)} placeholder={'{"confirmed_position":50,"phase_B_remaining":"150-200"}'} /></label>
        </div>}
      </div>

      <div className="rules-heading"><div><p className="card-kicker"><RequiredMark />条件</p><h3>触发条件</h3></div><ActionButton onClick={() => setRules((items) => [...items, blankRule(primaryInstrumentId)])}>添加条件</ActionButton></div>
      <div className="rule-editor-list">
        {rules.map((rule, index) => (
          <article className="rule-editor" key={`rule-${index}`}>
            <header><strong>条件 {index + 1}</strong><Button type="button" onClick={() => setRules((items) => items.filter((_, itemIndex) => itemIndex !== index))}>删除</Button></header>
            <div className="rule-editor-grid">
              <label><FieldLabel required>规则代码</FieldLabel><Input required value={rule.rule_code} onChange={(event) => updateRule(index, { rule_code: event.target.value.toUpperCase().replaceAll(" ", "_") })} placeholder="TTWO_FIRST_ZONE_FAIL" /><small>机器身份稳定，请在阈值字段中输入实际级别。</small></label>
              <label className="rule-description-input"><FieldLabel required>人类含义</FieldLabel><Input required value={rule.description} onChange={(event) => updateRule(index, { description: event.target.value })} placeholder="示例：首个支撑位失败" maxLength={500} /></label>
              <label><FieldLabel required>类型</FieldLabel><Select required value={rule.rule_type} onChange={(event) => updateRule(index, { rule_type: event.target.value as RuleType })}><option value="PRICE_ABOVE">价格高于</option><option value="PRICE_BELOW">价格低于</option><option value="FACT_COMPARISON">事实对比</option><option value="RISK_OVERALL_AT_LEAST">组合风险至少</option></Select></label>
              <label><FieldLabel required>严重程度</FieldLabel><Select required value={rule.severity} onChange={(event) => updateRule(index, { severity: event.target.value as RuleDraft["severity"] })}><option value="INFO">提示</option><option value="MEDIUM">中</option><option value="HIGH">高</option></Select></label>
              <label><FieldLabel required>数据最长有效期（秒）</FieldLabel><Input required type="number" min="1" value={rule.max_fact_age_seconds} onChange={(event) => updateRule(index, { max_fact_age_seconds: event.target.value })} /></label>
              {(rule.rule_type === "PRICE_ABOVE" || rule.rule_type === "PRICE_BELOW") && <><label><FieldLabel required>标的</FieldLabel><Input required value={rule.instrument_id} onChange={(event) => updateRule(index, { instrument_id: event.target.value })} placeholder={primaryInstrumentId || "equity:US:TTWO"} /></label><label><FieldLabel required>价格阈值</FieldLabel><Input required inputMode="decimal" value={rule.price_threshold} onChange={(event) => updateRule(index, { price_threshold: event.target.value })} placeholder="250.00" /></label></>}
              {rule.rule_type === "RISK_OVERALL_AT_LEAST" && <label><FieldLabel required>风险阈值</FieldLabel><Select required value={rule.risk_status_threshold} onChange={(event) => updateRule(index, { risk_status_threshold: event.target.value as RuleDraft["risk_status_threshold"] })}><option value="WARN">注意</option><option value="BREACH">超限</option></Select></label>}
              {rule.rule_type === "FACT_COMPARISON" && <>
                <label><FieldLabel required={requiresInstrument(rule)}>标的</FieldLabel><Input required={requiresInstrument(rule)} value={rule.instrument_id} onChange={(event) => updateRule(index, { instrument_id: event.target.value })} placeholder={requiresInstrument(rule) ? (primaryInstrumentId || "equity:US:TTWO") : "此事实类型通常不需要指定标的"} /></label>
                {rule.fact_type === "SENTIMENT" && !requiresInstrument(rule) && <>
                  <label><FieldLabel>监控指标</FieldLabel>
                    <Select value={rule.metric_key.split(":")[3] ?? "price"} onChange={event => {
                      const span = event.target.value;
                      const prefix = rule.metric_key.split(":").slice(0,2).join(":");
                      updateRule(index, { metric_key: prefix + (span === "price" ? "" : ":delta:" + span),
                        numeric_threshold: "", recovery_threshold: "", comparator: "GTE" });
                    }}>
                      <option value="price">“是”的概率（%）</option>
                      {[1, 6, 24].map(hours => <option value={hours} key={hours}>{hours} 小时变化（百分点）</option>)}
                    </Select>
                  </label>
                  {rule.metric_key.includes(":delta:") && <p>上涨为正，下跌为负。下跌提醒请选择“小于等于”并填写负数。缺少连续小时报价时不触发。</p>}
                </>}
                <label><FieldLabel required>事实类型</FieldLabel><Select required value={rule.fact_type} onChange={(event) => updateRule(index, factTypePatch(event.target.value))}>{FACT_TYPES.map((value) => <option value={value} key={value}>{displayCode(value)}</option>)}</Select></label>
                <label><FieldLabel required>{rule.fact_type === "TECHNICAL" ? "技术指标" : "指标键"}</FieldLabel><Input required list={rule.fact_type === "TECHNICAL" ? "technical-metric-presets" : undefined} value={rule.metric_key} onChange={(event) => updateRule(index, { metric_key: event.target.value })} placeholder={FACT_CONFIG[rule.fact_type]?.placeholder} readOnly={["PRICE", "VOLUME", "PORTFOLIO_RISK"].includes(rule.fact_type)} /><small>{FACT_CONFIG[rule.fact_type]?.help}</small></label>
                {rule.fact_type === "TECHNICAL" && <label><FieldLabel required>指标区间</FieldLabel><Select required value={rule.technical_interval} onChange={(event) => updateRule(index, { technical_interval: event.target.value as "1d" | "1w" })}><option value="1d">每日</option><option value="1w">每周</option></Select></label>}
                <label><FieldLabel required>对比项</FieldLabel><Select required value={rule.comparator} onChange={(event) => updateRule(index, { comparator: event.target.value as RuleDraft["comparator"] })} disabled={rule.fact_type === "COMPANY_EVENT"}><option value="GT">&gt;</option><option value="GTE">≥</option><option value="LT">&lt;</option><option value="LTE">≤</option><option value="EQ">=</option><option value="OCCURRED">发生时间</option></Select></label>
                {rule.comparator !== "OCCURRED" && <><label><FieldLabel required>触发阈值</FieldLabel><Input required inputMode="decimal" value={rule.numeric_threshold} onChange={(event) => updateRule(index, { numeric_threshold: event.target.value })} /></label><label><span>恢复阈值</span><Input inputMode="decimal" value={rule.recovery_threshold} onChange={(event) => updateRule(index, { recovery_threshold: event.target.value })} placeholder={rule.comparator === "LT" || rule.comparator === "LTE" ? "示例：RSI 在30触发，于35恢复" : "示例：RSI 在70处触发，于65处回升"} /><small>创建滞后带以防止接近阈值时反复发出警报。</small></label></>}
                <label><span>事件开始时间（可选）</span><Input type="datetime-local" value={rule.event_after} onChange={(event) => updateRule(index, { event_after: event.target.value })} /></label>
              </>}
            </div>
          </article>
        ))}
      </div>
      <datalist id="technical-metric-presets">{TECHNICAL_METRICS.map((metric) => <option value={metric} key={metric} />)}</datalist>
      <ErrorNote>{error}</ErrorNote>
      {receipt !== null && <div className="save-success"><Badge value="SUCCEEDED" /> 监控已保存。</div>}
      <FormActions><small>保存会创建一个不可变版本，且永远不会修改投资判断、持仓或订单。</small><Button className="close-button" type="button" onClick={onClose}>取消</Button><ActionButton primary onClick={submit} busy={saving}>{editing ? "保存新版本" : "创建监控"}</ActionButton></FormActions>
    </section>
  );
}
