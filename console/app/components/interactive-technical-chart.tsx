"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Eraser } from "lucide-react";
import type {
  CandleType,
  Chart,
  DeepPartial,
  KLineData,
  Styles,
} from "klinecharts";
import { collectUserDrawings, isPlainDrawingAnnotation, type DrawingCanvas, type UserChartDrawing } from "../lib/chart-drawings";
import { chartCutoffTime, chartZones, chartStructures, hasDateLabelTimes, type ChartStructure } from "../lib/chart-research-context";
import type { DayMarker } from "../lib/decision-archive";
import { historicalTime } from "../lib/historical-trade-plan";
import { postApi } from "../lib/api";
import { smcDisclosures } from "../lib/technical-disclosures";
import { Button, Input, Select } from "./ui/controls";
import { ActionButton, Disclosure, ErrorNote, FieldLabel } from "./ui";
import styles from "../styles/technical-chart.module.css";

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
  { name: "segment", label: "Trend Line" },
  { name: "horizontalStraightLine", label: "Horizontal Line" },
  { name: "priceChannelLine", label: "Price Channel" },
  { name: "parallelStraightLine", label: "Parallel Lines" },
  { name: "fibonacciLine", label: "Fibonacci" },
  { name: "brush", label: "Brush" },
  { name: "simpleAnnotation", label: "Annotation" },
] as const;

const CHART_TYPES: Array<{ value: CandleType; label: string }> = [
  { value: "candle_solid", label: "Solid Candles" },
  { value: "candle_stroke", label: "Hollow Candles" },
  { value: "candle_up_stroke", label: "Hollow Up" },
  { value: "candle_down_stroke", label: "Hollow Down" },
  { value: "ohlc", label: "OHLC Bars" },
  { value: "area", label: "Area" },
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
        lineColor: colors.accent,
        backgroundColor: [
          { offset: 0, color: `${colors.accent}08` },
          { offset: 1, color: `${colors.accent}32` },
        ],
      },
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
      horizontal: { line: { color: colors.muted }, text: { backgroundColor: colors.muted } },
      vertical: { line: { color: colors.muted }, text: { backgroundColor: colors.muted } },
    },
  };
}

