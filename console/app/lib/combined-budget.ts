import { historicalTime } from "./historical-trade-plan.ts";
import { sameDecimal } from "./note-position-preview.ts";
import { matchesBudgetResult, sameBudgetAccount, validateBudgetRows, type BudgetAccount, type BudgetInput, type BudgetResult } from "./portfolio-budget.ts";
import { isReferenceRate, referenceGapLabels, referenceRateVisible, type ReferenceRate } from "./reference-returns.ts";
export type CombinedBudgetInput = BudgetInput & { snapshot_id: string };
export type CombinedBudgetAsset = BudgetResult["assets"][number] & { valuation_basis: "ASSUMED_PRICE" | "SNAPSHOT_VALUE"; snapshot_ids: string[] };
export type CombinedAccountResult = Omit<BudgetResult, "assets"> & { assets: (BudgetResult["assets"][number] & { valuation_basis: "ASSUMED_PRICE" | "SNAPSHOT_VALUE" })[] };
export const MAX_COMBINED_ACCOUNTS = 10;
export type CombinedBudgetResult = {
  basis: "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS" | "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS"; accounts: CombinedAccountResult[]; inputs: CombinedBudgetInput[];
  currency: string; environment: "real"; as_of: string; account_as_of_min: string; account_as_of_max: string; fetched_at_min: string; fetched_at_max: string;
  status: "CALCULATED" | "THEORETICAL_ONLY" | "UNKNOWN" | "UNAVAILABLE"; funding_status: "WITHIN_EACH_ACCOUNT_BOOK_CASH" | "ACCOUNT_DEFICIT" | "UNKNOWN";
  revalued_nav: string | null; total_allocated: string | null; original_cash: string | null; residual_cash: string | null; assets: CombinedBudgetAsset[];
  policy_comparison?: unknown; warning_codes: string[]; execution_effect: false;
};
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("跨账户结果格式不可用。"); return value as Record<string, unknown>; }
const decimal = (value: unknown): value is string => typeof value === "string" && /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(value);
const nullableDecimal = (value: unknown) => value === null || decimal(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string" && item.length > 0);
const instrument = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]*:[A-Za-z][A-Za-z0-9_]*:[^\s:]+$/u.test(value);
const accountKey = (value: BudgetAccount) => JSON.stringify([value.provider, value.environment, value.account_ref]);
export function combinedAccountError(accounts: BudgetAccount[], sameCurrency = true): string | null {
  if (accounts.length < 2 || accounts.length > MAX_COMBINED_ACCOUNTS) return `请选择 2–${MAX_COMBINED_ACCOUNTS} 个账户快照。`;
  if (accounts.some(account => account.environment !== "real")) return "跨账户测算仅支持真实环境账户快照。";
  if (new Set(accounts.map(account => account.snapshot_id)).size !== accounts.length || new Set(accounts.map(accountKey)).size !== accounts.length) return "同一账户只能选择一个快照。";
  if (sameCurrency && (!accounts[0].currency || accounts.some(account => account.currency !== accounts[0].currency))) return "所选账户必须使用同一币种。不同币种可使用参考汇率查看持仓。";
  return null;
}
export function validateCombinedRows(rows: (CombinedBudgetInput & { market: string })[], accounts: BudgetAccount[]) {
  return validateBudgetRows(rows).map((error, index) => ({ ...error, ...(!accounts.some(account => account.snapshot_id === rows[index].snapshot_id) ? { snapshot_id: "请明确选择这笔买入所属的账户。" } : {}) }));
}
function assets(value: unknown, inputs: CombinedBudgetInput[], accountSnapshot?: string): (BudgetResult["assets"][number] & { valuation_basis: "ASSUMED_PRICE" | "SNAPSHOT_VALUE"; snapshot_ids?: string[] })[] {
  if (!Array.isArray(value)) throw new Error("持仓范围不可用。");
  const result = value.map(value => {
    const row = object(value), before = object(row.before), after = object(row.after);
    if (!instrument(row.instrument_id) || typeof row.selected !== "boolean" || !["ASSUMED_PRICE", "SNAPSHOT_VALUE"].includes(String(row.valuation_basis)) || !nullableDecimal(row.assumed_price) || !decimal(row.allocated) || !decimal(row.quantity_added) || typeof row.trade_unit_basis !== "string" || [before, after].some(stage => !["quantity", "market_value", "weight_percent"].every(key => decimal(stage[key])))) throw new Error("持仓数值不可用。");
    const allBuys = inputs.filter(input => input.instrument_id === row.instrument_id), localBuys = accountSnapshot ? allBuys.filter(input => input.snapshot_id === accountSnapshot) : allBuys;
    if (row.selected !== (localBuys.length > 0) || row.valuation_basis !== (allBuys.length > 0 ? "ASSUMED_PRICE" : "SNAPSHOT_VALUE") || allBuys.length > 0 && (typeof row.assumed_price !== "string" || !sameDecimal(row.assumed_price, allBuys[0].price))) throw new Error("持仓重估口径不匹配。");
    return row as BudgetResult["assets"][number] & { valuation_basis: "ASSUMED_PRICE" | "SNAPSHOT_VALUE"; snapshot_ids?: string[] };
  });
  if (new Set(result.map(row => row.instrument_id)).size !== result.length) throw new Error("重复的合并标的。");
  return result;
}
export function parseCombinedBudget(value: unknown, requestedAccounts: BudgetAccount[], inputs: CombinedBudgetInput[]): CombinedBudgetResult {
  if (combinedAccountError(requestedAccounts) || inputs.length > 3) throw new Error("请求账户范围不可用。");
  const row = object(object(value).data);
  const basis = inputs.length ? "SELECTED_SAME_CURRENCY_ACCOUNTS_SIMULTANEOUS_BUYS" : "SELECTED_SAME_CURRENCY_SAVED_HOLDINGS";
  if (row.basis !== basis || row.execution_effect !== false || row.environment !== "real" || row.currency !== requestedAccounts[0].currency || !Array.isArray(row.accounts) || row.accounts.length !== requestedAccounts.length || !Array.isArray(row.inputs) || row.inputs.length !== inputs.length || !["CALCULATED", "THEORETICAL_ONLY", "UNKNOWN", "UNAVAILABLE"].includes(String(row.status)) || !["WITHIN_EACH_ACCOUNT_BOOK_CASH", "ACCOUNT_DEFICIT", "UNKNOWN"].includes(String(row.funding_status)) || !strings(row.warning_codes) || !["revalued_nav", "total_allocated", "original_cash", "residual_cash"].every(key => nullableDecimal(row[key]))) throw new Error("跨账户预算与请求范围不匹配。");
  if (row.inputs.some((value, index) => { const item = object(value), expected = inputs[index]; return item.snapshot_id !== expected.snapshot_id || item.instrument_id !== expected.instrument_id || typeof item.price !== "string" || typeof item.quantity !== "string" || !sameDecimal(item.price, expected.price) || !sameDecimal(item.quantity, expected.quantity); })) throw new Error("跨账户输入顺序或数值不匹配。");
  const parsedAccounts = row.accounts.map((value, index) => {
    const accountResult = object(value) as unknown as CombinedAccountResult, expected = requestedAccounts[index], localInputs = inputs.filter(input => input.snapshot_id === expected.snapshot_id).map(({ instrument_id, price, quantity }) => ({ instrument_id, price, quantity }));
    if (!matchesBudgetResult(accountResult, expected, localInputs) || !["CALCULATED", "THEORETICAL_ONLY", "UNKNOWN", "UNAVAILABLE"].includes(accountResult.status) || !["WITHIN_BOOK_CASH", "EXCEEDS_BOOK_CASH", "UNKNOWN"].includes(accountResult.funding_status) || !strings(accountResult.warning_codes) || ![accountResult.revalued_nav, accountResult.total_allocated, accountResult.residual_cash, accountResult.account.cash, accountResult.account.net_assets].every(nullableDecimal) || historicalTime(accountResult.account.account_as_of) !== historicalTime(expected.account_as_of) || historicalTime(accountResult.account.fetched_at) !== historicalTime(expected.fetched_at)) throw new Error("逐账户预算不匹配。");
    const accountAssets = assets(accountResult.assets, inputs, expected.snapshot_id);
    if (accountResult.status === "UNAVAILABLE" ? accountResult.revalued_nav !== null || accountAssets.length !== 0 : accountResult.revalued_nav === null || inputs.some(input => !accountAssets.some(asset => asset.instrument_id === input.instrument_id))) throw new Error("逐账户持仓覆盖不完整。");
    return { ...accountResult, assets: accountAssets } as CombinedAccountResult;
  });
  const expectedStatus = parsedAccounts.some(account => account.status === "UNAVAILABLE") ? "UNAVAILABLE" : parsedAccounts.some(account => account.status === "UNKNOWN") ? "UNKNOWN" : parsedAccounts.some(account => account.status === "THEORETICAL_ONLY") ? "THEORETICAL_ONLY" : "CALCULATED";
  if (row.status !== expectedStatus || (expectedStatus === "UNAVAILABLE" ? row.revalued_nav !== null || !Array.isArray(row.assets) || row.assets.length !== 0 : row.revalued_nav === null)) throw new Error("合并估值覆盖不完整，不能把部分账户当作完整组合。");
  const combinedAssets = assets(row.assets, inputs).map(asset => {
    const expectedIds = parsedAccounts.filter(account => account.assets.some(item => item.instrument_id === asset.instrument_id)).map(account => account.account.snapshot_id);
    if (!strings(asset.snapshot_ids) || asset.snapshot_ids.length !== expectedIds.length || new Set(asset.snapshot_ids).size !== asset.snapshot_ids.length || !expectedIds.every(id => asset.snapshot_ids?.includes(id))) throw new Error("合并持仓账户归属不匹配。");
    return asset as CombinedBudgetAsset;
  });
  if (row.status !== "UNAVAILABLE") {
    const expectedAssets = [...new Set(parsedAccounts.flatMap(account => account.assets.map(asset => asset.instrument_id)))].sort();
    if (JSON.stringify(combinedAssets.map(asset => asset.instrument_id).sort()) !== JSON.stringify(expectedAssets)) throw new Error("合并持仓范围不完整。");
  }
  const asOf = historicalTime(row.as_of); if (asOf === null) throw new Error("对照时间不可用。");
  for (const [prefix, key] of [["account_as_of", "account_as_of"], ["fetched_at", "fetched_at"]] as const) {
    const dates = requestedAccounts.map(account => historicalTime(account[key])); if (dates.some(date => date === null)) throw new Error("账户时间不可用。");
    const sorted = (dates as bigint[]).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    if (historicalTime(row[`${prefix}_min`]) !== sorted[0] || historicalTime(row[`${prefix}_max`]) !== sorted[sorted.length - 1]) throw new Error("账户快照时间范围不匹配。");
  }
  const hasDeficit = parsedAccounts.some(account => account.funding_status === "EXCEEDS_BOOK_CASH"), allWithin = parsedAccounts.every(account => account.funding_status === "WITHIN_BOOK_CASH");
  if (row.funding_status !== (hasDeficit ? "ACCOUNT_DEFICIT" : allWithin ? "WITHIN_EACH_ACCOUNT_BOOK_CASH" : "UNKNOWN")) throw new Error("逐账户资金缺口被合计掩盖。");
  return { ...row, accounts: parsedAccounts, assets: combinedAssets } as CombinedBudgetResult;
}
export function combinedFunding(status: CombinedBudgetResult["funding_status"]) { return ({ WITHIN_EACH_ACCOUNT_BOOK_CASH: "各账户均未超账面现金（不代表可执行）", ACCOUNT_DEFICIT: "至少一个账户存在资金缺口", UNKNOWN: "部分账户资金情况未知" })[status]; }

