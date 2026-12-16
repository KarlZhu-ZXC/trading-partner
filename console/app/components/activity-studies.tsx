"use client";

import { useState } from "react";
import { useAccountLabel } from "./account-aliases";
import type { Action } from "./activity-review";
import { Button, Disclosure, Select } from "./ui";
import styles from "../styles/activity-review.module.css";

type Numbers = Record<string, number>;
type Trend = { accounts?: number; currencies?: string[]; excluded_cash?: number; uncertain_groups?: number; groups: number; fills: number; with_reason: number; purposes: Numbers; roles: Numbers; plan: Numbers; known_path: number };
type Period = { from: string; through: string; by_action: Numbers; sample_keys: string[]; trend: Trend; experience_changes: number };
type Breakdown = { groups: number; actions: Numbers; process: Numbers; plan: Numbers };
type Cohort = { provider: string; account_ref: string; currency: string; current: Breakdown | null;
  previous: Breakdown | null; sample_keys: string[] };
export type Studies = {
  recurring?: { provider: string; account_ref: string; instrument_id: string; currency: string; behavior: string; count: number; review_key: string }[];
  cohorts?: Cohort[];
  current: Trend; previous: Trend; paths: Numbers; weeks: Period[]; months: Period[];
  process: { rating: string; result: string; count: number }[];
  cycle_process?: { rating: string; adherence?: string; result: string; count: number }[];
  review_plan_count?: number; review_plan_keys?: string[];
  reentries: { gap: string; reason: string; result: string; count: number }[];
  funds: { kind: string; currency: string; count: number; missing: number; inflow: string | null; outflow: string | null }[];
  accounts: { instrument_id: string; currency: string; accounts: number; groups: number; both_sides: boolean; review_key: string }[];
};
export type PortfolioSide = {
  count: number; base: string; oldest: string; latest: string; weight_pct: string; gross_pct: string; net_pct: string;
};
export const labels: Record<string, string> = {
  OPEN: "开仓", REENTER: "再入场", CLOSE: "清仓", REDUCE: "减仓", ADD: "加仓", BUY: "买入", SELL: "卖出",
  ADD_UP: "高于原成本加仓", ADD_DOWN: "低于原成本加仓", ADD_FLAT: "成本附近加仓", STAGED_EXIT: "分批退出后续组",
  CORE: "长期配置", TACTICAL: "战术调整", HEDGE: "对冲", OTHER: "其他", UNKNOWN: "未核实",
  LONG_TERM: "长期配置", NEW_SIGNAL: "新信号", RETRY: "原判断重试", CHANGED_VIEW: "判断变化", RISK_REDUCTION: "降低风险",
  FOLLOWED: "遵守", DEVIATED: "偏离", NO_PLAN: "无计划", SOUND: "合理", MIXED: "有待改进", POOR: "有误",
  WIN: "盈利", LOSS: "亏损", FLAT: "持平", UNVERIFIED: "净额未核实", VARIED: "多次评价不一致或有缺项",
  UNDER_1H: "不足 1 小时", UNDER_1D: "1 小时至不足 24 小时", UNDER_7D: "1 天至不足 7 天", LONGER: "7 天以上",
  CASH_MANAGEMENT: "现金管理", ACTIVE: "主动交易", INTERNAL: "内部调拨", TRANSFER: "转账", INCOME_FEES: "收入与费用", UNVERIFIED_FLOW: "待核实",
};
const distribution = (input: Numbers) => Object.entries(input).map(([key, count]) => (labels[key] ?? key) + " " + count).join(" · ") || "暂无记录";
const outcome = (value: string) => value === "OPEN" ? "仍持有" : labels[value];
const percent = (value: string) => Number(value).toFixed(2) + "%";

