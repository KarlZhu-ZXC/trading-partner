"use client";
import { displayCode } from "../lib/display-code";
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
  TRANSACTION_HISTORY_LIMIT_REACHED: "较早的匹配交易超出了本视图的历史记录限制。",
  OTHER_OPTION_POSITIONS_NOT_ASSOCIATED: "该笔记无法关联其他期权头寸。",
  OPTION_MASTER_UNAVAILABLE: "已保存的选项元数据不可用，符号提示仍未经验证。",
  OPTION_MASTER_LIMIT_REACHED: "期权元数据超出本视图限制，期权关联关系被隐藏。",
  FUTURE_ACCOUNT_SNAPSHOT_EXCLUDED: "带有未来时间戳的快照已被排除。",
  FUTURE_ACTIVITY_COVERAGE_EXCLUDED: "包含未来事实的源窗口回执被排除。",
  ACTIVITY_COVERAGE_SCAN_LIMIT_REACHED: "回执查询已达上限，可能缺少额外的数据源窗口。",
  ACTIVITY_COVERAGE_ACCOUNT_SCOPE_UNAVAILABLE: "相关已保存的账户身份不可用。",
  ACTIVITY_COVERAGE_UNAVAILABLE: "已保存的源窗口回执不可用，持仓和交易仍为独立事实。",
  MOOMOO_NOTES_SUMMARY_ONLY: "部分笔记包含缓存的原始文本，其完整性未经验证。",
  MOOMOO_NOTES_ACCOUNT_INVENTORY_UNVERIFIED: "Moomoo 账户级笔记的覆盖范围未经验证。",
  MOOMOO_NOTES_LOCAL_WATCHLIST_UNAVAILABLE: "本地 Moomoo 监控列表范围无法验证。",
  MOOMOO_NOTES_SAVED_WATCHLIST_UNAVAILABLE: "已保存的 Moomoo 监控列表代码无法加载。",
  MOOMOO_NOTES_WATCHLIST_CODES_UNMAPPED: "部分自定义看板代码无法映射到 Moomoo 笔记查询。",
  MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED: "云端检索达到配置上限，部分笔记可能仍存在。",
  MOOMOO_NOTES_REMOTE_LIST_PARTIAL: "云笔记列表分页不完整，缓存的原始内容仍可获取。",
  MOOMOO_NOTES_REMOTE_CONNECTION_BLOCKED: "同步运行时无法打开网络连接至 Moomoo 或其配置的代理。",
  MOOMOO_NOTES_REMOTE_EDITOR_VERSION_UNVERIFIED: "部分编辑机构未能匹配到对应版本列表。",
  MOOMOO_NOTES_REMOTE_PROGRESS_UNAVAILABLE: "无法使用先前保存的云端扫描进度，后续同步可能会重复部分读取操作。",
  MOOMOO_NOTES_EDITOR_BEHIND_LIST: "列表缓存比编辑器缓存更新，显示最新的原始文本，但不声称完整。",
  MOOMOO_NOTES_FULL_TEXT_UNAVAILABLE: "完整内容无法验证，缓存的文本仍可阅读。",
  OBSERVATION_OUT_OF_ORDER_IGNORED: "较早版本的修订未替代更新后的保存笔记。",
  BROKER_COST_PNL_BASIS_MISMATCH: "券商成本与报告盈亏不一致，无法据此计算精确收益。",
};
export function NoteOptionFacts({ option }: { option: Dict }) {
  const relation = option.identity_basis === "EXACT_RECORDED_INSTRUMENT" ? "精确保存的合约"
    : option.identity_basis === "DURABLE_INSTRUMENT_MASTER" ? "已保存的标的关联" : "由符号推导的关系";
  return <p>
    已记录代码{option.option_root ? ` · 类别 ${text(option.option_root)}` : ""} · {displayCode(text(option.option_type, "类型不可用"))}
    {" · "}{option.expiration_date ? `到期 ${text(option.expiration_date)}` : "到期不可用"} · 行权价 {text(option.strike, "不可用")}.
    <br />{relation} · 记录的乘数 {text(option.multiplier, "不可用")}{option.metadata_version ? ` （元数据 v${text(option.metadata_version)})` : ""}.
    {" "}股份和现金交割、行权、结算及希腊值需单独来源。
  </p>;
}

