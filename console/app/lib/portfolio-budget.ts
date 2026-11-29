import { positionWarning, sameDecimal } from "./note-position-preview.ts";

export type BudgetAccount = {
  snapshot_id: string; provider: string; environment: string; account_ref: string; currency: string;
  account_as_of: string; fetched_at: string; cash: string | null; net_assets: string | null; warning_codes: string[];
  cash_basis?: string; buying_power?: string | null; margin_used?: string | null;
  held_instruments?: BudgetInstrument[] | null;
  funds_details?: { cash_on_hold: string | null; native_cash: {
    currency: string; cash: string | null; withdrawable_cash: string | null; cash_buying_power: string | null;
  }[] } | null;
};
export type BudgetOpenBuy = {
  snapshot_id: string; provider_order_id: string; instrument_id: string; status: "pending" | "partial";
  quantity: string; filled_quantity: string | null; remaining_quantity: string | null;
  limit_price: string | null; price_currency: string; submitted_at: string | null;
  remaining_limit_notional?: string | null;
};
export type BudgetInstrument = { instrument_id: string; symbol: string; name: string; currency: string; market: "US" | "A_SHARE"; asset_type: string };
export type BudgetInput = { instrument_id: string; price: string; quantity: string };
export type BudgetResult = {
  account: BudgetAccount; inputs: BudgetInput[]; status: string; funding_status: string;
  revalued_nav: string | null; total_allocated: string | null; residual_cash: string | null;
  assets: { instrument_id: string; selected: boolean; assumed_price: string | null; allocated: string; quantity_added: string; trade_unit_basis: string;
    before: { quantity: string; market_value: string; weight_percent: string };
    after: { quantity: string; market_value: string; weight_percent: string } }[];
  observed_open_buy_instruments?: string[];
  observed_open_buy_orders?: BudgetOpenBuy[]; observed_open_buy_count?: number;
  account_open_buy_summary?: {
    observed_count: number; priced_count: number; priced_limit_notional: string | null;
  } | null;
  warning_codes: string[]; execution_effect: false; policy_comparison?: unknown; policy_cutoff?: string;
};
export type BudgetErrors = { instrument_id?: string; price?: string; quantity?: string };

/** UI bounds mirror the server's decimal range without Number or float arithmetic. */
export function positiveDecimal(value: string): boolean {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || !/[1-9]/.test(value)) return false;
  const whole = match[1].replace(/^0+/, "");
  const fraction = match[2] ?? "";
  return whole.length <= 16 && fraction.length <= 12 && whole.length + fraction.length <= 28 && value.length <= 64;
}
export function sameBudgetAccount(left: BudgetAccount, right: BudgetAccount): boolean {
  return (["snapshot_id", "provider", "environment", "account_ref", "currency"] as const)
    .every(key => left[key] === right[key]);
}

export function validateBudgetRows(rows: (BudgetInput & { market: string })[]): BudgetErrors[] {
  return rows.map(row => {
    const errors: BudgetErrors = {};
    if (!row.instrument_id) errors.instrument_id = "先搜索本地目录，再选择一个确切标的。";
    if (!positiveDecimal(row.price)) errors.price = "假设价须大于 0，最多 16 位整数、12 位小数；请用普通数字填写。";
    if (!positiveDecimal(row.quantity)) errors.quantity = "拟买股数须大于 0，最多 16 位整数、12 位小数。";
    else if (row.market === "US" && /[1-9]/.test(row.quantity.trim().split(".")[1] ?? "")) errors.quantity = "美股首版按普通整股测算，请填写整数股数。";
    if (!errors.price && row.instrument_id && rows.some(other => other !== row && other.instrument_id === row.instrument_id && positiveDecimal(other.price) && !sameDecimal(other.price, row.price))) errors.price = "同一标的请使用同一个假设价，合并股数后统一重估。";
    return errors;
  });
}

export function matchesBudgetResult(result: Pick<BudgetResult, "account" | "inputs" | "execution_effect">, account: BudgetAccount, inputs: BudgetInput[]): boolean {
  if (result.execution_effect !== false || !result.account || !Array.isArray(result.inputs)) return false;
  if (!sameBudgetAccount(result.account, account)) return false;
  return result.inputs.length === inputs.length && result.inputs.every((item, index) =>
    item.instrument_id === inputs[index].instrument_id &&
    sameDecimal(item.price, inputs[index].price) && sameDecimal(item.quantity, inputs[index].quantity)
  );
}

