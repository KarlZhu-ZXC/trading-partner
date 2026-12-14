import { displayCode } from "./display-code.ts";
import { historicalTime } from "./historical-trade-plan.ts";

export type PositionAccount = {
  snapshot_id: string; account_ref: string; provider: string; environment?: string; currency: string;
  account_as_of: string; fetched_at: string; quantity: string | null;
  market_value: string | null; market_price: string | null; market_price_at: string | null;
  net_assets: string | null; cash: string | null; sellable_quantity: string | null;
  positions_coverage: string; position_side?: string | null; warning_codes?: string[];
};
type Values = { quantity: string | null; weight_percent: string | null; market_value: string | null;
  cash: string | null; stress_loss: string | null; stress_percent: string | null };
export type PositionPreview = {
  note_revision_id: string; instrument_id: string; snapshot_id: string;
  inputs: { price: string; target_percent: string; stress_price: string | null };
  account: PositionAccount; status: string; before: Values; after: Values;
  revalued_nav: string | null; theoretical_target_quantity: string | null;
  theoretical_delta_quantity: string | null; theoretical_delta_value: string | null;
  delta_quantity: string | null; delta_value: string | null; stress_loss_delta: string | null;
  trade_unit: string | null; trade_unit_basis: string | null; warning_codes: string[];
  execution_effect: false;
};

/** Keep Decimal strings exact; null is unknown and never numeric zero. */
export function previewValue(value: string | null | undefined, suffix = "") {
  return value === null || value === undefined || value === "" ? "未知" : `${value}${suffix}`;
}

/** Compare Decimal spellings without converting financial values to binary floats. */
export function normalizedDecimal(value: string): string | null {
  const match = /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fractionLength = match[2].split(".")[1]?.length ?? 0;
  const digits = match[2].replace(".", "").replace(/^0+/, "");
  if (!digits) return "0";
  const coefficient = digits.replace(/0+$/, "");
  const exponent = BigInt(match[3] ?? "0") - BigInt(fractionLength) + BigInt(digits.length - coefficient.length);
  return `${match[1] === "-" ? "-" : ""}${coefficient}e${exponent}`;
}

export function sameDecimal(left: unknown, right: unknown): boolean {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const normalized = normalizedDecimal(left);
  return normalized !== null && normalized === normalizedDecimal(right);
}

export function samePositionAccount(left: PositionAccount, right: PositionAccount): boolean {
  return (["snapshot_id", "provider", "environment", "account_ref", "currency", "positions_coverage", "position_side"] as const)
    .every(key => left[key] === right[key])
    && (["account_as_of", "fetched_at", "market_price_at"] as const).every(key => {
      if (left[key] === right[key]) return true;
      const at = historicalTime(left[key]);
      return at !== null && at === historicalTime(right[key]);
    })
    && (["net_assets", "cash", "quantity", "sellable_quantity", "market_value", "market_price"] as const)
      .every(key => left[key] === right[key] || sameDecimal(left[key], right[key]));
}

export function matchesPreviewInputs(actual: PositionPreview["inputs"], expected: PositionPreview["inputs"]) {
  return (["price", "target_percent", "stress_price"] as const).every(key =>
    (actual[key] === null && expected[key] === null) || sameDecimal(actual[key], expected[key])
  );
}

/** Compare normalized coefficients and decimal orders, never expanding an exponent. */
function compareNormalizedDecimals(left: string, right: string) {
  if (left === right) return 0;
  if (left === "0") return right.startsWith("-") ? 1 : -1;
  if (right === "0") return left.startsWith("-") ? -1 : 1;
  const negative = left.startsWith("-");
  if (negative !== right.startsWith("-")) return negative ? -1 : 1;
  const [leftDigits, leftExponent] = left.replace(/^-/, "").split("e");
  const [rightDigits, rightExponent] = right.replace(/^-/, "").split("e");
  const leftOrder = BigInt(leftDigits.length) + BigInt(leftExponent);
  const rightOrder = BigInt(rightDigits.length) + BigInt(rightExponent);
  // Padding is bounded by the supplied coefficient lengths, not the exponent.
  const width = Math.max(leftDigits.length, rightDigits.length);
  const leftPadded = leftDigits.padEnd(width, "0"), rightPadded = rightDigits.padEnd(width, "0");
  const order = leftOrder === rightOrder
    ? leftPadded === rightPadded ? 0 : leftPadded > rightPadded ? 1 : -1
    : leftOrder > rightOrder ? 1 : -1;
  return negative ? -order : order;
}