function timestamp(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function number(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function chartData(bars: TechnicalWireBar[]): KLineData[] {
  return bars.flatMap((bar) => {
    const time = timestamp(bar.timestamp);
    const open = number(bar.open);
    const high = number(bar.high);
    const low = number(bar.low);
    const close = number(bar.close);
    const volume = number(bar.volume);
    return time === null || open === null || high === null || low === null || close === null
      ? []
      : [{ timestamp: time, open, high, low, close, volume: volume ?? undefined }];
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
      extendData: { color: colors.amber, dashed: true, label: `${level.kind === "equal_high" ? "EQH" : "EQL"}${event ? ` · ${event.kind.replaceAll("_", " ")}` : ""}` },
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
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Regular-session detail is unavailable.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function describe(session: ExtendedSession, showDate = false) {
    if (session.status === "after_cutoff") return `ends at ${session.session_close_at.slice(11, 16)} ET, after the cutoff.`;
    if (session.status === "no_reported_trades") return "no trades reported across the complete minute grid.";
    if (session.status !== "verified") return "complete OpenD evidence unavailable.";
    const format = (stamp: string) => stamp.slice(showDate ? 0 : 11, 16).replace("T", " ");
    return `${format(session.session_open_at)}–${format(session.session_close_at)} ET · ${evidence?.side} ${session.price} ${evidence?.currency}, first recorded in the ${format(session.minute_start_at)}–${format(session.minute_end_at)} ET bar · trading volume in ${session.traded_minute_count} of ${session.minute_count} minutes.`;
  }
  const trigger = evidence?.adjusted_trigger;
  const comparison = { gt: ">", lt: "<", ge: "≥", le: "≤" };

  return <div>
    {!evidence && <ActionButton busy={busy} onClick={() => void read()}>Check Trading Sessions</ActionButton>}
    <ErrorNote>{error}</ErrorNote>
    {evidence && <div aria-live="polite">
      <p>OpenD as-traded session {evidence.side} {evidence.price} {evidence.currency}. First recorded in the {evidence.minute_start_at.slice(11, 16)}–{evidence.minute_end_at.slice(11, 16)} ET bar.</p>
      <p>Regular session closed at {evidence.session_close_at.slice(11, 16)} ET. All {evidence.minute_count} minutes match the OpenD daily OHLC. The adjusted chart event is confirmed at the daily close.</p>
      {trigger?.status === "verified" && <p>OpenD forward-adjusted regular session · first minute meeting {evidence.side} {comparison[trigger.comparison]} {trigger.boundary_price} {evidence.currency} was {trigger.minute_start_at.slice(11, 16)}–{trigger.minute_end_at.slice(11, 16)} ET at {trigger.price}. {trigger.minute_count} minutes reconcile to the saved daily bar · Retrieved {trigger.fetched_at}</p>}
      {trigger && trigger.status !== "verified" && <p>Forward-adjusted minute crossing {trigger.status === "unreconciled" ? "could not be reconciled to the captured daily bar" : trigger.status === "no_reported_crossing" ? "was absent from minutes with reported trades" : "is unavailable"}.</p>}
      {evidence.extended_hours && <>
        {evidence.extended_hours.overnight && <p>Overnight before the event day · {describe(evidence.extended_hours.overnight, true)} {evidence.extended_hours.overnight.fetched_at && `Retrieved ${evidence.extended_hours.overnight.fetched_at}`}</p>}
        <p>Premarket · {describe(evidence.extended_hours.premarket)}</p>
        <p>After hours · {describe(evidence.extended_hours.after_hours)}</p>
        {evidence.extended_hours.fetched_at && <p>Extended-hours data retrieved {evidence.extended_hours.fetched_at}</p>}
      </>}
      <p>Moomoo OpenD · {evidence.source_reports.join(", ")} · Retrieved {evidence.fetched_at}</p>
    </div>}
  </div>;
}

export function InteractiveTechnicalChart({ scene, onSelectStructure, onContextReset, initialDrawings = [], initialCutoff = null, onCanvasChange, archivedMarkers, preparedScope }: {
  onContextReset?: () => void; scene: InteractiveTechnicalScene;
  onSelectStructure?: (structure: ChartStructure, cutoff: string | null) => void;
  initialDrawings?: UserChartDrawing[]; initialCutoff?: string | null;
  onCanvasChange?: (canvas: DrawingCanvas) => void;
  archivedMarkers?: DayMarker[];
  preparedScope?: { id: string; subjectId: string | null };
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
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
    if (!canvasCallback.current) return;
    try {
      const drawings = collectUserDrawings(overlays, new Set(data.map((bar) => bar.timestamp)));
      canvasCallback.current({ drawings, cutoff: cutoff || null, error: null });
    } catch (cause) {
      canvasCallback.current({ drawings: [], cutoff: cutoff || null, error: cause instanceof Error ? cause.message : "Drawing unavailable." });
    }
  }

  useEffect(() => {
    const container = containerRef.current;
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
        locale: "en-US",
        timezone: "UTC",
        styles: chartStyles(chartType),
        hotkey: { enabled: true },
      });
      if (!chart) {
        setError("Unable to initialize the interactive chart");
        return;
      }
      chartRef.current = chart;
      setDrawingCount(0);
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
      syncIndicators(chart, indicators);
      animationFrame = requestAnimationFrame(() => {
        if (showSmc) addDerivedOverlays(chart, timeframe, data[data.length - 1].timestamp, cutoff, setSelectedId);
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
      });
      resizeObserver = new ResizeObserver(() => chart.resize());
      resizeObserver.observe(container);
      themeObserver = new MutationObserver(() => chart.setStyles(chartStyles(chartType)));
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      setError(null);
    }).catch(() => setError("Unable to load KLineChart"));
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
      setError("Enter plain annotation text before drawing."); return;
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
    chartRef.current?.removeOverlay({ groupId: "user:drawing" });
    savedDrawings.current = [];
    setDrawingCount(0);
    canvasCallback.current?.({ drawings: [], cutoff: cutoff || null, error: null });
  }

  function changeCutoff(value: string) {
    if (drawingCount > 0 && !window.confirm("Changing the cutoff starts a fresh canvas. Save this version first to keep its drawings. Continue?")) return;
    savedDrawings.current = [];
    setCutoff(value); setSelectedId(null); onContextReset?.();
    canvasCallback.current?.({ drawings: [], cutoff: value || null, error: null });
  }

  function exportImage() {
    const chart = chartRef.current;
    if (!chart) return;
    const anchor = document.createElement("a");
    anchor.href = chart.getConvertPictureUrl(true, "png", chartColors().panel);
    anchor.download = `${scene.instrument_id.replaceAll(":", "-")}-${scene.bars_interval}.png`;
    anchor.click();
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
    <section className={styles.workspace} aria-label="Interactive Technical Chart">
      <div className={styles.toolbar}>
        {!archivedMarkers && <label><span>Historical Cutoff (UTC)</span><Input type="datetime-local" disabled={dateLabelTimes} value={cutoff.replace(/Z$/, "")} onChange={(event) => changeCutoff(event.target.value ? `${event.target.value}Z` : "")} /></label>}
        <label><span>Chart Style</span><Select value={chartType} onChange={(event) => setChartType(event.target.value as CandleType)}>{CHART_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>
        <div className={styles.indicators} aria-label="Chart Indicators">
          <span>Indicators</span>
          <div>{INDICATORS.map((name) => <Button size="sm" key={name} aria-pressed={indicators.has(name)} onClick={() => toggleIndicator(name)}>{name}</Button>)}</div>
        </div>
        {!archivedMarkers && <><label><span>Drawing Tool</span><Select value={drawingTool} onChange={(event) => setDrawingTool(event.target.value)}>{DRAWING_TOOLS.map((item) => <option key={item.name} value={item.name}>{item.label}</option>)}</Select></label>
        {drawingTool === "simpleAnnotation" && <label><FieldLabel required>Annotation Text</FieldLabel><Input required maxLength={500} value={annotation} onChange={(event) => setAnnotation(event.target.value)} /></label>}
        <Button onClick={startDrawing}>Draw</Button></>}
        <Button aria-pressed={showSmc} onClick={() => setShowSmc((value) => !value)}>SMC</Button>
        {!archivedMarkers && <Button onClick={clearDrawings}><Eraser aria-hidden="true" />Clear Drawings</Button>}
        <Button onClick={exportImage}><Download aria-hidden="true" />Export</Button>
      </div>
      <div
        className={styles.chart}
        ref={containerRef}
        role="img"
        aria-label={`${scene.instrument_id} ${scene.bars_interval} interactive candlestick chart with ${data.length} bars`}
      />
      <div className={styles.status} aria-live="polite">
        <span>{data.length} bars</span>
        <span>{scene.bars_interval.toUpperCase()}</span>
        <span>{scene.price_basis.replaceAll("_", " ")}</span>
        <span>Snapshot Trend {timeframe?.trend_state ?? "unknown"}</span>
        <span>Snapshot SMC {smartMoney?.trend ?? "unavailable"}</span>
        {!cutoff && typeof signedBody === "string" && <span>Latest Bar Body / Prior ATR(14) {signedBody}×</span>}
        <span>{drawingCount} {drawingCount === 1 ? "drawing" : "drawings"}</span>
      </div>
      {limitations.length > 0 && <div className={styles.help} role="note" aria-label="SMC Limitations">
        <p>SMC Limitations</p>
        <ul>{limitations.map((limitation) => <li key={limitation.code}>
          <span>{limitation.message}</span>
          <Disclosure title="Source Detail" variant="compact"><code>{limitation.code}</code></Disclosure>
        </li>)}</ul>
      </div>}
      <p className={styles.help}>Algorithm {scene.algorithm_version ?? "unavailable"} · SMC {smartMoney?.algorithm_version ?? "unavailable"} · Source interval {scene.bars_interval} · Snapshot {scene.as_of ?? "unavailable"}. {archivedMarkers ? "Saved drawings and trading-day labels are locked." : <>Derived SMC is locked; user drawings are editable{onCanvasChange ? " and can be saved as a reviewed version below" : " and session-only"}.</>}</p>
      {smartMoney?.liquidity_levels.some(level => Boolean(level.events?.length)) && <p className={styles.help}>Liquidity history records the first breach, the first close beyond its tolerance band, and the first later wick retest or close back through the level. Event times follow the source bar labels.</p>}
      {Boolean(smartMoney?.breaker_blocks?.length) && <p className={styles.help}>BB reverses an original order block after a later close through its far boundary. Its overlay begins at flip confirmation. A later close beyond the opposite boundary invalidates the zone.</p>}
      {cutoff && <p className={styles.help}>Cutoff filters confirmation times and bars. Zone and liquidity statuses describe the captured snapshot. Liquidity events retain their own observation times.</p>}
      <div className={styles.inspector}>
        <label><span>Inspect Structure</span><Select value={selectedId ?? ""} onChange={(event) => setSelectedId(event.target.value || null)}><option value="">Select an overlay or structure</option>{structures.map((row) => <option key={row.id} value={row.id}>{row.kind} · {row.occurred_at}</option>)}</Select></label>
        {selected && <div><p>{selected.kind} · {selected.values}</p><p>{dateLabelTimes ? "Occurrence label" : "Occurred"} {selected.occurred_at} · {dateLabelTimes ? "Confirmation label" : "Confirmed"} {selected.confirmed_at}</p><p>Status at snapshot: {selected.status}</p>{onSelectStructure && <Button onClick={() => onSelectStructure(selected, cutoff || null)}>Use as Research Context</Button>}</div>}
        {sessionDetail}
        {structures.length === 0 && <p>{dateLabelTimes ? "No structures in this snapshot." : "No confirmed structures at this cutoff."}</p>}
      </div>
      {error && <p className={styles.error}>{error}</p>}
      {!archivedMarkers && <p className={styles.help}>Right-click a user drawing to remove it. Drawings {onCanvasChange ? "are retained only after Save Drawing Version;" : "remain in the current chart session;"} changing Instrument, period, basis, algorithm version or cutoff starts a fresh canvas. Chart indicators are visual aids; the receipt below remains the sourced technical record.</p>}
    </section>
  );
}
