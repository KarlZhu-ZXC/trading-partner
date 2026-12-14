"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { scaleDecimals } from "../lib/decimal-sums";
import { historicalTime } from "../lib/historical-trade-plan";
import { activityCoverageLabelsEn, coverageReasonLabels, readCoverageDiagnosis, readCoverageGap, readUnresolvedSecurityActivity } from "../lib/fill-cycle-review";
import { postApi } from "../lib/api";
import { Button, DescriptionList, Disclosure, ErrorNote, formatDate } from "../components/ui";

type Row = Record<string, unknown>;
type Range = { observed: string; upper_bound: string; exact: boolean };
type VerifiedDividend = {
  ex_date: string; payment_date: string; paid_at: string; cash_amount: string;
  per_share: string; eligible_shares: string; provider_transaction_id: string;
  coverage_receipt_ids: string[]; declaration_source: string; declaration_report: string; declaration_fetched_at: string;
  ex_date_fill_count?: number;
};
type Result = {
  adverse: Range; favorable: Range; currency: string; source: string; net_realized: string | null;
  fee_basis?: "EXCLUDES_FEES";
  gross_realized?: string;
  gross_including_verified_dividend?: string;
  start: string; end: string; read_at: string; fetched_at: string;
  coverage_receipt_id?: string; coverage_receipt_ids?: string[];
  session_count: number; full_holding_sessions: number; sessions_with_fills: number;
  algorithm_version?: string;
  source_reports?: string[];
  minute_sessions?: string[];
  minute_fallbacks?: { date: string; reason: string }[];
  net_including_verified_dividend?: string;
  verified_cash_dividend?: VerifiedDividend;
  verified_cash_dividends?: VerifiedDividend[];
};
type GapEvidence = {
  first_unresolved_security_activity?: unknown;
  coverage_gap?: unknown;
  coverage_diagnosis?: unknown;
  corporate_action_dates?: string[];
  source?: string;
  source_reports?: string[];
  fetched_at?: string;
  reported_splits?: { effective_date: string; shares_before: number; shares_after: number }[];
  reported_cash_dividends?: { ex_date: string; per_share: string }[];
  ledger_warning_codes?: string[];
  ledger_activity?: {
    provider_transaction_id: string; occurred_at: string; kind: string; source_type: string;
  };
};
const priceSources: Readonly<Record<string, string>> = {
  alpha_vantage: "Alpha Vantage",
  moomoo: "Moomoo OpenD",
};
const minuteReasons: Readonly<Record<string, string>> = {
  MINUTES_UNAVAILABLE: "请求的分钟级K线不可用",
  MINUTES_NOT_REQUESTED: "分钟级K线超出本次读取请求范围",
  INCOMPLETE_MINUTE_GRID: "分钟级K线未覆盖完整交易时段",
  MINUTE_DAILY_OHLC_MISMATCH: "分钟级价格与日线的开盘、最高、最低或收盘价不一致",
  FILL_OUTSIDE_MATCHING_MINUTE: "成交价格跌出其匹配的分钟范围",
};
const decimal = (value: unknown): value is string => typeof value === "string" && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value);
const hasText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const exchangeDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York", dateStyle: "short" });

function sessionDate(value: unknown) {
  const at = historicalTime(value);
  return at === null ? null : dateAt(at);
}

const dateAt = (at: bigint) => exchangeDate.format(Number(at / BigInt(1_000_000)));

function dividendsFor(result: Result) {
  return result.verified_cash_dividends ?? (result.verified_cash_dividend ? [result.verified_cash_dividend] : []);
}

