export type ChartDisclosure = { code: string; message: string };
export type TechnicalChartWarning = { code: string; message?: string };
export const DATE_LABEL_TIME_LIMITATION = "SMC_FUTURES_DATE_LABEL_CONFIRMATION_TIME_UNKNOWN";

const SMC_GUIDANCE: Record<string, string> = {
  [DATE_LABEL_TIME_LIMITATION]: "期货 K 线、SMC 发生与确认时间仅为来源日期标签，可用时间未经核实。无法按历史截止时间筛选，结构仅反映当前快照。",
  SMC_CALENDAR_WEEK_BOUNDARIES_MAY_BE_PARTIAL: "首尾两周可能不完整。SMC 以已有 K 线确认，涉及未结束周的结构仍为暂定。",
  SMC_FVG_NONPOSITIVE_OPEN_UNAVAILABLE: "部分 K 线开盘价为零或负数，无法计算这些 K 线的百分比公允价值缺口。",
  SMC_ATR_200_UNAVAILABLE_ORDER_BLOCK_FILTER_AND_EQH_EQL: "历史不足 200 根，无法估计该周期波动率。订单块筛选和等高、等低水平的识别受限。",
};

const WARNING_GUIDANCE: Record<string, string> = {
  FUTURES_DAILY_CONSERVATIVE_COMPLETION_BOUND: "期货日线按交易结束日纽约时间 17:00 保守估计可用时间。此时间不能证明最后成交时刻或节假日实际收盘时刻。",
  FUTURES_DAILY_DATE_ONLY_COMPLETION_UNKNOWN: "期货日线保留纽约原始日期标签，到当地次日才展示。交易时段覆盖与实际完成时间未知。SMC 发生与确认时间也是日期标签，可用时间未经核实。",
  TECHNICAL_WEEKLY_BOUNDARIES_MAY_BE_PARTIAL: "周线汇总自已有日线，首尾两周可能不完整。",
  CALENDAR_PERIOD_AGGREGATED_FROM_DAILY_BARS: "自然周期按已有日线汇总，首尾两个周期可能不完整。",
  TECHNICAL_HISTORY_INCOMPLETE: "历史不足，部分指标暂不可用。",
  TECHNICAL_DATA_NOT_FRESH: "图表数据有延迟、已过期或时效未知。使用价位前请核对来源时间。",
  US_NON_SESSION_DAILY_BAR: "部分日线落在交易所交易时段之外，时间戳不能证明常规时段收盘时间。",
  LATEST_ADJUSTED_BAR_UNAVAILABLE: "最新复权日线不可用，当前仅展示更早的可用 K 线。",
  FUTURES_CONTRACT_NOT_SPOT: "图表采用期货合约价格，与现货价格可能不同。",
  CONTINUOUS_FUTURES_ROLL_RISK: "连续近月合约在换月时可能切换，图表价位可能跳空。",
  FALLBACK_SOURCE: "当前使用配置中的备用数据源。",
  OTC_BROKER_FEED: "价格来自经纪商场外报价。",
  DUKASCOPY_SWFX_NOT_LBMA: "金银价格来自经纪商场外报价，与拍卖基准价可能不同。",
  VOLUME_BEST_BID_ASK_NOT_EXCHANGE: "成交量按经纪商报价侧活动统计，口径与交易所实际成交量不同。",
  ROLLING_CFD_NOT_SPOT: "图表采用滚动差价合约价格，与现货及特定期货合约价格可能不同。",
};

export function smcDisclosures(limitations: readonly string[]): ChartDisclosure[] {
  return [...new Set(limitations.map((code) => code.trim()).filter(Boolean))].map((code) => ({
    code,
    message: SMC_GUIDANCE[code] ?? "另有 SMC 使用限制，使用价位前请核对来源代码。",
  }));
}

export function chartWarningDisclosures(warnings: readonly TechnicalChartWarning[]): ChartDisclosure[] {
  const seen = new Set<string>();
  return warnings.flatMap((warning) => {
    const code = warning.code.trim();
    if (!code || seen.has(code)) return [];
    seen.add(code);
    const sourceMessage = warning.message?.trim();
    return [{
      code,
      message: WARNING_GUIDANCE[code] ?? (
        sourceMessage && sourceMessage !== "Provider supplied this warning code."
          ? sourceMessage
          : "该图表存在来源限制，使用价位前请核对来源代码。"
      ),
    }];
  });
}
