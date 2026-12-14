type CycleCounts = {
  add_count?: unknown;
  reduce_count?: unknown;
  warning_codes?: unknown;
};

export const CYCLE_ACTIVITY_COUNTS_HELP =
  "交易记录计数：初始买入被排除，最终卖出被包含。";

function count(value: unknown): string {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? String(parsed) : "—";
}

export function cycleActivityCounts(cycle: CycleCounts): string {
  if (Array.isArray(cycle.warning_codes)
    && cycle.warning_codes.includes("MANUAL_RECOMPUTE_REQUIRED")) return "— / —";
  return `${count(cycle.add_count)} / ${count(cycle.reduce_count)}`;
}
