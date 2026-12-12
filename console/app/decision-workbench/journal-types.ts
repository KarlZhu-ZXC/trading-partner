import { closedCyclePnl } from "../lib/journal-cycle-pnl";

export type Dict = Record<string, unknown>;
export type WorkbenchScope = "full" | JournalTab;

export type JournalWorkbenchResponse = {
  scope?: WorkbenchScope;
  selected_subject_id?: unknown;
  subjects?: SubjectAggregate[];
  partial_failures?: string[];
  review_items?: Dict[];
  review_item_metrics?: Dict;
  activity_annotations?: Dict[];
  activity_annotations_complete?: boolean;
  order_intents?: Dict[];
  behavior_review_runs?: Dict[];
  accounts?: unknown;
  behavior?: unknown;
  performance_series?: unknown;
  timeline?: unknown;
  trade_cycles?: unknown;
  transactions?: unknown;
  history_filter_options?: unknown;
};

export type ObservationInboxResponse = {
  data?: {
    external_notes?: Dict[];
    observation_sources?: Dict[];
    review_workflow_enabled?: boolean;
  };
};
export type SubjectAggregate = { subject?: Dict; state?: Dict };
export type NextStep = { key: string; severity: string; title: string; detail: string; href: string; reviewItem?: Dict };
export type ReviewInput = { kind: "resolution" | "due"; item: Dict; status: "ACKNOWLEDGED" | "RESOLVED" };
export type WeeklyReviewPreview = { start: string; end: string; nextStart: string; nextEnd: string };
export type DecisionAction = "watch" | "no_action" | "initiate_intent" | "add_intent" | "hold" | "reduce_intent" | "exit_intent" | "avoid" | "research_more";
export type DecisionScenario = "UPSIDE" | "SIDEWAYS" | "PULLBACK" | "INVALIDATION";
export type JournalTab = "execution" | "overview" | "cycles" | "behavior" | "notes" | "reviews" | "timeline";
export type PeriodFilter = "ALL" | "30D" | "90D" | "YTD" | "CUSTOM";
export type ActivityClassification = "ACTIVE_TRADE" | "LONG_TERM_INVESTMENT" | "HEDGE" | "CASH_MANAGEMENT" | "TRANSFER_OR_ADMIN" | "UNCLASSIFIED";
export type CycleStatusFilter = "OPEN" | "CLOSED" | "UNRESOLVED";
export type CycleSortMode = "LATEST_DESC" | "LATEST_ASC" | "OPENED_DESC" | "OPENED_ASC" | "INSTRUMENT_ASC" | "INSTRUMENT_DESC";
export type InstrumentTableSortKey = "instrument" | "fills" | "bought" | "sold" | "accounts" | "closedCycles" | "lastTradeAt";
export type InstrumentTableSort = { key: InstrumentTableSortKey; direction: "asc" | "desc" };
export type InstrumentTradeRow = {
  instrument: string;
  fills: number;
  bought: number;
  sold: number;
  accounts: number;
  closedCycles: number;
  pnl: ReturnType<typeof closedCyclePnl>;
  firstTradeAt: string;
  lastTradeAt: string;
};
