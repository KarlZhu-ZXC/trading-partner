"use client";

import { displayCode, displayChartStructure } from "../lib/display-code";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChartCandlestick, Download, Eraser, History, PencilRuler, RotateCcw } from "lucide-react";
import { ChartBarTable, ChartReadout, type DisplayBar } from "./chart-readout";
import dynamic from "next/dynamic";
import type {
  CandleType,
  Chart,
  DeepPartial,
  Styles,
} from "klinecharts";
import { collectUserDrawings, isPlainDrawingAnnotation, type DrawingCanvas, type UserChartDrawing } from "../lib/chart-drawings";
import { chartCutoffTime, chartZones, chartStructures, hasDateLabelTimes, type ChartStructure } from "../lib/chart-research-context";
import type { DayMarker } from "../lib/decision-archive";
import { historicalTime } from "../lib/historical-trade-plan";
import { postApi } from "../lib/api";
import { smcDisclosures } from "../lib/technical-disclosures";
import { Button, IconButton, Input, Select } from "./ui/controls";
import { ActionButton, Disclosure, ErrorNote, FieldLabel } from "./ui";
import styles from "../styles/technical-chart.module.css";

const SavedChartEvents = dynamic(() => import("./saved-chart-events").then(module => module.SavedChartEvents));

export type TechnicalWireBar = {
  timestamp: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};

type SmartMoneyZone = {
  kind: "order_block" | "breaker_block" | "fair_value_gap" | "premium" | "equilibrium" | "discount";
  scope: "internal" | "swing";
  direction: "bullish" | "bearish" | null;
  low: string;
  high: string;
  created_at: string;
  confirmed_at: string;
  status: string;
};

type SmartMoneyEvent = {
  scope: "internal" | "swing";
  event: "bos" | "choch";
  direction: "bullish" | "bearish";
  price: string;
  occurred_at: string;
  broken_swing_at: string;
};

type SmartMoneyLiquidityEvent = {
  kind: "wick_reclaim" | "body_reclaim" | "close_in_band" | "close_break" | "break_retest" | "break_failed";
  bar_at: string; open_price: string; extreme_price: string; close_price: string;
  breakout_at?: string | null;
};

type SmartMoneyLiquidity = {
  tolerance: string;
  kind: "equal_high" | "equal_low";
  price: string;
  first_swing_at: string;
  second_swing_at: string;
  confirmed_at: string;
  status: string;
  events?: SmartMoneyLiquidityEvent[] | null;
};

export type TechnicalChartTimeframe = {
  interval: "1d" | "1w";
  trend_state: string;
  metrics?: Array<{ name: string; value: string | null }>;
  smart_money: null | {
    swings?: Array<{ scope: string; label: string; price: string; occurred_at: string; confirmed_at: string }>;
    algorithm_version?: string;
    trend: string;
    atr_200_ready: boolean;
    limitations: string[];
    structure_events: SmartMoneyEvent[];
    order_blocks: SmartMoneyZone[];
    breaker_blocks?: SmartMoneyZone[] | null;
    fair_value_gaps: SmartMoneyZone[];
    liquidity_levels: SmartMoneyLiquidity[];
    value_zones: SmartMoneyZone[];
  };
};

export type InteractiveTechnicalScene = {
  instrument_id: string;
  bars_interval: "1d" | "1w";
  bars: TechnicalWireBar[];
  timeframes: TechnicalChartTimeframe[];
  price_basis: string;
  as_of?: string;
  algorithm_version?: string;
  fetched_at?: string; freshness?: string; sources?: Array<{ name: string; retrieved_at?: string }>;
};

type ChartColors = {
  ink: string;
  muted: string;
  line: string;
  panel: string;
  positive: string;
  negative: string;
  accent: string;
  amber: string;
};

type ZoneOverlayData = { color: string; fill: string; label: string };
type StructureOverlayData = { color: string; dashed: boolean; label: string };

const INDICATORS = ["EMA", "MA", "BOLL", "VOL", "MACD", "RSI", "KDJ"] as const;
const OVERLAY_INDICATORS = new Set(["EMA", "MA", "BOLL"]);
const DRAWING_TOOLS = [
  { name: "segment", label: "趋势线" },
  { name: "horizontalStraightLine", label: "水平线" },
  { name: "priceChannelLine", label: "价格通道" },
  { name: "parallelStraightLine", label: "平行线" },
  { name: "fibonacciLine", label: "斐波那契" },
  { name: "brush", label: "画笔" },
  { name: "simpleAnnotation", label: "文字标注" },
] as const;

const CHART_TYPES: Array<{ value: CandleType; label: string }> = [
  { value: "candle_solid", label: "实心蜡烛" },
  { value: "candle_stroke", label: "空心蜡烛" },
  { value: "candle_up_stroke", label: "阳线空心" },
  { value: "candle_down_stroke", label: "阴线空心" },
  { value: "ohlc", label: "OHLC 线" },
  { value: "area", label: "面积图" },
];

function cssColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function chartColors(): ChartColors {
  return {
    ink: cssColor("--ink", "#e5edf7"),
    muted: cssColor("--muted", "#9babbe"),
    line: cssColor("--line", "#223047"),
    panel: cssColor("--panel", "#101a2b"),
    positive: cssColor("--positive", "#62dbaf"),
    negative: cssColor("--red", "#fb9292"),
    accent: cssColor("--accent", "#70cff5"),
    amber: cssColor("--amber", "#f0c476"),
  };
}

function chartStyles(type: CandleType): DeepPartial<Styles> {
  const colors = chartColors();
  return {
    grid: {
      horizontal: { color: colors.line, style: "dashed" },
      vertical: { color: colors.line, style: "dashed" },
    },
    candle: {
      type,
      tooltip: { showRule: "none" },
      priceMark: {
        high: { color: colors.ink }, low: { color: colors.ink },
        last: { upColor: colors.positive, downColor: colors.negative, noChangeColor: colors.muted, text: { color: colors.panel } },
      },
      bar: {
        upColor: colors.positive,
        downColor: colors.negative,
        noChangeColor: colors.muted,
        upBorderColor: colors.positive,
        downBorderColor: colors.negative,
        noChangeBorderColor: colors.muted,
        upWickColor: colors.positive,
        downWickColor: colors.negative,
        noChangeWickColor: colors.muted,
      },
      area: {
        point: { animation: false, color: colors.accent },
        lineColor: colors.accent,
        backgroundColor: [
          { offset: 0, color: `${colors.accent}08` },
          { offset: 1, color: `${colors.accent}32` },
        ],
      },
    },
    indicator: {
      tooltip: {
        offsetTop: 2, offsetLeft: 1,
        title: { color: colors.muted, size: 11, marginTop: 2, marginBottom: 2, marginRight: 4 },
        legend: { color: colors.ink, size: 11, marginLeft: 4, marginRight: 4, marginTop: 2, marginBottom: 2 },
      },
      lines: [colors.amber, cssColor("--chart-violet", "#8555ad"), cssColor("--chart-blue", "#2763a8"),
        colors.negative, colors.positive].map(color => ({ color, style: "solid" as const, size: 1, smooth: false, dashedValue: [2, 2] })),
      bars: [{ upColor: colors.positive + "bb", downColor: colors.negative + "bb", noChangeColor: colors.muted,
        style: "fill", borderSize: 1, borderStyle: "solid", borderDashedValue: [2, 2] }],
    },
    xAxis: {
      axisLine: { color: colors.line },
      tickLine: { color: colors.line },
      tickText: { color: colors.muted },
    },
    yAxis: {
      axisLine: { color: colors.line },
      tickLine: { color: colors.line },
      tickText: { color: colors.muted },
    },
    separator: { color: colors.line, activeBackgroundColor: colors.accent },
    crosshair: {
      horizontal: { line: { color: colors.muted }, text: { backgroundColor: colors.muted, color: colors.panel } },
      vertical: { line: { color: colors.muted }, text: { backgroundColor: colors.muted, color: colors.panel } },
    },
  };
}

