"use client";
import { useEffect, useState } from "react";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { FillCycleReview } from "./fill-cycle-review";
import { Button, Disclosure, ErrorNote, formatDate } from "./ui";
import styles from "../styles/note-account-context.module.css";
type Dict = Record<string, unknown>;
const WARNING: Record<string, string> = {
  DURABLE_SNAPSHOTS_NOT_LIVE: "账户数据取自已存快照。",
  TRANSACTION_WINDOW_COVERAGE_UNVERIFIED: "现有流水无法证明券商历史完整。",
  TRANSACTION_HISTORY_LIMIT_REACHED: "Older matching transactions exceed this view's history limit.",
  OTHER_OPTION_POSITIONS_NOT_ASSOCIATED: "Other option positions could not be associated with this note.",
  OPTION_MASTER_UNAVAILABLE: "Saved option metadata is unavailable; symbol hints remain unverified.",
  OPTION_MASTER_LIMIT_REACHED: "Option metadata exceeds this view's limit; option associations are withheld.",
  FUTURE_ACCOUNT_SNAPSHOT_EXCLUDED: "A snapshot with a future timestamp was excluded.",
  FUTURE_ACTIVITY_COVERAGE_EXCLUDED: "A source-window receipt with future facts was excluded.",
  ACTIVITY_COVERAGE_SCAN_LIMIT_REACHED: "The receipt lookup reached its limit; additional source windows may be missing.",
  ACTIVITY_COVERAGE_ACCOUNT_SCOPE_UNAVAILABLE: "The relevant saved account identities are unavailable.",
  ACTIVITY_COVERAGE_UNAVAILABLE: "Saved source-window receipts are unavailable; positions and transactions remain separate facts.",
  MOOMOO_NOTES_SUMMARY_ONLY: "Some notes contain cached original text whose completeness is unverified.",
  MOOMOO_NOTES_ACCOUNT_INVENTORY_UNVERIFIED: "Moomoo account-wide note coverage is unverified.",
  MOOMOO_NOTES_LOCAL_WATCHLIST_UNAVAILABLE: "Local Moomoo watchlist scope could not be verified.",
  MOOMOO_NOTES_SAVED_WATCHLIST_UNAVAILABLE: "Saved Moomoo watchlist codes could not be loaded.",
  MOOMOO_NOTES_WATCHLIST_CODES_UNMAPPED: "Some watchlist codes could not be mapped to Moomoo note queries.",
  MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED: "Cloud retrieval reached its configured limit; additional notes may remain.",
  MOOMOO_NOTES_REMOTE_LIST_PARTIAL: "Cloud note-list pagination was incomplete; cached originals remain available.",
  MOOMOO_NOTES_REMOTE_CONNECTION_BLOCKED: "The sync runtime could not open a network connection to Moomoo or its configured proxy.",
  MOOMOO_NOTES_REMOTE_EDITOR_VERSION_UNVERIFIED: "Some editor bodies could not be matched to the corresponding list version.",
  MOOMOO_NOTES_REMOTE_PROGRESS_UNAVAILABLE: "Saved cloud scan progress could not be used; a later sync may repeat some reads.",
  MOOMOO_NOTES_EDITOR_BEHIND_LIST: "The list cache is newer than the editor cache; the latest available original text is shown without claiming completeness.",
  MOOMOO_NOTES_FULL_TEXT_UNAVAILABLE: "Complete bodies could not be verified; available cached text remains readable.",
  OBSERVATION_OUT_OF_ORDER_IGNORED: "Older source revisions did not replace newer saved notes.",
  BROKER_COST_PNL_BASIS_MISMATCH: "Broker cost and reported P/L do not reconcile. Do not combine these into an exact return.",
};
export function NoteOptionFacts({ option }: { option: Dict }) {
  const relation = option.identity_basis === "EXACT_RECORDED_INSTRUMENT" ? "Exact saved contract"
    : option.identity_basis === "DURABLE_INSTRUMENT_MASTER" ? "Saved instrument relation" : "Symbol-derived relation";
  return <p>
    Recorded code{option.option_root ? ` · Class ${text(option.option_root)}` : ""} · {text(option.option_type, "Type unavailable")}
    {" · "}{option.expiration_date ? `Expiry ${text(option.expiration_date)}` : "Expiry unavailable"} · Strike {text(option.strike, "Unavailable")}.
    <br />{relation} · recorded multiplier {text(option.multiplier, "Unavailable")}{option.metadata_version ? ` (metadata v${text(option.metadata_version)})` : ""}.
    {" "}Share and cash deliverables, exercise, settlement and Greeks require separate sources.
  </p>;
}

export function noteWarningText(code: string) { return WARNING[code] ?? "Source details have limitations; inspect the source record before relying on them."; }

export function useNoteAccountContext(revisionId: string, instrumentId: string | null) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [verified, setVerified] = useState<{ revisionId: string; instrumentId: string | null; context: Dict } | null>(null);
  const route = `/api/note-desk/${encodeURIComponent(revisionId)}?scope=account_context${cursor ? `&context_cursor=${encodeURIComponent(cursor)}` : ""}`;
  const request = useApi<{ data: Dict }>(route);
  const data = request.data?.data;
  const context = asObject(data?.portfolio_context);
  const page = !request.loading && !request.error && request.dataRoute === route
    && data?.note_revision_id === revisionId && data?.instrument_id === instrumentId
    && Array.isArray(context.items) && (context.cursor ?? null) === cursor ? context : null;
  useEffect(() => {
    if (page) setVerified({ revisionId, instrumentId, context: page });
  }, [page, revisionId, instrumentId]);
  const previous = verified?.revisionId === revisionId && verified.instrumentId === instrumentId
    ? verified.context : null;
  return {
    context: page ?? previous, cursor, onCursorChange: setCursor,
    loading: request.loading, error: !request.loading && !page, retry: request.refresh,
    reload: () => { setCursor(null); request.refresh(); },
  };
}

