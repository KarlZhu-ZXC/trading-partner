import { displayCode } from "../lib/display-code";
import type { ReferenceHoldings } from "../lib/combined-budget";
import { previewValue } from "../lib/note-position-preview";
import { referenceGapLabels, type ReferenceRate } from "../lib/reference-returns";
import { DescriptionList, Disclosure, ErrorNote, Table, TextLink } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

export function ReferenceRateEvidence({ rate, source, target, status }: {
  rate: ReferenceRate | null; source: string; target: string; status: string;
}) {
  return rate ? <>
    <TextLink href={rate.source_url} target="_blank" rel="noreferrer">{rate.document}</TextLink>
    <br />汇率日 {rate.rate_date} · 刊登 {rate.published_on}
    <br />1 EUR = {rate.units_per_eur[source]} {source} · 1 EUR = {rate.units_per_eur[target]} {target}
    <br />读取 {rate.observed_at}<br />SHA-256 · {rate.version}
  </> : status === "SAME_CURRENCY" ? "原币快照"
    : status === "NATIVE_VALUATION_UNAVAILABLE" ? "快照净资产口径未核实" : referenceGapLabels[status];
}


export function PortfolioReferenceHoldings({ result }: { result: ReferenceHoldings }) {
  const { target_currency: currency } = result;
  const amount = (value: string | null) => previewValue(value, ` ${currency}`);
  return <section aria-label="参考币种持仓">
    <h3>所选账户参考持仓</h3>
    <p>各账户按自己的快照时间折算。参考金额显示至分，集中度在舍入前计算。</p>
    {result.status === "UNAVAILABLE" && <ErrorNote role="status">至少一个账户缺少估值或汇率，合计不可用。各账户可核对的原币资料仍在下方。</ErrorNote>}
    {result.status === "PARTIAL" && <ErrorNote role="status">合计净资产可核对。至少一个账户的证券市值口径未核实，合并证券市值和集中度暂缺。</ErrorNote>}
    <DescriptionList columns={2} items={[
      { label: "合计参考净资产", value: amount(result.reference_nav) },
      { label: "合计参考证券市值", value: amount(result.reference_gross_security_value) },
    ]} />
    <div className={styles.table} role="region" aria-label="逐账户参考汇率" tabIndex={0}><Table>
      <thead><tr><th scope="col">账户 / 快照</th><th scope="col">原币净资产</th>
        <th scope="col">参考净资产</th><th scope="col">汇率依据</th></tr></thead>
      <tbody>{result.accounts.map(row => {
        const { account, rate } = row;
        return <tr key={account.snapshot_id}><th scope="row">{displayCode(account.provider)} · {account.account_ref}
          <br />{account.account_as_of}<br />{account.snapshot_id}</th>
          <td>{previewValue(account.net_assets, ` ${account.currency}`)}</td><td>{amount(row.reference_nav)}</td>
          <td><ReferenceRateEvidence rate={rate} source={account.currency} target={currency} status={row.status} /></td>
        </tr>;
      })}</tbody>
    </Table></div>
    {result.assets.length > 0 && <div className={styles.table} role="region" aria-label="合并参考持仓" tabIndex={0}><Table>
      <thead><tr><th scope="col">标的</th><th scope="col">参考市值</th><th scope="col">净资产权重</th>
        <th scope="col">证券市值集中度</th><th scope="col">来源快照</th></tr></thead>
      <tbody>{result.assets.map(row => <tr key={row.instrument_id}><th scope="row">{row.instrument_id}</th>
        <td>{amount(row.reference_market_value)}</td><td>{previewValue(row.nav_weight_percent, "%")}</td>
        <td>{previewValue(row.security_concentration_percent, "%")}</td><td>{row.snapshot_ids.join(" · ")}</td>
      </tr>)}</tbody>
    </Table></div>}
    {result.accounts.map(row => <Disclosure key={row.account.snapshot_id} title={`原币持仓 · ${row.account.account_ref}`} variant="compact">
      {row.native_assets.length ? <Table><thead><tr><th scope="col">标的</th><th scope="col">原币市值</th></tr></thead>
        <tbody>{row.native_assets.map(asset => <tr key={asset.instrument_id}>
          <th scope="row">{asset.instrument_id}</th><td>{asset.market_value} {row.account.currency}</td>
        </tr>)}</tbody>
      </Table> : <p>{row.holdings_status === "AVAILABLE" ? "快照未记录证券持仓。" : "此快照的持仓覆盖或市值币种未核实。"}</p>}
      {row.warning_codes.length > 0 && <ul>{row.warning_codes.map(code => <li key={code}>{displayCode(code)}</li>)}</ul>}
    </Disclosure>)}
  </section>;
}