const WARNINGS: Record<string, string> = {
  COMBINED_BUYS_EXCEED_BOOK_CASH: "这些买入合计超过账户账面现金。即使每笔单独可承担，也不能重复使用同一笔现金；没有假设融资。",
  SETTLEMENT_AND_RESERVED_CASH_NOT_VERIFIED: "已结算现金和逐单预留资金未核实。预算依据为账面现金。",
  OTHER_ASSETS_HELD_AT_SNAPSHOT_VALUE: "所选已有持仓按同一组假设价重估一次；其他资产维持快照市值，没有预测其价格变化。",
  OPTIONS_NOT_REVALUED_OR_RISK_ASSESSED: "账户期权仅保留原快照市值；未重估期权、保证金或相关组合风险。",
  ACTION_TRADE_UNIT_UNKNOWN: "A 股的适用买入单位尚未确认；金额、数量与集中度仅为理论情景，不代表可执行委托。",
  FULL_PORTFOLIO_RISK_NOT_EVALUATED: "这里只对照所列政策阈值，未评估完整组合风险。",
  OPEN_ORDERS_NOT_INCLUDED_IN_THRESHOLD_COMPARISON: "政策阈值对照未纳入挂单的资金或仓位影响。",
  CASH_AND_FUNDING_UNKNOWN: "缺少账户现金，资金是否超预算和剩余现金均未知。",
  MATCHING_OPEN_ORDER_RECORDS_CONFLICT: "同一委托存在互相冲突的记录，已从同向买单明细排除。",
};
export function budgetWarning(code: string) { return WARNINGS[code] ?? positionWarning(code); }
export function budgetFunding(status: string) {
  return ({ WITHIN_BOOK_CASH: "合计未超账面现金（不代表可执行）", EXCEEDS_BOOK_CASH: "合计超出账面现金", UNKNOWN: "资金满足情况未知" } as Record<string, string>)[status] ?? "资金满足情况未知";
}


export function observedBuyOverlap(result: BudgetResult): string | null {
  const ids = result.observed_open_buy_instruments;
  if (!Array.isArray(ids) || !ids.length || !ids.every(id => result.inputs.some(input => input.instrument_id === id))) return null;
  return `账户快照中，这些拟买入标的已有同向未完成买单：${ids.join("、")}。请核对是否重复安排；预算未扣减挂单资金。`;
}

export function observedBuyDetails(result: BudgetResult): BudgetOpenBuy[] {
  const rows = result.observed_open_buy_orders;
  const count = result.observed_open_buy_count;
  const decimal = (value: unknown) => typeof value === "string" && /^(?:\+?\d+(?:\.\d+)?|-0+(?:\.0+)?)(?:[eE][+-]?\d+)?$/.test(value);
  if (!Array.isArray(rows) || typeof count !== "number" || !Number.isSafeInteger(count)
      || count < 0 || rows.length !== Math.min(count, 20) || !observedBuyOverlap(result)) return [];
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || row.snapshot_id !== result.account.snapshot_id || !result.observed_open_buy_instruments?.includes(row.instrument_id)
        || typeof row.provider_order_id !== "string" || !row.provider_order_id || ids.has(row.provider_order_id)
        || !["partial", "pending"].includes(row.status) || !decimal(row.quantity)
        || (row.filled_quantity !== null && !decimal(row.filled_quantity))
        || (row.remaining_quantity !== null && !decimal(row.remaining_quantity))
        || (row.filled_quantity === null) !== (row.remaining_quantity === null)
        || (row.limit_price !== null && !decimal(row.limit_price)) || typeof row.price_currency !== "string" || !row.price_currency
        || (row.remaining_limit_notional != null && (
          !decimal(row.remaining_limit_notional) || row.limit_price === null || row.remaining_quantity === null
        ))
        || (row.submitted_at !== null && typeof row.submitted_at !== "string")) return [];
    ids.add(row.provider_order_id);
  }
  return rows;
}
