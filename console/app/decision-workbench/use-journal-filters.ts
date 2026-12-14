import { useState } from "react";
import { dateInputValue } from "./journal-filters";
import type { ActivityClassification, CycleStatusFilter, JournalTab, PeriodFilter } from "./journal-types";

export function useJournalFilters(journalTab: JournalTab) {
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>("ALL");
  const [customPeriodStart, setCustomPeriodStart] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [customPeriodEnd, setCustomPeriodEnd] = useState(() => dateInputValue());
  const [accountFilters, setAccountFilters] = useState<string[]>([]);
  const [instrumentFilters, setInstrumentFilters] = useState<string[]>([]);
  const [subjectFilters, setSubjectFilters] = useState<string[]>([]);
  const [classificationFilters, setClassificationFilters] = useState<ActivityClassification[]>([]);
  const [qualityFilter, setQualityFilter] = useState("ALL");
  const [cycleStatusFilters, setCycleStatusFilters] = useState<CycleStatusFilter[]>([]);
  const [moreFilters, setMoreFilters] = useState(false);
  const cycleScope = journalTab === "overview" || journalTab === "cycles";
  const activeExtra = subjectFilters.length + (cycleScope ? cycleStatusFilters.length + Number(qualityFilter !== "ALL") : 0)
    + (cycleScope || journalTab === "behavior" ? classificationFilters.length : 0);
  const showExtra = moreFilters || activeExtra > 0 || !cycleScope;
  return {
    periodFilter, setPeriodFilter,
    customPeriodStart, setCustomPeriodStart,
    customPeriodEnd, setCustomPeriodEnd,
    accountFilters, setAccountFilters,
    instrumentFilters, setInstrumentFilters,
    subjectFilters, setSubjectFilters,
    classificationFilters, setClassificationFilters,
    qualityFilter, setQualityFilter,
    cycleStatusFilters, setCycleStatusFilters,
    cycleScope, activeExtra, moreFilters, setMoreFilters, showExtra,
  };
}