export function PortfolioComparison({ sample }: { sample: { before: PortfolioSide; after: PortfolioSide } }) {
  return <Disclosure title="组合持仓变化" variant="compact">
    {[sample.before, sample.after].map((point, index) => <p key={point.latest}>
      {index ? "后" : "前"} · {point.count} 个账户 · {point.base} · 标的集中度 {percent(point.weight_pct)} · 总敞口 {percent(point.gross_pct)} · 净方向 {percent(point.net_pct)}
      <br />快照范围 {point.oldest} 至 {point.latest}
    </p>)}
    <p>按持仓市值与净资产比较，净方向为多头减空头。未计挂单或产品穿透，变化可能有多种来源。</p>
  </Disclosure>;
}

export function StudyPanels({ studies, actions, jump }: {
  studies: Studies; actions: Pick<Action, "review_key" | "instrument_id" | "action" | "quantity">[]; jump: (key: string) => void;
}) {
  const [monthly, setMonthly] = useState(false);
  const account = useAccountLabel();
  const index = new Map(actions.map(item => [item.review_key, item]));
  return <div className={styles.body}>
    {!!studies.recurring?.length && <Disclosure title="反复出现的操作" variant="compact">
      <p>按同一账户、标的和币种分组，排除顺序不明的成交。重复出现本身不能证明操作有误。</p>
      {studies.recurring.map(row => <p key={row.review_key+row.behavior}>
        {account(row)} · {row.instrument_id} · {row.currency} · {row.behavior} {row.count} 次
        <Button size="sm" onClick={()=>jump(row.review_key)}>核对最近一次</Button>
      </p>)}
    </Disclosure>}
    <Disclosure title="行为变化与样本" variant="compact">
      <div className={styles.body}>
        {(Math.min(studies.current.groups, studies.previous.groups) < 5 ||
          studies.cohorts?.some(item => !item.currency || !item.current || !item.previous ||
            Math.min(item.current.groups, item.previous.groups) < 5) ||
          studies.current.accounts !== studies.previous.accounts ||
          studies.current.currencies?.join() !== studies.previous.currencies?.join() ||
          studies.current.uncertain_groups || studies.previous.uncertain_groups) ?
          <p role="status">分组样本少于 5 组、账户或币种有变化，或存在未核实路径。请逐组对照，暂不推断趋势。</p> : null}
        <div className={styles.sideBySide}>
          {[studies.current, studies.previous].map((trend, i) => <div key={i}>
            <h3>{i ? "上期" : "本期"} · {trend.groups} 组 / {trend.fills} 笔</h3>
            {trend.accounts != null && <p>{trend.accounts} 个账户 · {trend.currencies?.join(" / ") || "币种未知"} · 排除现金管理 {trend.excluded_cash} 组 · 路径不明确 {trend.uncertain_groups} 组</p>}
            <p>路径可辨 {trend.known_path} 组 · 原因已录 {trend.with_reason} 组</p>
            <p>用途 · {distribution(trend.roles)}</p>
            <p>原因 · {distribution(trend.purposes)}</p>
            <p>本人回看计划执行 · {distribution(trend.plan)}</p>
          </div>)}
        </div>
        {!!studies.cohorts?.length && <Disclosure title="按账户与币种核对" variant="compact">
          {studies.cohorts.map(group => <div key={JSON.stringify([group.provider, group.account_ref, group.currency])} className={styles.event}>
            <h3>{account(group)} · {group.currency || "币种未知"}</h3>
            <div className={styles.sideBySide}>
              {[group.current, group.previous].map((part, i) => <div key={i}>
                <strong>{i ? "上期" : "本期"} · {part ? part.groups + " 组" : "无可比记录"}</strong>
                {part && <>
                  <p>{distribution(part.actions)}</p>
                  <p>过程自评 · {distribution(part.process)}</p>
                  <p>计划执行 · {distribution(part.plan)}</p>
                </>}
              </div>)}
            </div>
            {group.sample_keys.map((key, i) => <Button key={key} onClick={() => jump(key)}>定位本期样本 {i + 1}</Button>)}
          </div>)}
        </Disclosure>}
        <h3>加减仓路径</h3><p>{distribution(studies.paths)}</p>
        <p>采用加仓前已存成交的先进先出成本，与这组均价比较，未计费用。未将个人用途视作真实分仓。</p>
        <h3>再入场间隔与后续周期</h3>
        {!studies.reentries.length && <p>本期没有可辨的再入场。</p>}
        {studies.reentries.map(row => <p key={row.gap + row.reason + row.result}>{labels[row.gap]} · {labels[row.reason]} · {outcome(row.result)} · {row.count} 组</p>)}
        <h3>本人过程评价与周期结果</h3>
        {studies.process.map(row => <p key={row.rating + row.result}>{labels[row.rating]} · {outcome(row.result)} · {row.count} 组</p>)}
        <p>样本按操作组计。同一周期可对应多组，周期结果仅作背景，不能据此评定单组盈亏。</p>
        {studies.cycle_process && <>
          <h3>按已核实的平仓周期去重</h3>
          {studies.cycle_process.length === 0 && <p>本期没有净额可核实的完整平仓样本。</p>}
          {studies.cycle_process.map(row => <p key={row.rating + row.adherence + row.result}>
            过程评价 · {labels[row.rating]}&#x3000;计划执行 · {labels[row.adherence ?? "UNKNOWN"]}&#x3000;结果 · {outcome(row.result)} · {row.count} 个周期
          </p>)}
          <p>每个周期只计一次。过程和执行评价取自窗口内的个人回看，盈利本身不能证明判断正确。</p>
        </>}
        {Boolean(studies.review_plan_count) && <>
          <h3>计划关联待核对 · {studies.review_plan_count} 组</h3>
          {studies.review_plan_keys?.map((key, index) => <Button key={key} onClick={() => jump(key)}>核对第 {index + 1} 组</Button>)}
        </>}
      </div>
    </Disclosure>
    <Disclosure title="资金去向与跨账户操作" variant="compact">
      <div className={styles.body}>
        <p>按币种列出有记录的现金腿，缺金额的记录单列。内部调拨只认来源明确的流水。</p>
        {studies.funds.map(row => <p key={row.kind + row.currency}>{row.kind === "UNVERIFIED" ? "待核实" : labels[row.kind]} · {row.currency} · {row.count} 笔，已知流入 {row.inflow ?? "未知"} / 流出 {row.outflow ?? "未知"} · 缺金额 {row.missing} 笔</p>)}
        {studies.accounts.length ? studies.accounts.map(row => <div key={row.instrument_id + row.currency}>
          <p>{row.instrument_id} · {row.currency} · {row.accounts} 个账户 · {row.groups} 组 · {row.both_sides ? "有买也有卖" : "同一方向"}</p>
          <Button onClick={() => jump(row.review_key)}>查看最近一组</Button>
        </div>) : <p>未观察到相同标的和币种的跨账户操作。</p>}
      </div>
    </Disclosure>
    <Disclosure title="周度与月度回看" variant="compact">
      <div className={styles.body}>
        <Select aria-label="汇总周期" value={monthly ? "month" : "week"} onChange={e => setMonthly(e.target.value === "month")}>
          <option value="week">按周</option><option value="month">按月</option>
        </Select>
        <p>仅统计所选窗口内的美东自然日，首尾可能不足整周或整月。原因按当前可读版本展示。</p>
        {(monthly ? studies.months : studies.weeks).map(period => <div className={styles.event} key={period.from}>
          <h3>{period.from} 至 {period.through} · {period.trend.groups} 组</h3>
          <p>{distribution(period.by_action)}</p>
          {monthly ? <p>用途 · {distribution(period.trend.roles)} · 经验变更 {period.experience_changes} 条 · 计划执行 {distribution(period.trend.plan)}</p> :
            period.sample_keys.map(key => { const item = index.get(key); return item && <Button key={key} onClick={() => jump(key)}>{item.instrument_id} · {labels[item.action]} · {item.quantity}</Button>; })}
        </div>)}
      </div>
    </Disclosure>
  </div>;
}
