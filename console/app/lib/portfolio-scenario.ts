"use client";

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { getJson } from "./api";
import type { BudgetAccount, BudgetInstrument } from "./portfolio-budget";

export async function readBudgetAccounts(through = "", includeHoldings = false): Promise<BudgetAccount[]> {
  const params = new URLSearchParams();
  if (through) params.set("through", through);
  if (includeHoldings) params.set("include_holdings", "true");
  const { data } = await getJson(`/api/portfolio/budget/context${params.size ? `?${params}` : ""}`) as {
    data: { accounts: BudgetAccount[]; execution_effect: false; through?: string };
  };
  if (data.execution_effect !== false || !Array.isArray(data.accounts) || (data.through ?? "") !== through) {
    throw new Error("Saved account context mismatch");
  }
  if (includeHoldings && data.accounts.some(account => account.held_instruments !== null
      && !Array.isArray(account.held_instruments))) throw new Error("Saved holdings scope unavailable");
  return data.accounts;
}

export function keepSelectedBudgetAccounts(previous: BudgetAccount[], loaded: BudgetAccount[], selected: string[]) {
  return [...previous.filter(account => selected.includes(account.snapshot_id)
    && !loaded.some(next => next.snapshot_id === account.snapshot_id)), ...loaded];
}

export type InstrumentSearchRow = {
  id: number;
  market: BudgetInstrument["market"];
  query: string;
  instrument_id: string;
  hits: BudgetInstrument[];
  searching: boolean;
  searchError: string | null;
};

const idleSearch = { searching: false, searchError: null };
const selectedHit = (row: InstrumentSearchRow) => row.hits.filter(item => item.instrument_id === row.instrument_id);

export function selectScenarioInstrument<T extends Record<string, string>>(
  previous: string, instrumentId: string, emptyDraft: T,
) {
  return {
    ...(instrumentId !== previous ? emptyDraft : {}),
    instrument_id: instrumentId,
  };
}

export function useScenarioInstrumentSearch<Row extends InstrumentSearchRow>(
  setRows: Dispatch<SetStateAction<Row[]>>,
) {
  const searches = useRef(new Map<number, symbol>());
  useEffect(() => {
    const active = searches.current;
    return () => active.clear();
  }, []);

  function apply(id: number, patch: (row: Row) => Partial<Row> | Partial<InstrumentSearchRow>) {
    setRows(rows => rows.map(row => row.id === id ? { ...row, ...patch(row) } : row));
  }

  function update(id: number, patch: Partial<Row>) {
    if ("market" in patch || "query" in patch) searches.current.delete(id);
    apply(id, row => {
      if ("market" in patch) return { ...patch, ...idleSearch, instrument_id: "", hits: [] };
      if ("query" in patch) return { ...patch, ...idleSearch, hits: selectedHit(row) };
      return patch;
    });
  }

  async function search({ id, query, market, searching }: InstrumentSearchRow) {
    if (!query.trim() || searching) return;
    const request = Symbol();
    searches.current.set(id, request);
    apply(id, row => ({ ...idleSearch, hits: selectedHit(row), searching: true }));
    try {
      const { data } = await getJson(`/api/portfolio/budget/instruments?query=${encodeURIComponent(query.trim())}&market=${market}`) as {
        data: { items: BudgetInstrument[]; basis: string };
      };
      if (searches.current.get(id) !== request) return;
      if (data.basis !== "LOCAL_INSTRUMENT_MASTER_ONLY" || !Array.isArray(data.items)
        || data.items.some(item => item.market !== market)) throw new Error("Local instrument catalogue mismatch");
      apply(id, row => ({
        hits: [...selectedHit(row).filter(item => !data.items.some(hit => hit.instrument_id === item.instrument_id)), ...data.items],
        searching: false,
        searchError: data.items.length ? null : "本地目录没有匹配结果。请缩短名称或填写完整代码。",
      }));
    } catch {
      if (searches.current.get(id) === request) {
        apply(id, () => ({ searching: false, searchError: "本地目录暂未读到，已有输入保留，请重试。" }));
      }
    }
  }

  return { search, update, forget: (id: number) => searches.current.delete(id) };
}

let dirtyScenarios = 0;

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function beforeNavigation(event: MouseEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
  const destination = new URL(link.href, window.location.href);
  if (destination.pathname === window.location.pathname && destination.search === window.location.search) return;
  if (window.confirm("预算或资金去向比较有未保存的输入。离开会丢失草稿，仍要继续吗？")) return;
  event.preventDefault();
  event.stopPropagation();
}

export function usePortfolioScenarioDraftGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    if (++dirtyScenarios === 1) {
      window.addEventListener("beforeunload", beforeUnload);
      document.addEventListener("click", beforeNavigation, true);
    }
    return () => {
      if (--dirtyScenarios === 0) {
        window.removeEventListener("beforeunload", beforeUnload);
        document.removeEventListener("click", beforeNavigation, true);
      }
    };
  }, [dirty]);
}