export type ReferenceHoldings = {
  basis: "SELECTED_HOLDINGS_PRIOR_PUBLICATION_DAY_V1";
  accounts: { account: BudgetAccount; native_assets: { instrument_id: string; market_value: string }[];
    reference_nav: string | null; status: string; holdings_status: "AVAILABLE" | "UNAVAILABLE";
    warning_codes: string[]; rate: ReferenceRate | null }[];
  assets: { instrument_id: string; reference_market_value: string; nav_weight_percent: string;
    security_concentration_percent: string | null; snapshot_ids: string[] }[];
  reference_nav: string | null; reference_gross_security_value: string | null;
  target_currency: string; as_of: string; status: "AVAILABLE" | "PARTIAL" | "UNAVAILABLE";
};
export function parseReferenceHoldings(value: unknown, accounts: BudgetAccount[], target: string): ReferenceHoldings {
  const data = object(object(value).data);
  const invalid = () => new Error("参考币种结果与所选快照不匹配。");
  if (data.basis !== "SELECTED_HOLDINGS_PRIOR_PUBLICATION_DAY_V1" || data.execution_effect !== false
    || data.target_currency !== target || historicalTime(data.as_of) === null
    || !Array.isArray(data.accounts) || data.accounts.length !== accounts.length || !Array.isArray(data.assets)) throw invalid();
  const contributions = new Map<string, string[]>();
  const coverage = data.accounts.map((value, index) => {
    const row = object(value), expected = accounts[index], account = object(row.account) as unknown as BudgetAccount;
    if (!sameBudgetAccount(account, expected) || historicalTime(account.account_as_of) !== historicalTime(expected.account_as_of)
      || historicalTime(account.fetched_at) !== historicalTime(expected.fetched_at)
      || !nullableDecimal(account.net_assets) || !nullableDecimal(row.reference_nav) || !strings(row.warning_codes)
      || !Array.isArray(row.native_assets) || !["AVAILABLE", "UNAVAILABLE"].includes(String(row.holdings_status))
      || (row.holdings_status === "UNAVAILABLE" && row.native_assets.length)) throw invalid();
    for (const value of row.native_assets) {
      const asset = object(value);
      if (!instrument(asset.instrument_id) || !decimal(asset.market_value)) throw invalid();
      const scopes = contributions.get(asset.instrument_id) ?? [];
      if (scopes.includes(account.snapshot_id)) throw invalid();
      contributions.set(asset.instrument_id, [...scopes, account.snapshot_id]);
    }
    if (row.status === "REFERENCE_RATE") {
      if (!decimal(row.reference_nav) || account.currency === target || !isReferenceRate(row.rate)
        || !referenceRateVisible(row.rate, account.account_as_of) || !row.rate.units_per_eur[account.currency]
        || !row.rate.units_per_eur[target]) throw invalid();
    } else if (row.status === "SAME_CURRENCY") {
      if (row.rate !== null || account.currency !== target || !decimal(row.reference_nav)) throw invalid();
    } else if (row.rate !== null || row.reference_nav !== null || typeof row.status !== "string"
      || !(row.status === "NATIVE_VALUATION_UNAVAILABLE" || Object.hasOwn(referenceGapLabels, row.status))) throw invalid();
    return { nav: row.reference_nav !== null, holdings: row.holdings_status === "AVAILABLE" };
  });
  const navAvailable = coverage.every(row => row.nav);
  const complete = navAvailable && coverage.every(row => row.holdings);
  if (data.status !== (complete ? "AVAILABLE" : navAvailable ? "PARTIAL" : "UNAVAILABLE")
    || (navAvailable ? !decimal(data.reference_nav) : data.reference_nav !== null)
    || (complete ? !decimal(data.reference_gross_security_value)
      : data.reference_gross_security_value !== null || data.assets.length)) throw invalid();
  for (const value of data.assets) {
    const asset = object(value);
    const scopes = contributions.get(String(asset.instrument_id));
    if (!scopes || !strings(asset.snapshot_ids) || JSON.stringify(scopes) !== JSON.stringify(asset.snapshot_ids)
      || !decimal(asset.reference_market_value) || !decimal(asset.nav_weight_percent) || !nullableDecimal(asset.security_concentration_percent)) throw invalid();
    contributions.delete(String(asset.instrument_id));
  }
  if (complete && contributions.size) throw invalid();
  return data as ReferenceHoldings;
}