function verifyDividends(result: Result, provider: unknown, readAt: bigint, beforeFees: boolean) {
  const dividends = dividendsFor(result);
  const total = beforeFees ? result.gross_including_verified_dividend : result.net_including_verified_dividend;
  const otherTotal = beforeFees ? result.net_including_verified_dividend : result.gross_including_verified_dividend;
  const exit = beforeFees ? result.gross_realized : result.net_realized;
  const requiresDividend = ["cycle_excursions_v4", "cycle_excursions_v5", "cycle_excursions_v6"]
    .includes(result.algorithm_version ?? "");
  if (otherTotal !== undefined || !Array.isArray(dividends)
    || (result.verified_cash_dividend !== undefined && result.verified_cash_dividends !== undefined)) return false;
  if (!dividends.length) return !requiresDividend && total === undefined;
  if (provider !== "schwab" || result.source !== "moomoo" || !decimal(total) || !decimal(exit)
    || (result.algorithm_version === "cycle_excursions_v5" && dividends.length < 2)) return false;

  const readDate = dateAt(readAt);
  const zero = BigInt(0);
  for (const dividend of dividends) {
    if (!dividend || !hasText(dividend.ex_date)
      || historicalTime(`${dividend.ex_date}T00:00:00Z`) === null
      || dividend.ex_date <= result.start || dividend.ex_date > result.end
      || !hasText(dividend.payment_date)
      || sessionDate(dividend.paid_at) !== dividend.payment_date
      || dividend.payment_date <= dividend.ex_date || dividend.payment_date >= readDate
      || !hasText(dividend.provider_transaction_id) || !Array.isArray(dividend.coverage_receipt_ids)
      || !dividend.coverage_receipt_ids.length || !dividend.coverage_receipt_ids.every(hasText)
      || dividend.declaration_source !== "alpha_vantage" || dividend.declaration_report !== "DIVIDENDS") return false;
    const declaredAt = historicalTime(dividend.declaration_fetched_at);
    const values = [dividend.cash_amount, dividend.per_share, dividend.eligible_shares];
    if (declaredAt === null || declaredAt < readAt || !values.every(decimal)) return false;
    const { units: [cash, rate, shares], scale } = scaleDecimals(values);
    if (cash <= zero || rate <= zero || shares <= zero
      || cash * BigInt(10) ** BigInt(scale) !== rate * shares) return false;
  }
  const uniqueKeys = ["ex_date", "payment_date", "provider_transaction_id"] as const;
  if (uniqueKeys.some(key => new Set(dividends.map(dividend => dividend[key])).size !== dividends.length)) return false;
  const { units: [inclusive, realized, ...credits] } = scaleDecimals([total, exit, ...dividends.map(row => row.cash_amount)]);
  return inclusive === credits.reduce((sum, credit) => sum + credit, realized);
}

function rangeText(range: Range, currency: string) {
  return range.exact ? `${range.observed} ${currency}`
    : `${range.observed} 至 ${range.upper_bound} ${currency}`;
}

function ExcursionGap({ message, evidence, scope }: { message: string; evidence?: GapEvidence; scope: Row }) {
  const dates = evidence?.corporate_action_dates;
  const dividends = evidence?.reported_cash_dividends;
  const activity = evidence?.ledger_activity;
  const codes = evidence?.ledger_warning_codes;
  const security = codes?.includes("CYCLE_UNRESOLVED_SECURITY_ACTIVITY")
    ? readUnresolvedSecurityActivity(evidence?.first_unresolved_security_activity, scope) : undefined;
  const reports = evidence?.source_reports;
  const coverageGap = readCoverageGap(evidence?.coverage_gap);
  const diagnosis = coverageGap ? readCoverageDiagnosis(evidence?.coverage_diagnosis) : undefined;
  const source = evidence?.source && Object.hasOwn(priceSources, evidence.source) ? priceSources[evidence.source] : null;
  return <>
    <ErrorNote>{message}</ErrorNote>
    {coverageGap && <DescriptionList items={[
      { label: "首次暴露的活动区间", value: `${coverageGap.start} → ${coverageGap.end}` },
    ]} />}
    {diagnosis && <p>{coverageReasonLabels[diagnosis.reason]}</p>}
    {!!diagnosis?.activity_kinds_without_continuous_coverage?.length && <DescriptionList items={[{
      label: "无连续覆盖的活动类型",
      value: diagnosis.activity_kinds_without_continuous_coverage.map(kind => activityCoverageLabelsEn[kind]).join(", "),
    }]} />}
    {Array.isArray(diagnosis?.receipt_warning_codes) && diagnosis.receipt_warning_codes.length > 0 && <Disclosure title="已保存的回执警告" variant="compact">
      <ul>{diagnosis.receipt_warning_codes.map(code => <li key={code}>{code}</li>)}</ul>
    </Disclosure>}
    {Array.isArray(dates) && dates.length > 0 && <DescriptionList items={[
      { label: "股权变动日期", value: dates.join(", ") },
      { label: "价格证据", value: [source, ...(Array.isArray(reports) ? reports : []), evidence?.fetched_at ? formatDate(evidence.fetched_at) : null].filter(Boolean).join(" · ") },
      ...(Array.isArray(evidence?.reported_splits) && evidence.reported_splits.length ? [{
        label: "已记录股息拆分", value: evidence.reported_splits.map(split =>
          `${split.effective_date} · ${split.shares_before} → ${split.shares_after} 股`
        ).join(", "),
      }] : []),
      ...(Array.isArray(dividends) && dividends.length ? [{
        label: "已报告现金股息",
        value: dividends.map(row => `${row.ex_date} · ${row.per_share} / 股`).join(", "),
      }] : []),
    ]} />}
    {Array.isArray(codes) && codes.length > 0 && <p>账目核对 · {codes.join(" · ")}</p>}
    {activity?.provider_transaction_id && <DescriptionList items={[
      { label: "保存收入活动", value: activity.provider_transaction_id },
      { label: "记录的活动", value: `${displayCode(activity.kind)} · ${displayCode(activity.source_type)} · ${formatDate(activity.occurred_at)}` },
    ]} />}
    {security && <DescriptionList items={[
      { label: "当前待核实的证券流水", value: security.provider_transaction_id },
      { label: "券商记录的时间和类型", value: `${security.occurred_at} · ${security.source_type}` },
      { label: "记录的证券及数量", value: `${security.instrument_id ?? "不可用"} · ${security.quantity ?? "不可用"}` },
      { label: "已记录现金金额", value: security.cash_amount === null ? "不可用" : `${security.cash_amount} ${security.currency}` },
    ]} />}
  </>;
}