export function compareDecimals(left: string, right: string): number | null {
  const first = normalizedDecimal(left);
  const second = normalizedDecimal(right);
  return first === null || second === null ? null : compareNormalizedDecimals(first, second);
}

export type PositionInputErrors = Partial<Record<keyof PositionPreview["inputs"], string>>;

/** Early form feedback only; the server remains authoritative for every calculation. */
export function validatePositionInputs(inputs: PositionPreview["inputs"]): PositionInputErrors {
  const errors: PositionInputErrors = {};
  const price = normalizedDecimal(inputs.price);
  if (!inputs.price.trim()) errors.price = "请填写假设成交价。";
  else if (price === null) errors.price = "请填写有效数字，例如 100.50。";
  else if (compareNormalizedDecimals(price, "0") <= 0) errors.price = "假设成交价须大于 0。";

  const target = normalizedDecimal(inputs.target_percent);
  if (!inputs.target_percent.trim()) errors.target_percent = "请填写调整后的目标仓位比例。";
  else if (target === null) errors.target_percent = "请填写数字比例，例如 5，无需输入 %。";
  else if (compareNormalizedDecimals(target, "0") < 0 || compareNormalizedDecimals(target, "1e2") > 0) errors.target_percent = "目标仓位须在 0–100% 之间。";

  if (inputs.stress_price !== null && inputs.stress_price.trim()) {
    const stress = normalizedDecimal(inputs.stress_price);
    if (stress === null) errors.stress_price = "请填写有效数字，或留空跳过压力测算。";
    else if (compareNormalizedDecimals(stress, "0") < 0) errors.stress_price = "压力价须大于或等于 0。";
    else if (price !== null && !errors.price && compareNormalizedDecimals(stress, price) > 0) errors.stress_price = "压力价不能高于假设成交价。";
  }
  return errors;
}

export function positionRows(result: PositionPreview) {
  const currency = ` ${result.account.currency}`;
  const stressEmpty = result.inputs.stress_price === null;
  return [
    ["持仓股数", previewValue(result.before.quantity), previewValue(result.after.quantity)],
    ["占重估净资产", previewValue(result.before.weight_percent, "%"), previewValue(result.after.weight_percent, "%")],
    ["现货市值", previewValue(result.before.market_value, currency), previewValue(result.after.market_value, currency)],
    ["增减股数（正为增加）", "0", previewValue(result.delta_quantity)],
    ["资金占用 / 释放（正为占用）", result.account.cash == null ? "未知" : `0${currency}`, result.account.cash == null ? "未知" : previewValue(result.delta_value, currency)],
    ["账面现金", previewValue(result.before.cash, currency), previewValue(result.after.cash, currency)],
    ["现货压力损失", stressEmpty ? "未计算" : previewValue(result.before.stress_loss, currency), stressEmpty ? "未计算" : previewValue(result.after.stress_loss, currency)],
    ["压力损失 / 重估净资产", stressEmpty ? "未计算" : previewValue(result.before.stress_percent, "%"), stressEmpty ? "未计算" : previewValue(result.after.stress_percent, "%")],
  ];
}

export function positionSummary(result: PositionPreview) {
  return [
    "A1 仓位调整预览（个人可编辑记录）",
    `笔记版本：${result.note_revision_id}；标的：${result.instrument_id}`,
    `账户：${result.account.account_ref} / ${displayCode(result.account.provider)} / ${result.account.currency}；环境：${displayCode(result.account.environment, "未知")}`,
    `快照：${result.snapshot_id}；账户截至：${result.account.account_as_of}；读取时间：${result.account.fetched_at}`,
    `持仓覆盖：${displayCode(result.account.positions_coverage)}；快照净资产：${previewValue(result.account.net_assets)}；快照市值：${previewValue(result.account.market_value)}`,
    `用户假设成交价：${result.inputs.price}；目标净资产比例：${result.inputs.target_percent}%；压力价：${result.inputs.stress_price ?? "未填写"}`,
    `重估净资产：${previewValue(result.revalued_nav)}；交易单位：${previewValue(result.trade_unit)}；单位依据：${result.trade_unit_basis ?? "未知"}`,
    `理论目标股数：${previewValue(result.theoretical_target_quantity)}；理论调整股数：${previewValue(result.theoretical_delta_quantity)}；理论调整金额：${previewValue(result.theoretical_delta_value)}`,
    ...positionRows(result).map(([label, before, after]) => `${label}：维持现状 ${before} → 本次调整 ${after}`),
    `压力损失增量：${result.inputs.stress_price === null ? "未计算" : previewValue(result.stress_loss_delta)}`,
    `计算状态：${displayCode(result.status)}；缺口与限制：${result.warning_codes.map(positionWarning).join("；") || "无额外数据警告"}`,
    POSITION_LIMITS,
  ].join("\n");
}

