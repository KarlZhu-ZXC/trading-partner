import { displayCode } from "../lib/display-code";
import { previewValue } from "../lib/note-position-preview";
import { observedBuyDetails, observedBuyOverlap, type BudgetAccount, type BudgetResult } from "../lib/portfolio-budget";
import { DescriptionList, Disclosure, Table } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

type Props = { account: BudgetAccount; result?: never } | { account?: never; result: BudgetResult };

export function BudgetFundingFacts(props: Props) {
  const result = props.result;
  const account = props.result ? props.result.account : props.account;
  const currency = ` ${account.currency}`;
  const native = account.cash_basis === "NATIVE_CURRENCY_CONFIRMED";
  const cashBasis = account.cash == null ? "该快照缺少现金余额"
    : native ? `已核对 ${account.currency} 原币现金字段`
    : account.warning_codes?.includes("MOOMOO_DISPLAY_CASH_DIFFERS_FROM_NATIVE") ? "券商报表现金，与该币种实际余额不同"
    : account.provider === "moomoo" ? "按快照币种列示，原币余额未核实" : "按账户快照列示";
  const overlap = result ? observedBuyOverlap(result) : null;
  const orders = result ? observedBuyDetails(result) : [];
  const funds = account.funds_details;
  const accountBuys = result?.account_open_buy_summary;
  return <>
    {overlap && <p>{overlap}</p>}
    <Disclosure title={result ? "核对资金与已有买单" : "核对快照资金"} variant="compact">
      <DescriptionList columns={2} items={[
        { label: result ? "预算使用的账面现金" : "账面现金", value: previewValue(account.cash, currency) },
        { label: "现金来源", value: cashBasis },
        { label: "账户报告的购买力", value: previewValue(account.buying_power, currency) },
        { label: "已用融资", value: previewValue(account.margin_used, currency) },
        { label: "账户冻结资金", value: previewValue(funds?.cash_on_hold, currency) },
        { label: "资金所属账户", value: `${displayCode(account.provider)} · ${displayCode(account.environment, "未知")} · ${account.account_ref}` },
        { label: "账户截至 / 读取时间", value: `${account.account_as_of} / ${account.fetched_at}` },
      ]} />
      {funds && account.provider === "moomoo" && <p>冻结资金和原币资金来自该快照的 Moomoo OpenD 资金报告。</p>}
      <p>已结算现金和逐单冻结金额均未核实。</p>
      {accountBuys && <DescriptionList columns={2} items={[
        { label: "快照可核对的账户买单", value: `${accountBuys.observed_count} 笔`,
          detail: `${accountBuys.observed_count - accountBuys.priced_count} 笔金额未知` },
        { label: "可核对的剩余限价名义金额", value: previewValue(accountBuys.priced_limit_notional, currency),
          detail: "仅汇总可定价的买单，预算仍按账面现金计算" },
      ]} />}
      {!!funds?.native_cash.length && <div className={styles.table} role="region" aria-label="原币资金" tabIndex={0}>
        <Table><thead><tr><th scope="col">币种</th><th scope="col">现金</th>
          <th scope="col">可提金额</th><th scope="col">现金购买力</th></tr></thead>
          <tbody>{funds.native_cash.map(row => <tr key={row.currency}><th scope="row">{row.currency}</th>
            <td>{previewValue(row.cash)}</td><td>{previewValue(row.withdrawable_cash)}</td>
            <td>{previewValue(row.cash_buying_power)}</td></tr>)}</tbody>
        </Table>
      </div>}
      {orders.length > 0 && <div className={styles.table} role="region" aria-label="同向未完成买单" tabIndex={0}>
        {(result?.observed_open_buy_count ?? 0) > orders.length && <p>共匹配 {result?.observed_open_buy_count} 笔，展示其中 {orders.length} 笔。</p>}
        <p>剩余限价名义金额按普通限价单的剩余股数和限价计算，费用另计。</p>
        <Table><thead><tr>
          <th scope="col">标的 / 委托</th><th scope="col">状态</th><th scope="col">委托 / 已成交 / 剩余股数</th>
          <th scope="col">快照委托价</th><th scope="col">剩余限价名义金额</th><th scope="col">提交时间</th>
        </tr></thead><tbody>{orders.map(order => <tr key={order.provider_order_id}>
          <th scope="row">{order.instrument_id}<br />{order.provider_order_id}</th>
          <td>{order.status === "partial" ? "部分成交" : "挂单中"}</td>
          <td>{order.quantity} / {previewValue(order.filled_quantity)} / {previewValue(order.remaining_quantity)}</td>
          <td>{previewValue(order.limit_price, ` ${order.price_currency}`)}</td>
          <td>{previewValue(order.remaining_limit_notional, ` ${order.price_currency}`)}</td>
          <td>{order.submitted_at ?? "未知"}</td>
        </tr>)}</tbody></Table>
      </div>}
      {!!result?.inputs.length && !orders.length && <p>这份快照未提供可展示的同向买单明细，完整委托情况仍需核对。</p>}
    </Disclosure>
  </>;
}
