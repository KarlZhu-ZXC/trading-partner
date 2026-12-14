"use client";

import { displayCode } from "../lib/display-code";
import { budgetPolicyStageLabel, budgetPolicyWarning, readBudgetPolicy, type BudgetPolicyCheck, type BudgetPolicyStage, type BudgetPolicyInput, type BudgetPolicyScope } from "../lib/budget-policy";
import { previewValue } from "../lib/note-position-preview";
import { Badge, DescriptionList, ErrorNote, Table } from "./ui";
import styles from "../styles/portfolio-budget.module.css";

function ruleLabel(check: BudgetPolicyCheck, holdingsOnly: boolean) {
  if (check.rule_code === "POSITION_CONCENTRATION") return "单一证券占证券总市值比例（不含现金）";
  const numerator = check.rule_code === "GROSS_SECURITY_EXPOSURE" ? "证券总市值" : "账面现金";
  return `${numerator} / ${holdingsOnly ? "快照净资产" : "重估净资产"}`;
}
function PolicyStage({ stage, currency, basis, holdingsOnly }: { stage: BudgetPolicyStage; currency: string; basis: BudgetPolicyCheck["basis"]; holdingsOnly: boolean }) {
  return <><strong>{previewValue(stage.value_percent, "%")}</strong><br /><span>{budgetPolicyStageLabel(stage.status)}</span><br /><small>分母：{basis === "GROSS_SECURITY_VALUE" ? "证券总市值（不含现金）" : holdingsOnly ? "快照净资产" : "共同重估净资产"} · {previewValue(stage.denominator_value, ` ${currency}`)}</small></>;
}
export function BudgetPolicyComparison({ result, currency, scope = "SINGLE_ACCOUNT_BUDGET_THRESHOLDS", holdingsOnly = false, policyCutoff }: { result: BudgetPolicyInput; currency: string; scope?: BudgetPolicyScope; holdingsOnly?: boolean; policyCutoff?: string }) {
  const combined = scope === "SELECTED_ACCOUNTS_BUDGET_THRESHOLDS";
  const read = readBudgetPolicy(result, scope);
  const comparison = read.comparison;
  return <section aria-label="与已保存风险政策对照"><h3>与已保存风险政策对照</h3>
    <p>以{policyCutoff ? "账户快照时点已保存的政策" : "当前保存的政策"}对照{combined ? "所选账户合计" : "这个账户"}的{holdingsOnly ? "快照数值" : "假设买入前后数值"}。证券集中度以证券总市值为分母，仓位权重以净资产为分母。{combined && "现金比例按账户单独对照。"}</p>
    {!comparison ? <ErrorNote role="status">{read.reason === "MISSING" ? "本次结果未提供政策对照。" : "政策对照的范围或数据不完整，暂不能使用。"}合并预算仍可查看；不能据此认定符合风险政策。</ErrorNote> : <>
      <DescriptionList columns={2} items={[
        { label: "对照覆盖", value: ({ COMPARED: "已对照所列阈值", PARTIAL: "部分阈值可对照", UNAVAILABLE: "阈值对照不可用" })[comparison.status] },
        { label: "对照时间", value: comparison.as_of },
        ...(policyCutoff ? [{ label: "政策读取截止", value: policyCutoff }] : []),
        { label: "政策版本", value: comparison.policy ? `${comparison.policy.policy_id} · v${comparison.policy.version}` : policyCutoff ? "截至快照时点未取得有效政策" : "未取得有效政策" },
        { label: "政策保存时间", value: comparison.policy?.created_at ?? "未知" },
        { label: "政策确认状态", value: comparison.policy ? <Badge value={comparison.policy.is_system_default ? "系统默认 · 未确认" : `已确认 · ${displayCode(comparison.policy.confirmed_by)}`} /> : "未知" },
      ]} />
      {comparison.policy?.is_system_default && <ErrorNote role="status">当前使用系统默认政策，尚未由你确认。默认阈值对照不代表你的个人风险要求已经确定。</ErrorNote>}
      <p>阈值判断使用未舍入的精确数值；显示比例可能已四舍五入，因此看起来相等的数值仍可能略微超过阈值。</p>
      <div className={styles.table} role="region" aria-label={holdingsOnly ? "快照政策阈值对照" : "政策阈值买入前后对照"} tabIndex={0}><Table><thead><tr><th scope="col">指标 / 标的</th><th scope="col">政策阈值</th><th scope="col">{holdingsOnly ? "快照数值" : "买入前"}</th>{!holdingsOnly && <th scope="col">买入后</th>}</tr></thead><tbody>{comparison.checks.map(check => <tr key={`${check.rule_code}:${check.instrument_id ?? ""}`}>
        <th scope="row">{ruleLabel(check, holdingsOnly)}{check.instrument_id && <><br />{check.instrument_id}</>}</th>
        <td>{check.direction === "MAX" ? "上限" : "下限"} · {previewValue(check.limit_percent, "%")}</td>
        <td><PolicyStage stage={check.before} currency={currency} basis={check.basis} holdingsOnly={holdingsOnly} /></td>
        {!holdingsOnly && <td><PolicyStage stage={check.after} currency={currency} basis={check.basis} holdingsOnly={holdingsOnly} /></td>}
      </tr>)}</tbody></Table></div>
      <ul>{comparison.warning_codes.map(code => <li key={code}>{budgetPolicyWarning(code)}</li>)}</ul>
    </>}
    <p>{combined ? "仅覆盖所选账户合计的证券集中度与证券总市值比例；不包含账户间资金调拨。" : "仅覆盖同一账户的这三类阈值。"}未纳入挂单、账户外资产或其余风险限额；期权仅沿用快照市值，没有推断其敞口、保证金或风险。这里不会更新政策、刷新账户或授予交易权限。</p>
  </section>;
}