export const POSITION_LIMITS = "仅测算所选账户的该现货部分，其他账户和相关期权不计入情景损失。基于保存快照的假设测算，未计费用、税费与滑点；账面现金不是可执行购买力，压力价不是止损或损失上限。未核实挂单和结算影响，不代表风控通过，不创建计划或订单。";

export function positionWarning(code: string) {
  return WARNING_LABELS[code] ?? `数据限制：${code}`;
}
const WARNING_LABELS: Record<string, string> = {
  MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED: "券商未返回可核实的报表币种，本次未采用汇总资金字段。",
  MOOMOO_CASH_MATCHES_NATIVE_FIELD: "快照现金已用同币种的原币字段核对。",
  MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE: "快照中的报表现金与该币种原始余额不同。此版本仅保存报表现金。",
  HISTORICAL_SNAPSHOT_HYPOTHESIS: "基于保存的历史快照进行假设测算，不代表当前持仓。",
  FEES_TAX_SLIPPAGE_NOT_INCLUDED: "未计费用、税费与滑点；未知费用不等于已核实为零。",
  BOOK_CASH_NOT_EXECUTABLE_BUYING_POWER: "账面现金不等于券商可执行购买力或结算资金。",
  SINGLE_ACCOUNT_SPOT_SCOPE: "仅覆盖所选账户的该现货持仓，不合并其他账户。",
  RISK_POLICY_NOT_EVALUATED: "没有评估完整风控政策，不表示风控通过。",
  ACCOUNT_SNAPSHOT_OLDER_THAN_24H: "账户快照已超过 24 小时，仅作历史假设。",
  OPEN_ORDERS_NOT_ASSUMED_FILLED: "存在挂单；未假定成交，也未重复扣减已预留现金。",
  OPEN_ORDER_COVERAGE_UNKNOWN: "挂单覆盖不明，无法确认资金可执行性。",
  OPTIONS_EXCLUDED_FROM_SPOT_SCENARIO: "账户含期权，未计入本次现货压力损失。",
  INSTRUMENT_OUT_OF_SCOPE: "该标的不在首版 A 股 / 美股股票或 ETF 范围内。",
  CURRENCY_MISMATCH_NO_FX: "账户和标的币种不一致；未进行换汇或合并计算。",
  SHORT_POSITION_OUT_OF_SCOPE: "空头不纳入本次测算。",
  POSITION_COVERAGE_UNKNOWN: "持仓覆盖不完整，不能把未发现的持仓视为零。",
  NET_ASSETS_UNAVAILABLE: "缺少账户净资产，依赖它的股数和权重无法计算。",
  POSITION_MARKET_VALUE_UNAVAILABLE: "缺少原持仓市值，无法按假设价格重估账户。",
  ACCOUNT_SNAPSHOT_IN_FUTURE: "账户快照时间异常，不能用于此次测算。",
  REVALUED_NAV_OR_MARKET_VALUE_INVALID: "重估净资产或原持仓市值无效，无法计算目标。",
  ACTION_TRADE_UNIT_UNKNOWN: "适用交易单位未知；仅显示理论金额与数量，不提供取整股数。",
  CASH_AND_FUNDING_UNKNOWN: "缺少现金数据，账面现金与资金满足情况未知。",
  EXCEEDS_BOOK_CASH_NO_FINANCING: "目标超出账面现金；没有缩小目标或假设融资。",
  SELLABLE_QUANTITY_UNKNOWN: "可卖数量未知，减仓测算不代表可以执行。",
  EXCEEDS_SELLABLE_QUANTITY: "拟减数量超过已知可卖量，账面方案不代表可以执行。",
  RESIDUAL_SHARES_NOT_LIQUIDATED: "按交易单位调整后仍有余股，未完全清仓。",
};
