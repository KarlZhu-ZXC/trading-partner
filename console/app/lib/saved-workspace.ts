import { historicalTime } from "./historical-trade-plan.ts";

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
export type Continuation = { kind: Kind; group: Group; asOf: string };

function atOrBefore(value: unknown, cutoff: bigint) {
  const at = historicalTime(value);
  return at !== null && at <= cutoff;
}

// A continuation represents exactly one source. Reject wrong accounts, duplicate
// identities, new head records and partial pages before merging into the old read.
export function verifiedWorkspace(data: SavedResult, ref: string | null, more?: Continuation): boolean {
  const readAt = historicalTime(data?.as_of);
  const cutoff = more ? historicalTime(more.asOf) : readAt;
  if (readAt === null || cutoff === null || readAt < cutoff || data.instrument_id !== ref ||
      !Array.isArray(data.holdings) || !Array.isArray(data.unavailable) ||
      !data.groups || Array.isArray(data.groups) || typeof data.groups !== "object") return false;
  if (more && (Object.keys(data.groups).length !== 1 || !data.groups[more.kind] ||
      data.holdings.length || data.unavailable.length || !more.group.next)) return false;

  const holdings = new Set<string>();
  for (const h of data.holdings) {
    if (!h?.snapshot_id || !h.instrument_id || (ref && h.instrument_id !== ref) ||
        !h.provider || !h.account_ref || !Array.isArray(h.warnings) ||
        !atOrBefore(h.as_of, cutoff) || !atOrBefore(h.fetched_at, cutoff)) return false;
    const key = JSON.stringify([h.snapshot_id, h.instrument_id]);
    if (holdings.has(key)) return false;
    holdings.add(key);
  }
  for (const [kind, group] of Object.entries(data.groups)) {
    if (kind === "holdings" || !Object.hasOwn(sources, kind) || !Array.isArray(group?.items) ||
        group.offset !== (more?.group.items.length ?? 0) ||
        (group.next !== null && (typeof group.next !== "string" || !/^[a-f0-9]{64}$/.test(group.next) ||
          !group.items.length || group.next === more?.group.next))) return false;
    const seen = new Set(more?.group.items.map(itemKey));
    for (const row of group.items) {
      if (!row || row.kind !== kind || typeof row.ref !== "string" || !row.ref ||
          (ref && row.instrument_id !== ref) || !atOrBefore(row.at, cutoff) ||
          (row.source_at != null && !atOrBefore(row.source_at, cutoff)) ||
          (row.kind === "trade" && (!row.provider || !row.account_ref))) return false;
      const key = itemKey(row);
      if (seen.has(key)) return false;
      seen.add(key);
    }
  }
  return true;
}

export function showInstrument(instrument: string) {
  window.dispatchEvent(new CustomEvent("tp:instrument", { detail: instrument }));
}