/** Shared paged, revision-bound account facts; no inferred execution relationship. */
export function NoteAccountContext({ context: saved, cursor: contextCursor, loading, error, onCursorChange, retry }: {
  context: Dict | null; cursor: string | null; loading: boolean; error: boolean; retry: () => void;
  onCursorChange: (cursor: string | null) => void;
}) {
  const context = saved ?? {};
  const coverage = asObject(context.transaction_coverage);
  const contextCurrent = saved !== null && !error && (context.cursor ?? null) === contextCursor && !loading;
  return <section aria-label="Saved Trades and Holdings" className={styles.root}>
    {loading && <p role="status">正在读取已存持仓与交易…</p>}
    <Disclosure title="持仓与流水" defaultOpen>
      <p>分账户、时间和币种展示。同一标的的成交仅供对照。</p>
      {error && <><ErrorNote>无法读取或核实此页账户记录。</ErrorNote>
        <Button onClick={retry}>重新读取账户记录</Button></>}
      {saved && !contextCurrent && <p role="status">保留上一次已核实的记录。</p>}
      {context.status === "UNMAPPED" && <p>没有明确关联的证券，无法按标题推断对应持仓。</p>}
      {context.status === "UNAVAILABLE" && <p>账户资料暂不可用。</p>}
      {context.positions_status === "UNAVAILABLE" && <p>持仓快照暂不可用，当前仓位未知。</p>}
      {context.transactions_status === "UNAVAILABLE" && <p>已存流水暂不可用。</p>}
      <div className={styles.ledger}>{listOf<Dict>(context, "items").map((entry, i) => {
        const row = asObject(entry.kind === "POSITION" ? entry.position : entry.transaction);
        const option = asObject(entry.option);
        return <article className={styles.row} key={`${text(context.cursor, "first")}-${i}`}>
          <div className={styles.identity}><strong>{text(row.instrument_id)} · {entry.kind === "POSITION" ? "Holding" : "Recorded Transaction"}</strong></div>
          <div className={styles.account}><strong>{text(entry.provider ?? row.provider)} · {text(entry.account_ref ?? row.account_ref)}</strong></div>
          <div className={styles.amount}><strong>数量 {text(row.quantity)}</strong><span>{entry.kind === "POSITION" ? "持有数量" : text(row.side)} · {text(row.currency)}</span></div>
          {entry.kind === "POSITION" ? <p className={styles.facts}>券商平均成本 {text(row.average_cost, "Unavailable")} · 市值 {text(row.market_value, "Unavailable")}<br />快照时间 {formatDate(entry.fetched_at)}</p> : <p className={styles.facts}>Price: {text(row.price, "Unavailable")} · Fees: {text(row.fees, "Unavailable")}<br />{formatDate(row.occurred_at)}</p>}
          {entry.option != null && <NoteOptionFacts option={option} />}
          {entry.kind === "TRANSACTION" && row.kind === "trade" && (entry.provider == null || entry.provider === row.provider)
            && (entry.account_ref == null || entry.account_ref === row.account_ref) && <div className={styles.review}><FillCycleReview fill={row} fromNote /></div>}
          {listOf<string>(entry, "warning_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
        </article>;
      })}</div>
      <p>History coverage: {text(context.history_coverage, "Unavailable")}. 快照并非实时数据。 {listOf<string>(context, "warning_codes").map(noteWarningText).join(" ")}</p>
      <Disclosure title="交易流水覆盖情况">
        <p>已存回执仅覆盖所列区间，无法证明整个账户历史完整。</p>
        {listOf<Dict>(coverage, "receipts").map(receipt => <article key={text(receipt.receipt_id)}>
          <strong>{text(receipt.provider)} · {text(receipt.account_ref)}</strong>
          <p>Recorded window: {formatDate(receipt.effective_start)} – {formatDate(receipt.effective_end)} · {text(receipt.status)}</p>
          <p>Requested window: {formatDate(receipt.requested_start)} – {formatDate(receipt.requested_end)} · Retrieved {formatDate(receipt.fetched_at)}</p>
          {listOf<string>(receipt, "gap_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
          {listOf<string>(receipt, "unavailable_kinds").length > 0 && <p>Unavailable activity types: {listOf<string>(receipt, "unavailable_kinds").join(", ")}</p>}
        </article>)}
        {saved && listOf<Dict>(coverage, "receipts").length === 0 && <p>No saved source-window receipt is available for these accounts.</p>}
        {coverage.has_more === true && <p>More receipts may exist outside this bounded view.</p>}
        {listOf<string>(coverage, "warning_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
      </Disclosure>
      {contextCursor && <Button onClick={() => onCursorChange(null)}>First Account Context Page</Button>}
      {contextCurrent && typeof context.next_cursor === "string" && <Button disabled={loading} onClick={() => onCursorChange(text(context.next_cursor))}>更多持仓与流水</Button>}
    </Disclosure>
  </section>;
}
