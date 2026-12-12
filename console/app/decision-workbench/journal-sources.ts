import { asObject as asDict, textTrimmed as text } from "../lib/coerce";
import { envelopeData, listOf } from "../lib/api";
import { type Dict, type SubjectAggregate, type WorkbenchScope, type JournalWorkbenchResponse } from "./journal-types";

export function futureDateInput(days: number): string {
  const value = new Date();
  value.setDate(value.getDate() + days);
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

export function unwrap(value: unknown): Dict {
  return envelopeData<Dict>(value) ?? asDict(value);
}

export function stateOf(item: SubjectAggregate | undefined): Dict {
  return unwrap(item?.state);
}

export function scorecardRuns(payload: Dict | null): Dict[] {
  return listOf<Dict>(unwrap(asDict(payload?.scorecards)), "runs");
}

export function agendaItems(payload: Dict | null): Dict[] {
  return listOf<Dict>(unwrap(asDict(payload?.agenda)), "items");
}

export function monitorItems(payload: Dict | null): Dict[] {
  return listOf<Dict>(unwrap(asDict(payload?.monitors)), "items");
}

export function retroRuns(payload: Dict | null): Dict[] {
  return listOf<Dict>(unwrap(asDict(payload?.retro)), "runs");
}

export function latestBy(items: Dict[], field: string): Dict | null {
  return [...items].sort((left, right) => {
    const leftTime = Date.parse(text(left[field], "")) || 0;
    const rightTime = Date.parse(text(right[field], "")) || 0;
    return rightTime - leftTime;
  })[0] ?? null;
}

export function journalReadState(
  navigationReady: boolean,
  scope: WorkbenchScope,
  workbench: { loading: boolean; data: JournalWorkbenchResponse | null; error: string | null },
  observations: { loading: boolean; data: unknown; error: string | null },
  pinnedRevisionId: string | null,
) {
  const scopeMismatch = Boolean(workbench.data?.scope && workbench.data.scope !== scope);
  const needsInbox = scope === "notes" && !pinnedRevisionId;
  return {
    loading: !navigationReady
      || (scopeMismatch && !workbench.error)
      || (workbench.loading && workbench.data === null)
      || (needsInbox && observations.loading && observations.data === null),
    error: workbench.error || (needsInbox ? observations.error : null),
    scopeError: scopeMismatch && Boolean(workbench.error),
  };
}