export function noteWarningText(code: string) { return WARNING[code] ?? "来源详情存在局限性，使用前请检查来源记录。"; }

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
  return <section aria-label="已保存的交易和持仓" className={styles.root}>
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
          <div className={styles.identity}><strong>{text(row.instrument_id)} · {entry.kind === "POSITION" ? "持仓" : "已记录的交易"}</strong></div>
          <div className={styles.account}><strong>{displayCode(entry.provider ?? row.provider)} · {text(entry.account_ref ?? row.account_ref)}</strong></div>
          <div className={styles.amount}><strong>数量 {text(row.quantity)}</strong><span>{entry.kind === "POSITION" ? "持有数量" : displayCode(row.side)} · {text(row.currency)}</span></div>
          {entry.kind === "POSITION" ? <p className={styles.facts}>券商平均成本 {text(row.average_cost, "不可用")} · 市值 {text(row.market_value, "不可用")}<br />快照时间 {formatDate(entry.fetched_at)}</p> : <p className={styles.facts}>价格： {text(row.price, "不可用")} · 手续费： {text(row.fees, "不可用")}<br />{formatDate(row.occurred_at)}</p>}
          {entry.option != null && <NoteOptionFacts option={option} />}
          {entry.kind === "TRANSACTION" && row.kind === "trade" && (entry.provider == null || entry.provider === row.provider)
            && (entry.account_ref == null || entry.account_ref === row.account_ref) && <div className={styles.review}><FillCycleReview fill={row} fromNote /></div>}
          {listOf<string>(entry, "warning_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
        </article>;
      })}</div>
      <p>历史覆盖范围： {displayCode(context.history_coverage, "不可用")}。快照并非实时数据。 {listOf<string>(context, "warning_codes").map(noteWarningText).join(" ")}</p>
      <Disclosure title="交易流水覆盖情况">
        <p>已存回执仅覆盖所列区间，无法证明整个账户历史完整。</p>
        {listOf<Dict>(coverage, "receipts").map(receipt => <article key={text(receipt.receipt_id)}>
          <strong>{displayCode(receipt.provider)} · {text(receipt.account_ref)}</strong>
          <p>记录时间窗： {formatDate(receipt.effective_start)} – {formatDate(receipt.effective_end)} · {displayCode(text(receipt.status))}</p>
          <p>请求的视图范围： {formatDate(receipt.requested_start)} – {formatDate(receipt.requested_end)} · 获取时间 {formatDate(receipt.fetched_at)}</p>
          {listOf<string>(receipt, "gap_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
          {listOf<string>(receipt, "unavailable_kinds").length > 0 && <p>不可用的活动类型： {listOf<string>(receipt, "unavailable_kinds").map(kind => displayCode(kind)).join("、")}</p>}
        </article>)}
        {saved && listOf<Dict>(coverage, "receipts").length === 0 && <p>这些账户无可用的保存来源窗口回执。</p>}
        {coverage.has_more === true && <p>本视图外可能存在更多回执。</p>}
        {listOf<string>(coverage, "warning_codes").map(code => <p key={code}>{noteWarningText(code)}</p>)}
      </Disclosure>
      {contextCursor && <Button onClick={() => onCursorChange(null)}>返回账户记录首页</Button>}
      {contextCurrent && typeof context.next_cursor === "string" && <Button disabled={loading} onClick={() => onCursorChange(text(context.next_cursor))}>更多持仓与流水</Button>}
    </Disclosure>
  </section>;
}
