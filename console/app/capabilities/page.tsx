"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ConsoleShell } from "../components/console-shell";
import {
  InteractiveTechnicalChart,
  type InteractiveTechnicalScene,
} from "../components/interactive-technical-chart";
import { ActionGroup, Disclosure, ErrorNote, ActionButton, Badge, Card, DataBoundary, FieldLabel, PageActionMenu, displayJson,
  Button,
  Input,
  LinkButton,
  Select,
  Textarea,
  Table,
} from "../components/ui";
import { postApi, useApi } from "../lib/api";

type Capability = {
  name: string;
  group: string;
  description: string;
  operations: string[];
  read_only: boolean;
  open_world: boolean;
  destructive: boolean;
  effect: string;
  confirmation_required: boolean;
  input_schema: Record<string, unknown>;
};

type JsonSchema = Record<string, unknown>;
type Dict = Record<string, unknown>;
type UsageRow = { source: string; capability: string; operation: string; calls: number };
type UsageSnapshot = {
  rows: UsageRow[];
  initialized: boolean;
  completeness: string;
  inventory: { public_tools: number; capabilities: number; operations: number };
};

const MARKET_OPTIONS = [
  { value: "US", label: "US" },
  { value: "A_SHARE", label: "A股" },
  { value: "KR", label: "KR" },
  { value: "CME", label: "CME" },
  { value: "OTC", label: "OTC" },
];

function dereference(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const reference = schema.$ref;
  if (typeof reference !== "string" || !reference.startsWith("#/$defs/")) return schema;
  const name = reference.slice("#/$defs/".length);
  const definitions = root.$defs;
  if (!definitions || typeof definitions !== "object") return schema;
  const target = (definitions as Record<string, unknown>)[name];
  return target && typeof target === "object" ? target as JsonSchema : schema;
}

