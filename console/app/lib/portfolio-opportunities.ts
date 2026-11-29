import { budgetWarning, positiveDecimal, sameBudgetAccount, type BudgetAccount } from "./portfolio-budget.ts";
import { previewValue, sameDecimal } from "./note-position-preview.ts";
import { historicalTime } from "./historical-trade-plan.ts";

export const OPPORTUNITY_BASIS = "INDEPENDENT_ALTERNATIVES_COMMON_PRICE_VECTOR_NAV";
export type OpportunityInput = { instrument_id: string; price: string };
export type OpportunityNotes = { instrument_id: string; rationale: string; invalidation: string; horizon: string; opportunityCost: string };
type Holding = { quantity: string | null; market_value: string; weight_percent: string };
export type OpportunityResult = {
  account: BudgetAccount; inputs: { allocation: string; candidates: OpportunityInput[] };
  status: string; revalued_nav: string | null; basis: string; execution_effect: false;
  baseline_assets: (Holding & { instrument_id: string; basis: string; saved_market_value?: string })[];
  cash_alternative: { status: string; allocated: string; unspent_allocation: string; residual_cash: string | null };
  alternatives: {
    instrument_id: string; symbol: string; name: string; market: string; currency: string;
    assumed_price: string; status: string; funding_status: string; quantity_added: string | null;
    theoretical_quantity: string | null; allocated: string | null; unspent_allocation: string | null;
    residual_cash: string | null; before: Holding | null; after: Holding | null; warning_codes: string[];
  }[];
  warning_codes: string[];
};

