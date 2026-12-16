import { useEffect, useState } from "react";
import { dateInputValue } from "./journal-filters";
import type { ActivityClassification, CycleSortMode, CycleStatusFilter, JournalTab, PeriodFilter } from "./journal-types";

function defaults() {
  return {
    periodFilter: "ALL" as PeriodFilter, customPeriodStart: `${new Date().getFullYear()}-01-01`,
    customPeriodEnd: dateInputValue(), accountFilters: [] as string[], instrumentFilters: [] as string[],
    subjectFilters: [] as string[], classificationFilters: [] as ActivityClassification[],
    cyclePage: { id: "", offset: 0 }, cycleSortMode: "LATEST_DESC" as CycleSortMode,
    qualityFilter: "ALL", cycleStatusFilters: [] as CycleStatusFilter[], moreFilters: false,
  };
}
type Filters = ReturnType<typeof defaults>;
// A history entry gets a handle, never account identifiers or user text.
const visits = new Map<string, Filters>();

export function useJournalFilters(journalTab: JournalTab) {
  const [initial] = useState(() => typeof window !== "undefined" ? visits.get(history.state?.journalVisit) : undefined);
  const [filters, set] = useState(() => initial ?? defaults());
  const { subjectFilters, classificationFilters, qualityFilter, cycleStatusFilters, moreFilters } = filters;
  useEffect(() => {
    const id = history.state?.journalVisit ?? (crypto.randomUUID?.() ?? String(performance.now()));
    if (!history.state?.journalVisit) history.replaceState({...history.state,journalVisit:id}, "");
    visits.set(id, filters);
    if (visits.size > 8) visits.delete(visits.keys().next().value!);
  }, [filters]);
  const [actions] = useState(() => {
    function update<K extends keyof Filters>(key: K) {
      return (value: Filters[K]) => set(previous =>
        Object.is(previous[key], value) ? previous : {
          ...previous, [key]: value,
          ...(key === "moreFilters" ? {} : { cyclePage: { id: "", offset: 0 } }),
        });
    }
    return {
      setCycleSortMode: update("cycleSortMode"),
      setCycleOffset: (offset: number) => set(prev => ({...prev, cyclePage: {...prev.cyclePage, offset}})),
      setSelectedCycleId: (id: string) => set(prev => ({...prev, cyclePage: {...prev.cyclePage, id}})),
      setPeriodFilter: update("periodFilter"),
      setCustomPeriodStart: update("customPeriodStart"),
      setCustomPeriodEnd: update("customPeriodEnd"),
      setAccountFilters: update("accountFilters"),
      setInstrumentFilters: update("instrumentFilters"),
      setSubjectFilters: update("subjectFilters"),
      setClassificationFilters: update("classificationFilters"),
      setQualityFilter: update("qualityFilter"),
      setCycleStatusFilters: update("cycleStatusFilters"),
      setMoreFilters: update("moreFilters"),
    };
  });
  const cycleScope = journalTab === "overview" || journalTab === "cycles";
  const activeExtra = subjectFilters.length + (cycleScope ? cycleStatusFilters.length + Number(qualityFilter !== "ALL") : 0)
    + (cycleScope || journalTab === "behavior" ? classificationFilters.length : 0);
  const showExtra = moreFilters || activeExtra > 0 || !cycleScope;
  return {
    ...filters, ...actions, restoredFilters: !!initial, cycleScope, activeExtra, showExtra,
  };
}