function placeholderFor(schema: JsonSchema, root: JsonSchema, key: string): unknown {
  const resolved = dereference(schema, root);
  if ("const" in resolved) return resolved.const;
  if (key === "idempotency_key") return `console-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (key === "confirmed_by" || key === "reviewed_by") return "user";
  const anyOf = resolved.anyOf;
  if (Array.isArray(anyOf)) {
    const candidate = anyOf.find((item) => item && typeof item === "object" && (item as JsonSchema).type !== "null");
    if (candidate && typeof candidate === "object") return placeholderFor(candidate as JsonSchema, root, key);
  }
  if (resolved.type === "array") return [];
  if (resolved.type === "object") return requiredObject(resolved, root);
  if (resolved.type === "boolean") return false;
  if (resolved.type === "integer" || resolved.type === "number") return 0;
  return "";
}

function requiredObject(schema: JsonSchema, root: JsonSchema): Record<string, unknown> {
  const properties = schema.properties;
  const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
  if (!properties || typeof properties !== "object") return {};
  const values: Record<string, unknown> = {};
  for (const key of required) {
    const property = (properties as Record<string, unknown>)[key];
    if (property && typeof property === "object") values[key] = placeholderFor(property as JsonSchema, root, key);
  }
  return values;
}

function argumentsTemplate(schema: JsonSchema, operation?: string): Record<string, unknown> {
  if (!operation) return requiredObject(schema, schema);
  const definitions = schema.$defs;
  if (definitions && typeof definitions === "object") {
    for (const candidate of Object.values(definitions as Record<string, unknown>)) {
      if (!candidate || typeof candidate !== "object") continue;
      const properties = (candidate as JsonSchema).properties;
      if (!properties || typeof properties !== "object") continue;
      const operationSchema = (properties as Record<string, unknown>).operation;
      if (operationSchema && typeof operationSchema === "object" && (operationSchema as JsonSchema).const === operation) {
        return { request: requiredObject(candidate as JsonSchema, schema) };
      }
    }
  }
  return { request: { operation } };
}

function toolImages(value: unknown): Array<{ data: string; mimeType: string }> {
  const images: Array<{ data: string; mimeType: string }> = [];
  function visit(candidate: unknown) {
    if (Array.isArray(candidate)) {
      candidate.forEach(visit);
      return;
    }
    if (!candidate || typeof candidate !== "object") return;
    const record = candidate as Record<string, unknown>;
    const mimeType = typeof record.mimeType === "string" ? record.mimeType : typeof record.mime_type === "string" ? record.mime_type : "";
    if (record.type === "image" && typeof record.data === "string" && mimeType.startsWith("image/")) {
      images.push({ data: record.data, mimeType });
      return;
    }
    Object.values(record).forEach(visit);
  }
  visit(value);
  return images;
}

function interactiveScene(value: unknown): InteractiveTechnicalScene | null {
  if (!value || typeof value !== "object") return null;
  const data = (value as Dict).data;
  if (!data || typeof data !== "object") return null;
  const candidate = data as Dict;
  if (
    typeof candidate.instrument_id !== "string"
    || (candidate.bars_interval !== "1d" && candidate.bars_interval !== "1w")
    || !Array.isArray(candidate.bars)
    || !Array.isArray(candidate.timeframes)
    || typeof candidate.price_basis !== "string"
  ) return null;
  return candidate as InteractiveTechnicalScene;
}

function receiptWithoutBars(response: Dict): Dict {
  const envelope = response.result;
  if (!envelope || typeof envelope !== "object") return response;
  const data = (envelope as Dict).data;
  if (!data || typeof data !== "object") return response;
  const boundedData = { ...(data as Dict) };
  delete boundedData.bars;
  return { ...response, result: { ...(envelope as Dict), data: boundedData } };
}

function MarketLens() {
  const [market, setMarket] = useState("US");
  const [query, setQuery] = useState("TTWO");
  const [instrumentId, setInstrumentId] = useState("equity:US:TTWO");
  const [chartInterval, setChartInterval] = useState<"1d" | "1w">("1d");
  const [scene, setScene] = useState<InteractiveTechnicalScene | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<unknown>(null);
  const images = useMemo(() => toolImages(result), [result]);

  async function invoke(toolName: string, argumentsValue: Dict) {
    setRunning(toolName); setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: toolName, arguments: argumentsValue });
      setResult(response);
      if (toolName === "instrument_resolve") {
        const envelope = response.result as Dict | undefined;
        const data = envelope?.data as Dict | undefined;
        const resolved = data?.instrument_id ?? (data?.instrument as Dict | undefined)?.instrument_id;
        if (typeof resolved === "string") {
          setInstrumentId(resolved);
          setScene(null);
        }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "事实检索失败"); }
    finally { setRunning(null); }
  }

  async function loadInteractiveChart() {
    setRunning("interactive_chart");
    setError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", {
        tool_name: "technical_get_snapshot",
        arguments: {
          instrument_id: instrumentId,
          lookback_sessions: chartInterval === "1w" ? 1000 : 500,
          intervals: [chartInterval],
          include_bars: true,
        },
        preserve_full_result: true,
      });
      const envelope = response.result as Dict | undefined;
      if (envelope?.ok !== true) throw new Error("交互式图表数据不可用");
      const parsed = interactiveScene(envelope);
      if (!parsed || parsed.bars.length === 0) throw new Error("交互式图表未返回可用的K线");
      setScene(parsed);
      setResult(receiptWithoutBars(response));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "交互式图表加载失败");
    } finally {
      setRunning(null);
    }
  }

  return (
    <Card className="market-lens" kicker="市场与技术视角" title="图表工作区">
      <p className="card-note">确定一个标的后，可查看来源事实或打开交互式图表。SMC 叠加层仍为确定性证据，图表指标和绘图不会生成交易指令。</p>
      <LinkButton href={`/charts?instrument_id=${encodeURIComponent(instrumentId)}`}>打开专用图表工作区</LinkButton>
      <div className="market-lens-controls">
        <label><FieldLabel required>市场</FieldLabel><Select required value={market} onChange={(event) => setMarket(event.target.value)}>{MARKET_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>
        <label><FieldLabel required>符号 / 查询</FieldLabel><Input required value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <ActionButton busy={running === "instrument_resolve"} onClick={() => { void invoke("instrument_resolve", { market, query, asset_type: null }); }}>标为已解决</ActionButton>
        <label className="market-lens-instrument"><FieldLabel required>标的代码</FieldLabel><Input required value={instrumentId} onChange={(event) => { setInstrumentId(event.target.value); setScene(null); }} /></label>
        <label><FieldLabel required>图表周期</FieldLabel><Select required value={chartInterval} onChange={(event) => { setChartInterval(event.target.value as "1d" | "1w"); setScene(null); }}><option value="1d">每日</option><option value="1w">每周</option></Select></label>
        <ActionButton busy={running === "interactive_chart"} onClick={() => { void loadInteractiveChart(); }}>打开图表</ActionButton>
        <ActionButton busy={running === "market_data_get"} onClick={() => { void invoke("market_data_get", { request: { operation: "quote", instrument_id: instrumentId } }); }}>行情</ActionButton>
        <ActionButton busy={running === "technical_get_snapshot"} onClick={() => { void invoke("technical_get_snapshot", { instrument_id: instrumentId, lookback_sessions: 260, intervals: ["1d", "1w"] }); }}>技术分析</ActionButton>
        <ActionButton busy={running === "technical_render_chart"} onClick={() => { void invoke("technical_render_chart", { instrument_id: instrumentId, interval: chartInterval, lookback_sessions: 500 }); }}>导出为 PNG</ActionButton>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {scene && <InteractiveTechnicalChart scene={scene} />}
      {images.length > 0 && <div className="market-lens-images">{images.map((item, index) => <img alt={`${instrumentId} 技术图表 ${index + 1}`} key={`${item.mimeType}-${index}`} src={`data:${item.mimeType};base64,${item.data}`} />)}</div>}
      {result !== null && <Disclosure className="run-receipt" title="事实回执" variant="code"><pre>{displayJson(result)}</pre></Disclosure>}
    </Card>
  );
}

export default function CapabilitiesPage() {
  const result = useApi<{ count: number; items: Capability[] }>("/api/capabilities");
  const usage = useApi<UsageSnapshot>("/api/capability-usage");
  const usageRows = useMemo(() => {
    const grouped = new Map<string, UsageRow>();
    for (const row of usage.data?.rows ?? []) {
      const key = `${row.source}:${row.capability}:${row.operation}`;
      const prior = grouped.get(key);
      grouped.set(key, { ...row, calls: (prior?.calls ?? 0) + row.calls });
    }
    return [...grouped.values()].sort((a, b) => b.calls - a.calls).slice(0, 10);
  }, [usage.data]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Capability | null>(null);
  const [argumentsText, setArgumentsText] = useState("{}");
  const [confirmed, setConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<unknown>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [groupDisclosureRevision, setGroupDisclosureRevision] = useState(0);
  const items = useMemo(() => result.data?.items ?? [], [result.data?.items]);
  const [handoffLoaded, setHandoffLoaded] = useState(false);
  useEffect(() => {
    if (handoffLoaded || !items.length) return;
    setHandoffLoaded(true);
    const params = new URLSearchParams(window.location.search);
    if (params.get("workflow") !== "order-preview") return;
    const capability = items.find(item => item.name === "broker_order_manage");
    if (!capability) return;
    const draft = argumentsTemplate(capability.input_schema, "preview");
    const request = draft.request && typeof draft.request === "object" ? draft.request as Dict : {};
    draft.request = { ...request, operation: "preview", case_id: params.get("subject_id"), trade_plan_id: params.get("plan_id"), trade_plan_version: Number(params.get("plan_version")) };
    setSelected(capability); setArgumentsText(JSON.stringify(draft, null, 2));
    setConfirmed(false);
  }, [items, handoffLoaded]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? items.filter((item) => [item.name, item.group, item.description, ...item.operations].join(" ").toLowerCase().includes(needle)) : items;
  }, [items, query]);
  const groups = useMemo(() => Map.groupBy(filtered, (item) => item.group), [filtered]);
  const images = useMemo(() => toolImages(runResult), [runResult]);

  function setGroupExpanded(group: string, expanded: boolean) {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (expanded) next.add(group);
      else next.delete(group);
      return next;
    });
  }

  function openWorkbench(capability: Capability, operation?: string) {
    setSelected(capability);
    setArgumentsText(
      JSON.stringify(argumentsTemplate(capability.input_schema, operation), null, 2),
    );
    setConfirmed(false);
    setRunError(null);
    setRunResult(null);
    setCopyState("idle");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function copyResult() {
    if (runResult === null) return;
    try {
      await navigator.clipboard.writeText(displayJson(runResult));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  async function invoke() {
    if (!selected) return;
    let argumentsValue: Record<string, unknown>;
    try {
      argumentsValue = JSON.parse(argumentsText) as Record<string, unknown>;
    } catch {
      setRunError("参数不是有效的 JSON。");
      return;
    }
    if (selected.confirmation_required && !confirmed) {
      setRunError("需要明确确认。后端仍强制执行其幂等性和用户确认检查。");
      return;
    }
    setRunning(true);
    setRunError(null);
    try {
      const value = await postApi<unknown>("/api/tools/invoke", {
        tool_name: selected.name,
        arguments: argumentsValue,
        confirmation: selected.confirmation_required ? selected.name : null,
      });
      setRunResult(value);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "执行失败");
    } finally {
      setRunning(false);
    }
  }

  return (
    <ConsoleShell active="capabilities" pageActions={<PageActionMenu ariaLabel="功能页面操作" items={[
      { id: "refresh", label: result.loading ? "刷新中…" : "刷新", description: "重新加载能力库存及记录的使用情况", icon: <RefreshCw aria-hidden="true" className={result.loading ? "spin" : undefined} />, disabled: result.loading, onSelect: () => { result.refresh(); usage.refresh(); } },
    ]} />}>
      <DataBoundary loading={result.loading} error={result.error}>
        <Card kicker="观察到的活动" title="能力使用情况">
          <p className="card-note">{usage.data?.inventory?.public_tools ?? "—"} 个公开工具 · {usage.data?.inventory?.capabilities ?? "—"} 项业务能力 · {usage.data?.inventory?.operations ?? "—"} 项操作</p>
          <p className="card-note">记录了过去30天的调用。未包含直接服务调用和在派单前被拒的请求。无观察结果并不表示未使用。</p>
          <ErrorNote>{usage.error}</ErrorNote>
          {usage.data?.completeness === "unavailable" ? <p role="status">使用证据暂时不可用。</p> : null}
          {usageRows.length ? <Disclosure title="常用操作">
            <Table>
              <thead><tr><th>能力</th><th>操作</th><th>频道</th><th>调用次数</th></tr></thead>
              <tbody>{usageRows.map((row) => <tr key={`${row.source}:${row.capability}:${row.operation}`}><td>{row.capability}</td><td>{row.operation === "__direct__" ? "直接" : displayCode(row.operation)}</td><td>{displayCode(row.source)}</td><td>{row.calls}</td></tr>)}</tbody>
            </Table>
          </Disclosure> : <p className="card-note">{usage.loading ? "加载使用证据…" : "目前尚无记录的调用事件。"}</p>}
        </Card>
        <MarketLens />
        {selected && (
          <Card className="workbench" kicker="MCP 工具工作台" title={selected.name} action={<Button className="close-button" type="button" onClick={() => setSelected(null)}>关闭</Button>}>
            <div className="workbench-grid">
              <div>
                <p className="workbench-help">这里使用与 Codex 相同的 MCP 工具，根据参数定义预填必填项。写入仍需核对候选项、请求是否重复以及操作人权限。</p>
                {selected.operations.length > 0 && <div className="operation-picker">{selected.operations.map((operation) => <Button key={operation} type="button" onClick={() => openWorkbench(selected, operation)}>{displayCode(operation)}</Button>)}</div>}
                <label className="editor-label" htmlFor="tool-arguments"><b className="required-mark" aria-hidden="true">*</b>参数（JSON）</label>
                <Textarea required id="tool-arguments" className="json-editor" spellCheck={false} value={argumentsText} onChange={(event) => setArgumentsText(event.target.value)} />
                {selected.confirmation_required && <label className="confirmation-check"><Input required type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span><b className="required-mark" aria-hidden="true">*</b>我明确请求此受控操作，并理解该工具自身的确认字段仍有效。</span></label>}
                <ActionGroup className="workbench-actions"><ActionButton onClick={invoke} busy={running} tone={selected.destructive ? "warning" : "default"}>运行工具</ActionButton><Badge value={selected.confirmation_required ? "CONFIRM" : selected.effect} /></ActionGroup>
                <ErrorNote>{runError}</ErrorNote>
              </div>
              <div>
                <div className="result-head"><span>结果</span>{runResult !== null && <Button type="button" onClick={copyResult}>{copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}</Button>}</div>
                <span className="sr-only" aria-live="polite">{copyState === "copied" ? "结果已复制" : copyState === "failed" ? "复制失败" : ""}</span>
                {images.length > 0 && <div className="tool-images">{images.map((item, index) => (
                  <img alt={`技术图表 ${index + 1}`} key={`${item.mimeType}-${index}`} src={`data:${item.mimeType};base64,${item.data}`} />
                ))}</div>}
                <pre className="result-view">{runResult === null ? "等待运行…" : displayJson(runResult)}</pre>
                <Disclosure className="schema-details" title="查看输入模式" variant="code"><pre>{displayJson(selected.input_schema)}</pre></Disclosure>
              </div>
            </div>
          </Card>
        )}
        <div className="workspace-controls capability-toolbar">
          <div className="search-box"><span>⌕</span><Input aria-label="搜索功能" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索工具、操作或描述…" /></div>
          <div className="toolbar-count"><strong>{filtered.length}</strong> / {result.data?.count ?? 0} 能力</div>
        </div>
        <div className="capability-groups">
          {[...groups.entries()].map(([group, capabilities]) => (
            <Disclosure
              className="capability-group"
              key={`${group}-${query.trim()}-${groupDisclosureRevision}`}
              title={displayCode(group)}
              meta={`${capabilities.length} 项功能`}
              defaultOpen={query.trim() !== "" || expandedGroups.has(group)}
              onToggle={(open) => {
                if (query.trim()) {
                  if (!open) setGroupDisclosureRevision((current) => current + 1);
                } else {
                  setGroupExpanded(group, open);
                }
              }}
            >
              <div className="capability-grid">
                {capabilities.map((capability) => (
                  <Card className="capability-card" key={capability.name}>
                    <div className="capability-title"><code>{capability.name}</code><Badge value={capability.confirmation_required ? "CONFIRM" : capability.effect} /></div>
                    <p>{capability.description || "无描述。"}</p>
                    <div className="operation-pills">
                      {capability.operations.length ? capability.operations.map((operation) => <Button type="button" onClick={() => openWorkbench(capability, operation)} key={operation}>{displayCode(operation)}</Button>) : <Button type="button" onClick={() => openWorkbench(capability)}>打开工具</Button>}
                    </div>
                    <footer><span>{capability.open_world ? "服务商访问" : "本地状态"}</span></footer>
                  </Card>
                ))}
              </div>
            </Disclosure>
          ))}
        </div>
      </DataBoundary>
    </ConsoleShell>
  );
}