const referenceAmounts = ["revalued_nav", "total_allocated", "residual_cash"] as const;
export type ReferenceBudget = {
  basis: "SELECTED_BUDGET_PRIOR_PUBLICATION_DAY_V1";
  target_currency: string; as_of: string; execution_effect: false;
  reference_revalued_nav: string | null; reference_total_allocated: string | null;
  accounts: { native: CombinedAccountResult; fx_status: string; rate: ReferenceRate | null;
    reference: Record<typeof referenceAmounts[number], string | null> }[];
};

export function parseReferenceBudget(
  value: unknown, accounts: BudgetAccount[], inputs: CombinedBudgetInput[], target: string,
): ReferenceBudget {
  const result = object(object(value).data);
  const invalid = () => new Error("参考币种预算与所选快照或买入不匹配。");
  if (result.basis !== "SELECTED_BUDGET_PRIOR_PUBLICATION_DAY_V1" || result.execution_effect !== false
    || result.target_currency !== target || historicalTime(result.as_of) === null
    || !Array.isArray(result.accounts) || result.accounts.length !== accounts.length) throw invalid();
  const rows = result.accounts.map((value, index) => {
    const row = object(value), amounts = object(row.reference), expected = accounts[index];
    const native = object(row.native) as unknown as CombinedAccountResult;
    const assigned = inputs.filter(input => input.snapshot_id === expected.snapshot_id);
    if (!matchesBudgetResult(native, expected, assigned)
      || historicalTime(native.account.account_as_of) !== historicalTime(expected.account_as_of)
      || historicalTime(native.account.fetched_at) !== historicalTime(expected.fetched_at)
      || !strings(native.warning_codes) || !nullableDecimal(native.account.cash)
      || !["WITHIN_BOOK_CASH", "EXCEEDS_BOOK_CASH", "UNKNOWN"].includes(native.funding_status)
      || !referenceAmounts.every(key => nullableDecimal(native[key]) && nullableDecimal(amounts[key]))) throw invalid();
    const same = row.fx_status === "SAME_CURRENCY";
    const rated = row.fx_status === "REFERENCE_RATE";
    if (same ? row.rate !== null || expected.currency !== target
      : rated ? expected.currency === target || !isReferenceRate(row.rate)
        || !referenceRateVisible(row.rate, expected.account_as_of)
        || !row.rate.units_per_eur[expected.currency] || !row.rate.units_per_eur[target]
      : row.rate !== null || !Object.hasOwn(referenceGapLabels, String(row.fx_status))) throw invalid();
    if (referenceAmounts.some(key => {
      const zero = key === "total_allocated" && native[key] !== null && sameDecimal(native[key], "0");
      return (amounts[key] !== null) !== (zero || (same || rated) && native[key] !== null);
    })) throw invalid();
    const accountAssets = assets(native.assets, inputs.filter(input =>
      accounts.find(account => account.snapshot_id === input.snapshot_id)?.currency === expected.currency),
    expected.snapshot_id);
    return { ...row, native: { ...native, assets: accountAssets }, reference: amounts };
  });
  for (const key of ["revalued_nav", "total_allocated"] as const) {
    const total = result[`reference_${key}`];
    if (rows.every(row => row.reference[key] !== null) ? !decimal(total) : total !== null) throw invalid();
  }
  return { ...result, accounts: rows } as ReferenceBudget;
}