function ReadExcursions({ scope, openedAt }: { scope: Row; openedAt: unknown }) {
  const [result, setResult] = useState<Result | null>(null);
  const [gap, setGap] = useState<{ message: string; evidence?: GapEvidence } | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read() {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setLoading(true); setGap(null);
    try {
      const reply = await postApi<{ scope: Row; status: string; gap?: string; evidence?: GapEvidence; data?: Result }>(
        "/api/journal/cycles/excursions/read", scope, { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (!reply.scope || !Object.entries(scope).every(([key, value]) =>
        key === "closed_at" ? historicalTime(value) !== null && historicalTime(reply.scope[key]) === historicalTime(value)
          : JSON.stringify(reply.scope[key]) === JSON.stringify(value))) throw new Error();
      if (reply.status === "UNAVAILABLE" && reply.gap) {
        setResult(null);
        setGap({ message: reply.gap, evidence: reply.evidence });
        return;
      }
      const data = reply.data;
      const closed = historicalTime(scope.closed_at);
      const readAt = historicalTime(data?.read_at), fetched = historicalTime(data?.fetched_at);
      if (reply.status !== "AVAILABLE" || data?.currency !== "USD" || !Object.hasOwn(priceSources, data.source) ||
        data.start !== sessionDate(openedAt) || data.end !== sessionDate(scope.closed_at) ||
        closed === null || readAt === null || fetched === null || closed > readAt || readAt > fetched ||
        ![data.adverse, data.favorable].every(range => decimal(range?.observed) && decimal(range.upper_bound) && typeof range.exact === "boolean")) throw new Error();
      const beforeFees = data.fee_basis === "EXCLUDES_FEES";
      if (beforeFees ? data.net_realized !== null || !decimal(data.gross_realized)
        : data.fee_basis !== undefined || !decimal(data.net_realized)) throw new Error();
      if (!verifyDividends(data, scope.provider, readAt, beforeFees)) throw new Error();
      setResult(data);
    } catch {
      if (!controller.signal.aborted) setGap({ message: "所选的交易周期和价格路径无法验证。" });
    }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  const dividends = result ? dividendsFor(result) : [];
  const beforeFees = result?.fee_basis === "EXCLUDES_FEES";
  return <Disclosure title="不利与有利偏离" variant="compact">
    <p>读取实时交易日的正股价和公司事件。账户详情和成交记录保持本地。</p>
    <Button disabled={loading} onClick={() => { void read(); }}>{loading ? "阅读价格路径…" : "阅读价格路径"}</Button>
    {gap && <ExcursionGap {...gap} scope={{ ...scope, opened_at: openedAt }} />}
    {result && (loading || gap) && <p role="status">显示最后确认的价格路径。</p>}
    {result && <>
      {beforeFees && <p>费用证据不完整。范围和退出结果中排除了所有费用。净收益不可用。</p>}
      <DescriptionList items={[
        { label: "最大不利偏离（亏损）", value: rangeText(result.adverse, result.currency) },
        { label: "最大有利偏离（收益）", value: rangeText(result.favorable, result.currency) },
        { label: beforeFees ? "退出时扣除费用前的交易结果" : dividends.length ? "退出时的交易结果" : "退出时的净收益",
          value: `${beforeFees ? result.gross_realized : result.net_realized} ${result.currency}` },
        ...(dividends.length ? [{
          label: `含已核实股息的结果${beforeFees ? " 扣费前" : ""}`,
          value: `${beforeFees ? result.gross_including_verified_dividend : result.net_including_verified_dividend} ${result.currency}`,
        }] : []),
      ]} />
      {dividends.map(dividend => <DescriptionList key={dividend.ex_date} items={[
          { label: "除息日应计股息", value: `${dividend.ex_date} · ${dividend.cash_amount} ${result.currency} (${dividend.eligible_shares} 股 × ${dividend.per_share})` },
          ...(dividend.ex_date_fill_count ? [{
            label: "交易日正会场成交",
            value: `${dividend.ex_date_fill_count} · 权益使用的是除权日之前的持股数量`,
          }] : []),
          { label: "券商股息入账", value: `${dividend.payment_date} · ${formatDate(dividend.paid_at)} · ${dividend.provider_transaction_id}` },
          { label: "股息依据", value: `Alpha Vantage ${dividend.declaration_report} · ${formatDate(dividend.declaration_fetched_at)} · ${dividend.coverage_receipt_ids.join(", ")}` },
      ]} />)}
      {dividends.length > 0 && <p>收益记录包含其除息日之后每笔已验证的股息。股息可能在平仓后入账。</p>}
      <p>在每一根K线的高点或低点，下界均成立。非交易时段，计算使用已记录的成交数据{beforeFees ? "." : " 及其费用。"}</p>
      <p>{result.start} – {result.end} · {result.session_count} 会话 · {result.full_holding_sessions} 全程持有且无成交 · {result.sessions_with_fills} 含成交。 {priceSources[result.source]} 未复权开高低收价 · 阅读 {formatDate(result.fetched_at)} · 会计覆盖范围 {result.coverage_receipt_ids?.join(", ") ?? result.coverage_receipt_id}{result.algorithm_version && ` · ${result.algorithm_version}`}</p>
      {result.minute_sessions?.length ? <p>已验证分钟级会话 · {result.minute_sessions.join(", ")}. 其他时段使用日线数据。</p> : <p>所有会话均使用日线数据。</p>}
      {!!result.minute_fallbacks?.length && <Disclosure title="成交日期的每日回退" variant="compact">
        <ul>{result.minute_fallbacks.map(row =>
          <li key={row.date}>{row.date} · {minuteReasons[row.reason] ?? row.reason}</li>
        )}</ul>
      </Disclosure>}
      {Array.isArray(result.source_reports) && <p>来源报告 · {result.source_reports.join(" · ")}</p>}
    </>}
  </Disclosure>;
}

export function CycleExcursions({ cycle }: { cycle: Row }) {
  if (cycle.status !== "CLOSED" || cycle.currency !== "USD" || !/^(?:equity|etf):US:/.test(String(cycle.instrument_id))) return null;
  const scope = Object.fromEntries(["cycle_id", "account_ref", "provider", "instrument_id", "closed_at", "activity_ids"].map(key => [key, cycle[key]]));
  if (typeof scope.provider !== "string" || typeof scope.account_ref !== "string" || !scope.account_ref || historicalTime(scope.closed_at) === null)
    return <p>交易需指定的账户、券商及收盘时间。</p>;
  if (!Array.isArray(scope.activity_ids) || scope.activity_ids.length < 2 || scope.activity_ids.length > 5000)
    return <p>巡游需要一个闭环交易周期，包含2–5,000笔已识别成交。</p>;
  return <ReadExcursions key={JSON.stringify(scope)} scope={{ ...scope, allow_pre_fee: true }} openedAt={cycle.opened_at} />;
}