function timestamp(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function number(value: string): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function chartData(bars: TechnicalWireBar[]): DisplayBar[] {
  return bars.flatMap((bar) => {
    const time = timestamp(bar.timestamp);
    const open = number(bar.open);
    const high = number(bar.high);
    const low = number(bar.low);
    const close = number(bar.close);
    const volume = number(bar.volume);
    return time === null || open === null || high === null || low === null || close === null
      ? []
      : [{ source: bar, timestamp: time, open, high, low, close, volume: volume ?? undefined }];
  });
}

function pricePrecision(bars: TechnicalWireBar[]): number {
  return Math.min(8, Math.max(0, ...bars.slice(-40).map((bar) => bar.close.split(".")[1]?.length ?? 0)));
}

function registerTradingPartnerOverlays(module: typeof import("klinecharts")) {
  if (!module.getSupportedOverlays().includes("tpZone")) {
    module.registerOverlay<ZoneOverlayData>({
      name: "tpZone",
      totalStep: 3,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      createPointFigures: ({ coordinates, overlay }) => {
        if (coordinates.length < 2) return [];
        const [first, second] = coordinates;
        const x = Math.min(first.x, second.x);
        const y = Math.min(first.y, second.y);
        const width = Math.max(1, Math.abs(second.x - first.x));
        const height = Math.max(1, Math.abs(second.y - first.y));
        return [
          {
            type: "rect",
            attrs: { x, y, width, height },
            styles: {
              style: "stroke_fill",
              color: overlay.extendData.fill,
              borderColor: overlay.extendData.color,
              borderSize: 1,
            },
            ignoreEvent: false,
          },
          {
            type: "text",
            attrs: { x: x + 5, y: y + 4, text: overlay.extendData.label, baseline: "top" },
            styles: { color: overlay.extendData.color, size: 10, backgroundColor: "transparent" },
            ignoreEvent: false,
          },
        ];
      },
    });
  }
  if (!module.getSupportedOverlays().includes("tpStructure")) {
    module.registerOverlay<StructureOverlayData>({
      name: "tpStructure",
      totalStep: 3,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      createPointFigures: ({ coordinates, overlay }) => {
        if (coordinates.length < 2) return [];
        const [first, second] = coordinates;
        return [
          {
            type: "line",
            attrs: { coordinates: [first, second] },
            styles: {
              color: overlay.extendData.color,
              size: 1,
              style: overlay.extendData.dashed ? "dashed" : "solid",
              dashedValue: [4, 3],
            },
            ignoreEvent: false,
          },
          {
            type: "text",
            attrs: {
              x: (first.x + second.x) / 2,
              y: first.y - 5,
              text: overlay.extendData.label,
              align: "center",
              baseline: "bottom",
            },
            styles: { color: overlay.extendData.color, size: 10, backgroundColor: "transparent" },
            ignoreEvent: false,
          },
        ];
      },
    });
  }
}

function addDerivedOverlays(chart: Chart, timeframe: TechnicalChartTimeframe, finalTime: number, cutoff: string, onSelect: (id: string) => void) {
  chart.removeOverlay({ groupId: "derived:smc" });
  const smartMoney = timeframe.smart_money;
  if (!smartMoney) return;
  const colors = chartColors();
  const visible = new Set(chartStructures(timeframe, cutoff || undefined).map((r) => r.id));
  for (const [index, event] of smartMoney.structure_events.entries()) {
    if (!visible.has(`event-${index}`)) continue;
    const from = timestamp(event.broken_swing_at);
    const to = timestamp(event.occurred_at);
    const price = number(event.price);
    if (from === null || to === null || price === null) continue;
    const color = event.direction === "bullish" ? colors.positive : colors.negative;
    chart.createOverlay({
      name: "tpStructure",
      groupId: "derived:smc",
      lock: true,
      points: [{ timestamp: from, value: price }, { timestamp: to, value: price }],
      onClick: () => { onSelect(`event-${index}`); return true; },
      extendData: { color, dashed: event.scope === "internal", label: `${event.scope === "internal" ? "I" : "S"} ${event.event.toUpperCase()}` },
    });
  }
  for (const [index, level] of smartMoney.liquidity_levels.entries()) {
    if (!visible.has(`liquidity-${index}`)) continue;
    const from = timestamp(level.first_swing_at);
    const eventIndex = (level.events ?? []).findLastIndex((_, event) => visible.has(`liquidity-event-${index}-${event}`));
    const event = level.events?.[eventIndex];
    const to = timestamp(event?.bar_at ?? level.second_swing_at);
    const price = number(level.price);
    if (from === null || to === null || price === null) continue;
    chart.createOverlay({
      name: "tpStructure",
      groupId: "derived:smc",
      lock: true,
      points: [{ timestamp: from, value: price }, { timestamp: to, value: price }],
      onClick: () => { onSelect(event ? `liquidity-event-${index}-${eventIndex}` : `liquidity-${index}`); return true; },
      extendData: { color: colors.amber, dashed: true, label: `${level.kind === "equal_high" ? "EQH" : "EQL"}${event ? ` · ${displayChartStructure(event.kind)}` : ""}` },
    });
  }
  const zones = chartZones(timeframe);
  for (const [index, zone] of zones.entries()) {
    if (!visible.has(`zone-${index}`)) continue;
    if (!cutoff && zone.status !== "active" && zone.status !== "current") continue;
    const from = timestamp(zone.kind === "breaker_block" ? zone.confirmed_at : zone.created_at);
    const low = number(zone.low);
    const high = number(zone.high);
    if (from === null || low === null || high === null) continue;
    const directionColor = zone.direction === "bullish" ? colors.positive : zone.direction === "bearish" ? colors.negative : zone.kind === "equilibrium" ? colors.muted : zone.kind === "premium" ? colors.negative : colors.positive;
    const label = zone.kind === "order_block" ? "OB" : zone.kind === "fair_value_gap" ? "FVG" : zone.kind === "breaker_block" ? "BB" : zone.kind.toUpperCase();
    chart.createOverlay({
      name: "tpZone",
      groupId: "derived:smc",
      lock: true,
      points: [{ timestamp: from, value: high }, { timestamp: finalTime, value: low }],
      onClick: () => { onSelect(`zone-${index}`); return true; },
      extendData: { color: directionColor, fill: `${directionColor}1f`, label },
    });
  }
}

function syncIndicators(chart: Chart, selected: Set<string>) {
  for (const name of INDICATORS) chart.removeIndicator({ name });
  for (const name of INDICATORS) {
    if (!selected.has(name)) continue;
    const value = name === "EMA"
      ? { name, paneId: "candle_pane", calcParams: [10, 20] }
      : name === "MA"
        ? { name, paneId: "candle_pane", calcParams: [20, 50, 200] }
        : name === "BOLL"
          ? { name, paneId: "candle_pane", calcParams: [20, 2] }
          : { name };
    chart.createIndicator(value, OVERLAY_INDICATORS.has(name));
  }
}

type LiquiditySessionRequest = {
  instrument_id: string; subject_id: string | null; preparation_id: string;
  level_index: number; event_index: number; cutoff: string | null;
};

function LiquiditySessionDetail({ request }: { request: LiquiditySessionRequest }) {
  type ExtendedSession =
    | { status: "verified"; price: string; minute_start_at: string; minute_end_at: string;
        session_open_at: string; session_close_at: string; traded_minute_count: number; minute_count: number }
    | { status: "after_cutoff"; session_close_at: string }
    | { status: "unavailable" | "no_reported_trades" };
  type Evidence = {
    side: "high" | "low"; price: string; currency: string; minute_count: number;
    minute_start_at: string; minute_end_at: string; session_close_at: string;
    source_reports: string[]; fetched_at: string;
    extended_hours?: { premarket: ExtendedSession; after_hours: ExtendedSession; fetched_at?: string;
      overnight?: ExtendedSession & { fetched_at?: string } };
    adjusted_trigger?:
      | { status: "verified"; price: string; boundary_price: string; comparison: "gt" | "lt" | "ge" | "le";
          minute_start_at: string; minute_end_at: string; minute_count: number; fetched_at: string }
      | { status: "unavailable" | "unreconciled" | "no_reported_crossing" };
  };
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function read() {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await postApi<{ data: Evidence }>("/api/chart-drawings/liquidity-session/read", request, { signal: controller.signal });
      if (!controller.signal.aborted) setEvidence(result.data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "常规交易时段资料暂不可用。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const side = evidence?.side === "high" ? "最高价" : "最低价";
  function describe(session: ExtendedSession, showDate = false) {
    if (session.status === "after_cutoff") return `结束于 ${session.session_close_at.slice(11, 16)} ET，晚于截止时间。`;
    if (session.status === "no_reported_trades") return "分钟线完整，该时段未报告成交。";
    if (session.status !== "verified") return "缺少完整的 OpenD 记录。";
    const format = (stamp: string) => stamp.slice(showDate ? 0 : 11, 16).replace("T", " ");
    return `${format(session.session_open_at)}–${format(session.session_close_at)} ET · ${side} ${session.price} ${evidence?.currency}，首次出现在 ${format(session.minute_start_at)}–${format(session.minute_end_at)} ET · 共 ${session.minute_count} 分钟，其中 ${session.traded_minute_count} 分钟有成交。`;
  }
  const trigger = evidence?.adjusted_trigger;
  const comparison = { gt: ">", lt: "<", ge: "≥", le: "≤" };

  return <div>
    {!evidence && <ActionButton busy={busy} busyLabel="核对中…" onClick={() => void read()}>核对交易时段</ActionButton>}
    <ErrorNote>{error}</ErrorNote>
    {evidence && <div aria-live="polite" className={styles.sessions}>
      <p>OpenD 常规时段原价 · {side} {evidence.price} {evidence.currency}，首次出现在 {evidence.minute_start_at.slice(11, 16)}–{evidence.minute_end_at.slice(11, 16)} ET。</p>
      <p>常规时段收盘于 {evidence.session_close_at.slice(11, 16)} ET。全部 {evidence.minute_count} 分钟汇总与 OpenD 日线开高低收一致。复权图表事件按日线收盘确认。</p>
      {trigger?.status === "verified" && <p>常规时段前复权 · 首次满足{side} {comparison[trigger.comparison]} {trigger.boundary_price} {evidence.currency} 的分钟为 {trigger.minute_start_at.slice(11, 16)}–{trigger.minute_end_at.slice(11, 16)} ET，价格 {trigger.price}。{trigger.minute_count} 分钟已与存档日线核对 · 采集 {trigger.fetched_at}</p>}
      {trigger && trigger.status !== "verified" && <p>前复权分钟越界情况 · {trigger.status === "unreconciled" ? "与存档日线不一致" : trigger.status === "no_reported_crossing" ? "有成交的分钟内未报告越界" : "暂不可用"}</p>}
      {evidence.extended_hours && <>
        {evidence.extended_hours.overnight && <p>事件日前一晚至当日凌晨 · {describe(evidence.extended_hours.overnight, true)} {evidence.extended_hours.overnight.fetched_at && `采集 ${evidence.extended_hours.overnight.fetched_at}`}</p>}
        <p>盘前 · {describe(evidence.extended_hours.premarket)}</p>
        <p>盘后 · {describe(evidence.extended_hours.after_hours)}</p>
        {evidence.extended_hours.fetched_at && <p>扩展时段采集 {evidence.extended_hours.fetched_at}</p>}
      </>}
      <p>Moomoo OpenD · {evidence.source_reports.join("、")} · 采集 {evidence.fetched_at}</p>
    </div>}
  </div>;
}

export function InteractiveTechnicalChart({ scene, onSelectStructure, onContextReset, initialDrawings = [], initialCutoff = null, onCanvasChange, archivedMarkers, preparedScope, savedEvents }: {
  savedEvents?: boolean;
  onContextReset?: () => boolean; scene: InteractiveTechnicalScene;
  onSelectStructure?: (structure: ChartStructure, cutoff: string | null) => void;
  initialDrawings?: UserChartDrawing[]; initialCutoff?: string | null;
  onCanvasChange?: (canvas: DrawingCanvas) => void;
  archivedMarkers?: DayMarker[];
  preparedScope?: { id: string; subjectId: string | null };
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const [ready, setReady] = useState<Chart | null>(null);
  const [panel, setPanel] = useState<"indicators" | "draw" | "cutoff" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const panelId = useId();
  const [chartType, setChartType] = useState<CandleType>("candle_solid");
  const [indicators, setIndicators] = useState<Set<string>>(() => new Set(["EMA", "VOL", "RSI"]));
  const [drawingTool, setDrawingTool] = useState("segment");
  const [drawingCount, setDrawingCount] = useState(0);
  const [annotation, setAnnotation] = useState("");
  const savedDrawings = useRef(initialDrawings);
  const canvasCallback = useRef(onCanvasChange);
  canvasCallback.current = onCanvasChange;
  const [showSmc, setShowSmc] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const options = useRef({ chartType, indicators, showSmc });
  options.current = { chartType, indicators, showSmc };
  const [requestedCutoff, setCutoff] = useState(initialCutoff ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const timeframe = scene.timeframes.find((item) => item.interval === scene.bars_interval);
  const dateLabelTimes = timeframe ? hasDateLabelTimes(timeframe) : false;
  const cutoff = dateLabelTimes ? "" : requestedCutoff;
  const data = useMemo(() => {
    if (!cutoff) return chartData(scene.bars);
    const bound = chartCutoffTime(cutoff);
    if (bound === null) return [];
    return chartData(scene.bars.filter(bar => {
      const at = historicalTime(bar.timestamp);
      return at !== null && at <= bound;
    }));
  }, [scene.bars, cutoff]);

  function reportCanvas(chart: Chart) {
    if (chartRef.current !== chart || archivedMarkers) return;
    const overlays = chart.getOverlays({ groupId: "user:drawing" });
    setDrawingCount(overlays.length);
    setConfirmClear(false);
    if (!canvasCallback.current) return;
    try {
      const drawings = collectUserDrawings(overlays, new Set(data.map((bar) => bar.timestamp)));
      canvasCallback.current({ drawings, cutoff: cutoff || null, error: null });
    } catch (cause) {
      canvasCallback.current({ drawings: [], cutoff: cutoff || null, error: cause instanceof Error ? cause.message : "画布不可用。" });
    }
  }

  useEffect(() => {
    const container = containerRef.current;
    setReady(null);
    if (!container || data.length === 0 || !timeframe) return;
    let disposed = false;
    let animationFrame = 0;
    let chartModule: typeof import("klinecharts") | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    void import("klinecharts").then((module) => {
      if (disposed) return;
      chartModule = module;
      registerTradingPartnerOverlays(module);
      const chart = module.init(container, {
        locale: "zh-CN",
        timezone: "UTC",
        styles: chartStyles(options.current.chartType),
        hotkey: { enabled: true },
        layout: { yAxis: { gap: { top: 0.45, bottom: 0.1 } } },
      });
      if (!chart) {
        setError("图表初始化失败。");
        return;
      }
      chartRef.current = chart;
      setDrawingCount(0);
      // The library draws tick text centred at its date, even at a clipped edge.
      // Keep the grid and timestamp intact, hiding only incomplete labels.
      chart.overrideXAxis({
        createTicks: ({ bounding, defaultTicks }) => {
          const { size, weight, family } = chart.getStyles().xAxis.tickText;
          return defaultTicks.map(tick => {
            const half = module.utils.calcTextWidth(tick.text, size, weight, family) / 2 + 2;
            return tick.coord < half || tick.coord > bounding.width - half ? { ...tick, text: "" } : tick;
          });
        },
      });
      if (container.clientWidth < 500) chart.setOffsetRightDistance(28);
      chart.setDataLoader({
        getBars: ({ type, callback }) => {
          callback(type === "init" ? data : [], { backward: false, forward: false });
        },
      });
      chart.setSymbol({
        ticker: scene.instrument_id,
        pricePrecision: pricePrecision(scene.bars),
        volumePrecision: 0,
      });
      chart.setPeriod({ type: scene.bars_interval === "1w" ? "week" : "day", span: 1 });
      syncIndicators(chart, options.current.indicators);
      animationFrame = requestAnimationFrame(() => {
        if (options.current.showSmc) addDerivedOverlays(chart, timeframe, data[data.length - 1].timestamp, cutoff, setSelectedId);
        for (const drawing of savedDrawings.current) {
          chart.createOverlay({
            name: drawing.tool, groupId: archivedMarkers ? "archive:drawing" : "user:drawing", mode: "strong_magnet", lock: Boolean(archivedMarkers),
            points: drawing.points.map((point) => ({ timestamp: Date.parse(point.timestamp), value: Number(point.value) })),
            extendData: drawing.annotation,
            onRightClick: archivedMarkers ? event => event.preventDefault?.() : undefined,
            onDrawEnd: () => reportCanvas(chart), onRemoved: () => queueMicrotask(() => reportCanvas(chart)),
            onPressedMoveEnd: () => reportCanvas(chart),
          });
        }
        for (const marker of archivedMarkers ?? []) {
          const bar = data.find(item => item.timestamp === Date.parse(marker.timestamp));
          if (bar) chart.createOverlay({ name: "simpleAnnotation", groupId: "archive:events", lock: true,
            points: [{ timestamp: bar.timestamp, value: bar.high }], extendData: marker.label,
            onRightClick: event => event.preventDefault?.() });
        }
        setDrawingCount(savedDrawings.current.length);
        chart.scrollToRealTime();
        setReady(chart);
      });
      resizeObserver = new ResizeObserver(() => chart.resize());
      resizeObserver.observe(container);
      themeObserver = new MutationObserver(() => {
        chart.setStyles(chartStyles(options.current.chartType));
        if (options.current.showSmc) addDerivedOverlays(chart, timeframe, data[data.length - 1].timestamp, cutoff, setSelectedId);
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      setError(null);
    }).catch(() => { if (!disposed) setError("图表加载失败，请重试。"); });
    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      chartRef.current = null;
      chartModule?.dispose(container);
    };
  }, [data, scene.bars, scene.bars_interval, scene.instrument_id, scene.price_basis, scene.algorithm_version, timeframe, cutoff, archivedMarkers]);

  useEffect(() => {
    chartRef.current?.setStyles(chartStyles(chartType));
  }, [chartType]);

  useEffect(() => {
    const chart = chartRef.current;
    if (chart) syncIndicators(chart, indicators);
  }, [indicators]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !timeframe || data.length === 0) return;
    chart.removeOverlay({ groupId: "derived:smc" });
    if (showSmc) addDerivedOverlays(chart, timeframe, data[data.length - 1].timestamp, cutoff, setSelectedId);
  }, [data, showSmc, timeframe, cutoff]);

  const toggleIndicator = useCallback((name: string) => {
    setIndicators((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  function startDrawing() {
    const chart = chartRef.current;
    if (!chart) return;
    if (drawingTool === "simpleAnnotation" && !isPlainDrawingAnnotation(annotation)) {
      setError("请先输入纯文本标注。"); return;
    }
    setError(null);
    const updateDrawingCount = () => reportCanvas(chart);
    chart.createOverlay({
      name: drawingTool,
      groupId: "user:drawing",
      mode: "strong_magnet", extendData: drawingTool === "simpleAnnotation" ? annotation.trim() : "",
      onDrawStart: updateDrawingCount, onDrawing: updateDrawingCount,
      onDrawEnd: updateDrawingCount, onPressedMoveEnd: updateDrawingCount,
      onRemoved: () => queueMicrotask(updateDrawingCount),
    });
  }

  function clearDrawings() {
    setConfirmClear(false);
    chartRef.current?.removeOverlay({ groupId: "user:drawing" });
    savedDrawings.current = [];
    setDrawingCount(0);
    canvasCallback.current?.({ drawings: [], cutoff: cutoff || null, error: null });
  }

  function changeCutoff(value: string) {
    if (value === cutoff || (drawingCount > 0 && !window.confirm("更改截止时间将清空画布。如需保留画线，请先保存版本。确定继续吗？"))) return;
    if (onContextReset?.() === false) return;
    setConfirmClear(false);
    savedDrawings.current = [];
    setCutoff(value); setSelectedId(null); setDrawingCount(0); setError(null);
    canvasCallback.current?.({ drawings: [], cutoff: value || null, error: null });
  }

  function locateEvent(marker: DayMarker | null) {
    const chart = chartRef.current;
    if (!chart) return false;
    chart.removeOverlay({ groupId: "saved:events" });
    if (!marker) return true;
    const bar = data.find(b => b.timestamp === Date.parse(marker.timestamp));
    if (!bar) return false;
    chart.createOverlay({ name: "simpleAnnotation", groupId: "saved:events", lock: true,
      points: [{ timestamp: bar.timestamp, value: bar.high }], extendData: marker.label,
      onRightClick: event => event.preventDefault?.() });
    chart.scrollToTimestamp(bar.timestamp);
    containerRef.current?.scrollIntoView({ block: "center" });
    return true;
  }

  function exportImage() {
    const chart = chartRef.current;
    if (!chart) return;
    const anchor = document.createElement("a");
    anchor.href = chart.getConvertPictureUrl(true, "png", chartColors().panel);
    anchor.download = `${scene.instrument_id.replaceAll(":", "-")}-${scene.bars_interval}.png`;
    anchor.click();
  }

  function togglePanel(next: NonNullable<typeof panel>) {
    setPanel(value => value === next ? null : next);
    setConfirmClear(false);
  }

  const smartMoney = timeframe?.smart_money;
  const limitations = smcDisclosures(smartMoney?.limitations ?? []);
  const signedBody = timeframe?.metrics?.find(metric => metric.name === "signed_body_prior_atr_14")?.value;
  const structures = timeframe ? chartStructures(timeframe, cutoff || undefined) : [];
  const selected = structures.find((row) => row.id === selectedId);
  const eventIndices = /^liquidity-event-(\d+)-(\d+)$/.exec(selected?.id ?? "");
  const sessionDetail = preparedScope && eventIndices && !dateLabelTimes && scene.bars_interval === "1d"
    && /^(equity|etf):US:/.test(scene.instrument_id) ? <LiquiditySessionDetail
      key={`${preparedScope.id}:${selectedId}:${cutoff}`}
      request={{ instrument_id: scene.instrument_id, subject_id: preparedScope.subjectId,
        preparation_id: preparedScope.id, level_index: Number(eventIndices[1]),
        event_index: Number(eventIndices[2]), cutoff: cutoff || null }}
    /> : null;
  return (
    <section className={styles.workspace} aria-label="交互行情图">
      <div className={styles.tools}>
        <Button size="sm" aria-expanded={panel === "indicators"} aria-controls={panelId + "-indicators"}
          onClick={() => togglePanel("indicators")}><ChartCandlestick aria-hidden="true" />图形与指标</Button>
        {!archivedMarkers && <>
          <Button size="sm" aria-expanded={panel === "draw"} aria-controls={panelId + "-draw"} onClick={() => togglePanel("draw")}>
            <PencilRuler aria-hidden="true" />画线</Button>
          <Button size="sm" aria-expanded={panel === "cutoff"} aria-controls={panelId + "-cutoff"} onClick={() => togglePanel("cutoff")}>
            <History aria-hidden="true" />回看</Button>
        </>}
        <Button size="sm" title="显示或隐藏结构图层" aria-pressed={showSmc} onClick={() => setShowSmc(value => !value)}>SMC</Button>
        <IconButton size="sm" aria-label="导出图片" title="导出 PNG" disabled={!ready} onClick={exportImage}><Download aria-hidden="true" /></IconButton>
      </div>
      <div className={styles.panel} hidden={panel !== "indicators"} id={panelId + "-indicators"}>
        <label><span>图形样式</span><Select value={chartType} onChange={event => setChartType(event.target.value as CandleType)}>
          {CHART_TYPES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </Select></label>
        <div className={styles.indicators} role="group" aria-label="技术指标">
          <span>主图与副图</span>
          <div>{INDICATORS.map(name => <Button size="sm" key={name} aria-pressed={indicators.has(name)}
            onClick={() => toggleIndicator(name)}>{name}</Button>)}</div>
        </div>
      </div>
      {!archivedMarkers && <>
        <div className={styles.panel} hidden={panel !== "draw"} id={panelId + "-draw"}>
          <label><span>画线工具</span><Select value={drawingTool} onChange={event => setDrawingTool(event.target.value)}>
            {DRAWING_TOOLS.map(item => <option key={item.name} value={item.name}>{item.label}</option>)}
          </Select></label>
          {drawingTool === "simpleAnnotation" && <label><FieldLabel required>标注文字</FieldLabel><Input required maxLength={500} value={annotation} onChange={event => setAnnotation(event.target.value)} /></label>}
          <Button disabled={!ready} variant="primary" onClick={startDrawing}>开始绘制</Button>
          <div className={styles.remove}>
            {confirmClear && drawingCount > 0 ? <>
              <Button onClick={() => setConfirmClear(false)}>取消</Button>
              <Button variant="danger" onClick={clearDrawings}>确认清空 {drawingCount} 个图形</Button>
            </> : <Button disabled={!drawingCount || !ready} onClick={() => setConfirmClear(true)}><Eraser aria-hidden="true" />清空画线</Button>}
          </div>
        </div>
        <div className={styles.panel} hidden={panel !== "cutoff"} id={panelId + "-cutoff"}>
          <label><span>历史截止时间 (UTC)</span><Input type="datetime-local" disabled={dateLabelTimes} value={cutoff.replace(/Z$/, "")}
            onChange={event => changeCutoff(event.target.value ? event.target.value + "Z" : "")} /></label>
          <Button onClick={() => changeCutoff("")} disabled={!cutoff}><RotateCcw aria-hidden="true" />恢复完整快照</Button>
          <span className={styles.help}>{dateLabelTimes ? "来源仅提供日期标签，无法按确认时间回看。" : "只筛选 K 线和已确认的结构。调整时间将重置画布。"}</span>
        </div>
      </>}
      {cutoff && <p className={styles.limit}>截至 {cutoff} · 趋势、区域和流动性状态仍取自整份快照。流动性事件保留各自的观测时间。</p>}
      {error && <ErrorNote role="alert">{error}</ErrorNote>}
      {data.length > 0 && timeframe ? <>
        <ChartReadout key={cutoff} chart={ready} data={data} dateLabels={dateLabelTimes} instrument={scene.instrument_id} interval={scene.bars_interval} />
        <div className={styles.chart} ref={containerRef} role="img"
          aria-label={`${scene.instrument_id} ${scene.bars_interval} 交互价格图，共 ${data.length} 根 K 线`} />
      </> : <div className={styles.empty} role="status">
        <strong>{cutoff ? "截止时间内没有可显示的 K 线" : "当前快照没有可显示的 K 线"}</strong>
        {cutoff && <Button onClick={() => changeCutoff("")}>查看完整区间</Button>}
      </div>}
      <div className={styles.status} aria-live="polite">
        <span>{data.length} 根 K 线</span>
        <span>{scene.bars_interval.toUpperCase()}</span>
        <span>{displayCode(scene.price_basis)}</span>
        <span>趋势 {displayCode(timeframe?.trend_state, "未知")}</span>
        <span>SMC 方向 {displayCode(smartMoney?.trend, "暂无")}</span>
        {!cutoff && typeof signedBody === "string" && <span>末根实体 / 前期 ATR(14) {signedBody}×</span>}
        <span>{drawingCount} 个图形</span>
      </div>
      {data.length > 0 && timeframe && <ChartBarTable key={cutoff} data={data} dateLabels={dateLabelTimes} />}
      {limitations.length > 0 && <div className={styles.help} role="note" aria-label="SMC 使用限制">
        <p>SMC 使用限制</p>
        <ul>{limitations.map((limitation) => <li key={limitation.code}>
          <span>{limitation.message}</span>
          <Disclosure title="来源代码" variant="compact"><code>{limitation.code}</code></Disclosure>
        </li>)}</ul>
      </div>}
      <p className={styles.help}>算法 {scene.algorithm_version ?? "未知"} · SMC {smartMoney?.algorithm_version ?? "未知"} · {scene.bars_interval} · 快照 {scene.as_of ?? "时间未知"}</p>
      {archivedMarkers ? <p className={styles.help}>归档画线与交易日标记已锁定。</p> :
        <p className={styles.help}>SMC 图层已锁定。右键可移除个人画线。{onCanvasChange ? "保存版本后才能保留画线。" : "画线仅在本次查看期间保留。"}切换标的、周期、口径、算法版本或截止时间会重置画布。指标仅供辅助查看，技术数据以来源记录为准。</p>}
      {smartMoney?.liquidity_levels.some(level => Boolean(level.events?.length)) && <p className={styles.help}>流动性事件记录首次越界、首次收盘越过容差带，以及随后首次影线回测或收盘回穿。时间沿用源 K 线标签。</p>}
      {Boolean(smartMoney?.breaker_blocks?.length) && <p className={styles.help}>当后续收盘越过原订单块远端，BB 从反转确认时开始显示。再有收盘越过另一端时，该区域失效。</p>}
      {savedEvents && !archivedMarkers && !dateLabelTimes && scene.bars_interval === "1d" && scene.as_of &&
        <SavedChartEvents key={[scene.instrument_id, scene.as_of, scene.price_basis, cutoff].join("|")} scene={scene} cutoff={cutoff} ready={Boolean(ready)} locate={locateEvent} />}
      <div className={styles.inspector}>
        <label><span>检查图表结构</span><Select value={selectedId ?? ""} onChange={(event) => setSelectedId(event.target.value || null)}><option value="">选择图层或结构</option>{structures.map((row) => <option key={row.id} value={row.id}>{displayChartStructure(row.kind)} · {row.occurred_at}</option>)}</Select></label>
        {selected && <div>
          <p>{displayChartStructure(selected.kind)} · {selected.values}</p>
          <p>{dateLabelTimes ? "发生日期标签" : "发生"} {selected.occurred_at} · {dateLabelTimes ? "确认日期标签" : "确认"} {selected.confirmed_at}</p>
          <p>快照状态 {displayCode(selected.status)}</p>
          {onSelectStructure && <Button onClick={() => onSelectStructure(selected, cutoff || null)}>带入研究草稿</Button>}
        </div>}
        {sessionDetail}
        {structures.length === 0 && <p>{dateLabelTimes ? "快照中没有结构。" : "当前区间没有已确认的结构。"}</p>}
      </div>
    </section>
  );
}
