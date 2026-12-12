import { listOf } from "../lib/api";
import { textTrimmed as text } from "../lib/coerce";
import { activityKey } from "../lib/execution-review";
import { type Dict, type ActivityClassification, type CycleStatusFilter, type CycleSortMode } from "./journal-types";
import { cycleReviewTime, matchesCycleActivity, upper } from "./journal-filters";
import { cyclePnlPresentation } from "../lib/journal-cycle-pnl";

type Selection = {
  tradeCycleData: Dict; allTransactions: Dict[]; activeInstrumentFilters: string[]; contextInstrumentFilters: string[];
  accountFilters: string[]; classificationFilters: ActivityClassification[]; activePeriodStart: number | null;
  activePeriodEnd: number | null; cycleStatusFilters: CycleStatusFilter[]; qualityFilter: string;
  cycleSortMode: CycleSortMode; cycleOffset: number; cyclePageSize: number; selectedCycleId: string;
};

export function selectCycles({
    tradeCycleData, allTransactions, activeInstrumentFilters, contextInstrumentFilters,
    accountFilters, classificationFilters, activePeriodStart, activePeriodEnd,
    cycleStatusFilters, qualityFilter, cycleSortMode, cycleOffset, cyclePageSize, selectedCycleId,
}: Selection) {
  const allTradeCycles = listOf<Dict>(tradeCycleData, "cycles");
  const transactionByActivity = new Map(allTransactions.map(transaction => [activityKey(transaction), transaction]));
  const latestByCycle = new Map<Dict, number>();
  function cycleLatestActivityTime(cycle: Dict): number {
    const cached = latestByCycle.get(cycle);
    if (cached !== undefined) return cached;
    let latest = -Infinity;
    for (const id of listOf<string>(cycle, "activity_ids")) {
      const key = activityKey({ ...cycle, provider_transaction_id: id });
      const row = key && transactionByActivity.get(key);
      if (row && row.instrument_id === cycle.instrument_id && row.currency === cycle.currency) {
        const occurred = Date.parse(text(row.occurred_at, ""));
        if (Number.isFinite(occurred)) latest = Math.max(latest, occurred);
      }
    }
    if (!Number.isFinite(latest)) latest = cycleReviewTime(cycle);
    latestByCycle.set(cycle, latest);
    return latest;
  }
  const overallCycleQuality = upper(tradeCycleData.status, "UNKNOWN");
  const incompleteCycleCount = allTradeCycles.filter((cycle) => upper(cycle.quality) === "INCOMPLETE").length;
  const unresolvedCycleCount = allTradeCycles.filter((cycle) => upper(cycle.status) === "UNRESOLVED").length;
  const cycleCandidates = allTradeCycles
    .filter((cycle) => activeInstrumentFilters.length === 0 || activeInstrumentFilters.includes(text(cycle.instrument_id, "")))
    .filter((cycle) => accountFilters.length === 0 || accountFilters.includes(text(cycle.account_ref, "")))
    .filter((cycle) => classificationFilters.length === 0 || classificationFilters.includes(upper(cycle.classification) as ActivityClassification))
    .filter((cycle) => activePeriodStart === null || cycleReviewTime(cycle) >= activePeriodStart)
    .filter((cycle) => activePeriodEnd === null || cycleReviewTime(cycle) <= activePeriodEnd);
  const cycleStatusCounts = Object.fromEntries(
    (["OPEN", "CLOSED", "UNRESOLVED"] as CycleStatusFilter[]).map((status) => [
      status,
      cycleCandidates.filter((cycle) => upper(cycle.status) === status).length,
    ]),
  ) as Record<CycleStatusFilter, number>;
  const cycleIncompleteCount = cycleCandidates.filter((cycle) => upper(cycle.quality) === "INCOMPLETE").length;
  const tradeCycles = cycleCandidates
    .filter((cycle) => cycleStatusFilters.length === 0 || cycleStatusFilters.includes(upper(cycle.status) as CycleStatusFilter))
    .filter((cycle) => qualityFilter === "ALL" || upper(cycle.quality) === qualityFilter)
    .sort((left, right) => {
      const instrumentOrder = text(left.instrument_id, "").localeCompare(text(right.instrument_id, ""), "en", { numeric: true });
      const latestOrder = cycleLatestActivityTime(left) - cycleLatestActivityTime(right);
      const openedOrder = (Date.parse(text(left.opened_at, "")) || 0) - (Date.parse(text(right.opened_at, "")) || 0);
      const comparison = cycleSortMode === "LATEST_ASC" ? latestOrder
        : cycleSortMode === "OPENED_DESC" ? -openedOrder
          : cycleSortMode === "OPENED_ASC" ? openedOrder
            : cycleSortMode === "INSTRUMENT_ASC" ? instrumentOrder
              : cycleSortMode === "INSTRUMENT_DESC" ? -instrumentOrder
                : -latestOrder;
      return comparison || -latestOrder || text(left.cycle_id, "").localeCompare(text(right.cycle_id, ""));
    });

  const subjectTradeCycles = tradeCycles.filter((cycle) =>
    contextInstrumentFilters.length === 0
      || contextInstrumentFilters.includes(text(cycle.instrument_id, ""))
  );
  const tradeCycleOverrides = listOf<Dict>(tradeCycleData, "override_revisions");
  const latestTradeCycle = subjectTradeCycles[0] ?? null;
  const latestCyclePnl = latestTradeCycle ? cyclePnlPresentation(latestTradeCycle) : null;
  const tradeCycleProjectionIncomplete = upper(tradeCycleData.status) !== "COMPLETE";
  const visibleTradeCycles = tradeCycles.slice(cycleOffset, cycleOffset + cyclePageSize);
  const selectedCycle = tradeCycles.find((cycle) => text(cycle.cycle_id, "") === selectedCycleId)
    ?? visibleTradeCycles[0]
    ?? null;
  const selectedCyclePnl = selectedCycle ? cyclePnlPresentation(selectedCycle) : null;
  const selectedCycleActivityIds = new Set(listOf<string>(selectedCycle, "activity_ids"));
  const selectedCycleTransactions = allTransactions.filter((transaction) =>
    matchesCycleActivity(transaction, selectedCycle, selectedCycleActivityIds)
  );
  const closedHoldingCycles = tradeCycles.filter((cycle) =>
    upper(cycle.status) === "CLOSED"
      && upper(cycle.classification) !== "CASH_MANAGEMENT"
  );

  return {
    allTradeCycles, transactionByActivity, cycleLatestActivityTime, overallCycleQuality,
    incompleteCycleCount, unresolvedCycleCount, cycleStatusCounts, cycleIncompleteCount,
    tradeCycles, subjectTradeCycles, tradeCycleOverrides, latestTradeCycle, latestCyclePnl,
    tradeCycleProjectionIncomplete, visibleTradeCycles, selectedCycle, selectedCyclePnl,
    selectedCycleTransactions, closedHoldingCycles,
  };
}
