import { sumDecimals } from "./decimal-sums.ts";

type Cycle = Record<string, unknown>;
type Amounts = { net: string[]; gross: string[] };

export function closedCyclePnl(cycles: Cycle[]) {
  const groups = new Map<string, Amounts>();
  let closed = 0;
  for (const cycle of cycles) {
    if (String(cycle.status).toUpperCase() !== "CLOSED") continue;
    closed++;
    if (typeof cycle.currency !== "string" || !cycle.currency.trim()) continue;
    const amounts = groups.get(cycle.currency) ?? { net: [], gross: [] };
    for (const basis of ["net", "gross"] as const) {
      const value = cycle[`${basis}_realized_pnl`];
      if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value)) amounts[basis].push(value);
    }
    groups.set(cycle.currency, amounts);
  }
  return {
    closed,
    amounts: [...groups].sort(([left], [right]) => left.localeCompare(right)).flatMap(([currency, group]) =>
      (["net", "gross"] as const).flatMap(basis => {
        const amount = sumDecimals(group[basis]);
        return amount === null ? [] : [{ currency, basis, amount, count: group[basis].length }];
      })),
  };
}
