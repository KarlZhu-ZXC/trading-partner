import type { Overlay } from "klinecharts";

export type UserChartDrawing = {
  tool: "segment" | "horizontalStraightLine" | "priceChannelLine" | "parallelStraightLine" | "fibonacciLine" | "brush" | "simpleAnnotation";
  points: Array<{ timestamp: string; value: string }>;
  annotation: string;
};
export type DrawingCanvas = { drawings: UserChartDrawing[]; cutoff: string | null; error: string | null };
const COUNTS: Record<UserChartDrawing["tool"], [number, number]> = {
  segment: [2, 2], horizontalStraightLine: [1, 1], priceChannelLine: [3, 3],
  parallelStraightLine: [3, 3], fibonacciLine: [2, 2], brush: [2, 500], simpleAnnotation: [1, 1],
};

// eslint-disable-next-line no-control-regex -- Plain chart annotations exclude ASCII control characters.
const ANNOTATION_DISALLOWED = /[<>\x00-\x1f]/u;

export function isPlainDrawingAnnotation(value: string): boolean {
  return Boolean(value.trim()) && !ANNOTATION_DISALLOWED.test(value);
}

export function collectUserDrawings(overlays: Overlay[], visibleTimestamps: Set<number>): UserChartDrawing[] {
  const user = overlays.filter((item) => item.groupId === "user:drawing");
  if (user.length > 100) throw new Error("每版本最多保存100张图表。");
  const result = user.map((item): UserChartDrawing => {
    const tool = item.name as UserChartDrawing["tool"];
    const bounds = COUNTS[tool];
    if (!bounds || item.currentStep !== -1 || item.points.length < bounds[0] || item.points.length > bounds[1]) {
      throw new Error("请先完成绘图再保存，或清除未完成的绘图。");
    }
    const points = item.points.map((point) => {
      if (typeof point.timestamp !== "number" || !visibleTimestamps.has(point.timestamp)
        || typeof point.value !== "number" || !Number.isFinite(point.value) || Math.abs(point.value) > 1e18) {
        throw new Error("保存前，请将每个锚点放置在可见的源条上。");
      }
      // The interactive library is a floating-point visual surface. Persist its anchors
      // as bounded decimal strings; source prices remain the original exact strings.
      return { timestamp: new Date(point.timestamp).toISOString(), value: point.value.toFixed(12).replace(/\.?0+$/, "") || "0" };
    });
    const annotation = tool === "simpleAnnotation" && typeof item.extendData === "string" ? item.extendData : "";
    if (tool === "simpleAnnotation" && (annotation.length > 500 || !isPlainDrawingAnnotation(annotation))) {
      throw new Error("注释需为1到500个纯文本字符。");
    }
    return { tool, points, annotation };
  });
  if (result.reduce((count, item) => count + item.points.length, 0) > 4000) throw new Error("每个版本可保存最多 4,000 个锚点。");
  return result;
}

export function canvasFingerprint(canvas: Pick<DrawingCanvas, "drawings" | "cutoff">): string {
  return JSON.stringify({ drawings: canvas.drawings, cutoff: canvas.cutoff });
}
