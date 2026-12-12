/** Keep wire decimals as text until the display formatter applies its rounding. */
export function decimalText(value: unknown): `${number}` | null {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) as `${number}` : null;
  if (typeof value !== "string") return null;
  const input = value.trim();
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) ? input as `${number}` : null;
}

export function nativeCurrency(value: unknown): string | null {
  return typeof value === "string" && /^[a-z]{3}$/i.test(value) ? value.toUpperCase() : null;
}

export function formatMoney(value: unknown, unit: unknown): string {
  const amount = decimalText(value), currency = nativeCurrency(unit);
  if (amount === null || currency === null || !Number.isFinite(Number(amount))) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
}

const formatters = new Map<number, Intl.NumberFormat>();
export function formatDecimal(value: unknown, maximumFractionDigits = 2): string {
  const numeric = decimalText(value);
  if (numeric === null) return typeof value === "string" && value.trim() ? value : "—";
  if (!Number.isFinite(Number(numeric))) return numeric;
  let formatter = formatters.get(maximumFractionDigits);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-US", { maximumFractionDigits });
    formatters.set(maximumFractionDigits, formatter);
  }
  return formatter.format(numeric);
}

const percentage = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
export function formatRatioPercent(value: unknown): string {
  const numeric = decimalText(value);
  return numeric === null || !Number.isFinite(Number(numeric)) ? "—" : percentage.format(numeric);
}
