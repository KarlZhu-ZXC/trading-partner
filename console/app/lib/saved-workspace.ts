export type Kind = "instrument" | "note" | "decision" | "trade" | "lesson" | "subject" | "plan";
export type SavedItem = {
  kind: Kind; ref: string; instrument_id: string | null; at: string; title: string; status: string;
  subject_id?: string; source_at?: string; version?: number; previous?: string;
  account_ref?: string; provider?: string; currency?: string; price?: string; quantity?: string;
  valid_through?: string; has_sentence?: boolean;
};
export type Group = { offset: number; items: SavedItem[]; next: string | null };
export type Holding = {
  instrument_id: string; snapshot_id: string; provider: string; account_ref: string; environment: string;
  stale: boolean; warnings: string[]; complete: boolean; currency: string; quantity: string | null;
  side?: string; average_cost: string | null; value: string | null; weight_pct: string | null;
  as_of: string; fetched_at: string; fetch_basis: boolean; observed_orders: number;
};
export type SavedResult = {
  groups: Partial<Record<Kind, Group>>; instrument_id: string | null; as_of: string;
  holdings: Holding[]; unavailable: string[];
};
export const sources = {
  instrument: "证券", note: "笔记", decision: "正式判断", trade: "成交", lesson: "个人经验与原因",
  plan: "交易计划", subject: "研究档案", holdings: "持仓",
};
export const statusLabel: Record<string, string> = {
  OPEN: "尚未平仓", CLOSED: "已平仓", UNRESOLVED: "路径待核实",
  LINKED_DECISION_PLAN: "已关联判断或计划", UNPLANNED: "计划外", CASH_MANAGEMENT: "现金管理",
  TRANSFER_OR_CORPORATE_ACTION: "转仓或公司行动", PROVIDER_CORRECTION: "券商更正",
  FULL: "全文", SUMMARY_ONLY: "仅摘要", buy: "买入", sell: "卖出",
  ADOPTED: "已采用", EXPIRED: "已过期", SUPERSEDED: "已有修订", RECORDED: "已记录",
  RETIRED: "已停用", WITHDRAWN: "已撤回", ACTIVE: "启用", ARCHIVED: "已归档", PAUSED: "暂停",
  DRAFT: "草稿", draft: "草稿", active: "启用", archived: "已归档",
  watch: "观察", no_action: "暂不行动", initiate_intent: "准备建仓", add_intent: "准备加仓",
  hold: "持有", reduce_intent: "准备减仓", exit_intent: "准备退出", avoid: "回避", research_more: "继续研究",
};
export function itemKey(row: SavedItem) {
  return JSON.stringify([row.kind, row.ref, row.version, row.provider, row.account_ref]);
}
export function verifiedWorkspace(data: SavedResult, ref: string | null) {
  return data?.instrument_id === ref && Array.isArray(data.holdings) && Array.isArray(data.unavailable) &&
    data.holdings.every(h => !ref || h.instrument_id === ref) && data.groups &&
    Object.entries(data.groups).every(([kind, group]) => Object.hasOwn(sources, kind) && Array.isArray(group.items) &&
      group.items.every(row => row.kind === kind && row.ref && (!ref || row.instrument_id === ref)));
}
export function showInstrument(instrument: string) {
  window.dispatchEvent(new CustomEvent("tp:instrument", { detail: instrument }));
}
