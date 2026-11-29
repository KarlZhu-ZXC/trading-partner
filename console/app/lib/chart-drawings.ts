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
  if (user.length > 100) throw new Error("Save up to 100 drawings per version.");
  const result = user.map((item): UserChartDrawing => {
    const tool = item.name as UserChartDrawing["tool"];
    const bounds = COUNTS[tool];
    if (!bounds || item.currentStep !== -1 || item.points.length < bounds[0] || item.points.length > bounds[1]) {
      throw new Error("Finish the drawing before saving, or clear the incomplete drawing.");
    }
    const points = item.points.map((point) => {
      if (typeof point.timestamp !== "number" || !visibleTimestamps.has(point.timestamp)
        || typeof point.value !== "number" || !Number.isFinite(point.value) || Math.abs(point.value) > 1e18) {
        throw new Error("Place every anchor on a visible source bar before saving.");
      }
      // The interactive library is a floating-point visual surface. Persist its anchors
      // as bounded decimal strings; source prices remain the original exact strings.
      return { timestamp: new Date(point.timestamp).toISOString(), value: point.value.toFixed(12).replace(/\.?0+$/, "") || "0" };
    });
    const annotation = tool === "simpleAnnotation" && typeof item.extendData === "string" ? item.extendData : "";
    if (tool === "simpleAnnotation" && (annotation.length > 500 || !isPlainDrawingAnnotation(annotation))) {
      throw new Error("Annotations need 1–500 plain-text characters.");
    }
    return { tool, points, annotation };
  });
  if (result.reduce((count, item) => count + item.points.length, 0) > 4000) throw new Error("Save up to 4,000 anchors per version.");
  return result;
}

export function canvasFingerprint(canvas: Pick<DrawingCanvas, "drawings" | "cutoff">): string {
  return JSON.stringify({ drawings: canvas.drawings, cutoff: canvas.cutoff });
}