export function validateOpportunityInputs(allocation: string, rows: OpportunityInput[]) {
  return {
    allocation: positiveDecimal(allocation) ? undefined : "拟分配资金须大于 0，最多 16 位整数、12 位小数；请用普通数字填写。",
    candidates: rows.length < 2 || rows.length > 3 ? "请选择 2–3 个不同候选标的。" : undefined,
    rows: rows.map(row => ({
      instrument_id: !row.instrument_id ? "请选择已存持仓或本地目录中的确切标的。" : rows.filter(other => other.instrument_id === row.instrument_id).length > 1 ? "候选标的必须不同；请为同一笔资金选择不同去向。" : undefined,
      price: positiveDecimal(row.price) ? undefined : "假设价须大于 0，最多 16 位整数、12 位小数。",
    })),
  };
}
export function matchesOpportunityResult(result: OpportunityResult, account: BudgetAccount, allocation: string, candidates: OpportunityInput[]) {
  if (result.execution_effect !== false || result.basis !== OPPORTUNITY_BASIS || !result.account || !result.inputs || !Array.isArray(result.inputs.candidates) || !Array.isArray(result.alternatives)) return false;
  if (!sameOpportunitySnapshot(result.account, account)) return false;
  if (!sameDecimal(result.inputs.allocation, allocation) || result.inputs.candidates.length !== candidates.length || result.alternatives.length !== candidates.length) return false;
  return candidates.every((item, i) => result.inputs.candidates[i].instrument_id === item.instrument_id && sameDecimal(result.inputs.candidates[i].price, item.price) && result.alternatives[i].instrument_id === item.instrument_id && sameDecimal(result.alternatives[i].assumed_price, item.price));
}
export function sameOpportunitySnapshot(left: BudgetAccount, right: BudgetAccount): boolean {
  return sameBudgetAccount(left, right)
    && (["account_as_of", "fetched_at"] as const).every(key => {
      const at = historicalTime(left[key]);
      return at !== null && at === historicalTime(right[key]);
    })
    && (["cash", "net_assets"] as const).every(key =>
      left[key] === null ? right[key] === null : sameDecimal(left[key], right[key]));
}
const WARNINGS: Record<string, string> = {
  INDEPENDENT_ALTERNATIVES_NOT_SIMULTANEOUS_BUYS: "每个候选是同一笔资金的独立去向，不能把各列买入合并执行。",
  COMMON_CANDIDATE_PRICE_VECTOR: "净资产可核实时，各方案共用按候选假设价重估的基准。",
  ALTERNATIVE_EXCEEDS_BOOK_CASH: "此去向的拟投入超过原账面现金；没有假设融资。",
  ALLOCATION_BELOW_ONE_WHOLE_SHARE: "这笔预算不足买入一整股，普通整股情景为 0 股，预算全部保留为现金。",
  SINGLE_ACCOUNT_SPOT_SCOPE: "仅比较所选账户内的股票 / ETF 资金去向；不代表跨账户或全组合优先级。",
};
export function opportunityWarning(code: string) { return WARNINGS[code] ?? budgetWarning(code); }
export function opportunityFunding(status: string) {
  return ({ WITHIN_BOOK_CASH: "未超账面现金（不代表可执行）", EXCEEDS_BOOK_CASH: "超出账面现金", UNKNOWN: "资金满足情况未知" } as Record<string, string>)[status] ?? "资金满足情况未知";
}
export function opportunitySummary(result: OpportunityResult, notes: OpportunityNotes[], preference: string, cashReason = "") {
  const chosen = result.alternatives.find(item => item.instrument_id === preference);
  const currency = result.account.currency;
  return [
    "资金去向比较（当前页面个人草稿，未保存判断或交易计划）",
    `当前倾向：${preference === "cash" ? "留现金" : chosen ? chosen.instrument_id : "待决定"}`,
    `账户：${result.account.provider} / ${result.account.environment} / ${result.account.account_ref} / ${currency}`,
    `快照：${result.account.snapshot_id}；账户截至：${result.account.account_as_of}；读取时间：${result.account.fetched_at}`,
    `固定预算：${result.inputs.allocation} ${currency}；原净资产：${previewValue(result.account.net_assets)}；原账面现金：${previewValue(result.account.cash)}`,
    `共同重估净资产：${previewValue(result.revalued_nav)} ${currency}；状态：${result.status}`,
    `用户假设价向量：${result.alternatives.map(c => `${c.instrument_id} = ${c.assumed_price} ${c.currency}`).join("；")}`,
    ...result.baseline_assets.filter(item => item.basis === "USER_ASSUMED_PRICE" && item.saved_market_value != null)
      .map(item => `候选原快照市值 → 共同基准市值：${item.instrument_id} · ${item.saved_market_value} → ${item.market_value} ${currency}`),
    `留现金：投入 0；未用预算 ${result.cash_alternative.unspent_allocation}；剩余账面现金 ${previewValue(result.cash_alternative.residual_cash)} ${currency}`,
    ...(preference === "cash" && cashReason.trim() ? [`留现金的理由：${cashReason.trim()}`] : []),
    ...result.alternatives.flatMap(item => {
      const note = notes.find(n => n.instrument_id === item.instrument_id);
      return [
        `候选 ${item.instrument_id}：${item.status}；${opportunityFunding(item.funding_status)}`,
        `拟增加股数：${previewValue(item.quantity_added)}${item.theoretical_quantity === null ? "" : `；A 股理论数量估计 ${item.theoretical_quantity}（交易单位未知）`}`,
        `投入：${previewValue(item.allocated)}；未用预算：${previewValue(item.unspent_allocation)}；剩余账面现金：${previewValue(item.residual_cash)} ${currency}`,
        `该持仓股数：${previewValue(item.before?.quantity)} → ${previewValue(item.after?.quantity)}`,
        `该持仓市值：${previewValue(item.before?.market_value)} → ${previewValue(item.after?.market_value)} ${item.currency}`,
        `该持仓权重：${previewValue(item.before?.weight_percent, "%")} → ${previewValue(item.after?.weight_percent, "%")}`,
        `我的理由：${note?.rationale.trim() || "未填写"}`,
        `反证 / 放弃条件：${note?.invalidation.trim() || "未填写"}`,
        `预计观察 / 持有期限：${note?.horizon.trim() || "未填写"}`,
        `相对其他去向的机会成本：${note?.opportunityCost.trim() || "未填写"}`,
        ...item.warning_codes.map(opportunityWarning),
      ];
    }),
    ...result.warning_codes.map(opportunityWarning),
    "各去向独立比较，未排序、未评估未来收益及完整风险；复制不保存、不调整持仓、不下单。",
  ].join("\n");
}
