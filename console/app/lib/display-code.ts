/** Presentation only. Keep original codes in requests, filter values and receipts. */
const labels: Readonly<Record<string, string>> = {
  EARNINGS: "财报", FILING: "公告", CORPORATE_ACTION: "公司行动", INDUSTRY: "行业",
  EXPLICIT: "指定标的", WATCHLIST: "自选列表", ESTIMATED: "预计", RANGE: "日期范围",
  UPCOMING_7D: "未来 7 天", PROVIDER: "数据源", DECISION_REVIEW: "决策复核",
  CONCLUSION: "结论", DIRECT: "直接", PERSISTENT: "持续",
  NEW: "新增", RECURRED: "再次出现", DEVIATION: "偏离", MATCH: "一致", CREATE: "创建",
  APPROVED: "已批准", SKIP: "跳过", OBSERVE: "观察", MONITORING: "监控中",
  STOPPED: "已停止", CREATED: "已创建", EDITED: "已编辑", PROPOSED: "已提出",
  FOLLOW_UP: "待跟进", AGREES: "一致", DISAGREES: "有分歧", PROVISIONAL: "暂定",
  UNCOVERED: "未覆盖", GAPS: "存在缺口", SUMMARY: "摘要", PENDING_REVIEW: "待复核",
  INITIATE_INTENT: "拟建仓", ADD_INTENT: "拟加仓", REDUCE_INTENT: "拟减仓", EXIT_INTENT: "拟退出",
  BOUNDED: "范围受限", COMPATIBLE: "兼容", INCOMPATIBLE: "不兼容", CONFIRM: "待确认",
  INSTALLED: "已安装", NOT_INSTALLED: "未安装", LOADING: "加载中", NOT_STARTED: "未开始",
  EDITING: "编辑中", HELD: "已持有", SAVED: "已保存", TRACKING: "跟踪中", SELECTED: "已选",
  READ_ONLY: "只读", SYSTEM_DEFAULT: "系统默认", EXECUTION_EFFECT: "涉及实际执行",
  BID: "买一价", ASK: "卖一价",
  OPERATIONAL_JOB_PERMISSION_DENIED: "运行目录权限不足",
  OPERATIONAL_JOB_INPUT_MISSING: "运行所需文件缺失",
  OPERATIONAL_JOB_CONNECTION_FAILED: "无法连接上游服务",
  OPERATIONAL_JOB_TIMEOUT: "任务执行超时",
  OPERATIONAL_JOB_EXECUTION_FAILED: "任务未完成，原因待核对",
  ACTIVITY_NOTE_TIME_TIE: "多篇笔记同时可见，无法判断哪一篇更晚",
  PREDICTION_MARKET_UNAVAILABLE: "合约已结束或暂无可核实报价",
  UNKNOWN: "未知", UNAVAILABLE: "不可用", AVAILABLE: "可用", NOT_AVAILABLE: "暂无数据",
  NOT_FOUND: "未找到", MISSING: "缺失", PARTIAL: "部分可用", INCOMPLETE: "不完整",
  UNVERIFIED: "未核实", VERIFIED: "已核实", NOT_APPLICABLE: "不适用", NOT_EVALUATED: "未评估",
  PENDING: "待处理", DRAFT: "草稿", ACTIVE: "生效中", INACTIVE: "未生效", PAUSED: "已暂停",
  DISABLED: "未启用", ENABLED: "已启用", UNCONFIGURED: "未配置", NOT_CONFIGURED: "未配置",
  OPEN: "待处理", CLOSED: "已关闭", ARCHIVED: "已归档", COMPLETE: "完整", FULL: "完整",
  COMPLETED: "已完成", FINISHED: "已结束", INTERRUPTED: "已中断", CANCELLED: "已取消",
  CANCEL_REQUESTED: "已申请取消", DEFERRED: "已暂缓", PREVIEW: "预览", READY: "已就绪",
  RUNNING: "运行中", QUEUED: "已排队", WAITING: "等待中", WAITING_TOOL: "等待工具返回",
  OK: "正常", HEALTHY: "正常", WARNING: "警告", WARN: "注意", DEGRADED: "受限",
  FAILED: "失败", ERROR: "错误", SUCCESS: "成功", SUCCEEDED: "成功", SKIPPED: "已跳过",
  WARNING_ONLY: "仅提示", BLOCKED: "已阻止", UNSUPPORTED: "暂不支持", LIMITED: "有限",
  LOADED: "已加载", DURABLE: "已保存", RECOVERED: "已恢复", DEAD_LETTER: "投递失败",
  SENT: "已发送", DELIVERED: "已送达", ATTENTION: "需留意", ACTION_REQUIRED: "需处理",
  REAUTH_REQUIRED: "需重新授权", FRESH: "最新", STALE: "数据过旧", EXPIRED: "已过期",
  EXPIRING: "即将过期", INFO: "提示", HIGH: "高", MEDIUM: "中", LOW: "低", CRITICAL: "严重",
  QUIET: "无触发", TRIGGERED: "已触发", PASS: "通过", FAIL: "未通过", BREACH: "超限",
  NOT_TRIGGERED: "未触发", EVALUATED: "已评估", MONITORABLE: "可监控", UNRESOLVED: "未解决",
  RESOLVED: "已解决", ACCEPTED: "已采纳", ADOPTED: "已采用", DISPUTED: "有异议",
  DISMISSED: "已忽略", REJECTED: "已拒绝", RETIRED: "已停用", REVISED: "已修订",
  WITHDRAWN: "已撤回", RETRACTED: "已撤回", CONFIRMED: "已确认", RECORDED: "已记录",
  UNRECORDED: "未记录", UNREVIEWED: "未复核", REVIEWED: "已复核", REVIEW: "待复核",
  NOT_DUE: "尚未到期", UNSCHEDULED: "未安排复核", NO_BASELINE: "缺少原判断",
  ATTRIBUTION_NOT_AVAILABLE: "缺少可核实的归因数据",
  PARTIALLY_TRIGGERED: "部分触发", REARMED: "重新观察", ARMED: "观察中",
  ACKNOWLEDGE: "确认已读", ACKNOWLEDGED: "已读", DUE: "已到期", OVERDUE: "已逾期",
  UPCOMING: "即将到来", OCCURRED: "已发生", POSTPONED: "已延期", SCHEDULED: "已安排",
  LINKED: "已关联", UNLINKED: "未关联", UNPLANNED: "计划外", NO_ACTION: "不行动",
  FOLLOWED: "按计划执行", DEVIATED: "偏离计划", NO_PLAN: "无计划", NO_FOLLOWUP: "无需跟进",
  LINKED_DECISION_PLAN: "已关联决策与计划", LINKED_DECISION: "已关联决策", LINKED_PLAN: "已关联计划",
  BUY: "买入", SELL: "卖出", HOLD: "持有", WAIT: "等待", WATCH: "观察", ADD: "加仓",
  REDUCE: "减仓", EXIT: "退出", REENTER: "再入场", LONG: "多头", SHORT: "空头",
  UPSIDE: "上涨", PULLBACK: "回调", SIDEWAYS: "横盘", INVALIDATION: "失效",
  UNCLASSIFIED: "未分类", STOCK: "股票", EQUITY: "股票", CASH: "现金", CASH_MANAGEMENT: "现金管理",
  HEDGE: "对冲", TACTICAL: "战术调整", CORE: "核心仓位", OTHER: "其他", BOTH: "双向",
  PRICE: "价格", VOLUME: "成交量", PRICE_ABOVE: "价格高于", PRICE_BELOW: "价格低于",
  GTE: "大于等于", LTE: "小于等于", GT: "大于", LT: "小于", EQ: "等于", NE: "不等于",
  ABOVE: "高于", BELOW: "低于", REAL: "实盘", SIMULATED: "模拟盘", POSITION: "持仓",
  EXTERNAL_TRANSFER: "外部转账", INTERNAL_TRANSFER: "内部调拨", BROKER_REPORTED: "券商报告",
  TRADE: "交易", FILL: "成交", DIVIDEND: "股息", INTEREST: "利息", FEE: "费用",
  TRANSFER: "转账", WITHDRAWAL: "出金", DEPOSIT: "入金", SPLIT: "拆分", MERGE: "合并",
  RISK: "风险", PORTFOLIO_RISK: "组合风险", PORTFOLIO: "投资组合", ACCOUNT: "账户",
  INSTRUMENT: "标的", SUBJECT: "研究标的", RESEARCH_SUBJECT: "研究标的", INVESTMENT_CASE: "研究标的",
  NOTE: "笔记", NOTES: "笔记", JOURNAL: "日志", DISCUSSION: "讨论", OBSERVATION: "观察记录",
  PERSONAL_CONCLUSION: "个人结论", QUESTION: "问题", EVIDENCE: "证据", FACT: "事实",
  INFERENCE: "推断", GAP: "缺口", THESIS: "投资判断", DECISION: "决策", TRADE_PLAN: "交易计划",
  MONITOR: "监控", REPORT: "报告", EVENT: "事件", COMPANY_EVENT: "公司事件", INVESTOR_EVENT: "投资者活动",
  MACRO_RELEASE: "宏观数据发布", MACRO: "宏观", ACTION: "行动", POLICY: "规则", DEADLINE: "截止时间",
  SUPPORTS: "支持", CONTRADICTS: "反驳", NEUTRAL: "中性", UNCERTAIN: "不确定",
  CONSISTENT: "一致", INCONSISTENT: "不一致", CONFLICT: "冲突", INSUFFICIENT_EVIDENCE: "证据不足",
  TECHNICAL: "技术面", FUNDAMENTAL: "基本面", SENTIMENT: "市场情绪", FACT_COMPARISON: "事实对比",
  UPSTREAM_UNAVAILABLE: "上游数据源暂不可用", SOURCE_UNAVAILABLE: "来源不可用", SOURCE_DISAGREEMENT: "来源不一致", PRICE_UNAVAILABLE: "缺少价格",
  ALL: "全部", ANY: "任一", NONE: "无", DEFAULT: "默认", CUSTOM: "自定义", GLOBAL: "全局",
  USER: "用户", USER_DEFINED: "用户自定义", USER_CONFIRMED: "用户已确认", MANUAL: "手动",
  AUTO: "自动", SYSTEM: "系统", SUMMARY_ONLY: "仅摘要", EXACT_TIMESTAMP: "精确时间",
  DAILY: "每日", WEEKLY: "每周", MONTHLY: "每月", QUARTERLY: "每季度", INTERVAL: "间隔",
  CURRENT: "当前", FUTURE: "未来", HISTORICAL: "历史", PRIMARY: "主要", SECONDARY: "次要",
  US: "美股", A_SHARE: "A 股", KR: "韩股", HK: "港股", US_POST_MARKET: "美股盘后",
  KR_POST_MARKET: "韩股盘后", A_SHARE_POST_MARKET: "A 股盘后", EXCLUDES_FEES: "未计费用",
  MONITOR_EVENT: "监控事件", MONITOR_RUN: "监控任务", FIRST_ATTEMPT_DUE: "待首次投递",
  RETRY_DUE: "已到重试时间", RETRY_SCHEDULED: "等待重试", AWAITING_EXPIRY: "已超时，待标记过期",
  EXPIRES_BEFORE_ATTEMPT: "下次投递前将过期", NOTIFICATION_EXPIRED: "通知过期",
  TELEGRAM_NOTIFICATIONS_DISABLED: "通知发送未启用", TELEGRAM_DELIVERY_FAILED: "消息投递失败",
  TRUE: "是", FALSE: "否", VALID: "有效", INVALID: "无效", SUPERSEDED: "已被替代",
  MANUAL_ENTRY: "手工录入", SCHWAB: "嘉信理财", MOOMOO: "Moomoo", CNINFO: "巨潮资讯",
  YFINANCE: "雅虎财经", OPEND: "OpenD", ETF: "ETF", CALL: "看涨期权", PUT: "看跌期权",
  CASH_RECEIPT: "现金入账", SPLIT_AND_DIVIDEND_ADJUSTED: "拆股及分红复权",
  SPLIT_AND_DIVIDEND_ADJUSTED_DAILY_CLOSE: "拆股及分红复权日收盘价",
  OPEND_FORWARD_ADJUSTED_DAILY_CLOSE: "OpenD 前复权日收盘价", OPEND_FORWARD_ADJUSTED: "OpenD 前复权",
  UNADJUSTED_FRONT_MONTH_CONTINUOUS_FUTURES_CLOSE: "近月期货连续合约日收盘价（未复权）",
  UNADJUSTED: "未复权", FORWARD_ADJUSTED: "前复权", BACKWARD_ADJUSTED: "后复权",
  UPTREND: "上涨趋势", DOWNTREND: "下跌趋势", MIXED: "趋势分化", INSUFFICIENT_DATA: "数据不足",
  BULLISH: "看涨", BEARISH: "看跌", OBSERVED: "已观测", INVALIDATED: "已失效", SWEPT: "流动性已被扫过",
  REVISE: "修订", CANCEL: "取消", LINK_OUTCOME: "关联结果", REFERENCE: "参考", ON_DEMAND: "按需",
  SAVED_DISCUSSION: "已保存的讨论", NOTE_REVISION: "笔记修订", QUOTED_AUTHOR: "被引用的作者",
  NAMED_PERSON: "提及的人物", EXTERNAL_FACT: "外部事实", HARD: "硬性约束", LONG_TERM: "长期",
  DECISION_REVIEW_DUE: "决策到期复核", OBSERVATION_REVIEW_DUE: "笔记到期复核", APPLIED: "已应用",
  NO_PRETRADE_PLAN: "缺少事前交易计划快照", NO_ELIGIBLE_PREPERIOD_SNAPSHOT: "缺少符合条件的期初快照",
  ACTIVE_TRADE: "主动交易", EXTERNAL: "外部", COMPANY: "公司", ORDER: "订单", SUBMITTED: "已提交",
  RECORD_INVALIDATION: "记录失效条件", SOURCE_READ_FAILED: "读取来源失败", APPEND_ONLY: "仅可追加",
  SUBJECT_SCOPE: "研究范围", OTHER_VERSION: "其他版本", EXACT: "完全匹配", PLAN: "计划",
  SCALE: "仓位规模", THESIS_STATE: "投资判断状态", OBSERVATIONS: "观察记录", MONITORS: "监控",
  AGENDA: "事件日历", IMPACT_LINKS: "影响关联", DECISIONS: "决策", ANNOTATIONS: "批注",
  ACTIVITIES: "活动", REVIEWS: "复核", THESIS_ACTIVATION: "启用投资判断", CONFIDENCE_INCREASE: "上调确信度",
  INVALIDATION_RELAXATION: "放宽失效条件", POSITION_INTENT: "持仓意向", CONTRARY_EVIDENCE: "反向证据",
  POSITION_THESIS_CONFLICT: "持仓与投资判断冲突", STALE_REVIEW: "复核已过期",
  CONFIDENCE_WITHOUT_EVIDENCE: "缺少支持确信度的证据", QUOTE: "行情", QUOTE_STALE: "行情已过时",
  MODEL_BUDGET: "模型调用限额", IDLE: "空闲", OUTBOX: "待发送队列", STALE_FACTS: "事实数据已过期",
  PAPER: "模拟盘", FUTU: "富途", RELINK: "重新关联", INDEX: "指数", SHORT_TERM: "短期",
  ENTRY: "入场", ENTRY_PRICE: "入场价", REVIEW_EVENT: "复核事件", INVALIDATION_MANUAL: "手动检查失效条件",
  "PRICE.CLOSE": "收盘价", "EVENT.EARNINGS": "财报发布", REVISIONS: "修订记录", SOURCES: "来源",
  IMPACTS: "证据影响", QUESTIONS: "研究问题", ANSWERED: "已回答", ORDER_SUBMITTED: "订单已提交",
  STRICT_REVIEW: "严格复核", REVIEW_THESIS_IMPACT: "复核对投资判断的影响", EXACT_PLAN: "对应版本的交易计划",
  EVIDENCE_ASSESSMENT: "证据评估", EVIDENCE_IMPACT: "证据影响", THESIS_REVISION: "投资判断修订",
  TRADE_RETRO: "交易复盘", OPEN_QUESTION: "研究问题", SOFT: "提醒", STATEMENT: "判断陈述",
  RATIONALE: "理由", RATING: "评级", TITLE: "标题", ROLE: "角色", STATUS: "状态", CONFIDENCE: "确信度",
  BASIS: "依据", SEVERITY: "严重程度", INVALIDATION_CHECK_NOTE: "失效条件检查说明",
  THESIS_HINT: "判断提示", SELECTION_REASON: "选择理由", PROPOSAL: "提案", ACCEPT: "接受", DEFER: "暂缓",
  REJECT: "拒绝", WITHDRAW: "撤回", UPDATE: "更新", RESOLVE: "标记为已解决", CHANGED: "已变更",
  CALCULATED: "已计算", NOTES_UNAVAILABLE: "笔记不可用", LAST: "最新价", NOT_CHECKED: "尚未核查",
  HIT: "缓存命中", MISS: "未命中缓存", SUPPORT: "支撑位", RESISTANCE: "阻力位", RANGE_BOUND: "区间震荡",
  IMPLICIT: "隐含", IMPACT_CONFIRMED_AFTER_CUTOFF: "影响关联在截止时间后才确认",
  NO_MATCHING_SCORECARD: "没有与当前版本匹配的评分卡", MARKET_DATA_GET: "读取市场数据",
  RESEARCH_MEMORY_APPEND: "追加研究记录", EXECUTION: "执行", SUBMIT: "提交", STATE: "当前状态",
  OPEN_CYCLE: "尚未平仓的交易周期", FIFO: "先进先出", LIFO: "后进先出", AVERAGE_COST: "平均成本",
  UP: "上涨", DOWN: "下跌", ADJUSTED: "已复权", RELATIVE_STRENGTH: "相对强弱",
  CONFIRMED_VIEWS: "已确认观点", TODAY: "今日复核", CONFIRMED_VIEWS_SOURCE_UNAVAILABLE: "无法读取已确认观点",
  INTERPRET: "解读", ESCALATED_REVIEW: "深入复核", UNATTRIBUTED: "归属不明", OWNER: "本人", DID_NOT_OCCUR: "未发生",
  QUESTION_STATE_HISTORY_UNAVAILABLE: "缺少研究问题的历史状态", MONITOR_READ_FAILED: "监控记录读取失败",
  RESEARCH_SUBJECTS: "研究标的", BEHAVIOR_REVIEWS: "行为复盘", ACTIVITY_ANNOTATIONS: "交易标注",
  BOUND: "已绑定", REPLACES_REVISION_NO: "被替代的版本号", PARENT_THESIS_ID: "上级判断编号",
  CONFIDENCE_BAND: "确信度", THESIS_ROLE: "判断角色", THESIS_STATUS: "判断状态", COMPETITOR: "竞争性判断",
  SUB: "子判断", COUNTER: "反向判断", SPECULATIVE_BUY: "试探性买入", AVOID: "回避",
  NET_CYCLE_RETURN_ON_PEAK_COST: "周期净盈亏与最高持仓成本之比", NET_PNL_OVER_MAXIMUM_DEPLOYED_CAPITAL: "净盈亏与最大投入资金之比",
  MANUAL_OVERRIDE: "人工调整", CYCLE: "交易周期", SWING: "波段", JOURNAL_RECEIPT: "日志回执",
  PREPARE_TO_BUY: "准备买入", BUY_SMALL: "小仓位买入", BUY_AGGRESSIVELY: "积极买入", PAUSE_BUYING: "暂停买入",
  INVALIDATE: "判断失效", JUDGMENT_CHANGED: "综合判断已变更", JUDGMENT_UNAVAILABLE: "综合判断不可用",
  RISK_OVERALL_AT_LEAST: "整体风险等级达到或高于阈值", CONFIGURATION: "配置检查", LIVE_PROBE: "实时探测",
  MARKET: "市价单", LIMIT: "限价单", ORDER_FILLED: "订单已成交", ORDER_CANCELLED: "订单已撤销",
  CAPTURE: "采集", ASSUMPTIONS: "假设", INVALIDATIONS: "失效条件", EXTERNAL_AGENT: "外部助手",
  COVERAGE_INCOMPLETE: "记录覆盖不完整", AMBIGUOUS_PRETRADE_PLAN: "成交前有多份计划", PLAN_NOT_ACTIVE: "成交时计划未生效",
  NO_PRETRADE_PLAN_SNAPSHOT: "缺少事前交易计划快照", MISSING_INVALIDATION: "缺少失效条件", ACTION_RECORD_MISMATCH: "成交与事前决策不匹配",
  ROUND_TRIP: "期内双向交易", SAME_DAY_REENTRY: "当日再入场", THEME: "主题", CATALYST: "催化事件", PORTFOLIO_CONCERN: "组合关注事项",
  STRENGTHENED: "判断增强", WEAKENED: "判断减弱", BEAR: "看空判断",
};

