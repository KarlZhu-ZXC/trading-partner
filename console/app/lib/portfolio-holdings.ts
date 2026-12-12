import { fixedDecimal, MAX_DECIMAL_EXPONENT, scaleDecimals } from "./decimal-sums.ts";
import { historicalTime } from "./historical-trade-plan.ts";
import { decimalText, nativeCurrency } from "./financial-format.ts";

type Position = Record<string, unknown>;
const zero = BigInt(0);
const ten = BigInt(10);

function arithmeticDecimal(value: unknown): string | null {
  const input = decimalText(value);
  if (input === null) return null;
  const exponent = input.match(/e([+-]?\d+)$/i);
  return exponent && Math.abs(Number(exponent[1])) > MAX_DECIMAL_EXPONENT ? null : input;
}

/** Use the same four-place, half-up display convention as AccountPositionDTO. */
function unitPrice(total: bigint, count: bigint): string | null {
  if (count <= zero) return null;
  const magnitude = total < zero ? -total : total;
  const rounded = (magnitude * BigInt(10000) + count / BigInt(2)) / count;
  return fixedDecimal(total < zero ? -rounded : rounded, 4);
}

export function snapshotPrice(position: Position): string | null {
  const direct = decimalText(position.snapshot_price) ?? decimalText(position.market_price);
  if (direct !== null) return direct;
  const marketValue = arithmeticDecimal(position.market_value);
  const quantity = arithmeticDecimal(position.quantity);
  if (marketValue === null || quantity === null) return null;
  const { units: [amount, shares] } = scaleDecimals([marketValue.replace(/^[+-]/, ""), quantity]);
  return unitPrice(amount, shares);
}

export function snapshotPriceBasis(position: Position): string | null {
  if (snapshotPrice(position) === null) return null;
  if (typeof position.snapshot_price_basis === "string") return position.snapshot_price_basis;
  return decimalText(position.market_price) !== null ? "BROKER_REPORTED_PRICE" : "BROKER_VALUATION_ONLY";
}

type Summary = { quantity: string | null; averageCost: string | null; currency: string };

function summarize(positions: Position[], currency: string): Summary {
  const quantities: string[] = [];
  const costs: (string | null)[] = [];
  for (const position of positions) {
    const magnitude = arithmeticDecimal(position.quantity)?.replace(/^[+-]/, "");
    if (!magnitude) return { quantity: null, averageCost: null, currency };
    const short = String(position.side).toLowerCase() === "short";
    quantities.push(short ? `-${magnitude}` : magnitude);
    costs.push(arithmeticDecimal(position.average_cost));
  }
  const shares = scaleDecimals(quantities);
  const quantity = fixedDecimal(shares.units.reduce((sum, q) => sum + q, zero), shares.scale);
  const magnitudes = shares.units.map(q => q < zero ? -q : q);
  if (costs.some((p, i) => p === null && magnitudes[i] !== zero)) {
    return { quantity, averageCost: null, currency };
  }
  const prices = scaleDecimals(costs.map(p => p ?? "0"));
  const grossShares = magnitudes.reduce((sum, q) => sum + q, zero);
  const costValue = prices.units.reduce((sum, p, i) => sum + p * magnitudes[i], zero);
  // Share scales cancel in the weighted mean.
  const averageCost = unitPrice(costValue, grossShares * ten ** BigInt(prices.scale));
  return { quantity, averageCost, currency };
}

export function exposurePositionSummaries(accounts: Position[]): Map<string, Summary> {
  const groups = new Map<string, { positions: Position[]; currency: string }>();
  for (const account of accounts) {
    if (!Array.isArray(account.positions)) continue;
    for (const position of account.positions) {
      if (!position || typeof position.instrument_id !== "string" || typeof position.currency !== "string") continue;
      const currency = position.currency.trim().toUpperCase();
      if (!position.instrument_id || !currency) continue;
      const key = `${position.instrument_id}/${currency}`;
      const group = groups.get(key);
      if (group) group.positions.push(position);
      else groups.set(key, { positions: [position], currency });
    }
  }
  return new Map(Array.from(groups, ([key, group]) => [key, summarize(group.positions, group.currency)]));
}

/** Basis points of this exact snapshot's NAV, rounded only once, never mixing currencies. */
export function holdingWeight(account: Position, position: Position): string | null {
  const currency = nativeCurrency(account.base_currency);
  const asOf = historicalTime(account.account_as_of);
  const mark = historicalTime(position.market_price_at);
  const amount = arithmeticDecimal(position.market_value);
  const nav = arithmeticDecimal(account.net_assets);
  const warnings = account.warning_codes;
  if (!currency || nativeCurrency(position.currency) !== currency || nav === null || amount === null ||
      asOf === null || (position.market_price_at != null && (mark === null || mark > asOf)) ||
      !["long", "short"].includes(String(position.side).toLowerCase()) ||
      (amount.startsWith("-") && String(position.side).toLowerCase() !== "short") ||
      (Array.isArray(warnings) && warnings.includes("MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED"))) return null;
  const { units: [value, assets] } = scaleDecimals([amount.replace(/^[+-]/, ""), nav]);
  if (assets <= zero) return null;
  return fixedDecimal((value * BigInt(10000) + assets / BigInt(2)) / assets, 2);
}
