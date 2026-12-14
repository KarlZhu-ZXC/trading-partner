import { sumDecimals } from "./decimal-sums.ts";
import { decimalText, formatMoney, nativeCurrency } from "./financial-format.ts";

type Cycle = Record<string, unknown>;
type Amounts = { net: string[]; gross: string[] };

export function cyclePnlPresentation(cycle: Cycle): {
  label: string; value: string; detail: string | null; tone: "positive" | "negative" | "";
} {
  for (const basis of ["net", "gross"]) {
    const amount = decimalText(cycle[basis + "_realized_pnl"]);
    const value = formatMoney(amount, cycle.currency);
    if (amount === null || value === "—") continue;
    const nonzero = /[1-9]/.test(amount.split(/[eE]/)[0]);
    return {
      label: basis === "net" ? "净盈亏" : "毛盈亏", value,
      detail: basis === "net" ? "扣除已知费用后" : "净值盈亏不可用",
      tone: !nonzero ? "" : amount.startsWith("-") ? "negative" : "positive",
    };
  }
  return { label: "P/L", value: "不可用", detail: null, tone: "" };
}

export function closedCyclePnl(cycles: Cycle[]) {
  const groups = new Map<string, Amounts>();
  let closed = 0;
  for (const cycle of cycles) {
    if (String(cycle.status).toUpperCase() !== "CLOSED") continue;
    closed++;
    const currency = nativeCurrency(cycle.currency);
    if (!currency) continue;
    const amounts = groups.get(currency) ?? { net: [], gross: [] };
    for (const basis of ["net", "gross"] as const) {
      const value = cycle[`${basis}_realized_pnl`];
      if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value)) amounts[basis].push(value);
    }
    groups.set(currency, amounts);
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