// A trading cycle stays open while shares remain. A review item has a different lifecycle.
export function cycleStatusLabel(status: unknown): string {
  switch (String(status).toUpperCase()) {
    case "OPEN": return "尚未平仓";
    case "CLOSED": return "已平仓";
    case "UNRESOLVED": return "待核对";
    default: return displayCode(status, "未知");
  }
}

export function planPhaseLabel(phase: unknown): string {
  switch (phase) {
    case "SCALE": return "调整仓位";
    case "EXIT": return "离场";
    case "INVALIDATION": return "判断失效";
    case "REVIEW": return "复核";
    default: return displayCode(phase);
  }
}

// Personal names may coincide with unrelated status or trading codes.
export function sourceAuthorLabel(author: string | null): string {
  if (!author) return "不可用";
  return ["USER", "QUOTED_AUTHOR", "NAMED_PERSON", "UNATTRIBUTED", "UNKNOWN"].includes(author)
    ? displayCode(author) : author;
}

const structures: Readonly<Record<string, string>> = {
  internal: "内部结构", swing: "波段", hh: "高点抬高", hl: "低点抬高", ll: "低点下移", lh: "高点下移",
  bos: "结构突破", choch: "结构转变", bullish: "看涨", bearish: "看跌",
  order_block: "订单块", fair_value_gap: "公允价值缺口", breaker_block: "反转订单块",
  premium: "溢价区", discount: "折价区", equilibrium: "均衡区",
  equal_high: "等高点", equal_low: "等低点", wick_reclaim: "影线刺穿后收回",
  close_break: "收盘突破", break_retest: "突破回测",
};

// Structure names concatenate scope, pattern and optional direction or event.
export function displayChartStructure(kind: string): string {
  const parts = kind.split(" ").map(token => structures[token.toLowerCase()]);
  return parts.every(part => typeof part === "string") ? parts.join(" · ") : kind;
}

export function displayCode(value: unknown, fallback = "—"): string {
  if (value == null || value === "") return fallback;
  const original = String(value);
  const code = original.toUpperCase().replaceAll(" ", "_");
  return Object.hasOwn(labels, code) ? labels[code] : original;
}
